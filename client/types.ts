// Client-side mirrors of the Host route payloads. Declared locally instead of
// importing from src/ so the client bundle never pulls host modules in.
export type GenStatus = 'pending' | 'generating' | 'done' | 'failed'

export interface SessionEntry {
  id: string
  title?: string
  cwd?: string
  prompts?: string[]
  outcomes?: string[]
  startedAt?: number
  lastAt?: number
}

export interface DayStats {
  sessions: number
  userMessages: number
  toolCalls: number
  modelCalls: Record<string, number>
  hourBuckets: number[]
  files?: unknown[]
}

export interface DayRecord {
  day: string
  stats: DayStats
  sessions: SessionEntry[]
  brief?: string
  detail?: string
  briefStatus: GenStatus
  detailStatus: GenStatus
  briefAt?: number
  detailAt?: number
}

export interface OverviewDay {
  day: string
  userMessages: number
  sessions: number
  models: Record<string, number>
}

export interface OverviewBody {
  days: OverviewDay[]
  totals: {
    days: number
    userMessages: number
    sessions: number
    modelCalls: Record<string, number>
    hourBuckets: number[]
    cwdCounts?: Record<string, number>
  }
  scanNote?: string
}

export type Dictionary = Record<string, string>

export interface Translate {
  (key: string): string
}
