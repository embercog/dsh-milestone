import { dayKey, halfHourBucket } from './dayjs.js'
import type { DaySessionEntry } from './types.js'

/** Loose event type fed to the scanner projection: the shape of a sessionQuery raw record after normalization. */
export interface ProjectEvent {
  type: string
  ts?: number
  role?: string
  text?: string
  model?: string
  tool?: string
  target?: string[]
}

/** Projection of one session on one day: the entry itself plus full counts used for replay reverse-deduction. */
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

/** Projection of one session: dayKey mapped to that day entry and counts. */
export interface SessionProjection {
  entries: Map<string, ProjectionDay>
}

/** Text clip length; the same limit applies to prompts and outcomes. */
const CLIP_LIMIT = 240

/** Per-session-per-day entry cap for prompts/outcomes; overflow drops the oldest. */
const MAX_TEXT_ITEMS = 3

/** Per-day deduplicated cap for files. */
const MAX_FILES = 12

/** Prefix test for harness-injected user-role text rather than a human prompt; the list follows session-digest. */
const INJECTED_USER_PREFIXES = [
  'current runtime context',
  '<system-reminder>',
  'time sampled while preparing turn',
  '[model changed:',
  'updated instructions from:',
]

/** Shape test for a serialized assistant tool call (`name {json}`) rather than prose. */
const TOOL_CALL_PROSE_RE = /^[a-z][a-z0-9_]*\s*\{/

/** Whether the user text was injected by the harness (same test as the digest filterInjectedUserText). */
export function isInjectedUserText(text: string): boolean {
  const lower = text.toLowerCase()
  return INJECTED_USER_PREFIXES.some(prefix => lower.startsWith(prefix))
}

/** Whether the assistant text is a serialized tool call (same test as the digest filterToolCallProse). */
export function isToolCallProse(text: string): boolean {
  return TOOL_CALL_PROSE_RE.test(text)
}

/** Collapse whitespace and clip to limit, ending overly long text with an ellipsis (same semantics as the digest clip). */
export function clip(text: string, limit = CLIP_LIMIT): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
}

/** Whether the event is a user message. */
function isUserEvent(event: ProjectEvent): boolean {
  return event.type === 'user/message' || event.role === 'user'
}

/** Whether the event carries visible assistant text. */
function isAssistantEvent(event: ProjectEvent): boolean {
  return event.type === 'assistant/message' || event.role === 'assistant'
}

/** Whether the event is a tool call. */
function isToolEvent(event: ProjectEvent): boolean {
  return event.type === 'tool/call' || event.type === 'tool'
}

/** Extract file paths from a tool-call arguments object (same key set as the digest filePathsOf). */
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

/** Only file paths from these tool names count toward files (same set as digest); bash and other tools contribute none. */
const FILE_TOOLS = new Set(['write', 'edit', 'read', 'glob', 'grep', 'present'])

/** When the event carries no target, parse the file path from the tool/call text (`name\n{json}`). */
function targetPathsOf(event: ProjectEvent): string[] {
  if (Array.isArray(event.target) && event.target.length > 0) {
    const name = typeof event.tool === 'string' ? event.tool : ''
    if (name.length > 0 && !FILE_TOOLS.has(name)) return []
    return event.target.filter(path => !path.startsWith('('))
  }
  const raw = String(event.text ?? '')
  const cut = raw.indexOf('\n')
  if (cut === -1) return []
  const name = raw.slice(0, cut).trim() || 'unknown'
  if (!FILE_TOOLS.has(name)) return []
  const json = raw.slice(cut + 1)
  if (!json.trimStart().startsWith('{')) return []
  return pathsOfToolCallArgs(json)
}

/** Parse one tool-call arguments JSON string and return the file paths it names (empty for non-file tools or bad JSON). */
export function pathsOfToolCallArgs(argsJson: string): string[] {
  if (!argsJson.trimStart().startsWith('{')) return []
  try {
    const args = JSON.parse(argsJson)
    if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
      return filePathsOfArgs(args as Record<string, unknown>).filter(path => !path.startsWith('('))
    }
  } catch {
    return []
  }
  return []
}

/** Internal accumulator for one session on one day. */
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
 * Pure function: project a session event stream into per-day entries and counts grouped by dayKey.
 *
 * Rules: user messages count toward prompts after harness-injection filtering (at most 3 per session per day, clipped to 240 chars);
 * assistant prose counts toward outcomes (same caps), and assistant events carrying a model count toward modelCalls;
 * tool/call events count toward toolCalls and their target paths dedupe into files (12 per day); every event ts lands in
 * a half-hour bucket; a session spanning days splits into one entry per dayKey (startedAt is that day first event).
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
