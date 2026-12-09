import { describe, expect, it } from 'vitest'
import { normalizeEvents, scanDayCorpus, selectCandidates } from '../src/scanner.js'
import { dayKey } from '../src/dayjs.js'
import type { GlobalCursor, ProcessedEntry, SessionUpsertEntry } from '../src/types.js'

const TZ = 'Asia/Shanghai'
const TODAY_UTC = (() => {
  // Today local day: anchor at UTC noon, pick that day, then convert to ms (candidates only compare dayKeys).
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12)
})()

function fakeCtx(opts: { live?: string[] } = {}): any {
  return {
    sessions: { list: () => (opts.live ?? []).map(id => ({ id })) },
    sessionQuery: {
      listSessions: async () => [],
      listEvents: async (_id: string) => [],
    },
  }
}

function cursorWith(processed: Record<string, ProcessedEntry>): GlobalCursor {
  return { lastScanAt: 1, processed }
}

describe('selectCandidates', () => {
  it('今天创建的会话是确定候选', () => {
    const ctx = fakeCtx()
    const records = [{ header: { id: 'a', title: 'A', cwd: '/w', createdAt: TODAY_UTC - 3600_000 } }]
    const candidates = selectCandidates(ctx, records, cursorWith({}), { timezone: TZ })
    expect(candidates.map(c => c.id)).toEqual(['a'])
  })

  it('日志 mtime 晚于水位或存活中的会话按新到旧排列', () => {
    const ctx = fakeCtx({ live: ['live-one'] })
    ctx.logIndex = new Map([
      ['old', { mtimeMs: 1000, sizeBytes: 10 }],
      ['touched', { mtimeMs: 5000, sizeBytes: 20 }],
      ['live-one', { mtimeMs: 2000, sizeBytes: 30 }],
    ])
    const records = [
      { header: { id: 'old', title: '', cwd: '/w', createdAt: TODAY_UTC - 90 * 86400_000 } },
      { header: { id: 'touched', title: '', cwd: '/w', createdAt: TODAY_UTC - 90 * 86400_000 } },
      { header: { id: 'live-one', title: '', cwd: '/w', createdAt: TODAY_UTC - 90 * 86400_000 } },
      { header: { id: 'quiet', title: '', cwd: '/w', createdAt: TODAY_UTC - 90 * 86400_000 } },
    ]
    const cursor = cursorWith({
      old: { mtimeMs: 1000, days: {} },
      touched: { mtimeMs: 1000, days: {} },
      quiet: { mtimeMs: 5000, days: {} },
    })
    const candidates = selectCandidates(ctx, records, cursor, { timezone: TZ })
    expect(candidates.map(c => c.id)).toEqual(['touched', 'live-one'])
  })

  it('mtime 未越过水位的会话不是候选', () => {
    const ctx = fakeCtx()
    const records = [{ header: { id: 'idle', title: '', cwd: '/w', createdAt: 0 } }]
    const cursor = cursorWith({ idle: { mtimeMs: 500, days: {} } })
    expect(selectCandidates(ctx, records, cursor, { timezone: TZ })).toEqual([])
  })

  it('子代理会话默认排除', () => {
    const ctx = fakeCtx({ live: ['sub', 'main'] })
    const records = [
      { header: { id: 'sub', title: '', cwd: '/w', origin: 'subagent' } },
      { header: { id: 'main', title: '', cwd: '/w' } },
    ]
    const candidates = selectCandidates(ctx, records, cursorWith({}), { timezone: TZ })
    expect(candidates.map(c => c.id)).toEqual(['main'])
  })

  it('scope=current-cwd 只保留宿主进程工作目录下的会话', () => {
    const ctx = fakeCtx({ live: ['in', 'out', 'sub'] })
    const records = [
      { header: { id: 'in', title: '', cwd: process.cwd(), createdAt: TODAY_UTC - 3600_000 } },
      { header: { id: 'out', title: '', cwd: '/elsewhere', createdAt: TODAY_UTC - 3600_000 } },
    ]
    const candidates = selectCandidates(ctx, records, cursorWith({}), { timezone: TZ, scope: 'current-cwd' })
    expect(candidates.map(c => c.id)).toEqual(['in'])
  })
})

describe('normalizeEvents', () => {
  it('filterEvents 的 SessionEventSearchDocument（type/time/text）映射为 ProjectEvent', () => {
    const events = normalizeEvents([
      { sessionId: 's', seq: 1, type: 'user/message', time: 100, surface: 'current', text: 'hi' },
      { sessionId: 's', seq: 2, type: 'assistant/message', time: 200, surface: 'current', text: 'yo' },
      { sessionId: 's', seq: 3, type: 'meta', time: 300, surface: 'log-only', text: '' },
      null,
    ])
    expect(events).toEqual([
      { type: 'user/message', ts: 100, text: 'hi' },
      { type: 'assistant/message', ts: 200, text: 'yo' },
      { type: 'meta', ts: 300, text: '' },
    ])
  })

  it('readSession 原始事件：assistant 消息带上最近 request/header 的 model', () => {
    const events = normalizeEvents([
      {
        type: 'request/header', seq: 0, time: 90,
        data: { header: { config: { provider: 'deepseek', model: 'glm-5.3' } }, reason: 'initial' },
      },
      {
        type: 'user/message', seq: 1, time: 100,
        data: { role: 'user', content: [{ type: 'text', text: ' 问题一 ' }, { type: 'text', text: '补充' }] },
      },
      {
        type: 'assistant/message', seq: 2, time: 200,
        data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'x' }, { type: 'text', text: '回答' }] } },
      },
      {
        type: 'tool/call', seq: 3, time: 300,
        data: { name: 'write', arguments: '{"file_path":"/w/a.ts"}' },
      },
    ])
    expect(events).toEqual([
      { type: 'user/message', ts: 100, text: '问题一\n补充' },
      { type: 'assistant/message', ts: 200, text: '回答', model: 'glm-5.3' },
      { type: 'tool/call', ts: 300, tool: 'write', target: ['/w/a.ts'] },
    ])
  })

  it('readSession 原始事件：后续 request/header 切换 model 后按新 model 归因', () => {
    const events = normalizeEvents([
      {
        type: 'request/header', seq: 0, time: 90,
        data: { header: { config: { provider: 'p', model: 'glm-5.3' } }, reason: 'initial' },
      },
      {
        type: 'assistant/message', seq: 1, time: 100,
        data: { message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } },
      },
      {
        type: 'request/header', seq: 2, time: 110,
        data: { header: { config: { provider: 'p', model: 'glm-5' } }, reason: 'change' },
      },
      {
        type: 'assistant/message', seq: 3, time: 120,
        data: { message: { role: 'assistant', content: [{ type: 'text', text: 'b' }] } },
      },
    ])
    expect(events.map(e => [e.type, e.model])).toEqual([
      ['assistant/message', 'glm-5.3'],
      ['assistant/message', 'glm-5'],
    ])
  })

  it('readSession 原始事件：request/context 的 model 作为无 header 时的回退', () => {
    const events = normalizeEvents([
      { type: 'request/context', seq: 0, time: 90, data: { provider: 'p', model: 'glm-5.3' } },
      {
        type: 'assistant/message', seq: 1, time: 100,
        data: { message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } },
      },
    ])
    expect(events[0].model).toBe('glm-5.3')
  })
})

describe('scanDayCorpus', () => {
  // Time-bomb guard: derive "today 09:05" instead of a written date, so the
  // fixtures stay valid after the day they were authored on turns over.
  const now = new Date()
  const D1_0905 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1, 5)
  const DAY = dayKey(D1_0905, TZ)

  function makeStore(cursor: GlobalCursor) {
    const merged: Array<{ day: string; upserts: SessionUpsertEntry[]; previousById: Record<string, SessionUpsertEntry | undefined> }> = []
    let savedCursor: GlobalCursor | undefined
    return {
      merged,
      getSavedCursor: () => savedCursor,
      async getCursor() { return cursor },
      async mergeDay(day: string, _delta: unknown, upserts: SessionUpsertEntry[], previousById: Record<string, SessionUpsertEntry | undefined> = {}) {
        merged.push({ day, upserts, previousById })
      },
      async putCursor(next: GlobalCursor) { savedCursor = next },
    }
  }

  function scanCtx(events: Array<Record<string, unknown>>) {
    return {
      sessionQuery: {
        listSessions: async () => [{ header: { id: 's1', title: 'T', cwd: '/w', createdAt: D1_0905 } }],
        filterEvents: async () => events,
      },
    }
  }

  const fixtureEvents = [
    { sessionId: 's1', seq: 1, type: 'user/message', time: D1_0905, surface: 'current', text: '问题一' },
    { sessionId: 's1', seq: 2, type: 'assistant/message', time: D1_0905 + 120_000, surface: 'current', text: '回答' },
    { sessionId: 's1', seq: 3, type: 'tool/call', time: D1_0905 + 180_000, surface: 'current', text: 'write\n{"file_path":"/w/a.ts"}' },
  ]

  const rawFixtureEvents = [
    {
      type: 'request/header', seq: 0, time: D1_0905 - 1000,
      data: { header: { config: { provider: 'deepseek', model: 'glm-5.3' } }, reason: 'initial' },
    },
    {
      type: 'user/message', seq: 1, time: D1_0905,
      data: { role: 'user', content: [{ type: 'text', text: '问题一' }] },
    },
    {
      type: 'assistant/message', seq: 2, time: D1_0905 + 120_000,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } },
    },
    {
      type: 'tool/call', seq: 3, time: D1_0905 + 180_000,
      data: { name: 'write', arguments: '{"file_path":"/w/a.ts"}' },
    },
  ]

  it('readSession 可用时优先走原始日志并统计 modelCalls', async () => {
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const ctx = {
      sessionQuery: {
        listSessions: async () => [{ header: { id: 's1', title: 'T', cwd: '/w', createdAt: D1_0905 } }],
        readSession: async () => ({ events: rawFixtureEvents }),
        filterEvents: async () => { throw new Error('readSession path must win') },
      },
    }
    const outcome = await scanDayCorpus(ctx, { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    expect(outcome.scanned).toBe(1)
    const call = store.merged[0]
    expect(call.upserts[0].counts.userMessages).toBe(1)
    expect(call.upserts[0].counts.toolCalls).toBe(1)
    expect(call.upserts[0].counts.modelCalls).toEqual({ 'glm-5.3': 1 })
    expect(call.upserts[0].counts.files).toEqual(['/w/a.ts'])
    const saved = store.getSavedCursor()!
    expect(saved.processed.s1!.days[DAY].counts.modelCalls).toEqual({ 'glm-5.3': 1 })
  })

  it('投影回写 mergeDay 并把 counts/entry 持久化进游标', async () => {
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const outcome = await scanDayCorpus(scanCtx(fixtureEvents), { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    expect(outcome.scanned).toBe(1)
    expect(outcome.daysTouched).toEqual([DAY])
    expect(store.merged).toHaveLength(1)
    const call = store.merged[0]
    expect(call.upserts[0].counts.userMessages).toBe(1)
    expect(call.upserts[0].counts.toolCalls).toBe(1)
    expect(call.upserts[0].counts.files).toEqual(['/w/a.ts'])
    // The query projection exposes no model, so modelCalls wait for Task 8 to fill from raw event data.
    expect(call.upserts[0].counts.modelCalls).toEqual({})
    expect(call.previousById).toEqual({})
    const saved = store.getSavedCursor()!
    const entry = saved.processed.s1
    expect(typeof entry).toBe('object')
    expect(entry.days[DAY].counts.userMessages).toBe(1)
    expect(entry.days[DAY].entry.prompts).toEqual(['问题一'])
  })

  it('Task 3 存量纯数字水位的游标可重放且带旧投影扣减', async () => {
    const counts = { sessions: 1, userMessages: 1, toolCalls: 0, modelCalls: {}, hourBuckets: new Array(48).fill(0), files: [] }
    const priorEntry = { id: 's1', title: 'T', cwd: '/w', prompts: ['问题一'], outcomes: [], startedAt: D1_0905, lastAt: D1_0905 }
    const store = makeStore({
      lastScanAt: 1,
      processed: { s1: { mtimeMs: 100, days: { [DAY]: { counts, entry: priorEntry } } }, legacy: 42 },
    })
    // A session with a legacy numeric watermark no longer fires the mtime signal but still scans when created today; previousById carries the old projection as usual.
    const ctx = {
      sessionQuery: {
        listSessions: async () => [{ header: { id: 's1', title: 'T', cwd: '/w', createdAt: D1_0905 } }],
        filterEvents: async () => fixtureEvents,
      },
    }
    await scanDayCorpus(ctx, { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    const call = store.merged[0]
    expect(call.previousById.s1).toBeDefined()
    expect(call.previousById.s1!.counts.userMessages).toBe(1)
    // A session with a legacy numeric watermark is promoted to the object shape in the cursor with its watermark preserved.
    expect(store.getSavedCursor()!.processed.legacy).toEqual({ mtimeMs: 42, days: {} })
  })

  it('空投影也推进水位', async () => {
    const ctx = {
      sessionQuery: {
        listSessions: async () => [{ header: { id: 'mute', title: '', cwd: '/w', createdAt: D1_0905 } }],
        filterEvents: async () => [],
      },
    }
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const outcome = await scanDayCorpus(ctx, { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    expect(outcome.scanned).toBe(0)
    expect(outcome.daysTouched).toEqual([])
    expect(store.getSavedCursor()!.processed.mute).toBeDefined()
    expect(store.getSavedCursor()!.processed.mute.days).toEqual({})
  })

  it('重放时从游标取上次投影构造 previousById 防双算', async () => {
    const counts = { sessions: 1, userMessages: 1, toolCalls: 0, modelCalls: { 'glm-5.3': 1 }, hourBuckets: new Array(48).fill(0), files: [] }
    const priorEntry = { id: 's1', title: 'T', cwd: '/w', prompts: ['问题一'], outcomes: ['回答'], startedAt: D1_0905, lastAt: D1_0905 + 120_000 }
    const store = makeStore({
      lastScanAt: 1,
      processed: { s1: { mtimeMs: 100, days: { [DAY]: { counts, entry: priorEntry } } } },
    })
    // One user message was added: the replay must deduct the old projection first, then add the new one.
    const events = [...fixtureEvents, { type: 'user/message', time: D1_0905 + 600_000, text: '问题二' }]
    await scanDayCorpus(scanCtx(events), { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    const call = store.merged[0]
    expect(call.previousById.s1).toBeDefined()
    expect(call.previousById.s1!.counts.userMessages).toBe(1)
    expect(call.previousById.s1!.prompts).toEqual(['问题一'])
    expect(call.upserts[0].counts.userMessages).toBe(2)
  })

  it('reads 预算触顶时 stopped=reads 且不读后续候选', async () => {
    const ctx = {
      sessionQuery: {
        listSessions: async () => [
          { header: { id: 'a', title: '', cwd: '/w', createdAt: D1_0905 } },
          { header: { id: 'b', title: '', cwd: '/w', createdAt: D1_0905 } },
        ],
        filterEvents: async () => fixtureEvents,
      },
    }
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const outcome = await scanDayCorpus(ctx, { timezone: TZ, maxSessionReads: 1, maxLogBytes: 1000, scanBudgetMs: 1000 }, store)
    expect(outcome.scanned).toBe(1)
    expect(outcome.stopped).toBe('reads')
    expect(store.merged).toHaveLength(1)
  })

  it('超限日志计 skipped 且不读', async () => {
    const ctx = {
      logIndex: new Map([['big', { mtimeMs: D1_0905, sizeBytes: 100 }]]),
      sessionQuery: {
        listSessions: async () => [{ header: { id: 'big', title: '', cwd: '/w', createdAt: D1_0905 } }],
        filterEvents: async () => { throw new Error('must not read') },
      },
    }
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const outcome = await scanDayCorpus(ctx, { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1, scanBudgetMs: 1000 }, store)
    expect(outcome.skipped).toBe(1)
    expect(outcome.scanned).toBe(0)
  })

  it('时间预算耗尽报 stopped=time', async () => {
    const store = makeStore({ lastScanAt: 0, processed: {} })
    const outcome = await scanDayCorpus(scanCtx(fixtureEvents), { timezone: TZ, maxSessionReads: 4, maxLogBytes: 1000, scanBudgetMs: -1 }, store)
    expect(outcome.stopped).toBe('time')
    expect(outcome.scanned).toBe(0)
  })
})
