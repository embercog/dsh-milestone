import type { Context } from '@deepseek-ai/cordis'
import { Config, DEFAULT_CONFIG } from './config.js'
import { generateBrief, generateDetail } from './generator.js'
import type { PluginConfig } from './generator.js'
import { GenQueue } from './queue.js'
import { flushPending, registerRoutes } from './routes.js'
import type { RegenerateRequest } from './routes.js'
import { scanDayCorpus, scanNoteText } from './scanner.js'
import { MilestoneStore } from './store.js'
import type { ProcessedEntry } from './types.js'

export const name = 'dsh-milestone'

export const inject = ['sessionQuery', 'storageDomain']

export function apply(ctx: Context, config: Partial<typeof DEFAULT_CONFIG> = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config } as typeof DEFAULT_CONFIG & PluginConfig
  const store = new MilestoneStore()
  let queue: GenQueue | undefined
  // regenerate requests arriving before the queue mounts are buffered and flushed once it exists; no request is lost.
  const pendingRegen: RegenerateRequest[] = []
  // Note for a scan that stopped early; overview reads it lazily through a getter and it stays undefined until the scan finishes.
  let lastScanNote: string | undefined
  // The route layer reaches the store and queue lazily through getters: neither is ready until the async scan flow sets them up.
  const deps = {
    getDay: (key: string) => store.getDay(key),
    listDays: () => store.listDays(),
    getQueue: () => queue,
    pushPending: (entry: RegenerateRequest) => { pendingRegen.push(entry) },
    scanNote: () => lastScanNote,
  }
  // When connection is not mounted registerRoutes returns false with a note; the inject callback registers later once it mounts.
  registerRoutes(ctx, deps)
  // open is async, so the effect must be registered only after it succeeds; teardown before registration is covered by the storage domain
  // facility own disposal fallback (confirmed by the Task 3 review), which is acceptable here.
  void (async () => {
    await store.open(ctx)
    ctx.effect(() => () => {
      queue?.stop()
      return store.close()
    })
    const outcome = await scanDayCorpus(ctx as any, cfg as any, store)
    lastScanNote = scanNoteText(outcome)
    // Union of known days: days touched by this scan plus days present in the cursor (historical days also get a brief).
    const daySet = new Set<string>(outcome.daysTouched)
    const cursor = await store.getCursor()
    for (const entry of Object.values(cursor.processed)) {
      if (entry && typeof entry === 'object' && 'days' in entry) {
        for (const day of Object.keys((entry as ProcessedEntry).days)) daySet.add(day)
      }
    }
    // Descending day strings run newest to oldest.
    const days = [...daySet].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    const briefDays: string[] = []
    for (const day of days) {
      const record = await store.getDay(day)
      if (!record || record.briefStatus !== 'done') briefDays.push(day)
    }
    const detailDays = days.slice(0, cfg.detailPregenDays)
    queue = new GenQueue(ctx, cfg, store, { brief: generateBrief, detail: generateDetail })
    flushPending(pendingRegen, queue)
    queue.enqueueDays(briefDays, ['brief'])
    queue.enqueueDays(detailDays, ['detail'])
    await queue.start()
  })().catch((error) => {
    console.error('dsh-milestone: pregeneration failed:', error)
    ctx.logger?.warn?.('dsh-milestone: pregeneration failed:', error)
  })
}
