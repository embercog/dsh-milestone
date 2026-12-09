import type { DayRecord } from './types.js'

/** Accepted format for the date parameter and the regenerate body. */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

type GenKindArg = 'brief' | 'detail'

/** Buffered regenerate request from before the queue mounts. */
export interface RegenerateRequest {
  key: string
  kind: GenKindArg
}

/** The GenQueue subset the routes depend on. */
export interface QueueLike {
  enqueueDays(keys: string[], kinds: GenKindArg[]): void
  start(): Promise<void>
}

/** Route dependencies: the store read subset plus a lazy queue getter (apply creates the queue asynchronously). */
export interface RouteDeps {
  getDay(key: string): Promise<DayRecord | undefined>
  listDays(): DayRecord[]
  getQueue(): QueueLike | undefined
  /** Buffer regenerate requests while the queue is unmounted; the host drains them with flushPending once the queue exists. */
  pushPending?(entry: RegenerateRequest): void
  /** Scan-phase note text; overview uses its return value and omits the field when undefined. */
  scanNote?: () => string | undefined
}

/** Pour buffered regenerate requests into the mounted queue and empty the buffer (the host calls this once after creating the queue). */
export function flushPending(pending: RegenerateRequest[], queue: QueueLike): void {
  for (const entry of pending.splice(0)) queue.enqueueDays([entry.key], [entry.kind])
}

/** Uniform JSON error response (same shape as digest). */
export function jsonError(error: unknown, status = 500): Response {
  const message = error instanceof Error ? error.message : String(error)
  return Response.json({ error: { code: 'MILESTONE_FAILED', message } }, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

function jsonOk(value: unknown): Response {
  return Response.json(value, { headers: { 'cache-control': 'no-store' } })
}

/** GET /api/milestone/overview: read-only aggregation of persisted day records; never triggers a scan. */
export async function handleOverview(deps: RouteDeps): Promise<Response> {
  const records = deps.listDays()
  const totalsModelCalls: Record<string, number> = {}
  const totalsCwdCounts: Record<string, number> = {}
  const totalsHourBuckets = new Array<number>(48).fill(0)
  let totalsUserMessages = 0
  let totalsSessions = 0
  const days = [...records].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    .map((record) => {
      totalsUserMessages += record.stats.userMessages
      totalsSessions += record.stats.sessions
      for (const [model, count] of Object.entries(record.stats.modelCalls)) {
        totalsModelCalls[model] = (totalsModelCalls[model] ?? 0) + count
      }
      for (let i = 0; i < 48; i++) totalsHourBuckets[i] += record.stats.hourBuckets[i] ?? 0
      // cwd counts come from the per-day session entries: one count per session appearance, the data source for the "top working directory" tag.
      for (const session of record.sessions ?? []) {
        if (typeof session.cwd === 'string' && session.cwd.length > 0) {
          totalsCwdCounts[session.cwd] = (totalsCwdCounts[session.cwd] ?? 0) + 1
        }
      }
      return {
        day: record.day,
        userMessages: record.stats.userMessages,
        sessions: record.stats.sessions,
        models: { ...record.stats.modelCalls },
      }
    })
  const body: Record<string, unknown> = {
    days,
    totals: {
      days: days.length,
      userMessages: totalsUserMessages,
      sessions: totalsSessions,
      modelCalls: totalsModelCalls,
      hourBuckets: totalsHourBuckets,
      cwdCounts: totalsCwdCounts,
    },
  }
  const note = deps.scanNote?.()
  if (note !== undefined) body.scanNote = note
  return jsonOk(body)
}

/** GET /api/milestone/day?date=YYYY-MM-DD: returns the DayRecord directly; 400 on invalid dates, 404 when missing. */
export async function handleDay(deps: RouteDeps, date: string | null): Promise<Response> {
  if (!date || !DAY_RE.test(date)) {
    return jsonError(new Error(`invalid date: ${date ?? '(missing)'}`), 400)
  }
  const record = await deps.getDay(date)
  if (!record) return jsonError(new Error(`no record for ${date}`), 404)
  return jsonOk(record)
}

/**
 * POST /api/milestone/regenerate: enqueue one generation and try to consume it immediately.
 * While the queue is unmounted the request buffers via pushPending (flushed once apply creates the queue) instead of being silently dropped.
 */
export async function handleRegenerate(deps: RouteDeps, body: unknown): Promise<Response> {
  const input = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}
  const date = input.date
  const kind = input.kind
  if (typeof date !== 'string' || !DAY_RE.test(date)) {
    return jsonError(new Error(`invalid date: ${String(date)}`), 400)
  }
  if (kind !== 'brief' && kind !== 'detail') {
    return jsonError(new Error(`invalid kind: ${String(kind)}`), 400)
  }
  const queue = deps.getQueue()
  if (queue) {
    queue.enqueueDays([date], [kind])
    void queue.start()
  } else {
    deps.pushPending?.({ key: date, kind })
  }
  return jsonOk({ ok: true })
}

/** The three path constants, matching the registration order. */
export const OVERVIEW_PATH = '/api/milestone/overview'
export const DAY_PATH = '/api/milestone/day'
export const REGENERATE_PATH = '/api/milestone/regenerate'

/**
 * Register the three data routes on the shared authenticated channel: ctx.inject waits for connection to mount before registering,
 * avoiding silent 404s when apply activates before connection. Returns whether registration completed on the spot.
 */
export function registerRoutes(ctx: any, deps: RouteDeps): boolean {
  if (typeof ctx.inject !== 'function') return false
  let registered = false
  const dispose = ctx.inject(['connection'], (connectionCtx: any) => {
    const connection = connectionCtx.connection
    if (typeof connection?.fetch?.register !== 'function') return
    connectionCtx.effect(() => connection.fetch.register({
      path: OVERVIEW_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          return await handleOverview(deps)
        } catch (error) {
          return jsonError(error)
        }
      },
    }))
    connectionCtx.effect(() => connection.fetch.register({
      path: DAY_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        try {
          return await handleDay(deps, new URL(request.url).searchParams.get('date'))
        } catch (error) {
          return jsonError(error)
        }
      },
    }))
    connectionCtx.effect(() => connection.fetch.register({
      path: REGENERATE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        try {
          let body: unknown
          try {
            body = await request.json()
          } catch {
            body = {}
          }
          return await handleRegenerate(deps, body)
        } catch (error) {
          return jsonError(error)
        }
      },
    }))
    registered = true
  })
  if (typeof dispose === 'function') ctx.effect(() => dispose)
  if (!registered) console.log('dsh-milestone: web routes pending connection')
  return registered
}
