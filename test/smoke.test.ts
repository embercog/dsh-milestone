import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/config.js'

describe('config', () => {
  it('has sane defaults', () => {
    expect(DEFAULT_CONFIG.detailPregenDays).toBe(7)
    expect(DEFAULT_CONFIG.maxSessionReads).toBe(16)
  })
})
