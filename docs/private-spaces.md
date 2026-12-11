# 五模式权限矩阵、多人共享大屏与加密私人空间指南

OPL Status v0.3.0 原生内置 **三维范围（公共 / 多人共享 / 私人）× 双层权限（查看 / 管理）** 的 **五模式空间体系**。同一套状态台实例既能对外展示脱敏公共可用性、支撑核心团队跨云成本与运维，又能按需上架任意数量的 **多人共享大屏（Shared Spaces，如课题组计算资源、协作实验室集群）**，并为每位登录用户保留 **独立密钥加密的私人空间（Private Space）**。

## 1. 五种状态大屏权限模式矩阵

| 模式 | 空间范围 | 操作权限 | 典型路由与场景 | 可见与可操作边界 |
| :--- | :--- | :--- | :--- | :--- |
| **模式 1：公共 · 查看** | 公共（Public） | 只读查看（Viewer） | `/`（免登录公开访客或非全局管理员） | 仅见脱敏公开服务状态与 90 天 SLA 可用率柱状图；零内网 IP、零云主机 ID、零账单暴露 |
| **模式 2：公共 · 管理** | 公共（Public） | 全局运维（Ops Admin） | `/` 运维版与 `/alerts`（OIDC `role=admin`） | 跨云宿主机、Runner、FinOps 账单、手动立即探测、全局告警配置，以及**上架新多人共享大屏**的权限 |
| **模式 3：多人 · 查看** | 多人共享（Shared，`N` 个） | 只读查看（Space Viewer） | `/spaces/<slug>`（如内部课题组成员） | 查看该共享大屏的实时拓扑、GPU/CPU/内存/磁盘进度条、设备台账与 30 天心跳；服务端物理剥离 Token、成员邮箱与（默认隐藏的）内网 IP，一切写接口返回 `403` |
| **模式 4：多人 · 管理** | 多人共享（Shared，`N` 个） | 空间管理（Space Admin） | `/spaces/<slug>`（空间创建者或被委派的协管员） | 签发/吊销直属该共享空间 `space:<slug>` 的 `opls_...` 采集令牌、配置云端探活、调整查看范围与内网 IP 展示开关、增删查看成员/协管员、接收本空间失联告警（**无需授予全局公共云账单管理员**） |
| **模式 5：私人 · 自管** | 私人（Personal，每人 1 个） | 查看 + 管理一体（Owner） | `/home-infra`（「我的私人空间」） | 与本人 OIDC `sub` 一对一绑定，`HKDF-SHA256 + AES-256-GCM` 独立密文隔离，仅本人可见与管理，其他任何管理员均不可跨租户解密 |

## 2. 如何上架与管理一块「多人共享大屏」（以课题组计算资源为例）

1. **创建并委派空间管理员**：平台运维管理员（模式 2）登录后点击顶部导航栏 **`+ 共享大屏`**（`/spaces/new`），填写：
   - **大屏名称**：如 `课题组计算资源`；**路径标识 Slug**：如 `lab-compute`（生成固定入口 `/spaces/lab-compute`）。
   - **默认只读查看范围（Viewer Scope）**：
     - `internal_members`（**推荐 · 全部内部成员自动可查看**）：自动放行命中 `capabilities.config.ts` 中 `auth.internalEmailDomains` / 空间额外 `viewerDomains` 的内部邮箱、携带 OIDC `opl_segment=internal_staff` 内部标签的账号，以及显式加入名单的个人邮箱成员；**外部商业客户完全不可见**。
     - `members_only`（**仅显式名单成员可见**）：仅名单中指定的邮箱可查看。
     - `all_authenticated`（**全部已登录用户只读可见**）：适合面向所有注册用户的半公开算力池或测试环境大屏。
   - **委派空间管理员（Admin）**：在「指定空间管理员」填入 1–2 位负责维护机器的课题组成员邮箱。被委派者登录 `/spaces/lab-compute` 时拥有完整空间管理权（模式 4），但在公共大屏 `/` 仍保持普通成员视图（模式 1），不会触碰团队云账单或全局告警。
   - **内网 IP 脱敏开关**：默认对只读查看成员隐藏节点内网 IP；若课题组同学需要直接看空闲算力机的内网 IP 连接 SSH，空间管理员取消勾选「对普通只读查看成员隐藏节点内网 IP」即可。
2. **接入算力机或服务探针（与个人账号解耦）**：
   - 空间管理员在 `/spaces/lab-compute` 展开 **「空间管理与凭证」**，生成的 `opls_...` 令牌直属 `space:lab-compute`（课题组同学毕业或轮换不影响大屏持续采集）。
   - 在课题组 Linux GPU 工作站（支持普通用户免 `sudo`）、Mac Studio 或 NAS 执行一次：
     ```bash
     python3 private-probe.py --install --url https://status.example.test --token opls_your_space_token
     ```
   - 如需由一台常开机器汇总同局域网多台算力机与 NAS，只需在生成的 `~/.config/opl-status-probe/private-probe.env` 中配置 `PROBE_NODES="4090二号机=10.20.0.12:22@compute,共享数据集NAS=10.20.0.20:5000@nas"`。

## 3. 个人加密私人空间（模式 5）的三种渐进式接入方式

使用账号登录状态台后，点击顶部导航栏 **「我的私人空间」**（`/home-infra`）并展开 **「接入向导与凭证」** 即可选择：

- **方式零（0 秒体验）**：点击 **「一键预览示例拓扑」** 生成仅本人可见的示例蓝图预览，保存真实监控地址或启动内网探针后自动覆盖。
- **方式一（零安装 · 网页直配云端定时探活）**：直接按 `名称 = https://服务地址` 每行填写公网可达的 HTTP/HTTPS 端点，云端每 5 分钟自动巡检绘图（内置内网与元数据地址 SSRF 拦截）。
- **方式二（单文件零依赖内网探针 `agents/private-probe.py`）**：签发个人 `opls_...` 令牌并在内网主机携带 `--install` 执行一次，自动完成每 5 分钟常驻上报（macOS `LaunchAgent` / Linux `systemd --user` 或 `crontab`），支持在 `private-probe.env` 配置 `SPACE_SITE_NAME`、`PROBE_NODES`、`PROBE_BACKUPS` 与 `UNIFI_API_KEY`。
- **方式三（高阶自定义 JSON 与产线遥测）**：使用 `opls_...` Bearer Token 调用 `POST /api/ingest/home-infra`（支持随负载附带 `topologyConfig`）或 `POST /api/ingest/autocast/production` 与 `publish`。
