import type { Context } from '@deepseek-ai/cordis'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { milestoneDomain } from './domain.js'
import type { DayRecord, DayStats, GlobalCursor, PreviousById, SessionUpsertEntry, StatsDelta } from './types.js'

/** files 去重合并的上限，超出后截断最旧的条目。 */
const MAX_FILES = 200

/** 空的一天记录：生成字段均处于 pending。 */
export function emptyDay(day: string): DayRecord {
  return {
    day,
    stats: {
      sessions: 0, userMessages: 0, toolCalls: 0,
      modelCalls: {}, hourBuckets: new Array<number>(48).fill(0), files: [],
    },
    sessions: [],
    briefStatus: 'pending',
    detailStatus: 'pending',
  }
}

/** 稀疏增量数组按位累加到 48 桶目标上。 */
function addHourBuckets(target: number[], delta: number[]): number[] {
  for (let i = 0; i < delta.length && i < target.length; i++) target[i] += delta[i] ?? 0
  return target
}

/** Record 计数逐 key 累加。 */
function addModelCalls(target: Record<string, number>, delta: Record<string, number>): void {
  for (const [key, value] of Object.entries(delta)) target[key] = (target[key] ?? 0) + value
}

/** 数值字段逐项累加或扣减（扣减处由调用方保证不为负）。 */
function addNumbers(target: DayStats, delta: DayStats): void {
  target.sessions += delta.sessions
  target.userMessages += delta.userMessages
  target.toolCalls += delta.toolCalls
}

/**
 * merge 的纯核心：把一份 stats 增量与若干会话投影并入旧记录。
 *
 * previousById 携带同 sessionId 上一次投影的 counts：upsert 已存在的会话时先按旧
 * counts 反向扣减、再累加新投影，保证重放不双算。生成字段（brief/detail 及其
 * 状态与时间戳）原样保留。旧记录不被原地修改。
 */
export function mergeDayRecord(
  oldRecord: DayRecord | undefined,
  deltas: StatsDelta,
  upserts: SessionUpsertEntry[],
  previousById: PreviousById = {},
): DayRecord {
  const old = oldRecord ?? emptyDay('')
  const stats: DayStats = {
    sessions: old.stats.sessions,
    userMessages: old.stats.userMessages,
    toolCalls: old.stats.toolCalls,
    modelCalls: { ...old.stats.modelCalls },
    hourBuckets: [...old.stats.hourBuckets],
    files: [...old.stats.files],
  }
  addNumbers(stats, deltas as DayStats)
  addModelCalls(stats.modelCalls, deltas.modelCalls)
  addHourBuckets(stats.hourBuckets, deltas.hourBuckets)
  for (const file of deltas.files) if (!stats.files.includes(file)) stats.files.push(file)

  const sessions = old.sessions.filter(session =>
    !upserts.some(upsert => upsert.id === session.id))
  for (const upsert of upserts) {
    // 重放防双算：先减上一次投影的计数，再加本次投影。
    const previous = previousById[upsert.id]
    if (previous) {
      stats.sessions = Math.max(0, stats.sessions - previous.counts.sessions)
      stats.userMessages = Math.max(0, stats.userMessages - previous.counts.userMessages)
      stats.toolCalls = Math.max(0, stats.toolCalls - previous.counts.toolCalls)
      for (const [key, value] of Object.entries(previous.counts.modelCalls)) {
        stats.modelCalls[key] = Math.max(0, (stats.modelCalls[key] ?? 0) - value)
      }
      for (let i = 0; i < previous.counts.hourBuckets.length && i < 48; i++) {
        stats.hourBuckets[i] = Math.max(0, stats.hourBuckets[i] - (previous.counts.hourBuckets[i] ?? 0))
      }
      stats.files = stats.files.filter(file => !previous.counts.files.includes(file))
    }
    const { counts: _counts, ...entry } = upsert
    sessions.push(entry)
    addNumbers(stats, upsert.counts)
    addModelCalls(stats.modelCalls, upsert.counts.modelCalls)
    addHourBuckets(stats.hourBuckets, upsert.counts.hourBuckets)
    for (const file of upsert.counts.files) if (!stats.files.includes(file)) stats.files.push(file)
  }
  if (stats.files.length > MAX_FILES) stats.files = stats.files.slice(-MAX_FILES)
  return {
    ...old,
    day: old.day,
    stats,
    sessions,
  }
}

/**
 * milestone domain 的 IO 包装：open 挂载 domain（close 交给 ctx.effect 卸载），
 * 读写转发到 days 表与 global；mergeDay 委托纯函数 mergeDayRecord。
 */
export class MilestoneStore {
  private domain?: Domain<typeof milestoneDomain>

  /** 打开 milestone domain，并把 domain.close 注册为 ctx 卸载副作用。 */
  async open(ctx: Context): Promise<void> {
    const facility = ctx.storageDomain
    const domain = await facility.open(milestoneDomain)
    this.domain = domain
    ctx.effect(() => {
      const opened = this.domain
      return () => {
        if (opened) {
          if (this.domain === opened) this.domain = undefined
          return opened.close()
        }
      }
    })
  }

  private days(): KvTable<string, DayRecord> {
    const domain = this.domain
    if (!domain) throw new Error('MilestoneStore: open() must be called before use')
    return domain.table('days')
  }

  /** 读取一天记录，缺失时返回 undefined。 */
  async getDay(key: string): Promise<DayRecord | undefined> {
    return this.days().get(key)
  }

  /** 全表快照（内存读，无额外 IO）：overview 聚合用。 */
  listDays(): DayRecord[] {
    return [...this.days().entries()].map(([, record]) => record)
  }

  /** 覆盖写入一天记录。 */
  async putDay(record: DayRecord): Promise<void> {
    await this.days().put(record.day, record)
  }

  /**
   * 增量并入一天记录：statsDelta 数值累加，sessionUpserts 按 id upsert（重放扣减
 * 由 previousById 提供，通常来自 scanner 维护的每会话上次投影计数）。
   */
  async mergeDay(
    key: string,
    statsDelta: StatsDelta,
    sessionUpserts: SessionUpsertEntry[],
    previousById: PreviousById = {},
  ): Promise<DayRecord> {
    const old = await this.getDay(key)
    const next = mergeDayRecord(old ?? emptyDay(key), statsDelta, sessionUpserts, previousById)
    await this.putDay(next)
    return next
  }

  /** 读取全局游标（未写入过时为 domain initial）。 */
  async getCursor() {
    return this.domain!.global.get()
  }

  /** 覆盖写入全局游标。 */
  async putCursor(cursor: GlobalCursor): Promise<void> {
    await this.domain!.global.set(cursor)
  }

  /** 关闭 domain；常规卸载路径由 ctx.effect 驱动，close 幂等。 */
  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    await domain?.close()
  }
}
