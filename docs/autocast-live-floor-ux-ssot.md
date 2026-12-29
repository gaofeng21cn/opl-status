# AutoCast 工厂大屏信息架构与显隐规范（SSOT）

本文档定义 `/autocast` 实时产线视图（Live Floor）的 **Operate 模式三层信息架构、卡片默认布局与动态显隐规则**，作为后续所有前端开发、后端快照字段新增与验收回归的单一事实源（SSOT）。

> **核心铁律：零影响即零主视觉占位（Zero Impact, Zero Primary Footprint）。**
> 正常的护栏、零告警的播报、空闲的自动修复工位、空闲的在制列表，平时一律退居顶栏状态胶囊或折叠标题栏；仅在真正产生拦截、异常、待人工复核或正在运转时，才自动弹出占用主视觉空间。

---

## 一、三层信息架构

| 层级 | 用户心智 | 视觉规则 |
| :--- | :--- | :--- |
| **L0 · 异常驱动层** | “有没有出事、要不要我处理？”（3 秒扫视） | 常态完全隐藏或折叠在顶栏胶囊；一旦命中拦截 / 告警 / 隔离 / 在修，**自动置顶弹出展开**。 |
| **L1 · 常态主舞台** | “产线现在在干嘛、各账号与算力什么状态？”（30 秒掌握） | 默认展开 **3～4 张高信噪比、零重复**的核心卡片，覆盖首屏 1～2 屏内。 |
| **L2 · 按需下钻层** | “我想查具体日历、逐集队列、批次明细或引擎水位。”（按需深钻） | **默认全部折叠**；折叠栏标题必须自带精确汇总数字，点开或从上层数字跳转时自动展开。 |

---

## 二、全量卡片清单与动态显隐规则

### 1. 顶栏状态条（Zone 0，永远可见，单行紧凑）
- 实时连接状态（`local_sse` / `cloud_pulse` / `snapshot`）
- NAS 片库连接态 & 状态中枢在线态
- **统一健康与值守胶囊**（点击跳转并展开对应卡片）：
  - 告警胶囊：`0 告警`（健康态） / `N 告警`（警告或异常态）→ `ac-lf-card-alerts`
  - 隔离胶囊（V3 视图）：`0 隔离`（健康态） / `隔离 N`（异常态）→ `ac-lf-card-quarantine_repair`
  - **静默护栏胶囊**（仅当 `active_holds.length > 0` 且对发布与生产均零拦截时显示）：`护栏值守 · 0 拦截`（悬停展示规则数与作用域，绝不弹大横幅）

### 2. L0 异常驱动模块
| 模块 / 卡片 ID | 显示 / 自动展开条件 | 常态（零影响）表现 |
| :--- | :--- | :--- |
| **发布质量护栏横幅**（`ac-holds-banner-card`） | `isGlobalFreeze \|\| heldCount > 0 \|\| pausedVaultPending > 0` | **完全隐藏**（`return ""`），仅在顶栏留静默护栏胶囊。 |
| `alerts`（告警与里程碑播报） | `critical > 0 \|\| warn > 0` 时 `forceExpanded = true` | **默认折叠**（标题栏显示 `巡检正常`；桌面提醒开关与“测试提醒”收入折叠体内）。 |
| `quarantine_repair`（自动修复工位） | `in_flight \|\| exhausted > 0 \|\| queued > 0 \|\| quarantined > 0` 时 `forceExpanded = true` | **默认折叠**（标题栏显示 `值守就绪` 或 `累计自愈 N 集`）。 |

### 3. L1 常态主舞台（默认顺序与默认展开）
| 默认顺序 | 卡片 ID | 定位与职责 | 动态显隐规则 |
| :---: | :--- | :--- | :--- |
| 1 | `workloads` | 四类任务总进度（全局片库生产、核验对齐、换新、排期首发四象限速览） | **默认展开**；位于 `v3_plane` 之前作为首屏第一张主卡片。 |
| 2 | `v3_plane` | 状态守恒总控与分账号账本（唯一真源，含内部底片 `asset_ready`、首发分桶与冷静期解禁日） | 默认展开；**位于 `conveyor` 与 `nodes` 之前**。 |
| 3 | `conveyor` | 流水线各工序分布与筛选入口 | 默认展开。 |
| 4 | `running` | 正在制作的单集实时列表 | `running > 0` 或有筛选条件时展开；**`running == 0` 且无筛选时默认折叠**。 |
| 5 | `nodes` | 协同工作站实时工位与算力负载 | 默认展开。 |
| 6 | `finished` | 最新完工入库动态（精简展示最近数集） | 默认展开。 |

### 4. L2 按需下钻层（默认全部折叠，标题栏保留关键汇总数字）
| 默认顺序 | 卡片 ID | 折叠态标题栏摘要 | 自动展开条件 |
| :---: | :--- | :--- | :--- |
| 7 | `quarantine_repair` | `值守就绪` / `累计自愈 N 集` | 见上 L0 触发条件 |
| 8 | `pending_queue` | 留空或计数摘要 | 用户激活账号 / 动作 / 搜索筛选时自动展开 |
| 9 | `premiere_schedule` | 优先按首发分桶显示：`N 自动 · M 冷静 · K 未放行`（0 值分桶隐藏；卡片第 4 行用分段进度图例呈现分桶，第 5 行完整展示全部账号，不截断） | 仅手动展开 |
| 10 | `inplace_schedule` | `N 波次` | 仅手动展开 |
| 11 | `pools` | `N 运行 / M 完工` | 有筛选条件时展开 |
| 12 | `preprod` | `N 项` | 选中筹备阶段筛选时展开 |
| 13 | `sub_engines` | `Std X ready/total`（统计仅纳入活跃剧集，且豁免已对齐且 `>= 2.8.0` 的健康老帖） | 仅手动展开 |

---

## 三、存储键与向后兼容

- 布局排序与折叠偏好存储在浏览器 `localStorage`：
  - `opl-autocast-factory-order-v3`
  - `opl-autocast-factory-collapsed-v3`
- 所有读写与清理必须统一走 `web/views/autocast-live-floor/layout-state.ts` 导出的单源函数（`loadPersistedFactoryCardOrder`、`loadPersistedFactoryCollapsedCards`、`persistFactoryLayout`、`clearPersistedFactoryLayout`），严禁在 `web/app.ts` 或其他模块硬编码键名。
- 版本升级采用 `v2 -> v3` 键名切换（避免旧版本无效写入覆盖本次新的默认顺序），同时在「恢复默认布局」时一并清理 `-v1` / `-v2` 遗留键。
- 所有新增可见文案必须经 `tr(zh, en)` 包裹，保持 100% 英文零 CJK 泄漏（由 `tests/i18n-parity.test.ts` 门禁校验）。

---

## 四、回归不变量

1. `active_holds` 非空但 `held_live_pending_count == 0`、`paused_vault_pending == 0` 且非全局冻结时：**禁止渲染 `.ac-holds-banner-card`**，顶栏渲染静默护栏胶囊。
2. 存在 `held_live_pending_count > 0` 或 `paused_vault_pending > 0` 或全局冻结时：必须渲染 `.ac-holds-banner-card` 并清晰区分可发布集数与暂扣集数。
3. `alerts` 在零告警态必须默认折叠；出现任意 `critical` / `warn` 时必须强制展开。
4. `workloads` 必须在 `DEFAULT_FACTORY_CARD_ORDER` 中默认排在 `v3_plane` 之前且默认展开；`v3_plane` 必须在 `conveyor` 与 `nodes` 之前；其余 L2 下钻卡（`pending_queue`、`premiere_schedule`、`inplace_schedule`、`pools`、`preprod`、`sub_engines`）必须位于 `DEFAULT_FACTORY_COLLAPSED_CARDS`。
