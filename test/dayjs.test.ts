import { describe, expect, it } from 'vitest'
import { dayKey, halfHourBucket, enumerateDays } from '../src/dayjs.js'

describe('dayKey', () => {
  it('partitions by IANA zone day boundary', () => {
    // 2026-11-10T17:00Z is 2026-11-11 01:00 in Shanghai and 2026-11-10 17:00 UTC
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0), 'Asia/Shanghai')).toBe('2026-11-11')
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0), 'UTC')).toBe('2026-11-10')
  })
  it('uses host zone when timezone unset', () => {
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0))).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('halfHourBucket', () => {
  it('maps 09:05 local to bucket 18 and 23:59 to 47', () => {
    expect(halfHourBucket(Date.UTC(2026, 10, 11, 1, 5), 'Asia/Shanghai')).toBe(18)
    expect(halfHourBucket(Date.UTC(2026, 10, 11, 15, 59), 'Asia/Shanghai')).toBe(47)
  })
})

describe('enumerateDays', () => {
  it('is inclusive and ascending', () => {
    expect(enumerateDays('2026-11-10', '2026-11-12')).toEqual(['2026-11-10', '2026-11-11', '2026-11-12'])
  })
})
