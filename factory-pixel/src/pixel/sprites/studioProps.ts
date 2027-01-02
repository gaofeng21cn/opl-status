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
 * Compact crisp pixel ground plaque (zero HTML overlay clutter).
 */
export function bakePixelPlaque(text: string, accent: string, pal: Palette, width = 76): Texture {
  const p = new PixelCanvas(width, 20);
  p.box(1, 1, width - 2, 18, pal.cream, pal.outline);
  p.rect(5, 7, 6, 6, accent);
  p.text(text, width / 2 + 4, 10, pal.outline, 10, true);
  return p.toTexture();
}
