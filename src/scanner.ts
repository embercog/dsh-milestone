import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dayKey } from './dayjs.js'
import { projectSessionEvents } from './project.js'
import type { ProjectEvent } from './project.js'
import type { DayStats, GlobalCursor, ProcessedDay, ProcessedEntry, SessionUpsertEntry, StatsDelta } from './types.js'

/** scanner 对宿主 ctx 的宽松结构类型：只声明实际用到的面，避免精确依赖 dsh 类型。 */
export interface ScannerCtx {
  sessionQuery: {
    listSessions(scope?: undefined): Promise<Array<Record<string, any>>>
    // 语义文档主路径：SessionEventSearchDocument = SessionEventRecord + text（无 model/role/tool/target）。
    filterEvents(sessionId: string, filters?: readonly unknown[]): Promise<unknown>
    listEvents?(id: string): Promise<unknown>
  }
  sessions?: { list(): Array<{ id: string }> }
  get?(key: string): unknown
  dshHomePath?: unknown
  /** 测试或宿主可直接注入的日志索引；存在时跳过文件树遍历。 */
  logIndex?: Map<string, { mtimeMs: number; sizeBytes: number }>
}

/** scanner 的成本预算配置面（来自 config.ts 的 DEFAULT_CONFIG）。 */
export interface ScannerCfg {
  timezone?: string
  includeSubagents?: boolean
  maxSessionReads: number
  maxLogBytes: number
  scanBudgetMs: number
  yieldBetweenReads?: boolean
}

/** 一次扫描的结果：读/跳过计数、停止原因与被改写的天。 */
export interface ScanOutcome {
  scanned: number
  skipped: number
  stopped?: 'reads' | 'time'
  daysTouched: string[]
}

/** 候选会话：listSessions 头部字段加上日志索引提供的字节与 mtime。 */
export interface ScanCandidate {
  id: string
  title: string
  cwd: string
  createdAt?: number
  logBytes?: number
  logMtimeMs?: number
}

/** 会话日志索引条目。 */
interface LogIndexEntry {
  mtimeMs: number
  sizeBytes: number
}

/** sessionQuery 头部记录的宽松视图。 */
interface HeaderRecord {
  header?: Record<string, any>
}

/**
 * 遍历 DSH 会话日志树，建立 sessionId → { mtimeMs, sizeBytes } 索引。
 * 只用存在性与大小，不读日志内容；任何错误都返回 undefined，让候选降级为
 * 创建时间与存活信号（语义同 session-digest 的 storeIndex）。
 */
export function logIndex(ctx: ScannerCtx): Map<string, LogIndexEntry> | undefined {
  if (ctx.logIndex instanceof Map) return ctx.logIndex as Map<string, LogIndexEntry>
  try {
    const homePath = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : ctx.dshHomePath
    const root = typeof homePath === 'function' ? (homePath as (key: string) => unknown)('sessions') : undefined
    const fallbackRoot = typeof root === 'string' && root.length > 0
      ? root
      : typeof process?.env?.DSH_HOME === 'string' && process.env.DSH_HOME.length > 0
        ? join(process.env.DSH_HOME, 'sessions')
        : undefined
    if (fallbackRoot === undefined) return undefined
    const index = new Map<string, LogIndexEntry>()
    for (const workspace of readdirSync(fallbackRoot)) {
      let sessionIds: string[]
      try {
        sessionIds = readdirSync(join(fallbackRoot, workspace))
      } catch {
        continue
      }
      for (const sessionId of sessionIds) {
        try {
          const stat = statSync(join(fallbackRoot, workspace, sessionId, 'session.v4.jsonl.zstd'))
          if (stat.isFile()) index.set(sessionId, { mtimeMs: stat.mtimeMs, sizeBytes: stat.size })
        } catch {
          // 尚未落盘日志的会话由存活信号兜底
        }
      }
    }
    return index.size > 0 ? index : undefined
  } catch {
    return undefined
  }
}

/** 读取宿主的存活会话 id 集合，不可用时返回 undefined。 */
function liveSessionIds(ctx: ScannerCtx): Set<string> | undefined {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
    if (typeof (sessions as ScannerCtx['sessions'])?.list !== 'function') return undefined
    return new Set((sessions as { list(): Array<{ id: string }> }).list().map(s => String(s.id)))
  } catch {
    return undefined
  }
}

/** 读取游标里该会话的水位 mtime，兼容 Task 3 存量的纯数字值。 */
function processedMtime(cursor: GlobalCursor, id: string): number {
  const entry = cursor.processed[id]
  if (typeof entry === 'number') return entry
  return entry?.mtimeMs ?? 0
}

/** 取游标里该会话的上次投影记录；存量纯数字水位（无投影）返回 undefined。 */
function asProcessedEntry(cursor: GlobalCursor, id: string): ProcessedEntry | undefined {
  const entry = cursor.processed[id]
  return entry && typeof entry === 'object' ? entry : undefined
}

/**
 * 三信号候选选择：今天创建 || 当前存活 || 日志 mtime 晚于上次处理水位。
 * 确定候选排前，其余按 mtime 新到旧；子代理会话默认排除。
 */
export function selectCandidates(
  ctx: ScannerCtx,
  records: HeaderRecord[],
  cursor: GlobalCursor,
  cfg: ScannerCfg,
): ScanCandidate[] {
  const today = dayKey(Date.now(), cfg.timezone)
  const live = liveSessionIds(ctx)
  const index = logIndex(ctx)
  const definite: ScanCandidate[] = []
  const maybe: Array<ScanCandidate & { mtimeMs: number }> = []
  for (const record of records) {
    const header = record.header ?? {}
    const id = String(header.id ?? '')
    if (!id) continue
    if (cfg.includeSubagents !== true
      && (header.origin === 'subagent' || Number(header.delegationDepth ?? 0) > 0)) continue
    const entry = index?.get(id)
    const candidate: ScanCandidate = {
      id,
      title: String(header.title ?? ''),
      cwd: String(header.cwd ?? ''),
      createdAt: typeof header.createdAt === 'number' ? header.createdAt : undefined,
      logBytes: entry?.sizeBytes,
      logMtimeMs: entry?.mtimeMs,
    }
    if (candidate.createdAt !== undefined && dayKey(candidate.createdAt, cfg.timezone) === today) {
      definite.push(candidate)
      continue
    }
    const mtime = candidate.logMtimeMs ?? candidate.createdAt ?? 0
    const touched = candidate.logMtimeMs !== undefined && candidate.logMtimeMs > processedMtime(cursor, id)
    if (touched || live?.has(id) === true) maybe.push({ ...candidate, mtimeMs: mtime })
  }
  maybe.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return [...definite, ...maybe]
}

/**
 * sessionQuery 的 filterEvents 语义文档（SessionEventSearchDocument）→ ProjectEvent。
 * 真实字段：{ sessionId, seq, type, time, surface, text }；text 为已提取的语义文本。
 *
 * 已知缺口：query 投影不透出 model——它藏在原始事件 assistant/message 的 data 内，
 * 只能经 corpus 原始事件读取获得。此处不做虚构字段：normalize 不产出 model，
 * projectSessionEvents 因此对语义文档路径计不到 modelCalls；Task 8 联调时补法是
 * 在本层为 assistant/message 文档额外拉取原始事件 data.model（或宿主透出后接上），
 * 到时把 model 字段填入 ProjectEvent 即可，投影规则无需改动。
 * tool 名与文件路径从 tool/call 文档的 text（`name\n{json}`）解析，见 project.ts。
 */
export function normalizeEvents(events: unknown): ProjectEvent[] {
  const list = Array.isArray(events) ? events : []
  const out: ProjectEvent[] = []
  for (const raw of list) {
    const record = (raw ?? {}) as Record<string, any>
    const type = String(record.type ?? '')
    if (!type) continue
    const ts = typeof record.time === 'number'
      ? record.time
      : typeof record.ts === 'number' ? record.ts : undefined
    out.push({
      type,
      ts,
      text: typeof record.text === 'string' ? record.text : undefined,
    })
  }
  return out
}

/** 投影的 [bucket,count] 对 → 长度 48 的稀疏计数数组。 */
function denseHourBuckets(pairs: Array<[number, number]>): number[] {
  const buckets = new Array<number>(48).fill(0)
  for (const [bucket, count] of pairs) {
    if (bucket >= 0 && bucket < 48) buckets[bucket] += count
  }
  return buckets
}

/** 投影计数 → SessionUpsertEntry 携带的完整 counts（sessions 按每天一个计）。 */
function upsertCounts(counts: {
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: Array<[number, number]>
  files: string[]
}): DayStats {
  return {
    sessions: 1,
    userMessages: counts.userMessages,
    toolCalls: counts.toolCalls,
    modelCalls: counts.modelCalls,
    hourBuckets: denseHourBuckets(counts.hourBuckets),
    files: counts.files,
  }
}

/** 空的 stats 增量：全部数值由 upsert counts 携带，便于重放反向扣减。 */
function zeroDelta(): StatsDelta {
  return { sessions: 0, userMessages: 0, toolCalls: 0, modelCalls: {}, hourBuckets: [], files: [] }
}

/**
 * 全量增量扫描入口：三信号选候选，逐会话读取并投影，逐天 mergeDay 回写。
 *
 * 防双算：每会话「上次投影的 counts + entry」持久化在 cursor.processed[id].days 里；
 * mergeDay 落盘后、游标写回前崩溃时，重启重放会从游标取上次投影作 previousById
 * 反向扣减，再累加本次投影，统计不双算。游标整体只在扫描收尾时一次性写回。
 */
export async function scanDayCorpus(
  ctx: ScannerCtx,
  cfg: ScannerCfg,
  store: {
    getCursor(): Promise<GlobalCursor>
    mergeDay(key: string, delta: StatsDelta, upserts: SessionUpsertEntry[], previousById?: Record<string, SessionUpsertEntry | undefined>): Promise<unknown>
    putCursor(cursor: GlobalCursor): Promise<void>
  },
  signal?: { aborted: boolean },
): Promise<ScanOutcome> {
  const cursor = await store.getCursor()
  const records = await ctx.sessionQuery.listSessions(undefined)
  const candidates = selectCandidates(ctx, records, cursor, cfg)
  const deadline = Date.now() + cfg.scanBudgetMs
  let reads = 0
  let scanned = 0
  let skipped = 0
  let stopped: ScanOutcome['stopped']
  const daysTouched = new Set<string>()
  // 兼容 Task 3 存量游标：processed 值可能是纯数字水位，先收窄成对象形态再增量维护。
  const processed: Record<string, ProcessedEntry> = {}
  for (const [id, entry] of Object.entries(cursor.processed)) {
    const narrowed = asProcessedEntry(cursor, id)
    if (narrowed) processed[id] = narrowed
    else processed[id] = { mtimeMs: typeof entry === 'number' ? entry : 0, days: {} }
  }

  for (const item of candidates) {
    if (signal?.aborted) break
    if (reads >= cfg.maxSessionReads) { stopped = 'reads'; break }
    if (Date.now() > deadline) { stopped = 'time'; break }
    if (item.logBytes !== undefined && item.logBytes > cfg.maxLogBytes) { skipped++; continue }
    if (cfg.yieldBetweenReads) await new Promise(resolve => setImmediate(resolve))
    let documents: unknown
    try {
      // 主路径用 filterEvents 的语义文档（含 text）；空过滤器取全量文档，
      // 日期归属由投影按事件 ts 分天处理。listEvents 只有 {type,time,surface} 等元数据。
      documents = await ctx.sessionQuery.filterEvents(item.id, [])
    } catch {
      continue
    }
    reads++
    const projection = projectSessionEvents(
      item.id, item.title, item.cwd, normalizeEvents(documents), cfg.timezone)
    // 空投影（无带 ts 的语义事件）也推进水位，避免这类会话每次启动都被重读。
    const nextDays: Record<string, ProcessedDay> = {}
    const previous = processed[item.id]
    for (const [day, p] of projection.entries) {
      const counts = upsertCounts(p.counts)
      const upsert: SessionUpsertEntry = { ...p.entry, counts }
      // 重放防双算：游标里该会话当天的上次投影作 previousById，由 mergeDay 反向扣减。
      const previousDay = previous?.days[day]
      const previousById = previousDay
        ? { [item.id]: { ...previousDay.entry, counts: { ...previousDay.counts } as DayStats } }
        : {}
      await store.mergeDay(day, zeroDelta(), [upsert], previousById)
      daysTouched.add(day)
      nextDays[day] = { counts, entry: p.entry }
    }
    processed[item.id] = {
      mtimeMs: item.logMtimeMs ?? Date.now(),
      days: nextDays,
    }
    if (projection.entries.size > 0) scanned++
  }

  await store.putCursor({ lastScanAt: Date.now(), processed })
  return { scanned, skipped, stopped, daysTouched: [...daysTouched] }
}

/** 扫描提前结束时的用户提示；正常跑完返回 undefined。 */
export function scanNoteText(outcome: Pick<ScanOutcome, 'scanned' | 'skipped' | 'stopped'>): string | undefined {
  if (outcome.stopped === undefined) return undefined
  const scanned = Math.max(0, outcome.scanned)
  const skipped = Math.max(0, outcome.skipped)
  const skippedPart = skipped > 0 ? `（另跳过超大日志 ${skipped} 个）` : ''
  if (outcome.stopped === 'reads') {
    return `读取预算用尽：已读 ${scanned} 个会话${skippedPart}，扫描提前结束。可调大 maxSessionReads 覆盖更多历史。`
  }
  return `时间预算用尽：已读 ${scanned} 个会话${skippedPart}，扫描提前结束。可调大 scanBudgetMs 延长扫描。`
}
