import type { DayRecord } from './types.js'

/** Plugin config shape (the spread result of DEFAULT_CONFIG). */
export type PluginConfig = {
  briefTokens: number
  detailTokens: number
  queueRetry: number
  llm: {
    provider?: string
    model?: string
    maxInputBytes: number
    timeoutMs: number
  }
}

/** Clip limit per prompt/outcome text so one oversized line cannot eat the budget. */
const MAX_LINE_CHARS = 800

/** Resolved model route: an explicit config value wins, otherwise the profile default model. */
export interface ModelRoute {
  provider: string
  model: string
  source: 'config' | 'profile-default'
}

/** System instruction for the detail report: keeps the session-digest report structure with milestone session projections as input. */
const DETAIL_SYSTEM = [
  '你是 DSH（DeepSeek Harness）的开发日志分析助手。',
  '输入是某一天全部会话的活动投影：开头是当日统计，之后每个会话一节，给出会话 id、标题、工作目录与时间范围，以及该会话当天的用户输入与 AI 返回要点（已剔除思考过程、harness 注入的上下文与序列化工具调用），末尾附文件汇总。',
  '请只依据输入写一份简体中文的当日工作详报，不得编造未出现的事实；输入里没有的信息就不要提。',
  '输出 Markdown，结构固定为：一句话总览；然后按工作目录分组，每组用小标题，逐条说明做了什么、关键产出文件、以及看起来仍未完成的事项；最后用「当日统计」列出一行数字。',
  '提到会话时使用 8 位 id。全文控制在 800 字以内，不要复述输入原文。',
].join('\n')

/** Resolve the model route: unset llm.provider/model follows the default (ctx.agentDefaultModel, optional reach). */
export function resolveModelRoute(ctx: any, cfg: PluginConfig): ModelRoute | undefined {
  const configuredProvider = typeof cfg.llm.provider === 'string' ? cfg.llm.provider.trim() : ''
  const configuredModel = typeof cfg.llm.model === 'string' ? cfg.llm.model.trim() : ''
  if (configuredProvider.length > 0 && configuredModel.length > 0) {
    return { provider: configuredProvider, model: configuredModel, source: 'config' }
  }
  // This plugin does not inject agentDefaultModel, so a bare property access throws; get is the sanctioned accessor
  // and returns undefined when the service is absent (same defence as session-digest).
  const defaults = typeof ctx?.get === 'function' ? ctx.get('agentDefaultModel') : undefined
  try {
    const selection = defaults?.currentSelection?.()
    if (typeof selection?.provider === 'string' && selection.provider.length > 0
      && typeof selection?.model === 'string' && selection.model.length > 0) {
      return { provider: selection.provider, model: selection.model, source: 'profile-default' }
    }
  } catch {
    // An unavailable default-model service must not block generation.
  }
  return undefined
}

/** Combine the caller abort signal and a timeout into one deadline signal. */
function linkDeadline(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController()
  const forward = () => controller.abort(signal?.reason)
  if (signal !== undefined) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', forward, { once: true })
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`dsh-milestone: generation timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forward)
    },
  }
}

/** Clip one text to MAX_LINE_CHARS so a single line cannot eat the whole budget. */
function clipLine(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > MAX_LINE_CHARS ? `${clean.slice(0, MAX_LINE_CHARS)}…` : clean
}

/** A session projection text for the day: id, title, cwd, times and prompt/outcome highlights; no raw logs. */
function sessionSection(session: DayRecord['sessions'][number]): string {
  const lines = [
    `会话 ${session.id.slice(0, 8)}（${session.title}，${session.cwd}）`,
    `时间：${new Date(session.startedAt).toISOString()} 至 ${new Date(session.lastAt).toISOString()}`,
    `用户输入：${session.prompts.length > 0 ? session.prompts.map(clipLine).join('；') : '（无）'}`,
    `AI 返回：${session.outcomes.length > 0 ? session.outcomes.map(clipLine).join('；') : '（无）'}`,
  ]
  return lines.join('\n')
}

/**
 * Assemble the input text under a byte cap: head carries the day summary counts and sessions run oldest to newest;
 * past maxInputBytes sessions are dropped oldest-first (the newest kept) with the dropped count noted.
 */
export function fitActivityInput(record: DayRecord, maxInputBytes: number): string {
  const stats = record.stats
  const head = `当日统计：会话 ${stats.sessions}，用户消息 ${stats.userMessages}，工具调用 ${stats.toolCalls}`
  const sessions = [...record.sessions].sort((a, b) => a.startedAt - b.startedAt)
  let body = sessions.map(session => sessionSection(session)).join('\n\n')
  let dropped = 0
  const overhead = Buffer.byteLength(head, 'utf8') + 64
  while (sessions.length > 1
    && overhead + Buffer.byteLength(body, 'utf8') > maxInputBytes) {
    sessions.shift()
    dropped++
    body = sessions.map(session => sessionSection(session)).join('\n\n')
  }
  const suffix = dropped > 0 ? `\n\n（另有 ${dropped} 个更早会话因篇幅限制未列入）` : ''
  return `${head}\n\n${body}${suffix}`
}

/** Optionally reached host llm service (same defence as digest). */
function requireLlm(ctx: any): { prepareCall(options: Record<string, unknown>, signal: AbortSignal): Promise<any> } {
  const llm = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || typeof llm.prepareCall !== 'function') {
    throw new Error('dsh-milestone: ctx.llm is unavailable in this composition')
  }
  return llm
}

/** Run one model call: collect text-delta chunks, check the finish state, return the full text. */
async function runCall(
  call: any,
  prompt: string,
  system: string | undefined,
  maxTokens: number,
  signal: AbortSignal,
  route: ModelRoute,
  routedSessionId: string | undefined,
): Promise<string> {
  let text = ''
  let finish: any
  const stream = call.stream({
    ...call.config,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    system,
    maxTokens,
    signal,
    ...(routedSessionId === undefined ? {} : { sessionId: routedSessionId }),
  })
  for await (const chunk of stream) {
    if (chunk?.type === 'text-delta') text += chunk.text
    else if (chunk?.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind === 'error') {
    const detail = finish.failure?.message ?? 'unknown'
    throw new Error(`dsh-milestone: ${route.provider}/${route.model} failed: ${detail}`)
  }
  if (finish?.kind === 'aborted') {
    throw new Error(`dsh-milestone: ${route.provider}/${route.model} aborted`)
  }
  return text.trim()
}

/** Shared preparation before a generation call: route, deadline, prepareCall. */
async function prepareGeneration(ctx: any, cfg: PluginConfig, signal: AbortSignal | undefined, maxTokens: number) {
  const llm = requireLlm(ctx)
  const route = resolveModelRoute(ctx, cfg)
  if (route === undefined) {
    throw new Error([
      'dsh-milestone: no model route for generation.',
      'Either set config.llm.provider and config.llm.model on the dsh-milestone row,',
      'or make the profile default model resolvable (ctx.agentDefaultModel).',
    ].join(' '))
  }
  const deadline = linkDeadline(signal, cfg.llm.timeoutMs)
  let call: any
  try {
    call = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens }, deadline.signal)
  } catch (error) {
    deadline.dispose()
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`dsh-milestone: could not prepare ${route.provider}/${route.model} (from ${route.source}): ${reason}`)
  }
  return { route, deadline, call }
}

/**
 * Generate the one-line brief for a day. Input is the day session projections plus summary counts (no raw logs),
 * clipped past maxInputBytes oldest-first; the output budget is maxOutputTokens = cfg.briefTokens.
 */
export async function generateBrief(
  ctx: any,
  cfg: PluginConfig,
  record: DayRecord,
  signal?: AbortSignal,
): Promise<string> {
  const { route, deadline, call } = await prepareGeneration(ctx, cfg, signal, cfg.briefTokens)
  try {
    const activity = fitActivityInput(record, cfg.llm.maxInputBytes)
    const prompt = `你是开发日志助手。以下是开发者 ${record.day} 在 DeepSeek Harness 中的会话活动：${activity}。用一两句话总结这一天做了什么，并说明当天会话次数是 ${record.stats.sessions}。`
    return await runCall(call, prompt, undefined, cfg.briefTokens, deadline.signal, route, undefined)
  } finally {
    deadline.dispose()
  }
}

/**
 * Generate the detailed report for a day. Structure follows the session-digest report instruction (system level),
 * with milestone session projections as input; the output budget is maxOutputTokens = cfg.detailTokens.
 */
export async function generateDetail(
  ctx: any,
  cfg: PluginConfig,
  record: DayRecord,
  signal?: AbortSignal,
): Promise<string> {
  const { route, deadline, call } = await prepareGeneration(ctx, cfg, signal, cfg.detailTokens)
  try {
    const activity = fitActivityInput(record, cfg.llm.maxInputBytes)
    const prompt = `以下是开发者 ${record.day} 在 DeepSeek Harness 中的会话活动投影，请据此写当日工作详报：\n\n${activity}`
    return await runCall(call, prompt, DETAIL_SYSTEM, cfg.detailTokens, deadline.signal, route, undefined)
  } finally {
    deadline.dispose()
  }
}
