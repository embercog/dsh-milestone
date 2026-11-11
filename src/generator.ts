import type { DayRecord } from './types.js'

/** 插件配置形状（DEFAULT_CONFIG 的展开结果）。 */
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

/** 每条 prompt/outcome 文本的裁剪上限，防止单条超长输入挤占预算。 */
const MAX_LINE_CHARS = 800

/** 解析出的模型路由：config 显式指定优先，其次跟随 profile 默认模型。 */
export interface ModelRoute {
  provider: string
  model: string
  source: 'config' | 'profile-default'
}

/** detail 报告的系统指令：沿用 session-digest 日报的结构约定，输入换成 milestone 的 sessions 投影。 */
const DETAIL_SYSTEM = [
  '你是 DSH（DeepSeek Harness）的开发日志分析助手。',
  '输入是某一天全部会话的活动投影：开头是当日统计，之后每个会话一节，给出会话 id、标题、工作目录与时间范围，以及该会话当天的用户输入与 AI 返回要点（已剔除思考过程、harness 注入的上下文与序列化工具调用），末尾附文件汇总。',
  '请只依据输入写一份简体中文的当日工作详报，不得编造未出现的事实；输入里没有的信息就不要提。',
  '输出 Markdown，结构固定为：一句话总览；然后按工作目录分组，每组用小标题，逐条说明做了什么、关键产出文件、以及看起来仍未完成的事项；最后用「当日统计」列出一行数字。',
  '提到会话时使用 8 位 id。全文控制在 800 字以内，不要复述输入原文。',
].join('\n')

/** 求模型路由：llm.provider/model 未设则跟随默认（ctx.agentDefaultModel，可选到达）。 */
export function resolveModelRoute(ctx: any, cfg: PluginConfig): ModelRoute | undefined {
  const configuredProvider = typeof cfg.llm.provider === 'string' ? cfg.llm.provider.trim() : ''
  const configuredModel = typeof cfg.llm.model === 'string' ? cfg.llm.model.trim() : ''
  if (configuredProvider.length > 0 && configuredModel.length > 0) {
    return { provider: configuredProvider, model: configuredModel, source: 'config' }
  }
  // 本插件不 inject agentDefaultModel，直接取属性会抛错；get 是受认可的访问方式，
  // 缺服务时返回 undefined（与 session-digest 同款防御）。
  const defaults = typeof ctx?.get === 'function' ? ctx.get('agentDefaultModel') : undefined
  try {
    const selection = defaults?.currentSelection?.()
    if (typeof selection?.provider === 'string' && selection.provider.length > 0
      && typeof selection?.model === 'string' && selection.model.length > 0) {
      return { provider: selection.provider, model: selection.model, source: 'profile-default' }
    }
  } catch {
    // 默认模型服务不可用不能阻断生成。
  }
  return undefined
}

/** 把调用方的取消信号与超时合并成一个 deadline 信号。 */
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

/** 把一条文本裁剪到 MAX_LINE_CHARS，避免单条输入挤占整体预算。 */
function clipLine(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > MAX_LINE_CHARS ? `${clean.slice(0, MAX_LINE_CHARS)}…` : clean
}

/** 一个会话当天的投影文本：id、标题、目录、时间与 prompts/outcomes 要点，不含原始日志。 */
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
 * 组装输入文本并控制总字节：head 为当日统计（汇总计数），会话按从旧到新排列；
 * 超过 maxInputBytes 时按会话从旧到新逐个丢弃（保留最新的），并注明被裁掉的条数。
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

/** 可选到达宿主的 llm 服务（digest 同款防御）。 */
function requireLlm(ctx: any): { prepareCall(options: Record<string, unknown>, signal: AbortSignal): Promise<any> } {
  const llm = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || typeof llm.prepareCall !== 'function') {
    throw new Error('dsh-milestone: ctx.llm is unavailable in this composition')
  }
  return llm
}

/** 跑一次模型调用：流式收集 text-delta，检查 finish 状态，返回整段文本。 */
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

/** 调用生成前的公共准备：路由、deadline、prepareCall。 */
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
 * 生成一天的一句话简报。输入是该天 sessions 的投影与汇总计数（不含原始日志），
 * 超 maxInputBytes 时按会话从旧到新截断；输出预算 maxOutputTokens=cfg.briefTokens。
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
 * 生成一天的详细日报。结构沿用 session-digest 日报指令（system 级），输入为
 * milestone 的 sessions 投影；输出预算 maxOutputTokens=cfg.detailTokens。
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
