import type { Context } from '@deepseek-ai/cordis'
import { Config, DEFAULT_CONFIG } from './config.js'
import { generateBrief, generateDetail } from './generator.js'
import type { PluginConfig } from './generator.js'
import { GenQueue } from './queue.js'
import { scanDayCorpus } from './scanner.js'
import { MilestoneStore } from './store.js'
import type { ProcessedEntry } from './types.js'

export const name = 'dsh-milestone'

export const inject = ['sessionQuery', 'storageDomain']

export function apply(ctx: Context, config: Partial<typeof DEFAULT_CONFIG> = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config } as typeof DEFAULT_CONFIG & PluginConfig
  const store = new MilestoneStore()
  let queue: GenQueue | undefined
  // open 是异步的，effect 必须在成功后注册；注册之前的卸载由 storage domain
  // facility 自己的卸载兜底（Task 3 审查已确认），此处可接受。
  void (async () => {
    await store.open(ctx)
    ctx.effect(() => () => {
      queue?.stop()
      return store.close()
    })
    const outcome = await scanDayCorpus(ctx as any, cfg as any, store)
    // 已知天的并集：本次扫描触达的天 + 游标里出现过的天（历史天也补 brief）。
    const daySet = new Set<string>(outcome.daysTouched)
    const cursor = await store.getCursor()
    for (const entry of Object.values(cursor.processed)) {
      if (entry && typeof entry === 'object' && 'days' in entry) {
        for (const day of Object.keys((entry as ProcessedEntry).days)) daySet.add(day)
      }
    }
    // day 字符串降序即时间从新到旧。
    const days = [...daySet].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    const briefDays: string[] = []
    for (const day of days) {
      const record = await store.getDay(day)
      if (!record || record.briefStatus !== 'done') briefDays.push(day)
    }
    const detailDays = days.slice(0, cfg.detailPregenDays)
    queue = new GenQueue(ctx, cfg, store, { brief: generateBrief, detail: generateDetail })
    queue.enqueueDays(briefDays, ['brief'])
    queue.enqueueDays(detailDays, ['detail'])
    await queue.start()
  })().catch((error) => {
    ctx.logger?.warn?.('dsh-milestone: pregeneration failed:', error)
  })
}
