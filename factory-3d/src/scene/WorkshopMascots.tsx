import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Billboard } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { soundFx } from '../audio/soundFx.ts';
import { COMPLIANCE_GATE_POS } from './layout.ts';
import { useClonedMascot } from './models/GlbAssets.tsx';

function createMascotTagTexture(label: string, accent: string, isNight: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 240, 64);
    ctx.fillStyle = isNight ? 'rgba(20, 25, 34, 0.94)' : 'rgba(255, 253, 248, 0.96)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(8, 8, 224, 48, 20);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isNight ? '#f8fafc' : '#1e293b';
    ctx.font = '700 22px "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 120, 33);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function LedgerOwlGuardian({
  globalFlowSpeed,
  latestAckId,
  paused,
  reducedMotion,
  isNight,
}: {
  globalFlowSpeed: number;
  latestAckId: string | null;
  paused: boolean;
  reducedMotion: boolean;
  isNight: boolean;
}) {
  const root = useClonedMascot('ledgerOwl');
  const groupRef = useRef<THREE.Group>(null);
  const clockRef = useRef(0.6);
  const flapTimerRef = useRef(0);
  const blinkTimerRef = useRef(2.2);
  const lastAckRef = useRef<string | null>(latestAckId);
  const [hovered, setHovered] = useState(false);

  const nodes = useMemo(
    () => ({
      head: root.getObjectByName('OwlHead'),
      eyes: root.getObjectByName('OwlEyes'),
      wingL: root.getObjectByName('OwlWingL'),
      wingR: root.getObjectByName('OwlWingR'),
    }),
    [root],
  );

  const tagTex = useMemo(
    () => (hovered ? createMascotTagTexture('账本猫头鹰 · 质检巡视', '#10b981', isNight) : null),
    [hovered, isNight],
  );

  useEffect(() => {
    return () => {
      tagTex?.dispose();
    };
  }, [tagTex]);

  useEffect(() => {
    if (latestAckId && latestAckId !== lastAckRef.current) {
      lastAckRef.current = latestAckId;
      flapTimerRef.current = 1.1;
    }
  }, [latestAckId]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!paused && !reducedMotion) {
      clockRef.current += dt * (1 + globalFlowSpeed * 0.45);
      blinkTimerRef.current -= dt;
      if (blinkTimerRef.current <= -0.14) {
        blinkTimerRef.current = 3.1 + Math.abs(Math.sin(clockRef.current)) * 2.0;
      }
      if (flapTimerRef.current > 0) {
        flapTimerRef.current = Math.max(0, flapTimerRef.current - dt);
      }
    }
    const t = clockRef.current;

    if (nodes.eyes) {
      const blinking = blinkTimerRef.current <= 0 && blinkTimerRef.current > -0.14;
      nodes.eyes.scale.y = THREE.MathUtils.damp(nodes.eyes.scale.y, blinking ? 0.08 : 1, 26, dt);
    }

    // Crisp raptor prey-lock head tilt & periodic survey of the conveyor U-turn
    if (nodes.head) {
      const lookCycle = Math.sin(t * 0.72);
      const tilt = Math.sin(t * 1.15) > 0.65 ? 0.24 : -0.06;
      nodes.head.rotation.y = THREE.MathUtils.damp(nodes.head.rotation.y, lookCycle * 0.48, 9, dt);
      nodes.head.rotation.z = THREE.MathUtils.damp(nodes.head.rotation.z, tilt, 10, dt);
    }

    const flapping = flapTimerRef.current > 0;
    const wingSpread = flapping
      ? 0.45 + Math.abs(Math.sin(t * 14)) * 0.65
      : Math.max(0, Math.sin(t * 0.45) - 0.86) * 1.8;

    if (nodes.wingL) {
      nodes.wingL.rotation.z = THREE.MathUtils.damp(nodes.wingL.rotation.z, -wingSpread, 16, dt);
    }
    if (nodes.wingR) {
      nodes.wingR.rotation.z = THREE.MathUtils.damp(nodes.wingR.rotation.z, wingSpread, 16, dt);
    }
    if (groupRef.current) {
      const hopY = flapping ? Math.abs(Math.sin(flapTimerRef.current * Math.PI * 2)) * 0.11 : 0;
      groupRef.current.position.y = 2.49 + hopY;
    }
  });

  return (
    <group
      ref={groupRef}
      position={[COMPLIANCE_GATE_POS[0], 2.49, COMPLIANCE_GATE_POS[2] + 0.16]}
      rotation={[0, -0.78, 0]}
      scale={0.88}
      onClick={(e) => {
        e.stopPropagation();
        flapTimerRef.current = 1.15;
        soundFx.playMascotChirp('owl');
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        setHovered(false);
        document.body.style.cursor = 'auto';
      }}
    >
      <primitive object={root} />
      {tagTex && (
        <Billboard position={[0, 0.72, 0]}>
          <mesh>
            <planeGeometry args={[1.45, 0.38]} />
            <meshBasicMaterial map={tagTex} transparent depthWrite={false} />
          </mesh>
        </Billboard>
      )}
    </group>
  );
}

function XunxunCorridorCourier({
  globalFlowSpeed,
  paused,
  reducedMotion,
  isNight,
}: {
  globalFlowSpeed: number;
  paused: boolean;
  reducedMotion: boolean;
  isNight: boolean;
}) {
  const root = useClonedMascot('xunxunRabbit');
  const groupRef = useRef<THREE.Group>(null);
  const dustRefs = useRef<Array<THREE.Mesh | null>>([]);
  const clockRef = useRef(0);
  const binkyTimerRef = useRef(0);
  const [hovered, setHovered] = useState(false);

  const nodes = useMemo(
    () => ({
      body: root.getObjectByName('RabbitBody'),
      head: root.getObjectByName('RabbitHead'),
      earL: root.getObjectByName('EarL'),
      earR: root.getObjectByName('EarR'),
      foreLegs: root.getObjectByName('ForeLegs'),
      hindLegs: root.getObjectByName('HindLegs'),
    }),
    [root],
  );

  const isRunning = globalFlowSpeed > 0.16 && !paused && !reducedMotion;
  const isTurbo = globalFlowSpeed >= 1.18;

  const tagTex = useMemo(
    () =>
      hovered
        ? createMascotTagTexture(
            isTurbo ? '循循兔 · 飞机耳疾驰巡场' : isRunning ? '循循兔 · 车间信使巡场' : '循循兔 · 竖耳待命中',
            '#f59e0b',
            isNight,
          )
        : null,
    [hovered, isRunning, isTurbo, isNight],
  );

  useEffect(() => {
    return () => {
      tagTex?.dispose();
    };
  }, [tagTex]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!paused && !reducedMotion) {
      clockRef.current += dt * (isRunning ? 0.65 + globalFlowSpeed * 0.55 : 0.7);
      if (binkyTimerRef.current > 0) {
        binkyTimerRef.current = Math.max(0, binkyTimerRef.current - dt);
      }
    }
    const t = clockRef.current;
    const g = groupRef.current;

    if (isRunning && g) {
      // Smooth corridor patrol along central divider z = 0.02, x in [-5.2, +5.6]
      const travelPhase = t * 0.48;
      const xPos = Math.sin(travelPhase) * 5.2;
      const dir = Math.cos(travelPhase);
      const facingYaw = dir >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5;

      const stridePhase = t * 7.8;
      const boundArc = Math.max(0, Math.sin(stridePhase));
      const binkyBoost =
        binkyTimerRef.current > 0
          ? Math.abs(Math.sin(binkyTimerRef.current * Math.PI * 2.5)) * 0.24
          : 0;

      g.position.set(xPos, 0.03 + boundArc * 0.14 + binkyBoost, 0.0);
      g.rotation.y = THREE.MathUtils.damp(g.rotation.y, facingYaw, 11, dt);

      if (nodes.body) {
        nodes.body.rotation.x = Math.cos(stridePhase) * 0.18;
      }
      if (nodes.foreLegs) {
        nodes.foreLegs.rotation.x = -Math.sin(stridePhase) * 0.55;
      }
      if (nodes.hindLegs) {
        nodes.hindLegs.rotation.x = Math.sin(stridePhase) * 0.62;
      }
      // Aerodynamic flat-back "飞机耳" in high throughput vs elastic canter ears
      const earBack = isTurbo ? -0.82 : -0.28 + Math.sin(stridePhase) * 0.18;
      if (nodes.earL) {
        nodes.earL.rotation.x = THREE.MathUtils.damp(nodes.earL.rotation.x, earBack, 14, dt);
        nodes.earL.rotation.y = 0;
      }
      if (nodes.earR) {
        nodes.earR.rotation.x = THREE.MathUtils.damp(nodes.earR.rotation.x, earBack, 14, dt);
        nodes.earR.rotation.y = 0;
      }

      // Trailing paw-kick dust motes
      dustRefs.current.forEach((m, idx) => {
        if (!m) return;
        const dp = ((t * 2.2 + idx * 0.33) % 1);
        m.visible = true;
        m.position.set(0, 0.04 + dp * 0.12, -0.18 - dp * 0.36);
        m.scale.setScalar((1 - dp) * 0.9);
      });
    } else if (g) {
      // Calm seated radar-ear swivel & nose-sniff when idle or paused
      const binkyBoost =
        binkyTimerRef.current > 0
          ? Math.abs(Math.sin(binkyTimerRef.current * Math.PI * 2.5)) * 0.25
          : 0;
      g.position.y = THREE.MathUtils.damp(g.position.y, 0.03 + binkyBoost, 12, dt);
      if (nodes.body) nodes.body.rotation.x = THREE.MathUtils.damp(nodes.body.rotation.x, -0.14, 8, dt);
      if (nodes.foreLegs) nodes.foreLegs.rotation.x = THREE.MathUtils.damp(nodes.foreLegs.rotation.x, 0, 8, dt);
      if (nodes.hindLegs) nodes.hindLegs.rotation.x = THREE.MathUtils.damp(nodes.hindLegs.rotation.x, 0, 8, dt);
      if (nodes.head) {
        nodes.head.rotation.y = Math.sin(t * 0.85) * 0.18;
      }
      if (nodes.earL) {
        nodes.earL.rotation.x = THREE.MathUtils.damp(nodes.earL.rotation.x, -0.05, 10, dt);
        nodes.earL.rotation.y = Math.sin(t * 1.7) * 0.28;
      }
      if (nodes.earR) {
        nodes.earR.rotation.x = THREE.MathUtils.damp(nodes.earR.rotation.x, -0.05, 10, dt);
        nodes.earR.rotation.y = -Math.cos(t * 1.35) * 0.26;
      }
      dustRefs.current.forEach((m) => {
        if (m) m.visible = false;
      });
    }
  });

  return (
    <group
      ref={groupRef}
      position={[-2.2, 0.03, 0.0]}
      rotation={[0, Math.PI * 0.35, 0]}
      scale={0.95}
      onClick={(e) => {
        e.stopPropagation();
        binkyTimerRef.current = 0.85;
        soundFx.playMascotChirp('rabbit');
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        setHovered(false);
        document.body.style.cursor = 'auto';
      }}
    >
      <primitive object={root} />
      {[0, 1, 2].map((i) => (
        <mesh
          key={i}
          ref={(el) => {
            dustRefs.current[i] = el;
          }}
          visible={false}
        >
          <sphereGeometry args={[0.038, 8, 8]} />
          <meshBasicMaterial
            color={isNight ? '#fbbf24' : '#e2d6c3'}
            transparent
            opacity={0.55}
            depthWrite={false}
          />
        </mesh>
      ))}
      {tagTex && (
        <Billboard position={[0, 0.62, 0]}>
          <mesh>
            <planeGeometry args={[1.55, 0.38]} />
            <meshBasicMaterial map={tagTex} transparent depthWrite={false} />
          </mesh>
        </Billboard>
      )}
    </group>
  );
}

export function WorkshopMascots({
  globalFlowSpeed,
  latestAckId,
  paused,
  reducedMotion,
  isNight,
}: {
  globalFlowSpeed: number;
  latestAckId: string | null;
  paused: boolean;
  reducedMotion: boolean;
  isNight: boolean;
}) {
  return (
    <Suspense fallback={null}>
      <group name="workshop-mascots">
        <LedgerOwlGuardian
          globalFlowSpeed={globalFlowSpeed}
          latestAckId={latestAckId}
          paused={paused}
          reducedMotion={reducedMotion}
          isNight={isNight}
        />
        <XunxunCorridorCourier
          globalFlowSpeed={globalFlowSpeed}
          paused={paused}
          reducedMotion={reducedMotion}
          isNight={isNight}
        />
      </group>
    </Suspense>
  );
}
