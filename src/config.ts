import Schema from 'schemastery'

export const DEFAULT_CONFIG = {
  timezone: undefined,
  scope: 'all',
  includeSubagents: false,
  detailPregenDays: 7,
  maxSessionReads: 16,
  maxLogBytes: 33554430,
  scanBudgetMs: 25000,
  yieldBetweenReads: true,
  briefTokens: 256,
  detailTokens: 2048,
  llm: {
    provider: undefined,
    model: undefined,
    maxInputBytes: 524288,
    timeoutMs: 180000,
  },
  queueRetry: 2,
}

export const Config = Schema.object({
  timezone: Schema.string().description('生成画像使用的 IANA 时区，留空跟随宿主'),
  scope: Schema.string().default('all').description('扫描范围：all 为全部会话，current-cwd 仅宿主进程工作目录下的会话'),
  includeSubagents: Schema.boolean().default(false).description('是否把子代理会话纳入画像统计'),
  detailPregenDays: Schema.number().default(7).description('预生成详细报告的天数窗口'),
  maxSessionReads: Schema.number().default(16).description('单次扫描最多读取的会话数'),
  maxLogBytes: Schema.number().default(33554430).description('单个会话日志读取的字节上限'),
  scanBudgetMs: Schema.number().default(25000).description('单次扫描的时间预算（毫秒）'),
  yieldBetweenReads: Schema.boolean().default(true).description('读取会话之间是否让出事件循环'),
  briefTokens: Schema.number().default(256).description('简版画像的目标 token 数'),
  detailTokens: Schema.number().default(2048).description('详细画像的目标 token 数'),
  llm: Schema.object({
    provider: Schema.string().description('LLM 提供商 id，留空使用默认路由'),
    model: Schema.string().description('LLM 模型 id，留空使用默认模型'),
    maxInputBytes: Schema.number().default(524288).description('送入 LLM 的输入字节上限'),
    timeoutMs: Schema.number().default(180000).description('LLM 请求超时（毫秒）'),
  }).description('画像生成使用的 LLM 设置'),
  queueRetry: Schema.number().default(2).description('后台队列任务失败重试次数'),
}).description('dsh-milestone 开发者使用画像配置')
