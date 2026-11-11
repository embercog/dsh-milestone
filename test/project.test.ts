import { describe, expect, it } from 'vitest'
import {
  clip,
  isInjectedUserText,
  isToolCallProse,
  projectSessionEvents,
} from '../src/project.js'
import type { ProjectEvent } from '../src/project.js'

const TZ = 'Asia/Shanghai'

// Fixed instants such as 2026-11-11 09:05 CST, all expressed as UTC milliseconds.
const D1_0905 = Date.UTC(2026, 10, 11, 1, 5)
const D1_0907 = Date.UTC(2026, 10, 11, 1, 7)
const D1_0910 = Date.UTC(2026, 10, 11, 1, 10)
const D2_0005 = Date.UTC(2026, 10, 11, 16, 5)

function baseFixture(): ProjectEvent[] {
  return [
    { type: 'user/message', ts: D1_0905, text: '帮我实现扫描器' },
    { type: 'assistant/message', ts: D1_0907, model: 'glm-5.3', text: '已完成实现并通过测试' },
    { type: 'tool/call', ts: D1_0910, text: 'write\n{"file_path":"/w/a.ts"}' },
    { type: 'user/message', ts: D2_0005, text: '第二天继续' },
  ]
}

describe('projectSessionEvents', () => {
  it('brief Step 2 fixture: 两天独立 entry，字段齐全', () => {
    const projection = projectSessionEvents('sess-1', '标题', '/w', baseFixture(), TZ)
    expect(projection.entries.size).toBe(2)

    const day1 = projection.entries.get('2026-11-11')!
    expect(day1).toBeDefined()
    expect(day1.entry.id).toBe('sess-1')
    expect(day1.entry.title).toBe('标题')
    expect(day1.entry.cwd).toBe('/w')
    expect(day1.entry.prompts).toEqual(['帮我实现扫描器'])
    expect(day1.entry.outcomes).toEqual(['已完成实现并通过测试'])
    expect(day1.entry.startedAt).toBe(D1_0905)
    expect(day1.entry.lastAt).toBe(D1_0910)
    expect(day1.counts.userMessages).toBe(1)
    expect(day1.counts.toolCalls).toBe(1)
    expect(day1.counts.modelCalls).toEqual({ 'glm-5.3': 1 })
    expect(day1.counts.hourBuckets).toContainEqual([18, 3])
    expect(day1.counts.files).toEqual(['/w/a.ts'])

    const day2 = projection.entries.get('2026-11-12')!
    expect(day2).toBeDefined()
    expect(day2.counts.userMessages).toBe(1)
    expect(day2.counts.toolCalls).toBe(0)
    expect(day2.entry.startedAt).toBe(D2_0005)
  })

  it('harness 注入的用户文本不计入 prompts 与 userMessages', () => {
    const events: ProjectEvent[] = [
      { type: 'user/message', ts: D1_0905, text: '<system-reminder>runtime context here</system-reminder>' },
      { type: 'user/message', ts: D1_0907, text: 'Current runtime context. This snapshot supersedes.' },
      { type: 'user/message', ts: D1_0910, text: '真实提问' },
    ]
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    const day = p.entries.get('2026-11-11')!
    expect(day.counts.userMessages).toBe(1)
    expect(day.entry.prompts).toEqual(['真实提问'])
  })

  it('assistant 的序列化工具调用文本不进 outcomes，但 model 照常计数', () => {
    const events: ProjectEvent[] = [
      { type: 'assistant/message', ts: D1_0905, model: 'glm-5.3', text: 'bash {"command":"ls -la"}' },
      { type: 'assistant/message', ts: D1_0907, model: 'glm-5.3', text: '真正回答' },
    ]
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    const day = p.entries.get('2026-11-11')!
    expect(day.entry.outcomes).toEqual(['真正回答'])
    expect(day.counts.modelCalls).toEqual({ 'glm-5.3': 2 })
  })

  it('prompts/outcomes 每天每会话最多 3 条，超出丢最旧', () => {
    const events: ProjectEvent[] = [1, 2, 3, 4].map(i => ({
      type: 'user/message',
      ts: D1_0905 + i * 60_000,
      text: `提问 ${i}`,
    }))
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    const day = p.entries.get('2026-11-11')!
    expect(day.counts.userMessages).toBe(4)
    expect(day.entry.prompts).toEqual(['提问 2', '提问 3', '提问 4'])
  })

  it('files 去重且每天上限 12 条', () => {
    const events: ProjectEvent[] = []
    for (let i = 0; i < 15; i++) {
      events.push({ type: 'tool/call', ts: D1_0905 + i * 60_000, target: [`/w/f${i}.ts`] })
      events.push({ type: 'tool/call', ts: D1_0905 + i * 60_000, target: [`/w/f${i}.ts`] })
    }
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    const day = p.entries.get('2026-11-11')!
    expect(day.counts.toolCalls).toBe(30)
    expect(day.counts.files).toHaveLength(12)
    expect(day.counts.files[0]).toBe('/w/f0.ts')
  })

  it('files 只收 write/edit/read/glob/grep/present 的目标路径', () => {
    const events: ProjectEvent[] = [
      { type: 'tool/call', ts: D1_0905, text: 'bash\n{"command":"grep -r x /w/a.ts"}' },
      { type: 'tool/call', ts: D1_0905 + 60_000, text: 'write\n{"file_path":"/w/b.ts"}' },
      { type: 'tool/call', ts: D1_0905 + 120_000, text: 'read\n{"file_path":"(scratch)"}' },
    ]
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    const day = p.entries.get('2026-11-11')!
    expect(day.counts.toolCalls).toBe(3)
    expect(day.counts.files).toEqual(['/w/b.ts'])
  })

  it('无 ts 的事件被忽略；hourBuckets 按半小时桶计数', () => {
    const events: ProjectEvent[] = [
      { type: 'user/message', text: '没有时间戳' },
      { type: 'user/message', ts: D1_0905, text: '第一桶' },
      { type: 'user/message', ts: D1_0910, text: '同一桶' },
    ]
    const p = projectSessionEvents('s', 't', '/w', events, TZ)
    expect(p.entries.size).toBe(1)
    const day = p.entries.get('2026-11-11')!
    expect(day.counts.userMessages).toBe(2)
    expect(day.counts.hourBuckets).toEqual([[18, 2]])
  })
})

describe('injection filters', () => {
  it('isInjectedUserText 按 digest 判据匹配', () => {
    expect(isInjectedUserText('<system-reminder>x')).toBe(true)
    expect(isInjectedUserText('time sampled while preparing turn 1')).toBe(true)
    expect(isInjectedUserText('[model changed: glm]')).toBe(true)
    expect(isInjectedUserText('updated instructions from: skill')).toBe(true)
    expect(isInjectedUserText('帮我写代码')).toBe(false)
  })

  it('isToolCallProse 识别 name {args} 形态', () => {
    expect(isToolCallProse('bash {"command":"ls"}')).toBe(true)
    expect(isToolCallProse('read  {"file_path":"/a"}')).toBe(true)
    expect(isToolCallProse('这是普通回答, 1 + 1 = 2')).toBe(false)
  })
})

describe('clip', () => {
  it('截 240 字并压缩空白', () => {
    const long = 'a'.repeat(300)
    const out = clip(long)
    expect(out.length).toBe(240)
    expect(out.endsWith('…')).toBe(true)
    expect(clip('  多  空格  ')).toBe('多 空格')
  })
})
