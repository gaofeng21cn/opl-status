import { tr } from "../shared/i18n.ts";

export type AutoCastViewGroup = "data" | "spatial";

export interface AutoCastViewPluginDescriptor {
  id: string;
  queryValue: string;
  group?: AutoCastViewGroup;
  labelZh?: string;
  labelEn?: string;
  badgeZh?: string;
  badgeEn?: string;
  hintZh?: string;
  hintEn?: string;
  getLabel?: () => string;
  getBadge?: () => string;
  getHint?: () => string;
  kind: "native" | "iframe";
  entry?: string;
  aliases?: string[];
  order?: number;
  enabled?: boolean;
}

export function resolvePluginLabel(pl: AutoCastViewPluginDescriptor): string {
  return pl.getLabel ? pl.getLabel() : tr(pl.labelZh ?? pl.id, pl.labelEn ?? pl.labelZh ?? pl.id);
}

export function resolvePluginBadge(pl: AutoCastViewPluginDescriptor): string {
  if (pl.getBadge) return pl.getBadge();
  if (pl.badgeZh !== undefined || pl.badgeEn !== undefined) {
    return tr(pl.badgeZh ?? "", pl.badgeEn ?? pl.badgeZh ?? "");
  }
  return "";
}

export function resolvePluginHint(pl: AutoCastViewPluginDescriptor): string {
  return pl.getHint ? pl.getHint() : tr(pl.hintZh ?? "", pl.hintEn ?? pl.hintZh ?? "");
}

const DEFAULT_AUTOCAST_VIEW_PLUGINS: AutoCastViewPluginDescriptor[] = [
  {
    id: "overview",
    queryValue: "",
    group: "data",
    getLabel: () => tr("矩阵总览", "Overview"),
    getHint: () => tr("点击任一账号卡或主题域行可联动筛选", "Click any account card or topic domain row to filter"),
    kind: "native",
    aliases: ["summary", "panel"],
    order: 10,
    enabled: true,
  },
  {
    id: "factory",
    queryValue: "factory",
    group: "data",
    getLabel: () => tr("实时产线", "Live Pipeline"),
    getHint: () => tr("点击任一任务卡、制作环节或工作站可联动筛选", "Click any task card, step, or workstation to filter"),
    kind: "native",
    aliases: ["live", "board"],
    order: 20,
    enabled: true,
  },
  {
    id: "pixel",
    queryValue: "pixel",
    group: "spatial",
    getLabel: () => tr("像素车间", "Pixel Floor"),
    getHint: () => tr("等轴测像素微缩车间，点击工位或角色查看实时状态", "Isometric pixel floor; click any station or character to inspect live status"),
    kind: "iframe",
    entry: "/autocast/pixel/",
    aliases: ["2.5d", "iso"],
    order: 30,
    enabled: true,
  },
  {
    id: "workshop3d",
    queryValue: "3d",
    group: "spatial",
    getLabel: () => tr("3D 沙盘", "3D Diorama"),
    getHint: () => tr("拖拽旋转、滚轮缩放，点击任一工位可推近查看实时详情", "Drag to orbit, scroll to zoom, click any station to inspect"),
    kind: "iframe",
    entry: "/autocast/3d/",
    aliases: ["3d", "sandbox", "diorama"],
    order: 40,
    enabled: true,
  },
];

const runtimePlugins = new Map<string, AutoCastViewPluginDescriptor>();

function norm(raw?: string | null): string {
  return String(raw || "").trim().toLowerCase();
}

function isSafeEntry(entry?: string): boolean {
  const s = String(entry || "").trim();
  if (!s) return false;
  if (s.startsWith("/") && !s.startsWith("//")) return true;
  if (s.startsWith("https://") || s.startsWith("http://")) return true;
  return false;
}

export function listAutoCastViewPlugins(): AutoCastViewPluginDescriptor[] {
  const merged = new Map<string, AutoCastViewPluginDescriptor>();
  for (const base of DEFAULT_AUTOCAST_VIEW_PLUGINS) {
    merged.set(base.id, { ...base, aliases: [...(base.aliases ?? [])] });
  }
  for (const [id, rt] of runtimePlugins.entries()) {
    if (rt.kind === "iframe" && !isSafeEntry(rt.entry)) continue;
    merged.set(id, { ...rt, aliases: [...(rt.aliases ?? [])] });
  }
  return [...merged.values()]
    .filter((p) => p.enabled !== false)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

export function resolveAutoCastViewPlugin(idOrAlias?: string | null): AutoCastViewPluginDescriptor {
  const plugins = listAutoCastViewPlugins();
  const target = norm(idOrAlias);
  if (target) {
    const byId = plugins.find((p) => norm(p.id) === target || norm(p.queryValue) === target);
    if (byId) return byId;
    const byAlias = plugins.find((p) => (p.aliases ?? []).some((a) => norm(a) === target));
    if (byAlias) return byAlias;
  }
  return plugins[0]!;
}

export function installAutoCastViewRegistryGlobal(): void {
  if (typeof window === "undefined") return;
  (window as unknown as Record<string, unknown>).OplAutoCastViews = {
    protocol: "opl-autocast-view/v1",
    register(desc: AutoCastViewPluginDescriptor) {
      if (!desc || !desc.id) throw new Error("AutoCast view plugin requires a non-empty 'id'.");
      if (desc.kind === "iframe" && !isSafeEntry(desc.entry)) {
        throw new Error(`Unsafe or missing iframe entry for AutoCast view plugin '${desc.id}'.`);
      }
      const normalized: AutoCastViewPluginDescriptor = {
        ...desc,
        id: norm(desc.id),
        aliases: (desc.aliases ?? []).map(norm).filter(Boolean),
      };
      runtimePlugins.set(normalized.id, normalized);
      return normalized;
    },
    unregister(id: string) {
      return runtimePlugins.delete(norm(id));
    },
    list: () => listAutoCastViewPlugins(),
    resolve: (idOrAlias?: string | null) => resolveAutoCastViewPlugin(idOrAlias),
  };
}
