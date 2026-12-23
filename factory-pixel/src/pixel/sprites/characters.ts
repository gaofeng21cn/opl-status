import type { Texture } from 'pixi.js';
import { PixelCanvas, shadeHex } from '../pixelCanvas';

export type CharAction = 'idle' | 'walk' | 'type' | 'sleep' | 'coffee' | 'fan' | 'cheer';
export type HairStyle = 'bob' | 'spiky' | 'ponytail' | 'beret' | 'headphones';

export interface CharacterLook {
  shirt: string;
  hair: string;
  skin: string;
  coat: boolean;
  style: HairStyle;
  glasses?: boolean;
  outline?: string;
}

/**
 * Generates a high-craft 32x46 Kairosoft / Pixel Agents style sprite frame
 * with crisp colored outline, layered bangs, blush cheeks, lab coat, and expressive props.
 */
export function bakeCharacterFrame(
  look: CharacterLook,
  action: CharAction,
  frame: number,
  flip = false,
): Texture {
  const W = 32;
  const H = 46;
  const p = new PixelCanvas(W, H);
  const ctx = p.ctx;
  if (flip) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }

  const out = look.outline ?? '#2d3242';
  const shirtDark = shadeHex(look.shirt, 0.78);
  const shirtLight = shadeHex(look.shirt, 1.2);
  const hairDark = shadeHex(look.hair, 0.76);
  const hairLight = shadeHex(look.hair, 1.24);
  const skinDark = shadeHex(look.skin, 0.88);
  const coatCol = '#f8fafc';
  const coatShade = '#cbd5e1';

  const walkSwing = action === 'walk' ? (frame % 4 === 1 ? 1 : frame % 4 === 3 ? -1 : 0) : 0;
  const bobY =
    action === 'walk'
      ? Math.abs(walkSwing) * -1
      : action === 'cheer'
        ? frame % 2 === 0
          ? -3
          : 0
        : action === 'type'
          ? frame % 2 === 0
            ? 0
            : -1
          : action === 'sleep'
            ? 2 + (frame % 2)
            : 0;

  // Ground contact shadow
  p.ellipse(16, 42, action === 'sleep' ? 10 : 8, 3, 'rgba(30,41,59,0.22)');

  const by = 40 + bobY;

  if (action === 'sleep') {
    // Cozy curled / slumped sleeping researcher silhouette over desk mat
    p.box(7, by - 11, 18, 10, look.coat ? coatCol : look.shirt, out);
    p.rect(8, by - 10, 16, 4, shirtLight);
    // Head tilted resting on folded arms
    p.box(9, by - 20, 14, 11, look.skin, out);
    p.rect(10, by - 21, 12, 5, look.hair);
    p.rect(10, by - 21, 5, 2, hairLight);
    p.rect(8, by - 19, 2, 5, hairDark);
    // Closed peaceful eyes (u u)
    p.rect(12, by - 14, 3, 1, out);
    p.rect(17, by - 14, 3, 1, out);
    // Rosy cheek
    p.rect(11, by - 12, 2, 1, '#f48fa1');
    p.rect(19, by - 12, 2, 1, '#f48fa1');
    // Folded pillow arms
    p.box(8, by - 9, 16, 4, look.skin, out);
    // Beret on back of head
    if (look.style === 'beret') {
      p.box(8, by - 24, 15, 4, look.shirt, out);
      p.rect(14, by - 25, 3, 2, shirtLight);
    }
    return p.toTexture();
  }

  // Legs + Sneakers
  const legLx = 11 - (walkSwing > 0 ? 2 : 0);
  const legRx = 17 + (walkSwing < 0 ? 2 : 0);
  const legLy = by - 8 + (walkSwing < 0 ? -1 : 0);
  const legRy = by - 8 + (walkSwing > 0 ? -1 : 0);

  p.box(legLx, legLy, 4, 6, '#334155', out);
  p.box(legLx - 1, legLy + 5, 5, 3, '#f8fafc', out);
  p.rect(legLx, legLy + 7, 3, 1, '#b48a62');

  p.box(legRx, legRy, 4, 6, '#334155', out);
  p.box(legRx, legRy + 5, 5, 3, '#f8fafc', out);
  p.rect(legRx + 1, legRy + 7, 3, 1, '#b48a62');

  // Torso (inner faction hoodie + crisp open lab coat)
  p.box(9, by - 19, 14, 12, look.shirt, out);
  p.rect(10, by - 18, 12, 3, shirtLight);
  p.rect(10, by - 11, 12, 3, shirtDark);

  if (look.coat) {
    // Crisp lab coat flaps & collar
    p.box(8, by - 19, 5, 13, coatCol, out);
    p.box(19, by - 19, 5, 13, coatCol, out);
    p.rect(9, by - 10, 3, 3, coatShade);
    p.rect(20, by - 10, 3, 3, coatShade);
    // Tiny badge clipped on coat
    p.rect(20, by - 16, 2, 3, look.shirt);
  }

  // Arms based on action
  if (action === 'cheer') {
    p.box(5, by - 26, 4, 10, look.coat ? coatCol : look.shirt, out);
    p.box(5, by - 28, 4, 3, look.skin, out);
    p.box(23, by - 26, 4, 10, look.coat ? coatCol : look.shirt, out);
    p.box(23, by - 28, 4, 3, look.skin, out);
  } else if (action === 'type') {
    const tL = frame % 2 === 0 ? 0 : -1;
    const tR = frame % 2 === 0 ? -1 : 0;
    p.box(6, by - 16 + tL, 4, 7, look.coat ? coatCol : look.shirt, out);
    p.box(8, by - 11 + tL, 3, 3, look.skin, out);
    p.box(22, by - 16 + tR, 4, 7, look.coat ? coatCol : look.shirt, out);
    p.box(21, by - 11 + tR, 3, 3, look.skin, out);
  } else if (action === 'coffee') {
    p.box(6, by - 17, 4, 8, look.coat ? coatCol : look.shirt, out);
    p.box(22, by - 18, 4, 7, look.coat ? coatCol : look.shirt, out);
    // Steaming mug held up!
    p.box(23, by - 21, 5, 5, '#fef3c7', out);
    p.rect(24, by - 20, 3, 1, '#92400e');
    const steamY = by - 23 - (frame % 3);
    p.px(25, steamY, 'rgba(255,255,255,0.85)');
    p.px(26, steamY - 2, 'rgba(255,255,255,0.65)');
  } else if (action === 'fan') {
    // Holding a cute spinning cooling fan toward overheating GPU!
    p.box(6, by - 17, 4, 8, look.coat ? coatCol : look.shirt, out);
    p.box(22, by - 18, 4, 8, look.coat ? coatCol : look.shirt, out);
    p.rect(25, by - 16, 2, 5, out);
    const fanColor = frame % 2 === 0 ? '#7dd3fc' : '#e0f2fe';
    p.ellipse(26, by - 20, 4, 4, '#0284c7');
    p.ellipse(26, by - 20, 3, 3, fanColor);
    if (frame % 2 === 0) {
      p.line(23, by - 20, 29, by - 20, '#0284c7');
    } else {
      p.line(26, by - 23, 26, by - 17, '#0284c7');
    }
  } else {
    // Idle or Walk swing
    const aL = walkSwing;
    p.box(6, by - 18 + aL, 4, 9, look.coat ? coatCol : look.shirt, out);
    p.rect(6, by - 10 + aL, 4, 2, look.skin);
    p.box(22, by - 18 - aL, 4, 9, look.coat ? coatCol : look.shirt, out);
    p.rect(22, by - 10 - aL, 4, 2, look.skin);
  }

  // Big charming Kairosoft Head (chibi proportions)
  const hy = by - 34;
  p.box(8, hy + 2, 16, 14, look.skin, out);
  p.rect(7, hy + 4, 18, 10, out);
  p.rect(8, hy + 4, 16, 10, look.skin);
  p.rect(9, hy + 14, 14, 1, skinDark);

  // Expressive eyes & white catchlights
  if (action === 'cheer') {
    // Happy crescent eyes ^ ^
    p.rect(11, hy + 8, 3, 1, out);
    p.px(11, hy + 9, out);
    p.px(13, hy + 9, out);
    p.rect(18, hy + 8, 3, 1, out);
    p.px(18, hy + 9, out);
    p.px(20, hy + 9, out);
  } else {
    p.rect(11, hy + 8, 3, 3, out);
    p.rect(18, hy + 8, 3, 3, out);
    p.px(11, hy + 8, '#ffffff');
    p.px(18, hy + 8, '#ffffff');
  }

  // Blush cheeks & warm smile
  p.rect(9, hy + 11, 2, 1, '#f48fa1');
  p.rect(21, hy + 11, 2, 1, '#f48fa1');
  p.rect(15, hy + 12, 2, 1, action === 'cheer' ? '#e11d48' : '#b46f62');

  // Fine-rim spectacles
  if (look.glasses) {
    p.rect(10, hy + 7, 5, 1, '#8c6947');
    p.rect(17, hy + 7, 5, 1, '#8c6947');
    p.rect(15, hy + 8, 2, 1, '#8c6947');
  }

  // Hair styles + Campus beret
  if (look.style === 'ponytail') {
    p.box(4, hy + 3, 5, 8, hairDark, out);
    p.rect(5, hy + 4, 2, 4, look.hair);
  }
  p.box(7, hy - 1, 18, 6, look.hair, out);
  p.rect(8, hy, 16, 2, hairLight);
  p.rect(8, hy + 4, 5, 2, look.hair);
  p.rect(18, hy + 4, 6, 3, look.hair);
  p.rect(7, hy + 3, 2, 7, look.hair);
  p.rect(23, hy + 3, 2, 6, hairDark);

  if (look.style === 'spiky') {
    p.rect(10, hy - 3, 4, 3, look.hair);
    p.px(11, hy - 4, hairLight);
    p.rect(16, hy - 3, 4, 3, look.hair);
  } else if (look.style === 'beret') {
    p.box(6, hy - 4, 20, 5, look.shirt, out);
    p.rect(8, hy - 3, 14, 2, shirtLight);
    p.rect(15, hy - 6, 2, 2, coatCol);
  } else if (look.style === 'headphones') {
    p.rect(6, hy + 1, 2, 8, '#38bdf8');
    p.rect(24, hy + 1, 2, 8, '#38bdf8');
    p.box(5, hy + 5, 3, 5, '#1e293b', out);
    p.box(24, hy + 5, 3, 5, '#1e293b', out);
    p.rect(9, hy - 2, 14, 2, '#475569');
  }

  return p.toTexture();
}

/**
 * Cute pixel courier rabbit (Xunxun) for central promenade patrol.
 */
export function bakeRabbitFrame(frame: number, flip = false): Texture {
  const p = new PixelCanvas(28, 28);
  if (flip) {
    p.ctx.translate(28, 0);
    p.ctx.scale(-1, 1);
  }
  const out = '#3f332c';
  const hop = frame % 2 === 0 ? 0 : -2;
  p.ellipse(14, 24, 7, 2, 'rgba(30,41,59,0.2)');
  // Fluffy ears
  const earTilt = frame % 2 === 0 ? 0 : -1;
  p.box(10, 4 + hop + earTilt, 4, 9, '#fffdf9', out);
  p.rect(11, 6 + hop + earTilt, 2, 5, '#f9a8d4');
  p.box(15, 5 + hop, 4, 8, '#fffdf9', out);
  p.rect(16, 7 + hop, 2, 4, '#f9a8d4');
  // Body & neckerchief
  p.box(8, 15 + hop, 12, 8, '#fffdf9', out);
  p.rect(6, 17 + hop, 3, 3, '#fffdf9'); // tail
  p.box(12, 15 + hop, 6, 3, '#14b8a6', out);
  // Head
  p.box(11, 10 + hop, 10, 8, '#fffdf9', out);
  p.rect(17, 13 + hop, 2, 2, out); // eye
  p.px(20, 14 + hop, '#f472b6'); // nose
  // Paws
  p.rect(9 + (frame % 2), 22 + hop, 3, 2, '#e2e8f0');
  p.rect(16 - (frame % 2), 22 + hop, 3, 2, '#e2e8f0');
  return p.toTexture();
}

/**
 * Wise pixel Ledger Owl perched on the cold vault / compliance gate.
 */
export function bakeOwlFrame(frame: number): Texture {
  const p = new PixelCanvas(28, 28);
  const out = '#342720';
  const flap = frame % 2 === 1 ? -1 : 0;
  p.box(8, 11, 12, 13, '#7c5d48', out);
  p.rect(10, 14, 8, 8, '#f5ead6');
  // Wings
  p.box(5, 13 + flap, 4, 8, '#5c4333', out);
  p.box(19, 13 + flap, 4, 8, '#5c4333', out);
  // Scarf
  p.box(9, 11, 10, 3, '#0ea5e9', out);
  // Head & ear tufts
  p.box(7, 4, 14, 9, '#7c5d48', out);
  p.rect(7, 2, 3, 3, '#5c4333');
  p.rect(18, 2, 3, 3, '#5c4333');
  // Big golden spectacles eyes
  p.box(9, 6, 4, 4, '#fde047', out);
  p.box(15, 6, 4, 4, '#fde047', out);
  p.px(11, 8, frame === 2 ? '#7c5d48' : '#111827');
  p.px(17, 8, frame === 2 ? '#7c5d48' : '#111827');
  p.rect(13, 9, 2, 2, '#f59e0b'); // beak
  p.rect(10, 24, 2, 2, '#d97706');
  p.rect(16, 24, 2, 2, '#d97706');
  return p.toTexture();
}

/**
 * Tiny crisp pixel floating speech bubble icons (zero noisy text paragraphs!)
 */
export function bakeEmoteIcon(kind: 'zzz' | 'bolt' | 'coffee' | 'fire' | 'star' | 'check'): Texture {
  const p = new PixelCanvas(22, 22);
  const out = '#2d3748';
  const fill =
    kind === 'fire'
      ? '#fef2f2'
      : kind === 'zzz'
        ? '#fef9c3'
        : kind === 'bolt'
          ? '#fffbeb'
          : kind === 'check'
            ? '#ecfdf5'
            : '#ffffff';
  const border =
    kind === 'fire'
      ? '#ef4444'
      : kind === 'zzz'
        ? '#eab308'
        : kind === 'bolt'
          ? '#f59e0b'
          : kind === 'check'
            ? '#10b981'
            : out;

  p.box(2, 2, 18, 14, fill, border);
  p.rect(8, 16, 4, 2, fill);
  p.px(9, 18, border);
  p.px(10, 17, border);

  if (kind === 'zzz') {
    p.text('zZ', 11, 9, '#b45309', 9, true);
  } else if (kind === 'bolt') {
    p.rect(11, 4, 3, 2, '#f59e0b');
    p.rect(9, 6, 4, 3, '#f59e0b');
    p.rect(10, 9, 3, 4, '#d97706');
  } else if (kind === 'coffee') {
    p.box(7, 6, 7, 7, '#fde68a', '#92400e');
    p.rect(8, 7, 5, 2, '#78350f');
    p.rect(14, 8, 2, 3, '#92400e');
    p.px(10, 4, '#cbd5e1');
  } else if (kind === 'fire') {
    p.rect(10, 4, 2, 3, '#f97316');
    p.rect(8, 7, 6, 5, '#ef4444');
    p.rect(10, 9, 2, 3, '#fde047');
  } else if (kind === 'star') {
    p.text('★', 11, 10, '#eab308', 11, true);
  } else {
    p.text('✓', 11, 10, '#059669', 11, true);
  }
  return p.toTexture();
}
