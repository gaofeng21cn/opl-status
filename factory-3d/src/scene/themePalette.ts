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
 * Porcelain Light — 对齐 status 主站瓷白中性风格（纯净明亮，去米黄偏色）
 */
export const DAY_THEME: SceneThemePalette = {
  mode: 'day',
  bg: '#f5f6f8',
  fogColor: '#f5f6f8',
  ambientColor: '#ffffff',
  ambientIntensity: 0.78,
  hemiSky: '#f8fafc',
  hemiGround: '#e2e6ec',
  hemiIntensity: 0.82,
  keyLightColor: '#fffdfb',
  keyLightIntensity: 1.5,
  rimLightColor: '#d9e8fa',
  rimLightIntensity: 0.56,
  woodFrame: '#8e735c',
  woodBaseDark: '#6b5340',
  brassTrim: '#cbb486',
  preprodFloor: '#efede8',
  productionFloor: '#e7ebf0',
  floorDivider: '#cbd2dc',
  wallColor: '#fcfcfd',
  wallTrim: '#ced4de',
  windowGlass: '#dbeafe',
  windowGlow: '#f0f7ff',
  stationPlinth: '#f4f5f7',
  stationTop: '#ffffff',
  beltBase: '#4b5563',
  beltChevron: '#9ca8b8',
  beltRail: '#b4bcc8',
  deskWood: '#b39070',
  paperCream: '#ffffff',
  screenBg: '#1e293b',
  screenActive: '#38bdf8',
  plaqueBg: '#ffffff',
  plaqueBorder: '#d1d5db',
  plaqueText: '#171717',
  plaqueSubText: '#52525b',
  deskLampEmissive: '#ffd58a',
  deskLampIntensity: 0.52,
  shadowOpacity: 0.22,
};

/**
 * Obsidian Dark — 对齐 status 主站深邃黑曜石风格 + 暖黄活跃工位灯池
 */
export const NIGHT_THEME: SceneThemePalette = {
  mode: 'night',
  bg: '#0c0d10',
  fogColor: '#0c0d10',
  ambientColor: '#a6b8d6',
  ambientIntensity: 0.74,
  hemiSky: '#53688f',
  hemiGround: '#3d3028',
  hemiIntensity: 0.78,
  keyLightColor: '#dde7f8',
  keyLightIntensity: 1.02,
  rimLightColor: '#ffcb8a',
  rimLightIntensity: 0.65,
  woodFrame: '#3f2f25',
  woodBaseDark: '#261d17',
  brassTrim: '#c29e5c',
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
  beltChevron: '#6f8ea8',
  beltRail: '#655c4d',
  deskWood: '#6a4e3a',
  paperCream: '#eef0f4',
  screenBg: '#0f1623',
  screenActive: '#38bdf8',
  plaqueBg: '#1b202b',
  plaqueBorder: '#525b6e',
  plaqueText: '#f3f4f6',
  plaqueSubText: '#aeb6c6',
  deskLampEmissive: '#ffbe66',
  deskLampIntensity: 2.35,
  shadowOpacity: 0.45,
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
