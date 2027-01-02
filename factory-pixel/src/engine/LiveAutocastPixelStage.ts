import { Application, Container, Graphics, Sprite, Texture, TextureStyle } from 'pixi.js';
import type { FactoryStageId, FactoryStageView, FactoryViewModel, StageStatus, ThemeMode } from '@factory-sdk/types';
import { getPalette, type Palette, type PixelTheme } from '../pixel/palette.ts';
import { HALF_H, HALF_W, isoToScreen, PixelCanvas } from '../pixel/pixelCanvas.ts';
import {
  bakeAudioBooth,
  bakeComplianceGate,
  bakePapercutTheatre,
  bakePublishTerminal,
  bakeResearchDesk,
  bakeScriptStamp,
  bakeSrtDesk,
  bakeWorkToken,
} from '../pixel/sprites/autocastAssets.ts';
import {
  bakeCharacterFrame,
  bakeEmoteIcon,
  bakeOwlFrame,
  bakeRabbitFrame,
  type CharAction,
  type CharacterLook,
} from '../pixel/sprites/characters.ts';
import { bakeCampusTree, bakeGpuPod, bakePixelPlaque } from '../pixel/sprites/studioProps.ts';

interface AnimatedProp {
  id: string;
  stageId?: FactoryStageId;
  sprite: Sprite;
  frames: Texture[];
  fps: number;
  gx: number;
  gy: number;
  phase: number;
}

interface Actor {
  id: string;
  stageId?: FactoryStageId | 'mascot';
  sprite: Sprite;
  emote?: Sprite;
  frames: Texture[];
  flippedFrames: Texture[];
  gx: number;
  gy: number;
  path?: Array<[number, number]>;
  pathIdx: number;
  speed: number;
  action: CharAction;
  flip: boolean;
  baseDepthBias: number;
}

interface BeltToken {
  sprite: Sprite;
  progress: number;
  speed: number;
  tokenTextures: Texture[];
}

interface Particle {
  g: Graphics;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
}

function createTileTexture(color: string, seam: string, speck?: string, seed = 0): Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath();
  ctx.moveTo(32, 0);
  ctx.lineTo(64, 16);
  ctx.lineTo(32, 32);
  ctx.lineTo(0, 16);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = seam;
  ctx.lineWidth = 1;
  ctx.stroke();
  if (speck) {
    ctx.fillStyle = speck;
    for (let i = 0; i < 6; i += 1) {
      const h1 = ((i * 19 + seed * 7) % 19) - 9;
      const h2 = ((i * 11 + seed * 13) % 11) - 5;
      ctx.fillRect(Math.round(32 + h1 * 2), Math.round(16 + h2), 2, 1);
    }
  }
  const tex = Texture.from(c);
  tex.source.scaleMode = 'nearest';
  return tex;
}

/** Crisp miniature easel for stage 7 (Cover & Poster Design). */
function bakeCoverEasel(pal: Palette, frame: number): Texture {
  const p = new PixelCanvas(56, 62);
  p.ellipse(28, 52, 16, 7, 'rgba(15,23,42,0.18)');
  p.rect(18, 28, 3, 24, pal.woodDark);
  p.rect(35, 28, 3, 24, pal.woodDark);
  p.rect(26, 30, 3, 23, pal.woodMid);
  p.box(14, 10, 28, 30, pal.cream, pal.outline);
  // Poster art miniature
  p.rect(17, 13, 22, 14, frame % 2 === 0 ? '#dbeafe' : '#fef3c7');
  p.ellipse(24, 20, 4, 4, '#f59e0b');
  p.poly([[17, 27], [25, 19], [31, 24], [39, 17], [39, 27]], '#0284c7');
  // Title bars + shimmer dot
  p.rect(17, 30, 18, 2, pal.outline);
  p.rect(17, 34, 12, 2, pal.sky);
  p.px(35, 31 + (frame % 2), pal.coral);
  return p.toTexture();
}

function actionForStage(stage?: FactoryStageView, fallback: CharAction = 'idle'): { action: CharAction; emote?: 'zzz' | 'bolt' | 'fire' | 'star' | 'check' } {
  if (!stage) return { action: fallback };
  if (stage.status === 'error') return { action: 'sleep', emote: 'zzz' };
  if (stage.id === 'publish' && stage.status === 'active') return { action: 'cheer', emote: 'check' };
  if (stage.status === 'busy' || stage.busyness >= 0.72) return { action: 'fan', emote: 'fire' };
  if (stage.status === 'active') return { action: fallback === 'fan' ? 'fan' : 'type', emote: stage.id === 'assets' ? 'star' : 'bolt' };
  return { action: 'idle' };
}

function accentForStatus(status: StageStatus, fallback: string, pal: Palette): string {
  if (status === 'error') return pal.coral;
  if (status === 'busy') return pal.amber;
  if (status === 'idle') return pal.metalDark;
  return fallback;
}

export class LiveAutocastPixelStage {
  private app: Application;
  private world = new Container();
  private floorLayer = new Container();
  private entityLayer = new Container();
  private fxLayer = new Container();
  private plaqueLayer = new Container();

  private model: FactoryViewModel;
  private theme: PixelTheme;
  private selectedStageId: FactoryStageId | null = null;
  private paused = false;
  private visible = true;
  private speedMul = 1;

  private props: AnimatedProp[] = [];
  private actors: Actor[] = [];
  private tokens: BeltToken[] = [];
  private particles: Particle[] = [];
  private stageFilterables: Array<{ stageId: FactoryStageId | 'mascot' | 'belt'; obj: Sprite | Container }> = [];
  private texturesToDispose: Texture[] = [];
  private simTime = 0;
  private drag = { active: false, x: 0, y: 0, wx: 0, wy: 0 };
  private boundsW = 860;
  private boundsH = 500;
  private centerOffsetX = 0;
  private centerOffsetY = 0;
  private lastModelSig = '';
  private destroyed = false;
  private resizeObserver: ResizeObserver | null = null;
  private onSelectStage?: (stageId: FactoryStageId | null) => void;
  private onPointerMove: ((e: PointerEvent) => void) | null = null;
  private onPointerUp: (() => void) | null = null;
  private onVisibilityChange: (() => void) | null = null;

  private constructor(
    app: Application,
    initialModel: FactoryViewModel,
    initialTheme: PixelTheme,
    onSelectStage?: (stageId: FactoryStageId | null) => void,
  ) {
    this.app = app;
    this.model = initialModel;
    this.theme = initialTheme;
    this.onSelectStage = onSelectStage;
    this.entityLayer.sortableChildren = true;
    this.plaqueLayer.sortableChildren = true;
    this.world.addChild(this.floorLayer, this.entityLayer, this.fxLayer, this.plaqueLayer);
    this.app.stage.addChild(this.world);
    this.bindInteraction();
  }

  static async create(
    container: HTMLElement,
    initialModel: FactoryViewModel,
    initialTheme: ThemeMode,
    onSelectStage?: (stageId: FactoryStageId | null) => void,
  ): Promise<LiveAutocastPixelStage> {
    TextureStyle.defaultOptions.scaleMode = 'nearest';
    const app = new Application();
    await app.init({
      width: Math.max(container.clientWidth, 960),
      height: Math.max(container.clientHeight, 540),
      resizeTo: container,
      backgroundColor: initialTheme === 'night' ? '#10182a' : '#dce9f2',
      antialias: false,
      roundPixels: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.imageRendering = 'pixelated';
    container.replaceChildren(app.canvas);

    const stage = new LiveAutocastPixelStage(app, initialModel, initialTheme, onSelectStage);
    stage.lastModelSig = stage.computeSig(initialModel);
    stage.rebuild();
    stage.resetView();

    if (typeof ResizeObserver === 'function') {
      stage.resizeObserver = new ResizeObserver(() => {
        if (!stage.destroyed) stage.resetView();
      });
      stage.resizeObserver.observe(container);
    }

    app.ticker.add((ticker) => {
      if (stage.destroyed || stage.paused || !stage.visible || document.hidden) return;
      stage.tick(Math.min(ticker.deltaMS / 1000, 0.05) * stage.speedMul);
    });
    stage.onVisibilityChange = () => stage.syncTicker();
    document.addEventListener('visibilitychange', stage.onVisibilityChange);
    stage.syncTicker();
    return stage;
  }

  private computeSig(m: FactoryViewModel): string {
    const stSig = m.stages.map((s) => `${s.id}:${s.status}:${Math.round(s.busyness * 10)}`).join('|');
    const video = m.stages.find((s) => s.id === 'video');
    const towers = video ? Math.max(1, Math.min(3, video.workstations.length || Math.ceil(video.busyness * 3))) : 1;
    return `${stSig}#t${towers}#c${Math.round(m.globalFlowSpeed * 10)}`;
  }

  private trackTex(tex: Texture): Texture {
    this.texturesToDispose.push(tex);
    return tex;
  }

  private bindInteraction(): void {
    const canvas = this.app.canvas;
    canvas.addEventListener('pointerdown', (e) => {
      this.drag.active = true;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.drag.wx = this.world.x;
      this.drag.wy = this.world.y;
    });
    this.onPointerMove = (e: PointerEvent) => {
      if (!this.drag.active || this.destroyed) return;
      this.world.x = this.drag.wx + (e.clientX - this.drag.x);
      this.world.y = this.drag.wy + (e.clientY - this.drag.y);
    };
    this.onPointerUp = () => {
      this.drag.active = false;
    };
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        const nextScale = Math.max(0.65, Math.min(2.6, this.world.scale.x * factor));
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const wx = (mx - this.world.x) / this.world.scale.x;
        const wy = (my - this.world.y) / this.world.scale.y;
        this.world.scale.set(nextScale);
        this.world.x = mx - wx * nextScale;
        this.world.y = my - wy * nextScale;
      },
      { passive: false },
    );
  }

  public setModel(next: FactoryViewModel): void {
    const sig = this.computeSig(next);
    this.model = next;
    if (sig === this.lastModelSig) return;
    this.lastModelSig = sig;
    this.rebuild();
  }

  public setTheme(next: ThemeMode): void {
    if (this.theme === next) return;
    this.theme = next;
    this.app.renderer.background.color = next === 'night' ? '#10182a' : '#dce9f2';
    this.rebuild();
  }

  public setSelectedStage(id: FactoryStageId | null): void {
    this.selectedStageId = id;
    this.applySpotlight();
  }

  private syncTicker(): void {
    const shouldRun = !this.destroyed && !this.paused && this.visible && !document.hidden;
    if (shouldRun) {
      if (!this.app.ticker.started) this.app.ticker.start();
    } else if (this.app.ticker.started) {
      this.app.ticker.stop();
    }
  }

  public setPaused(p: boolean): void {
    this.paused = p;
    this.syncTicker();
  }

  public setVisible(v: boolean): void {
    this.visible = v;
    this.syncTicker();
  }

  public setSpeed(mul: number): void {
    this.speedMul = mul;
  }

  public resetView(): void {
    const sw = Math.max(this.app.screen.width, 320);
    const sh = Math.max(this.app.screen.height, 260);
    const fit = Math.min((sw * 0.94) / this.boundsW, (sh * 0.82) / this.boundsH);
    const scale = Math.max(0.75, Math.min(1.65, fit));
    this.world.scale.set(scale);
    this.world.x = Math.round(sw / 2 - this.centerOffsetX * scale);
    this.world.y = Math.round(sh / 2 - this.centerOffsetY * scale + 8);
  }

  private applySpotlight(): void {
    const sel = this.selectedStageId;
    for (const item of this.stageFilterables) {
      if (!sel || item.stageId === sel || item.stageId === 'mascot') item.obj.alpha = 1;
      else if (item.stageId === 'belt') item.obj.alpha = 0.72;
      else item.obj.alpha = 0.28;
    }
  }

  private clearWorld(): void {
    this.floorLayer.removeChildren().forEach((c) => c.destroy());
    this.entityLayer.removeChildren().forEach((c) => c.destroy());
    this.fxLayer.removeChildren().forEach((c) => c.destroy());
    this.plaqueLayer.removeChildren().forEach((c) => c.destroy());
    this.texturesToDispose.forEach((t) => t.destroy(true));
    this.texturesToDispose = [];
    this.props = [];
    this.actors = [];
    this.tokens = [];
    this.particles = [];
    this.stageFilterables = [];
  }

  private makeInteractive(obj: Sprite, stageId?: FactoryStageId): void {
    if (!stageId) return;
    obj.eventMode = 'static';
    obj.cursor = 'pointer';
    obj.on('pointertap', (e) => {
      e.stopPropagation();
      this.onSelectStage?.(stageId);
    });
  }

  private addPlaque(text: string, accent: string, gx: number, gy: number, pal: Palette, w = 62): void {
    const sp = new Sprite(this.trackTex(bakePixelPlaque(text, accent, pal, w)));
    sp.anchor.set(0.5, 0.5);
    const pos = isoToScreen(gx, gy);
    sp.x = pos.x;
    sp.y = pos.y;
    sp.zIndex = Math.round((gx + gy) * 10);
    this.plaqueLayer.addChild(sp);
  }

  private addProp(
    id: string,
    frames: Texture[],
    gx: number,
    gy: number,
    fps: number,
    stageId?: FactoryStageId,
  ): void {
    const sp = new Sprite(frames[0]);
    sp.anchor.set(0.5, 0.9);
    const pos = isoToScreen(gx, gy);
    sp.x = pos.x;
    sp.y = pos.y;
    sp.zIndex = Math.round((gx + gy) * 10);
    this.makeInteractive(sp, stageId);
    this.entityLayer.addChild(sp);
    this.props.push({ id, stageId, sprite: sp, frames, fps, gx, gy, phase: Math.random() * 5 });
    if (stageId) this.stageFilterables.push({ stageId, obj: sp });
  }

  private addActor(
    id: string,
    stageId: FactoryStageId,
    look: CharacterLook,
    action: CharAction,
    gx: number,
    gy: number,
    emote?: 'zzz' | 'bolt' | 'fire' | 'star' | 'check',
  ): void {
    const fCount = action === 'idle' || action === 'sleep' ? 2 : 4;
    const frames = Array.from({ length: fCount }, (_, i) => this.trackTex(bakeCharacterFrame(look, action, i, false)));
    const flippedFrames = Array.from({ length: fCount }, (_, i) => this.trackTex(bakeCharacterFrame(look, action, i, true)));
    const sp = new Sprite(frames[0]);
    sp.anchor.set(0.5, 0.95);
    const pos = isoToScreen(gx, gy);
    sp.x = pos.x;
    sp.y = pos.y;
    sp.zIndex = Math.round((gx + gy + 0.55) * 10);
    this.makeInteractive(sp, stageId);
    this.entityLayer.addChild(sp);
    this.stageFilterables.push({ stageId, obj: sp });

    let emoteSp: Sprite | undefined;
    if (emote) {
      emoteSp = new Sprite(this.trackTex(bakeEmoteIcon(emote)));
      emoteSp.anchor.set(0.5, 1);
      emoteSp.x = sp.x;
      emoteSp.y = sp.y - 52;
      emoteSp.zIndex = sp.zIndex + 22;
      this.entityLayer.addChild(emoteSp);
      this.stageFilterables.push({ stageId, obj: emoteSp });
    }

    this.actors.push({
      id,
      stageId,
      sprite: sp,
      emote: emoteSp,
      frames,
      flippedFrames,
      gx,
      gy,
      pathIdx: 0,
      speed: 1,
      action,
      flip: false,
      baseDepthBias: 0.55,
    });
  }

  private buildRoomBase(pal: Palette, cols: number, rows: number, tileFn: (gx: number, gy: number) => Texture): void {
    const skirt = new Graphics();
    const leftBot = isoToScreen(0, rows);
    const frontCorner = isoToScreen(cols, rows);
    const rightBot = isoToScreen(cols, 0);
    const h = 22;
    skirt.poly([
      leftBot.x - HALF_W, leftBot.y,
      frontCorner.x, frontCorner.y + HALF_H,
      frontCorner.x, frontCorner.y + HALF_H + h,
      leftBot.x - HALF_W, leftBot.y + h,
    ]);
    skirt.fill(pal.plinthSideA);
    skirt.stroke({ color: pal.outlineWarm, width: 1.5 });
    skirt.poly([
      frontCorner.x, frontCorner.y + HALF_H,
      rightBot.x + HALF_W, rightBot.y,
      rightBot.x + HALF_W, rightBot.y + h,
      frontCorner.x, frontCorner.y + HALF_H + h,
    ]);
    skirt.fill(pal.plinthSideB);
    skirt.stroke({ color: pal.outlineWarm, width: 1.5 });
    this.floorLayer.addChild(skirt);

    for (let gy = 0; gy < rows; gy += 1) {
      for (let gx = 0; gx < cols; gx += 1) {
        const sp = new Sprite(tileFn(gx, gy));
        sp.anchor.set(0.5, 0.5);
        const pos = isoToScreen(gx, gy);
        sp.x = pos.x;
        sp.y = pos.y;
        this.floorLayer.addChild(sp);
      }
    }

    const wallG = new Graphics();
    const wallH = 66;
    const pTop = isoToScreen(0, 0);
    const pRight = isoToScreen(cols - 1, 0);
    const pLeft = isoToScreen(0, rows - 1);

    wallG.poly([pTop.x, pTop.y - HALF_H, pRight.x + HALF_W, pRight.y, pRight.x + HALF_W, pRight.y - wallH, pTop.x, pTop.y - HALF_H - wallH]);
    wallG.fill(pal.wallRight);
    wallG.stroke({ color: pal.outline, width: 1.5 });

    wallG.poly([pTop.x, pTop.y - HALF_H, pLeft.x - HALF_W, pLeft.y, pLeft.x - HALF_W, pLeft.y - wallH, pTop.x, pTop.y - HALF_H - wallH]);
    wallG.fill(pal.wallLeft);
    wallG.stroke({ color: pal.outline, width: 1.5 });

    wallG.poly([
      pTop.x, pTop.y - HALF_H - wallH,
      pRight.x + HALF_W, pRight.y - wallH,
      pRight.x + HALF_W - 6, pRight.y - wallH - 3,
      pTop.x, pTop.y - HALF_H - wallH - 6,
      pLeft.x - HALF_W + 6, pLeft.y - wallH - 3,
      pLeft.x - HALF_W, pLeft.y - wallH,
    ]);
    wallG.fill(pal.wallTrim);
    wallG.stroke({ color: pal.outline, width: 1 });

    for (let i = 1; i < cols - 2; i += 3) {
      const a = isoToScreen(i, 0);
      const b = isoToScreen(i + 1.6, 0);
      wallG.poly([a.x, a.y - 24, b.x, b.y - 24, b.x, b.y - 54, a.x, a.y - 54]);
      wallG.fill(this.theme === 'night' ? '#244675' : pal.windowSkyTop);
      wallG.stroke({ color: pal.windowFrame, width: 3 });
      if (this.theme === 'night') {
        wallG.circle((a.x + b.x) / 2 - 4, (a.y + b.y) / 2 - 42, 1.5).fill('#fef08a');
        wallG.circle((a.x + b.x) / 2 + 8, (a.y + b.y) / 2 - 36, 1).fill('#ffffff');
      }
    }
    this.floorLayer.addChild(wallG);

    const minX = leftBot.x - HALF_W;
    const maxX = rightBot.x + HALF_W;
    const minY = pTop.y - HALF_H - wallH - 10;
    const maxY = frontCorner.y + HALF_H + h + 8;
    this.boundsW = maxX - minX;
    this.boundsH = maxY - minY;
    this.centerOffsetX = (minX + maxX) / 2;
    this.centerOffsetY = (minY + maxY) / 2;
  }

  private rebuild(): void {
    this.clearWorld();
    const pal = getPalette(this.theme);
    const stageById = new Map(this.model.stages.map((s) => [s.id, s]));

    const cols = 12;
    const rows = 9;
    const tWoodA = this.trackTex(createTileTexture(pal.floorWoodA, pal.floorWoodSeam));
    const tWoodB = this.trackTex(createTileTexture(pal.floorWoodB, pal.floorWoodSeam));
    const tTileA = this.trackTex(createTileTexture(pal.floorTileA, pal.floorTileSeam));
    const tTileB = this.trackTex(createTileTexture(pal.floorTileB, pal.floorTileSeam));
    const tBelt = this.trackTex(createTileTexture(this.theme === 'night' ? '#253145' : '#64748b', pal.outline));

    this.buildRoomBase(pal, cols, rows, (gx, gy) => {
      if ((gy === 4 && gx >= 1 && gx <= 9) || (gy === 5 && (gx === 1 || gx === 9))) return tBelt;
      if (gy <= 3) return (gx + gy) % 2 === 0 ? tWoodA : tWoodB;
      return (gx + gy) % 2 === 0 ? tTileA : tTileB;
    });

    // Brass conveyor rails aligned precisely with gy=4 isometric tile edges
    const railG = new Graphics();
    const beltTL = isoToScreen(0.65, 3.58);
    const beltTR = isoToScreen(9.55, 3.58);
    const beltBL = isoToScreen(0.65, 4.42);
    const beltBR = isoToScreen(9.55, 4.42);
    railG.moveTo(beltTL.x, beltTL.y).lineTo(beltTR.x, beltTR.y).stroke({ color: pal.brassMid, width: 3 });
    railG.moveTo(beltBL.x, beltBL.y).lineTo(beltBR.x, beltBR.y).stroke({ color: pal.brassMid, width: 3 });
    this.floorLayer.addChild(railG);

    // Top Row (Preprod: 1 Research, 2 Script, 3 Assets)
    const sRes = stageById.get('research');
    this.addProp('st-research', [0, 1].map((f) => this.trackTex(bakeResearchDesk(pal, f))), 2.0, 1.9, sRes?.status === 'idle' ? 1 : 3, 'research');
    this.addPlaque('① 调研', accentForStatus(sRes?.status ?? 'idle', '#4a7fa8', pal), 2.0, 3.16, pal, 58);

    const sScr = stageById.get('script');
    this.addProp('st-script', [0, 1, 2, 3].map((f) => this.trackTex(bakeScriptStamp(pal, f))), 5.1, 1.9, sScr?.status === 'idle' ? 1 : 3.5, 'script');
    this.addPlaque('② 脚本', accentForStatus(sScr?.status ?? 'idle', '#d97b59', pal), 5.1, 3.16, pal, 58);

    const sAss = stageById.get('assets');
    this.addProp('st-assets', [0, 1, 2, 3, 4].map((f) => this.trackTex(bakePapercutTheatre(pal, f))), 8.1, 1.9, sAss?.status === 'idle' ? 1 : 3.2, 'assets');
    this.addPlaque('③ 剪纸', accentForStatus(sAss?.status ?? 'idle', '#14b886', pal), 8.1, 3.16, pal, 58);

    // Compliance Laser Gate + Owl cleanly positioned far right on U-turn (gx=10.2, gy=4.3) — zero overlap with ③ 剪纸!
    const gateFrames = [0, 1, 2, 3].map((f) => this.trackTex(bakeComplianceGate(pal, f)));
    this.addProp('gate', gateFrames, 10.15, 4.15, 4, 'script');
    const owlFrames = [0, 1, 2, 3].map((f) => this.trackTex(bakeOwlFrame(f)));
    const owlSp = new Sprite(owlFrames[0]);
    owlSp.anchor.set(0.5, 1);
    const ovPos = isoToScreen(10.15, 4.15);
    owlSp.x = ovPos.x;
    owlSp.y = ovPos.y - 44;
    owlSp.zIndex = 36;
    this.entityLayer.addChild(owlSp);
    this.props.push({ id: 'owl-ac', sprite: owlSp, frames: owlFrames, fps: 3, gx: 10.15, gy: 4.15, phase: 0 });

    // Bottom Row (Production: 4 Audio, 5 SRT, 6 Video Render Towers, 7 Cover Easel, 8 Publish)
    const sAud = stageById.get('audio');
    this.addProp('st-audio', [0, 1, 2, 3].map((f) => this.trackTex(bakeAudioBooth(pal, f))), 9.4, 6.2, sAud?.status === 'idle' ? 1 : 5, 'audio');
    this.addPlaque('④ 配音', accentForStatus(sAud?.status ?? 'idle', '#f43f5e', pal), 9.4, 7.62, pal, 58);

    const sSrt = stageById.get('srt');
    this.addProp('st-srt', [0, 1, 2, 3].map((f) => this.trackTex(bakeSrtDesk(pal, f))), 7.3, 6.2, sSrt?.status === 'idle' ? 1 : 4, 'srt');
    this.addPlaque('⑤ 字幕', accentForStatus(sSrt?.status ?? 'idle', '#6a72b5', pal), 7.3, 7.62, pal, 58);

    const sVid = stageById.get('video');
    const renderTowers = sVid
      ? Math.max(1, Math.min(3, sVid.workstations.length || Math.ceil(Math.max(0.2, sVid.busyness) * 3)))
      : 3;
    const gpuState: 'free' | 'active' | 'hold' =
      sVid?.status === 'idle' ? 'free' : sVid?.status === 'error' ? 'hold' : 'active';
    const gpuFrames = [0, 1, 2, 3].map((f) =>
      this.trackTex(bakeGpuPod(pal, '#e69b22', Math.max(0.2, sVid?.busyness ?? 0.75), gpuState, f)),
    );
    const towerCoords: Array<[number, number]> = [
      [5.5, 5.95],
      [4.9, 6.28],
      [4.3, 6.6],
    ];
    for (let i = 0; i < renderTowers; i += 1) {
      const [tx, ty] = towerCoords[i]!;
      this.addProp(`st-video-${i}`, gpuFrames, tx, ty, gpuState === 'active' ? 6 : 1.5, 'video');
    }
    this.addPlaque('⑥ 渲染', accentForStatus(sVid?.status ?? 'idle', '#e69b22', pal), 4.95, 7.72, pal, 58);

    const sCov = stageById.get('cover');
    this.addProp('st-cover', [0, 1].map((f) => this.trackTex(bakeCoverEasel(pal, f))), 3.0, 6.25, sCov?.status === 'idle' ? 1 : 2.5, 'cover');
    this.addPlaque('⑦ 封面', accentForStatus(sCov?.status ?? 'idle', '#a855f7', pal), 3.0, 7.62, pal, 58);

    const sPub = stageById.get('publish');
    this.addProp('st-publish', [0, 1, 2, 3].map((f) => this.trackTex(bakePublishTerminal(pal, f))), 1.35, 6.25, sPub?.status === 'idle' ? 1 : 4, 'publish');
    this.addPlaque('⑧ 发布', accentForStatus(sPub?.status ?? 'idle', '#2b8ce6', pal), 1.35, 7.62, pal, 58);

    // Dynamic Staff Actors mapped to real stage statuses
    const aRes = actionForStage(sRes, 'type');
    this.addActor('w-research', 'research', { shirt: '#4a7fa8', hair: '#3b2820', skin: '#fce0c8', coat: false, style: 'spiky', glasses: true }, aRes.action, 2.35, 2.56, aRes.emote);

    const aScr = actionForStage(sScr, 'type');
    this.addActor('w-script', 'script', { shirt: '#d97b59', hair: '#2c1e16', skin: '#fde6d2', coat: false, style: 'bob', glasses: true }, aScr.action, 5.1, 2.56, aScr.emote);

    const aAss = actionForStage(sAss, 'idle');
    this.addActor('w-assets', 'assets', { shirt: '#14b886', hair: '#25352e', skin: '#fce2cd', coat: true, style: 'beret' }, aAss.action, 8.15, 2.56, aAss.emote);

    const aAud = actionForStage(sAud, 'idle');
    this.addActor('w-audio', 'audio', { shirt: '#f43f5e', hair: '#382330', skin: '#fce0c8', coat: false, style: 'headphones' }, aAud.action, 9.4, 7.05, aAud.emote);

    const aVid = actionForStage(sVid, 'fan');
    this.addActor('w-video', 'video', { shirt: '#e69b22', hair: '#4a3222', skin: '#fae0c8', coat: true, style: 'spiky' }, aVid.action, 5.65, 7.05, aVid.emote);

    const aPub = actionForStage(sPub, 'cheer');
    this.addActor('w-publish', 'publish', { shirt: '#2b8ce6', hair: '#1e293b', skin: '#fde6d2', coat: false, style: 'ponytail' }, aPub.action, 1.55, 7.08, aPub.emote);

    // Patrol Rabbit Courier right across central promenade
    const rabR = [0, 1].map((f) => this.trackTex(bakeRabbitFrame(f, false)));
    const rabL = [0, 1].map((f) => this.trackTex(bakeRabbitFrame(f, true)));
    const rabSp = new Sprite(rabR[0]);
    rabSp.anchor.set(0.5, 0.9);
    this.entityLayer.addChild(rabSp);
    this.actors.push({
      id: 'rabbit-courier',
      stageId: 'mascot',
      sprite: rabSp,
      frames: rabR,
      flippedFrames: rabL,
      gx: 4.5,
      gy: 3.35,
      path: [[1.6, 3.35], [8.8, 3.35]],
      pathIdx: 0,
      speed: 1.0 + Math.min(1.2, this.model.globalFlowSpeed * 0.9),
      action: 'walk',
      flip: false,
      baseDepthBias: 0.4,
    });

    // 5-Stage Morphing Work Tokens gliding along conveyor belt scaled to real flow speed
    const tokenTexs = ([0, 1, 2, 3, 4] as const).map((st) => this.trackTex(bakeWorkToken(st)));
    const tokenCnt = Math.max(3, Math.min(7, this.model.totalActive > 0 ? 5 + (this.model.isActivelySyncing ? 1 : 0) : 3));
    const baseSpeed = 0.08 + Math.min(0.16, this.model.globalFlowSpeed * 0.09);
    for (let i = 0; i < tokenCnt; i += 1) {
      const sp = new Sprite(tokenTexs[i % 5]);
      sp.anchor.set(0.5, 0.85);
      this.entityLayer.addChild(sp);
      this.tokens.push({ sprite: sp, progress: i / tokenCnt, speed: baseSpeed, tokenTextures: tokenTexs });
      this.stageFilterables.push({ stageId: 'belt', obj: sp });
    }

    // Framing campus trees
    const treeTex = [this.trackTex(bakeCampusTree(pal))];
    this.addProp('ac-tree-1', treeTex, 0.25, 7.65, 1);
    this.addProp('ac-tree-2', treeTex, 10.65, 7.15, 1);

    this.applySpotlight();
  }

  private spawnParticle(x: number, y: number, color: number): void {
    if (this.particles.length > 42) return;
    const g = new Graphics();
    g.rect(0, 0, 3, 3).fill(color);
    g.x = x;
    g.y = y;
    this.fxLayer.addChild(g);
    this.particles.push({
      g,
      x,
      y,
      vx: (Math.random() - 0.5) * 10,
      vy: -15 - Math.random() * 10,
      life: 0,
      maxLife: 0.95 + Math.random() * 0.45,
    });
  }

  private tick(dt: number): void {
    this.simTime += dt;

    for (const pr of this.props) {
      if (pr.frames.length > 1) {
        const idx = Math.floor((this.simTime + pr.phase) * pr.fps) % pr.frames.length;
        if (pr.sprite.texture !== pr.frames[idx]) pr.sprite.texture = pr.frames[idx]!;
      }
      if (pr.stageId === 'video' && Math.random() < dt * 0.7) {
        const pos = isoToScreen(pr.gx, pr.gy);
        this.spawnParticle(pos.x + (Math.random() - 0.5) * 14, pos.y - 34, 0xfbbf24);
      }
    }

    for (const ac of this.actors) {
      if (ac.path && ac.path.length >= 2) {
        const target = ac.path[ac.pathIdx]!;
        const dx = target[0] - ac.gx;
        const dy = target[1] - ac.gy;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.08) ac.pathIdx = (ac.pathIdx + 1) % ac.path.length;
        else {
          const step = Math.min(dist, ac.speed * dt);
          ac.gx += (dx / dist) * step;
          ac.gy += (dy / dist) * step;
          ac.flip = dx - dy < 0;
        }
      }
      const pos = isoToScreen(ac.gx, ac.gy);
      ac.sprite.x = Math.round(pos.x);
      ac.sprite.y = Math.round(pos.y);
      ac.sprite.zIndex = Math.round((ac.gx + ac.gy + ac.baseDepthBias) * 10);
      const bank = ac.flip ? ac.flippedFrames : ac.frames;
      const fIdx = Math.floor(this.simTime * (ac.action === 'type' || ac.action === 'fan' ? 7 : 4.5)) % bank.length;
      if (ac.sprite.texture !== bank[fIdx]) ac.sprite.texture = bank[fIdx]!;
      if (ac.emote) {
        ac.emote.x = ac.sprite.x;
        ac.emote.y = Math.round(ac.sprite.y - 52 + Math.sin(this.simTime * 3.4 + ac.gx) * 3);
        ac.emote.zIndex = ac.sprite.zIndex + 22;
      }
    }

    for (const tk of this.tokens) {
      tk.progress = (tk.progress + tk.speed * dt) % 1;
      const gx = 1.2 + tk.progress * 8.2;
      const pos = isoToScreen(gx, 4.0);
      tk.sprite.x = Math.round(pos.x);
      tk.sprite.y = Math.round(pos.y);
      tk.sprite.zIndex = Math.round((gx + 4.25) * 10);
      const stIdx = Math.min(4, Math.floor(tk.progress * 5));
      if (tk.sprite.texture !== tk.tokenTextures[stIdx]) tk.sprite.texture = tk.tokenTextures[stIdx]!;
    }

    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const pt = this.particles[i]!;
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        pt.g.destroy();
        this.particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.g.x = pt.x;
      pt.g.y = pt.y;
      pt.g.alpha = 1 - pt.life / pt.maxLife;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.syncTicker();
    if (this.onVisibilityChange) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.onVisibilityChange = null;
    }
    if (this.onPointerMove) {
      window.removeEventListener('pointermove', this.onPointerMove);
      this.onPointerMove = null;
    }
    if (this.onPointerUp) {
      window.removeEventListener('pointerup', this.onPointerUp);
      this.onPointerUp = null;
    }
    this.resizeObserver?.disconnect();
    this.clearWorld();
    this.app.destroy(true, { children: true });
  }
}
