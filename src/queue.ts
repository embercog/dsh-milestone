import type { DayRecord } from './types.js'
import type { PluginConfig } from './generator.js'

/** Generation kinds the queue supports. */
export type GenKind = 'brief' | 'detail'

/** Generator interface: structurally identical to generateBrief/generateDetail in generator.ts, easing test doubles. */
export interface GenFunctions {
  brief(ctx: any, cfg: PluginConfig, record: DayRecord, signal?: AbortSignal): Promise<string>
  detail(ctx: any, cfg: PluginConfig, record: DayRecord, signal?: AbortSignal): Promise<string>
}

/** Storage interface the queue depends on (a subset of MilestoneStore). */
export interface GenQueueStore {
  getDay(key: string): Promise<DayRecord | undefined>
  putDay(record: DayRecord): Promise<void>
}

/** One pending item: one generation kind for one day. */
interface QueueItem {
  key: string
  kind: GenKind
}

const STATUS_KEY: Record<GenKind, 'briefStatus' | 'detailStatus'> = {
  brief: 'briefStatus',
  detail: 'detailStatus',
}

/**
 * Serial pregeneration queue: only one generation runs at a time, days newest-first; a failure retries
 * queueRetry times then marks failed and moves on. Items not run before stop stay queued as pending,
 * and a later start resumes from the breakpoint.
 */
export class GenQueue {
  private pending: QueueItem[] = []
  private queued = new Set<string>()
  private controller?: AbortController
  private running?: Promise<void>

  constructor(
    private ctx: any,
    private cfg: PluginConfig,
    private store: GenQueueStore,
    private gen: GenFunctions,
  ) {}

  /**
   * Enqueue several generation kinds for several days: deduped by (day, kind); items already queued (or running) are skipped.
   * The queue keeps descending day order (newest first); within one day, kinds follow the given order.
   */
  enqueueDays(keys: string[], kinds: GenKind[]): void {
    for (const key of keys) {
      for (const kind of kinds) {
        const id = `${kind}:${key}`
        if (this.queued.has(id)) continue
        this.queued.add(id)
        this.pending.push({ key, kind })
      }
    }
    this.pending.sort((a, b) =>
      a.key === b.key ? 0 : (a.key < b.key ? 1 : -1))
  }

  /**
   * Start the serial consumption loop. Idempotent while running, returning the current loop; the returned promise resolves
   * when the queue drains or stop interrupts it.
   */
  start(): Promise<void> {
    if (this.running) return this.running
    this.controller = new AbortController()
    this.running = this.loop().finally(() => {
      this.running = undefined
      this.controller = undefined
    })
    return this.running
  }

  /** Stop the queue: interrupt the current await point; unrun items stay queued and remain pending. */
  stop(): void {
    this.controller?.abort()
  }

  /** Whether stop interrupted the queue before it drained. */
  get stopped(): boolean {
    return this.controller?.signal.aborted ?? false
  }

  private async loop(): Promise<void> {
    while (true) {
      const controller = this.controller
      if (!controller || controller.signal.aborted) return
      const item = this.pending.shift()
      if (!item) return
      if (controller.signal.aborted) {
        this.pending.unshift(item)
        return
      }
      await this.process(item, controller.signal)
    }
  }

  /** Process one item: mark generating, call the generator (with retries), then write done or failed. */
  private async process(item: QueueItem, signal: AbortSignal): Promise<void> {
    const { key, kind } = item
    const statusKey = STATUS_KEY[kind]
    const record = await this.store.getDay(key)
    if (!record) {
      this.release(item)
      return
    }
    if (record[statusKey] === 'done') {
      this.release(item)
      return
    }
    record[statusKey] = 'generating'
    await this.store.putDay(record)
    const generate = kind === 'brief' ? this.gen.brief : this.gen.detail
    const maxAttempts = Math.max(1, this.cfg.queueRetry) + 1
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal.aborted) {
        // Stopped mid-flight: put the item back at the queue head and leave its status generating; the next start reruns it.
        this.pending.unshift(item)
        return
      }
      try {
        const text = await generate(this.ctx, this.cfg, record, signal)
        record[kind] = text
        record[kind === 'brief' ? 'briefAt' : 'detailAt'] = Date.now()
        record[statusKey] = 'done'
        await this.store.putDay(record)
        this.release(item)
        return
      } catch {
        // Nothing beyond the last error needs recording: the failed status is persisted as-is, then retry or move to the next day.
      }
    }
    record[statusKey] = 'failed'
    await this.store.putDay(record)
    this.release(item)
  }

  private release(item: QueueItem): void {
    this.queued.delete(`${item.kind}:${item.key}`)
  }
}
