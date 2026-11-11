import { dayKey, halfHourBucket } from './dayjs.js'
import type { DaySessionEntry } from './types.js'

/** scanner 投影输入的松散事件类型：sessionQuery 原始记录经 normalize 后的形状。 */
export interface ProjectEvent {
  type: string
  ts?: number
  role?: string
  text?: string
  model?: string
  tool?: string
  target?: string[]
}

/** 单会话单天的投影值：entry 本体加上重放防双算用的完整计数。 */
export interface ProjectionDay {
  entry: DaySessionEntry
  counts: {
    userMessages: number
    toolCalls: number
    modelCalls: Record<string, number>
    hourBuckets: [number, number][]
    files: string[]
  }
}

/** 单会话的投影：dayKey → 当天的 entry 与计数。 */
export interface SessionProjection {
  entries: Map<string, ProjectionDay>
}

/** 文本截断长度：prompts 与 outcomes 一致。 */
const CLIP_LIMIT = 240

/** prompts/outcomes 每天每会话的条数上限，超出丢最旧。 */
const MAX_TEXT_ITEMS = 3

/** files 每天的去重条数上限。 */
const MAX_FILES = 12

/** 用户角色里 harness 注入而非真人输入的前缀判据，沿用 session-digest 的列表。 */
const INJECTED_USER_PREFIXES = [
  'current runtime context',
  '<system-reminder>',
  'time sampled while preparing turn',
  '[model changed:',
  'updated instructions from:',
]

/** assistant 序列化工具调用（`name {json}`）而非正文的形态判据。 */
const TOOL_CALL_PROSE_RE = /^[a-z][a-z0-9_]*\s*\{/

/** 是否为 harness 注入的用户文本（判据沿用 digest 的 filterInjectedUserText）。 */
export function isInjectedUserText(text: string): boolean {
  const lower = text.toLowerCase()
  return INJECTED_USER_PREFIXES.some(prefix => lower.startsWith(prefix))
}

/** 是否为 assistant 的序列化工具调用文本（判据沿用 digest 的 filterToolCallProse）。 */
export function isToolCallProse(text: string): boolean {
  return TOOL_CALL_PROSE_RE.test(text)
}

/** 压缩空白后截断到 limit，超长以省略号收尾（语义同 digest 的 clip）。 */
export function clip(text: string, limit = CLIP_LIMIT): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
}

/** 是否为用户消息事件。 */
function isUserEvent(event: ProjectEvent): boolean {
  return event.type === 'user/message' || event.role === 'user'
}

/** 是否为 assistant 可见文本事件。 */
function isAssistantEvent(event: ProjectEvent): boolean {
  return event.type === 'assistant/message' || event.role === 'assistant'
}

/** 是否为工具调用事件。 */
function isToolEvent(event: ProjectEvent): boolean {
  return event.type === 'tool/call' || event.type === 'tool'
}

/** 从工具调用参数对象提取文件路径（键集沿用 digest 的 filePathsOf）。 */
function filePathsOfArgs(args: Record<string, unknown>): string[] {
  const paths: string[] = []
  for (const key of ['file_path', 'filePath', 'path', 'notebook_path']) {
    if (typeof args[key] === 'string' && (args[key] as string).length > 0) paths.push(args[key] as string)
  }
  for (const key of ['paths', 'files']) {
    const value = args[key]
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') paths.push(item)
        else if (item !== null && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
          paths.push((item as { path: string }).path)
        }
      }
    }
  }
  return paths
}

/** 只有这些工具名的文件路径会计入 files（判据同 digest），bash 等其余工具不产出路径。 */
const FILE_TOOLS = new Set(['write', 'edit', 'read', 'glob', 'grep', 'present'])

/** 事件自身未带 target 时，从 tool/call 文本（`name\n{json}`）解析文件路径。 */
function targetPathsOf(event: ProjectEvent): string[] {
  if (Array.isArray(event.target) && event.target.length > 0) {
    return event.target.filter(path => !path.startsWith('('))
  }
  const raw = String(event.text ?? '')
  const cut = raw.indexOf('\n')
  if (cut === -1) return []
  const name = raw.slice(0, cut).trim() || 'unknown'
  if (!FILE_TOOLS.has(name)) return []
  const json = raw.slice(cut + 1)
  if (!json.trimStart().startsWith('{')) return []
  try {
    const args = JSON.parse(json)
    if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
      return filePathsOfArgs(args as Record<string, unknown>).filter(path => !path.startsWith('('))
    }
  } catch {
    return []
  }
  return []
}

/** 单会话单天的累加器内部结构。 */
interface DayAccumulator {
  entry: DaySessionEntry
  counts: {
    userMessages: number
    toolCalls: number
    modelCalls: Record<string, number>
    hourBuckets: Map<number, number>
    files: string[]
  }
  eventCount: number
}

/**
 * 纯函数：把一个会话的事件流投影成按 dayKey 分组的逐日条目与计数。
 *
 * 规则：用户消息过滤 harness 注入后计入 prompts（每天每会话最多 3 条，截 240 字）；
 * assistant 正文计 outcomes（同上限），带 model 的 assistant 事件计 modelCalls；
 * tool/call 计 toolCalls 并把 target 路径去重计入 files（上限 12/天）；每个事件的
 * ts 计入 halfHourBucket；会话跨天按 dayKey 拆成独立 entry（startedAt 为当天首事件）。
 */
export function projectSessionEvents(
  sessionId: string,
  title: string,
  cwd: string,
  events: ProjectEvent[],
  timezone?: string,
): SessionProjection {
  const ordered = [...events].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
  const days = new Map<string, DayAccumulator>()

  for (const event of ordered) {
    if (typeof event.ts !== 'number') continue
    const day = dayKey(event.ts, timezone)
    let acc = days.get(day)
    if (!acc) {
      acc = {
        entry: { id: sessionId, title, cwd, prompts: [], outcomes: [], startedAt: event.ts, lastAt: event.ts },
        counts: { userMessages: 0, toolCalls: 0, modelCalls: {}, hourBuckets: new Map(), files: [] },
        eventCount: 0,
      }
      days.set(day, acc)
    }
    acc.entry.lastAt = event.ts
    acc.eventCount += 1
    const bucket = halfHourBucket(event.ts, timezone)
    acc.counts.hourBuckets.set(bucket, (acc.counts.hourBuckets.get(bucket) ?? 0) + 1)

    if (isUserEvent(event)) {
      const text = clip(String(event.text ?? ''))
      if (text.length === 0 || isInjectedUserText(text)) continue
      acc.counts.userMessages += 1
      acc.entry.prompts.push(text)
      if (acc.entry.prompts.length > MAX_TEXT_ITEMS) acc.entry.prompts.shift()
      continue
    }
    if (isAssistantEvent(event)) {
      if (typeof event.model === 'string' && event.model.length > 0) {
        acc.counts.modelCalls[event.model] = (acc.counts.modelCalls[event.model] ?? 0) + 1
      }
      const text = clip(String(event.text ?? ''))
      if (text.length === 0 || isToolCallProse(text)) continue
      acc.entry.outcomes.push(text)
      if (acc.entry.outcomes.length > MAX_TEXT_ITEMS) acc.entry.outcomes.shift()
      continue
    }
    if (isToolEvent(event)) {
      acc.counts.toolCalls += 1
      for (const target of targetPathsOf(event)) {
        if (!acc.counts.files.includes(target)) acc.counts.files.push(target)
      }
      if (acc.counts.files.length > MAX_FILES) acc.counts.files = acc.counts.files.slice(0, MAX_FILES)
    }
  }

  const entries = new Map<string, ProjectionDay>()
  for (const [day, acc] of days) {
    entries.set(day, {
      entry: acc.entry,
      counts: {
        userMessages: acc.counts.userMessages,
        toolCalls: acc.counts.toolCalls,
        modelCalls: acc.counts.modelCalls,
        hourBuckets: [...acc.counts.hourBuckets.entries()],
        files: acc.counts.files,
      },
    })
  }
  return { entries }
}
