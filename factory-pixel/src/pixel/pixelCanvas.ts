import { Texture } from 'pixi.js';

export const TILE_W = 64;
export const TILE_H = 32;
export const HALF_W = TILE_W / 2;
export const HALF_H = TILE_H / 2;

export function isoToScreen(gx: number, gy: number, gz = 0): { x: number; y: number } {
  return {
    x: (gx - gy) * HALF_W,
    y: (gx + gy) * HALF_H - gz,
  };
}

export class PixelCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;

  constructor(width: number, height: number) {
    this.width = Math.round(width);
    this.height = Math.round(height);
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to create 2D pixel context');
    ctx.imageSmoothingEnabled = false;
    this.ctx = ctx;
  }

  px(x: number, y: number, color: string): void {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
  }

  rect(x: number, y: number, w: number, h: number, color: string): void {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  box(x: number, y: number, w: number, h: number, fill: string, stroke: string): void {
    this.rect(x, y, w, h, stroke);
    if (w > 2 && h > 2) this.rect(x + 1, y + 1, w - 2, h - 2, fill);
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, color: string): void {
    const rxi = Math.round(rx);
    const ryi = Math.round(ry);
    this.ctx.fillStyle = color;
    for (let dy = -ryi; dy <= ryi; dy += 1) {
      const ratio = ryi > 0 ? dy / ryi : 0;
      const span = Math.round(rxi * Math.sqrt(Math.max(0, 1 - ratio * ratio)));
      this.ctx.fillRect(Math.round(cx - span), Math.round(cy + dy), span * 2 + 1, 1);
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, color: string): void {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0);
    const sx = ix0 < ix1 ? 1 : -1;
    const dy = -Math.abs(iy1 - iy0);
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx + dy;
    this.ctx.fillStyle = color;
    for (;;) {
      this.ctx.fillRect(ix0, iy0, 1, 1);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        ix0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  poly(pts: Array<[number, number]>, fill: string, stroke?: string): void {
    const c = this.ctx;
    c.beginPath();
    pts.forEach(([x, y], i) => {
      if (i === 0) c.moveTo(Math.round(x), Math.round(y));
      else c.lineTo(Math.round(x), Math.round(y));
    });
    c.closePath();
    c.fillStyle = fill;
    c.fill();
    if (stroke) {
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        this.line(a[0], a[1], b[0], b[1], stroke);
      }
    }
  }

  /**
   * Classic 2:1 isometric prism centered horizontally at cx, resting bottom diamond center at baseY.
   */
  isoPrism(
    cx: number,
    baseY: number,
    hw: number,
    hh: number,
    height: number,
    topCol: string,
    leftCol: string,
    rightCol: string,
    outline?: string,
  ): void {
    const topY = baseY - height;
    // Left face
    this.poly(
      [
        [cx - hw, topY],
        [cx, topY + hh],
        [cx, baseY + hh],
        [cx - hw, baseY],
      ],
      leftCol,
      outline,
    );
    // Right face
    this.poly(
      [
        [cx, topY + hh],
        [cx + hw, topY],
        [cx + hw, baseY],
        [cx, baseY + hh],
      ],
      rightCol,
      outline,
    );
    // Top diamond
    this.poly(
      [
        [cx, topY - hh],
        [cx + hw, topY],
        [cx, topY + hh],
        [cx - hw, topY],
      ],
      topCol,
      outline,
    );
    // Crisp top bevel highlight ridge
    if (outline) {
      this.line(cx - hw + 1, topY, cx, topY - hh + 1, 'rgba(255,255,255,0.45)');
      this.line(cx, topY + hh - 1, cx + hw - 1, topY, 'rgba(255,255,255,0.22)');
    }
  }

  /**
   * Renders an isometric diamond floor tile with optional seam border & pixel speckle pattern.
   */
  isoTile(cx: number, cy: number, color: string, seamColor?: string, speckColor?: string, speckSeed = 0): void {
    this.poly(
      [
        [cx, cy - HALF_H],
        [cx + HALF_W, cy],
        [cx, cy + HALF_H],
        [cx - HALF_W, cy],
      ],
      color,
      seamColor,
    );
    if (speckColor) {
      for (let i = 0; i < 6; i += 1) {
        const h1 = ((i * 19 + speckSeed * 7) % 19) - 9;
        const h2 = ((i * 11 + speckSeed * 13) % 11) - 5;
        this.rect(cx + h1 * 2, cy + h2, 2, 1, speckColor);
      }
    }
  }

  /**
   * Clean pixel-text drawing on pre-baked plaques & signboards.
   */
  text(str: string, x: number, y: number, color: string, size = 10, bold = true): void {
    this.ctx.font = `${bold ? '700' : '500'} ${size}px "PingFang SC", "Hiragino Sans GB", monospace`;
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillStyle = color;
    this.ctx.fillText(str, Math.round(x), Math.round(y));
  }

  toTexture(): Texture {
    const tex = Texture.from(this.canvas);
    tex.source.scaleMode = 'nearest';
    return tex;
  }
}

export function shadeHex(hex: string, factor: number): string {
  const c = hex.replace('#', '');
  const n = parseInt(c, 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * factor)));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}
