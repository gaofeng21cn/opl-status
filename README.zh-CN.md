<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-status-logo-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-status-logo.webp" />
    <img src="assets/branding/opl-status-logo.webp" alt="OPL Status 标志" width="132" decoding="async" />
  </picture>
</p>

<p align="center"><a href="./README.md">English</a> | <strong>简体中文</strong></p>

<h1 align="center">OPL Status</h1>

<p align="center"><strong>配置 · 接口 · 能力三轴解耦的开源服务状态、跨云 FinOps 账单与端到端加密告警平台。</strong></p>

OPL Status 让个人实验室、独立开发者与中小团队在 **3 分钟内基于 Cloudflare 免费套餐（Workers + D1）** 部署一套零外部依赖的公开服务状态页与运维控制台；当监控规模增长时，只需修改声明式配置文件即可平滑演进至 **GCP Cloud Run + Cloudflare Edge 双云主备自动容灾架构**。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-status-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-status-overview.webp" />
    <img src="assets/branding/opl-status-overview.webp" alt="OPL Status 三轴解耦与双云容灾架构总览" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

## 核心特性

- **配置 · 接口 · 能力三轴解耦**：监控端点（`config/endpoints.json`）、部署拓扑（`config/deploy.config.json`）、可选能力开关（`config/capabilities.config.ts`）与采集器契约（`src/contracts/providers.ts`）彻底分离，无需改动业务源码即可完成品牌定制与能力裁剪。
- **单边缘零成本起步，双云热备无缝升级**：默认 `single-runtime` 模式直接运行于 Cloudflare Workers + D1 免费层；开启 `dual-cloud` 后，由 Cloud Run（Node 22 原生 `node:sqlite` + GCS 原子快照）承载无限行读取主站，Cloudflare Edge 在上游 `502`/`503`/超时瞬间自动接管流量与定时探针。
- **零外部 IdP 极速登录与标准 OIDC 并存**：首次部署无需搭建 OAuth 服务器，配置 `ADMIN_ACCESS_TOKEN` 即可直接登录运维后台；同时完整支持标准 OIDC + PKCE（`S256`）单点登录及自定义角色/群组声明（`role` / `groups`）。
- **多通道智能回退与 HPKE 端到端加密告警**：内置 2 周期防抖状态机与冷却窗口，支持 Cloudflare Email Service 自动回退 Resend HTTPS API、飞书/通用 Webhook，以及基于 RFC 9180 HPKE（`X25519` + `AES-256-GCM`）的 iOS APNs 端到端加密推送。
- **双语双主题实时拓扑大屏**：单文件内嵌浅色/深色自适应 UI、右上角 `中文 / EN` 一键切换、90 天 UTC 可用率柱状图、DoH DNS 漂移检测、声明式 SVG 架构蓝图画布，以及零密钥明文暴露的服务器运行环境自检矩阵。

## 3 分钟快速部署（Cloudflare 免费版）

克隆仓库并在项目目录执行 `npm ci` 安装开发依赖（要求 Node.js 22+），无需编写任何 TypeScript 代码即可生成配置并上线：

```bash
# 1. 一键生成组织名称、状态页域名与监控端点（写入 config/*.json）
npm run init -- \
  --name "My Studio" \
  --origin "https://status.example.test" \
  --endpoints "Core API=https://api.example.test/healthz,Web Console=https://app.example.test/"
```

创建 D1 数据库并将返回的 `database_id` 填入 `wrangler.jsonc`，随后初始化表结构、配置 Worker Secrets（`SESSION_SECRET`、`INGEST_TOKEN` 与至少 16 位的 `ADMIN_ACCESS_TOKEN`）并发布：

```bash
# 2. 创建 D1 数据库并执行迁移
wrangler d1 create opl-status-db
npm run d1:migrate:remote

# 3. 构建内嵌资源并部署至 Cloudflare Workers
npm run build
npm run deploy
```

部署完成后打开你的域名即可查看公开状态页；点击右上角 **运维入口 / Admin** 输入 `ADMIN_ACCESS_TOKEN` 即可进入管理视图配置邮件或 Webhook 告警。

## 三轴解耦配置矩阵

| 配置文件 | 所属维度 | 作用说明 |
| --- | --- | --- |
| `config/endpoints.json` | 运维数据与品牌 | 声明组织品牌名称、公开与内部 HTTP 探针 URL、期望状态码及分区归属（支持 `npm run init` 自动生成）。 |
| `config/instance.config.ts` | 高级实例编排 | 可选配置宿主机监控阈值（`MONITORED_HOSTS`）、跨云固定成本台账（`BILLING_BASELINE`）与自定义分区布局。 |
| `config/deploy.config.json` | 部署拓扑 | 切换 `single-runtime`（单 Cloudflare Worker）与 `dual-cloud`（Cloud Run 主站 + Cloudflare 边缘容灾）。 |
| `config/capabilities.config.ts` | 能力开关与协议 | 按需启停 GCP 资源巡检、GitHub Runners、跨云账单、HPKE 加密推送、OIDC 声明映射与私有内网拓扑扩展。 |
| `config/environment.config.ts` | 服务器环境契约 | 自动评估主站与边缘节点的密钥归属与联邦桥接状态，仅向管理端输出布尔就绪态，零密钥泄露。 |

## 可选进阶能力

- **五模式空间体系：多人共享大屏（Shared Spaces）与加密私人空间（Private Spaces）**：原生支持 `公共 / 多人共享 / 私人` × `只读查看 / 管理` 五种模式。平台管理员可为尚无独立内网门户的工作站组一键上架多人共享大屏（如 `/spaces/lab-compute`），开启「内部成员自动只读可见」、委派协管员维护直属该空间的 `opls_...` 探针令牌（服务端物理剥离 Token、成员邮箱与可选隐藏内网 IP，无需授予全局云账单管理员），并在空间下线迁回内网时通过 `retiredSharedSpaceSlugs` 声明式幂等清理；同时每位 OIDC 用户保留与本人 `sub` 强绑定、`HKDF + AES-256-GCM` 独立密文隔离的私人空间。支持网页直配云端探活与零依赖单文件探针 `agents/private-probe.py`。详见 [五模式权限与空间指南](docs/private-spaces.md)。
- **Linux 宿主机轻量遥测（零第三方依赖）**：仓库提供纯 Python 3 标准库采集脚本 `agents/host-telemetry-agent.py` 及配套 `agents/host-telemetry-agent.service` / `.timer` 模板，通过环境变量配置 `STATUS_INGEST_URL`、`STATUS_INGEST_TOKEN`、`STATUS_HOST_ID` 与 `STATUS_HOST_REGION`，即可每 5 分钟向 `/api/ingest/host` 上报系统负载、可用内存、磁盘余量与网卡实时吞吐。
- **双云主备自动容灾（Cloud Run + Cloudflare Edge）**：将 `config/deploy.config.json` 中的 `"architecture"` 切换为 `"dual-cloud"` 并使用内置 `Dockerfile`（`npm run deploy:gcp`）部署 Cloud Run 主站后，在 Cloudflare Worker 配置 `PRIMARY_ORIGIN` 与 `PRIMARY_PROXY_SECRET`。边缘节点会自动反向代理主站、经 `/internal/edge-capability` 安全桥接边缘发信/APNs/账单能力，并在主站升级或异常时毫秒级切换至热备 D1。详见 [架构设计蓝图](docs/architecture.md)。

## 姊妹引擎架构分工与算力快照互通契约

**OPL Status** 与 [**OPL Ops Portal**](https://github.com/gaofeng21cn/opl-ops-portal) 是同源同构的 Apache-2.0 开源姊妹基座：两者共享**「配置 · 接口 · 能力」三轴解耦范式**、`npm run check:public` 开源零隐私泄露门禁以及 **48px OPL Workbench** 视觉令牌（`opl-brand-tokens.css`），但在**物理故障域与运行时栈**上严格正交分工：

| 对比维度 | `opl-status`（Outside-In 公网状态与死信哨兵基座） | `opl-ops-portal`（Inside-Out 机房内网运维基座） |
| --- | --- | --- |
| **观测视角与故障域** | **由外向内（Outside-In）**：部署在独立公网云端与边缘网络，机房市电中断或外网全断时仍独立存活并发出失联死信告警 | **由内向外（Inside-Out）**：部署在机房边缘网关、集群管理节点或本地 SSH 隧道端，紧贴内网监控与调度控制面 |
| **运行时技术栈** | **TypeScript** + Cloudflare Workers / D1（单边缘模式）或 GCP Cloud Run + Cloudflare Edge（双云主备容灾模式） | **纯 Python 3.9+ 标准库（零第三方依赖）** + 原生 ES Modules（离线/受限 HPC Linux 节点零装包即启） |
| **核心承载职责** | 公网 90 天可用率与 DoH DNS 漂移巡检、跨云 FinOps 账单、多租户 `AES-256-GCM` 密文金库，以及失联死信邮件 / Webhook / RFC 9180 HPKE 端到端加密推送 | 内网 Prometheus / Alertmanager 原生告警分诊、42U 等比机柜与交换机对口拓扑（`#infra`）、Slurm 算力协调与成员三维账单（`#compute`）、内网子系统同站聚合 |

### `compute-status` 跨引擎通用算力快照 JSON 契约

两套引擎原生兼容同一份「算力 · 分层存储 · 成员归因」JSON 快照协议（`collectorHost`、`collectedAt`、`localNodes[]`、`pveHosts[]`、`storageVolumes[]`、`userResources[]`）：

- **`localNodes[]` 与 `pveHosts[]`**：统一描述集群公共底座服务（`category: "gateway" | "service" | "pve" | "nas"`）与单机 CPU、内存及逐卡槽位遥测（`gpus[]` 兼容 NVIDIA CUDA、PPU、NPU、ROCm 与 Apple Silicon），支持 `nodeMode: "interactive" | "inference_service"` 运行态解耦，将阶段性公共推理负载与通用可抢占训练卡池清晰区分。
- **`storageVolumes[]` 与 `userResources[]`**：描述跨机去重的共享分布式存储池（`sharedKey`）与本地暂存卷（含 `poolRole`、`readOnly` 与写盘准入指引 `guidance`），并按成员汇总实时算力与分卷存储三维账单（`aiCardCount`、`aiVramUsedGib`、`cpuCoresUsed`、`memUsedGib`、`storageUsedGib`、`storageBreakdown[]`）。
- **按规模平滑演进**：尚无独立内网门户的零散工作站组或家庭实验室，可使用 `Bearer opls_...` 令牌直接向 `opl-status`（`/api/ingest/home-infra`）加密推送该 JSON 以托管多人共享大屏或私人密文空间；拥有独立机房门户的 HPC / GPU 集群，则可将该 JSON 纯内网直喂给 `opl-ops-portal`（`providers.computeStatus` -> `#compute`，同站联动 `#infra` 42U 机柜 U 位），并在 `opl-status` 的 `CapabilitiesConfig.extensions.homeInfra.retiredSharedSpaceSlugs` 中声明式下线旧公网共享空间，零残留死信误报。

## 本地开发与零泄露校验

```bash
npm run check:public   # 开源零隐私泄露扫描（拦截私有域名、内网/源站 IP、云账单 ID 与密钥块）
npm run typecheck      # TypeScript 严格类型检查
npm test               # 全量零泄露检查 + 内嵌构建 + Vitest 内存 D1 闭环测试
```

## 安全与开源许可

提交或复刻部署前请运行 `npm run check:public` 确保未混入私有基础设施标识。安全漏洞请通过 GitHub Security Advisories 私密上报。 [安全策略](SECURITY.md) · [贡献指南](CONTRIBUTING.md)

本项目采用 Apache-2.0 许可证开源。 [LICENSE](LICENSE) · [架构文档](docs/architecture.md)
