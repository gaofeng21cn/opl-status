import {
  canUserCreateSharedSpace,
  ensureSharedSpacesSchema,
  evaluateSharedSpaceAccess,
  getSharedSpaceRecord,
  listAccessibleSharedSpaceSummaries,
  listSharedSpaceAdminEmails,
  listSharedSpaceMembers,
  listUserExplicitSharedSpaceRoles,
  normalizeDomainList,
  normalizeSharedSpaceSlug,
  normalizeVisibilityMode,
  parseEmailBatch,
  sanitizeHomeInfraViewForSharedSpace,
  type SharedSpaceRecord,
  sharedSpaceVaultSub,
} from "../tenant/shared-spaces.ts";
import {
  createTenantIngestToken,
  ensureTenantSpace,
  invalidateTenantVaultCache,
  revokeTenantIngestToken,
  setTenantVaultEntry,
} from "../tenant/vault.ts";
import type {
  Env,
  HomeInfraPayload,
  SharedSpaceMeta,
  SharedSpaceRole,
  TenantCloudTargetItem,
  TenantCloudTargetsConfig,
  UserSession,
} from "../types.ts";
import {
  buildHomeInfraViewForVaultTarget,
  clearCloudTargetsProbeResult,
  clearTenantHomeInfraSnapshot,
  dispatchSpaceHomeInfraAlert,
  persistTenantHomeInfraSnapshot,
  recordSpaceTestAlertEvent,
  removeCollectorFromTenantSpace,
} from "./home-infra.ts";
import { jsonResponse, requireTenantSession } from "./http.ts";
import {
  isSafePublicProbeUrl,
  runCloudTargetsProbeForSpace,
  VAULT_CLOUD_TARGETS_KEY,
} from "./tenant-cloud-targets.ts";

const CLOUD_TARGETS_TTL_SEC = 365 * 86_400;

export function buildSharedSpaceComputeDemoPayload(spaceName: string, slug: string, nowIso: string): HomeInfraPayload {
  return {
    collectorHost: `${slug}-gpu-01`,
    collectedAt: nowIso,
    wan: {
      status: "online",
      downloadMbps: 9400,
      uploadMbps: 9200,
      latencyMs: 0.6,
      clients: 6,
      source: "Lab Spine 10GbE",
    },
    localNodes: [
      {
        id: "lab-core-gw",
        name: "课题组算力内网交换网关",
        category: "gateway",
        ip: "192.0.2.1",
        ok: true,
        state: "operational",
        latencyMs: 0.4,
        summary: "10GbE Interconnect · 0.4ms",
        metrics: {
          链路速率: "10 GbE",
          上联延迟: "0.6ms",
        },
      },
      {
        id: "svc-slurm-ha",
        name: "Slurm 统一调度与记账 (6节点 · 960核)",
        category: "service",
        ip: "192.0.2.86",
        ok: true,
        state: "operational",
        summary: "空闲 896/960 核 (6 台) · 运行 2 / 排队 0",
        metrics: {
          角色: "统一作业调度",
          纳管算力池: "6 台 · 960 核 (含 ext-share 384 核)",
          "四级 QoS": "pi_urgent > member_norm > heavy_long > collab_ext",
        },
      },
      {
        id: "svc-llm-api",
        name: "公共双模型推理 API (4+4 Blackwell)",
        category: "service",
        ip: "192.0.2.14",
        ok: true,
        state: "operational",
        summary: "DeepSeek-V4.1 :8001 + GLM-5.3-Flash :8010 就绪",
        metrics: {
          角色: "公共推理网关",
          "NUMA0 (GPU #0-3)": "DeepSeek-V4.1-Flash (:8001 · Tier-1)",
          "NUMA1 (GPU #4-7)": "GLM-5.3-Flash (:8010 · Pure NCCL)",
        },
      },
      {
        id: "gpu-node-01",
        name: "主力训练节点 GPU-01 (4×RTX 4090)",
        category: "pve",
        ip: "192.0.2.11",
        ok: true,
        state: "operational",
        latencyMs: 0.2,
        summary: "4x RTX 4090 (1 Free · 1 Idle Hold) · CPU 44% · RAM 55%",
        metrics: {
          角色: "深度学习训练节点（示例预览）",
          "AI 卡 #0": "RTX 4090 · 算力 92% · 显存 22.1/24.0 GiB · 66°C · 占用: chen_phd (21.8G)",
          "AI 卡 #1": "RTX 4090 · 算力 88% · 显存 21.4/24.0 GiB · 65°C · 占用: chen_phd (21.1G)",
          "AI 卡 #2": "RTX 4090 · 算力 1% · 显存 21.0/24.0 GiB · 41°C · 占用: wang_ms (21.0G)",
          "AI 卡 #3": "RTX 4090 · 算力 2% · 显存 0.4/24.0 GiB · 37°C",
          CPU负载: "28.1 / 25.4 / 22.0 (64 核)",
          内存: "143360 / 262144 MiB (55%)",
        },
      },
      {
        id: "ppu-node-02",
        name: "大模型推理节点 PPU-02 (2×PPU 96GB)",
        category: "pve",
        ip: "192.0.2.12",
        ok: true,
        state: "operational",
        latencyMs: 0.3,
        summary: "2x PPU-810E (0/2 Free · VRAM 148.0/192.0 GiB) · CPU 31% · RAM 45%",
        metrics: {
          角色: "医学大模型推理（示例预览）",
          "AI 卡 #0": "PPU-810E 96GB · 算力 76% · 显存 74.0/96.0 GiB · 59°C · 占用: lin_postdoc (74.0G)",
          "AI 卡 #1": "PPU-810E 96GB · 算力 74% · 显存 74.0/96.0 GiB · 58°C · 占用: lin_postdoc (74.0G)",
          CPU负载: "29.9 / 27.0 / 24.5 (96 核)",
          内存: "237568 / 524288 MiB (45%)",
        },
      },
      {
        id: "cpu-node-03",
        name: "生信与多组学计算节点 CPU-03 (128C)",
        category: "pve",
        ip: "192.0.2.13",
        ok: true,
        state: "operational",
        latencyMs: 0.3,
        summary: "CPU 38.5% (128C) · RAM 52% · Scratch 89%",
        metrics: {
          角色: "高通量 CPU 计算（示例预览）",
          CPU负载: "49.3 / 44.1 / 41.4 (128 核)",
          内存: "272629 / 524288 MiB (52%)",
        },
      },
      {
        id: "inf-node-04",
        name: "公共推理网关 INF-04 (4×PRO 6000 96G)",
        category: "pve",
        ip: "192.0.2.14",
        ok: true,
        state: "operational",
        latencyMs: 0.2,
        summary: "Dedicated API :8001 · DeepSeek-V4-Flash (TP4)",
        metrics: {
          角色: "公共推理专机（示例预览）",
          服务: "DeepSeek-V4-Flash (TP4) · API :8001",
        },
      },
      {
        id: "lab-shared-nas",
        name: "课题组共享数据集存储 NAS (40 TiB)",
        category: "nas",
        ip: "192.0.2.20",
        ok: true,
        state: "operational",
        latencyMs: 0.7,
        summary: "NFSv4 Online · 14.2 / 40.0 TiB (35.5%)",
        metrics: {
          服务协议: "NFSv4 + SMB3",
          容量状态: "14540 / 40960 GiB (35.5%)",
        },
      },
    ],
    sites: [
      {
        id: "primary-home",
        name: `${spaceName}（示例预览）`,
        model: "Shared Compute Cluster",
        connected: true,
        state: "operational",
        deviceTotal: 6,
        deviceOnline: 6,
        wanSummary: "Sample Compute Cluster Preview",
        coreDevices: [],
        devices: [],
      },
    ],
    backups: [],
    storageVolumes: [
      {
        id: "vol-ai-primary",
        mount: "/pool/ai-primary",
        label: "AI 主工作池 (NFSv4)",
        usedGib: 14540,
        totalGib: 40960,
        usedPct: 35.5,
        hostName: "共享网络卷",
        sharedKey: "nfs4:192.0.2.20:ai-primary",
        poolRole: "ai_primary",
        missionTag: "AI · 影像 · 大模型主池",
        capacityState: "healthy",
        guidance: "专池定位：多模态影像、大模型权重与活跃 AI 工作区；勿写入测序原始数据",
        readOnly: false,
      },
      {
        id: "vol-bio-active",
        mount: "/pool/bio-active",
        label: "生信活跃分析池 (分布式文件系统)",
        usedGib: 57960,
        totalGib: 61440,
        usedPct: 94.3,
        hostName: "共享网络卷",
        sharedKey: "dfs:192.0.2.21:bio-active",
        poolRole: "bio_active",
        missionTag: "生信 · 多组学主池",
        capacityState: "critical",
        guidance: "临界禁写（≥92%）：仅允许清理、压缩与归档迁出，勿跨区写入另一业务池",
        readOnly: false,
      },
      {
        id: "vol-cold-archive",
        mount: "/pool/archive",
        label: "只读冷归档存储池 (ZFS)",
        usedGib: 69632,
        totalGib: 102400,
        usedPct: 68.0,
        hostName: "共享网络卷",
        sharedKey: "zfs:192.0.2.22:cold-archive",
        poolRole: "cold_archive",
        guidance: "全网只读挂载 (/pool/archive) · Raw Data 与结题冷归档",
        readOnly: true,
      },
      {
        id: "vol-gpu01-nvme",
        mount: "/scratch/nvme0",
        label: "NVMe 暂存盘",
        usedGib: 2480,
        totalGib: 3840,
        usedPct: 64.6,
        hostName: `${slug}-gpu-01`,
        poolRole: "local_scratch",
      },
      {
        id: "vol-cpu03-scratch",
        mount: "/scratch/bio-fast",
        label: "生信高速盘",
        usedGib: 6850,
        totalGib: 7680,
        usedPct: 89.2,
        hostName: `${slug}-cpu-03`,
        poolRole: "local_scratch",
      },
    ],
    userResources: [
      {
        user: "lin_postdoc",
        cpuCoresUsed: 18.4,
        cpuPct: 1840,
        memUsedGib: 164.0,
        aiCardCount: 2,
        aiVramUsedGib: 148.0,
        storageUsedGib: 6350,
        storageBreakdown: [
          { label: "共享数据集 NAS", usedGib: 6140, sharedKey: "nfs4:datasets:lin_postdoc" },
          { label: `${slug}-ppu-02:主目录`, usedGib: 210 },
        ],
        procCount: 6,
        activeHosts: [`${slug}-ppu-02`],
        topCommand: "vllm",
      },
      {
        user: "chen_phd",
        cpuCoresUsed: 26.2,
        cpuPct: 2620,
        memUsedGib: 112.0,
        aiCardCount: 2,
        aiVramUsedGib: 42.9,
        storageUsedGib: 4680,
        storageBreakdown: [
          { label: "共享数据集 NAS", usedGib: 3840, sharedKey: "nfs4:datasets:chen_phd" },
          { label: `${slug}-gpu-01:NVMe暂存盘`, usedGib: 840 },
        ],
        procCount: 8,
        activeHosts: [`${slug}-gpu-01`],
        topCommand: "python3",
      },
      {
        user: "wang_ms",
        cpuCoresUsed: 0.3,
        cpuPct: 30,
        memUsedGib: 14.2,
        aiCardCount: 1,
        aiVramUsedGib: 21.0,
        storageUsedGib: 920,
        storageBreakdown: [
          { label: "共享数据集 NAS", usedGib: 920, sharedKey: "nfs4:datasets:wang_ms" },
        ],
        procCount: 1,
        activeHosts: [`${slug}-gpu-01`],
        topCommand: "ipykernel_launcher",
      },
      {
        user: "zhao_bioinfo",
        cpuCoresUsed: 48.4,
        cpuPct: 4840,
        memUsedGib: 242.0,
        aiCardCount: 0,
        aiVramUsedGib: 0,
        storageUsedGib: 5920,
        storageBreakdown: [
          { label: `${slug}-cpu-03:生信高速盘`, usedGib: 3680 },
          { label: "共享数据集 NAS", usedGib: 2240, sharedKey: "nfs4:datasets:zhao_bioinfo" },
        ],
        procCount: 24,
        activeHosts: [`${slug}-cpu-03`],
        topCommand: "star-aligner",
      },
      {
        user: "alumni_archive [休眠待归档]",
        cpuCoresUsed: 0,
        cpuPct: 0,
        memUsedGib: 0,
        aiCardCount: 0,
        aiVramUsedGib: 0,
        storageUsedGib: 9420,
        storageBreakdown: [
          { label: "共享数据集 NAS", usedGib: 8600, sharedKey: "nfs4:datasets:alumni_archive" },
          { label: `${slug}-gpu-01:NVMe暂存盘`, usedGib: 820 },
        ],
        procCount: 0,
        activeHosts: [],
      },
    ],
    pveHosts: [
      {
        id: "gpu-node-01",
        nodeId: "gpu-node-01",
        hostName: `${slug}-gpu-01`,
        displayName: "主力训练节点 GPU-01 (4×RTX 4090)",
        roleLabel: "深度学习训练节点",
        nodeMode: "interactive",
        sshCommand: `ssh ${slug}-gpu-01`,
        ip: "192.0.2.11",
        collectorHost: `${slug}-gpu-01`,
        isCollector: true,
        ok: true,
        state: "operational",
        cpuCoresTotal: 64,
        load1: 28.1,
        load5: 25.4,
        load15: 22.0,
        cpuPct: 43.9,
        memTotalMib: 262144,
        memAvailMib: 118784,
        diskUsedPct: 51.2,
        tempC: 66.0,
        uptimeSec: 1_209_600,
        gpus: [
          {
            index: 0,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 92,
            vramUsedMib: 22630,
            vramTotalMib: 24564,
            tempC: 66,
            powerW: 315,
            activeProcs: 1,
            owners: ["chen_phd (21.8G)"],
          },
          {
            index: 1,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 88,
            vramUsedMib: 21910,
            vramTotalMib: 24564,
            tempC: 65,
            powerW: 302,
            activeProcs: 1,
            owners: ["chen_phd (21.1G)"],
          },
          {
            index: 2,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 1,
            vramUsedMib: 21504,
            vramTotalMib: 24564,
            tempC: 41,
            powerW: 38,
            activeProcs: 1,
            owners: ["wang_ms (21.0G)"],
          },
          {
            index: 3,
            name: "RTX 4090",
            vendor: "nvidia",
            utilPct: 2,
            vramUsedMib: 420,
            vramTotalMib: 24564,
            tempC: 37,
            powerW: 22,
            activeProcs: 0,
          },
        ],
        storageVolumes: [
          {
            id: "vol-gpu01-nvme",
            mount: "/scratch/nvme0",
            label: "NVMe 暂存盘",
            usedGib: 2480,
            totalGib: 3840,
            usedPct: 64.6,
            poolRole: "local_scratch",
          },
        ],
      },
      {
        id: "ppu-node-02",
        nodeId: "ppu-node-02",
        hostName: `${slug}-ppu-02`,
        displayName: "大模型推理节点 PPU-02 (2×PPU 96GB)",
        roleLabel: "医学大模型推理",
        nodeMode: "interactive",
        sshCommand: `ssh ${slug}-ppu-02`,
        ip: "192.0.2.12",
        collectorHost: `${slug}-ppu-02`,
        isCollector: false,
        ok: true,
        state: "operational",
        cpuCoresTotal: 96,
        load1: 29.9,
        load5: 27.0,
        load15: 24.5,
        cpuPct: 31.1,
        memTotalMib: 524288,
        memAvailMib: 286720,
        diskUsedPct: 42.0,
        tempC: 59.0,
        uptimeSec: 2_419_200,
        gpus: [
          {
            index: 0,
            name: "PPU-810E 96GB",
            vendor: "ppu",
            utilPct: 76,
            vramUsedMib: 75776,
            vramTotalMib: 98304,
            tempC: 59,
            powerW: 265,
            activeProcs: 2,
            owners: ["lin_postdoc (74.0G)"],
          },
          {
            index: 1,
            name: "PPU-810E 96GB",
            vendor: "ppu",
            utilPct: 74,
            vramUsedMib: 75776,
            vramTotalMib: 98304,
            tempC: 58,
            powerW: 260,
            activeProcs: 2,
            owners: ["lin_postdoc (74.0G)"],
          },
        ],
      },
      {
        id: "cpu-node-03",
        nodeId: "cpu-node-03",
        hostName: `${slug}-cpu-03`,
        displayName: "生信与多组学计算节点 CPU-03 (128C)",
        roleLabel: "Slurm 并行 CPU",
        nodeMode: "interactive",
        sshCommand: `ssh ${slug}-cpu-03`,
        ip: "192.0.2.13",
        collectorHost: `${slug}-cpu-03`,
        isCollector: false,
        ok: true,
        state: "operational",
        cpuCoresTotal: 128,
        load1: 49.3,
        load5: 44.1,
        load15: 41.4,
        cpuPct: 38.5,
        memTotalMib: 524288,
        memAvailMib: 251658,
        diskUsedPct: 48.5,
        tempC: 54.0,
        uptimeSec: 3_110_400,
        storageVolumes: [
          {
            id: "vol-cpu03-scratch",
            mount: "/scratch/bio-fast",
            label: "生信高速盘",
            usedGib: 6850,
            totalGib: 7680,
            usedPct: 89.2,
            poolRole: "local_scratch",
          },
        ],
      },
      {
        id: "inf-node-04",
        nodeId: "inf-node-04",
        hostName: `${slug}-inf-04`,
        displayName: "公共推理网关 INF-04 (4×PRO 6000 96G)",
        roleLabel: "公共推理专机",
        nodeMode: "inference_service",
        sshCommand: `ssh ${slug}-inf-04`,
        serviceSummary: "DeepSeek-V4-Flash (TP4) · API :8001",
        ip: "192.0.2.14",
        collectorHost: `${slug}-inf-04`,
        isCollector: false,
        ok: true,
        state: "operational",
        cpuCoresTotal: 96,
        load1: 12.4,
        load5: 11.8,
        load15: 11.2,
        cpuPct: 12.9,
        memTotalMib: 524288,
        memAvailMib: 340787,
        diskUsedPct: 37.0,
        tempC: 48.0,
        uptimeSec: 1_728_000,
        gpus: [0, 1, 2, 3].map((idx) => ({
          index: idx,
          name: "RTX PRO 6000 96GB",
          vendor: "nvidia" as const,
          utilPct: 4,
          vramUsedMib: 84992,
          vramTotalMib: 98304,
          tempC: 47,
          powerW: 72,
          activeProcs: 1,
          owners: [idx < 2 ? "DeepSeek-V4.1 :8001" : "GLM-5.3-Flash :8010"],
        })),
      },
    ],
  };
}

async function resolveAuthorizedSharedSpace(
  env: Env,
  slugRaw: string,
  session: UserSession,
  opts: { requireAdmin?: boolean } = {},
): Promise<
  | {
      ok: true;
      space: SharedSpaceRecord;
      myRole: SharedSpaceRole;
      canManage: boolean;
      canDelete: boolean;
    }
  | { ok: false; response: Response }
> {
  const slug = normalizeSharedSpaceSlug(slugRaw);
  if (!slug) {
    return { ok: false, response: jsonResponse({ error: "invalid_space_slug" }, 400) };
  }
  const [space, explicitMap] = await Promise.all([
    getSharedSpaceRecord(env.DB, slug),
    listUserExplicitSharedSpaceRoles(env.DB, session.email),
  ]);
  if (!space) {
    return { ok: false, response: jsonResponse({ error: "space_not_found" }, 404) };
  }
  const access = evaluateSharedSpaceAccess(space, explicitMap.get(slug), session, env);
  if (!access) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "forbidden_space_access",
          message: "当前账号不在该多人共享大屏的授权查看范围内。",
        },
        403,
      ),
    };
  }
  if (opts.requireAdmin && !access.canManage) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "forbidden_space_admin_only",
          message: "当前账号在此共享大屏为只读查看权限，仅空间管理员可修改配置或管理凭证。",
        },
        403,
      ),
    };
  }
  return {
    ok: true,
    space,
    myRole: access.myRole,
    canManage: access.canManage,
    canDelete: access.canDelete,
  };
}

async function buildSharedSpaceFullView(
  env: Env,
  space: SharedSpaceRecord,
  access: { myRole: SharedSpaceRole; canManage: boolean; canDelete: boolean },
  nowMs = Date.now(),
) {
  const vaultSub = sharedSpaceVaultSub(space.slug);
  const [rawView, members] = await Promise.all([
    buildHomeInfraViewForVaultTarget(
      env,
      nowMs,
      { tenantSub: vaultSub, tenantEmail: space.createdByEmail, displayName: space.name },
      { includeTokens: access.canManage },
    ),
    access.canManage ? listSharedSpaceMembers(env.DB, space.slug) : Promise.resolve(undefined),
  ]);

  const meta: SharedSpaceMeta = {
    slug: space.slug,
    name: space.name,
    description: space.description,
    visibilityMode: space.visibilityMode,
    viewerDomains: space.viewerDomains,
    hideIpForViewers: space.hideIpForViewers,
    myRole: access.myRole,
    canManage: access.canManage,
    canDelete: access.canDelete,
    createdByEmail: space.createdByEmail,
    ...(access.canManage ? { members: members ?? [] } : {}),
  };

  return sanitizeHomeInfraViewForSharedSpace(rawView, meta);
}

export async function handleSharedSpacesApi(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/spaces" && method === "GET") {
    const auth = await requireTenantSession(request, env);
    if (!auth.ok) return auth.response;
    const spaces = await listAccessibleSharedSpaceSummaries(env, auth.session, Date.now());
    return jsonResponse({
      ok: true,
      canCreateSharedSpace: canUserCreateSharedSpace(auth.session, env),
      spaces,
    });
  }

  if (path === "/api/spaces" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    if (!canUserCreateSharedSpace(auth.session, env)) {
      return jsonResponse(
        {
          error: "forbidden_create_shared_space",
          message: "当前实例仅允许平台运维管理员上架新的多人共享大屏（创建后可委派课题组协管员日常管理）。",
        },
        403,
      );
    }

    let body: {
      slug?: string;
      name?: string;
      description?: string;
      visibilityMode?: string;
      viewerDomains?: string[] | string;
      hideIpForViewers?: boolean;
      adminEmails?: string[] | string;
      viewerEmails?: string[] | string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const slug = normalizeSharedSpaceSlug(body.slug);
    if (!slug) {
      return jsonResponse(
        {
          error: "invalid_space_slug",
          message: "空间标识（Slug）须为 3–38 位小写字母、数字或连字符（如 lab-compute）。",
        },
        400,
      );
    }
    const name = String(body.name ?? "").trim().slice(0, 64);
    if (!name) {
      return jsonResponse({ error: "missing_space_name", message: "请填写共享大屏名称（如：课题组计算资源）。" }, 400);
    }

    await ensureSharedSpacesSchema(env.DB);
    const existing = await getSharedSpaceRecord(env.DB, slug);
    if (existing) {
      return jsonResponse({ error: "space_slug_exists", message: `空间标识 ${slug} 已存在，请更换其他标识。` }, 409);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const description = String(body.description ?? "").trim().slice(0, 160);
    const visibilityMode = normalizeVisibilityMode(body.visibilityMode);
    const viewerDomains = normalizeDomainList(body.viewerDomains);
    const hideIpForViewers = body.hideIpForViewers !== false;
    const creatorEmail = auth.session.email.trim().toLowerCase();

    await env.DB.prepare(
      `INSERT INTO shared_spaces (slug, name, description, visibility_mode, viewer_domains, hide_ip_for_viewers, created_by_sub, created_by_email, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
    )
      .bind(
        slug,
        name,
        description,
        visibilityMode,
        viewerDomains.join(","),
        hideIpForViewers ? 1 : 0,
        auth.session.sub,
        creatorEmail,
        nowIso,
      )
      .run();

    const adminEmails = new Set<string>([creatorEmail, ...parseEmailBatch(body.adminEmails)]);
    const viewerEmails = parseEmailBatch(body.viewerEmails).filter((em) => !adminEmails.has(em));

    const stmts: D1PreparedStatement[] = [];
    for (const em of adminEmails) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, 'admin', ?3, ?4, ?4)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET role = 'admin', updated_at = excluded.updated_at`,
        ).bind(slug, em, creatorEmail, nowIso),
      );
    }
    for (const em of viewerEmails) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, 'viewer', ?3, ?4, ?4)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET role = 'viewer', updated_at = excluded.updated_at`,
        ).bind(slug, em, creatorEmail, nowIso),
      );
    }
    if (stmts.length > 0) {
      await env.DB.batch(stmts);
    }

    await ensureTenantSpace(
      env,
      { tenantSub: sharedSpaceVaultSub(slug), tenantEmail: creatorEmail, displayName: name },
      nowIso,
    );
    invalidateTenantVaultCache(env.DB, sharedSpaceVaultSub(slug));

    const created = (await getSharedSpaceRecord(env.DB, slug))!;
    const view = await buildSharedSpaceFullView(
      env,
      created,
      { myRole: "admin", canManage: true, canDelete: true },
      nowMs,
    );
    const summaries = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, spaceView: view, sharedSpaces: summaries }, 201);
  }

  const match = /^\/api\/spaces\/([a-zA-Z0-9_-]+)(?:\/([a-z-]+))?$/.exec(path);
  if (!match) return null;

  const rawSlug = match[1]!;
  const subRoute = match[2] ?? "";

  if (!subRoute && method === "GET") {
    const auth = await requireTenantSession(request, env);
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session);
    if (!resolved.ok) return resolved.response;
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, spaceView });
  }

  if (!subRoute && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: {
      name?: string;
      description?: string;
      visibilityMode?: string;
      viewerDomains?: string[] | string;
      hideIpForViewers?: boolean;
      staleThresholdMinutes?: number;
      alertsEnabled?: boolean;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextName =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 64)
        : resolved.space.name;
    const nextDesc =
      typeof body.description === "string"
        ? body.description.trim().slice(0, 160)
        : resolved.space.description;
    const nextVis =
      body.visibilityMode !== undefined
        ? normalizeVisibilityMode(body.visibilityMode)
        : resolved.space.visibilityMode;
    const nextDomains =
      body.viewerDomains !== undefined
        ? normalizeDomainList(body.viewerDomains)
        : resolved.space.viewerDomains;
    const nextHideIp =
      typeof body.hideIpForViewers === "boolean"
        ? body.hideIpForViewers
        : resolved.space.hideIpForViewers;

    await env.DB.prepare(
      `UPDATE shared_spaces
       SET name = ?2, description = ?3, visibility_mode = ?4, viewer_domains = ?5, hide_ip_for_viewers = ?6, updated_at = ?7
       WHERE slug = ?1`,
    )
      .bind(
        resolved.space.slug,
        nextName,
        nextDesc,
        nextVis,
        nextDomains.join(","),
        nextHideIp ? 1 : 0,
        nowIso,
      )
      .run();

    await ensureTenantSpace(
      env,
      {
        tenantSub: sharedSpaceVaultSub(resolved.space.slug),
        tenantEmail: resolved.space.createdByEmail,
        displayName: nextName,
        staleThresholdMinutes: body.staleThresholdMinutes,
        alertsEnabled: body.alertsEnabled,
      },
      nowIso,
    );
    invalidateTenantVaultCache(env.DB, sharedSpaceVaultSub(resolved.space.slug));

    const updated = (await getSharedSpaceRecord(env.DB, resolved.space.slug))!;
    const spaceView = await buildSharedSpaceFullView(env, updated, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, spaceView, sharedSpaces });
  }

  if (!subRoute && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;
    if (!resolved.canDelete) {
      return jsonResponse(
        { error: "forbidden_delete_space", message: "仅空间创建者或平台运维管理员可删除整块共享大屏。" },
        403,
      );
    }

    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM shared_space_members WHERE space_slug = ?1`).bind(resolved.space.slug),
      env.DB.prepare(`DELETE FROM shared_spaces WHERE slug = ?1`).bind(resolved.space.slug),
      env.DB.prepare(`DELETE FROM tenant_ingest_tokens WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_vault_entries WHERE tenant_sub = ?1`).bind(vaultSub),
      env.DB.prepare(`DELETE FROM tenant_spaces WHERE tenant_sub = ?1`).bind(vaultSub),
    ]);
    invalidateTenantVaultCache(env.DB, vaultSub);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, Date.now());
    return jsonResponse({ ok: true, deleted: resolved.space.slug, sharedSpaces });
  }

  if (subRoute === "members" && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: { emails?: string[] | string; email?: string; role?: string };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }
    const emails = parseEmailBatch(body.emails ?? body.email);
    if (emails.length === 0) {
      return jsonResponse({ error: "invalid_member_emails", message: "请输入至少一个有效成员邮箱。" }, 400);
    }
    const role: SharedSpaceRole = body.role === "admin" ? "admin" : "viewer";

    if (role === "viewer") {
      const currentMembers = await listSharedSpaceMembers(env.DB, resolved.space.slug);
      const remainingAdmins = currentMembers.filter((m) => m.role === "admin" && !emails.includes(m.email));
      if (remainingAdmins.length === 0) {
        return jsonResponse(
          { error: "last_space_admin", message: "每个共享大屏至少须保留 1 位空间管理员。" },
          400,
        );
      }
    }

    const nowIso = new Date().toISOString();
    const actorEmail = auth.session.email.trim().toLowerCase();
    await env.DB.batch(
      emails.map((em) =>
        env.DB.prepare(
          `INSERT INTO shared_space_members (space_slug, member_email, role, added_by_email, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT(space_slug, member_email) DO UPDATE SET
             role = excluded.role,
             added_by_email = excluded.added_by_email,
             updated_at = excluded.updated_at`,
        ).bind(resolved.space.slug, em, role, actorEmail, nowIso),
      ),
    );

    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, addedCount: emails.length, spaceView });
  }

  if (subRoute === "members" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let targetEmail = (url.searchParams.get("email") ?? "").trim().toLowerCase();
    if (!targetEmail) {
      const body = (await request.json().catch(() => ({}))) as { email?: string };
      targetEmail = String(body.email ?? "").trim().toLowerCase();
    }
    if (!targetEmail) {
      return jsonResponse({ error: "missing_member_email" }, 400);
    }

    const currentMembers = await listSharedSpaceMembers(env.DB, resolved.space.slug);
    const targetRow = currentMembers.find((m) => m.email === targetEmail);
    if (targetRow?.role === "admin") {
      const otherAdmins = currentMembers.filter((m) => m.role === "admin" && m.email !== targetEmail);
      if (otherAdmins.length === 0) {
        return jsonResponse(
          { error: "last_space_admin", message: "不能移除最后一位空间管理员，请先指定其他协管员。" },
          400,
        );
      }
    }

    await env.DB.prepare(
      `DELETE FROM shared_space_members WHERE space_slug = ?1 AND member_email = ?2`,
    )
      .bind(resolved.space.slug, targetEmail)
      .run();

    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, removed: targetEmail, spaceView });
  }

  if (subRoute === "tokens" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const body = (await request.json().catch(() => ({}))) as { label?: string; scopes?: string[] | string };
    const nowIso = new Date().toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const created = await createTenantIngestToken(
      env,
      {
        tenantSub: vaultSub,
        tenantEmail: resolved.space.createdByEmail,
        label: body.label?.trim() || `${resolved.space.slug}-probe`,
        scopes: body.scopes ?? ["home_infra"],
      },
      nowIso,
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({
      ok: true,
      token: created.token,
      tokenInfo: created.info,
      spaceView,
    });
  }

  if (subRoute === "tokens" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let tokenId = url.searchParams.get("id")?.trim() ?? "";
    if (!tokenId) {
      const body = (await request.json().catch(() => ({}))) as { id?: string };
      tokenId = String(body.id ?? "").trim();
    }
    if (!tokenId) return jsonResponse({ error: "missing_token_id" }, 400);

    const deleted = await revokeTenantIngestToken(env.DB, sharedSpaceVaultSub(resolved.space.slug), tokenId);
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved);
    return jsonResponse({ ok: true, deleted, spaceView });
  }

  if (subRoute === "cloud-targets" && method === "PUT") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let body: { siteName?: string; targets?: Array<{ name?: string; url?: string; category?: string }> };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 16) : [];
    const normalizedTargets: TenantCloudTargetItem[] = [];
    for (const item of rawTargets) {
      const targetUrl = String(item?.url ?? "").trim();
      if (!targetUrl) continue;
      if (!isSafePublicProbeUrl(targetUrl)) {
        return jsonResponse(
          {
            error: "unsafe_or_private_url",
            message: `云端零探针模式仅支持公网可达的 HTTP/HTTPS 地址（内网算力机请使用下方单文件探针上报）：${targetUrl}`,
          },
          400,
        );
      }
      const fallbackName = new URL(targetUrl).hostname;
      normalizedTargets.push({
        name: String(item?.name ?? "").trim().slice(0, 48) || fallbackName,
        url: targetUrl,
        category:
          item?.category === "nas" ||
          item?.category === "pve" ||
          item?.category === "router" ||
          item?.category === "gateway" ||
          item?.category === "power"
            ? item.category
            : "service",
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const cfg: TenantCloudTargetsConfig = {
      siteName: String(body.siteName ?? "").trim().slice(0, 48) || resolved.space.name,
      targets: normalizedTargets,
      updatedAt: nowIso,
    };
    await setTenantVaultEntry(env, vaultSub, VAULT_CLOUD_TARGETS_KEY, cfg, CLOUD_TARGETS_TTL_SEC, nowMs);
    if (normalizedTargets.length > 0) {
      await runCloudTargetsProbeForSpace(env, tenantRecord, cfg, nowMs, { skipAlertDispatch: true });
    } else {
      await clearCloudTargetsProbeResult(env, vaultSub, nowMs);
    }
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, cloudTargets: cfg, spaceView, sharedSpaces });
  }

  if (subRoute === "demo-snapshot" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const demo = buildSharedSpaceComputeDemoPayload(resolved.space.name, resolved.space.slug, nowIso);
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, space: tenantRecord },
      demo,
      nowMs,
      { skipAlertDispatch: true, replaceCollectors: true },
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, demo: true, spaceView, sharedSpaces });
  }

  if (subRoute === "demo-snapshot" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const nowMs = Date.now();
    await clearTenantHomeInfraSnapshot(env, sharedSpaceVaultSub(resolved.space.slug));
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, cleared: true, spaceView, sharedSpaces });
  }

  if (subRoute === "collectors" && method === "DELETE") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    let targetHost = (url.searchParams.get("host") ?? "").trim();
    if (!targetHost) {
      const body = (await request.json().catch(() => ({}))) as { host?: string };
      targetHost = String(body.host ?? "").trim();
    }
    if (!targetHost) return jsonResponse({ error: "missing_collector_host" }, 400);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const tenantRecord = await ensureTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, displayName: resolved.space.name },
      nowIso,
    );
    const res = await removeCollectorFromTenantSpace(
      env,
      { tenantSub: vaultSub, tenantEmail: resolved.space.createdByEmail, space: tenantRecord },
      targetHost,
      nowMs,
    );
    const spaceView = await buildSharedSpaceFullView(env, resolved.space, resolved, nowMs);
    const sharedSpaces = await listAccessibleSharedSpaceSummaries(env, auth.session, nowMs);
    return jsonResponse({ ok: true, ...res, spaceView, sharedSpaces });
  }

  if (subRoute === "test-alert" && method === "POST") {
    const auth = await requireTenantSession(request, env, { sameOrigin: true });
    if (!auth.ok) return auth.response;
    const resolved = await resolveAuthorizedSharedSpace(env, rawSlug, auth.session, { requireAdmin: true });
    if (!resolved.ok) return resolved.response;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const vaultSub = sharedSpaceVaultSub(resolved.space.slug);
    const adminEmails = await listSharedSpaceAdminEmails(env.DB, resolved.space.slug);
    const result = await dispatchSpaceHomeInfraAlert(env, vaultSub, resolved.space.createdByEmail, {
      kind: "test",
      subject: `[测试] 共享大屏「${resolved.space.name}」告警通道验证 - OPL Status`,
      title: `共享大屏「${resolved.space.name}」告警验证`,
      summary: `由空间管理员 ${auth.session.email} 触发的多人共享空间告警连通性验证（仅投递至本空间管理员，不打扰只读查看成员）。`,
      details: [
        `共享空间：${resolved.space.name} (/spaces/${resolved.space.slug})`,
        `收件管理员 (${adminEmails.length})：${adminEmails.join(", ")}`,
      ],
      occurredAt: nowIso,
    });
    const deadman = await recordSpaceTestAlertEvent(
      env,
      vaultSub,
      `共享空间告警测试（${adminEmails.length} 位管理员）`,
      result,
      nowMs,
    );
    return jsonResponse({ ok: true, result, recipients: adminEmails, deadman });
  }

  return null;
}
