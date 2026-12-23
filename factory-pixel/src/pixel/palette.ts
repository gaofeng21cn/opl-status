export type SceneKind = 'hpc' | 'autocast';
export type PixelTheme = 'day' | 'night';

export interface Palette {
  outline: string;
  outlineWarm: string;
  bg: string;
  floorWoodA: string;
  floorWoodB: string;
  floorWoodSeam: string;
  floorTileA: string;
  floorTileB: string;
  floorTileSeam: string;
  corridorA: string;
  corridorB: string;
  lawnA: string;
  lawnB: string;
  lawnDot: string;
  wallTop: string;
  wallLeft: string;
  wallRight: string;
  wallTrim: string;
  windowSkyTop: string;
  windowSkyBot: string;
  windowFrame: string;
  plinthSideA: string;
  plinthSideB: string;
  metalLight: string;
  metalMid: string;
  metalDark: string;
  brassLight: string;
  brassMid: string;
  brassDark: string;
  woodLight: string;
  woodMid: string;
  woodDark: string;
  mint: string;
  mintGlow: string;
  sky: string;
  skyGlow: string;
  amber: string;
  amberGlow: string;
  coral: string;
  cream: string;
}

export const DAY_PALETTE: Palette = {
  outline: '#2d3748',
  outlineWarm: '#4b372c',
  bg: '#dce9f2',
  floorWoodA: '#f0dfbe',
  floorWoodB: '#e8d4ae',
  floorWoodSeam: '#d2bc93',
  floorTileA: '#f4f8fb',
  floorTileB: '#eaf1f7',
  floorTileSeam: '#d3dfea',
  corridorA: '#e2ebf2',
  corridorB: '#d6e2ec',
  lawnA: '#8fd1a0',
  lawnB: '#7dc590',
  lawnDot: '#a7e2b6',
  wallTop: '#ffffff',
  wallLeft: '#eef3f6',
  wallRight: '#dfeaf0',
  wallTrim: '#98bfa9',
  windowSkyTop: '#8fd3ff',
  windowSkyBot: '#dff3ff',
  windowFrame: '#6f9c88',
  plinthSideA: '#c9a67c',
  plinthSideB: '#ab8860',
  metalLight: '#f4f7fa',
  metalMid: '#d5dde6',
  metalDark: '#8b9ab0',
  brassLight: '#f8df8c',
  brassMid: '#dba94c',
  brassDark: '#9d7229',
  woodLight: '#cfa77c',
  woodMid: '#ae8356',
  woodDark: '#7a5634',
  mint: '#22c58b',
  mintGlow: '#6ee7b7',
  sky: '#2da4e8',
  skyGlow: '#7dd3fc',
  amber: '#f59e0b',
  amberGlow: '#fde68a',
  coral: '#f16c56',
  cream: '#fffdf7',
};

export const NIGHT_PALETTE: Palette = {
  outline: '#0d1424',
  outlineWarm: '#1d1822',
  bg: '#10182a',
  floorWoodA: '#43383a',
  floorWoodB: '#3a3032',
  floorWoodSeam: '#2c2427',
  floorTileA: '#243248',
  floorTileB: '#1f2b3f',
  floorTileSeam: '#182132',
  corridorA: '#1d283b',
  corridorB: '#182132',
  lawnA: '#2d5c4c',
  lawnB: '#264d40',
  lawnDot: '#3c7a64',
  wallTop: '#33425c',
  wallLeft: '#26334a',
  wallRight: '#1e283b',
  wallTrim: '#578578',
  windowSkyTop: '#16284c',
  windowSkyBot: '#294878',
  windowFrame: '#456b61',
  plinthSideA: '#3d3028',
  plinthSideB: '#29201a',
  metalLight: '#7689a3',
  metalMid: '#4c5e78',
  metalDark: '#2b374b',
  brassLight: '#ffd978',
  brassMid: '#d19b41',
  brassDark: '#825b1f',
  woodLight: '#856549',
  woodMid: '#634934',
  woodDark: '#423022',
  mint: '#34d399',
  mintGlow: '#a7f3d0',
  sky: '#38bdf8',
  skyGlow: '#bae6fd',
  amber: '#fbbf24',
  amberGlow: '#fef08a',
  coral: '#fb7185',
  cream: '#f1f5f9',
};

export const FACTION_COLORS = {
  coral: { main: '#ef6c57', light: '#ff9d8c', dark: '#be4636' },
  cobalt: { main: '#2b8ce6', light: '#6cb8ff', dark: '#1c63a8' },
  mint: { main: '#14b886', light: '#5be0b6', dark: '#0e8560' },
  violet: { main: '#8b5cf6', light: '#b898ff', dark: '#6238c4' },
  amber: { main: '#e69b22', light: '#ffc663', dark: '#ab6f11' },
  rose: { main: '#e4588a', light: '#ff92b7', dark: '#aa3760' },
} as const;

export function getPalette(theme: PixelTheme): Palette {
  return theme === 'night' ? NIGHT_PALETTE : DAY_PALETTE;
}
