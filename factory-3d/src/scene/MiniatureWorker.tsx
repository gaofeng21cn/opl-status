import { Suspense, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import type { FactoryStageId, StageStatus } from '../data/types.ts';
import { GlbWorker } from './models/GlbAssets.tsx';

export interface MiniatureWorkerProps {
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

function GeometricWorkerFallback({
  position,
  rotationY = 0,
  shirtColor,
  hairColor = '#3a2c24',
  status,
  flowSpeed,
  paused,
  reducedMotion,
  phaseOffset = 0,
}: MiniatureWorkerProps) {
  const bodyRef = useRef<THREE.Group>(null);
  const clockRef = useRef(phaseOffset);
  const isWorking = status === 'active' || status === 'busy';

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!paused && !reducedMotion) {
      clockRef.current += dt * (isWorking ? Math.min(1.75, Math.max(0.85, flowSpeed)) : 0.34) * 4.2;
    }
    if (bodyRef.current) {
      bodyRef.current.position.y = isWorking ? Math.abs(Math.sin(clockRef.current * 0.8)) * 0.025 : 0;
    }
  });

  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <group ref={bodyRef}>
        <mesh position={[0, 0.3, 0]} castShadow>
          <capsuleGeometry args={[0.14, 0.22, 6, 10]} />
          <meshStandardMaterial color={shirtColor} roughness={0.78} />
        </mesh>
        <mesh position={[0, 0.63, 0]} castShadow>
          <sphereGeometry args={[0.145, 14, 14]} />
          <meshStandardMaterial color="#f5d5b8" roughness={0.8} />
        </mesh>
        <mesh position={[0, 0.68, -0.025]} castShadow>
          <sphereGeometry args={[0.138, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58]} />
          <meshStandardMaterial color={hairColor} roughness={0.86} />
        </mesh>
      </group>
    </group>
  );
}

export function MiniatureWorker(props: MiniatureWorkerProps) {
  return (
    <Suspense fallback={<GeometricWorkerFallback {...props} />}>
      <GlbWorker {...props} />
    </Suspense>
  );
}
