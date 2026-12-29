# AutoCast 可插拔视图插件规范（`opl-autocast-view/v1`）

`/autocast` 页面采用**单一实时数据源（`/api/tenant/autocast/live-floor`）+ 可插拔呈现引擎**架构。内置：
- `overview`：矩阵总览
- `factory`：实时产线
- `pixel`：像素车间（`/autocast/pixel/`，PixiJS v8，`pixi.js/unsafe-eval` 满足严格 CSP）
- `workshop3d`：3D 沙盘（`/autocast/3d/`，Three.js / R3F）

## 1. 共享 SDK（`factory-sdk/`）

- `types.ts`、`adapter.ts`、`presets.ts`、`fallbackSnapshot.ts`：`factory-3d` 与 `factory-pixel` 共同消费的唯一事实源与适配器。
- `bridge.ts`：统一主题读写与 `subscribeAutocastHostSync(pluginId, callbacks)`，同时兼容 `opl-autocast-view/v1` 与旧版 `opl-3d-theme`/`opl-3d-snapshot` 消息。

## 2. 注册表与扩展入口

`web/views/autocast-view-registry.ts` 暴露 `window.OplAutoCastViews`：
- `register(descriptor)`：运行时挂载自定义 `iframe` 视图插件（仅允许同源根相对路径或 `http(s)://` URL）。
- `list()` / `resolve(idOrAlias)`：统一驱动 Tab 渲染与 `?view=` 参数解析（支持别名如 `2.5d` -> `pixel`、`3d` -> `workshop3d`）。

## 3. 静态资产路由

Worker（`src/worker.ts`）与 Node 服务（`src/node/server.ts`）均将 `/autocast/3d/*`、`/autocast/pixel/*` 与未来扩展目录 `/autocast/views/*` 映射至 `dist/public-assets/autocast/...`，统一附加 `FACTORY_3D_CSP` 与 `immutable` 长缓存头。

## 4. V3.3 发布暂扣投影与零隐私本地审片深链契约

> 工厂大屏（Live Floor）的完整三层信息架构、卡片默认顺序、折叠策略与“零影响即零主视觉占位”规范见 [docs/autocast-live-floor-ux-ssot.md](autocast-live-floor-ux-ssot.md)。

### 4.1 遥测摄入边界与桌面桥接插件

云端只读大屏仅接收经脱敏与 Schema 校验的快照 JSON，**不保存任何本地挂载路径、私有主机名或本地访问令牌**。建议由桌面桥接应用的声明式服务插件（如 `OPL Fleet Bridge` 的 `opl.fleet.bridge.service_plugin.v1` 遥测插件）统一负责快照采集、脱敏校验与周期上报，避免多个独立后台进程双推冲突。

### 4.2 `publish_holds` 暂扣投影与告警降噪

快照向前兼容支持以下可选字段（缺失时视作无活跃暂扣）：

- `active_holds[]`：活跃或金丝雀暂扣单摘要（`hold_id`、`title`、`reason`、`state`: `"active" | "canary"`、`pause_production`、`matched_live_pending_count`、`canary_limit`、`updated_at`）。
- `held_live_pending_count`：位于 `live_pending` 守恒分区内、当前被 `publish_holds` 暂扣的待发/待更新剧集数（**不破坏既有总量守恒公式**）。
- 界面展示与降噪口径：
  - 当存在 `pause_production = true` 的活跃暂扣单时，健康状态条应优先展示「维护暂停 / 主动暂扣 `N` 集」与对应原因，而不是将计划内停产误报为 `vault_throughput_zero` 退化告警。
  - 在队列与剧集卡片上明确区分「可发布待同步」与「已暂扣（Hold）」。

### 4.3 零隐私本地审片深链（Local Review Console Deep-Link）

由于浏览器安全策略禁止 HTTPS 页面跳转 `file://` 且会拦截前端直连 `http://127.0.0.1`（Mixed Content / PNA），云端大屏采用**操作者浏览器本地配置 + 顶层新标签页跳转**模式：

- 操作者可在大屏设置面板中将本地审片台基址（如 `http://127.0.0.1:18950/console` 或私有内网 HTTPS 域名）仅保存在本人浏览器的 `localStorage` 中，**严禁上传至服务端或写入公开快照**。
- 当 `localStorage` 已配置合法基址时，剧集卡片渲染「本地审片 ↗」按钮，以新标签页顶层导航打开 `<localConsoleOrigin>/#/episode/<encodeURIComponent(episode_key)>`；可选提供「在本地定位」入口触发 `opl-matrix://reveal/<encodeURIComponent(episode_key)>`（由桌面桥接完成 Fail-Closed 根目录边界校验后唤起文件管理器）。
- 对于未配置本地基址的访客，页面隐藏内网深链入口，保持零私网拓扑暴露。
