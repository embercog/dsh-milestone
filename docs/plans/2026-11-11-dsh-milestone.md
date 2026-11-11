# dsh-milestone 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 dsh-milestone 插件中实现开发者使用画像：热力图 + 模型偏好 + 时段分布 + 每日问答次数，点开某天可看当天做了什么（brief/detail 双版本 AI 日报，预生成）。

**Architecture:** 双半边 cordis 插件。Host 半边（TS→dist/）：`sessionQuery` 增量扫描会话日志 → 纯统计预计算存入 `storageDomain` 的 `milestone` domain（per-record 按天一条）→ 后台串行队列预生成 LLM 文本（brief 全部天数、detail 最近 N 天）→ 经 `ctx.connection` Fetch 路由供前端读取。Client 半边（JS bundle）：侧边栏整页 React。

**Tech Stack:** TypeScript 5（module:esnext + moduleResolution:bundler，纯 ESM）、zod、cordis ^4.1.0（peer，仅 type import）、@deepseek-ai/dsh-tools 0.2.2-rc.1（锁死，勿覆盖）、React（client 经 `window.__ModuleLoader__` require，不打包进产物）、vitest（单测）、esbuild（client 打包）。

**Spec:** `dsh-milestone/docs/specs/2026-11-11-dsh-milestone-design.md`（与计划同仓库，随 dsh-milestone 管理）

## Global Constraints

- cordis 是 peerDependency：源码只 `import type { Context } from '@deepseek-ai/cordis'`，编译后不得有 cordis 值导入；运行时服务一律经 `ctx`。
- 不注册任何工具；现有 `dsh_milestone` 工具与 diff 卡片代码全部删除。
- 不自造 `~/.dsh/...` 路径：持久化只经 `ctx.storageDomain`（domain 名 `milestone`，layout `per-record`，`invalidRecords: 'backup-and-skip'`）。
- 扫描成本契约沿用 session-digest：候选会话由（创建时间 / `ctx.sessions` 存活 / 日志 mtime）三信号选出；受 maxSessionReads、maxLogBytes、scanBudgetMs、request.signal 四重预算约束；读取之间 `await new Promise(setImmediate)` 让出事件循环。
- 页面样式遵循 DSH Web 契约：根节点输出 `data-dsh-plugin="dsh-milestone"`，各部件 `data-dsh-part`；颜色只用宿主 CSS 变量（如 `var(--dsw-alias-*)`）；提供 zh/en 双语字典。
- 禁止任何分隔横幅注释（`# ---- x ----`、`// ---- x ----`、`/* ---- x ---- */`）；注释只用语言常规行注释。
- 本地无 node_modules 的 bundle 环境下 Host 侧不 import 任何第三方包（zod 只用于 domain schema 时须确认 dsh-storage-domain 的 zod 是随 dsh 包线提供的；若插件将安装进 profile node_modules 则可用 —— 本项目按"安装进 profile node_modules"设计，依赖可用）。

---

## File Structure

```
dsh-milestone/
  package.json              # 改：去 dsh-tools 可选保留？(保留, client 无需)；加 vitest/esbuild/zod scripts
  tsconfig.json             # 已有，确认
  cordis.patch.yml          # 改：config 全量默认值
  src/
    index.ts                # 插件入口：inject、apply、装配 scanner/queue/routes
    config.ts               # DEFAULT_CONFIG + Schemastery Config 声明
    domain.ts               # defineDomain spec + zod schema（DayRecord、GlobalCursor）
    types.ts                # DayStats、DaySessionEntry、GenStatus、OverviewPayload 等共享类型
    dayjs.ts                # 时区日界工具：epochMs → 'YYYY-MM-DD'（用 Intl，无依赖）
    scanner.ts              # 候选发现 + sessionQuery 读取 + 成本预算 + 增量游标
    project.ts              # 单会话事件流 → 当天 stats/sessions 投影（纯函数，单测主战场）
    store.ts                # domain 打开/关闭、DayRecord 读写合并、global 游标读写
    generator.ts            # LLM brief/detail 生成（prompt 参考 digest）、genStatus 管理
    queue.ts                # 串行生成队列：入队规则（brief 从新到旧 + 最近 N 天 detail）、重试
    routes.ts               # ctx.connection 三个 Fetch 路由
  client/
    index.js                # 入口：window.__ModuleLoader__.load({...})
    page.js                 # 整页组件：标签墙 + 热力图 + 统计卡 + 日详情面板
    heatmap.js              # GitHub 式热力图组件
    daypanel.js             # 单日详情面板（stats/sessions/brief/detail + genStatus 渐进）
    i18n.js                 # zh/en 字典
    styles.js               # 内联样式工厂（CSS 变量 + data-dsh-part）
  test/
    dayjs.test.ts           # 日界与半小时桶
    project.test.ts         # 投影纯函数（fixture 事件流）
    store-merge.test.ts     # DayRecord 合并语义
    queue.test.ts           # 入队排序与 genStatus 流转（mock generator）
  verify/
    selftest.mjs            # 端到端装载验证（沿用 digest verify 模式）
  docs/
    specs/…design.md        # 设计 spec（本目录，随插件仓库管理）
    plans/…milestone.md     # 本计划
```

---

### Task 1: 清理脚手架 + 构建与测试基座

**Files:**
- Modify: `dsh-milestone/package.json`、`dsh-milestone/src/index.ts`（整文件重写为最小插件）、`dsh-milestone/cordis.patch.yml`
- Create: `dsh-milestone/tsconfig.json`（若缺字段）、`dsh-milestone/vitest.config.ts`、`dsh-milestone/test/smoke.test.ts`、`dsh-milestone/src/config.ts`

**Interfaces:**
- Produces: `export const name = 'dsh-milestone'`；`export const inject`；`DEFAULT_CONFIG`（config.ts）；`Config`（Schemastery 对象，供 loader 渲染配置页）。

- [ ] **Step 1: 重写 src/index.ts 为最小插件**

```ts
// 最小占位：后续任务逐步装配 scanner/store/queue/routes。
import type { Context } from '@deepseek-ai/cordis'
import { Config, DEFAULT_CONFIG } from './config.js'

export const name = 'dsh-milestone'

export const inject = ['sessionQuery', 'storageDomain']

export function apply(ctx: Context, config: Partial<typeof DEFAULT_CONFIG> = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config }
  console.log(`dsh-milestone: ready (timezone=${cfg.timezone ?? 'host'}, detailPregenDays=${cfg.detailPregenDays})`)
}
```

注意：tsc+bundler resolution 下相对导入写 `./config.js`（编译后 ESM 正确解析）。

- [ ] **Step 2: 写 src/config.ts**

DEFAULT_CONFIG 字段与默认值（逐字）：
`timezone: undefined`、`scope: 'all'`、`includeSubagents: false`、`detailPregenDays: 7`、`maxSessionReads: 16`、`maxLogBytes: 33554430`、`scanBudgetMs: 25000`、`yieldBetweenReads: true`、`briefTokens: 256`、`detailTokens: 2048`、`llm: { provider: undefined, model: undefined, maxInputBytes: 524288, timeoutMs: 180000 }`、`queueRetry: 2`。

同时导出 Schemastery `Config` 对象（照抄 digest 的 schemasteryBases 思路太重；直接用 `import Schema from 'schemastery'` 并加入 dependencies，因为本插件安装进 profile node_modules，可解析）。每个字段给 `.description()` 中文说明，`role: 'table'` 不需要。

- [ ] **Step 3: package.json 调整**

- `"dsh"` 块补 `"client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-sidebar", "@deepseek-ai/dsh-client-ui-layout"] }`（与 digest 一致，Task 8 才有产物但先声明）。
- scripts 增加：`"test": "vitest run"`、`"build:client": "node build-client.mjs"`。
- devDependencies 增加：`vitest`、`esbuild`、`zod`、`schemastery`。dependencies 增加 `esbuild` 不需要（打包期用）；`zod`、`schemastery` 进 dependencies（运行时 schema 需要）。
- exports 增加 `"./client": "./dist/client.js"`。

- [ ] **Step 4: vitest 基座 + 冒烟测试**

`test/smoke.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/config.js'

describe('config', () => {
  it('has sane defaults', () => {
    expect(DEFAULT_CONFIG.detailPregenDays).toBe(7)
    expect(DEFAULT_CONFIG.maxSessionReads).toBe(16)
  })
})
```

- [ ] **Step 5: 跑通**

Run: `cd dsh-milestone && pnpm install && pnpm run typecheck && pnpm test`
Expected: typecheck 通过、1 test passed。

- [ ] **Step 6: Commit**

```bash
git add dsh-milestone
git commit -m "feat(milestone): strip tool scaffold, add config and test base"
```

---

### Task 2: 时区日界工具

**Files:**
- Create: `dsh-milestone/src/dayjs.ts`
- Test: `dsh-milestone/test/dayjs.test.ts`

**Interfaces:**
- Produces: `dayKey(epochMs: number, timezone?: string): string`（'YYYY-MM-DD'）；`halfHourBucket(epochMs: number, timezone?: string): number`（0–47）；`enumerateDays(fromKey: string, toKey: string): string[]`（含两端，升序）。

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import { dayKey, halfHourBucket, enumerateDays } from '../src/dayjs.js'

describe('dayKey', () => {
  it('partitions by IANA zone day boundary', () => {
    // 2026-11-10T17:00Z 是上海 11-11 01:00、UTC 11-10 17:00
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0), 'Asia/Shanghai')).toBe('2026-11-11')
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0), 'UTC')).toBe('2026-11-10')
  })
  it('uses host zone when timezone unset', () => {
    expect(dayKey(Date.UTC(2026, 10, 10, 17, 0))).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('halfHourBucket', () => {
  it('maps 09:05 local to bucket 18 and 23:59 to 47', () => {
    expect(halfHourBucket(Date.UTC(2026, 10, 11, 1, 5), 'Asia/Shanghai')).toBe(18)
    expect(halfHourBucket(Date.UTC(2026, 10, 11, 15, 59), 'Asia/Shanghai')).toBe(47)
  })
})

describe('enumerateDays', () => {
  it('is inclusive and ascending', () => {
    expect(enumerateDays('2026-11-10', '2026-11-12')).toEqual(['2026-11-10', '2026-11-11', '2026-11-12'])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**：Run `pnpm test -- dayjs`，Expected FAIL（模块不存在）。

- [ ] **Step 3: 实现（Intl，零依赖）**

```ts
const dtfCache = new Map<string, Intl.DateTimeFormat>()
function dtf(timezone?: string): Intl.DateTimeFormat {
  const key = timezone ?? ''
  let f = dtfCache.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    })
    dtfCache.set(key, f)
  }
  return f
}

export function dayKey(epochMs: number, timezone?: string): string {
  const parts = dtf(timezone).formatToParts(new Date(epochMs))
  const get = (t: string) => parts.find(p => p.type === t)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function halfHourBucket(epochMs: number, timezone?: string): number {
  const parts = dtf(timezone).formatToParts(new Date(epochMs))
  const get = (t: string) => Number(parts.find(p => p.type === t)!.value)
  return get('hour') * 2 + (get('minute') >= 30 ? 1 : 0)
}

export function enumerateDays(fromKey: string, toKey: string): string[] {
  const out: string[] = []
  // dayKey 循环推进：以 UTC 正午为锚避免 DST 边界抖动
  let t = Date.UTC(Number(fromKey.slice(0, 4)), Number(fromKey.slice(5, 7)) - 1, Number(fromKey.slice(8, 10)), 12)
  const end = Date.UTC(Number(toKey.slice(0, 4)), Number(toKey.slice(5, 7)) - 1, Number(toKey.slice(8, 10)), 12)
  for (; t <= end; t += 86400000) out.push(dayKey(t))
  return out
}
```

注意 `en-CA` locale 输出即 `YYYY-MM-DD`；`hour` 可能是 `'24'`（en-CA 不会，但实现里对 24 归 0 做防御）。

- [ ] **Step 4: 跑测试通过**；**Step 5: Commit** `feat(milestone): timezone day-key and half-hour buckets`。

---

### Task 3: domain 声明与存储层

**Files:**
- Create: `dsh-milestone/src/types.ts`、`dsh-milestone/src/domain.ts`、`dsh-milestone/src/store.ts`
- Test: `dsh-milestone/test/store-merge.test.ts`

**Interfaces:**
- Produces:
  - `type GenStatus = 'pending' | 'generating' | 'done' | 'failed'`
  - `interface DayStats { sessions: number; userMessages: number; toolCalls: number; modelCalls: Record<string, number>; hourBuckets: number[]; files: string[] }`
  - `interface DaySessionEntry { id: string; title: string; cwd: string; prompts: string[]; outcomes: string[]; startedAt: number; lastAt: number }`
  - `interface DayRecord { day: string; stats: DayStats; sessions: DaySessionEntry[]; brief?: string; detail?: string; briefStatus: GenStatus; detailStatus: GenStatus; briefAt?: number; detailAt?: number }`
  - `interface GlobalCursor { lastScanAt: number; processed: Record<string, number> }`（sessionId → 日志 mtimeMs 已处理水位）
  - `milestoneDomain = defineDomain({ name: 'milestone', version: 1, layout: 'per-record', invalidRecords: 'backup-and-skip', global: ..., tables: { days: domainTable<string, DayRecord>(daySchema) } })`
  - `class MilestoneStore { open(ctx): Promise<void>; getDay(key): Promise<DayRecord | undefined>; putDay(record): Promise<void>; mergeDay(key, statsDelta, sessionUpserts): Promise<DayRecord>; getCursor()/putCursor(); close(): Promise<void> }`

- [ ] **Step 1: types.ts 定义上述类型（附 JSDoc）**

- [ ] **Step 2: domain.ts —— zod schema + defineDomain**

```ts
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { DayRecord, GlobalCursor } from './types.js'

const genStatus = z.enum(['pending', 'generating', 'done', 'failed'])

const statsSchema = z.object({
  sessions: z.number().int().nonnegative(),
  userMessages: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  modelCalls: z.record(z.string(), z.number().int().nonnegative()),
  hourBuckets: z.array(z.number().int().nonnegative()).length(48),
  files: z.array(z.string()),
}).strict()

const sessionEntrySchema = z.object({
  id: z.string(), title: z.string(), cwd: z.string(),
  prompts: z.array(z.string()), outcomes: z.array(z.string()),
  startedAt: z.number(), lastAt: z.number(),
}).strict()

const daySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  stats: statsSchema,
  sessions: z.array(sessionEntrySchema),
  brief: z.string().optional(), detail: z.string().optional(),
  briefStatus: genStatus, detailStatus: genStatus,
  briefAt: z.number().optional(), detailAt: z.number().optional(),
}).strict()

const cursorSchema = z.object({
  lastScanAt: z.number(),
  processed: z.record(z.string(), z.number()),
}).strict()

export const milestoneDomain = defineDomain({
  name: 'milestone', version: 1, layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  global: { schema: cursorSchema },
  tables: { days: domainTable<string, DayRecord>(daySchema) },
})
```

（`@deepseek-ai/dsh-storage-domain` 进 dependencies，版本与 dsh 包线一致；若 npm 上无此包名，则用 `ctx.storageDomain` 的运行时形态而无编译期 import —— 实现时先 `pnpm view @deepseek-ai/dsh-storage-domain versions` 确认，无则改为纯运行时声明并把 schema 留作文档。）

- [ ] **Step 3: store.ts 实现 open/getDay/putDay/mergeDay/getCursor/putCursor/close**

- `open`：`ctx.effect(() => { const d = this.domain!; return () => d.close() })` 之外，`this.domain = await ctx.storageDomain.open(milestoneDomain)`（按 schedule 插件同样方式：open 是 async）。
- `mergeDay(key, statsDelta, sessionUpserts)`：读旧记录（无则 `emptyDay(key)`）→ stats 数值逐字段相加、`modelCalls` 逐 key 相加、`hourBuckets` 逐桶相加、`files` 去重合并（上限 200 条，超出截断最旧）、`sessions` 按 id upsert（新 entry 的 prompts/outcomes 覆盖旧的——因为重扫是全量重放该会话）→ putDay。
- 重扫同一天时不双算：scanner 保证对同一 sessionId 只在日志 mtime 变化后重放，mergeDay 接收的是"该会话本次重放的完整投影"，因此对已存在的 sessionId 先**减去旧 entry 的计数再加新的**（实现为：sessionUpserts 前先读旧 entry，构造反向 delta）。

- [ ] **Step 4: store-merge.test.ts —— mergeDay 语义（用内存 mock KvTable，不依赖真 backend）**

```ts
import { describe, expect, it } from 'vitest'
import { mergeDayRecord } from '../src/store.js'

const empty = (day: string) => ({ day, stats: { sessions: 0, userMessages: 0, toolCalls: 0, modelCalls: {}, hourBuckets: new Array(48).fill(0), files: [] }, sessions: [], briefStatus: 'pending', detailStatus: 'pending' })

const entry = (id: string, userMessages: number) => ({
  id, title: `t-${id}`, cwd: '/w', prompts: ['p'], outcomes: ['o'],
  startedAt: 1, lastAt: 2,
  counts: { userMessages, toolCalls: 1, modelCalls: { glm: 1 }, hourBuckets: [10], files: ['/a'] } as never,
})
```

测试用例（对导出的纯函数 `mergeDayRecord(oldRecord, deltas, upserts, previousById)`）：
1. 新天 + 新会话 → sessions=1、userMessages 累加、hourBuckets[10]=10。
2. 同一 sessionId 重放（旧 entry userMessages=5，新投影=7）→ userMessages 净 +2，sessions 仍 1。
3. brief/briefStatus 字段在 merge 中原样保留。

- [ ] **Step 5: 跑测试**（先失败后实现 `mergeDayRecord` 纯函数，store 类只做 IO 包装）；**Step 6: Commit** `feat(milestone): milestone storage domain and merge semantics`。

---

### Task 4: 扫描器（候选发现 + 投影 + 增量游标）

**Files:**
- Create: `dsh-milestone/src/scanner.ts`、`dsh-milestone/src/project.ts`
- Test: `dsh-milestone/test/project.test.ts`

**Interfaces:**
- Consumes: Task 2 `dayKey/halfHourBucket`、Task 3 `MilestoneStore`。
- Produces:
  - `interface ScanOutcome { scanned: number; skipped: number; stopped?: 'reads' | 'time'; daysTouched: string[] }`
  - `scanDayCorpus(ctx, cfg, store, signal): Promise<ScanOutcome>`（全量增量扫描入口，启动时调用）
  - `projectSessionEvents(sessionId: string, title: string, cwd: string, events: ProjectEvent[], timezone?: string): SessionProjection` —— 纯函数
  - `interface SessionProjection { entries: Map<string, { entry: DaySessionEntry; counts: { userMessages: number; toolCalls: number; modelCalls: Record<string, number>; hourBuckets: [number, number][]; files: string[] } }> }`（Map key = dayKey）

- [ ] **Step 1: project.ts 事件流 → 投影（纯函数，主战场）**

`ProjectEvent` 松散类型（sessionQuery 返回的事件结构，参考 digest 的 filterEvents/listEvents 输出）：`{ type: string; ts?: number; role?: string; text?: string; model?: string; tool?: string; target?: string[] }`。规则（逐条对照 digest 的投影语义）：
- `user` 消息（过滤 harness 注入：text 以 `<` 开头且含 `system-reminder` 等标记跳过——沿用 digest `filterInjectedUserText` 的判据）→ 归入其 ts 所在天的 `userMessages+1`，text 截 240 字进 `prompts`（每会话每天最多 3 条，超出丢最旧）。
- assistant 可见文本（非序列化工具调用）→ 截 240 字进 `outcomes`（每天最多 3 条）。
- `tool/call` 类事件 → `toolCalls+1`，target 路径进 `files`（去重，上限 12/天）。
- 带 `model` 字段的事件（assistant 消息）→ `modelCalls[model]+1`。
- 每个事件的 ts → `halfHourBucket` 计入。
- 会话跨天：按 dayKey 分组，每天独立 entry（startedAt=当天首个事件 ts）。

- [ ] **Step 2: project.test.ts 失败测试**

fixture：3 个事件（09:05 用户消息、09:07 assistant 文本带 model:'glm-5.3'、09:10 tool/call target ['/w/a.ts']）+ 1 个次日 00:05 用户消息。断言：两天 entry；第一天 userMessages=1/modelCalls['glm-5.3']=1/hourBuckets 含 18/files 含 '/w/a.ts'；第二天 userMessages=1；harness 注入文本被过滤的用例。

- [ ] **Step 3: 实现 project.ts 至测试通过**

- [ ] **Step 4: scanner.ts**

```ts
export async function scanDayCorpus(ctx, cfg, store, signal): Promise<ScanOutcome> {
  const cursor = await store.getCursor()
  const records = await ctx.sessionQuery.listSessions(undefined)
  // 三信号候选：createdToday || ctx.sessions 存活 || 日志 mtime > cursor.processed[id]
  const candidates = selectCandidates(ctx, records, cursor, cfg)
  const deadline = Date.now() + cfg.scanBudgetMs
  let reads = 0, scanned = 0, skipped = 0, stopped
  const daysTouched = new Set<string>()
  for (const item of candidates) {
    if (signal?.aborted) break
    if (reads >= cfg.maxSessionReads) { stopped = 'reads'; break }
    if (Date.now() > deadline) { stopped = 'time'; break }
    if (item.logBytes > cfg.maxLogBytes) { skipped++; continue }
    if (cfg.yieldBetweenReads) await new Promise(r => setImmediate(r))
    const events = await ctx.sessionQuery.listEvents(item.id)
    const projection = projectSessionEvents(item.id, item.title, item.cwd, normalize(events), cfg.timezone)
    // 跨天回写：对每个受影响天 mergeDay，带上该会话旧投影的反向 delta
    for (const [day, p] of projection.entries) {
      await store.mergeDay(day, p.counts, p.entry)
      daysTouched.add(day)
    }
    await store.putCursorProcessed(item.id, item.logMtimeMs)
    reads++; scanned++
  }
  await store.putCursor({ ...cursor, lastScanAt: Date.now() })
  return { scanned, skipped, stopped, daysTouched: [...daysTouched] }
}
```

反向 delta：mergeDay 内部按 Task 3 语义处理（读旧 entry 构造反向）；scanner 只传新投影。normalize 把 sessionQuery 事件转成 ProjectEvent（读 digest index.js 的 filterEvents 输出结构照抄字段名）。

- [ ] **Step 5: scanner 手动验证**（无单测，逻辑薄）：写 `verify/selftest.mjs`（Task 8 完善）暂跳过。**Commit** `feat(milestone): incremental corpus scanner with cost bounds`。

---

### Task 5: LLM 生成器 + 串行队列

**Files:**
- Create: `dsh-milestone/src/generator.ts`、`dsh-milestone/src/queue.ts`
- Test: `dsh-milestone/test/queue.test.ts`

**Interfaces:**
- Consumes: Task 3 store（genStatus 流转）、Task 4 stats/sessions。
- Produces:
  - `generateBrief(ctx, cfg, record, signal): Promise<string>`（一句话 + 当天会话次数；maxOutputTokens=cfg.briefTokens）
  - `generateDetail(ctx, cfg, record, signal): Promise<string>`（参考 digest 日报格式；maxOutputTokens=cfg.detailTokens）
  - prompt 输入 = 该天 sessions 的 prompts/outcomes + 汇总计数（**不含**原始日志，避免超 maxInputBytes；超限时按会话从旧到新截断）。
  - `class GenQueue { enqueueDays(keys, kinds); start(); stop(); }` —— 串行、queueRetry 次重试、失败置 failed。

- [ ] **Step 1: generator.ts**

经 `ctx.get('llm')` 可选到达（digest 1256 行同款防御）；调用形态照抄 digest 的 `generateSummary`（provider/model 未设则跟随默认）。prompt 模板：

brief（中文）：`你是开发日志助手。以下是开发者 {day} 在 DeepSeek Harness 中的会话活动：{活动清单}。用一两句话总结这一天做了什么，并说明当天会话次数是 {n}。`
detail（中文）：沿用 digest 的日报指令风格（读 digest index.js 中 summary prompt 原文照抄结构），输入换成 milestone 的 sessions 投影。

写 record：成功 → `brief/briefAt/briefStatus='done'`；异常 → `briefStatus='failed'`。

- [ ] **Step 2: queue.test.ts（mock generator + mock store）**

```ts
const store = { getDay: vi.fn(async k => records[k]), putDay: vi.fn(async r => { records[r.day] = r }) }
const gen = { brief: vi.fn(async () => `brief of ${cur}`), detail: vi.fn(async () => `detail of ${cur}`) }
```

用例：
1. 入队 ['2026-11-09','2026-11-11','2026-11-10']（brief）→ 执行顺序从新到旧：11-11 → 11-10 → 11-09。
2. genStatus 流转：执行前置 generating，成功后 done，记录里 brief 有值。
3. brief 抛错重试 queueRetry 次后置 failed，队列继续下一天。

- [ ] **Step 3: 实现 queue.ts 至通过**（串行 async 循环；stop 用 AbortController；enqueueDays 去重）。

- [ ] **Step 4: index.ts 装配扫描+队列**

apply 内：`ctx.effect(() => { ... })`；启动流程按 spec：开 store → scanDayCorpus → 入队 brief（所有缺失天，从新到旧）+ detail（最近 detailPregenDays 天）→ queue.start()。卸载：queue.stop() + store.close()。

- [ ] **Step 5: typecheck + test 全绿；Commit** `feat(milestone): brief/detail generators with serial pregen queue`。

---

### Task 6: Fetch 路由

**Files:**
- Create: `dsh-milestone/src/routes.ts`
- Modify: `dsh-milestone/src/index.ts`（装配）

**Interfaces:**
- Consumes: store、queue。
- Produces: `registerRoutes(ctx, deps): boolean`（照抄 digest 1454 行模式：`ctx.inject(['connection'], ...)` + `connection.fetch.register`）。
  - `GET /api/milestone/overview` → `{ days: Array<{ day, userMessages, sessions, models }>, totals: { days: number, userMessages: number, sessions: number, modelCalls: Record<string, number>, hourBuckets: number[] }, scanNote?: string }`
  - `GET /api/milestone/day?date=YYYY-MM-DD` → DayRecord 直出（含 briefStatus/detailStatus）
  - `POST /api/milestone/regenerate` body `{ date: string, kind: 'brief' | 'detail' }` → `{ ok: true }`（入队并立即尝试）

- [ ] **Step 1: routes.ts 实现**

overview 遍历 days 表（`loadAll` 或逐 key；per-record 布局用 table 的 loadAll）。day 路由校验 date 格式（regex），非法返回 400 JSON。regenerate 校验 kind。所有响应 `cache-control: no-store`；错误统一 `jsonError`（照抄 digest）。

- [ ] **Step 2: 手动验证**：`pnpm run build && dsh plugin --profile <dev-profile> add ./dsh-milestone`（父目录执行），启动后 `curl http://127.0.0.1:3080/api/milestone/overview`——若 404 说明路由未挂（检查 ctx.inject 时序，digest 注释里有坑位说明）。

- [ ] **Step 3: Commit** `feat(milestone): overview/day/regenerate fetch routes`。

---

### Task 7: client 打包与整页 UI

**Files:**
- Create: `dsh-milestone/client/index.js`、`page.js`、`heatmap.js`、`daypanel.js`、`i18n.js`、`styles.js`、`dsh-milestone/build-client.mjs`
- Modify: `dsh-milestone/package.json`（build:client 已在 Task 1 声明）

**Interfaces:**
- Consumes: Task 6 三个路由。
- Produces: `dist/client.js`（esbuild bundle，`window.__ModuleLoader__.load({ id: 'dsh-milestone', factory })` 工厂；factory 内 `require('react')`）。

- [ ] **Step 1: build-client.mjs**

```js
import { build } from 'esbuild'
await build({
  entryPoints: ['client/index.js'], bundle: true, format: 'iife',
  outfile: 'dist/client.js', minify: true, target: ['es2022'],
})
```

- [ ] **Step 2: index.js —— 模块注册（结构照抄 digest client.js）**

`window.__ModuleLoader__.load({ id: 'dsh-milestone', factory(require) {...} })`；内 require react；注册 sidebar panel（digest 的 PANEL_ID/slot 注册形态照抄）；根元素 `data-dsh-plugin="dsh-milestone"`。

- [ ] **Step 3: heatmap.js —— GitHub 式热力图**

props：`days: Map<string, number>`（day→userMessages）、`onPick(day)`。实现：取最近 371 天，按周列（周一开头）、月行标签；色阶 5 档（0、1–3、4–8、9–15、16+）用 CSS 变量透明度阶梯（底色 `var(--dsw-alias-accent, #4f8ef7)` + opacity .15/.35/.6/.85/1）；hover title=`${day}: ${n} 次问答`；Less/More 图例。点击 → `onPick(day)`。

- [ ] **Step 4: daypanel.js + page.js + i18n.js + styles.js**

daypanel props：`record, onRegenerate`。渲染顺序：stats 行（会话数/问答数/工具调用）→ 模型条形（modelCalls 排序，横向 bar 用 accent 变量）→ 会话清单（title、cwd、prompts 前 3）→ brief 区块（briefStatus：done 显文本 / generating 显"生成中…"占位 / failed 显重试按钮）→ detail 区块同构。生成中每 5s `fetch /api/milestone/day` 轮询直到非 generating（用 setInterval，卸载清理）。

page.js：顶部标签墙（使用天数、常用模型 Top1、主力工作目录）→ 热力图 → 统计卡（模型偏好条形图、24h×半小时时段分布竖条图、总问答数）。数据 `GET overview`；onPick 换 `daypanel`。i18n.js zh/en 字典（panel:'里程碑'/'Milestones'、loading、generating、retry、regenerate、statSessions、statUserMessages、modelCalls、hourDistribution、less、more 等）。

- [ ] **Step 5: 构建 + 浏览器验证**：`pnpm run build:client`，确认 GUI（http://127.0.0.1:3080）侧边栏出现"里程碑"，热力图渲染、点天出面板（需宿主重启加载新 bundle）。

- [ ] **Step 6: Commit** `feat(milestone): sidebar milestones page with heatmap and day panel`。

---

### Task 8: 配置页、verify 自检、收尾

**Files:**
- Modify: `dsh-milestone/cordis.patch.yml`（config 默认值全量注释）
- Create: `dsh-milestone/verify/selftest.mjs`
- Modify: `dsh-milestone/README.md`（用法、配置说明、坑位记录）

- [ ] **Step 1: cordis.patch.yml** 照 digest 的注释风格补全 config 默认值（timezone: Asia/Shanghai、scope: all、includeSubagents: false、detailPregenDays: 7、预算项、llm 块）。

- [ ] **Step 2: verify/selftest.mjs**（参考 digest verify/selftest.mjs 结构）：`dsh plugin add` → 启动 → 断言三路由可访问（overview 返回 JSON、day 合法/非法 date、regenerate 400 校验）→ 打印 PASS/FAIL 摘要。无 DEEPSEEK_API_KEY 时只验证路由与统计层，LLM 部分标 SKIP。

- [ ] **Step 3: README 重写**：Quick start、配置表、数据流图（文字）、已知限制（扫描预算、detail 只预生成最近 N 天）。

- [ ] **Step 4: 全量验证**：`pnpm run typecheck && pnpm test && pnpm run build && pnpm run build:client && node verify/selftest.mjs`。

- [ ] **Step 5: Commit** `docs(milestone): config defaults, selftest, readme`。

---

## Self-Review

- Spec 覆盖：热力图（Task 7）、模型偏好/时段/问答次数统计（Task 4 投影 + 7 展示）、点天查看（Task 6/7）、brief/detail 双版本预生成（Task 5）、生成中状态（Task 5 genStatus + 7 轮询）、统计层全量预计算（Task 4 纯扫描）、最近 N 天 detail（Task 5 入队规则）、增量游标（Task 3/4）、storageDomain per-record（Task 3）、成本预算（Task 4）、手动重生成（Task 6/7）、错误处理（backup-and-skip Task 3 / failed 重试 Task 5 / scanNote Task 6）、卸载清理（Task 5 装配）。无缺口。
- 占位符：无 TBD；Task 4 Step 5 的 selftest 延后到 Task 8 是显式交接，非遗漏。
- 类型一致性：`mergeDay(day, counts, entry)` 在 Task 3 定义、Task 4 消费一致；`GenStatus`/`DayRecord` 字段名在 3/5/6/7 间一致（brief/briefStatus/briefAt、detail 同构）；`scanDayCorpus` 返回 `ScanOutcome` 与 overview 的 scanNote 对应。
