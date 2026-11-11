# dsh-milestone

DeepSeek Harness 插件：把你的 DSH 使用记录聚合成**开发者里程碑画像** —— 每日会话活动热力图、模型偏好、时段分布、问答次数，配合 LLM 生成的每日简版/详细总结，在 GUI 侧边栏"里程碑"页一览。

纯只读：扫描仅读取会话日志，不改动任何会话数据。

## Quick start

```sh
cd dsh-milestone
pnpm install
pnpm run build          # tsc → dist/index.js（宿主侧，纯 ESM）
pnpm run build:client   # esbuild → dist/client.js（GUI 页面 bundle）

# 在插件父目录安装进某个 profile，然后启动：
cd ..
dsh plugin --profile my-profile add ./dsh-milestone
dsh --profile my-profile
```

启动宿主后打开 GUI（默认 <http://127.0.0.1:3080>），左侧边栏会出现**"里程碑"**入口：近一年热力图，点击某天查看当日画像；最近 `detailPregenDays` 天有预生成的详细报告，更早的天点开时按需生成（生成中有轮询状态提示）。也可手动对任意一天触发生成/重生成。

## 配置

Schema 定义在 `src/config.ts`（schemastery），默认值同样注释在 `cordis.patch.yml`。全部项均有默认值，可不配置直接使用：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `timezone` | 留空（跟随宿主） | 日期分桶用的 IANA 时区 |
| `scope` | `all` | 扫描范围：`all` 全部会话 / `current-cwd` 仅当前工作目录 |
| `includeSubagents` | `false` | 是否把子代理会话纳入统计 |
| `detailPregenDays` | `7` | 预生成详细报告的天数窗口 |
| `maxSessionReads` | `16` | 单次扫描最多读取的会话数 |
| `maxLogBytes` | `33554430`（约 32 MiB） | 单个会话日志读取字节上限 |
| `scanBudgetMs` | `25000` | 单次扫描时间预算（毫秒） |
| `yieldBetweenReads` | `true` | 读取会话之间让出事件循环 |
| `briefTokens` | `256` | 每日简版目标 token 数 |
| `detailTokens` | `2048` | 每日详细版目标 token 数 |
| `queueRetry` | `2` | 后台生成队列失败重试次数 |
| `llm.provider` | 留空（默认路由） | LLM 提供商 id |
| `llm.model` | 留空（默认模型） | LLM 模型 id |
| `llm.maxInputBytes` | `524288`（512 KiB） | 送入 LLM 的语料字节上限 |
| `llm.timeoutMs` | `180000` | LLM 请求超时（毫秒） |

## 数据流

```text
会话日志（宿主 Sessions 目录）
   │  scanner：按预算增量扫描（游标 + 每日志字节上限 + 时间预算）
   ▼
project：事件投影为每日统计（userMessages / sessions / modelCalls / hourBuckets / toolCalls）
   │
   ▼
milestone domain（storageDomain per-record 落盘：DayRecord = stats + brief + detail）
   │  queue：串行生成队列，brief/detail 预生成 + 手动 regenerate + 失败重试
   ▼
路由（宿主认证通道）：
   GET  /api/milestone/overview     全量天聚合 + 扫描提示
   GET  /api/milestone/day?date=    单天 DayRecord
   POST /api/milestone/regenerate   入队重生成 { date, kind: brief|detail }
   ▼
client 页（侧边栏"里程碑"）：热力图 → 点天 → day 面板 / 生成中轮询
```

## 已知限制

1. **model 调用计数恒空**：sessionQuery 投影不透出 model 字段（藏在原始事件 `assistant/message` 的 `data` 里），目前 `modelCalls` 统计不到，待宿主联调补来源（见 `src/scanner.ts` normalizeEvents 注释）。
2. **零参数 tool/call 计不到**：filterEvents 在文档层面省略空 text，零参数工具调用因此不进入 `toolCalls`。
3. **首次扫描崩溃可能双算**：若 `mergeDay` 落盘后、游标写回前进程崩溃，重放会把该批会话再算一遍；无事务写入无法根除，属已知取舍。
4. **预生成天集合可能漏天**：brief 预生成的来源是 `daysTouched ∪ 游标记录天`，极端情况可能漏掉个别天；此时该天停在 pending 状态（可手动 regenerate），不会产生错误数据。
5. **detail 只预生成最近 `detailPregenDays` 天**：更早的天点开时经 regenerate 按需生成，首次打开会有等待。

## 自检

测试入口只有一个：`pnpm test`（vitest）。其中 `test/client-bundle.test.ts`
会真实执行 `node build-client.mjs` 并断言 `dist/client.js` 的产物结构
（含 `__ModuleLoader__.load`、三个 `/api/milestone/*` 路径与
`data-dsh-plugin` 标记），替代了早期 verify/selftest.mjs 的静态检查；
路由层行为由 test/routes.test.ts 覆盖。

端到端生成需要宿主 GUI 与 `DEEPSEEK_API_KEY`，经侧边栏"里程碑"页面人工验证。

## 开发

```sh
pnpm run typecheck    # tsc：host（tsconfig.json）+ client（tsconfig.client.json）
pnpm test             # vitest run（唯一测试入口）
pnpm run build        # tsc → dist/index.js
pnpm run build:client # esbuild → dist/client.js
```

## Dependencies pinned / 依赖锁定

- `@deepseek-ai/dsh-tools`: `0.2.2-rc.1`（exact，`next` tag 线）。
- `@deepseek-ai/dsh-storage-domain`: `0.2.2-rc.1`。
- `@deepseek-ai/cordis`: `^4.1.0`（peerDependency，宿主提供）。

## Pitfalls / 坑（从真实 spike 提炼，防呆）

1. Node version: DSH requires Node ^22.19.0 || >=24.0.0. Older Node (e.g. v22.17) only warns EBADENGINE but may hit runtime issues.
   Node 版本：DSH 要求 ^22.19.0 || >=24.0.0，旧版本只告警不阻断，建议升级。

2. npm dist-tag trap: `@deepseek-ai/dsh-tools` `latest` is a STALE 0.0.1-rc.1; the real line is under the `next` tag. Never `npm i @deepseek-ai/dsh-tools` over the pinned version.
   npm dist-tag 坑：`latest` 是过期的 0.0.1-rc.1，正确版本在 next tag，勿手动 npm i 覆盖锁定版本。

3. Version-line alignment: keep every `@deepseek-ai/dsh-*` package on the same `0.2.2-rc.x` line so pnpm does not install two module copies.
   版本线对齐：所有 @deepseek-ai/dsh-* 包统一同一版本线，避免 pnpm 装两份模块。

4. `@deepseek-ai/cordis` is a peerDependency: import only types (erased at compile). At runtime the host hands you `ctx`.
   cordis 是 peerDep：只 import type（编译期擦除），运行时 ctx 由宿主传入。

5. Pure ESM: `"type": "module"` required; tsc uses `module: esnext` + `moduleResolution: bundler` to keep bare specifiers.
   纯 ESM：package.json 必须 "type": "module"；tsc 用 module:esnext + moduleResolution:bundler。

6. `dsh plugin add <dir>` anchors relative paths to the INVOKING directory — run it from the parent directory.
   dsh plugin add 的相对路径锚定调用目录——要在插件父目录执行。

7. In the bundle `cordis.patch.yml`, `name` is a package name (resolved via node_modules), not a relative path.
   bundle 的 cordis.patch.yml 里 name 用包名解析，不要写相对路径。

8. Registrations are effects: `ctx.tools.register()` / `ctx.on()` auto-dispose on unload. Wrap your own resources in `ctx.effect(() => { acquire; return cleanup })`.
   注册是 effect：宿主注册卸载自动清理；自己的资源要包 ctx.effect 做清理。

9. Load order = service dependencies, never file order: `inject` makes the plugin wait until the service is ready (routes wait on `connection` to avoid silent 404).
   加载顺序靠服务依赖（inject）：路由等 connection 挂载后再注册，避免静默 404。

10. Full end-to-end generation needs `DEEPSEEK_API_KEY`; without it the vitest suite covers static and route layers only.
    端到端生成需 DEEPSEEK_API_KEY；无 key 时 vitest 只覆盖静态与路由层。
