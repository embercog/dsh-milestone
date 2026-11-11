// 最小占位：后续任务逐步装配 scanner/store/queue/routes。
import type { Context } from '@deepseek-ai/cordis'
import { Config, DEFAULT_CONFIG } from './config.js'

export const name = 'dsh-milestone'

export const inject = ['sessionQuery', 'storageDomain']

export function apply(ctx: Context, config: Partial<typeof DEFAULT_CONFIG> = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config }
  console.log(`dsh-milestone: ready (timezone=${cfg.timezone ?? 'host'}, detailPregenDays=${cfg.detailPregenDays})`)
}
