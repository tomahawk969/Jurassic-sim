import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FollowCameraController } from '../src/camera/followCamera';
import type { ExplorationInput } from '../src/camera/inputState';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type {
  EraId,
  FloraArchetype,
  FloraEnvironmentState,
  FollowTargetPose,
  WeatherState,
} from '../src/data/types';
import { getFaunaSpecies } from '../src/fauna/faunaRegistry';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { getAllFloraSpecies, getFloraSpeciesForEra } from '../src/flora/speciesRegistry';
import { HorizonSkirt } from '../src/world/horizonSkirt';
import { WorldLandmarks } from '../src/world/landmarks';
import type { SkyAtmosphereOutput } from '../src/world/sky';
import { TerrainSystem, WORLD_HALF_SIZE } from '../src/world/terrain';
import { HeadwaterWaterfall } from '../src/world/waterfall';
import { LivingWaterfront } from '../src/world/waterfront';

function createMockAtmosphere(sunlightLevel = 0.9): SkyAtmosphereOutput {
  return {
    dayPhase: sunlightLevel > 0.25 ? 'day' : 'night',
    sunElevation: sunlightLevel > 0.25 ? 0.58 : -0.22,
    sunlightLevel,
    skyTopColor: new THREE.Color('#3c6878'),
    skyHorizonColor: new THREE.Color('#9ebaa8'),
    fogColor: new THREE.Color('#8ea897'),
    fogDensity: 0.0042,
    sunColor: new THREE.Color('#ffe9c2'),
    sunIntensity: sunlightLevel > 0.25 ? 1.7 : 0,
    moonDirection: new THREE.Vector3(-0.3, 0.7, -0.4).normalize(),
    moonIntensity: sunlightLevel > 0.25 ? 0 : 0.35,
  };
}

function createMockWeather(rainIntensity = 0): WeatherState {
  return {
    mode: rainIntensity > 0.5 ? 'rain' : 'clear',
    current: rainIntensity > 0.5 ? 'rain' : 'clear',
    target: rainIntensity > 0.5 ? 'rain' : 'clear',
    transitionProgress: 1,
    cloudCover: 0.28,
    rainIntensity,
    fogMultiplier: 1,
    windStrength: 0.5,
    windDirectionX: 0.8,
    windDirectionZ: 0.6,
    stormDarkening: rainIntensity * 0.6,
    lightningFlash: 0,
    lastLightning: null,
  };
}

describe('Map Realism & Living Waterfront (A+B)', () => {
  it('stitches HorizonSkirt cleanly to terrain borders across all eras without altering TerrainSystem chunk count', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem('realism-seed', QUALITY_PRESETS.low, era);
      const skirt = new HorizonSkirt(terrain, era, 'realism-seed');

      // Ensure TerrainSystem still preserves the exact 17-child invariant expected by check-forest
      expect(terrain.group.children.length).toBe(17);

      const pos = skirt.mesh.geometry.getAttribute('position');
      const col = skirt.mesh.geometry.getAttribute('color');
      expect(pos.count).toBeGreaterThan(500);
      expect(col.count).toBe(pos.count);

      let maxRadial = 0;
      for (let i = 0; i < pos.count; i += 1) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
        maxRadial = Math.max(maxRadial, Math.hypot(x, z));

        // Inner border ring aligns to ±250m terrain edge with -0.16m tuck
        if (Math.max(Math.abs(x), Math.abs(z)) <= WORLD_HALF_SIZE + 1e-4) {
          expect(Math.abs(y - (terrain.getHeightAt(x, z) - 0.16))).toBeLessThan(1e-3);
        }
      }

      // Extends beyond playable terrain to form distant horizon ring inside sky dome (680m)
      expect(maxRadial).toBeGreaterThan(560);
      expect(maxRadial).toBeLessThan(670);

      skirt.dispose();
      terrain.dispose();
    }
  });

  it('builds WorldLandmarks outcrops, columnar basalt, caldera glow, and geothermal steam with quality scaling', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.medium, era);
    const landmarks = new WorldLandmarks(terrain, era, 'jurassic-valley-001', QUALITY_PRESETS.high);

    const highOutcrops = landmarks.getOutcropCount();
    const highBasalt = landmarks.getBasaltCount();
    expect(highOutcrops).toBeGreaterThan(25);
    expect(highBasalt).toBeGreaterThan(40);
    expect(landmarks.group.getObjectByName('CalderaEmberGlow')).toBeDefined();
    expect(landmarks.group.getObjectByName('GeothermalSteam')).toBeDefined();

    landmarks.applyQuality(QUALITY_PRESETS.low);
    expect(landmarks.getOutcropCount()).toBeLessThanOrEqual(highOutcrops);
    expect(landmarks.getBasaltCount()).toBeLessThanOrEqual(highBasalt);

    const sunDir = new THREE.Vector3(0.4, 0.7, 0.4).normalize();
    expect(() =>
      landmarks.update(12.5, createMockWeather(0), createMockAtmosphere(0.85), sunDir, 0.35),
    ).not.toThrow();

    landmarks.dispose();
    terrain.dispose();
  });

  it('builds HeadwaterWaterfall along the river drop with finite view pose and plunge pool mist', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.medium, era);
    const waterfall = new HeadwaterWaterfall(
      terrain,
      era,
      'jurassic-valley-001',
      QUALITY_PRESETS.medium,
    );

    const pose = waterfall.getViewPose();
    const plunge = waterfall.getPlungePosition();
    for (const v of [pose.position, pose.lookAt, plunge]) {
      expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
    }
    expect(pose.position.y).toBeGreaterThan(terrain.waterLevel);
    expect(waterfall.group.getObjectByName('WaterfallCascade')).toBeDefined();
    expect(waterfall.group.getObjectByName('WaterfallMist')).toBeDefined();

    const sunDir = new THREE.Vector3(0.5, 0.65, 0.4).normalize();
    expect(() =>
      waterfall.update(5.2, createMockWeather(0.4), createMockAtmosphere(0.75), sunDir, 0.25),
    ).not.toThrow();

    waterfall.dispose();
    terrain.dispose();
  });

  it('builds LivingWaterfront with era-accurate blossoms, underwater pebbles, fish, and weather-reactive dragonflies', () => {
    const jurassicEra = getEraConfig('jurassic');
    const jurTerrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.medium, jurassicEra);
    const jurWaterfront = new LivingWaterfront(
      jurTerrain,
      jurassicEra,
      'jurassic-valley-001',
      QUALITY_PRESETS.high,
    );
    const jurCounts = jurWaterfront.getCounts();
    expect(jurCounts.reeds).toBeGreaterThan(100);
    expect(jurCounts.pads).toBeGreaterThan(20);
    expect(jurCounts.blossoms).toBe(0); // No angiosperm blossoms in Late Jurassic
    expect(jurCounts.pebbles).toBeGreaterThan(50);
    expect(jurCounts.fish).toBeGreaterThan(15);
    expect(jurCounts.dragonflies).toBeGreaterThan(10);

    // Dragonflies active in calm daylight, hidden during heavy rainstorms or deep night
    const dragonflies = jurWaterfront.group.getObjectByName('LakesideDragonflies')!;
    jurWaterfront.update(4.0, createMockWeather(0), createMockAtmosphere(0.9));
    expect(dragonflies.visible).toBe(true);
    jurWaterfront.update(6.0, createMockWeather(0.85), createMockAtmosphere(0.7));
    expect(dragonflies.visible).toBe(false);
    jurWaterfront.update(8.0, createMockWeather(0), createMockAtmosphere(0.05));
    expect(dragonflies.visible).toBe(false);

    // Seasonal water level shift updates pad heights safely
    jurTerrain.setWaterLevelOffset(0.42);
    expect(() =>
      jurWaterfront.update(10.0, createMockWeather(0), createMockAtmosphere(0.8)),
    ).not.toThrow();

    jurWaterfront.dispose();
    jurTerrain.dispose();

    // Cretaceous era allows angiosperm water lily blossoms
    const cretEra = getEraConfig('cretaceous');
    const cretTerrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.medium, cretEra);
    const cretWaterfront = new LivingWaterfront(
      cretTerrain,
      cretEra,
      'jurassic-valley-001',
      QUALITY_PRESETS.high,
    );
    expect(cretWaterfront.getCounts().blossoms).toBeGreaterThan(0);

    cretWaterfront.dispose();
    cretTerrain.dispose();
  });

  it('enforces hot-spring exclusion zones in FloraSimulation, high-res HotSpringRim normals, and soft WaterfallMist alpha across all eras', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const sunDir = new THREE.Vector3(0.45, 0.72, 0.4).normalize();

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      expect(era.rules.allowGrass).toBe(false);
      expect(era.rules.allowFlowers).toBe(eraId === 'cretaceous');

      const seed = `batch8-${eraId}-001`;
      const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
      const landmarks = new WorldLandmarks(terrain, era, seed, QUALITY_PRESETS.medium);
      const zones = landmarks.getExclusionZones();
      const hotSpringPos = landmarks.getHotSpringPosition();

      expect(hotSpringPos).not.toBeNull();
      expect(zones.length).toBeGreaterThanOrEqual(1);
      expect(
        zones.some(
          (z) =>
            z.radius >= 8 &&
            hotSpringPos !== null &&
            Math.hypot(z.x - hotSpringPos.x, z.z - hotSpringPos.z) < 0.01,
        ),
      ).toBe(true);

      // HotSpringRim mesh: >= 384 vertices (64 segments x 6 rings) with finite unit normals
      const rimObj = landmarks.group.getObjectByName('HotSpringRim');
      expect(rimObj).toBeInstanceOf(THREE.Mesh);
      const rimMesh = rimObj as THREE.Mesh;
      const rimPos = rimMesh.geometry.getAttribute('position');
      const rimNormal = rimMesh.geometry.getAttribute('normal');
      expect(rimPos.count).toBeGreaterThanOrEqual(384);
      expect(rimNormal.count).toBe(rimPos.count);
      for (let i = 0; i < rimNormal.count; i += 1) {
        const nx = rimNormal.getX(i);
        const ny = rimNormal.getY(i);
        const nz = rimNormal.getZ(i);
        expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)).toBe(true);
        const len = Math.hypot(nx, ny, nz);
        expect(len).toBeGreaterThan(0.9);
        expect(len).toBeLessThan(1.1);
      }

      // FloraSimulation with exclusion zones: zero active plants inside any zone initially & after stepping
      const flora = new FloraSimulation(terrain, era, seed, QUALITY_PRESETS.low, zones);
      expect(flora.getStats().totalActive).toBeGreaterThan(0);

      const countPlantsInZones = (): number => {
        let inside = 0;
        const pool = flora.getPool();
        for (let i = 0; i < pool.length; i += 1) {
          const plant = pool[i];
          if (!plant.active) {
            continue;
          }
          for (let zIdx = 0; zIdx < zones.length; zIdx += 1) {
            const zone = zones[zIdx];
            const dx = plant.x - zone.x;
            const dz = plant.z - zone.z;
            if (dx * dx + dz * dz <= zone.radius * zone.radius) {
              inside += 1;
              break;
            }
          }
        }
        return inside;
      };

      expect(countPlantsInZones()).toBe(0);

      const floraEnv: FloraEnvironmentState = {
        seasonMoistureMultiplier: 1.0,
        seasonGrowthMultiplier: 1.2,
        seasonFoliageDryness: 0.1,
        rainIntensity: 0.25,
        sunlightLevel: 0.9,
        windDirectionX: 0.8,
        windDirectionZ: 0.6,
        windStrength: 0.65,
        waterLevel: terrain.getEffectiveWaterLevel(),
      };
      for (let tick = 0; tick < 12; tick += 1) {
        flora.step(0.5, floraEnv);
      }
      expect(countPlantsInZones()).toBe(0);

      // WaterfallMist peak aAlpha attribute <= 0.12 across clear and rainy updates
      const waterfall = new HeadwaterWaterfall(terrain, era, seed, QUALITY_PRESETS.high);
      const mistObj = waterfall.group.getObjectByName('WaterfallMist');
      expect(mistObj).toBeInstanceOf(THREE.InstancedMesh);
      const mistMesh = mistObj as THREE.InstancedMesh;
      const alphaAttr = mistMesh.geometry.getAttribute('aAlpha');
      expect(alphaAttr).toBeDefined();

      let peakAlpha = 0;
      for (const rain of [0, 0.5, 1.0]) {
        const weather = createMockWeather(rain);
        const atmo = createMockAtmosphere(0.85);
        for (const t of [0.5, 1.4, 2.3, 3.7, 5.2]) {
          waterfall.update(t, weather, atmo, sunDir, 0.15);
          for (let i = 0; i < mistMesh.count; i += 1) {
            const a = alphaAttr.getX(i);
            expect(Number.isFinite(a)).toBe(true);
            if (a > peakAlpha) {
              peakAlpha = a;
            }
          }
        }
      }
      expect(peakAlpha).toBeGreaterThan(0);
      expect(peakAlpha).toBeLessThanOrEqual(0.12);

      waterfall.dispose();
      flora.dispose();
      landmarks.dispose();
      terrain.dispose();
    }
  });

  it('prevents river-mouth trench overhang on the far lake rim and smoothly fades river flow into open-lake swirl past t >= 0.92', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const seeds = ['jurassic-valley-001', 'river-basin-64'];
    const flow = new THREE.Vector2();

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      for (const seed of seeds) {
        const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
        try {
          const lake = terrain.getLakeInfo();
          const riverPath = terrain.getRiverPath();
          const mouth = riverPath[riverPath.length - 1];
          const evalRiver = (
            terrain as unknown as {
              evaluateRiverHeight: (x: number, z: number, currentHeight: number) => number;
            }
          ).evaluateRiverHeight.bind(terrain);

          // Past t = 1.0 along the river-end tangent, river carving must not punch a trench out of the lake rim.
          for (const distFrac of [0.25, 0.65, 1.0, 1.35, 1.55, 1.75]) {
            const dist = lake.radius * distFrac;
            const px = mouth.x + mouth.tx * dist;
            const pz = mouth.z + mouth.tz * dist;
            const probeHeight = terrain.waterLevel + 4.0;
            expect(
              evalRiver(px, pz, probeHeight),
              `${eraId}/${seed} far-side river carve at ${distFrac}R`,
            ).toBe(probeHeight);

            // Beyond the far lake rim, the shoreline stays dry rather than carved into an exit trench.
            if (distFrac >= 1.35) {
              expect(
                terrain.getHeightAt(px, pz),
                `${eraId}/${seed} far rim trenched at ${distFrac}R`,
              ).toBeGreaterThanOrEqual(terrain.waterLevel);
            }
          }

          // Active river current in mid-channel (> 0.7 m/s) fades smoothly to open-lake swirl (|flow| <= 0.25) past t >= 0.92.
          const midNode = riverPath.find((n) => n.t >= 0.58 && n.t <= 0.64)!;
          const midFlow = terrain.getRiverFlowAt(midNode.x, midNode.z, flow).length();
          expect(midFlow).toBeGreaterThan(0.7);

          for (const node of riverPath) {
            if (node.t >= 0.92) {
              const mag = terrain.getRiverFlowAt(node.x, node.z, flow).length();
              expect(
                mag,
                `${eraId}/${seed} t=${node.t.toFixed(2)} flow=${mag.toFixed(3)}`,
              ).toBeLessThanOrEqual(0.25);
            }
          }

          for (const distFrac of [0.15, 0.45, 0.75]) {
            const px = mouth.x + mouth.tx * lake.radius * distFrac;
            const pz = mouth.z + mouth.tz * lake.radius * distFrac;
            const mag = terrain.getRiverFlowAt(px, pz, flow).length();
            expect(
              mag,
              `${eraId}/${seed} open-lake far flow at ${distFrac}R`,
            ).toBeLessThanOrEqual(0.25);
          }
        } finally {
          terrain.dispose();
        }
      }
    }
  });

  it('registers all 14 Mesozoic flora species and spawns the 4 new archetypes in their target eras with era rules intact', () => {
    const allFlora = getAllFloraSpecies();
    expect(allFlora.length).toBe(14);

    const expectedNewArchetypes: readonly FloraArchetype[] = [
      'williamsonia',
      'wollemia',
      'metasequoia',
      'tempskya',
    ];
    for (const archetype of expectedNewArchetypes) {
      expect(allFlora.some((s) => s.archetype === archetype && s.id === archetype)).toBe(true);
    }

    const eraTargets: ReadonlyArray<{ eraId: EraId; expectedNew: readonly FloraArchetype[] }> = [
      { eraId: 'triassic', expectedNew: ['williamsonia'] },
      { eraId: 'jurassic', expectedNew: ['williamsonia', 'wollemia'] },
      { eraId: 'cretaceous', expectedNew: ['metasequoia', 'tempskya'] },
    ];

    for (const { eraId, expectedNew } of eraTargets) {
      const era = getEraConfig(eraId);
      expect(era.rules.allowOpenGrasslands).toBe(false);
      expect(era.rules.allowFlowers).toBe(eraId === 'cretaceous');

      const eraSpecies = getFloraSpeciesForEra(era);
      for (const archetype of expectedNew) {
        expect(eraSpecies.some((s) => s.archetype === archetype)).toBe(true);
      }

      const seed = `batch9-flora-${eraId}`;
      const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
      const flora = new FloraSimulation(terrain, era, seed, QUALITY_PRESETS.low);
      try {
        const countsBySpecies = new Map<string, number>();
        for (const plant of flora.getPool()) {
          if (!plant.active) {
            continue;
          }
          countsBySpecies.set(plant.speciesId, (countsBySpecies.get(plant.speciesId) ?? 0) + 1);
        }
        for (const id of expectedNew) {
          expect(
            countsBySpecies.get(id) ?? 0,
            `${eraId} failed to spawn ${id}`,
          ).toBeGreaterThan(0);
        }
      } finally {
        flora.dispose();
        terrain.dispose();
      }
    }
  });

  it('maintains symmetric predator/prey links for Batch 9 freshwater and terrestrial species pairs', () => {
    const symmetricPairs: ReadonlyArray<readonly [string, string]> = [
      ['deinosuchus', 'leptocleidus'],
      ['deinosuchus', 'edmontosaurus'],
      ['deinosuchus', 'parasaurolophus'],
      ['postosuchus', 'proganochelys'],
    ];

    for (const [predatorId, preyId] of symmetricPairs) {
      const predator = getFaunaSpecies(predatorId);
      const prey = getFaunaSpecies(preyId);
      expect(predator, `missing predator ${predatorId}`).toBeDefined();
      expect(prey, `missing prey ${preyId}`).toBeDefined();
      expect(predator!.preySpeciesIds, `${predatorId} prey list`).toContain(preyId);
      expect(prey!.predatorSpeciesIds, `${preyId} predator list`).toContain(predatorId);
      expect(new Set(predator!.preySpeciesIds).size).toBe(predator!.preySpeciesIds.length);
      expect(new Set(prey!.predatorSpeciesIds).size).toBe(prey!.predatorSpeciesIds.length);
    }
  });

  it('allows FollowCameraController upward pitch toward -34° underwater with lakebed clearance and recovers cleanly to -12° when surfaced', () => {
    const era = getEraConfig('cretaceous');
    const terrain = new TerrainSystem('batch9-follow-cam', QUALITY_PRESETS.low, era);
    const follow = new FollowCameraController(terrain);

    try {
      const lake = terrain.getLakeInfo();
      const wl = terrain.getEffectiveWaterLevel();
      const bedY = terrain.getHeightAt(lake.center.x, lake.center.y);
      expect(wl - bedY).toBeGreaterThan(10);

      let queuedPitch = 0;
      const mockInput = {
        consumeLookDelta: () => {
          const pitch = queuedPitch;
          queuedPitch = 0;
          return { yaw: 0, pitch };
        },
        consumeZoomDelta: () => 0,
        getMoveAxes: () => ({ forward: 0, right: 0, up: 0, sprint: false }),
      } as unknown as ExplorationInput;

      const makePose = (y: number): FollowTargetPose => ({
        id: 7,
        generation: 1,
        activityKey: 'faunaIntent.patrol',
        stress: 0,
        speciesId: 'leptocleidus',
        x: lake.center.x,
        y,
        z: lake.center.y,
        heading: 0,
        bodyHeightM: 0.9,
        bodyLengthM: 3.2,
        state: 'wander',
        ageStage: 'adult',
        hunger: 0.15,
        thirst: 0,
        energy: 0.9,
        health: 1,
      });

      const outPos = new THREE.Vector3();
      const outQuat = new THREE.Quaternion();
      const forward = new THREE.Vector3();

      // When unclamped by floor clearance, cameraPos = pivot + (sinYaw*cosP, sinP, cosYaw*cosP)*dist
      // and lookAt(cameraPos, pivot) gives forward.y = -sin(pitch), independent of pivot smoothing lag.
      const measureOrbitPitchDeg = (): number => {
        follow.getPose(outPos, outQuat);
        forward.set(0, 0, -1).applyQuaternion(outQuat);
        return THREE.MathUtils.radToDeg(-Math.asin(THREE.MathUtils.clamp(forward.y, -1, 1)));
      };

      // 1. Target submerged below waterLevel - 0.4 allows pitching down to -34° (looking upward).
      const deepTargetY = wl - 3.6;
      follow.setTargetPose(makePose(deepTargetY));
      queuedPitch = 1.4; // positive lookDelta subtracts from pitch -> tilts toward -34°
      follow.update(0.05, mockInput);

      const underwaterPitchDeg = measureOrbitPitchDeg();
      expect(underwaterPitchDeg).toBeCloseTo(-34, 1);
      expect(outPos.y).toBeLessThan(wl);
      expect(outPos.y).toBeGreaterThanOrEqual(
        terrain.getHeightAt(outPos.x, outPos.z) + 0.85 - 1e-4,
      );
      expect(forward.y).toBeGreaterThan(Math.sin(THREE.MathUtils.degToRad(32)));

      // 2. Near-lakebed submerged target still honors lakebed clearance (groundY + 0.85m).
      const nearBedPose = makePose(bedY + 1.0);
      follow.setTargetPose(nearBedPose);
      for (let i = 0; i < 40; i += 1) {
        follow.update(0.05, mockInput);
      }
      follow.getPose(outPos, outQuat);
      const bedAtCam = terrain.getHeightAt(outPos.x, outPos.z);
      expect(outPos.y).toBeGreaterThanOrEqual(bedAtCam + 0.85 - 1e-4);

      // 3. Re-establish -34° underwater, then surface above waterLevel - 0.4 -> smoothly recovers to -12°.
      follow.setTargetPose(makePose(deepTargetY));
      for (let i = 0; i < 60; i += 1) {
        follow.update(0.05, mockInput);
      }
      queuedPitch = 1.4;
      follow.update(0.05, mockInput);
      expect(measureOrbitPitchDeg()).toBeCloseTo(-34, 1);

      const surfacedY = wl - 0.2; // above waterLevel - 0.4 while still over deep water so recovery pitch is directly visible
      follow.setTargetPose(makePose(surfacedY));
      // One short frame recovers partway (smooth lift, not instant snap).
      follow.update(0.05, mockInput);
      const midRecoveryDeg = measureOrbitPitchDeg();
      expect(midRecoveryDeg).toBeGreaterThan(-33.5);
      expect(midRecoveryDeg).toBeLessThan(-13.0);

      // Continue stepping -> converges cleanly to -12° and resists further downward pitch input.
      for (let i = 0; i < 50; i += 1) {
        follow.update(0.05, mockInput);
      }
      expect(measureOrbitPitchDeg()).toBeCloseTo(-12, 1);

      queuedPitch = 1.0;
      follow.update(0.05, mockInput);
      expect(measureOrbitPitchDeg()).toBeCloseTo(-12, 1);
    } finally {
      terrain.dispose();
    }
  });
});
