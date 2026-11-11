import type { DayRecord } from './types.js'

/** date 参数与 regenerate body 的合法格式。 */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

type GenKindArg = 'brief' | 'detail'

/** regenerate 请求在 queue 挂载前的缓冲条目。 */
export interface RegenerateRequest {
  key: string
  kind: GenKindArg
}

/** 队列依赖的 GenQueue 子集。 */
export interface QueueLike {
  enqueueDays(keys: string[], kinds: GenKindArg[]): void
  start(): Promise<void>
}

/** 路由依赖：store 的读取子集 + queue 的懒取取器（queue 由 apply 异步创建）。 */
export interface RouteDeps {
  getDay(key: string): Promise<DayRecord | undefined>
  listDays(): DayRecord[]
  getQueue(): QueueLike | undefined
  /** queue 未挂载时缓冲 regenerate 请求；宿主在 queue 创建后用 flushPending 消费。 */
  pushPending?(entry: RegenerateRequest): void
  /** 扫描阶段的提示文案；overview 取其返回值，undefined 时不携带该字段。 */
  scanNote?: () => string | undefined
}

/** 把缓冲的 regenerate 请求灌入已挂载的队列并清空缓冲（宿主创建 queue 后调用一次）。 */
export function flushPending(pending: RegenerateRequest[], queue: QueueLike): void {
  for (const entry of pending.splice(0)) queue.enqueueDays([entry.key], [entry.kind])
}

/** 统一 JSON 错误响应（digest 同款形态）。 */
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

/** GET /api/milestone/overview：只读已落盘天记录的聚合，不触发扫描。 */
export async function handleOverview(deps: RouteDeps): Promise<Response> {
  const records = deps.listDays()
  const totalsModelCalls: Record<string, number> = {}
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
    },
  }
  const note = deps.scanNote?.()
  if (note !== undefined) body.scanNote = note
  return jsonOk(body)
}

/** GET /api/milestone/day?date=YYYY-MM-DD：DayRecord 直出，非法 400，缺失 404。 */
export async function handleDay(deps: RouteDeps, date: string | null): Promise<Response> {
  if (!date || !DAY_RE.test(date)) {
    return jsonError(new Error(`invalid date: ${date ?? '(missing)'}`), 400)
  }
  const record = await deps.getDay(date)
  if (!record) return jsonError(new Error(`no record for ${date}`), 404)
  return jsonOk(record)
}

/**
 * POST /api/milestone/regenerate：入队一种生成并立即尝试消费。
 * queue 尚未挂载时经 pushPending 缓冲（apply 创建 queue 后 flush），不再静默丢弃。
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

/** 三个路径常量，与注册顺序一致。 */
export const OVERVIEW_PATH = '/api/milestone/overview'
export const DAY_PATH = '/api/milestone/day'
export const REGENERATE_PATH = '/api/milestone/regenerate'

/**
 * 在共享的认证通道上注册三个数据路由：ctx.inject 等待 connection 挂载后再注册，
 * 避免 apply 早于 connection 激活时静默 404。返回是否已当场注册完成。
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
