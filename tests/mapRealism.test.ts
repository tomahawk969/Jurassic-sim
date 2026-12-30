import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type { EraId, FloraEnvironmentState, WeatherState } from '../src/data/types';
import { FloraSimulation } from '../src/flora/floraSimulation';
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
});
