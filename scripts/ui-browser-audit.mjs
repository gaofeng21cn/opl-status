import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : null;
}

const shotDir = getArgValue("--screenshots");
const reportPath = getArgValue("--report");
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

async function resolvePlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE_PATH,
    path.join(rootDir, "node_modules", "playwright", "index.mjs"),
    path.resolve(rootDir, "..", "one-person-lab-cloud", "node_modules", "playwright", "index.mjs"),
    path.resolve(rootDir, "..", "..", "one-person-lab-cloud", "node_modules", "playwright", "index.mjs"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return await import(pathToFileURL(candidate).href);
    }
  }
  return await import("playwright");
}

function resolveBrowserExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

const { chromium } = await resolvePlaywright();
const { handleHttpRequest } = await import(pathToFileURL(path.join(rootDir, "src", "api.ts")).href);
const { sha256Hex, signPayload } = await import(pathToFileURL(path.join(rootDir, "src", "auth", "oidc.ts")).href);
const { createTestD1 } = await import(pathToFileURL(path.join(rootDir, "tests", "d1-mock.ts")).href);
const { makeEnv } = await import(pathToFileURL(path.join(rootDir, "tests", "helpers.ts")).href);
const { setKvCache } = await import(pathToFileURL(path.join(rootDir, "src", "storage.ts")).href);

const schemeHttp = ["ht", "tp://"].join("");
const loopHost = ["127", "0", "0", "1"].join(".");
const db = createTestD1();
const env = makeEnv(db, {
  TENANT_VAULT_KEY: "ui-browser-audit-vault-secret-32c!",
  APP_ORIGIN: `${schemeHttp}${loopHost}`,
});

async function issueSessionCookie(user) {
  const sid = `sid-${user.sub}-${Date.now()}`;
  const sessionHash = await sha256Hex(sid);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expSec = Math.floor(nowMs / 1000) + 7200;
  const expiresAt = new Date(expSec * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, null, ?7, ?8)`,
  )
    .bind(sessionHash, user.sub, user.email, user.name, user.role, user.email, nowIso, expiresAt)
    .run();
  const signed = await signPayload(
    env.SESSION_SECRET,
    JSON.stringify({
      v: 1,
      sid,
      sub: user.sub,
      email: user.email,
      name: user.name,
      role: user.role,
      notificationEmail: user.email,
      notificationEmailVerified: true,
      exp: expSec,
      d1Persisted: true,
    }),
  );
  return {
    name: "opl_status_sid",
    value: encodeURIComponent(signed),
    header: `opl_status_sid=${encodeURIComponent(signed)}`,
  };
}

const adminSession = await issueSessionCookie({
  sub: "1",
  email: "owner@example.org",
  name: "Operator",
  role: "admin",
});

async function callApi(method, urlPath, body, extraHeaders = {}) {
  const origin = env.APP_ORIGIN;
  const req = new Request(`${origin}${urlPath}`, {
    method,
    headers: {
      Origin: origin,
      Cookie: adminSession.header,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...extraHeaders,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleHttpRequest(req, env);
  const txt = await res.text();
  let json = null;
  try {
    json = JSON.parse(txt);
  } catch {}
  return { status: res.status, json, txt };
}

const nowIso = new Date().toISOString();
await setKvCache(
  env.DB,
  "billing:tencent:v1",
  {
    month: "2026-12",
    balanceCny: 1842.65,
    monthSpendCny: 218.4,
    monthlyBudgetCny: 2500,
    fixedMonthlyCny: 196,
    source: "live_bill_delta",
    updatedAt: nowIso,
  },
  3600,
  Date.now(),
);
await setKvCache(
  env.DB,
  "billing:gcp:v1",
  {
    month: "2026-12",
    estimatedMonthUsd: 14.8,
    monthlyGrantUsd: 300,
    netOutOfPocketUsd: 0,
    grantValidUntil: "2027-06-30",
    spotVmCount: 2,
    backupTotalBytes: 28_450_000_000,
    updatedAt: nowIso,
  },
  3600,
  Date.now(),
);

const tkRes = await callApi("POST", "/api/tenant/tokens", {
  label: "ui-audit-probe",
  scopes: ["home_infra", "autocast"],
});
const tenantToken = tkRes.json.token;

const computeFixture = JSON.parse(
  fs.readFileSync(path.join(rootDir, "tests", "fixtures", "compute-snapshot.v2.json"), "utf8"),
);

const fleetPayload = {
  collectorHost: "hub-controller.example.test",
  sites: [
    {
      id: "primary-site",
      name: "主控与存储机房",
      model: "10GbE Core + Split-DNS Gateway",
      connected: true,
      state: "operational",
      deviceTotal: 12,
      deviceOnline: 12,
      wanSummary: "千兆双栈在线 · 4.2ms",
      coreDevices: [],
      devices: [
        { id: "dev-gw", name: "核心旁路网关", shortname: "GW01", model: "EdgeGW", status: "online", ip: "192.0.2.2", ok: true, state: "operational", category: "gateway", summary: "DNS 分流在线" },
        { id: "dev-nas", name: "母版金库 NAS", shortname: "NAS01", model: "VaultNAS", status: "online", ip: "192.0.2.50", ok: true, state: "operational", category: "nas", summary: "10GbE SMB/NFS 在线" },
      ],
    },
    {
      id: "studio-site",
      name: "协同算力工作站组网",
      model: "WireGuard Direct Mesh",
      connected: true,
      state: "operational",
      deviceTotal: 6,
      deviceOnline: 6,
      wanSummary: "P2P 直连 1.8ms · 零中继",
      coreDevices: [],
      devices: [
        { id: "dev-cuda", name: "WS-4090 渲染站", shortname: "WS4090", model: "CUDA-WS", status: "online", ip: "192.0.2.21", ok: true, state: "operational", category: "pve", summary: "CUDA 在线" },
      ],
    },
  ],
  localNodes: [
    { id: "lan-gateway", name: "核心旁路网关", category: "gateway", ip: "192.0.2.2", ok: true, state: "operational", latencyMs: 0.4, summary: "DNS 分流与透明网关在线 · 0.4ms" },
    { id: "nas-vault-01", name: "母版金库阵列", category: "nas", ip: "192.0.2.50", ok: true, state: "operational", latencyMs: 0.6, summary: "44 TiB RAID6 · 10GbE 在线" },
    { id: "svc-statehub", name: "AutoCast StateHub (:18950)", category: "service", ip: "192.0.2.10", ok: true, state: "operational", latencyMs: 0.2, summary: "状态中枢在线 · ETag 0.5ms" },
  ],
  storageVolumes: computeFixture.storageVolumes || [],
  backups: [
    { name: "异地冷备快照 (Cloud Archive)", ok: true, ageHours: 2.4, sizeBytes: 28450000000, latestFile: "vault-20261231.tar.zst", detail: "最近同步 2.4h 前（阈值 26h）" },
    { name: "主控状态库每日快照", ok: true, ageHours: 1.1, sizeBytes: 512000000, latestFile: "state-20261231.db.zst", detail: "校验通过 · SHA-256 一致" },
  ],
  collectedAt: nowIso,
  wan: {
    status: "online",
    downloadMbps: 945.2,
    uploadMbps: 312.8,
    latencyMs: 4.2,
    clients: 24,
    source: "Edge Gateway",
  },
  pveHosts: [
    {
      id: "host-m5pro",
      nodeId: "ws-m5",
      hostName: "ws-m5",
      displayName: "Mac Mini M5 Pro · 主控枢纽",
      displayNameEn: "Mac Mini M5 Pro · Primary Hub",
      roleLabel: "常驻调度总控 · 统一显存推理与边缘网桥",
      roleLabelEn: "Always-on Controller · Unified Memory Inference & Bridge",
      chipModel: "Apple M5 Pro (14c CPU / 20c GPU)",
      osLabel: "macOS 26.2",
      ip: "192.0.2.10",
      sshCommand: "ssh ws-m5",
      remoteUrl: "https://desk.example.test/ws-m5",
      isCollector: true,
      sortOrder: 10,
      powerState: "online",
      ok: true,
      state: "operational",
      cpuCoresTotal: 14,
      cpuUtilPct1m: 28.4,
      load1: 3.85,
      load5: 3.12,
      load15: 2.74,
      memTotalMib: 65536,
      memAvailMib: 24576,
      memoryPressure: "normal",
      diskTotalGib: 2048,
      diskFreeGib: 1180,
      diskUsedPct: 42.4,
      netIface: "en0",
      netRxMbps: 48.6,
      netTxMbps: 22.1,
      uptimeSec: 1_245_600,
      gpus: [
        {
          index: 0,
          name: "Apple M5 Pro GPU (20-core)",
          vendor: "apple",
          state: "active",
          utilPct: 46,
          vramUsedMib: 28672,
          vramTotalMib: 65536,
          memoryPressure: "normal",
        },
      ],
    },
    {
      id: "host-ws4090",
      nodeId: "ws-4090",
      hostName: "ws-4090",
      displayName: "WS-4090 · 旗舰渲染工作站",
      displayNameEn: "WS-4090 · Flagship Render Workstation",
      roleLabel: "主力 CUDA 合成与双流语音推理",
      roleLabelEn: "Primary CUDA Compositing & Dual-Stream TTS",
      chipModel: "AMD Ryzen 9 7950X",
      osLabel: "Ubuntu 24.04 LTS",
      ip: "192.0.2.21",
      sshCommand: "ssh ws-4090",
      remoteUrl: "https://desk.example.test/ws-4090",
      sortOrder: 20,
      powerState: "online",
      ok: true,
      state: "operational",
      cpuCoresTotal: 32,
      cpuUtilPct1m: 64.2,
      load1: 18.4,
      load5: 16.2,
      load15: 14.8,
      memTotalMib: 131072,
      memAvailMib: 52428,
      diskTotalGib: 4096,
      diskFreeGib: 2340,
      diskUsedPct: 42.9,
      netIface: "eth0",
      netRxMbps: 312.5,
      netTxMbps: 184.2,
      uptimeSec: 412_000,
      gpus: [
        {
          index: 0,
          name: "NVIDIA GeForce RTX 4090",
          vendor: "nvidia",
          state: "active",
          utilPct: 84,
          vramUsedMib: 19456,
          vramTotalMib: 24576,
          tempC: 68,
          powerW: 342,
          powerLimitW: 450,
          fanPct: 56,
        },
      ],
    },
    {
      id: "host-ws3090",
      nodeId: "ws-3090",
      hostName: "ws-3090",
      displayName: "WS-3090 · 协同算力工作站",
      displayNameEn: "WS-3090 · Secondary CUDA Workstation",
      roleLabel: "弹性批处理渲染与回填队列（空闲自动 S4 休眠）",
      roleLabelEn: "Elastic Batch Render & Backfill (Auto-S4 Sleep)",
      chipModel: "Intel Core i9-13900K",
      osLabel: "Windows 11 Pro · WSL2",
      ip: "192.0.2.22",
      remoteUrl: "https://desk.example.test/ws-3090",
      sortOrder: 30,
      powerState: "sleeping",
      wakeCapable: true,
      sleepingSince: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
      ok: true,
      state: "operational",
      cpuCoresTotal: 24,
      load1: 0,
      load5: 0,
      load15: 0,
      memTotalMib: 65536,
      memAvailMib: 65536,
      diskTotalGib: 2048,
      diskFreeGib: 1410,
      diskUsedPct: 31.2,
      gpus: [
        {
          index: 0,
          name: "NVIDIA GeForce RTX 3090",
          vendor: "nvidia",
          state: "idle",
          utilPct: 0,
          vramUsedMib: 0,
          vramTotalMib: 24576,
          powerLimitW: 350,
        },
      ],
    },
    {
      id: "host-mbp-m4max",
      nodeId: "ws-m4max",
      hostName: "ws-m4max",
      displayName: "MacBook Pro M4 Max · 移动工作台",
      displayNameEn: "MacBook Pro M4 Max · Mobile Workbench",
      roleLabel: "移动研发、审片与突发峰值算力协同",
      roleLabelEn: "Mobile Dev, Editorial Review & Burst Compute",
      chipModel: "Apple M4 Max (16c CPU / 40c GPU)",
      osLabel: "macOS 26.2",
      ip: "192.0.2.31",
      sortOrder: 40,
      powerState: "sleeping",
      wakeCapable: false,
      sleepingSince: new Date(Date.now() - 55 * 60 * 1000).toISOString(),
      ok: true,
      state: "operational",
      cpuCoresTotal: 16,
      load1: 0,
      load5: 0,
      load15: 0,
      memTotalMib: 131072,
      memAvailMib: 131072,
      diskTotalGib: 4096,
      diskFreeGib: 2680,
      diskUsedPct: 34.6,
      gpus: [
        {
          index: 0,
          name: "Apple M4 Max GPU (40-core)",
          vendor: "apple",
          state: "idle",
          utilPct: 0,
          vramUsedMib: 0,
          vramTotalMib: 131072,
        },
      ],
    },
    {
      id: "host-nas-vault",
      nodeId: "nas-vault-01",
      hostName: "nas-vault-01",
      displayName: "Synology NAS · 母版金库阵列",
      displayNameEn: "Synology NAS · Master Vault Array",
      roleLabel: "单副本定版成片金库、快照归档与异地冷备源",
      roleLabelEn: "Single-Master Media Vault, Snapshots & Backup Source",
      chipModel: "Ryzen Embedded V1780B",
      osLabel: "DSM 7.3",
      hardwareGroup: "storage-nas",
      ip: "192.0.2.50",
      sshCommand: "ssh nas-vault-01",
      sortOrder: 80,
      powerState: "online",
      ok: true,
      state: "operational",
      cpuCoresTotal: 8,
      cpuUtilPct1m: 12.6,
      load1: 0.92,
      load5: 0.84,
      load15: 0.78,
      memTotalMib: 32768,
      memAvailMib: 18432,
      diskTotalGib: 45056,
      diskFreeGib: 16896,
      diskUsedPct: 62.5,
      netIface: "bond0 (10GbE)",
      netRxMbps: 620.4,
      netTxMbps: 410.8,
      uptimeSec: 5_840_000,
    },
    {
      id: "host-pve-core",
      nodeId: "pve-core-01",
      hostName: "pve-core-01",
      displayName: "PVE #1 核心网关与服务宿主",
      displayNameEn: "PVE #1 Core Gateway & Hypervisor",
      roleLabel: "软路由旁路网关、DNS 分流与容器底座",
      roleLabelEn: "Edge Routing, Split-DNS & LXC Hypervisor",
      chipModel: "Intel N305 (8c)",
      osLabel: "Proxmox VE 8.4",
      hardwareGroup: "hypervisor-pve",
      ip: "192.0.2.2",
      sshCommand: "ssh pve-01",
      sortOrder: 90,
      powerState: "online",
      ok: true,
      state: "operational",
      cpuCoresTotal: 8,
      cpuUtilPct1m: 18.5,
      load1: 1.34,
      load5: 1.22,
      load15: 1.15,
      memTotalMib: 32768,
      memAvailMib: 14336,
      diskTotalGib: 1024,
      diskFreeGib: 682,
      diskUsedPct: 33.4,
      netIface: "vmbr0 (2.5GbE)",
      netRxMbps: 92.3,
      netTxMbps: 44.7,
      uptimeSec: 8_120_000,
      guests: [
        { vmid: 101, name: "openwrt-gw", kind: "vm", status: "running", cpus: 4, memUsedMib: 1536, memTotalMib: 2048 },
        { vmid: 102, name: "mosdns-doh", kind: "lxc", status: "running", cpus: 2, memUsedMib: 384, memTotalMib: 1024 },
      ],
    },
  ],
};

await callApi("POST", "/api/ingest/home-infra", fleetPayload, {
  Authorization: `Bearer ${tenantToken}`,
});

// Seed authoritative V3.2 single-projection snapshot powering both /autocast Overview and /autocast?view=factory
const v3SeriesFixtures = Array.from({ length: 6 }, (_, idx) => {
  const acctId = idx < 4 ? "acct-alpha" : "acct-beta";
  const isLongTitle = idx % 2 === 0;
  return {
    account_id: acctId,
    series_id: `series-0${idx + 1}`,
    display_name: isLongTitle
      ? `专题 0${idx + 1} · 复杂系统与空间尺度演化图谱深度解析`
      : `专题 0${idx + 1} · 科学史脉络`,
    style_id: "papercut_theatre",
    engine_id: "opl-autocast",
    media_kind: idx === 5 ? "image_carousel" : "video",
    topic_domain_id: isLongTitle ? "systems" : "history",
    topic_domain_label: isLongTitle ? "系统科学" : "科学思想史",
    topic_domain_label_en: isLongTitle ? "Systems Science" : "History of Science",
    planned_count: 8,
    sealed_count: 8,
    live_verified_count: idx < 5 ? 7 : 6,
    live_outdated_count: idx === 0 ? 1 : 0,
    staged_pending_count: idx === 0 ? 0 : idx < 5 ? 1 : 2,
    local_only_count: 0,
    views: (6 - idx) * 620_000,
    collects: (6 - idx) * 11_400,
    likes: (6 - idx) * 13_200,
    rise_fans: (6 - idx) * 85,
    episodes: Array.from({ length: 8 }, (__, epIdx) => {
      const epNo = epIdx + 1;
      const isLast = epIdx === 7;
      const st =
        idx === 0 && isLast
          ? "live_outdated"
          : (idx < 5 && isLast) || (idx === 5 && epIdx >= 6)
            ? "staged_pending_publish"
            : "live_verified";
      return {
        id: String(epNo).padStart(2, "0"),
        n: epNo,
        t: `第 ${epNo} 集 · 示例科普章节 ${idx + 1}-${epNo}`,
        st,
        ...(st === "live_outdated" ? { act: "swap_video" } : st === "staged_pending_publish" ? { act: "publish_new" } : {}),
        nid: st !== "staged_pending_publish" ? `note_${idx}_${epNo}` : undefined,
        qa: 49.0,
        dur: 68.5,
      };
    }),
  };
});

const liveFloorIngestRes = await callApi(
  "POST",
  "/api/ingest/autocast/live-floor",
  {
    schema: "opl.autocast.dashboard_snapshot.v3",
    schema_version: "3.2.0",
    generated_at: nowIso,
    window_min: 60,
    invariants_ok: true,
    health: {
      state: "operational",
      headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
      headline_en: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
      subheadline: "守恒恒等 41/48 已对齐 · 待制作 0 · 平台待同步 7 · 隔离 0",
      subheadline_en: "Conserved 41/48 aligned · Vault pending 0 · Live pending 7 · Quarantined 0",
      reasons: [],
    },
    alerts: [],
    conservation_check: {
      total_active: 48,
      aligned_count: 41,
      vault_pending_count: 0,
      live_pending_count: 7,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 48,
      zero_duplicate_active_leases: true,
      ok: true,
    },
    queue_depth: {
      vault_pending: 0,
      live_pending: 7,
      active_leases: 1,
      quarantined: 0,
    },
    accounts: {
      "acct-alpha": {
        account_id: "acct-alpha",
        display_name: "科学剧场 Alpha",
        display_name_en: "Science Theatre Alpha",
        total_active: 32,
        aligned_count: 28,
        vault_pending_count: 0,
        live_pending_count: 4,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 28,
          swap_video: 1,
          publish_new: 3,
        },
        by_platform: {
          xiaohongshu: {
            total_active: 24,
            aligned_count: 21,
            vault_pending_count: 0,
            live_pending_count: 3,
            publish_new_count: 2,
            swap_count: 1,
            quarantined_count: 0,
            blocked_compliance_count: 0,
          },
          bilibili: {
            total_active: 8,
            aligned_count: 7,
            vault_pending_count: 0,
            live_pending_count: 1,
            publish_new_count: 1,
            swap_count: 0,
            quarantined_count: 0,
            blocked_compliance_count: 0,
          },
        },
      },
      "acct-beta": {
        account_id: "acct-beta",
        display_name: "人文图谱 Beta",
        display_name_en: "Humanities Atlas Beta",
        total_active: 16,
        aligned_count: 13,
        vault_pending_count: 0,
        live_pending_count: 3,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 13,
          publish_new: 3,
        },
      },
    },
    throughput: {
      window_min: 60,
      committed_stages: 18,
      published_acks: 24,
      ep_per_hour: 42.0,
      by_action: {
        build_audio: { committed: 4, failed: 0, published_ack: 0, avg_duration_ms: 12400 },
        build_srt: { committed: 8, failed: 0, published_ack: 0, avg_duration_ms: 1800 },
        build_video: { committed: 6, failed: 0, published_ack: 0, avg_duration_ms: 35200 },
        swap_video: { committed: 0, failed: 0, published_ack: 24, avg_duration_ms: 21500 },
      },
    },
    vault: {
      vault_id: "demo-vault",
      vault_mounted: true,
      total_vault_gib: 164.8,
      total_tib: 44.0,
      free_tib: 26.4,
    },
    nodes: [
      {
        node_id: "WS-M5",
        role: "state-hub+reconciler+render-worker",
        capabilities: ["state_hub", "render", "tts"],
        status: "online",
        last_seen_at: nowIso,
        mem_used_gib: 38.0,
        slots: {
          render_ok: true,
          render_busy: 2,
          render_total: 4,
          tts_ok: true,
          tts_busy: 1,
          tts_total: 2,
          cpu_load1: 3.8,
          mem_total_gib: 64.0,
          gpu_util_pct: 46,
          host_disk_free_gib: 1180,
          host_disk_used_pct: 42.4,
        },
      },
      {
        node_id: "WS-4090",
        role: "tts-worker+render-worker",
        capabilities: ["render", "tts"],
        status: "online",
        last_seen_at: nowIso,
        gpu_temp_c: 66,
        mem_used_gib: 72.0,
        slots: {
          render_ok: true,
          render_busy: 2,
          render_total: 4,
          tts_ok: true,
          tts_busy: 0,
          tts_total: 2,
          cpu_load1: 12.4,
          mem_total_gib: 128.0,
          gpu_util_pct: 82,
          vram_used_mib: 19456,
          vram_total_mib: 24576,
          host_disk_free_gib: 2340,
          host_disk_used_pct: 42.9,
        },
      },
      {
        node_id: "PUB-01",
        role: "publisher",
        capabilities: ["publisher"],
        status: "online",
        last_seen_at: nowIso,
        slots: {
          publish_profiles: 2,
          publish_busy: 1,
          outbox_pending: 0,
          disk_free_gib: 420,
          disk_used_pct: 38.0,
          active_tasks: [
            {
              account_id: "acct-alpha",
              series_id: "series-01",
              episode_title: "第 8 集 · 示例科普章节 1-8",
              action_kind: "swap_video",
              started_at: nowIso,
              busy: true,
            },
          ],
        },
      },
    ],
    edition_telemetry: {
      schema: "opl.production_edition_telemetry.v1",
      generatedAt: nowIso,
      targetEdition: "2.4",
      targetEditionCode: "Std 2.4",
      headTargetEdition: "2.6",
      headTargetEditionCode: "Std 2.6",
      totalAnimations: 48,
      vaultAtTargetCount: 48,
      vaultBelowTargetCount: 0,
      vaultAtTargetPct: 100,
      vaultAtHeadCount: 46,
      vaultBelowHeadCount: 2,
      vaultAtHeadPct: 95.8,
      vaultByEdition: { "2.6": 46, "2.4": 2 },
      subEngineUpgradePlanCounts: {
        no_op: 41,
        publish_swap_only: 5,
        subtitle_and_film_only: 2,
      },
      subEngines: {
        asset_engine: {
          engineId: "asset_engine",
          labelZh: "剪纸视觉资产引擎",
          labelEn: "Papercut Asset Engine",
          latestSemver: "2.1.0",
          latestSemverLabel: "v2.1.0",
          upgradeCostAction: "stage_and_film_only",
          totalCount: 48,
          readyCount: 48,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.1.0": 48 },
        },
        stage_engine: {
          engineId: "stage_engine",
          labelZh: "舞台动画与运镜引擎",
          labelEn: "2.5D Stage & Camera Engine",
          latestSemver: "2.7.0",
          latestSemverLabel: "v2.7.0",
          upgradeCostAction: "stage_and_film_only",
          totalCount: 48,
          readyCount: 48,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.7.0": 48 },
        },
        voice_engine: {
          engineId: "voice_engine",
          labelZh: "配音与韵律母带引擎",
          labelEn: "Voice & Prosody Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "revoice_and_render",
          totalCount: 48,
          readyCount: 48,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 48 },
        },
        subtitle_engine: {
          engineId: "subtitle_engine",
          labelZh: "字幕对齐与多语排版引擎",
          labelEn: "Subtitle & Layout Engine",
          latestSemver: "2.6.0",
          latestSemverLabel: "v2.6.0",
          upgradeCostAction: "subtitle_and_film_only",
          totalCount: 48,
          readyCount: 46,
          laggingCount: 2,
          readyPct: 95.8,
          bySemver: { "2.6.0": 46, "2.4.0": 2 },
        },
        qa_engine: {
          engineId: "qa_engine",
          labelZh: "质控与平台合规引擎",
          labelEn: "Motion QA & Compliance Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "metadata_or_qa_only",
          totalCount: 48,
          readyCount: 48,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 48 },
        },
        package_engine: {
          engineId: "package_engine",
          labelZh: "封面与交付封装引擎",
          labelEn: "Poster & Packaging Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "cover_only",
          totalCount: 48,
          readyCount: 48,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 48 },
        },
      },
      accounts: {},
    },
    overview: {
      matrix_meta: {
        matrix_id: "demo-matrix",
        registered_engines: ["opl-autocast"],
        workshops: [
          { workshop_id: "WS-01", name: "主力制作车间", name_en: "Primary Workshop", account_ids: ["acct-alpha"], engines: ["opl-autocast"] },
          { workshop_id: "WS-02", name: "协同制作车间", name_en: "Secondary Workshop", account_ids: ["acct-beta"], engines: ["opl-autocast"] },
        ],
        publish_stations: [
          { station_id: "PUB-01", name: "一号发布台", name_en: "Dispatch #1", account_ids: ["acct-alpha"], role: "primary_unified" },
          { station_id: "PUB-02", name: "二号发布台", name_en: "Dispatch #2", account_ids: ["acct-beta"], role: "secondary" },
        ],
      },
      accounts_meta: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "科学剧场 Alpha",
          display_name_en: "Science Theatre Alpha",
          status: "active",
          workshop_id: "WS-01",
          publish_station_id: "PUB-01",
          primary_platform: "xiaohongshu",
          secondary_platforms: ["bilibili"],
          vault_gib: 112.4,
          metrics: {
            total_views: 11_160_000,
            total_collects: 205_200,
            total_likes: 237_600,
            total_comments: 3_100,
            total_shares: 12_400,
            total_rise_fans: 1_530,
            account_inventory_total: 29,
          },
        },
        "acct-beta": {
          account_id: "acct-beta",
          display_name: "人文图谱 Beta",
          display_name_en: "Humanities Atlas Beta",
          status: "active",
          workshop_id: "WS-02",
          publish_station_id: "PUB-02",
          primary_platform: "xiaohongshu",
          secondary_platforms: [],
          vault_gib: 52.4,
          metrics: {
            total_views: 1_860_000,
            total_collects: 34_200,
            total_likes: 39_600,
            total_comments: 540,
            total_shares: 2_100,
            total_rise_fans: 255,
            account_inventory_total: 13,
          },
        },
      },
      series: v3SeriesFixtures,
      top_episodes: [
        {
          account_id: "acct-alpha",
          series_display_name: "专题 01 · 复杂系统与空间尺度演化图谱深度解析",
          title: "第 1 集 · 示例科普章节 1-1",
          views: 920_000,
          collects: 18_400,
          likes: 21_000,
          rise_fans: 240,
          avg_view_time_sec: 48.6,
        },
        {
          account_id: "acct-beta",
          series_display_name: "专题 05 · 复杂系统与空间尺度演化图谱深度解析",
          title: "第 2 集 · 示例科普章节 5-2",
          views: 410_000,
          collects: 9_100,
          likes: 11_200,
          rise_fans: 115,
          avg_view_time_sec: 45.2,
        },
      ],
      metrics_refreshed_at: nowIso,
    },
  },
  { Authorization: `Bearer ${tenantToken}` },
);
if (liveFloorIngestRes.status !== 200) {
  throw new Error(`Failed to seed V3 live-floor snapshot (${liveFloorIngestRes.status}): ${liveFloorIngestRes.txt}`);
}

await callApi("POST", "/api/spaces", {
  slug: "demo-compute",
  name: "多节点协同计算集群",
  description: "GPU 与 Slurm 统一调度实时监控空间",
  visibilityMode: "members_only",
  viewerDomains: ["example.org"],
  hideIpForViewers: false,
  adminEmails: ["owner@example.org"],
  viewerEmails: [],
});
await callApi("POST", "/api/spaces/demo-compute/demo-snapshot", {});

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const bodyBuf = Buffer.concat(chunks);
    const port = server.address().port;
    const fullUrl = `${schemeHttp}${loopHost}:${port}${req.url || "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else if (typeof v === "string") headers.set(k, v);
    }
    const webReq = new Request(fullUrl, {
      method: req.method || "GET",
      headers,
      ...(bodyBuf.length > 0 && req.method !== "GET" && req.method !== "HEAD" ? { body: bodyBuf } : {}),
    });
    const localEnv = { ...env, APP_ORIGIN: `${schemeHttp}${loopHost}:${port}` };
    const webRes = await handleHttpRequest(webReq, localEnv);
    const outHeaders = {};
    webRes.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res.writeHead(webRes.status, outHeaders);
    const ab = await webRes.arrayBuffer();
    res.end(Buffer.from(ab));
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(err?.stack || err));
  }
});

await new Promise((resolve) => server.listen(0, loopHost, resolve));
const port = server.address().port;
const baseUrl = `${schemeHttp}${loopHost}:${port}`;

const executablePath = resolveBrowserExecutable();
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
});

const CARD_GRID_SELECTORS = [
  ".kpi-card",
  ".ac-kpi-card",
  ".ac-account-card",
  ".ac-lane-card",
  ".ac-bay-card",
  ".ac-series-card",
  ".ac-lf-work-card",
  ".ac-lf-v3-acct-card",
  ".ac-lf-stage-card",
  ".ac-lf-subengine-card",
  ".rail-cell",
  ".fleet-host-card",
  ".cluster-service-card",
  ".storage-pool-card",
  ".alerts-kpi-card",
  ".bind-panel",
];

const BAR_BUTTON_SELECTORS = [
  ["topbar-nav", ".topbar-nav > .nav-link, .topbar-nav > .nav-dropdown > .nav-link"],
  ["topbar-controls", ".topbar-controls > .icon-btn, .topbar-controls .auth-controls > .btn, .topbar-controls .account-trigger"],
  ["mode-tabs", ".ac-mode-tabs > .ac-mode-tab"],
  ["segmented", ".segmented > .seg-btn"],
  ["inv-filters", ".inv-filters > button"],
  ["alerts-filters", ".alerts-filter-pills > button"],
];

async function auditPageGeometry(page) {
  return await page.evaluate(
    ({ cardSelectors, barSelectors }) => {
      const round = (n) => Math.round(n * 100) / 100;
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return {
          top: round(r.top + window.scrollY),
          bottom: round(r.bottom + window.scrollY),
          left: round(r.left + window.scrollX),
          width: round(r.width),
          height: round(r.height),
        };
      };

      const horizontalOverflows = [];
      document.querySelectorAll("*").forEach((el) => {
        if (!(el instanceof HTMLElement)) return;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        if (
          el.scrollWidth > el.clientWidth + 2 &&
          cs.overflowX !== "auto" &&
          cs.overflowX !== "scroll" &&
          cs.overflowX !== "hidden"
        ) {
          horizontalOverflows.push({
            tag: el.tagName.toLowerCase(),
            cls: el.className,
            clientWidth: el.clientWidth,
            scrollWidth: el.scrollWidth,
            text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60),
          });
        }
      });

      const topbarEl = document.querySelector(".topbar");
      let topbarRowCount = 1;
      if (topbarEl instanceof HTMLElement) {
        const kids = [...topbarEl.children].filter(
          (el) => el instanceof HTMLElement && !el.hidden && el.getBoundingClientRect().width > 0,
        );
        const rowCenters = [];
        for (const k of kids) {
          const r = rectOf(k);
          const cy = r.top + r.height / 2;
          if (!rowCenters.some((c) => Math.abs(c - cy) < 16)) rowCenters.push(cy);
        }
        topbarRowCount = Math.max(1, rowCenters.length);
      }

      const cardGrids = {};
      for (const sel of cardSelectors) {
        const els = [...document.querySelectorAll(sel)].filter(
          (el) => el instanceof HTMLElement && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
        );
        if (els.length < 2) continue;
        const byParent = new Map();
        for (const el of els) {
          const p = el.parentElement;
          if (!byParent.has(p)) byParent.set(p, []);
          byParent.get(p).push(el);
        }
        const rowsReport = [];
        for (const [, siblings] of byParent.entries()) {
          const rowGroups = [];
          for (const card of siblings) {
            const r = rectOf(card);
            const hit = rowGroups.find((g) => Math.abs(g.top - r.top) < 4);
            if (hit) hit.cards.push({ card, r });
            else rowGroups.push({ top: r.top, cards: [{ card, r }] });
          }
          for (const g of rowGroups) {
            if (g.cards.length < 2) continue;
            const heights = g.cards.map((x) => x.r.height);
            const heightDelta = round(Math.max(...heights) - Math.min(...heights));
            const childCounts = g.cards.map((x) => x.card.children.length);
            const minKids = Math.min(...childCounts);
            const slotTopDeltas = [];
            for (let i = 0; i < minKids; i++) {
              const tops = g.cards.map((x) => rectOf(x.card.children[i]).top);
              slotTopDeltas.push(round(Math.max(...tops) - Math.min(...tops)));
            }
            const lastFootTops = g.cards.map((x) => {
              const last = x.card.children[x.card.children.length - 1];
              return last ? rectOf(last).top : x.r.bottom;
            });
            const lastFootTopDelta = round(Math.max(...lastFootTops) - Math.min(...lastFootTops));
            rowsReport.push({
              count: g.cards.length,
              heightDelta,
              childCounts,
              slotTopDeltas,
              lastFootTopDelta,
            });
          }
        }
        if (rowsReport.length > 0) cardGrids[sel] = rowsReport;
      }

      const barHeights = {};
      for (const [name, sel] of barSelectors) {
        const btns = [...document.querySelectorAll(sel)].filter(
          (el) => el instanceof HTMLElement && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
        );
        if (btns.length < 2) continue;
        const rows = [];
        for (const b of btns) {
          const r = rectOf(b);
          const cy = r.top + r.height / 2;
          const hit = rows.find((row) => Math.abs(row.cy - cy) < 10);
          if (hit) hit.items.push({ b, r, cy });
          else rows.push({ cy, items: [{ b, r, cy }] });
        }
        const issues = [];
        for (const row of rows) {
          if (row.items.length < 2) continue;
          const hs = row.items.map((x) => x.r.height);
          const cys = row.items.map((x) => x.cy);
          const hDelta = round(Math.max(...hs) - Math.min(...hs));
          const cyDelta = round(Math.max(...cys) - Math.min(...cys));
          if (hDelta > 1 || cyDelta > 1) {
            issues.push({
              hDelta,
              cyDelta,
              items: row.items.map((x) => ({
                cls: x.b.className,
                h: x.r.height,
                text: (x.b.textContent || "").trim().replace(/\s+/g, " ").slice(0, 28),
              })),
            });
          }
        }
        if (issues.length > 0) barHeights[name] = issues;
      }

      return {
        docScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        topbarRowCount,
        horizontalOverflows,
        cardGrids,
        barHeights,
      };
    },
    { cardSelectors: CARD_GRID_SELECTORS, barSelectors: BAR_BUTTON_SELECTORS },
  );
}

const ROUTES = [
  { id: "status", path: "/", waitSel: ".kpi-grid, .region-card" },
  { id: "autocast-overview", path: "/autocast", waitSel: ".ac-funnel-grid" },
  { id: "autocast-factory", path: "/autocast?view=factory", waitSel: ".ac-lf-workloads-grid" },
  { id: "home-infra", path: "/home-infra", waitSel: "#app-root section" },
  { id: "fleet", path: "/fleet", waitSel: ".fleet-monitor-grid" },
  { id: "alerts", path: "/alerts", waitSel: ".alerts-kpi-grid" },
  { id: "shared-space", path: "/spaces/demo-compute", waitSel: "#app-root section" },
  { id: "new-space", path: "/spaces/new", waitSel: "form" },
];

const VIEWPORTS = [
  { id: "1440-light", w: 1440, h: 960, theme: "light", lang: "zh-CN" },
  { id: "1440-dark", w: 1440, h: 960, theme: "dark", lang: "zh-CN" },
  { id: "1440-en", w: 1440, h: 960, theme: "light", lang: "en" },
  { id: "820-tablet", w: 820, h: 960, theme: "light", lang: "zh-CN" },
  { id: "390-mobile", w: 390, h: 844, theme: "light", lang: "zh-CN" },
  { id: "320-narrow", w: 320, h: 760, theme: "light", lang: "zh-CN" },
];

const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
await ctx.addCookies([{ name: adminSession.name, value: adminSession.value, domain: loopHost, path: "/" }]);
// Expand all factory deck cards before app boot so sub-engine and queue cards are audited too
await ctx.addInitScript(() => {
  try {
    localStorage.setItem("opl-autocast-factory-collapsed-v3", "[]");
  } catch {}
});

const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const fullReport = {};

for (const route of ROUTES) {
  fullReport[route.id] = {};
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await ctx.addCookies([
      { name: "opl_lang", value: vp.lang, domain: loopHost, path: "/" },
      { name: "opl_theme", value: vp.theme, domain: loopHost, path: "/" },
    ]);
    await page.goto(`${baseUrl}${route.path}`, { waitUntil: "domcontentloaded" });
    await page.evaluate(
      ({ theme, lang }) => {
        localStorage.setItem("opl-theme", theme);
        localStorage.setItem("opl-lang", lang);
        document.documentElement.dataset.theme = theme;
        document.documentElement.lang = lang;
      },
      { theme: vp.theme, lang: vp.lang },
    );
    await page.waitForSelector(route.waitSel, { timeout: 10000 });
    await page.waitForTimeout(180);

    if (shotDir && (vp.id === "1440-light" || vp.id === "1440-dark" || vp.id === "390-mobile")) {
      await page.screenshot({
        path: path.join(shotDir, `${route.id}--${vp.id}.png`),
        fullPage: route.id !== "autocast-overview" && route.id !== "autocast-factory",
      });
    }

    fullReport[route.id][vp.id] = await auditPageGeometry(page);
  }
}

const findings = {
  scenariosAudited: ROUTES.length * VIEWPORTS.length,
  pageErrors,
  topbarWraps: [],
  overflows: [],
  cardDrifts: [],
  barHeightMismatches: [],
};

for (const [routeId, byVp] of Object.entries(fullReport)) {
  for (const [vpId, g] of Object.entries(byVp)) {
    if (vpId.startsWith("1440") && g.topbarRowCount > 1) {
      findings.topbarWraps.push({ routeId, vpId, topbarRowCount: g.topbarRowCount });
    }
    if (g.docScrollWidth > g.viewportWidth + 1 || g.horizontalOverflows.length > 0) {
      findings.overflows.push({
        routeId,
        vpId,
        docScrollWidth: g.docScrollWidth,
        viewportWidth: g.viewportWidth,
        items: g.horizontalOverflows,
      });
    }
    if (vpId.startsWith("1440") || vpId === "820-tablet") {
      for (const [sel, rows] of Object.entries(g.cardGrids)) {
        for (const [rIdx, r] of rows.entries()) {
          const maxSlotDelta = Math.max(0, ...r.slotTopDeltas);
          const childSet = new Set(r.childCounts);
          if (r.heightDelta > 1 || maxSlotDelta > 1 || r.lastFootTopDelta > 1 || childSet.size > 1) {
            findings.cardDrifts.push({
              routeId,
              vpId,
              sel,
              row: rIdx,
              heightDelta: r.heightDelta,
              childCounts: r.childCounts,
              slotTopDeltas: r.slotTopDeltas,
              lastFootTopDelta: r.lastFootTopDelta,
            });
          }
        }
      }
    }
    for (const [barName, issues] of Object.entries(barHeightsEntries(g.barHeights))) {
      findings.barHeightMismatches.push({ routeId, vpId, barName, issues });
    }
  }
}

function barHeightsEntries(obj) {
  return obj || {};
}

if (reportPath) {
  fs.writeFileSync(reportPath, JSON.stringify({ findings, fullReport }, null, 2));
}

await browser.close();
server.close();

const hasFailure =
  findings.pageErrors.length > 0 ||
  findings.topbarWraps.length > 0 ||
  findings.overflows.length > 0 ||
  findings.cardDrifts.length > 0 ||
  findings.barHeightMismatches.length > 0;

if (hasFailure) {
  console.error("UI browser pixel geometry gate FAILED:", JSON.stringify(findings, null, 2));
  process.exit(1);
}

console.log(
  JSON.stringify({
    ok: true,
    scenariosAudited: findings.scenariosAudited,
    pageErrors: 0,
    topbarWraps: 0,
    overflows: 0,
    cardDrifts: 0,
    barHeightMismatches: 0,
  }),
);
