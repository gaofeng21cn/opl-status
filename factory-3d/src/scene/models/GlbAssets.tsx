import { useEffect, useMemo, useRef } from 'react';
import { Billboard, useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { FactoryStageId, StageStatus } from '../../data/types.ts';

const BASE = import.meta.env.BASE_URL;
export const ASSET_VERSION = '20261224v2';

export const MODEL_PATHS = {
  worker: `${BASE}models/worker.glb?v=${ASSET_VERSION}`,
  papercutTheatre: `${BASE}models/papercut_theatre.glb?v=${ASSET_VERSION}`,
  gpuTower: `${BASE}models/gpu_tower.glb?v=${ASSET_VERSION}`,
  studioMic: `${BASE}models/studio_mic.glb?v=${ASSET_VERSION}`,
  deskLamp: `${BASE}models/desk_lamp.glb?v=${ASSET_VERSION}`,
  bookshelf: `${BASE}models/bookshelf.glb?v=${ASSET_VERSION}`,
  publishTerminal: `${BASE}models/publish_terminal.glb?v=${ASSET_VERSION}`,
  ledgerOwl: `${BASE}models/ledger_owl.glb?v=${ASSET_VERSION}`,
  xunxunRabbit: `${BASE}models/xunxun_rabbit.glb?v=${ASSET_VERSION}`,
  researchDesk: `${BASE}models/research_desk.glb?v=${ASSET_VERSION}`,
  scriptDesk: `${BASE}models/script_desk.glb?v=${ASSET_VERSION}`,
  craftBench: `${BASE}models/craft_bench.glb?v=${ASSET_VERSION}`,
  audioBooth: `${BASE}models/audio_booth.glb?v=${ASSET_VERSION}`,
  srtConsole: `${BASE}models/srt_console.glb?v=${ASSET_VERSION}`,
  vaultNasScanner: `${BASE}models/vault_nas_scanner.glb?v=${ASSET_VERSION}`,
  workshopPlanter: `${BASE}models/workshop_planter.glb?v=${ASSET_VERSION}`,
  complianceGate: `${BASE}models/compliance_gate.glb?v=${ASSET_VERSION}`,
} as const;

Object.values(MODEL_PATHS).forEach((p) => {
  useGLTF.preload(p);
});

interface MaterialPatch {
  color?: string;
  emissive?: string;
  emissiveIntensity?: number;
}

function cloneAndPrepare(
  source: THREE.Object3D,
  materialPatches?: Record<string, MaterialPatch>,
): THREE.Object3D {
  const cloned = source.clone(true);
  cloned.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      const hasColorAttr = Boolean(obj.geometry?.getAttribute('color'));
      const prepareMat = (m: THREE.Material): THREE.Material => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const patch = materialPatches?.[m.name];
        if (!patch && m.vertexColors === hasColorAttr) return m;
        const next = m.clone();
        next.vertexColors = hasColorAttr;
        if (patch?.color) next.color.set(patch.color);
        if (patch?.emissive) next.emissive.set(patch.emissive);
        if (patch?.emissiveIntensity !== undefined) {
          next.emissiveIntensity = patch.emissiveIntensity;
        }
        next.needsUpdate = true;
        return next;
      };
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map(prepareMat);
      } else if (obj.material) {
        obj.material = prepareMat(obj.material);
      }
    }
  });
  return cloned;
}

type EmoteKind = 'none' | 'sparkle' | 'sprint' | 'alert' | 'sleep';

function createEmoteTexture(kind: Exclude<EmoteKind, 'none'>, isNight: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 96, 96);
    const bgMap: Record<Exclude<EmoteKind, 'none'>, string> = {
      sparkle: isNight ? 'rgba(16, 185, 129, 0.95)' : 'rgba(255, 252, 240, 0.96)',
      sprint: isNight ? 'rgba(245, 158, 11, 0.94)' : 'rgba(255, 247, 230, 0.97)',
      alert: 'rgba(239, 68, 68, 0.96)',
      sleep: isNight ? 'rgba(30, 41, 59, 0.90)' : 'rgba(241, 245, 249, 0.94)',
    };
    const borderMap: Record<Exclude<EmoteKind, 'none'>, string> = {
      sparkle: '#10b981',
      sprint: '#f59e0b',
      alert: '#fecaca',
      sleep: '#94a3b8',
    };

    ctx.fillStyle = bgMap[kind];
    ctx.strokeStyle = borderMap[kind];
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(48, 42, 31, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(40, 70);
    ctx.lineTo(48, 84);
    ctx.lineTo(56, 70);
    ctx.closePath();
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (kind === 'sparkle') {
      ctx.fillStyle = isNight ? '#ffffff' : '#059669';
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.fillText('★', 48, 43);
    } else if (kind === 'sprint') {
      ctx.fillStyle = isNight ? '#ffffff' : '#d97706';
      ctx.font = '800 34px system-ui, sans-serif';
      ctx.fillText('⚡', 48, 44);
    } else if (kind === 'alert') {
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 38px system-ui, sans-serif';
      ctx.fillText('!', 48, 44);
    } else {
      ctx.fillStyle = isNight ? '#cbd5e1' : '#64748b';
      ctx.font = '700 24px system-ui, sans-serif';
      ctx.fillText('zZ', 48, 43);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface GlbWorkerProps {
  position: [number, number, number];
  rotationY?: number;
  role?: FactoryStageId;
  shirtColor: string;
  hairColor?: string;
  hasHeadset?: boolean;
  status: StageStatus;
  flowSpeed: number;
  paused: boolean;
  reducedMotion: boolean;
  isNight?: boolean;
  celebrateKey?: string | number | null;
  phaseOffset?: number;
}

export function GlbWorker({
  position,
  rotationY = 0,
  role = 'research',
  shirtColor,
  hairColor = '#2a2e35',
  hasHeadset = false,
  status,
  flowSpeed,
  paused,
  reducedMotion,
  isNight = false,
  celebrateKey = null,
  phaseOffset = 0,
}: GlbWorkerProps) {
  const { scene } = useGLTF(MODEL_PATHS.worker);
  const rootGroupRef = useRef<THREE.Group>(null);
  const emoteMeshRef = useRef<THREE.Mesh>(null);
  const clockRef = useRef(phaseOffset * 3.1);
  const blinkTimerRef = useRef(1.2 + (phaseOffset % 1.9));
  const hopTimerRef = useRef(0);
  const lastCelebrateRef = useRef<string | number | null>(celebrateKey);

  useEffect(() => {
    if (celebrateKey !== null && celebrateKey !== lastCelebrateRef.current) {
      lastCelebrateRef.current = celebrateKey;
      hopTimerRef.current = 0.95;
    }
  }, [celebrateKey]);

  const rigged = useMemo(() => {
    const root = cloneAndPrepare(scene, {
      WorkerShirt: { color: shirtColor },
      WorkerHair: { color: hairColor },
    });
    const headset = root.getObjectByName('Headset');
    if (headset) headset.visible = hasHeadset;
    return {
      root,
      torso: root.getObjectByName('Torso'),
      head: root.getObjectByName('Head'),
      eyes: root.getObjectByName('Eyes'),
      leftArm: root.getObjectByName('LeftArm'),
      rightArm: root.getObjectByName('RightArm'),
      leftLeg: root.getObjectByName('LeftLeg'),
      rightLeg: root.getObjectByName('RightLeg'),
    };
  }, [scene, shirtColor, hairColor, hasHeadset]);

  const isWorking = status === 'active' || status === 'busy';

  const emoteKind: EmoteKind =
    status === 'error'
      ? 'alert'
      : hopTimerRef.current > 0.05
        ? 'sparkle'
        : status === 'busy'
          ? 'sprint'
          : status === 'idle' && isNight
            ? 'sleep'
            : 'none';

  const emoteTex = useMemo(() => {
    if (emoteKind === 'none') return null;
    return createEmoteTexture(emoteKind, isNight);
  }, [emoteKind, isNight]);

  useEffect(() => {
    return () => {
      emoteTex?.dispose();
    };
  }, [emoteTex]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!paused && !reducedMotion) {
      const speedMul = isWorking ? Math.min(1.75, Math.max(0.85, flowSpeed)) : 0.34;
      clockRef.current += dt * speedMul * 4.2;
      blinkTimerRef.current -= dt;
      if (blinkTimerRef.current <= -0.15) {
        blinkTimerRef.current = 2.4 + ((Math.sin(clockRef.current * 1.37) + 1) * 1.35);
      }
      if (hopTimerRef.current > 0) {
        hopTimerRef.current = Math.max(0, hopTimerRef.current - dt);
      }
    }

    const t = clockRef.current;
    const grp = rootGroupRef.current;

    if (rigged.eyes) {
      const blinking = blinkTimerRef.current <= 0 && blinkTimerRef.current > -0.15;
      const targetEyeY = status === 'idle' && isNight ? 0.18 : blinking ? 0.08 : 1.0;
      rigged.eyes.scale.y = THREE.MathUtils.damp(rigged.eyes.scale.y, targetEyeY, 28, dt);
    }

    const breath = Math.sin(t * 0.75);
    if (rigged.torso) {
      rigged.torso.scale.set(
        1 - breath * 0.016,
        1 + breath * 0.024,
        1 - breath * 0.016,
      );
    }

    let posOffsetX = 0;
    let posOffsetZ = 0;
    let posOffsetY = 0;
    let yawOffset = 0;
    let torsoPitch = isWorking ? 0.1 : Math.sin(t * 0.4) * 0.02;
    let torsoRoll = 0;
    let headPitch = isWorking ? 0.06 : 0;
    let headYaw = Math.sin(t * 0.28) * 0.12;
    let headRoll = 0;
    let armLPitch = -0.16;
    let armRPitch = -0.16;
    let armLRoll = 0;
    let armRRoll = 0;
    let legLPitch = 0;
    let legRPitch = 0;

    if (isWorking && !paused && !reducedMotion) {
      switch (role) {
        case 'research': {
          const cycle = (t * 0.22) % (Math.PI * 2);
          const browseBook = Math.max(0, Math.sin(cycle) - 0.38) / 0.62;
          yawOffset = browseBook * 0.68;
          torsoPitch = 0.12 - browseBook * 0.14;
          headPitch = 0.14 - browseBook * 0.26;
          headYaw = -browseBook * 0.22 + Math.sin(t * 0.6) * 0.08;
          armLPitch = -0.58 - browseBook * 0.55 + Math.sin(t * 1.1) * 0.12;
          armRPitch = -0.62 + Math.cos(t * 1.3) * 0.18;
          break;
        }
        case 'script': {
          torsoPitch = 0.12 + Math.sin(t * 0.9) * 0.025;
          headYaw = Math.sin(t * 0.52) * 0.28;
          headPitch = 0.04 + Math.sin(t * 0.35) * 0.1;
          armLPitch = -0.74 + Math.sin(t * 3.8) * 0.14;
          armRPitch = -0.74 - Math.sin(t * 3.8) * 0.14;
          break;
        }
        case 'assets': {
          const admire = Math.max(0, Math.sin(t * 0.24) - 0.55) / 0.45;
          yawOffset = -admire * 0.52;
          torsoPitch = 0.18 * (1 - admire * 0.7);
          headPitch = 0.16 * (1 - admire * 0.8);
          headRoll = Math.sin(t * 0.7) * 0.06;
          armLPitch = -0.65;
          armRPitch = -0.82 + Math.sin(t * 1.9) * 0.16;
          armRRoll = Math.cos(t * 1.9) * 0.22;
          break;
        }
        case 'audio': {
          const beat = Math.sin(t * 1.65);
          torsoRoll = Math.sin(t * 0.82) * 0.05;
          headPitch = 0.05 + Math.abs(beat) * 0.13;
          headRoll = Math.sin(t * 0.82) * 0.1;
          armLPitch = -0.62 + Math.sin(t * 1.1) * 0.16;
          armRPitch = -0.45;
          legRPitch = Math.max(0, beat) * 0.22;
          break;
        }
        case 'srt': {
          const sweep = Math.sin(t * 0.65);
          headYaw = -sweep * 0.3;
          headPitch = 0.07;
          armLPitch = -0.58;
          armRPitch = -0.72 + Math.sin(t * 2.2) * 0.15;
          break;
        }
        case 'video': {
          const patrolPhase = t * 0.24;
          const rawSlide = Math.sin(patrolPhase);
          const velocity = Math.cos(patrolPhase);
          posOffsetX = (rawSlide - 0.65) * 0.72;
          const isWalking = Math.abs(velocity) > 0.28;
          if (isWalking) {
            yawOffset = velocity > 0 ? -0.55 : 0.55;
            const stride = Math.sin(t * 2.6);
            legLPitch = stride * 0.44;
            legRPitch = -stride * 0.44;
            armLPitch = -0.35 - stride * 0.32;
            armRPitch = -0.35 + stride * 0.32;
            posOffsetY = Math.abs(Math.cos(t * 2.6)) * 0.028;
          } else {
            torsoPitch = 0.06;
            headPitch = -0.14;
            armRPitch = -0.88 + Math.sin(t * 2.0) * 0.12;
            armLPitch = -0.52;
          }
          break;
        }
        case 'cover': {
          const checkNas = Math.sin(t * 0.42);
          yawOffset = -checkNas * 0.42;
          headPitch = 0.05 + Math.sin(t * 1.2) * 0.07;
          armLPitch = -0.64 + Math.sin(t * 1.5) * 0.2;
          armRPitch = -0.64 - Math.sin(t * 1.5) * 0.2;
          break;
        }
        case 'publish': {
          const lookUp = Math.max(0, Math.sin(t * 0.34) - 0.6) / 0.4;
          torsoPitch = 0.1 * (1 - lookUp);
          headPitch = 0.08 - lookUp * 0.32;
          headYaw = Math.sin(t * 0.5) * 0.14;
          armLPitch = -0.7 + Math.sin(t * 2.1) * 0.22;
          armRPitch = -0.7 - Math.sin(t * 2.1) * 0.22;
          break;
        }
      }
    }

    if (hopTimerRef.current > 0) {
      const p = 1 - hopTimerRef.current / 0.95;
      const hopArc = Math.sin(Math.min(1, p * 1.35) * Math.PI);
      posOffsetY += Math.max(0, hopArc) * 0.16;
      armLPitch = -2.35 + Math.sin(p * Math.PI * 4) * 0.2;
      armRPitch = -2.35 - Math.sin(p * Math.PI * 4) * 0.2;
      headPitch = -0.15;
    }

    if (grp) {
      grp.position.set(
        position[0] + posOffsetX,
        position[1] + posOffsetY,
        position[2] + posOffsetZ,
      );
      grp.rotation.y = THREE.MathUtils.damp(grp.rotation.y, rotationY + yawOffset, 10, dt);
    }

    if (rigged.torso) {
      rigged.torso.rotation.x = THREE.MathUtils.damp(rigged.torso.rotation.x, torsoPitch, 12, dt);
      rigged.torso.rotation.z = THREE.MathUtils.damp(rigged.torso.rotation.z, torsoRoll, 12, dt);
    }
    if (rigged.head) {
      rigged.head.rotation.x = THREE.MathUtils.damp(rigged.head.rotation.x, headPitch, 12, dt);
      rigged.head.rotation.y = THREE.MathUtils.damp(rigged.head.rotation.y, headYaw, 12, dt);
      rigged.head.rotation.z = THREE.MathUtils.damp(rigged.head.rotation.z, headRoll, 12, dt);
    }
    if (rigged.leftArm) {
      rigged.leftArm.rotation.x = THREE.MathUtils.damp(rigged.leftArm.rotation.x, armLPitch, 14, dt);
      rigged.leftArm.rotation.z = THREE.MathUtils.damp(rigged.leftArm.rotation.z, armLRoll, 14, dt);
    }
    if (rigged.rightArm) {
      rigged.rightArm.rotation.x = THREE.MathUtils.damp(rigged.rightArm.rotation.x, armRPitch, 14, dt);
      rigged.rightArm.rotation.z = THREE.MathUtils.damp(rigged.rightArm.rotation.z, armRRoll, 14, dt);
    }
    if (rigged.leftLeg) {
      rigged.leftLeg.rotation.x = THREE.MathUtils.damp(rigged.leftLeg.rotation.x, legLPitch, 16, dt);
    }
    if (rigged.rightLeg) {
      rigged.rightLeg.rotation.x = THREE.MathUtils.damp(rigged.rightLeg.rotation.x, legRPitch, 16, dt);
    }

    if (emoteMeshRef.current) {
      emoteMeshRef.current.position.y = 0.98 + Math.sin(t * 1.4) * 0.035;
    }
  });

  return (
    <group ref={rootGroupRef} position={position} rotation={[0, rotationY, 0]}>
      <primitive object={rigged.root} />
      {emoteTex && (
        <Billboard position={[0, 0.98, 0]}>
          <mesh ref={emoteMeshRef}>
            <planeGeometry args={[0.32, 0.32]} />
            <meshBasicMaterial map={emoteTex} transparent depthWrite={false} />
          </mesh>
        </Billboard>
      )}
    </group>
  );
}

export function GlbPapercutTheatre({
  position = [0, 0, 0],
  rotationY = 0,
  scale = 1,
  active = true,
  flowSpeed = 1,
  paused = false,
  reducedMotion = false,
}: {
  position?: [number, number, number];
  rotationY?: number;
  scale?: number;
  active?: boolean;
  flowSpeed?: number;
  paused?: boolean;
  reducedMotion?: boolean;
}) {
  const { scene } = useGLTF(MODEL_PATHS.papercutTheatre);
  const timeRef = useRef(0);

  const stageNodes = useMemo(() => {
    const root = cloneAndPrepare(scene);
    const moon = root.getObjectByName('Moon');
    return {
      root,
      moon,
      mountains: root.getObjectByName('LayerMountains'),
      bridge: root.getObjectByName('LayerBridge'),
      boat: root.getObjectByName('LayerBoat'),
      coralL: root.getObjectByName('LayerCoralL'),
      coralR: root.getObjectByName('LayerCoralR'),
      baseMoonY: moon?.position.y ?? 0.77,
      baseBoatX: root.getObjectByName('LayerBoat')?.position.x ?? 0,
      baseBoatY: root.getObjectByName('LayerBoat')?.position.y ?? 0.14,
      baseCoralLX: root.getObjectByName('LayerCoralL')?.position.x ?? -0.4,
      baseCoralRX: root.getObjectByName('LayerCoralR')?.position.x ?? 0.4,
    };
  }, [scene]);

  useFrame((_, rawDelta) => {
    if (paused || reducedMotion || !active) return;
    const dt = Math.min(rawDelta, 0.05);
    timeRef.current += dt * (0.75 + flowSpeed * 0.45);
    const t = timeRef.current;

    if (stageNodes.moon) {
      stageNodes.moon.position.y = stageNodes.baseMoonY + Math.sin(t * 1.1) * 0.022;
    }
    if (stageNodes.mountains) {
      stageNodes.mountains.position.x = Math.sin(t * 0.65) * 0.022;
    }
    if (stageNodes.bridge) {
      stageNodes.bridge.position.x = -Math.sin(t * 0.85) * 0.032;
    }
    if (stageNodes.boat) {
      stageNodes.boat.position.x = stageNodes.baseBoatX + Math.sin(t * 0.95) * 0.22;
      stageNodes.boat.position.y = stageNodes.baseBoatY + Math.sin(t * 2.4) * 0.012;
      stageNodes.boat.rotation.z = Math.cos(t * 1.9) * 0.055;
    }
    if (stageNodes.coralL) {
      stageNodes.coralL.position.x = stageNodes.baseCoralLX + Math.sin(t * 1.3) * 0.024;
    }
    if (stageNodes.coralR) {
      stageNodes.coralR.position.x = stageNodes.baseCoralRX - Math.sin(t * 1.3) * 0.024;
    }
  });

  return (
    <primitive
      object={stageNodes.root}
      position={position}
      rotation={[0, rotationY, 0]}
      scale={scale}
    />
  );
}

export function GlbGpuTower({
  position = [0, 0, 0],
  scale = 1,
  active = false,
  busy = false,
  paused = false,
  reducedMotion = false,
}: {
  position?: [number, number, number];
  scale?: number;
  active?: boolean;
  busy?: boolean;
  paused?: boolean;
  reducedMotion?: boolean;
}) {
  const { scene } = useGLTF(MODEL_PATHS.gpuTower);
  const { root, rotor } = useMemo(() => {
    const cloned = cloneAndPrepare(scene);
    return {
      root: cloned,
      rotor: cloned.getObjectByName('TowerRotor'),
    };
  }, [scene]);

  useFrame((_, rawDelta) => {
    if (!rotor || !active || paused || reducedMotion) return;
    const dt = Math.min(rawDelta, 0.05);
    rotor.rotation.y += dt * (busy ? 12.5 : 7.0);
  });

  return <primitive object={root} position={position} scale={scale} />;
}

export function GlbStudioMic({
  position = [0, 0, 0],
  scale = 1,
}: {
  position?: [number, number, number];
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.studioMic);
  const obj = useMemo(() => cloneAndPrepare(scene), [scene]);
  return <primitive object={obj} position={position} scale={scale} />;
}

export function GlbDeskLamp({
  position = [0, 0, 0],
  rotationY = 0,
  isLit = true,
  isNight = false,
  scale = 1,
}: {
  position?: [number, number, number];
  rotationY?: number;
  isLit?: boolean;
  isNight?: boolean;
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.deskLamp);
  const obj = useMemo(
    () =>
      cloneAndPrepare(scene, {
        LampBulb: {
          emissive: '#ffbe66',
          emissiveIntensity: isLit ? (isNight ? 2.8 : 1.1) : 0.08,
        },
      }),
    [scene, isLit, isNight],
  );
  return <primitive object={obj} position={position} rotation={[0, rotationY, 0]} scale={scale} />;
}

function createStaticGlbComponent(pathKey: keyof typeof MODEL_PATHS) {
  return function StaticGlbAsset({
    position = [0, 0, 0],
    rotationY = 0,
    scale = 1,
  }: {
    position?: [number, number, number];
    rotationY?: number;
    scale?: number;
  }) {
    const { scene } = useGLTF(MODEL_PATHS[pathKey]);
    const obj = useMemo(() => cloneAndPrepare(scene), [scene]);
    return <primitive object={obj} position={position} rotation={[0, rotationY, 0]} scale={scale} />;
  };
}

export const GlbBookshelf = createStaticGlbComponent('bookshelf');
export const GlbResearchDesk = createStaticGlbComponent('researchDesk');
export const GlbScriptDesk = createStaticGlbComponent('scriptDesk');
export const GlbCraftBench = createStaticGlbComponent('craftBench');
export const GlbAudioBooth = createStaticGlbComponent('audioBooth');
export const GlbSrtConsole = createStaticGlbComponent('srtConsole');
export const GlbVaultNasScanner = createStaticGlbComponent('vaultNasScanner');
export const GlbWorkshopPlanter = createStaticGlbComponent('workshopPlanter');
export const GlbComplianceGate = createStaticGlbComponent('complianceGate');

export function GlbPublishTerminal({
  position = [0, 0, 0],
  accentColor,
  active,
  flowSpeed = 1,
  paused = false,
  reducedMotion = false,
  isNight,
  scale = 1,
}: {
  position?: [number, number, number];
  accentColor: string;
  active: boolean;
  flowSpeed?: number;
  paused?: boolean;
  reducedMotion?: boolean;
  isNight: boolean;
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.publishTerminal);
  const wave1Ref = useRef<THREE.Mesh>(null);
  const wave2Ref = useRef<THREE.Mesh>(null);
  const clockRef = useRef(0);

  const nodes = useMemo(() => {
    const root = cloneAndPrepare(scene, {
      ChannelAccent: {
        color: accentColor,
        emissive: accentColor,
        emissiveIntensity: active ? (isNight ? 1.25 : 0.62) : 0.12,
      },
      BeaconTip: {
        color: active ? '#34d399' : '#64748b',
        emissive: active ? '#10b981' : '#000000',
        emissiveIntensity: active ? (isNight ? 2.4 : 1.35) : 0,
      },
    });
    return {
      root,
      reelL: root.getObjectByName('ReelL'),
      reelR: root.getObjectByName('ReelR'),
      dish: root.getObjectByName('DishAssembly'),
    };
  }, [scene, accentColor, active, isNight]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!active || paused || reducedMotion) return;
    const spd = Math.max(0.75, flowSpeed);
    clockRef.current += dt * spd;
    const t = clockRef.current;

    if (nodes.reelL) nodes.reelL.rotation.z -= dt * (2.6 + spd * 1.4);
    if (nodes.reelR) nodes.reelR.rotation.z -= dt * (2.2 + spd * 1.2);
    if (nodes.dish) {
      nodes.dish.rotation.y = Math.sin(t * 0.9) * 0.3;
    }

    [wave1Ref.current, wave2Ref.current].forEach((mesh, idx) => {
      if (!mesh) return;
      const phase = (t * 0.65 + idx * 0.5) % 1;
      const s = 0.25 + phase * 1.55;
      mesh.scale.setScalar(s);
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - phase) * (isNight ? 0.62 : 0.44);
    });
  });

  return (
    <group position={position} scale={scale}>
      <primitive object={nodes.root} />
      {active && !paused && !reducedMotion && (
        <group position={[0.24, 1.66, -0.12]} rotation={[-Math.PI / 2 + 0.32, 0, 0]}>
          <mesh ref={wave1Ref}>
            <ringGeometry args={[0.16, 0.205, 24]} />
            <meshBasicMaterial
              color={accentColor}
              transparent
              opacity={0.5}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          <mesh ref={wave2Ref}>
            <ringGeometry args={[0.16, 0.205, 24]} />
            <meshBasicMaterial
              color="#10b981"
              transparent
              opacity={0.5}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
        </group>
      )}
    </group>
  );
}

export function useClonedMascot(key: 'ledgerOwl' | 'xunxunRabbit') {
  const { scene } = useGLTF(MODEL_PATHS[key]);
  return useMemo(() => cloneAndPrepare(scene), [scene]);
}
