import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPending, handleDay, handleOverview, handleRegenerate, registerRoutes } from '../src/routes.js'
import { scanNoteText } from '../src/scanner.js'
import type { RegenerateRequest, RouteDeps } from '../src/routes.js'
import type { DayRecord } from '../src/types.js'

function makeRecord(day: string, overrides: Partial<DayRecord> = {}): DayRecord {
  return {
    day,
    stats: {
      sessions: 1, userMessages: 3, toolCalls: 2,
      modelCalls: { 'glm-5.3-flash': 4 },
      hourBuckets: new Array<number>(48).fill(0), files: [],
    },
    sessions: [],
    briefStatus: 'pending',
    detailStatus: 'pending',
    ...overrides,
  }
}

function sessionEntry(id: string, cwd: string): DayRecord['sessions'][number] {
  return { id, title: `t-${id}`, cwd, prompts: [], outcomes: [], startedAt: 1, lastAt: 2 }
}

interface FakeQueue {
  enqueued: Array<{ keys: string[]; kinds: string[] }>
  started: number
  buffered: RegenerateRequest[]
}

function makeDeps(records: Record<string, DayRecord>, scanNote?: string, withQueue = true) {
  const queue: FakeQueue = { enqueued: [], started: 0, buffered: [] }
  const deps: RouteDeps = {
    getDay: async (key) => records[key],
    listDays: () => Object.values(records),
    scanNote: scanNote === undefined ? undefined : () => scanNote,
    getQueue: withQueue ? () => ({
      enqueueDays: (keys, kinds) => { queue.enqueued.push({ keys, kinds }) },
      start: async () => { queue.started++ },
    }) : () => undefined,
    pushPending: (entry) => { queue.buffered.push(entry) },
  }
  return { deps, queue }
}

describe('milestone fetch routes', () => {
  let records: Record<string, DayRecord>

  beforeEach(() => {
    records = {
      '2026-11-10': makeRecord('2026-11-10', {
        stats: {
          sessions: 2, userMessages: 5, toolCalls: 3,
          modelCalls: { 'glm-5.3-flash': 6, 'glm-5': 1 },
          hourBuckets: (() => { const b = new Array<number>(48).fill(0); b[10] = 2; return b })(),
          files: [],
        },
        briefStatus: 'done', brief: 'brief text',
      }),
      '2026-11-11': makeRecord('2026-11-11'),
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('overview', () => {
    it('aggregates per-day entries and totals, sorted descending', async () => {
      const { deps } = makeDeps(records)
      const response = await handleOverview(deps)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const body = await response.json() as any
      expect(body.days.map((d: any) => d.day)).toEqual(['2026-11-11', '2026-11-10'])
      expect(body.days[0]).toEqual({
        day: '2026-11-11', userMessages: 3, sessions: 1,
        models: { 'glm-5.3-flash': 4 },
      })
      expect(body.totals).toEqual({
        days: 2, userMessages: 8, sessions: 3,
        modelCalls: { 'glm-5.3-flash': 10, 'glm-5': 1 },
        hourBuckets: (() => { const b = new Array<number>(48).fill(0); b[10] = 2; return b })(),
        cwdCounts: {},
      })
      expect('scanNote' in body).toBe(false)
    })

    it('totals 聚合各天 sessions 的 cwdCounts 作为主力工作目录数据源', async () => {
      records['2026-11-10'].sessions = [sessionEntry('a', '/w'), sessionEntry('b', '/w'), sessionEntry('c', '/other')]
      records['2026-11-11'].sessions = [sessionEntry('d', '/w')]
      const { deps } = makeDeps(records)
      const body = await (await handleOverview(deps)).json() as any
      expect(body.totals.cwdCounts).toEqual({ '/w': 3, '/other': 1 })
    })

    it('includes scanNote when provided', async () => {
      const { deps } = makeDeps({}, 'skipped 3')
      const body = await (await handleOverview(deps)).json() as any
      expect(body.scanNote).toBe('skipped 3')
    })

    it('scan 提前结束时 overview 携带 scanNoteText 生成的提示', async () => {
      const note = scanNoteText({ scanned: 5, skipped: 2, stopped: 'reads' })
      expect(note).toContain('读取预算')
      const { deps } = makeDeps({}, note)
      const body = await (await handleOverview(deps)).json() as any
      expect(body.scanNote).toBe(note)
    })

    it('scanNote getter 返回 undefined 时不携带该字段', async () => {
      const { deps } = makeDeps({}, undefined)
      deps.scanNote = () => scanNoteText({ scanned: 5, skipped: 0 })
      const body = await (await handleOverview(deps)).json() as any
      expect('scanNote' in body).toBe(false)
    })

    it('returns empty totals when nothing is on disk', async () => {
      const { deps } = makeDeps({})
      const body = await (await handleOverview(deps)).json() as any
      expect(body.days).toEqual([])
      expect(body.totals).toEqual({
        days: 0, userMessages: 0, sessions: 0, modelCalls: {},
        hourBuckets: new Array<number>(48).fill(0),
        cwdCounts: {},
      })
    })
  })

  describe('day', () => {
    it('returns the stored record as-is', async () => {
      const { deps } = makeDeps(records)
      const response = await handleDay(deps, '2026-11-10')
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const body = await response.json() as any
      expect(body.day).toBe('2026-11-10')
      expect(body.briefStatus).toBe('done')
      expect(body.brief).toBe('brief text')
    })

    it('rejects malformed dates with 400', async () => {
      const { deps } = makeDeps(records)
      for (const date of ['not-a-date', '2026-1-1', '2026-11-10 ', '20261110']) {
        const response = await handleDay(deps, date)
        expect(response.status).toBe(400)
        const body = await response.json() as any
        expect(body.error).toBeDefined()
      }
    })

    it('returns 404 when the day is not on disk', async () => {
      const { deps } = makeDeps(records)
      const response = await handleDay(deps, '2026-01-01')
      expect(response.status).toBe(404)
      const body = await response.json() as any
      expect(body.error).toBeDefined()
    })
  })

  describe('regenerate', () => {
    it('enqueues and starts the queue immediately', async () => {
      const { deps, queue } = makeDeps(records)
      const response = await handleRegenerate(deps, { date: '2026-11-10', kind: 'brief' })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ ok: true })
      expect(queue.enqueued).toEqual([{ keys: ['2026-11-10'], kinds: ['brief'] }])
      expect(queue.started).toBe(1)
    })

    it('rejects malformed dates and kinds with 400', async () => {
      const { deps, queue } = makeDeps(records)
      for (const body of [
        { date: 'bad', kind: 'brief' },
        { date: '2026-11-10', kind: 'summary' },
        { date: '2026-11-10' },
        { kind: 'brief' },
        'not an object',
      ]) {
        const response = await handleRegenerate(deps, body as any)
        expect(response.status).toBe(400)
        expect((await response.json() as any).error).toBeDefined()
      }
      expect(queue.enqueued).toEqual([])
      expect(queue.started).toBe(0)
    })

    it('buffers the request when the queue is not mounted yet', async () => {
      const { deps, queue } = makeDeps(records, undefined, false)
      const response = await handleRegenerate(deps, { date: '2026-11-10', kind: 'detail' })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(queue.buffered).toEqual([{ key: '2026-11-10', kind: 'detail' }])
    })

    it('flushes buffered requests into the queue once it mounts', () => {
      const { queue } = makeDeps(records)
      const pending: RegenerateRequest[] = [
        { key: '2026-11-10', kind: 'brief' },
        { key: '2026-11-09', kind: 'detail' },
      ]
      flushPending(pending, {
        enqueueDays: (keys, kinds) => { queue.enqueued.push({ keys, kinds }) },
        start: async () => { queue.started++ },
      })
      expect(pending).toEqual([])
      expect(queue.enqueued).toEqual([
        { keys: ['2026-11-10'], kinds: ['brief'] },
        { keys: ['2026-11-09'], kinds: ['detail'] },
      ])
    })

    it('still returns ok:true when the queue is not mounted yet', async () => {
      const deps: RouteDeps = {
        getDay: async () => undefined,
        listDays: () => [],
        getQueue: () => undefined,
      }
      const response = await handleRegenerate(deps, { date: '2026-11-10', kind: 'detail' })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
    })
  })

  describe('registerRoutes', () => {
    function makeCtx(withConnection: boolean) {
      const registrations: any[] = []
      const effects: Array<() => () => void> = []
      const connectionCtx = withConnection ? {
        connection: {
          fetch: {
            register: vi.fn((entry: any) => { registrations.push(entry) }),
          },
        },
        effect: (fn: () => any) => { effects.push(fn()) },
      } : undefined
      const ctx = {
        inject: vi.fn((_services: string[], cb: (c: any) => void) => {
          if (connectionCtx) cb(connectionCtx)
          return () => { effects.length = 0 }
        }),
        effect: (fn: () => () => void) => { effects.push(fn) },
      }
      return { ctx, connectionCtx, registrations, effects }
    }

    it('registers three routes when connection is mounted', () => {
      const { deps } = makeDeps(records)
      const { ctx, registrations } = makeCtx(true)
      expect(registerRoutes(ctx as any, deps)).toBe(true)
      expect(registrations.map(r => r.path)).toEqual([
        '/api/milestone/overview', '/api/milestone/day', '/api/milestone/regenerate',
      ])
      expect(registrations.map(r => r.methods[0])).toEqual(['GET', 'GET', 'POST'])
    })

    it('returns false and logs when connection is not mounted yet', () => {
      const { deps } = makeDeps(records)
      const { ctx } = makeCtx(false)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      expect(registerRoutes(ctx as any, deps)).toBe(false)
      expect(log).toHaveBeenCalled()
    })

    it('wires the registered fetch handlers to the handlers', async () => {
      const { deps } = makeDeps(records)
      const { ctx, registrations } = makeCtx(true)
      registerRoutes(ctx as any, deps)
      const dayEntry = registrations.find(r => r.path === '/api/milestone/day')
      const response = await dayEntry.fetch(new Request('http://x/api/milestone/day?date=2026-11-10'))
      expect(response.status).toBe(200)
      expect(((await response.json()) as any).day).toBe('2026-11-10')
    })
  })
})
