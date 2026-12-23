import type { Texture } from 'pixi.js';
import type { Palette } from '../palette';
import { PixelCanvas, shadeHex } from '../pixelCanvas';

/**
 * Station 1: Cozy wooden research desk + miniature bookshelf + warm banker lamp.
 */
export function bakeResearchDesk(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(76, 78);
  const out = pal.outlineWarm;
  p.ellipse(38, 66, 28, 12, 'rgba(15,23,42,0.18)');
  // Bookshelf behind desk
  p.isoPrism(28, 52, 18, 9, 34, pal.woodLight, pal.woodMid, pal.woodDark, out);
  const bookColors = ['#ef6c57', '#2b8ce6', '#14b886', '#f59e0b', '#8b5cf6'];
  for (let row = 0; row < 3; row += 1) {
    const ry = 22 + row * 10;
    p.rect(13, ry, 13, 7, pal.woodDark);
    for (let b = 0; b < 4; b += 1) {
      p.rect(14 + b * 3, ry + 1, 2, 5, bookColors[(b + row) % bookColors.length]!);
    }
  }
  // Research desk
  p.isoPrism(46, 62, 19, 9.5, 13, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Open paper book with flipping page!
  p.box(40, 44, 12, 6, pal.cream, out);
  p.rect(45 + (frame % 2), 45, 2, 4, '#cbd5e1');
  // Warm desk lamp
  p.rect(34, 41, 2, 7, pal.brassDark);
  p.box(31, 37, 8, 5, '#fbbf24', out);
  p.px(35, 42, '#fef08a');
  return p.toTexture();
}

/**
 * Station 2: Dual-screen script terminal + emerald compliance stamp machine.
 */
export function bakeScriptStamp(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(76, 72);
  const out = pal.outlineWarm;
  p.ellipse(38, 60, 28, 12, 'rgba(15,23,42,0.18)');
  p.isoPrism(30, 56, 20, 10, 13, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Dual glowing monitors
  p.box(16, 30, 12, 11, '#1e293b', out);
  p.rect(18, 32, 8, 3, '#5eead4');
  p.rect(18, 36, 4 + (frame % 4), 2, '#99f6e4');
  p.box(30, 32, 12, 11, '#1e293b', out);
  p.rect(32, 34, 7, 3, '#fbbf24');
  p.rect(32, 38, 6, 2, '#fde68a');
  // Stamp press machine on right (lifts & presses down!)
  p.isoPrism(54, 58, 12, 6, 13, pal.metalLight, pal.metalMid, pal.metalDark, out);
  p.box(49, 41, 10, 4, pal.cream, out);
  const stampY = frame % 4 === 2 ? 36 : 29;
  p.box(49, stampY, 10, 6, pal.mint, out);
  p.rect(52, stampY - 6, 4, 6, pal.brassMid);
  p.ellipse(54, stampY - 7, 3, 2, pal.brassLight);
  return p.toTexture();
}

/**
 * Station 3: Signature miniature 5-layer Papercut Theatre box with moving wooden boat!
 */
export function bakePapercutTheatre(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(76, 76);
  const out = pal.outlineWarm;
  p.ellipse(38, 64, 28, 12, 'rgba(15,23,42,0.2)');
  p.isoPrism(38, 60, 26, 12, 10, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Theatre shadowbox frame
  p.box(16, 16, 44, 34, '#3b2c25', out);
  // Glowing golden backdrop moon sky
  p.rect(20, 20, 36, 26, '#fde68a');
  p.ellipse(46, 27, 5, 5, '#ffffff');
  // Layered cutout waves / mountains
  p.poly([[20, 46], [28, 30], [38, 38], [48, 28], [56, 46]], '#e07a5f');
  p.poly([[20, 46], [26, 38], [34, 41], [44, 36], [56, 46]], '#3d9a8b');
  // Tiny sliding paper boat!
  const bx = 26 + ((frame * 4) % 18);
  p.poly([[bx, 41], [bx + 10, 41], [bx + 8, 45], [bx + 2, 45]], '#78350f');
  p.poly([[bx + 5, 34], [bx + 9, 40], [bx + 5, 40]], '#fffdf7');
  // Red velvet stage curtains
  p.rect(19, 19, 4, 28, '#be123c');
  p.rect(53, 19, 4, 28, '#be123c');
  return p.toTexture();
}

/**
 * Station 4: Glass vocal recording booth with animated EQ spectrum bars & ON-AIR sign.
 */
export function bakeAudioBooth(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(70, 82);
  const out = pal.outline;
  p.ellipse(35, 69, 24, 11, 'rgba(15,23,42,0.18)');
  p.isoPrism(35, 66, 22, 11, 5, pal.woodLight, pal.woodMid, pal.woodDark, out);
  // Soundproof glass booth box
  p.box(16, 18, 38, 42, 'rgba(186,230,253,0.48)', out);
  p.rect(16, 18, 38, 6, pal.woodMid);
  // Red ON-AIR light
  p.box(27, 11, 16, 7, frame % 2 === 0 ? '#f43f5e' : '#fb7185', out);
  p.rect(29, 13, 12, 3, '#ffe4e6');
  // Animated EQ bars inside
  const heights = [12, 22, 16, 26, 14];
  heights.forEach((base, i) => {
    const h = 6 + ((base + frame * 7 + i * 5) % 20);
    p.rect(21 + i * 6, 54 - h, 4, h, i % 2 === 0 ? pal.mint : pal.sky);
  });
  // Condenser mic stand
  p.rect(34, 34, 2, 22, pal.metalDark);
  p.box(32, 28, 6, 8, pal.brassMid, out);
  return p.toTexture();
}

/**
 * Station 5: Dual-track subtitle alignment desk with sweeping yellow playhead.
 */
export function bakeSrtDesk(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(68, 68);
  const out = pal.outline;
  p.ellipse(34, 56, 25, 11, 'rgba(15,23,42,0.18)');
  p.isoPrism(34, 52, 23, 11, 13, pal.woodLight, pal.woodMid, pal.woodDark, out);
  p.box(14, 18, 40, 22, '#1e293b', out);
  // Timeline subtitle blocks
  p.rect(17, 22, 10, 5, pal.mint);
  p.rect(29, 22, 12, 5, pal.mint);
  p.rect(43, 22, 8, 5, pal.mint);
  p.rect(19, 30, 12, 5, pal.sky);
  p.rect(33, 30, 15, 5, pal.sky);
  // Moving playhead bar!
  const px = 17 + ((frame * 8) % 32);
  p.rect(px, 20, 2, 18, '#fbbf24');
  return p.toTexture();
}

/**
 * Station 6: Optical compliance laser arch gate.
 */
export function bakeComplianceGate(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(60, 74);
  const out = pal.outline;
  p.ellipse(30, 62, 22, 9, 'rgba(15,23,42,0.16)');
  // Pillars
  p.box(10, 20, 9, 40, pal.metalLight, out);
  p.box(41, 20, 9, 40, pal.metalMid, out);
  // Top header beam
  p.box(8, 12, 44, 10, pal.woodMid, out);
  // Status orbs
  p.ellipse(14, 11, 4, 4, pal.mint);
  p.ellipse(46, 11, 4, 4, pal.mint);
  // Translucent laser curtain + sweeping green scanner line
  p.rect(19, 22, 22, 36, 'rgba(52,211,153,0.18)');
  const ly = 24 + ((frame * 7) % 30);
  p.rect(19, ly, 22, 2, '#34d399');
  return p.toTexture();
}

/**
 * Station 7: Dual-channel broadcast publish terminal with spinning reels & radar dish.
 */
export function bakePublishTerminal(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(78, 86);
  const out = pal.outline;
  p.ellipse(39, 72, 28, 12, 'rgba(15,23,42,0.2)');
  p.isoPrism(39, 68, 26, 12, 18, pal.metalLight, pal.metalMid, pal.metalDark, out);
  // Dual channel lights (Coral & Cobalt)
  p.box(19, 46, 14, 10, '#ef6c57', out);
  p.box(45, 46, 14, 10, '#2b8ce6', out);
  // Spinning 35mm broadcast tape reels
  p.ellipse(27, 36, 7, 7, '#334155');
  p.ellipse(51, 36, 7, 7, '#334155');
  const a = frame % 2 === 0;
  p.line(a ? 22 : 25, a ? 36 : 31, a ? 32 : 29, a ? 36 : 41, pal.brassLight);
  p.line(a ? 49 : 46, a ? 31 : 36, a ? 53 : 56, a ? 41 : 36, pal.brassLight);
  // Antenna mast & signal wave arc
  p.rect(38, 14, 2, 26, pal.brassDark);
  p.ellipse(39, 14, 5, 5, pal.mint);
  if (frame % 2 === 0) {
    p.line(30, 8, 34, 6, pal.mintGlow);
    p.line(44, 6, 48, 8, pal.mintGlow);
  } else {
    p.line(25, 6, 31, 3, pal.skyGlow);
    p.line(47, 3, 53, 6, pal.skyGlow);
  }
  return p.toTexture();
}

/**
 * 5-stage morphing conveyor work tokens (Manuscript -> Cutout -> Audio -> Film -> Sealed Box).
 */
export function bakeWorkToken(stage: 0 | 1 | 2 | 3 | 4): Texture {
  const p = new PixelCanvas(24, 24);
  const out = '#2d3748';
  if (stage === 0) {
    p.box(5, 8, 14, 10, '#fff9ee', out);
    p.rect(14, 12, 3, 3, '#ef6c57'); // wax seal
  } else if (stage === 1) {
    p.box(4, 9, 16, 8, '#f6dc84', out);
    p.box(7, 5, 10, 8, '#e07a5f', out);
    p.rect(10, 7, 5, 4, '#3d9a8b');
  } else if (stage === 2) {
    p.box(5, 6, 14, 12, '#3f6e94', out);
    p.ellipse(12, 12, 4, 4, '#fbbf24');
  } else if (stage === 3) {
    p.ellipse(12, 12, 8, 7, '#334155');
    p.ellipse(12, 12, 4, 4, shadeHex('#d4ab5c', 1.1));
  } else {
    p.box(4, 6, 16, 13, '#2c4960', out);
    p.rect(4, 11, 16, 4, '#10b981'); // emerald seal tape
  }
  return p.toTexture();
}
