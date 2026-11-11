/** milestone 域的持久化数据形状：日统计、日会话条目、日记录、全局扫描水位。 */

/** 生成类字段（brief/detail）的生成状态。 */
export type GenStatus = 'pending' | 'generating' | 'done' | 'failed'

/** 单日聚合统计。hourBuckets 为 48 个半小时桶的计数。 */
export interface DayStats {
  sessions: number
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: number[]
  files: string[]
}

/** 日记录里的单个会话条目：由该会话当日投影提炼的展示信息。 */
export interface DaySessionEntry {
  id: string
  title: string
  cwd: string
  prompts: string[]
  outcomes: string[]
  startedAt: number
  lastAt: number
}

/**
 * scanner 提供的会话 upsert：entry 本体加上本次重放的完整计数投影。
 * counts 是 merge 的扣减/累加依据，不落盘（落盘的仍是 DaySessionEntry）。
 */
export interface SessionUpsertEntry extends DaySessionEntry {
  counts: DayStats
}

/** 一天的完整记录：聚合统计 + 会话条目 + 生成的 brief/detail。 */
export interface DayRecord {
  day: string
  stats: DayStats
  sessions: DaySessionEntry[]
  brief?: string
  detail?: string
  briefStatus: GenStatus
  detailStatus: GenStatus
  briefAt?: number
  detailAt?: number
}

/** 单个会话在某天的上次投影：counts 用于重放反向扣减，entry 为上次写入的条目。 */
export interface ProcessedDay {
  counts: DayStats
  entry: DaySessionEntry
}

/** 游标里单个会话的处理水位：日志 mtime 加上各天的上次投影（重放防双算）。 */
export interface ProcessedEntry {
  mtimeMs: number
  days: Record<string, ProcessedDay>
}

/** 全局游标：上次全量扫描时间 + sessionId → 处理水位。值兼容 Task 3 存量的纯数字 mtime。 */
export interface GlobalCursor {
  lastScanAt: number
  processed: Record<string, ProcessedEntry | number>
}

/** merge 的增量：对现有 DayStats 的数值型增量（hourBuckets 允许短于 48 的稀疏数组）。 */
export interface StatsDelta {
  sessions: number
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: number[]
  files: string[]
}

/** 同 sessionId 上一次投影的 counts，按 id 索引；重放时用于反向扣减，防双算。 */
export type PreviousById = Record<string, SessionUpsertEntry | undefined>
