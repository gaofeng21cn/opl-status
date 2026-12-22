import type { StageStatus, ThemeMode } from '../data/types.ts';

export interface SceneThemePalette {
  mode: ThemeMode;
  bg: string;
  fogColor: string;
  ambientColor: string;
  ambientIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  keyLightColor: string;
  keyLightIntensity: number;
  rimLightColor: string;
  rimLightIntensity: number;
  woodFrame: string;
  woodBaseDark: string;
  brassTrim: string;
  preprodFloor: string;
  productionFloor: string;
  floorDivider: string;
  wallColor: string;
  wallTrim: string;
  windowGlass: string;
  windowGlow: string;
  stationPlinth: string;
  stationTop: string;
  beltBase: string;
  beltChevron: string;
  beltRail: string;
  deskWood: string;
  paperCream: string;
  screenBg: string;
  screenActive: string;
  plaqueBg: string;
  plaqueBorder: string;
  plaqueText: string;
  plaqueSubText: string;
  deskLampEmissive: string;
  deskLampIntensity: number;
  shadowOpacity: number;
}

/**
 * Porcelain Craft Light — 明亮通透且保留微缩木作与台面的立体明暗层次（杜绝过曝死白）
 */
export const DAY_THEME: SceneThemePalette = {
  mode: 'day',
  bg: '#eef1f5',
  fogColor: '#eef1f5',
  ambientColor: '#ffffff',
  ambientIntensity: 0.62,
  hemiSky: '#f8fafc',
  hemiGround: '#d8dee8',
  hemiIntensity: 0.72,
  keyLightColor: '#fff8ed',
  keyLightIntensity: 1.42,
  rimLightColor: '#cfe2fa',
  rimLightIntensity: 0.52,
  woodFrame: '#886b52',
  woodBaseDark: '#634b38',
  brassTrim: '#c7a96b',
  preprodFloor: '#e7dfd2',
  productionFloor: '#dde3ec',
  floorDivider: '#bcc6d4',
  wallColor: '#f7f8fa',
  wallTrim: '#c3cbd6',
  windowGlass: '#cfe4ff',
  windowGlow: '#fff4d6',
  stationPlinth: '#e4e8ef',
  stationTop: '#f6f7f9',
  beltBase: '#374151',
  beltChevron: '#9ca8b8',
  beltRail: '#9aa4b4',
  deskWood: '#ae8966',
  paperCream: '#fffdf8',
  screenBg: '#1e293b',
  screenActive: '#38bdf8',
  plaqueBg: '#ffffff',
  plaqueBorder: '#b8c1cc',
  plaqueText: '#171717',
  plaqueSubText: '#4b5563',
  deskLampEmissive: '#ffd58a',
  deskLampIntensity: 0.55,
  shadowOpacity: 0.28,
};

/**
 * Obsidian Dark — 深邃黑曜石夜景 + 暖黄活跃工位灯池
 */
export const NIGHT_THEME: SceneThemePalette = {
  mode: 'night',
  bg: '#0c0d10',
  fogColor: '#0c0d10',
  ambientColor: '#a6b8d6',
  ambientIntensity: 0.72,
  hemiSky: '#53688f',
  hemiGround: '#3d3028',
  hemiIntensity: 0.78,
  keyLightColor: '#dde7f8',
  keyLightIntensity: 1.04,
  rimLightColor: '#ffcb8a',
  rimLightIntensity: 0.68,
  woodFrame: '#3f2f25',
  woodBaseDark: '#261d17',
  brassTrim: '#c8a35f',
  preprodFloor: '#2a2422',
  productionFloor: '#181c24',
  floorDivider: '#3c4352',
  wallColor: '#212632',
  wallTrim: '#4b433c',
  windowGlass: '#1e314d',
  windowGlow: '#3b6296',
  stationPlinth: '#262c38',
  stationTop: '#313949',
  beltBase: '#1b212c',
  beltChevron: '#7898b5',
  beltRail: '#655c4d',
  deskWood: '#6a4e3a',
  paperCream: '#eef0f4',
  screenBg: '#0f1623',
  screenActive: '#38bdf8',
  plaqueBg: '#1b202b',
  plaqueBorder: '#5a6478',
  plaqueText: '#f3f4f6',
  plaqueSubText: '#aeb6c6',
  deskLampEmissive: '#ffbe66',
  deskLampIntensity: 2.35,
  shadowOpacity: 0.46,
};

export function getThemePalette(mode: ThemeMode): SceneThemePalette {
  return mode === 'night' ? NIGHT_THEME : DAY_THEME;
}

export const STATUS_COLORS: Record<StageStatus, { main: string; glow: string; label: string }> = {
  active: { main: '#10b981', glow: '#34d399', label: '运行中' },
  idle: { main: '#64748b', glow: '#7ea3c4', label: '待命' },
  busy: { main: '#f59e0b', glow: '#fbbf24', label: '高负载' },
  error: { main: '#ef4444', glow: '#f87171', label: '异常' },
};
