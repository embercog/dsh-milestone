import type { DayRecord } from './types.js'
import type { PluginConfig } from './generator.js'

/** 队列支持的生成种类。 */
export type GenKind = 'brief' | 'detail'

/** 生成器接口：与 generator.ts 的 generateBrief/generateDetail 同构，便于测试替身。 */
export interface GenFunctions {
  brief(ctx: any, cfg: PluginConfig, record: DayRecord, signal?: AbortSignal): Promise<string>
  detail(ctx: any, cfg: PluginConfig, record: DayRecord, signal?: AbortSignal): Promise<string>
}

/** 队列依赖的存储接口（MilestoneStore 的子集）。 */
export interface GenQueueStore {
  getDay(key: string): Promise<DayRecord | undefined>
  putDay(record: DayRecord): Promise<void>
}

/** 一个待执行项：某天的某一种生成。 */
interface QueueItem {
  key: string
  kind: GenKind
}

const STATUS_KEY: Record<GenKind, 'briefStatus' | 'detailStatus'> = {
  brief: 'briefStatus',
  detail: 'detailStatus',
}

/**
 * 串行预生成队列：同一时间只跑一个生成任务，按天从新到旧执行；失败按
 * queueRetry 次重试后置 failed 并继续下一天。stop 后未执行的项保持 pending，
 * 再次 start 从断点继续。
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
   * 入队若干天的若干种生成：按 (day, kind) 去重，已在队列（或执行中）的项跳过。
   * 队列整体保持 day 字符串降序（从新到旧），同天内按 kinds 传入顺序。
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
   * 启动串行消费循环。已在运行时幂等返回当前循环；返回的 Promise 在队列
   * 排空或 stop 中断时 resolve。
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

  /** 停止队列：中断当前等待点，未执行项留在 pending 中保持 pending 状态。 */
  stop(): void {
    this.controller?.abort()
  }

  /** 当前是否被 stop 中断（尚未排空）。 */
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

  /** 处理单项：置 generating → 调生成器（含重试）→ 写 done/failed。 */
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
        // 中途被 stop：把该项放回队首，状态留在 generating，下次 start 会重跑。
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
        // 记最后一个错误之外无需额外信息：状态落盘由 failed 表达，继续重试或下一天。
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
