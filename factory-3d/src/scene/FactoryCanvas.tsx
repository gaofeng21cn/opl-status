import { Suspense, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { FactoryStageId, FactoryViewModel, ThemeMode } from '../data/types.ts';
import { ConveyorSystem } from './ConveyorSystem.tsx';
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

interface LightingRigProps {
  theme: SceneThemePalette;
}

function LightingRig({ theme }: LightingRigProps) {
  const { scene } = useThree();
  const ambRef = useRef<THREE.AmbientLight>(null);
  const hemiRef = useRef<THREE.HemisphereLight>(null);
  const keyRef = useRef<THREE.DirectionalLight>(null);
  const rimRef = useRef<THREE.DirectionalLight>(null);
  const bgTarget = useRef(new THREE.Color(theme.bg));

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    bgTarget.current.set(theme.bg);
    if (scene.background instanceof THREE.Color) {
      scene.background.lerp(bgTarget.current, Math.min(1, dt * 6));
    } else {
      scene.background = bgTarget.current.clone();
    }

    if (ambRef.current) {
      ambRef.current.color.lerp(new THREE.Color(theme.ambientColor), dt * 6);
      ambRef.current.intensity = THREE.MathUtils.damp(
        ambRef.current.intensity,
        theme.ambientIntensity,
        6,
        dt,
      );
    }
    if (hemiRef.current) {
      hemiRef.current.color.lerp(new THREE.Color(theme.hemiSky), dt * 6);
      hemiRef.current.groundColor.lerp(new THREE.Color(theme.hemiGround), dt * 6);
      hemiRef.current.intensity = THREE.MathUtils.damp(
        hemiRef.current.intensity,
        theme.hemiIntensity,
        6,
        dt,
      );
    }
    if (keyRef.current) {
      keyRef.current.color.lerp(new THREE.Color(theme.keyLightColor), dt * 6);
      keyRef.current.intensity = THREE.MathUtils.damp(
        keyRef.current.intensity,
        theme.keyLightIntensity,
        6,
        dt,
      );
    }
    if (rimRef.current) {
      rimRef.current.color.lerp(new THREE.Color(theme.rimLightColor), dt * 6);
      rimRef.current.intensity = THREE.MathUtils.damp(
        rimRef.current.intensity,
        theme.rimLightIntensity,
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
    </>
  );
}

interface CameraControllerProps {
  selectedStageId: FactoryStageId | null;
  resetSignal: number;
}

function CameraController({ selectedStageId, resetSignal }: CameraControllerProps) {
  const { camera, size } = useThree();
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const desiredPos = useRef(new THREE.Vector3(...DEFAULT_CAMERA_POS));
  const desiredTarget = useRef(new THREE.Vector3(...DEFAULT_CAMERA_TARGET));
  const desiredZoom = useRef(DEFAULT_CAMERA_ZOOM);
  const flyingRef = useRef(false);
  const lastSelRef = useRef<FactoryStageId | null>(null);
  const lastResetRef = useRef(resetSignal);

  const responsiveBaseZoom =
    size.width < 640
      ? Math.max(15, Math.min(size.width / 19.5, size.height / 24))
      : Math.min(54, Math.max(24, Math.min(size.width / 24, size.height / 14)));
  const lastSizeRef = useRef(`${size.width}x${size.height}`);
  const curSizeKey = `${size.width}x${size.height}`;

  if (
    selectedStageId !== lastSelRef.current ||
    resetSignal !== lastResetRef.current ||
    (curSizeKey !== lastSizeRef.current && !selectedStageId)
  ) {
    lastSelRef.current = selectedStageId;
    lastResetRef.current = resetSignal;
    lastSizeRef.current = curSizeKey;
    flyingRef.current = true;
    if (selectedStageId) {
      const lay = LAYOUT_BY_ID[selectedStageId];
      desiredTarget.current.set(lay.position[0], 0.55, lay.position[2]);
      desiredPos.current.set(lay.position[0] + 9.5, 11.5, lay.position[2] + 10.5);
      desiredZoom.current = responsiveBaseZoom * 1.85;
    } else {
      desiredTarget.current.set(...DEFAULT_CAMERA_TARGET);
      desiredPos.current.set(...DEFAULT_CAMERA_POS);
      desiredZoom.current = responsiveBaseZoom;
    }
  }

  useFrame((_, rawDelta) => {
    if (!flyingRef.current) return;
    const dt = Math.min(rawDelta, 0.05);
    const ortho = camera as THREE.OrthographicCamera;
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
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minZoom={14}
      maxZoom={140}
      minPolarAngle={0.42}
      maxPolarAngle={1.18}
      minAzimuthAngle={-0.3}
      maxAzimuthAngle={1.45}
      onStart={() => {
        flyingRef.current = false;
      }}
    />
  );
}

interface FactoryCanvasProps {
  model: FactoryViewModel;
  themeMode: ThemeMode;
  selectedStageId: FactoryStageId | null;
  hoveredStageId: FactoryStageId | null;
  paused: boolean;
  reducedMotion: boolean;
  resetSignal: number;
  onSelectStage: (id: FactoryStageId | null) => void;
  onHoverStage: (id: FactoryStageId | null) => void;
}

export function FactoryCanvas({
  model,
  themeMode,
  selectedStageId,
  hoveredStageId,
  paused,
  reducedMotion,
  resetSignal,
  onSelectStage,
  onHoverStage,
}: FactoryCanvasProps) {
  const theme = getThemePalette(themeMode);
  const complianceOk = model.stages[1]?.status !== 'error';

  return (
    <Canvas
      orthographic
      shadows="percentage"
      dpr={[1, 2]}
      style={{ touchAction: 'none' }}
      gl={{
        antialias: true,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.0,
      }}
      camera={{
        position: DEFAULT_CAMERA_POS,
        zoom: DEFAULT_CAMERA_ZOOM,
        near: -60,
        far: 120,
      }}
      onPointerMissed={() => onSelectStage(null)}
    >
      <color attach="background" args={[theme.bg]} />
      <LightingRig theme={theme} />
      <CameraController selectedStageId={selectedStageId} resetSignal={resetSignal} />

      <WorkshopBase theme={theme} complianceOk={complianceOk} />

      <ConveyorSystem
        stages={model.stages}
        theme={theme}
        paused={paused}
        reducedMotion={reducedMotion}
        globalFlowSpeed={model.globalFlowSpeed}
      />

      {STATION_LAYOUTS.map((layout) => {
        const stage = model.stages.find((s) => s.id === layout.id);
        if (!stage) return null;
        return (
          <StationFrame
            key={stage.id}
            stage={stage}
            position={layout.position}
            size={layout.size}
            theme={theme}
            selected={selectedStageId === stage.id}
            hovered={hoveredStageId === stage.id}
            onSelect={(id) => onSelectStage(id === selectedStageId ? null : id)}
            onHover={onHoverStage}
          >
            <Suspense fallback={null}>
              {stage.id === 'research' && (
                <ResearchStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'script' && (
                <ScriptStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'assets' && (
                <AssetsStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'audio' && (
                <AudioStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'srt' && (
                <SrtStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'video' && (
                <VideoStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'cover' && (
                <CoverStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
                />
              )}
              {stage.id === 'publish' && (
                <PublishStationContent
                  stage={stage}
                  theme={theme}
                  paused={paused}
                  reducedMotion={reducedMotion}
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
        blur={2.2}
        far={8}
      />
    </Canvas>
  );
}
