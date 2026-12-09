import type { Context } from '@deepseek-ai/cordis'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { milestoneDomain } from './domain.js'
import type { DayRecord, DayStats, GlobalCursor, PreviousById, SessionUpsertEntry, StatsDelta } from './types.js'

/** Dedup cap when merging files; overflow trims the oldest entries. */
const MAX_FILES = 200

/** Empty day record: every generated field starts pending. */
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

/** Add a sparse delta array into a 48-bucket target position by position. */
function addHourBuckets(target: number[], delta: number[]): number[] {
  for (let i = 0; i < delta.length && i < target.length; i++) target[i] += delta[i] ?? 0
  return target
}

/** Add Record counts key by key. */
function addModelCalls(target: Record<string, number>, delta: Record<string, number>): void {
  for (const [key, value] of Object.entries(delta)) target[key] = (target[key] ?? 0) + value
}

/** Add or deduct each numeric field (callers guarantee deductions never go negative). */
function addNumbers(target: DayStats, delta: DayStats): void {
  target.sessions += delta.sessions
  target.userMessages += delta.userMessages
  target.toolCalls += delta.toolCalls
}

/**
 * Pure core of merge: fold a stats delta and session projections into the previous record.
 *
 * previousById carries the previous projection counts for the same sessionId: when upserting an existing session the old
 * counts are deducted first and the new projection added, so replays never double-count. Generated fields (brief/detail
 * with their status and timestamps) are preserved as-is. The previous record is never mutated in place.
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
    // Replay anti-double-count: deduct the previous projection first, then add the new one.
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
      // Files are a deduped set with no per-session ownership recorded: deducting them here
      // would drop paths still contributed by other sessions, so replays only re-add.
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
 * IO wrapper around the milestone domain: open mounts the domain (close is handed to ctx.effect for teardown),
 * reads and writes forward to the days table and global; mergeDay delegates to the pure mergeDayRecord.
 */
export class MilestoneStore {
  private domain?: Domain<typeof milestoneDomain>

  /** Open the milestone domain and register domain.close as a ctx disposal effect. */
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

  /** Read one day record; undefined when missing. */
  async getDay(key: string): Promise<DayRecord | undefined> {
    return this.days().get(key)
  }

  /** Snapshot of the whole table (in-memory read, no extra IO); used by the overview aggregation. */
  listDays(): DayRecord[] {
    return [...this.days().entries()].map(([, record]) => record)
  }

  /** Overwrite one day record. */
  async putDay(record: DayRecord): Promise<void> {
    await this.days().put(record.day, record)
  }

  /**
   * Merge a delta into one day record: statsDelta numbers accumulate and sessionUpserts upsert by id (the replay deduction
 * comes from previousById, normally the per-session previous projection counts kept by the scanner).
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

  /** Read the global cursor (the domain initial when nothing was written yet). */
  async getCursor() {
    return this.domain!.global.get()
  }

  /** Overwrite the global cursor. */
  async putCursor(cursor: GlobalCursor): Promise<void> {
    await this.domain!.global.set(cursor)
  }

  /** Close the domain; the normal teardown path goes through ctx.effect and close is idempotent. */
  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    await domain?.close()
  }
}
