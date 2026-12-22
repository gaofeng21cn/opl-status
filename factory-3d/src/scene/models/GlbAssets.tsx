import { useMemo, useRef } from 'react';
import { useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { StageStatus } from '../../data/types.ts';

const BASE = import.meta.env.BASE_URL;
const MODEL_PATHS = {
  worker: `${BASE}models/worker.glb`,
  papercutTheatre: `${BASE}models/papercut_theatre.glb`,
  gpuTower: `${BASE}models/gpu_tower.glb`,
  studioMic: `${BASE}models/studio_mic.glb`,
  deskLamp: `${BASE}models/desk_lamp.glb`,
  bookshelf: `${BASE}models/bookshelf.glb`,
  publishTerminal: `${BASE}models/publish_terminal.glb`,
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
      if (materialPatches) {
        const applyMat = (m: THREE.Material): THREE.Material => {
          const patch = materialPatches[m.name];
          if (!patch || !(m instanceof THREE.MeshStandardMaterial)) return m;
          const next = m.clone();
          if (patch.color) next.color.set(patch.color);
          if (patch.emissive) next.emissive.set(patch.emissive);
          if (patch.emissiveIntensity !== undefined) {
            next.emissiveIntensity = patch.emissiveIntensity;
          }
          return next;
        };
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map(applyMat);
        } else if (obj.material) {
          obj.material = applyMat(obj.material);
        }
      }
    }
  });
  return cloned;
}

export interface GlbWorkerProps {
  position: [number, number, number];
  rotationY?: number;
  shirtColor: string;
  hairColor?: string;
  hasHeadset?: boolean;
  status: StageStatus;
  flowSpeed: number;
  paused: boolean;
  reducedMotion: boolean;
  phaseOffset?: number;
}

export function GlbWorker({
  position,
  rotationY = 0,
  shirtColor,
  hairColor = '#3a2c24',
  hasHeadset = false,
  status,
  flowSpeed,
  paused,
  reducedMotion,
  phaseOffset = 0,
}: GlbWorkerProps) {
  const { scene } = useGLTF(MODEL_PATHS.worker);
  const clockRef = useRef(phaseOffset);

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
      leftArm: root.getObjectByName('LeftArm'),
      rightArm: root.getObjectByName('RightArm'),
    };
  }, [scene, shirtColor, hairColor, hasHeadset]);

  const isWorking = status === 'active' || status === 'busy';

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!paused && !reducedMotion) {
      const speedMul = isWorking ? Math.min(1.75, Math.max(0.85, flowSpeed)) : 0.34;
      clockRef.current += dt * speedMul * 4.2;
    }
    const t = clockRef.current;

    if (rigged.torso) {
      rigged.torso.rotation.x = isWorking ? 0.09 + Math.sin(t * 0.6) * 0.04 : Math.sin(t * 0.4) * 0.02;
    }
    if (rigged.head) {
      rigged.head.rotation.x = isWorking ? 0.06 + Math.sin(t * 0.6) * 0.03 : 0;
      rigged.head.rotation.y = isWorking ? Math.sin(t * 0.32) * 0.1 : Math.sin(t * 0.25) * 0.14;
    }
    if (rigged.leftArm && rigged.rightArm) {
      if (isWorking) {
        rigged.leftArm.rotation.x = -0.68 + Math.sin(t * 1.45) * 0.24;
        rigged.rightArm.rotation.x = -0.68 - Math.sin(t * 1.45) * 0.24;
      } else {
        rigged.leftArm.rotation.x = -0.14;
        rigged.rightArm.rotation.x = -0.14;
      }
    }
  });

  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <primitive object={rigged.root} />
    </group>
  );
}

export function GlbPapercutTheatre({
  position = [0, 0, 0],
  rotationY = 0,
  scale = 1,
}: {
  position?: [number, number, number];
  rotationY?: number;
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.papercutTheatre);
  const obj = useMemo(() => cloneAndPrepare(scene), [scene]);
  return <primitive object={obj} position={position} rotation={[0, rotationY, 0]} scale={scale} />;
}

export function GlbGpuTower({
  position = [0, 0, 0],
  scale = 1,
}: {
  position?: [number, number, number];
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.gpuTower);
  const obj = useMemo(() => cloneAndPrepare(scene), [scene]);
  return <primitive object={obj} position={position} scale={scale} />;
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
          emissiveIntensity: isLit ? (isNight ? 2.6 : 1.0) : 0.08,
        },
      }),
    [scene, isLit, isNight],
  );
  return <primitive object={obj} position={position} rotation={[0, rotationY, 0]} scale={scale} />;
}

export function GlbBookshelf({
  position = [0, 0, 0],
  rotationY = 0,
  scale = 1,
}: {
  position?: [number, number, number];
  rotationY?: number;
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.bookshelf);
  const obj = useMemo(() => cloneAndPrepare(scene), [scene]);
  return <primitive object={obj} position={position} rotation={[0, rotationY, 0]} scale={scale} />;
}

export function GlbPublishTerminal({
  position = [0, 0, 0],
  accentColor,
  active,
  isNight,
  scale = 1,
}: {
  position?: [number, number, number];
  accentColor: string;
  active: boolean;
  isNight: boolean;
  scale?: number;
}) {
  const { scene } = useGLTF(MODEL_PATHS.publishTerminal);
  const obj = useMemo(
    () =>
      cloneAndPrepare(scene, {
        ChannelAccent: {
          color: accentColor,
          emissive: accentColor,
          emissiveIntensity: active ? (isNight ? 1.1 : 0.55) : 0.12,
        },
        BeaconTip: {
          color: active ? '#34d399' : '#64748b',
          emissive: active ? '#10b981' : '#000000',
          emissiveIntensity: active ? (isNight ? 2.0 : 1.2) : 0,
        },
      }),
    [scene, accentColor, active, isNight],
  );
  return <primitive object={obj} position={position} scale={scale} />;
}
