# AutoCast 可插拔视图插件规范（`opl-autocast-view/v1`）

`/autocast` 页面采用**单一实时数据源（`/api/tenant/autocast/live-floor`）+ 可插拔呈现引擎**架构。内置：
- `overview`：账号库存与流量总览
- `factory`：实时制作与发布进度（看板）
- `pixel`：2.5D 等轴测像素工坊（`/autocast/pixel/`，PixiJS v8，`pixi.js/unsafe-eval` 满足严格 CSP）
- `workshop3d`：3D 实景工坊（`/autocast/3d/`，Three.js / R3F）

## 1. 共享 SDK（`factory-sdk/`）

- `types.ts`、`adapter.ts`、`presets.ts`、`fallbackSnapshot.ts`：`factory-3d` 与 `factory-pixel` 共同消费的唯一事实源与适配器。
- `bridge.ts`：统一主题读写与 `subscribeAutocastHostSync(pluginId, callbacks)`，同时兼容 `opl-autocast-view/v1` 与旧版 `opl-3d-theme`/`opl-3d-snapshot` 消息。

## 2. 注册表与扩展入口

`web/views/autocast-view-registry.ts` 暴露 `window.OplAutoCastViews`：
- `register(descriptor)`：运行时挂载自定义 `iframe` 视图插件（仅允许同源根相对路径或 `http(s)://` URL）。
- `list()` / `resolve(idOrAlias)`：统一驱动 Tab 渲染与 `?view=` 参数解析（支持别名如 `2.5d` -> `pixel`、`3d` -> `workshop3d`）。

## 3. 静态资产路由

Worker（`src/worker.ts`）与 Node 服务（`src/node/server.ts`）均将 `/autocast/3d/*`、`/autocast/pixel/*` 与未来扩展目录 `/autocast/views/*` 映射至 `dist/public-assets/autocast/...`，统一附加 `FACTORY_3D_CSP` 与 `immutable` 长缓存头。
