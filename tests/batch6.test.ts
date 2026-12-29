import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CameraManager } from '../src/camera/cameraManager';
import { DroneCameraController } from '../src/camera/droneCamera';
import { FirstPersonCameraController } from '../src/camera/firstPersonCamera';
import { FollowCameraController } from '../src/camera/followCamera';
import type { ExplorationInput } from '../src/camera/inputState';
import { SoundscapeManager } from '../src/core/audio';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type {
  AudioEnvironmentInput,
  EraId,
  FaunaArchetype,
  FaunaEnvironmentInput,
  FollowTargetPose,
  WeatherState,
} from '../src/data/types';
import { FaunaRenderer } from '../src/fauna/faunaRenderer';
import { createEmptyRecord, FaunaSimulation } from '../src/fauna/faunaSimulation';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { I18n } from '../src/ui/i18n';
import { MinimapController, type MinimapFrame } from '../src/ui/minimap';
import { AnimalTraces } from '../src/world/animalTraces';
import { CanopyAir } from '../src/world/canopyAir';
import { SkySystem, type SkyAtmosphereOutput } from '../src/world/sky';
import { TerrainSystem, WORLD_HALF_SIZE, WORLD_SIZE } from '../src/world/terrain';
import { WaterSystem } from '../src/world/water';
import { LivingWaterfront } from '../src/world/waterfront';
import { WeatherSystem } from '../src/world/weather';

function createIdleInputMock(): ExplorationInput {
  return {
    consumeLookDelta: () => ({ yaw: 0, pitch: 0 }),
    consumeZoomDelta: () => 0,
    getMoveAxes: () => ({ forward: 0, right: 0, up: 0, sprint: false }),
  } as unknown as ExplorationInput;
}

function createFaunaEnv(
  waterLevel: number,
  overrides: Partial<FaunaEnvironmentInput> = {},
): FaunaEnvironmentInput {
  return {
    dayPhase: 'day',
    sunlightLevel: 0.9,
    fogMultiplier: 1,
    rainIntensity: 0,
    thirstRateMultiplier: 1,
    shadeSeekingBias: 0.2,
    waterLevel,
    ...overrides,
  };
}

function createMockWeather(): WeatherState {
  return {
    mode: 'clear',
    current: 'clear',
    target: 'clear',
    transitionProgress: 1,
    cloudCover: 0.25,
    rainIntensity: 0,
    fogMultiplier: 1,
    windStrength: 0.35,
    windDirectionX: 0.8,
    windDirectionZ: 0.6,
    stormDarkening: 0,
    lightningFlash: 0,
    lastLightning: null,
  };
}

function createMockAtmosphere(): SkyAtmosphereOutput {
  return {
    dayPhase: 'day',
    sunElevation: 0.65,
    sunlightLevel: 0.9,
    skyTopColor: new THREE.Color('#2f78a8'),
    skyHorizonColor: new THREE.Color('#a8cde0'),
    fogColor: new THREE.Color('#9ebbc2'),
    fogDensity: 0.0028,
    sunColor: new THREE.Color('#fff4d9'),
    sunIntensity: 1.5,
    moonDirection: new THREE.Vector3(-0.6, -0.5, -0.6).normalize(),
    moonIntensity: 0.05,
  };
}

describe('Batch 6: Deep River Basin, Underwater Exploration & Freshwater Megafauna', () => {
  it('sculpts a wide deep river basin, deep central lake, two shallow gravel fords, and DoubleSide water', () => {
    expect(WORLD_SIZE).toBe(500);
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const seeds = ['jurassic-valley-001', 'river-basin-64'];

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      for (const seed of seeds) {
        const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
        const water = new WaterSystem(terrain, era, QUALITY_PRESETS.low);

        try {
          // Preserve Batch 4/5 17-child terrain invariant & dry gentle spawn.
          expect(terrain.group.children.length).toBe(17);
          const spawn = terrain.getRecommendedSpawnPoint();
          const spawnSample = terrain.sampleAt(spawn.x, spawn.z);
          expect(spawnSample.waterDepth).toBe(0);
          expect(spawnSample.slope).toBeLessThan(0.2);

          // Water surface uses DoubleSide for underwater Snell's window & TIR rendering.
          const waterMat = water.mesh.material as THREE.Material;
          expect(waterMat.side).toBe(THREE.DoubleSide);
          water.update(12.5, createMockAtmosphere(), createMockWeather(), 0);

          const wl = terrain.waterLevel;
          const riverPath = terrain.getRiverPath();
          expect(riverPath.length).toBeGreaterThan(40);

          // Verify widened river channel (halfWidth 11.5..16.5m in main valley reach) and deep thalweg (4.2..5.8m).
          let maxHalfWidth = 0;
          let maxRiverThalweg = 0;
          const perpOffsets = [-0.35, -0.18, 0, 0.18, 0.35];

          for (const node of riverPath) {
            if (node.t >= 0.42 && node.t <= 0.88) {
              if (node.halfWidth > maxHalfWidth) maxHalfWidth = node.halfWidth;
            }
            const nearFord =
              Math.abs(node.t - 0.48) < 0.08 || Math.abs(node.t - 0.72) < 0.08;
            if (!nearFord && node.t >= 0.28 && node.t <= 0.86) {
              const px = -node.tz;
              const pz = node.tx;
              for (const off of perpOffsets) {
                const depth =
                  wl -
                  terrain.getHeightAt(
                    node.x + px * node.halfWidth * off,
                    node.z + pz * node.halfWidth * off,
                  );
                if (depth > maxRiverThalweg) maxRiverThalweg = depth;
              }
            }
          }
          expect(maxHalfWidth).toBeGreaterThanOrEqual(11.5);
          expect(maxHalfWidth).toBeLessThanOrEqual(17.5);
          expect(maxRiverThalweg).toBeGreaterThanOrEqual(4.2);
          expect(maxRiverThalweg).toBeLessThanOrEqual(6.1);

          // Verify central lake deep swimming bowl (5.2..6.8m).
          const lake = terrain.getLakeInfo();
          let lakeMaxDepth = wl - terrain.getHeightAt(lake.center.x, lake.center.y);
          for (let a = 0; a < 12; a += 1) {
            const ang = (a / 12) * Math.PI * 2;
            const d =
              wl -
              terrain.getHeightAt(
                lake.center.x + Math.cos(ang) * lake.radius * 0.2,
                lake.center.y + Math.sin(ang) * lake.radius * 0.2,
              );
            if (d > lakeMaxDepth) lakeMaxDepth = d;
          }
          expect(lakeMaxDepth).toBeGreaterThanOrEqual(5.2);
          expect(lakeMaxDepth).toBeLessThanOrEqual(6.9);

          // Verify two crossable shallow gravel fords around t ≈ 0.48 and t ≈ 0.72 (~0.28m deep).
          for (const fordT of [0.48, 0.72]) {
            let closest = riverPath[0];
            let bestDiff = Infinity;
            for (const node of riverPath) {
              const diff = Math.abs(node.t - fordT);
              if (diff < bestDiff) {
                bestDiff = diff;
                closest = node;
              }
            }
            const fordDepth = wl - terrain.getHeightAt(closest.x, closest.z);
            expect(fordDepth).toBeGreaterThan(0.14);
            expect(fordDepth).toBeLessThan(0.45);
          }
        } finally {
          water.dispose();
          terrain.dispose();
        }
      }
    }
  });

  it('builds quality-scaled underwater scenery (kelp, boulders, driftwood, era fish) and supports underwater diving cameras', () => {
    const weather = createMockWeather();
    const atmosphere = createMockAtmosphere();

    for (const eraId of ['triassic', 'jurassic', 'cretaceous'] as EraId[]) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem('underwater-scenery-01', QUALITY_PRESETS.low, era);
      const waterfront = new LivingWaterfront(
        terrain,
        era,
        'underwater-scenery-01',
        QUALITY_PRESETS.low,
      );

      try {
        expect(waterfront.group.getObjectByName('UnderwaterKelp')).toBeDefined();
        expect(waterfront.group.getObjectByName('SubmergedBoulders')).toBeDefined();
        expect(waterfront.group.getObjectByName('SunkenDriftwood')).toBeDefined();
        expect(waterfront.group.getObjectByName('SchoolingFish')).toBeDefined();

        const lowCounts = waterfront.getCounts();
        expect(lowCounts.kelp).toBeGreaterThan(0);
        expect(lowCounts.boulders).toBeGreaterThan(0);
        expect(lowCounts.driftwood).toBeGreaterThan(0);
        expect(lowCounts.fish).toBeGreaterThan(0);

        waterfront.applyQuality(QUALITY_PRESETS.high);
        const highCounts = waterfront.getCounts();
        expect(highCounts.kelp).toBeGreaterThan(lowCounts.kelp);
        expect(highCounts.boulders).toBeGreaterThan(lowCounts.boulders);
        expect(highCounts.driftwood).toBeGreaterThan(lowCounts.driftwood);
        expect(highCounts.fish).toBeGreaterThan(lowCounts.fish);

        waterfront.update(2.5, weather, atmosphere);
        waterfront.update(5.0, weather, atmosphere);

        // Every waterfront geometry vertex must carry a finite unit normal (cancelled zero
        // normals generate NaN in PBR shaders and poison HalfFloat UnrealBloomPass on High).
        for (const child of waterfront.group.children) {
          if (!(child instanceof THREE.Mesh)) continue;
          const norm = child.geometry.getAttribute('normal');
          expect(norm, `${eraId} ${child.name} normal`).toBeDefined();
          for (let i = 0; i < norm.count; i += 1) {
            const len = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
            expect(
              Number.isFinite(len) && len > 0.9,
              `${eraId} ${child.name} v${i} normal len=${len}`,
            ).toBe(true);
          }
        }
      } finally {
        waterfront.dispose();
        terrain.dispose();
      }
    }

    // Verify Drone, Follow, FirstPerson, and CameraManager underwater clamping rules.
    const era = getEraConfig('cretaceous');
    const terrain = new TerrainSystem('camera-dive-test', QUALITY_PRESETS.low, era);
    const input = createIdleInputMock();
    const drone = new DroneCameraController(terrain);
    const follow = new FollowCameraController(terrain);
    const fp = new FirstPersonCameraController(terrain);
    const camMgr = new CameraManager(terrain, input, 'drone');

    try {
      const lake = terrain.getLakeInfo();
      const wl = terrain.getEffectiveWaterLevel();
      const bedY = terrain.getHeightAt(lake.center.x, lake.center.y);
      expect(wl - bedY).toBeGreaterThan(4.5);

      // 1. Drone dives below water surface and clamps cleanly at riverbed + 1.2m.
      const outPos = new THREE.Vector3();
      const outQuat = new THREE.Quaternion();
      drone.syncFromPose(new THREE.Vector3(lake.center.x, wl - 2.0, lake.center.y), outQuat);
      drone.getPose(outPos, outQuat);
      expect(outPos.y).toBeCloseTo(wl - 2.0, 4);
      expect(outPos.y).toBeLessThan(wl);

      drone.syncFromPose(new THREE.Vector3(lake.center.x, bedY - 10, lake.center.y), outQuat);
      drone.getPose(outPos, outQuat);
      expect(outPos.y).toBeCloseTo(bedY + 1.2, 4);

      // 2. FollowCamera descends underwater for submerged targets while keeping above-water targets above surface.
      const submergedPose: FollowTargetPose = {
        id: 1,
        generation: 1,
        activityKey: 'faunaIntent.patrol',
        stress: 0,
        speciesId: 'leptocleidus',
        x: lake.center.x,
        y: wl - 3.2,
        z: lake.center.y,
        heading: 0,
        bodyHeightM: 0.9,
        bodyLengthM: 3.2,
        state: 'wander',
        ageStage: 'adult',
        hunger: 0.2,
        thirst: 0,
        energy: 0.9,
        health: 1,
      };
      follow.setTargetPose(submergedPose);
      follow.syncFromPose(
        new THREE.Vector3(lake.center.x + 4, wl - 3.0, lake.center.y + 4),
        outQuat,
      );
      follow.getPose(outPos, outQuat);
      const camBedY = terrain.getHeightAt(outPos.x, outPos.z);
      expect(outPos.y).toBeGreaterThanOrEqual(camBedY + 0.85 - 1e-4);
      expect(outPos.y).toBeLessThan(wl);

      const surfacePose: FollowTargetPose = {
        ...submergedPose,
        id: 2,
        speciesId: 'triceratops',
        y: wl + 0.5,
        bodyHeightM: 2.8,
        bodyLengthM: 8.2,
      };
      follow.setTargetPose(surfacePose);
      follow.syncFromPose(
        new THREE.Vector3(lake.center.x + 6, wl - 2.0, lake.center.y + 6),
        outQuat,
      );
      follow.getPose(outPos, outQuat);
      expect(outPos.y).toBeGreaterThanOrEqual(wl + 0.85 - 1e-4);

      // 3. FirstPersonCamera always stays above water even when synced over the deep lake.
      fp.syncFromPose(new THREE.Vector3(lake.center.x, wl - 3.0, lake.center.y), outQuat);
      fp.getPose(outPos, outQuat);
      expect(outPos.y).toBeGreaterThan(wl + 0.5);

      // 4. CameraManager allows underwater drone flyToPose while keeping autoOrbit above water.
      camMgr.flyToPose(
        new THREE.Vector3(lake.center.x, wl - 2.2, lake.center.y),
        new THREE.Vector3(lake.center.x + 6, wl - 2.4, lake.center.y),
      );
      for (let i = 0; i < 40; i += 1) {
        camMgr.update(0.05);
      }
      expect(camMgr.camera.position.y).toBeLessThan(wl);
      expect(camMgr.camera.position.y).toBeGreaterThanOrEqual(
        terrain.getHeightAt(camMgr.camera.position.x, camMgr.camera.position.z) + 0.6 - 1e-3,
      );
    } finally {
      camMgr.dispose();
      terrain.dispose();
    }
  });

  it('simulates all 6 freshwater species across all 3 eras with POOL_CAPACITY=112, deep-water aquatic safety, basking, and ambush hunting', () => {
    const eraExpectations: Array<{
      eraId: EraId;
      freshwater: string[];
      terrestrial: string[];
    }> = [
      {
        eraId: 'triassic',
        freshwater: ['phytosaur', 'proganochelys'],
        terrestrial: ['plateosaurus', 'coelophysis', 'herrerasaurus', 'postosuchus'],
      },
      {
        eraId: 'jurassic',
        freshwater: ['goniopholis'],
        terrestrial: ['brachiosaurus', 'diplodocus', 'stegosaurus', 'allosaurus', 'compsognathus', 'pterosaur'],
      },
      {
        eraId: 'cretaceous',
        freshwater: ['deinosuchus', 'spinosaurus', 'leptocleidus'],
        terrestrial: ['tyrannosaurus', 'triceratops', 'edmontosaurus', 'ankylosaurus', 'parasaurolophus'],
      },
    ];

    for (const { eraId, freshwater, terrestrial } of eraExpectations) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem(`batch6-fauna-${eraId}`, QUALITY_PRESETS.high, era);
      const flora = new FloraSimulation(terrain, era, `batch6-fauna-${eraId}`, QUALITY_PRESETS.high);
      const fauna = new FaunaSimulation(
        terrain,
        flora,
        era,
        `batch6-fauna-${eraId}`,
        QUALITY_PRESETS.high,
      );

      try {
        expect(fauna.getPoolCapacity()).toBe(112);

        const initialStats = fauna.getStats();
        for (const id of freshwater) {
          expect(initialStats.bySpecies[id], `${eraId} missing ${id}`).toBeGreaterThanOrEqual(1);
        }
        for (const id of terrestrial) {
          expect(initialStats.bySpecies[id], `${eraId} terrestrial starved: ${id}`).toBeGreaterThanOrEqual(1);
        }

        const wl = terrain.getEffectiveWaterLevel();
        const env = createFaunaEnv(wl);

        // Verify Leptocleidus spawns strictly in deep water (>= 1.8m).
        if (eraId === 'cretaceous') {
          const plesiosaurs = fauna
            .getPool()
            .filter((r) => r.active && r.speciesId === 'leptocleidus');
          expect(plesiosaurs.length).toBeGreaterThanOrEqual(2);
          for (const p of plesiosaurs) {
            const groundY = terrain.getHeightAt(p.x, p.z);
            expect(wl - groundY).toBeGreaterThanOrEqual(1.8 - 1e-4);
            expect(p.y).toBeGreaterThanOrEqual(groundY + 0.59);
            expect(p.y).toBeLessThanOrEqual(wl - 0.34);
          }
        }

        // Step across 1x (1/30), 10x (0.25), and 100x (0.5) speeds and verify invariants.
        const stepSchedule = [1 / 30, 1 / 30, 0.25, 0.25, ...new Array<number>(40).fill(0.5)];
        for (const dt of stepSchedule) {
          fauna.step(dt, env);

          for (const rec of fauna.getPool()) {
            if (!rec.active) continue;
            expect(Number.isFinite(rec.x)).toBe(true);
            expect(Number.isFinite(rec.y)).toBe(true);
            expect(Number.isFinite(rec.z)).toBe(true);
            expect(Number.isFinite(rec.vx)).toBe(true);
            expect(Number.isFinite(rec.vz)).toBe(true);
            expect(Number.isFinite(rec.heading)).toBe(true);
            expect(Number.isFinite(rec.pitch)).toBe(true);
            expect(Number.isFinite(rec.bank)).toBe(true);
            expect(Math.abs(rec.x)).toBeLessThanOrEqual(WORLD_HALF_SIZE);
            expect(Math.abs(rec.z)).toBeLessThanOrEqual(WORLD_HALF_SIZE);

            const groundY = terrain.getHeightAt(rec.x, rec.z);
            if (rec.speciesId === 'leptocleidus' && rec.state !== 'die') {
              expect(wl - groundY).toBeGreaterThanOrEqual(1.6 - 1e-4);
              expect(rec.y).toBeGreaterThanOrEqual(groundY + 0.55);
              expect(rec.y).toBeLessThanOrEqual(wl - 0.30);
            } else if (freshwater.includes(rec.speciesId)) {
              // Semiaquatic species never clip below terrain/riverbed.
              expect(rec.y).toBeGreaterThanOrEqual(groundY - 1e-3);
            }
          }
        }

        // Verify Deinosuchus shoreline ambush hunting & semiaquatic dry basking in Cretaceous.
        if (eraId === 'cretaceous') {
          const deino = fauna
            .getPool()
            .find((r) => r.active && r.speciesId === 'deinosuchus' && r.state !== 'die')!;
          const edmonto = fauna
            .getPool()
            .find((r) => r.active && r.speciesId === 'edmontosaurus' && r.state !== 'die')!;

          const swimSpots = (
            fauna as unknown as { swimSpots: Array<{ x: number; z: number; depth: number }> }
          ).swimSpots;
          const baskSpots = (
            fauna as unknown as { baskSpots: Array<{ x: number; z: number; groundY: number }> }
          ).baskSpots;
          expect(swimSpots.length).toBeGreaterThan(10);
          expect(baskSpots.length).toBeGreaterThan(6);
          for (const s of swimSpots) {
            expect(s.depth).toBeGreaterThanOrEqual(1.8 - 1e-4);
          }
          for (const b of baskSpots) {
            expect(terrain.sampleAt(b.x, b.z).waterDepth).toBe(0);
          }

          // Place a drinking Edmontosaurus right next to a hungry Deinosuchus near the water.
          const anchor = baskSpots[0];
          Object.assign(edmonto, {
            x: anchor.x,
            z: anchor.z,
            y: anchor.groundY,
            state: 'drink',
            stateTimer: 20,
          });
          Object.assign(deino, {
            x: anchor.x + 8,
            z: anchor.z + 4,
            y: terrain.getHeightAt(anchor.x + 8, anchor.z + 4),
            state: 'wander',
            stateTimer: 0,
            hunger: 0.72,
            satiatedCooldown: 0,
            energy: 0.9,
          });
          fauna.step(0.5, env);
          expect(deino.state).toBe('hunt');
          expect(deino.targetAnimalId).toBe(edmonto.id);

          // Verify Leptocleidus periodic surfacing to breathe (~waterLevel - 0.35) while staying in deep water.
          const lepto = fauna
            .getPool()
            .find((r) => r.active && r.speciesId === 'leptocleidus' && r.state !== 'die')!;
          const deepSpot = swimSpots[0];
          Object.assign(lepto, {
            x: deepSpot.x,
            z: deepSpot.z,
            y: wl - 2.4,
            state: 'wander',
            stateTimer: 12,
            hunger: 0.1,
            energy: 0.9,
          });
          (fauna as unknown as { slotBreathTimer: Float32Array }).slotBreathTimer[lepto.id] = 0;
          const startBreathY = lepto.y;
          for (let b = 0; b < 5; b += 1) {
            fauna.step(0.4, env);
          }
          expect(lepto.y).toBeGreaterThan(startBreathY + 0.4);
          expect(lepto.y).toBeLessThanOrEqual(wl - 0.3);
          expect(wl - terrain.getHeightAt(lepto.x, lepto.z)).toBeGreaterThanOrEqual(1.6 - 1e-4);

          // Verify semiaquatic hauling out to bask on a dry sandbar (waterDepth === 0).
          const spino = fauna
            .getPool()
            .find((r) => r.active && r.speciesId === 'spinosaurus' && r.state !== 'die')!;
          Object.assign(spino, {
            x: anchor.x,
            z: anchor.z,
            y: anchor.groundY,
            state: 'sleep',
            stateTimer: 18,
            targetX: anchor.x,
            targetZ: anchor.z,
            hunger: 0.2,
            thirst: 0.1,
            energy: 0.4,
          });
          fauna.step(0.5, env);
          expect(spino.state).toBe('sleep');
          expect(terrain.sampleAt(spino.x, spino.z).waterDepth).toBe(0);
          expect(spino.y).toBeCloseTo(terrain.getHeightAt(spino.x, spino.z), 3);
        }
      } finally {
        fauna.dispose();
        flora.dispose();
        terrain.dispose();
      }
    }
  }, 30000);

  it('renders all 3 eras cleanly in FaunaRenderer, keeps Spinosaurus on its 5-part procedural rig, and animates Leptocleidus flippers', () => {
    const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 600);

    // 1. Verify full simulation rendering across all 3 eras with both 4-arg and 5-arg update().
    for (const eraId of ['triassic', 'jurassic', 'cretaceous'] as EraId[]) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem(`render-${eraId}`, QUALITY_PRESETS.low, era);
      const flora = new FloraSimulation(terrain, era, `render-${eraId}`, QUALITY_PRESETS.low);
      const fauna = new FaunaSimulation(terrain, flora, era, `render-${eraId}`, QUALITY_PRESETS.low);
      const renderer = new FaunaRenderer(fauna, era, QUALITY_PRESETS.low);

      try {
        const lake = terrain.getLakeInfo();
        const wl = terrain.getEffectiveWaterLevel();
        camera.position.set(lake.center.x, wl + 38, lake.center.y + 68);
        camera.lookAt(lake.center.x, wl, lake.center.y);

        // 4-arg backward-compatible call and 5-arg waterLevel-aware call.
        renderer.update(0.5, 0.016, camera, null);
        renderer.update(1.0, 0.016, camera, null, wl);
        expect(renderer.getVisibleCount()).toBeGreaterThan(0);
      } finally {
        renderer.dispose();
        fauna.dispose();
        flora.dispose();
        terrain.dispose();
      }
    }

    // 2. Focused close-up test for Spinosaurus (non-V6 guard + swim vs shore pose) & Leptocleidus flippers.
    const waterLevel = 6.0;
    const spinoRec = Object.assign(createEmptyRecord(0), {
      active: true,
      speciesId: 'spinosaurus',
      x: 0,
      y: waterLevel + 0.5, // on shore
      z: 0,
      vx: 0,
      vz: 2.5,
      animPhase: 1.2,
      stridePhase: 0.35,
    });
    const leptoRec = Object.assign(createEmptyRecord(1), {
      active: true,
      speciesId: 'leptocleidus',
      x: 4,
      y: waterLevel - 2.2, // submerged
      z: 0,
      vx: 0,
      vz: 3.4,
      pitch: 0.12,
      animPhase: 0.8,
    });
    const pool = [spinoRec, leptoRec];
    const renderer = new FaunaRenderer(
      { getPool: () => pool, getPoolCapacity: () => pool.length },
      getEraConfig('cretaceous'),
      QUALITY_PRESETS.high,
    );

    try {
      camera.position.set(2, waterLevel + 3, 18);
      camera.lookAt(2, waterLevel, 0);

      // Select Spinosaurus up close: must NOT instantiate a V6 SkinnedMesh closeup!
      renderer.update(0.5, 0.1, camera, 0, waterLevel);
      const skinnedVisible = renderer.group.children.filter(
        (c): c is THREE.SkinnedMesh => c instanceof THREE.SkinnedMesh && c.visible,
      );
      expect(skinnedVisible).toHaveLength(0);

      const spinoBody = renderer.group.getObjectByName(
        'fauna-spinosaurus-body',
      ) as THREE.InstancedMesh;
      const spinoLimbsA = renderer.group.getObjectByName(
        'fauna-spinosaurus-limbsA',
      ) as THREE.InstancedMesh;
      const leptoLimbsA = renderer.group.getObjectByName(
        'fauna-leptocleidus-limbsA',
      ) as THREE.InstancedMesh;
      const leptoLimbsB = renderer.group.getObjectByName(
        'fauna-leptocleidus-limbsB',
      ) as THREE.InstancedMesh;

      expect(spinoBody.count).toBe(1);
      expect(leptoLimbsA.count).toBe(1);
      expect(leptoLimbsB.count).toBe(1);
      expect(leptoLimbsA.morphTexture).toBeTruthy();
      expect(leptoLimbsB.morphTexture).toBeTruthy();

      const shoreLimbMat = new THREE.Matrix4();
      spinoLimbsA.getMatrixAt(0, shoreLimbMat);

      // Transition Spinosaurus into deep swimming water and advance phase.
      spinoRec.y = waterLevel - 2.35;
      spinoRec.animPhase = 2.6;
      leptoRec.animPhase = 2.1;
      for (let i = 0; i < 6; i += 1) {
        renderer.update(1.0 + i * 0.15, 0.15, camera, 0, waterLevel);
      }

      const swimLimbMat = new THREE.Matrix4();
      spinoLimbsA.getMatrixAt(0, swimLimbMat);
      expect(swimLimbMat.elements.every(Number.isFinite)).toBe(true);
      expect(swimLimbMat.equals(shoreLimbMat)).toBe(false);

      // Verify Leptocleidus hydrofoil morph weights are finite and phase-offset between front/rear flippers.
      const frontMorph = (leptoLimbsA.morphTexture!.image.data as Float32Array)[1];
      const rearMorph = (leptoLimbsB.morphTexture!.image.data as Float32Array)[1];
      expect(Number.isFinite(frontMorph) && Number.isFinite(rearMorph)).toBe(true);
      expect(Math.abs(frontMorph - rearMorph)).toBeGreaterThan(0.05);
    } finally {
      renderer.dispose();
    }
  });

  it('draws river ribbon and aquatic dots in MinimapController and runs underwater lowpass + 6 freshwater calls in SoundscapeManager', () => {
    // 1. MinimapController test with minimal DOM & Canvas2D mock.
    const drawOps: Array<{ op: string; value?: string }> = [];
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(() => drawOps.push({ op: 'fillRect', value: mockCtx.fillStyle })),
      strokeRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(() => drawOps.push({ op: 'riverCurve' })),
      arc: vi.fn(() => drawOps.push({ op: 'arc', value: mockCtx.fillStyle })),
      rect: vi.fn(),
      fill: vi.fn(() => drawOps.push({ op: 'fill', value: mockCtx.fillStyle })),
      stroke: vi.fn(() => drawOps.push({ op: 'stroke', value: mockCtx.strokeStyle })),
    };

    const makeMockEl = (tag: string) => {
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        textContent: '',
        title: '',
        type: '',
        hidden: false,
        width: 140,
        height: 140,
        clientWidth: 140,
        clientHeight: 140,
        setAttribute: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        append: vi.fn(),
        remove: vi.fn(),
        getContext: tag === 'canvas' ? vi.fn(() => mockCtx) : vi.fn(),
      };
      return el;
    };

    const origDocument = globalThis.document;
    const origWindow = globalThis.window;

    try {
      (globalThis as unknown as { document: unknown }).document = {
        documentElement: { lang: '' },
        title: '',
        createElement: (tag: string) => makeMockEl(tag),
      };

      const mount = makeMockEl('div') as unknown as HTMLElement;
      const minimap = new MinimapController(mount, { i18n: new I18n('en') });
      const activeAquatic = Object.assign(createEmptyRecord(0), {
        active: true,
        speciesId: 'leptocleidus',
        x: 10,
        z: -15,
      });

      const frame: MinimapFrame = {
        halfSize: 250,
        lake: { x: 0, z: 0, radius: 34 },
        riverPath: [
          { x: -120, z: -120, halfWidth: 12 },
          { x: -60, z: -50, halfWidth: 14 },
          { x: 0, z: 0, halfWidth: 15 },
        ],
        volcano: { x: 140, z: -130 },
        hazards: [],
        fauna: [activeAquatic],
        classify: (id) => (id === 'leptocleidus' ? 'aquatic' : 'herbivore'),
        camera: { x: 0, z: 40, yaw: 0 },
      };

      minimap.update(frame, 1000);
      minimap.dispose();

      const firstRiverIdx = drawOps.findIndex((o) => o.op === 'riverCurve');
      const firstLakeIdx = drawOps.findIndex(
        (o) => o.op === 'arc' && o.value === 'rgba(72, 149, 194, 0.45)',
      );
      const aquaticFill = drawOps.some((o) => o.op === 'fill' && o.value === '#38bdf8');
      expect(firstRiverIdx).toBeGreaterThan(-1);
      expect(firstLakeIdx).toBeGreaterThan(firstRiverIdx);
      expect(aquaticFill).toBe(true);

      // 2. SoundscapeManager underwater lowpass filter & 6 freshwater animal calls test.
      const freqTargets: number[] = [];
      const createdNodes: Array<{ disconnected: boolean; onended?: () => void }> = [];

      const makeParam = (initial = 0) => ({
        value: initial,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        setTargetAtTime: vi.fn((target: number) => {
          freqTargets.push(target);
        }),
      });

      const makeNode = () => {
        const node = {
          disconnected: false,
          connect: vi.fn(),
          disconnect: vi.fn(() => {
            node.disconnected = true;
          }),
        };
        createdNodes.push(node);
        return node;
      };

      class MockAudioContext {
        sampleRate = 44100;
        currentTime = 1.0;
        state = 'running';
        destination = makeNode();
        createBuffer(_ch: number, len: number) {
          const data = new Float32Array(len);
          return { duration: len / 44100, getChannelData: () => data };
        }
        createGain() {
          return Object.assign(makeNode(), { gain: makeParam(1) });
        }
        createBiquadFilter() {
          return Object.assign(makeNode(), {
            type: 'lowpass',
            frequency: makeParam(20000),
            Q: makeParam(1),
          });
        }
        createDynamicsCompressor() {
          return Object.assign(makeNode(), {
            threshold: makeParam(-10),
            knee: makeParam(18),
            ratio: makeParam(4),
            attack: makeParam(0.01),
            release: makeParam(0.2),
          });
        }
        createStereoPanner() {
          return Object.assign(makeNode(), { pan: makeParam(0) });
        }
        createBufferSource() {
          const src = Object.assign(makeNode(), {
            buffer: null as unknown,
            loop: false,
            loopStart: 0,
            loopEnd: 0,
            onended: null as null | (() => void),
            start: vi.fn(),
            stop: vi.fn(),
          });
          return src;
        }
        createOscillator() {
          const osc = Object.assign(makeNode(), {
            type: 'sine',
            frequency: makeParam(440),
            onended: null as null | (() => void),
            start: vi.fn(),
            stop: vi.fn(),
          });
          return osc;
        }
        resume() {
          return Promise.resolve();
        }
        close() {
          this.state = 'closed';
          return Promise.resolve();
        }
      }

      (globalThis as unknown as { window: unknown }).window = {
        AudioContext: MockAudioContext,
      };

      const soundscape = new SoundscapeManager();
      soundscape.unlock();
      expect(soundscape.isUnlocked()).toBe(true);

      const baseAudioInput: AudioEnvironmentInput = {
        realDeltaSeconds: 0.1,
        paused: false,
        windStrength: 0.3,
        rainIntensity: 0,
        lightningTime: null,
        waterProximity: 0.8,
        sunlightLevel: 0.9,
        humidity: 0.6,
        volcanoIntensity: 0,
        wildfireIntensity: 0,
        meteorPhase: 'idle',
        nearbyAnimalCall: null,
        cameraUnderwater: false,
      };

      freqTargets.length = 0;
      soundscape.update({ ...baseAudioInput, cameraUnderwater: true });
      expect(freqTargets).toContain(360);

      freqTargets.length = 0;
      soundscape.update({ ...baseAudioInput, cameraUnderwater: false });
      expect(freqTargets).toContain(20000);

      // Trigger all 6 freshwater procedural calls cleanly.
      const freshwaterArchetypes: FaunaArchetype[] = [
        'phytosaur',
        'proganochelys',
        'goniopholis',
        'deinosuchus',
        'spinosaurus',
        'leptocleidus',
      ];
      for (const archetype of freshwaterArchetypes) {
        (soundscape as unknown as { nextAnimalCallTimer: number }).nextAnimalCallTimer = 0;
        expect(() =>
          soundscape.update({
            ...baseAudioInput,
            realDeltaSeconds: 0.05,
            nearbyAnimalCall: { archetype, distanceNorm: 0.2 },
            animalCallPan: 0.25,
          }),
        ).not.toThrow();
      }

      soundscape.dispose();
      expect(soundscape.isUnlocked()).toBe(false);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { window: unknown }).window = origWindow;
    }
  });

  it('keeps waterfall/river channels clear of flora, skips surface ripples for deep-submerged fauna, and blends underwater atmosphere layers cleanly', () => {
    const era = getEraConfig('cretaceous');
    const seed = 'jurassic-valley-001';
    const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
    const flora = new FloraSimulation(terrain, era, seed, QUALITY_PRESETS.low);
    const fauna = new FaunaSimulation(terrain, flora, era, seed, QUALITY_PRESETS.low);
    const traces = new AnimalTraces();
    const sky = new SkySystem(era, seed, terrain.getVolcanoSummit(), QUALITY_PRESETS.low, terrain.waterLevel);
    const water = new WaterSystem(terrain, era, QUALITY_PRESETS.low);
    const weather = new WeatherSystem(era, seed, QUALITY_PRESETS.low);
    const canopy = new CanopyAir(seed, era.atmosphere.humidity);

    try {
      // Zero trees or shrubs should ever spawn inside the waterfall cascade or river channel.
      for (const plant of flora.getPool()) {
        if (!plant.active) continue;
        expect(terrain.isInRiverChannel(plant.x, plant.z, 1.0)).toBe(false);
      }

      // Deep-submerged aquatic fauna (leptocleidus well below waterLevel) must not emit surface water rings.
      const lepto = fauna.getPool().find((a) => a.active && a.speciesId === 'leptocleidus');
      expect(lepto).toBeDefined();
      const deepSpot = terrain.getLakeInfo();
      const deepGround = terrain.getHeightAt(deepSpot.center.x, deepSpot.center.y);
      const wl = terrain.getEffectiveWaterLevel();
      expect(wl - deepGround).toBeGreaterThan(3.5);
      // Isolate only one deep-submerged leptocleidus moving horizontally at depth.
      for (const a of fauna.getPool()) {
        if (a.active && a.id !== lepto!.id) a.active = false;
      }
      lepto!.x = deepSpot.center.x;
      lepto!.z = deepSpot.center.y;
      lepto!.y = deepGround + 0.8;
      const camPos = new THREE.Vector3(lepto!.x, lepto!.y + 1, lepto!.z + 6);
      traces.update(1.0, terrain, fauna, camPos);
      lepto!.x += 3.0;
      traces.update(2.0, terrain, fauna, camPos);
      const rippleMesh = traces.group.children[1] as THREE.InstancedMesh;
      expect(rippleMesh.count).toBe(0);

      // Underwater atmosphere blending hides above-water sunbeams/rain/clouds cleanly without throwing.
      const mockWeather = createMockWeather();
      mockWeather.rainIntensity = 0.85;
      const mockAtmo = createMockAtmosphere();
      const underColor = new THREE.Color('#0d3b3e');
      sky.setUnderwaterBlend(1, underColor);
      water.update(5.0, mockAtmo, mockWeather, 0, 1, underColor, 0.048);
      weather.updateVisuals(5.0, camPos, underColor, 1);
      canopy.update(5.0, camPos, 'medium', flora.getPool(), sky.sunDirection, mockAtmo, mockWeather, 2.0, 1);
      const beams = canopy.group.getObjectByName('Canopy sunlight')!;
      const rain = weather.group.getObjectByName('RainStreaks')!;
      expect(beams.visible).toBe(false);
      expect(rain.visible).toBe(false);
    } finally {
      canopy.dispose();
      weather.dispose();
      water.dispose();
      sky.dispose();
      traces.dispose();
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });
});
