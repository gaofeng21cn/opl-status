import { Suspense, useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { FactoryStageId, FactoryViewModel, ThemeMode } from '../data/types.ts';
import { ConveyorSystem, type FollowedTokenPose } from './ConveyorSystem.tsx';
import {
  DEFAULT_CAMERA_POS,
  DEFAULT_CAMERA_TARGET,
  DEFAULT_CAMERA_ZOOM,
  LAYOUT_BY_ID,
  STATION_LAYOUTS,
} from './layout.ts';
import {
  AssetsStationContent,
  ResearchStationContent,
  ScriptStationContent,
} from './stations/PreprodStations.tsx';
import {
  AudioStationContent,
  CoverStationContent,
  PublishStationContent,
  SrtStationContent,
  VideoStationContent,
} from './stations/ProductionStations.tsx';
import { StationFrame } from './stations/StationFrame.tsx';
import { getThemePalette, type SceneThemePalette } from './themePalette.ts';
import { WorkshopBase } from './WorkshopBase.tsx';
import { WorkshopMascots } from './WorkshopMascots.tsx';

/**
 * Zero-network procedural IBL reflection environment so brass rails, studio mic mesh,
 * glass vocal booth, and walnut lacquer exhibit authentic miniature model highlights.
 */
function DioramaEnvironment({ theme }: { theme: SceneThemePalette }) {
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const roomScene = new RoomEnvironment();
    const renderTarget = pmrem.fromScene(roomScene, 0.04);
    scene.environment = renderTarget.texture;
    roomScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material?.dispose();
        }
      }
    });
    pmrem.dispose();
    return () => {
      if (scene.environment === renderTarget.texture) {
        scene.environment = null;
      }
      renderTarget.dispose();
    };
  }, [gl, scene]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const targetEnv = theme.mode === 'night' ? 0.42 : 0.56;
    if ('environmentIntensity' in scene) {
      scene.environmentIntensity = THREE.MathUtils.damp(
        scene.environmentIntensity ?? targetEnv,
        targetEnv,
        6,
        dt,
      );
    }
  });

  return null;
}

interface LightingRigProps {
  theme: SceneThemePalette;
}

function LightingRig({ theme }: LightingRigProps) {
  const { scene } = useThree();
  const ambRef = useRef<THREE.AmbientLight>(null);
  const hemiRef = useRef<THREE.HemisphereLight>(null);
  const keyRef = useRef<THREE.DirectionalLight>(null);
  const rimRef = useRef<THREE.DirectionalLight>(null);
  const fillRef = useRef<THREE.DirectionalLight>(null);
  const bgTarget = useRef(new THREE.Color(theme.bg));
  const ambColorTarget = useRef(new THREE.Color(theme.ambientColor));
  const hemiSkyTarget = useRef(new THREE.Color(theme.hemiSky));
  const hemiGroundTarget = useRef(new THREE.Color(theme.hemiGround));
  const keyColorTarget = useRef(new THREE.Color(theme.keyLightColor));
  const rimColorTarget = useRef(new THREE.Color(theme.rimLightColor));

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    bgTarget.current.set(theme.bg);
    if (scene.background instanceof THREE.Color) {
      scene.background.lerp(bgTarget.current, Math.min(1, dt * 6));
    } else {
      scene.background = bgTarget.current.clone();
    }

    if (ambRef.current) {
      ambColorTarget.current.set(theme.ambientColor);
      ambRef.current.color.lerp(ambColorTarget.current, dt * 6);
      ambRef.current.intensity = THREE.MathUtils.damp(
        ambRef.current.intensity,
        theme.ambientIntensity,
        6,
        dt,
      );
    }
    if (hemiRef.current) {
      hemiSkyTarget.current.set(theme.hemiSky);
      hemiGroundTarget.current.set(theme.hemiGround);
      hemiRef.current.color.lerp(hemiSkyTarget.current, dt * 6);
      hemiRef.current.groundColor.lerp(hemiGroundTarget.current, dt * 6);
      hemiRef.current.intensity = THREE.MathUtils.damp(
        hemiRef.current.intensity,
        theme.hemiIntensity,
        6,
        dt,
      );
    }
    if (keyRef.current) {
      keyColorTarget.current.set(theme.keyLightColor);
      keyRef.current.color.lerp(keyColorTarget.current, dt * 6);
      keyRef.current.intensity = THREE.MathUtils.damp(
        keyRef.current.intensity,
        theme.keyLightIntensity,
        6,
        dt,
      );
    }
    if (rimRef.current) {
      rimColorTarget.current.set(theme.rimLightColor);
      rimRef.current.color.lerp(rimColorTarget.current, dt * 6);
      rimRef.current.intensity = THREE.MathUtils.damp(
        rimRef.current.intensity,
        theme.rimLightIntensity,
        6,
        dt,
      );
    }
    if (fillRef.current) {
      fillRef.current.intensity = THREE.MathUtils.damp(
        fillRef.current.intensity,
        theme.mode === 'night' ? 0.32 : 0.42,
        6,
        dt,
      );
    }
  });

  return (
    <>
      <ambientLight ref={ambRef} intensity={theme.ambientIntensity} color={theme.ambientColor} />
      <hemisphereLight
        ref={hemiRef}
        args={[theme.hemiSky, theme.hemiGround, theme.hemiIntensity]}
      />
      <directionalLight
        ref={keyRef}
        position={[14, 22, 12]}
        intensity={theme.keyLightIntensity}
        color={theme.keyLightColor}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-14}
        shadow-camera-right={14}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-bias={-0.0004}
      />
      <directionalLight
        ref={rimRef}
        position={[-14, 10, -10]}
        intensity={theme.rimLightIntensity}
        color={theme.rimLightColor}
      />
      <directionalLight
        ref={fillRef}
        position={[-8, 12, 16]}
        intensity={0.38}
        color={theme.mode === 'night' ? '#93c5fd' : '#fff5e4'}
      />
    </>
  );
}

interface CameraControllerProps {
  selectedStageId: FactoryStageId | null;
  followedTokenId: number | null;
  followedPoseRef: React.MutableRefObject<FollowedTokenPose>;
  reducedMotion: boolean;
  resetSignal: number;
  onUserBreakFollow: () => void;
}

function CameraController({
  selectedStageId,
  followedTokenId,
  followedPoseRef,
  reducedMotion,
  resetSignal,
  onUserBreakFollow,
}: CameraControllerProps) {
  const { camera, size, pointer } = useThree();
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const desiredPos = useRef(new THREE.Vector3(...DEFAULT_CAMERA_POS));
  const desiredTarget = useRef(new THREE.Vector3(...DEFAULT_CAMERA_TARGET));
  const desiredZoom = useRef(DEFAULT_CAMERA_ZOOM);
  const flyingRef = useRef(false);
  const userOrbitingRef = useRef(false);
  const parallaxOffset = useRef(new THREE.Vector2(0, 0));

  const lastSelRef = useRef<FactoryStageId | null>(null);
  const lastFollowRef = useRef<number | null>(null);
  const lastResetRef = useRef(resetSignal);

  const responsiveBaseZoom =
    size.width < 640
      ? Math.max(15, Math.min(size.width / 19.5, size.height / 24))
      : Math.min(54, Math.max(24, Math.min(size.width / 24, size.height / 14)));
  const lastSizeRef = useRef(`${size.width}x${size.height}`);
  const curSizeKey = `${size.width}x${size.height}`;

  if (
    selectedStageId !== lastSelRef.current ||
    followedTokenId !== lastFollowRef.current ||
    resetSignal !== lastResetRef.current ||
    (curSizeKey !== lastSizeRef.current && !selectedStageId && followedTokenId === null)
  ) {
    lastSelRef.current = selectedStageId;
    lastFollowRef.current = followedTokenId;
    lastResetRef.current = resetSignal;
    lastSizeRef.current = curSizeKey;
    flyingRef.current = true;
    userOrbitingRef.current = false;

    if (selectedStageId) {
      const lay = LAYOUT_BY_ID[selectedStageId];
      desiredTarget.current.set(lay.position[0], 0.55, lay.position[2]);
      desiredPos.current.set(lay.position[0] + 9.5, 11.5, lay.position[2] + 10.5);
      desiredZoom.current = responsiveBaseZoom * 1.85;
    } else if (followedTokenId === null) {
      desiredTarget.current.set(...DEFAULT_CAMERA_TARGET);
      desiredPos.current.set(...DEFAULT_CAMERA_POS);
      desiredZoom.current = responsiveBaseZoom;
    }
  }

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const ortho = camera as THREE.OrthographicCamera;

    // Mode A: Director Follow-Capsule Tour
    if (followedTokenId !== null && followedPoseRef.current.active && !selectedStageId) {
      const pose = followedPoseRef.current;
      const leadX = Math.sin(pose.angle) * 0.45;
      const leadZ = Math.cos(pose.angle) * 0.45;
      desiredTarget.current.set(pose.x + leadX, pose.y + 0.25, pose.z + leadZ);
      desiredPos.current.set(pose.x + 8.8, 10.6, pose.z + 9.8);
      desiredZoom.current = responsiveBaseZoom * 1.66;

      camera.position.lerp(desiredPos.current, 1 - Math.exp(-dt * 4.4));
      if (controlsRef.current) {
        controlsRef.current.target.lerp(desiredTarget.current, 1 - Math.exp(-dt * 5.2));
        controlsRef.current.update();
      }
      if ('zoom' in ortho) {
        ortho.zoom = THREE.MathUtils.damp(ortho.zoom, desiredZoom.current, 4.6, dt);
        ortho.updateProjectionMatrix();
      }
      return;
    }

    // Mode B: Smooth camera transition to Station or Panorama
    if (flyingRef.current) {
      camera.position.lerp(desiredPos.current, 1 - Math.exp(-dt * 5.2));
      if (controlsRef.current) {
        controlsRef.current.target.lerp(desiredTarget.current, 1 - Math.exp(-dt * 5.2));
        controlsRef.current.update();
      }
      if ('zoom' in ortho) {
        ortho.zoom = THREE.MathUtils.damp(ortho.zoom, desiredZoom.current, 5.2, dt);
        ortho.updateProjectionMatrix();
      }
      if (
        camera.position.distanceTo(desiredPos.current) < 0.05 &&
        Math.abs((ortho.zoom ?? 0) - desiredZoom.current) < 0.25
      ) {
        flyingRef.current = false;
      }
      return;
    }

    // Mode C: Subtle handheld toybox pointer parallax when idle in Panorama
    if (!userOrbitingRef.current && !reducedMotion && !selectedStageId && controlsRef.current) {
      const targetPx = pointer.x * 0.34;
      const targetPy = pointer.y * 0.22;
      const nextPx = THREE.MathUtils.damp(parallaxOffset.current.x, targetPx, 3.8, dt);
      const nextPy = THREE.MathUtils.damp(parallaxOffset.current.y, targetPy, 3.8, dt);
      const dx = nextPx - parallaxOffset.current.x;
      const dy = nextPy - parallaxOffset.current.y;
      parallaxOffset.current.set(nextPx, nextPy);
      if (Math.abs(dx) > 1e-5 || Math.abs(dy) > 1e-5) {
        camera.position.x += dx;
        camera.position.y += dy * 0.65;
        camera.position.z -= dx * 0.45;
        controlsRef.current.update();
      }
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minZoom={14}
      maxZoom={145}
      minPolarAngle={0.42}
      maxPolarAngle={1.18}
      minAzimuthAngle={-0.35}
      maxAzimuthAngle={1.48}
      onStart={() => {
        flyingRef.current = false;
        userOrbitingRef.current = true;
        if (followedTokenId !== null) {
          onUserBreakFollow();
        }
      }}
    />
  );
}

interface FactoryCanvasProps {
  model: FactoryViewModel;
  themeMode: ThemeMode;
  selectedStageId: FactoryStageId | null;
  hoveredStageId: FactoryStageId | null;
  followedTokenId: number | null;
  paused: boolean;
  tabHidden?: boolean;
  reducedMotion: boolean;
  resetSignal: number;
  onSelectStage: (id: FactoryStageId | null) => void;
  onHoverStage: (id: FactoryStageId | null) => void;
  onSelectFollowToken: (tokenId: number | null) => void;
  onFollowedStageChange?: (stageIndex: number) => void;
}

export function FactoryCanvas({
  model,
  themeMode,
  selectedStageId,
  hoveredStageId,
  followedTokenId,
  paused,
  tabHidden = false,
  reducedMotion,
  resetSignal,
  onSelectStage,
  onHoverStage,
  onSelectFollowToken,
  onFollowedStageChange,
}: FactoryCanvasProps) {
  const theme = getThemePalette(themeMode);
  const isNight = themeMode === 'night';
  const complianceOk = model.stages[1]?.status !== 'error';

  const followedPoseRef = useRef<FollowedTokenPose>({
    active: false,
    x: 0,
    y: 0.4,
    z: 0,
    angle: 0,
    stageIndex: 0,
  });
  const lastReportedStageRef = useRef<number>(-1);

  return (
    <Canvas
      frameloop={tabHidden ? 'demand' : 'always'}
      orthographic
      shadows="percentage"
      dpr={[1, 2]}
      style={{ touchAction: 'none' }}
      gl={{
        antialias: true,
        toneMapping: THREE.NeutralToneMapping,
        toneMappingExposure: isNight ? 1.06 : 1.02,
      }}
      camera={{
        position: DEFAULT_CAMERA_POS,
        zoom: DEFAULT_CAMERA_ZOOM,
        near: -60,
        far: 120,
      }}
      onPointerMissed={() => {
        onSelectStage(null);
      }}
    >
      <color attach="background" args={[theme.bg]} />
      <DioramaEnvironment theme={theme} />
      <LightingRig theme={theme} />
      <CameraController
        selectedStageId={selectedStageId}
        followedTokenId={followedTokenId}
        followedPoseRef={followedPoseRef}
        reducedMotion={reducedMotion}
        resetSignal={resetSignal}
        onUserBreakFollow={() => onSelectFollowToken(null)}
      />

      {onFollowedStageChange && (
        <FollowedStageBridge
          followedTokenId={followedTokenId}
          followedPoseRef={followedPoseRef}
          lastReportedRef={lastReportedStageRef}
          onChange={onFollowedStageChange}
        />
      )}

      <WorkshopBase
        theme={theme}
        complianceOk={complianceOk}
        paused={paused}
        reducedMotion={reducedMotion}
      />

      <WorkshopMascots
        globalFlowSpeed={model.globalFlowSpeed}
        latestAckId={model.latestAckId}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
      />

      <ConveyorSystem
        stages={model.stages}
        theme={theme}
        paused={paused}
        reducedMotion={reducedMotion}
        globalFlowSpeed={model.globalFlowSpeed}
        followedTokenId={followedTokenId}
        followedPoseRef={followedPoseRef}
        fallbackTitle={model.latestAckTitle}
        onSelectFollowToken={(tid) => {
          onSelectStage(null);
          onSelectFollowToken(followedTokenId === tid ? null : tid);
        }}
      />

      {STATION_LAYOUTS.map((layout) => {
        const stage = model.stages.find((s) => s.id === layout.id);
        if (!stage) return null;
        const isSel = selectedStageId === stage.id;
        return (
          <StationFrame
            key={stage.id}
            stage={stage}
            position={layout.position}
            size={layout.size}
            theme={theme}
            selected={isSel}
            hovered={hoveredStageId === stage.id}
            onSelect={(id) => {
              onSelectFollowToken(null);
              onSelectStage(id === selectedStageId ? null : id);
            }}
            onHover={onHoverStage}
          >
            <Suspense fallback={null}>
              {stage.id === 'research' && (
                <ResearchStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'script' && (
                <ScriptStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'assets' && (
                <AssetsStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'audio' && (
                <AudioStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'srt' && (
                <SrtStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'video' && (
                <VideoStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'cover' && (
                <CoverStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                />
              )}
              {stage.id === 'publish' && (
                <PublishStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                  selected={isSel}
                  accounts={model.accounts}
                  ratePerHour={model.ratePerHour}
                  pendingCount={model.pendingSyncCount}
                  recentPulses={model.recentPulses}
                  latestAckId={model.latestAckId}
                />
              )}
            </Suspense>
          </StationFrame>
        );
      })}

      <ContactShadows
        position={[0, -0.99, 0]}
        opacity={theme.shadowOpacity}
        scale={32}
        blur={2.1}
        far={8}
      />
    </Canvas>
  );
}

function FollowedStageBridge({
  followedTokenId,
  followedPoseRef,
  lastReportedRef,
  onChange,
}: {
  followedTokenId: number | null;
  followedPoseRef: React.MutableRefObject<FollowedTokenPose>;
  lastReportedRef: React.MutableRefObject<number>;
  onChange: (stageIndex: number) => void;
}) {
  useFrame(() => {
    if (followedTokenId === null || !followedPoseRef.current.active) return;
    const idx = followedPoseRef.current.stageIndex;
    if (idx !== lastReportedRef.current) {
      lastReportedRef.current = idx;
      onChange(idx);
    }
  });
  return null;
}
