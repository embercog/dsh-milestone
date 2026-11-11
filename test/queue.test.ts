import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenQueue } from '../src/queue.js'
import type { DayRecord, GenStatus } from '../src/types.js'

function makeRecord(day: string): DayRecord {
  return {
    day,
    stats: {
      sessions: 1, userMessages: 2, toolCalls: 1,
      modelCalls: {}, hourBuckets: new Array<number>(48).fill(0), files: [],
    },
    sessions: [],
    briefStatus: 'pending',
    detailStatus: 'pending',
  }
}

describe('GenQueue', () => {
  let records: Record<string, DayRecord>
  let store: { getDay: any; putDay: any }
  let order: string[]

  beforeEach(() => {
    records = {}
    for (const day of ['2026-11-09', '2026-11-10', '2026-11-11']) records[day] = makeRecord(day)
    order = []
    store = {
      getDay: vi.fn(async (key: string) => records[key]),
      putDay: vi.fn(async (record: DayRecord) => { records[record.day] = record }),
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockGen(behavior: {
    brief?: (record: DayRecord) => Promise<string>
    detail?: (record: DayRecord) => Promise<string>
  }) {
    const brief = vi.fn(async (_ctx: any, _cfg: any, record: DayRecord) => {
      order.push(`brief:${record.day}`)
      if (behavior.brief) return behavior.brief(record)
      return `brief of ${record.day}`
    })
    const detail = vi.fn(async (_ctx: any, _cfg: any, record: DayRecord) => {
      order.push(`detail:${record.day}`)
      if (behavior.detail) return behavior.detail(record)
      return `detail of ${record.day}`
    })
    return { brief, detail }
  }

  async function drain(queue: GenQueue): Promise<void> {
    await queue.start()
  }

  it('按天从新到旧串行执行，与入队顺序无关', async () => {
    const gen = mockGen({})
    const queue = new GenQueue(undefined as any, { queueRetry: 2 } as any, store, gen)
    queue.enqueueDays(['2026-11-09', '2026-11-11', '2026-11-10'], ['brief'])
    await drain(queue)
    expect(order).toEqual([
      'brief:2026-11-11', 'brief:2026-11-10', 'brief:2026-11-09',
    ])
    expect(gen.brief).toHaveBeenCalledTimes(3)
    // Dedupe: repeating the same (day, kind) enqueue runs only once.
    queue.enqueueDays(['2026-11-09'], ['brief'])
    queue.enqueueDays(['2026-11-09'], ['brief'])
    await queue.start()
    expect(gen.brief).toHaveBeenCalledTimes(3)
  })

  it('genStatus 流转 generating 到 done，且记录写入生成值', async () => {
    const gen = mockGen({})
    const queue = new GenQueue(undefined as any, { queueRetry: 2 } as any, store, gen)
    const seen: GenStatus[] = []
    gen.brief.mockImplementation(async (_ctx: any, _cfg: any, record: DayRecord) => {
      seen.push(records[record.day].briefStatus)
      return `brief of ${record.day}`
    })
    queue.enqueueDays(['2026-11-11'], ['brief'])
    await drain(queue)
    expect(seen).toEqual(['generating'])
    expect(records['2026-11-11'].briefStatus).toBe('done')
    expect(records['2026-11-11'].brief).toBe('brief of 2026-11-11')
    expect(records['2026-11-11'].briefAt).toBeGreaterThan(0)
  })

  it('brief 连续抛错后置 failed，队列继续处理下一天', async () => {
    const gen = mockGen({
      brief: async (record: DayRecord) => {
        if (record.day === '2026-11-11') throw new Error('llm down')
        return `brief of ${record.day}`
      },
    })
    const queue = new GenQueue(undefined as any, { queueRetry: 2 } as any, store, gen)
    queue.enqueueDays(['2026-11-11', '2026-11-10'], ['brief'])
    await drain(queue)
    expect(records['2026-11-11'].briefStatus).toBe('failed')
    // Failed day: first attempt plus queueRetry retries.
    const failedDayCalls = gen.brief.mock.calls.filter(([, , record]) => record.day === '2026-11-11')
    expect(failedDayCalls).toHaveLength(3)
    expect(order).toContain('brief:2026-11-10')
    expect(records['2026-11-10'].briefStatus).toBe('done')
  })

  it('stop 后未执行项保持 pending', async () => {
    const gen = mockGen({})
    let release: (() => void) | undefined
    gen.brief.mockImplementation(async (_ctx: any, _cfg: any, record: DayRecord) => {
      order.push(`brief:${record.day}`)
      if (record.day === '2026-11-11') {
        await new Promise<void>(resolve => { release = resolve })
      }
      return `brief of ${record.day}`
    })
    const queue = new GenQueue(undefined as any, { queueRetry: 2 } as any, store, gen)
    queue.enqueueDays(['2026-11-11', '2026-11-10', '2026-11-09'], ['brief'])
    const running = queue.start()
    // Wait until the first item is generating, then stop.
    await vi.waitFor(() => expect(records['2026-11-11'].briefStatus).toBe('generating'))
    queue.stop()
    release?.()
    await running
    expect(order).toEqual(['brief:2026-11-11'])
    expect(records['2026-11-10'].briefStatus).toBe('pending')
    expect(records['2026-11-09'].briefStatus).toBe('pending')
    // A fresh start continues with the remaining items.
    await queue.start()
    expect(order).toEqual(['brief:2026-11-11', 'brief:2026-11-10', 'brief:2026-11-09'])
    expect(records['2026-11-09'].briefStatus).toBe('done')
  })
})
