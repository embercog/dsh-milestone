import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dayKey } from './dayjs.js'
import { projectSessionEvents } from './project.js'
import type { ProjectEvent } from './project.js'
import type { DayStats, GlobalCursor, ProcessedDay, ProcessedEntry, SessionUpsertEntry, StatsDelta } from './types.js'

/** Loose structural type of the host ctx for the scanner: only the faces actually used are declared, avoiding an exact dependency on dsh types. */
export interface ScannerCtx {
  sessionQuery: {
    listSessions(scope?: undefined): Promise<Array<Record<string, any>>>
    // Main semantic-document path: SessionEventSearchDocument = SessionEventRecord + text (no model/role/tool/target).
    filterEvents(sessionId: string, filters?: readonly unknown[]): Promise<unknown>
    listEvents?(id: string): Promise<unknown>
  }
  sessions?: { list(): Array<{ id: string }> }
  get?(key: string): unknown
  dshHomePath?: unknown
  /** Log index injectable by tests or the host; when present the file-tree walk is skipped. */
  logIndex?: Map<string, { mtimeMs: number; sizeBytes: number }>
}

/** The scanner cost-budget config face (from DEFAULT_CONFIG in config.ts). */
export interface ScannerCfg {
  timezone?: string
  includeSubagents?: boolean
  maxSessionReads: number
  maxLogBytes: number
  scanBudgetMs: number
  yieldBetweenReads?: boolean
}

/** One scan result: read/skip counts, stop reason and the days touched. */
export interface ScanOutcome {
  scanned: number
  skipped: number
  stopped?: 'reads' | 'time'
  daysTouched: string[]
}

/** Candidate session: listSessions header fields plus byte size and mtime from the log index. */
export interface ScanCandidate {
  id: string
  title: string
  cwd: string
  createdAt?: number
  logBytes?: number
  logMtimeMs?: number
}

/** One session log index entry. */
interface LogIndexEntry {
  mtimeMs: number
  sizeBytes: number
}

/** Loose view of a sessionQuery header record. */
interface HeaderRecord {
  header?: Record<string, any>
}

/**
 * Walk the DSH session log tree and build a sessionId to { mtimeMs, sizeBytes } index.
 * Only existence and size are used, never log contents; any error returns undefined so candidates degrade to
 * creation time plus the liveness signal (same semantics as the session-digest storeIndex).
 */
export function logIndex(ctx: ScannerCtx): Map<string, LogIndexEntry> | undefined {
  // Cordis contexts throw on property access for un-injected services, so every
  // service read goes through ctx.get (optional reach); the bare property is a
  // test-only hook that only exists on plain mock objects.
  const injected = typeof ctx.get === 'function' ? ctx.get('logIndex') : ctx.logIndex
  if (injected instanceof Map) return injected as Map<string, LogIndexEntry>
  try {
    const homePath = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined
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
          // Sessions without a written log yet fall back to the liveness signal.
        }
      }
    }
    return index.size > 0 ? index : undefined
  } catch {
    return undefined
  }
}

/** Read the host live-session id set; undefined when unavailable. */
function liveSessionIds(ctx: ScannerCtx): Set<string> | undefined {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
    if (typeof (sessions as ScannerCtx['sessions'])?.list !== 'function') return undefined
    return new Set((sessions as { list(): Array<{ id: string }> }).list().map(s => String(s.id)))
  } catch {
    return undefined
  }
}

/** Read the session watermark mtime from the cursor, compatible with Task 3 legacy bare-number values. */
function processedMtime(cursor: GlobalCursor, id: string): number {
  const entry = cursor.processed[id]
  if (typeof entry === 'number') return entry
  return entry?.mtimeMs ?? 0
}

/** Fetch the session previous projection from the cursor; legacy bare-number watermarks (no projection) return undefined. */
function asProcessedEntry(cursor: GlobalCursor, id: string): ProcessedEntry | undefined {
  const entry = cursor.processed[id]
  return entry && typeof entry === 'object' ? entry : undefined
}

/**
 * Three-signal candidate selection: created today, currently live, or log mtime newer than the last processed watermark.
 * Determined candidates come first, the rest ordered by mtime newest-first; subagent sessions are excluded by default.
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
 * sessionQuery filterEvents semantic documents (SessionEventSearchDocument) mapped to ProjectEvent.
 * Real fields: { sessionId, seq, type, time, surface, text }; text is the already-extracted semantic text.
 *
 * Known gap: the query projection does not expose model; it lives inside the raw assistant/message event data and
 * is only obtainable through corpus raw-event reads. No field is invented here: normalize produces no model,
 * so projectSessionEvents cannot count modelCalls on the semantic-document path. The Task 8 fix is to
 * also pull data.model from raw events for assistant/message documents at this layer (or wire it once the host exposes it),
 * then fill the model field into ProjectEvent; the projection rules stay untouched.
 * Tool names and file paths are parsed from tool/call document text (`name\n{json}`); see project.ts.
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

/** Projection [bucket, count] pairs mapped to a sparse count array of length 48. */
function denseHourBuckets(pairs: Array<[number, number]>): number[] {
  const buckets = new Array<number>(48).fill(0)
  for (const [bucket, count] of pairs) {
    if (bucket >= 0 && bucket < 48) buckets[bucket] += count
  }
  return buckets
}

/** Projection counts mapped to the full counts a SessionUpsertEntry carries (sessions counts one per day). */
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

/** Empty stats delta: all numbers ride on the upsert counts, easing replay deduction. */
function zeroDelta(): StatsDelta {
  return { sessions: 0, userMessages: 0, toolCalls: 0, modelCalls: {}, hourBuckets: [], files: [] }
}

/**
 * Full incremental scan entry: pick candidates by the three signals, read and project each session, merge day by day.
 *
 * Anti-double-count: each session previous projection counts and entry are persisted under cursor.processed[id].days;
 * if a crash lands after mergeDay but before the cursor write-back, the restart replay takes the previous projection
 * from the cursor as previousById, deducts it and adds this projection, so stats never double-count. The cursor is written back once, at scan completion only.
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
  console.log(`dsh-milestone: scan sessions=${records.length} candidates=${candidates.length} index=${typeof ctx.get === 'function' ? 'resolved-via-get' : String(ctx.logIndex?.size ?? 'n/a')}`)
  const deadline = Date.now() + cfg.scanBudgetMs
  let reads = 0
  let scanned = 0
  let skipped = 0
  let stopped: ScanOutcome['stopped']
  const daysTouched = new Set<string>()
  // Legacy Task 3 cursors: processed values may be bare-number watermarks, so narrow them to the object shape before incremental maintenance.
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
      // The main path uses filterEvents semantic documents (which carry text); an empty filter takes all documents,
      // and day attribution is handled by the projection splitting on event ts. listEvents only has metadata like {type,time,surface}.
      documents = await ctx.sessionQuery.filterEvents(item.id, [])
    } catch (error) {
      console.log(`dsh-milestone: filterEvents failed for ${item.id}:`, error instanceof Error ? error.message : error)
      continue
    }
    reads++
    const projection = projectSessionEvents(
      item.id, item.title, item.cwd, normalizeEvents(documents), cfg.timezone)
    if (reads <= 3) console.log(`dsh-milestone: ${item.id} docs=${Array.isArray(documents) ? documents.length : 'n/a'} days=${[...projection.entries.keys()].join(',') || 'none'}`)
    // Empty projections (no semantic events with ts) still advance the watermark so such sessions are not re-read on every start.
    const nextDays: Record<string, ProcessedDay> = {}
    const previous = processed[item.id]
    for (const [day, p] of projection.entries) {
      const counts = upsertCounts(p.counts)
      const upsert: SessionUpsertEntry = { ...p.entry, counts }
      // Replay anti-double-count: the session previous projection for that day comes from the cursor as previousById and mergeDay deducts it.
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

/** User-facing note when a scan stops early; undefined after a complete run. */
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
