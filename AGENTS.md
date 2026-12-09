# AGENTS.md

Agent 开发须知。改动本插件前先读这一页；更多背景见 README.md。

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
