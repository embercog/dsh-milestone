import { describe, expect, it } from 'vitest'
import { emptyDay, mergeDayRecord } from '../src/store.js'
import type { DayRecord, SessionUpsertEntry, StatsDelta } from '../src/types.js'

const empty = (day: string): DayRecord => emptyDay(day)

// Scanner projection: the full counts one session produces in this replay (entry itself plus counts).
const entry = (id: string, userMessages: number): SessionUpsertEntry => ({
  id,
  title: `t-${id}`,
  cwd: '/w',
  prompts: ['p'],
  outcomes: ['o'],
  startedAt: 1,
  lastAt: 2,
  counts: {
    sessions: 1,
    userMessages,
    toolCalls: 1,
    modelCalls: { glm: 1 },
    hourBuckets: buckets(10, 10),
    files: ['/a'],
  },
})

// counts.hourBuckets mirrors the record body: an array indexed by bucket (here a 48-bucket array with value at one index).
const buckets = (index: number, value: number): number[] => {
  const arr = new Array<number>(48).fill(0)
  arr[index] = value
  return arr
}

const delta = (userMessages: number): StatsDelta => ({
  sessions: 0,
  userMessages,
  toolCalls: 0,
  modelCalls: {},
  hourBuckets: [],
  files: [],
})

describe('mergeDayRecord', () => {
  it('新天新会话：sessions=1、userMessages 累加、hourBuckets[10]=10', () => {
    const old = empty('2026-11-11')
    // deltas carry only day-level misc increments; a new session contribution comes entirely from its counts, avoiding double-counting.
    const deltas: StatsDelta = delta(0)
    const next = mergeDayRecord(old, deltas, [entry('s1', 5)], {})
    expect(next.day).toBe('2026-11-11')
    expect(next.stats.sessions).toBe(1)
    expect(next.stats.userMessages).toBe(5)
    expect(next.stats.toolCalls).toBe(1)
    expect(next.stats.modelCalls).toEqual({ glm: 1 })
    expect(next.stats.hourBuckets[10]).toBe(10)
    expect(next.stats.hourBuckets.filter(v => v !== 0)).toHaveLength(1)
    expect(next.stats.files).toEqual(['/a'])
    expect(next.sessions).toHaveLength(1)
    expect(next.sessions[0].id).toBe('s1')
    expect(next.briefStatus).toBe('pending')
  })

  it('同一 sessionId 重放：先减旧 entry 计数再加新投影，净增量', () => {
    const day = '2026-11-11'
    const old = mergeDayRecord(empty(day), delta(0), [entry('s1', 5)], {})
    // Replay the same session with the projection grown to 7 user messages; previousById supplies the old projection for deduction.
    const next = mergeDayRecord(old, delta(0), [entry('s1', 7)], { s1: entry('s1', 5) })
    expect(next.stats.userMessages).toBe(7)
    expect(next.stats.sessions).toBe(1)
    expect(next.stats.toolCalls).toBe(1)
    expect(next.stats.modelCalls).toEqual({ glm: 1 })
    expect(next.stats.hourBuckets[10]).toBe(10)
    expect(next.stats.files).toEqual(['/a'])
    expect(next.sessions).toHaveLength(1)
    expect(next.sessions[0].title).toBe('t-s1')
  })

  it('重放某会话不把其他会话贡献的同名文件从 files 里挤掉', () => {
    const day = '2026-11-11'
    // Two sessions both touched /shared; the day keeps it once via dedupe.
    const withShared = (id: string): SessionUpsertEntry => ({
      ...entry(id, 1),
      counts: { ...entry(id, 1).counts, files: ['/shared'] },
    })
    const old = mergeDayRecord(
      mergeDayRecord(empty(day), delta(0), [withShared('s1')], {}),
      delta(0), [withShared('s2')], {},
    )
    expect(old.stats.files).toEqual(['/shared'])
    // Replay s1 with the same file set: /shared must survive even though s1's
    // previous projection also lists it (it is still contributed by s2).
    const next = mergeDayRecord(old, delta(0), [withShared('s1')], { s1: withShared('s1') })
    expect(next.stats.files).toEqual(['/shared'])
  })

  it('brief / briefStatus 等生成字段原样保留', () => {    const day = '2026-11-11'
    const old: DayRecord = {
      ...mergeDayRecord(empty(day), delta(1), [], {}),
      brief: 'daily brief',
      detail: 'long detail',
      briefStatus: 'done',
      detailStatus: 'generating',
      briefAt: 111,
      detailAt: 222,
    }
    const next = mergeDayRecord(old, delta(2), [], {})
    expect(next.brief).toBe('daily brief')
    expect(next.detail).toBe('long detail')
    expect(next.briefStatus).toBe('done')
    expect(next.detailStatus).toBe('generating')
    expect(next.briefAt).toBe(111)
    expect(next.detailAt).toBe(222)
    // Immutability: the old record is never mutated in place.
    expect(old.stats.userMessages).toBe(1)
  })
})
