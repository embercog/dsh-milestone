/** Persisted shapes of the milestone domain: day stats, per-day session entries, day records and the global scan watermark. */

/** Generation status of the generated fields (brief/detail). */
export type GenStatus = 'pending' | 'generating' | 'done' | 'failed'

/** Aggregate stats for one day. hourBuckets holds 48 half-hour bucket counts. */
export interface DayStats {
  sessions: number
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: number[]
  files: string[]
}

/** One session entry inside a day record: display facts distilled from that session projection for the day. */
export interface DaySessionEntry {
  id: string
  title: string
  cwd: string
  prompts: string[]
  outcomes: string[]
  startedAt: number
  lastAt: number
}

/**
 * Session upsert supplied by the scanner: the entry itself plus the full counts projection of this replay.
 * counts drives the merge deduct/add cycle and is never persisted (the stored shape stays DaySessionEntry).
 */
export interface SessionUpsertEntry extends DaySessionEntry {
  counts: DayStats
}

/** Full record for one day: aggregate stats plus session entries plus the generated brief/detail. */
export interface DayRecord {
  day: string
  stats: DayStats
  sessions: DaySessionEntry[]
  brief?: string
  detail?: string
  briefStatus: GenStatus
  detailStatus: GenStatus
  briefAt?: number
  detailAt?: number
}

/** A session previous projection on a day: counts feeds replay deduction, entry is the previously written record. */
export interface ProcessedDay {
  counts: DayStats
  entry: DaySessionEntry
}

/** Per-session processing watermark in the cursor: log mtime plus each day previous projection (replay anti-double-count). */
export interface ProcessedEntry {
  mtimeMs: number
  days: Record<string, ProcessedDay>
}

/** Global cursor: last full scan time plus sessionId mapped to its watermark. Values stay compatible with Task 3 legacy bare-number mtimes. */
export interface GlobalCursor {
  lastScanAt: number
  processed: Record<string, ProcessedEntry | number>
}

/** Merge delta: numeric increments against the existing DayStats (hourBuckets may be a sparse array shorter than 48). */
export interface StatsDelta {
  sessions: number
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: number[]
  files: string[]
}

/** Previous projection counts per sessionId, indexed by id; replays use them for reverse deduction so nothing double-counts. */
export type PreviousById = Record<string, SessionUpsertEntry | undefined>
