import type { Texture } from 'pixi.js';
import type { Palette } from '../palette';
import { PixelCanvas, shadeHex } from '../pixelCanvas';

/**
 * High-detail GPU Pod (2.5D isometric cabinet + visible faction VRAM column + spinning top fan).
 */
export function bakeGpuPod(
  pal: Palette,
  liquidHex: string,
  vramRatio: number,
  state: 'free' | 'active' | 'hold',
  frame: number,
): Texture {
  const p = new PixelCanvas(56, 72);
  const out = pal.outline;
  // Soft shadow
  p.ellipse(28, 59, 20, 9, 'rgba(15,23,42,0.18)');
  // Base rounded ceramic plinth
  p.isoPrism(28, 54, 22, 11, 7, pal.metalLight, pal.metalMid, pal.metalDark, out);

  // Inner glass column container
  const colX = 28;
  const colBot = 46;
  const colMaxH = 26;
  p.rect(colX - 9, colBot - colMaxH, 18, colMaxH, pal.metalDark);
  // Corner struts
  p.rect(colX - 10, colBot - colMaxH - 1, 2, colMaxH + 2, pal.metalLight);
  p.rect(colX + 8, colBot - colMaxH - 1, 2, colMaxH + 2, pal.metalLight);

  if (state === 'free') {
    // Open calm mint dock glow
    const pulse = frame % 2 === 0 ? pal.mint : pal.mintGlow;
    p.rect(colX - 7, colBot - 4, 14, 4, pulse);
    p.ellipse(colX, colBot - 5, 7, 3, pal.mintGlow);
  } else {
    const lh = Math.max(5, Math.round(vramRatio * (colMaxH - 2)));
    const main = state === 'hold' ? pal.amber : liquidHex;
    const lite = state === 'hold' ? pal.amberGlow : shadeHex(liquidHex, 1.28);
    p.rect(colX - 7, colBot - lh, 14, lh, main);
    p.rect(colX - 6, colBot - lh, 4, lh, lite);
    // Frosted idle cap on hold pods
    if (state === 'hold') {
      p.rect(colX - 8, colBot - lh - 2, 16, 3, '#fef3c7');
    } else {
      // Rising bubbles
      const bOff = (frame * 5) % Math.max(4, lh - 2);
      p.rect(colX + 1, colBot - 2 - bOff, 2, 2, '#ffffff');
    }
  }
  // Glass specular highlight streak
  p.rect(colX - 7, colBot - colMaxH + 2, 2, colMaxH - 6, 'rgba(255,255,255,0.4)');

  // Top turbine shroud + brass collar + animated fan blades
  p.isoPrism(28, colBot - colMaxH + 2, 16, 8, 5, pal.metalLight, pal.brassMid, pal.brassDark, out);
  const fanCx = 28;
  const fanCy = colBot - colMaxH - 3;
  p.ellipse(fanCx, fanCy, 10, 5, pal.metalDark);
  if (state === 'active') {
    if (frame % 2 === 0) {
      p.line(fanCx - 8, fanCy, fanCx + 8, fanCy, pal.metalLight);
      p.line(fanCx, fanCy - 4, fanCx, fanCy + 4, pal.metalLight);
    } else {
      p.line(fanCx - 6, fanCy - 3, fanCx + 6, fanCy + 3, pal.metalLight);
      p.line(fanCx - 6, fanCy + 3, fanCx + 6, fanCy - 3, pal.metalLight);
    }
  } else {
    p.line(fanCx - 7, fanCy, fanCx + 7, fanCy, pal.metalMid);
  }
  p.rect(fanCx - 2, fanCy - 1, 4, 2, pal.brassLight);
  return p.toTexture();
}

/**
 * BigMem open-glass campus tower showing stacked per-user colored resource slices.
 */
export function bakeBigMemTower(
  pal: Palette,
  slices: Array<{ color: string; ratio: number }>,
  frame: number,
): Texture {
  const p = new PixelCanvas(76, 104);
  const out = pal.outline;
  p.ellipse(38, 88, 28, 13, 'rgba(15,23,42,0.2)');
  // Oak base plinth
  p.isoPrism(38, 84, 28, 14, 7, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // White architectural tower shell
  p.isoPrism(38, 76, 25, 12, 54, pal.metalLight, '#e5edf4', pal.metalMid, out);

  // Recessed showcase glass window on left front face showing colored user blocks!
  const wx = 19;
  const wyBot = 72;
  const wMaxH = 44;
  p.box(wx, wyBot - wMaxH, 16, wMaxH, pal.metalDark, out);

  let curY = wyBot - 1;
  for (const sl of slices) {
    const sh = Math.max(5, Math.round(sl.ratio * (wMaxH - 4)));
    p.rect(wx + 2, curY - sh, 12, sh - 1, sl.color);
    p.rect(wx + 2, curY - sh, 4, sh - 1, shadeHex(sl.color, 1.25));
    curY -= sh;
  }
  // Remaining free mint area
  if (curY > wyBot - wMaxH + 3) {
    p.rect(wx + 2, wyBot - wMaxH + 2, 12, curY - (wyBot - wMaxH + 2), 'rgba(52, 211, 153, 0.35)');
  }
  // Window sheen
  p.line(wx + 3, wyBot - wMaxH + 4, wx + 10, wyBot - wMaxH + 11, 'rgba(255,255,255,0.45)');

  // Right face LED vents + coolant bubble riser pipe
  for (let i = 0; i < 6; i += 1) {
    const ly = 34 + i * 7;
    const blink = (frame + i) % 3 === 0 ? pal.skyGlow : pal.sky;
    p.rect(44, ly, 12, 3, pal.metalDark);
    p.rect(46, ly + 1, 5, 1, blink);
    p.rect(53, ly + 1, 2, 1, pal.mint);
  }
  // Top dual fans
  const f1 = frame % 2 === 0;
  p.ellipse(29, 21, 7, 3.5, pal.metalDark);
  p.ellipse(47, 21, 7, 3.5, pal.metalDark);
  p.line(f1 ? 23 : 25, f1 ? 21 : 19, f1 ? 35 : 33, f1 ? 21 : 23, pal.brassLight);
  p.line(f1 ? 43 : 41, f1 ? 19 : 21, f1 ? 51 : 53, f1 ? 23 : 21, pal.brassLight);
  return p.toTexture();
}

/**
 * Compact Slurm CPU Blade Rack with colorful owner LED rows.
 */
export function bakeCpuRack(pal: Palette, rowColors: string[], frame: number): Texture {
  const p = new PixelCanvas(56, 78);
  const out = pal.outline;
  p.ellipse(28, 65, 20, 10, 'rgba(15,23,42,0.18)');
  p.isoPrism(28, 62, 19, 9.5, 6, pal.woodLight, pal.woodMid, pal.woodDark, out);
  p.isoPrism(28, 56, 17, 8.5, 38, pal.metalLight, '#e6edf4', pal.metalMid, out);

  // Front LED blade strips on left face
  for (let i = 0; i < 6; i += 1) {
    const col = rowColors[i] ?? pal.mint;
    const by = 22 + i * 6;
    p.rect(14, by, 11, 4, pal.metalDark);
    p.rect(15, by + 1, 6, 2, col);
    p.px(23, by + 1, (frame + i) % 2 === 0 ? '#ffffff' : pal.mintGlow);
  }
  // Top brass accent fan
  p.ellipse(28, 17, 8, 4, pal.metalDark);
  p.line(frame % 2 === 0 ? 22 : 24, frame % 2 === 0 ? 17 : 15, frame % 2 === 0 ? 34 : 32, frame % 2 === 0 ? 17 : 19, pal.metalLight);
  return p.toTexture();
}

/**
 * Elevated campus water-tower data silo (ICFS #1 / #2) with live liquid level & bubbles.
 */
export function bakeStorageSilo(pal: Palette, usedPct: number, warn: boolean, frame: number): Texture {
  const p = new PixelCanvas(74, 96);
  const out = pal.outline;
  const fillCol = warn ? pal.amber : pal.mint;
  const fillLite = warn ? pal.amberGlow : pal.mintGlow;

  p.ellipse(37, 82, 26, 12, 'rgba(15,23,42,0.2)');
  p.isoPrism(37, 78, 25, 12, 6, pal.woodLight, pal.woodMid, pal.woodDark, out);

  // Transparent water-tower cylinder body
  const cx = 37;
  const bot = 70;
  const h = 42;
  p.box(cx - 18, bot - h, 36, h, pal.metalDark, out);
  const lh = Math.max(8, Math.round((usedPct / 100) * (h - 4)));
  p.rect(cx - 16, bot - lh - 1, 32, lh, fillCol);
  p.rect(cx - 14, bot - lh - 1, 7, lh, fillLite);
  // Subtle surface meniscus + bubbles
  p.ellipse(cx, bot - lh - 1, 16, 4, shadeHex(fillLite, 1.05));
  const bY = bot - 4 - ((frame * 6) % Math.max(6, lh - 4));
  p.rect(cx + 4, bY, 3, 3, '#ffffff');
  p.rect(cx - 8, bot - 6 - ((frame * 4 + 10) % Math.max(6, lh - 4)), 2, 2, 'rgba(255,255,255,0.85)');

  // Outer white structural ribs + brass rings
  p.rect(cx - 18, bot - h, 3, h, pal.metalLight);
  p.rect(cx + 15, bot - h, 3, h, pal.metalMid);
  p.rect(cx - 19, bot - 2, 38, 3, pal.brassMid);
  p.rect(cx - 19, bot - h, 38, 3, pal.brassMid);

  // Sage dome roof + mast
  p.ellipse(cx, bot - h, 19, 8, pal.wallTrim);
  p.ellipse(cx, bot - h - 4, 15, 6, shadeHex(pal.wallTrim, 1.15));
  p.rect(cx - 1, bot - h - 18, 2, 12, pal.brassDark);
  p.rect(cx - 2, bot - h - 20, 4, 4, frame % 2 === 0 ? pal.skyGlow : pal.sky);
  return p.toTexture();
}

/**
 * Campus glass observatory dome for Public LLM Inference service.
 */
export function bakeLlmDome(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(92, 92);
  const out = pal.outline;
  const cx = 46;
  const cy = 62;
  p.ellipse(cx, cy + 12, 38, 18, 'rgba(15,23,42,0.22)');
  p.isoPrism(cx, cy + 6, 36, 17, 10, pal.metalLight, pal.metalMid, pal.metalDark, out);
  p.ellipse(cx, cy - 3, 30, 14, pal.brassMid);
  p.ellipse(cx, cy - 4, 27, 12, '#dbeafe');

  // Translucent observatory hemisphere
  p.ellipse(cx, cy - 16, 26, 24, 'rgba(125,211,252,0.45)');
  // Arch highlight & meridian ribs
  p.line(cx - 14, cy - 35, cx - 22, cy - 6, 'rgba(255,255,255,0.65)');
  p.line(cx, cy - 40, cx, cy + 6, 'rgba(56,189,248,0.55)');
  p.line(cx + 14, cy - 35, cx + 22, cy - 6, 'rgba(14,165,233,0.4)');

  // Pulsing floating crystal core + orbital spark
  const pulse = frame % 2 === 0 ? 1 : 0;
  p.ellipse(cx, cy - 18 - pulse, 9, 9, pal.sky);
  p.ellipse(cx - 2, cy - 20 - pulse, 4, 4, '#ffffff');
  const orbAng = (frame / 4) * Math.PI * 2;
  const ox = cx + Math.cos(orbAng) * 16;
  const oy = cy - 18 + Math.sin(orbAng) * 6;
  p.rect(ox - 2, oy - 2, 4, 4, pal.brassLight);
  return p.toTexture();
}

/**
 * Cold archive gable vault building for read-only archives (with brass vault wheel).
 */
export function bakeColdVault(pal: Palette): Texture {
  const p = new PixelCanvas(70, 82);
  const out = pal.outline;
  p.ellipse(35, 68, 26, 12, 'rgba(15,23,42,0.2)');
  p.isoPrism(35, 65, 25, 12, 6, pal.woodLight, pal.woodMid, pal.woodDark, out);
  p.isoPrism(35, 59, 23, 11, 30, '#e5edf4', '#dce6f0', '#b8cbe0', out);
  // Twin ice-blue armored vault doors
  p.box(17, 36, 14, 22, '#93c5fd', out);
  p.rect(20, 41, 8, 12, '#dbeafe');
  // Brass vault wheel
  p.ellipse(24, 47, 4, 4, pal.brassMid);
  p.px(24, 47, pal.brassLight);
  // Pitched slate-blue roof
  p.isoPrism(35, 29, 24, 12, 6, '#5b829e', '#486d87', '#35546a', out);
  p.rect(24, 21, 22, 3, pal.brassMid);
  return p.toTexture();
}

/**
 * Cozy Slurm cafe / shuttle bench + espresso machine prop.
 */
export function bakeCoffeeCorner(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(64, 58);
  const out = pal.outlineWarm;
  p.ellipse(32, 48, 24, 10, 'rgba(15,23,42,0.16)');
  // Wood bench counter
  p.isoPrism(32, 44, 22, 10, 14, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Tiny espresso maker
  p.box(22, 16, 12, 12, '#ef4444', out);
  p.rect(24, 18, 8, 4, '#fecaca');
  p.rect(25, 24, 6, 3, pal.metalDark);
  // Rising pixel coffee steam!
  const sy = 12 - (frame % 4) * 2;
  p.rect(27, sy, 2, 2, 'rgba(255,255,255,0.85)');
  p.rect(30, sy + 2, 1, 2, 'rgba(255,255,255,0.6)');
  // White mugs stack
  p.box(38, 22, 5, 5, pal.cream, out);
  p.box(44, 23, 5, 4, pal.cream, out);
  return p.toTexture();
}

/**
 * Stylized Kairosoft miniature campus tree inside oak planter.
 */
export function bakeCampusTree(pal: Palette): Texture {
  const p = new PixelCanvas(48, 66);
  const out = pal.outlineWarm;
  p.ellipse(24, 56, 16, 7, 'rgba(15,23,42,0.18)');
  p.isoPrism(24, 54, 13, 6.5, 9, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Trunk
  p.box(21, 32, 6, 16, '#7c563a', out);
  // Fluffy multi-puff foliage crown
  p.ellipse(24, 26, 16, 12, pal.lawnB);
  p.ellipse(18, 21, 10, 9, pal.lawnA);
  p.ellipse(30, 22, 9, 8, pal.lawnA);
  p.ellipse(23, 15, 11, 8, pal.lawnDot);
  // Subtle berry/blossom dots
  p.rect(17, 23, 2, 2, '#fef08a');
  p.rect(29, 17, 2, 2, '#fbcfe8');
  return p.toTexture();
}

/**
 * Cute pixel AGV data-delivery cart carrying a faction-colored data crate.
 */
export function bakeAgvCart(pal: Palette, colorHex: string, flip = false): Texture {
  const p = new PixelCanvas(30, 24);
  if (flip) {
    p.ctx.translate(30, 0);
    p.ctx.scale(-1, 1);
  }
  const out = pal.outline;
  p.ellipse(15, 20, 10, 3, 'rgba(15,23,42,0.22)');
  p.box(6, 12, 18, 7, pal.metalLight, out);
  p.rect(8, 18, 4, 3, pal.metalDark);
  p.rect(18, 18, 4, 3, pal.metalDark);
  p.rect(21, 14, 2, 2, pal.skyGlow); // tiny headlight
  // Faction-colored data crate on top!
  p.box(9, 5, 12, 8, colorHex, out);
  p.rect(10, 6, 10, 2, shadeHex(colorHex, 1.3));
  p.rect(14, 5, 2, 8, pal.cream);
  return p.toTexture();
}

/**
 * Compact crisp pixel ground plaque (zero HTML overlay clutter).
 */
export function bakePixelPlaque(text: string, accent: string, pal: Palette, width = 76): Texture {
  const p = new PixelCanvas(width, 20);
  p.box(1, 1, width - 2, 18, pal.cream, pal.outline);
  p.rect(5, 7, 6, 6, accent);
  p.text(text, width / 2 + 4, 10, pal.outline, 10, true);
  return p.toTexture();
}
