# dsh-milestone 设计（开发者使用画像）

日期：2026-11-11
状态：已获用户批准

## 目标

记录开发者在 DSH 中的使用点滴：喜好使用的模型、常用开发时间段、每日问答次数，以 GitHub 式热力图 + 统计卡呈现；点击任意一天可查看当天做了什么。参考 dsh-session-digest 的摘要方式。数据全部存本地。

## 非目标

- 不保留 `dsh_milestone` 工具卡片（现有脚手架的工具注册删除）。
- 不做跨设备同步；不做非本地的存储。

## 总体结构

TS 插件，双半边（参考 @local/dsh-session-digest 的成熟模式，但以 TS 编译到 dist/）：

- Host 半边（src/ → dist/index.js）：`inject: ['tools', 'sessionQuery', 'storageDomain', 'connection']`（connection/llm 可选到达）。注册 Fetch 路由、声明 storage domain、启动后台扫描与生成队列。不注册任何工具。
- Client 半边（client/ → 产物 client.js）：侧边栏"里程碑"整页，React，经 window.__ModuleLoader__.load 注册。

## 数据与存储

使用 DSH 官方存储子系统（docs/subsystems/storage.md）：defineDomain 声明 domain，不自造 ~/.dsh 路径。

- domain name: `milestone`，layout: `per-record`，invalidRecords: `backup-and-skip`（派生数据可丢弃重建）。
- 表 `days`，key 为 `YYYY-MM-DD`：
  - `stats`：会话数、用户消息数（问答次数）、模型调用计数、时段分布（半小时桶）、涉及文件、工具调用数——纯扫描算出，所有天都有。
  - `sessions`：当天会话清单（标题、cwd、请求/结论摘要）。
  - `brief`：一句话摘要 + 当天会话次数（LLM，短输出）。
  - `detail`：完整日报（LLM，参考 session-digest report 格式）。
  - `genStatus`：brief/detail 各自 `pending | generating | done | failed`。
- global：扫描游标（已处理日志位置/mtime），增量扫描只处理新变化。

## 生成策略（用户已确认）

1. 统计层全部预计算（不走 LLM）：所有天都有 stats，热力图即时完整。
2. AI 文本层排队预生成：缺 brief 的天从新到旧排队补齐（限速串行）；最近 N 天（默认 7，可配 detailPregenDays）预生成 detail；更早的天点开时再生成并缓存。
3. 前端对未就绪内容显示"生成中"（genStatus=generating），完成后刷新可见。

## 启动流程

1. 打开 domain → 读游标 → 增量扫描会话日志（成本契约沿用 digest：候选由 mtime/存活/创建时间选出；读取数、字节、墙钟、取消四重预算；读取间 yield）→ 更新受影响天的 stats/sessions。
2. 入队补齐 brief（从新到旧）；最近 N 天 detail。
3. 队列后台运行；页面随时可访问。

## Fetch 路由（ctx.connection）

- GET /api/milestone/overview：全量热力图数据 + 汇总统计（模型偏好排序、时段分布、总问答数、使用天数）——只读 domain，瞬间返回。
- GET /api/milestone/day?date=YYYY-MM-DD：单日详情（stats+sessions+brief+detail+genStatus）。
- POST /api/milestone/regenerate?date=...：手动重新生成某天。

## 前端页面

- 顶部标签墙（使用天数、常用模型、主力工作目录）。
- GitHub 式活跃热力图（周对齐，颜色深浅=当天问答数，hover 显示数值）。
- 点击某天展开：stats 与会话清单立即可见；brief/detail 依 genStatus 渐进显示。
- 统计卡：模型调用偏好（横向条形图）、编辑时段分布（半小时桶）、问答次数总计。
- 样式遵循 DSH Web 契约：--dsh-plugin / data-dsh-part 语义属性；语言 zh/en 双语。

## 配置（cordis.patch.yml + Schemastery）

timezone、scope、includeSubagents、detailPregenDays、maxSessionReads、maxLogBytes、scanBudgetMs、llm（provider/model/maxInputBytes/maxOutputTokens/briefTokens/detailTokens）、队列并发=1、重试策略。

## 错误处理

- 坏记录 backup-and-skip；扫描预算用尽在 overview 返回 scanNote；LLM 失败标 failed 可手动重试；卸载时 ctx.effect 关闭 domain 与队列。
