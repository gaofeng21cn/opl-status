# 多租户加密私有空间配置指南（Private Spaces）

OPL Status 原生支持 **多租户加密私有空间（Multi-Tenant Private Spaces）**。同一套状态台实例既能对外展示团队公共服务可用性，又能让每位通过 OIDC 登录的成员拥有**仅自己可见、独立密钥加密隔离**的私有服务、实验工作站、NAS 与多站点网络拓扑大屏。

## 1. 隐私与加密隔离机制

- **身份强绑定**：每个私有空间与 OIDC 登录身份的不可变 `sub`（Subject ID）一对一绑定。
- **独立派生密钥密文存储**：服务端基于主密钥通过 `HKDF-SHA256(sub)` 派生每个租户专属的 `AES-256-GCM` 密钥，并以 `v1:${tenantSub}:${entryKey}` 作为附加认证数据（AAD）写入 `tenant_vault_entries` 表。其他租户或拥有数据库只读权限的协作者均无法跨租户解密。
- **自助令牌单向哈希**：内网探针使用的 `opls_...` 上报令牌在签发时仅明文展示一次，数据库仅保存 `SHA-256` 摘要，可随时在网页一键吊销。
- **告警收件人严格隔离**：私有空间触发失联看门狗或手动点击「测试私人告警」时，通知仅投递给该空间所有者本人邮箱，不进入公共运维审计列表。

## 2. 三种渐进式接入方式（按复杂度从低到高）

使用账号登录状态台后，点击顶部导航栏 **「多站点与私有设施」** 并展开 **「接入向导与凭证」** 即可选择最适合你的方式：

### 方式零：浏览器一键预览示例拓扑（0 秒体验）
首次进入空状态时，点击面板右上角 **「一键预览示例拓扑」**，即可在本人加密空间立即生成一份带网关、主力工作站、NAS 与备份状态的交互式蓝图预览。后续保存真实监控地址或启动内网探针后会自动覆盖该示例数据。

### 方式一（最简单 · 零安装）：网页直配云端定时探活
适合**没有 24 小时常开内网服务器**、希望直接监控个人 Web 服务、实验接口、博客或公网可达端点的成员：

1. 在左侧 **「方式一：网页直配云端定时探活」** 输入空间名称（例如 `我的实验与个人服务`）。
2. 在多行文本框中每行填写一个公网可达的 HTTP/HTTPS 地址（格式：`名称 = https://服务地址`）：
   ```text
   实验推理接口 = https://demo-api.example.test/healthz
   个人文档站 = https://docs.example.test/
   ```
3. 点击 **「保存并立即探测」**。系统会立即完成首轮探活并渲染拓扑图，此后云端定时任务每 5 分钟自动巡检（内置内网与云元数据地址 SSRF 安全拦截）。

### 方式二（内网主机 / 共享 GPU 机 / NAS）：单文件零依赖探针
适合监控**无公网入站端口**的 Mac 开发机、实验室共享 Linux GPU 工作站（支持普通用户免 `sudo`）、Proxmox VE 或家庭 NAS：

1. 在右侧 **「方式二：单文件零依赖探针上报」** 输入节点备注生成专属 `opls_...` 令牌，并点击 **「下载 `private-probe.py`」**（对应仓库内置纯 Python 3 标准库脚本 `agents/private-probe.py`，零 `pip` 依赖）。
2. 在目标机器携带 `--install`、`--url` 与 `--token` 参数执行一次该脚本，即可自动完成每 5 分钟常驻调度（macOS 自动注册 `LaunchAgent`，Linux 普通用户免 `sudo` 自动注册 `systemd --user` 或用户级 `crontab`，root 环境注册系统级 `opl-private-probe.timer`）。如需卸载，携带 `--uninstall` 参数执行一次即可。
3. 如需将同一局域网内的其他设备、备份目录或 UniFi 多站点一并绘入拓扑图，无需手写 JSON，只需在安装生成的 `0600` `private-probe.env` 配置文件中按需设置以下配置项：

| 配置变量名 | 格式说明 | 示例值 |
| :--- | :--- | :--- |
| `SPACE_SITE_NAME` | 拓扑主站点显示名称 | `我的实验室与存储空间` |
| `PROBE_NODES` | 逗号分隔的 `名称=IP[:端口][@类别]` 或 `名称=http(s)://地址`（类别支持 `compute`、`nas`、`router`、`gateway`、`power`、`service`） | `4090工作站=10.0.0.12:22@compute,团队NAS=10.0.0.10:5000@nas` |
| `PROBE_BACKUPS` | 逗号分隔的 `备份名=目录路径:最大允许小时数` | `每日数据归档=backups:26` |
| `UNIFI_API_KEY` | 可选填入个人 UniFi Site Manager 只读凭证，自动拉取名下全部站点与 AP 设备 | 留空则仅采集本机与 `PROBE_NODES` |

### 方式三（高阶定制）：自定义 JSON 直推与产线遥测接口
需要完全自定义多站点精确蓝图（`topologyConfig`）或接入内容生产流水线（`autocast`）时，可使用同一枚 `opls_...` Bearer 凭证调用 HTTPS 接口：

- `POST https://status.example.test/api/ingest/home-infra`：推送 `HomeInfraPayload`（支持随负载动态附带 `topologyConfig` 定制节点分层与标签）。
- `PUT https://status.example.test/api/tenant/topology`：通过登录会话持久化或重置自定义拓扑蓝图配置。
- `POST https://status.example.test/api/ingest/autocast/production` 与 `publish`：推送内容生产与发布对账快照（自动在顶部导航解锁专属产线总控视图）。
