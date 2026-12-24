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
 * Nordic-Ash & Porcelain Craft-Broadcast Studio (Day) —
 * 统一前后区色温：低饱和浅白蜡木 + 缎面暖瓷白 + 阳极氧化石墨灰 + 拉丝钛银，
 * 把高饱和视觉焦点纯粹留给五层剪纸戏台、流转胶囊与语义遥测光束。
 */
export const DAY_THEME: SceneThemePalette = {
  mode: 'day',
  bg: '#edf0f5',
  fogColor: '#edf0f5',
  ambientColor: '#ffffff',
  ambientIntensity: 0.64,
  hemiSky: '#f8fafc',
  hemiGround: '#dce2ec',
  hemiIntensity: 0.74,
  keyLightColor: '#fffcf5',
  keyLightIntensity: 1.46,
  rimLightColor: '#d8e6f8',
  rimLightIntensity: 0.54,
  woodFrame: '#cbc5bb',
  woodBaseDark: '#2b323d',
  brassTrim: '#b8bec8',
  preprodFloor: '#eceef2',
  productionFloor: '#e3e8f0',
  floorDivider: '#c5cdd8',
  wallColor: '#f6f8fb',
  wallTrim: '#cfd6e0',
  windowGlass: '#d8e8fb',
  windowGlow: '#fff9eb',
  stationPlinth: '#e5eaf1',
  stationTop: '#f6f8fb',
  beltBase: '#2d3542',
  beltChevron: '#9aa6b8',
  beltRail: '#cad1dc',
  deskWood: '#d2cbc0',
  paperCream: '#fcfbf8',
  screenBg: '#161f2c',
  screenActive: '#38bdf8',
  plaqueBg: '#ffffff',
  plaqueBorder: '#c2cad6',
  plaqueText: '#161b22',
  plaqueSubText: '#525d6d',
  deskLampEmissive: '#ffd58a',
  deskLampIntensity: 0.55,
  shadowOpacity: 0.28,
};

/**
 * Obsidian Broadcast Studio (Night) — 深邃石墨黑曜石夜景 + 钛银导轨与活跃工位暖光池
 */
export const NIGHT_THEME: SceneThemePalette = {
  mode: 'night',
  bg: '#0c0e13',
  fogColor: '#0c0e13',
  ambientColor: '#a8bad8',
  ambientIntensity: 0.72,
  hemiSky: '#566c94',
  hemiGround: '#232833',
  hemiIntensity: 0.78,
  keyLightColor: '#e2ebf8',
  keyLightIntensity: 1.06,
  rimLightColor: '#ffd29a',
  rimLightIntensity: 0.66,
  woodFrame: '#323946',
  woodBaseDark: '#171b22',
  brassTrim: '#9aa3b2',
  preprodFloor: '#1f242e',
  productionFloor: '#181d26',
  floorDivider: '#384150',
  wallColor: '#212733',
  wallTrim: '#3c4554',
  windowGlass: '#1e314d',
  windowGlow: '#3b6296',
  stationPlinth: '#242a36',
  stationTop: '#2e3645',
  beltBase: '#1a202b',
  beltChevron: '#7898b5',
  beltRail: '#535d6e',
  deskWood: '#4a505c',
  paperCream: '#eef1f6',
  screenBg: '#0e1520',
  screenActive: '#38bdf8',
  plaqueBg: '#1b202b',
  plaqueBorder: '#556072',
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
