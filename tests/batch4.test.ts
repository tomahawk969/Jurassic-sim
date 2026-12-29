import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CameraManager } from '../src/camera/cameraManager';
import { FirstPersonCameraController } from '../src/camera/firstPersonCamera';
import type { ExplorationInput } from '../src/camera/inputState';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type { EraId, SeasonState, WeatherState } from '../src/data/types';
import { MeteorDisaster } from '../src/disasters/meteor';
import { FaunaSimulation } from '../src/fauna/faunaSimulation';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { HudController } from '../src/ui/hud';
import { SkySystem } from '../src/world/sky';
import { DEFAULT_WATER_LEVEL, TerrainSystem } from '../src/world/terrain';

function createIdleInputMock(): ExplorationInput {
  return {
    consumeLookDelta: () => ({ yaw: 0, pitch: 0 }),
    consumeZoomDelta: () => 0,
    getMoveAxes: () => ({ forward: 0, right: 0, up: 0, sprint: false }),
  } as unknown as ExplorationInput;
}

function createMockWeather(): WeatherState {
  return {
    mode: 'clear',
    current: 'clear',
    target: 'clear',
    transitionProgress: 1,
    cloudCover: 0.3,
    rainIntensity: 0,
    fogMultiplier: 1.25,
    windStrength: 0.35,
    windDirectionX: 1,
    windDirectionZ: 0,
    stormDarkening: 0,
    lightningFlash: 0,
    lastLightning: null,
  };
}

function createMockSeason(waterLevelOffset: number): SeasonState {
  return {
    season: 'rain',
    yearNumber: 1,
    seasonProgress: 0.4,
    wetness: 0.85,
    moistureMultiplier: 1.2,
    growthMultiplier: 1.15,
    foliageDryness: 0.1,
    thirstRateMultiplier: 0.9,
    shadeSeekingBias: 0.1,
    waterLevelOffset,
    rainBias: 0.4,
    fogBias: 0.25,
  };
}

describe('Batch 4 regression suite', () => {
  it('bounds and deduplicates FaunaSimulation waterSpots across all eras with >=6m spacing and lake/river/waterfall coverage', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const seeds = ['jurassic-valley-001', 'basin-check-42'];

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      for (const seed of seeds) {
        const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
        const flora = new FloraSimulation(terrain, era, seed, QUALITY_PRESETS.low);
        const fauna = new FaunaSimulation(terrain, flora, era, seed, QUALITY_PRESETS.low);

        try {
          const spots = (
            fauna as unknown as {
              waterSpots: Array<{
                x: number;
                z: number;
                groundY: number;
                kind: 'lake' | 'river' | 'waterfall';
              }>;
            }
          ).waterSpots;

          // Deduplicated 6m-spaced navigation spots stay compact instead of 390-470+ clustered points.
          expect(spots.length).toBeGreaterThanOrEqual(16);
          expect(spots.length).toBeLessThanOrEqual(120);

          let lakeCount = 0;
          let riverCount = 0;
          let waterfallCount = 0;
          for (let i = 0; i < spots.length; i += 1) {
            if (spots[i].kind === 'lake') lakeCount += 1;
            else if (spots[i].kind === 'river') riverCount += 1;
            else if (spots[i].kind === 'waterfall') waterfallCount += 1;

            for (let j = i + 1; j < spots.length; j += 1) {
              const dx = spots[i].x - spots[j].x;
              const dz = spots[i].z - spots[j].z;
              expect(dx * dx + dz * dz).toBeGreaterThanOrEqual(36 - 1e-6);
            }
          }

          expect(lakeCount).toBeGreaterThan(0);
          expect(riverCount).toBeGreaterThan(0);
          expect(waterfallCount).toBeGreaterThan(0);
        } finally {
          fauna.dispose();
          flora.dispose();
          terrain.dispose();
        }
      }
    }
  }, 15000);

  it('tracks live terrain.getEffectiveWaterLevel() in MeteorDisaster constructor and trigger()', () => {
    const era = getEraConfig('cretaceous');
    const terrain = new TerrainSystem('meteor-water-level', QUALITY_PRESETS.low, era);

    try {
      const meteor = new MeteorDisaster(terrain, era, 'meteor-water-level', QUALITY_PRESETS.low);
      try {
        // Elevate seasonal water well above the valley floor before triggering.
        terrain.setWaterLevelOffset(14.0);
        const elevatedWater = terrain.getEffectiveWaterLevel();
        expect(elevatedWater).toBeCloseTo(terrain.waterLevel + 14.0, 5);

        expect(meteor.trigger()).toBe(true);
        expect(meteor.getPhase()).toBe('approach');

        const internal = meteor as unknown as {
          impactGroundY: number;
          impactPoint: THREE.Vector3;
          startPoint: THREE.Vector3;
          impactDomeMesh: THREE.Mesh;
          shockwaveRingMesh: THREE.Mesh;
        };
        const expectedImpactY = Math.max(internal.impactGroundY, elevatedWater);
        expect(internal.impactPoint.y).toBeCloseTo(expectedImpactY, 5);
        expect(internal.startPoint.y).toBeCloseTo(expectedImpactY + 265, 5);
        expect(internal.impactDomeMesh.position.y).toBeCloseTo(expectedImpactY - 1.5, 5);
        expect(internal.shockwaveRingMesh.position.y).toBeCloseTo(expectedImpactY + 14, 5);
      } finally {
        meteor.dispose();
      }

      // Constructing a new MeteorDisaster while water is already elevated should also use effective water level.
      const preElevated = new MeteorDisaster(terrain, era, 'meteor-water-level', QUALITY_PRESETS.low);
      try {
        const internal = preElevated as unknown as {
          impactGroundY: number;
          impactPoint: THREE.Vector3;
        };
        const expectedY = Math.max(internal.impactGroundY, terrain.getEffectiveWaterLevel());
        expect(internal.impactPoint.y).toBeCloseTo(expectedY, 5);
      } finally {
        preElevated.dispose();
      }
    } finally {
      terrain.dispose();
    }
  });

  it('recenters active auto-orbit immediately on CameraManager.setTerrain() without stale lake coordinates', () => {
    const era = getEraConfig('jurassic');
    const terrainA = new TerrainSystem('orbit-seed-alpha-01', QUALITY_PRESETS.low, era);
    const terrainB = new TerrainSystem('orbit-seed-omega-99', QUALITY_PRESETS.low, era);
    const input = createIdleInputMock();
    const cameraManager = new CameraManager(terrainA, input, 'drone');

    try {
      const lakeA = terrainA.getLakeInfo();
      const lakeB = terrainB.getLakeInfo();
      const radiusA = Math.max(58, lakeA.radius + 38);
      const radiusB = Math.max(58, lakeB.radius + 38);

      cameraManager.startAutoOrbit(lakeA.center.x, lakeA.center.y, radiusA, 30);
      cameraManager.update(0.5);
      expect(cameraManager.isAutoOrbiting()).toBe(true);

      // Swap terrain while auto-orbit is active; pose must immediately recenter on lakeB.
      cameraManager.setTerrain(terrainB);
      expect(cameraManager.isAutoOrbiting()).toBe(true);

      const posAfterSwap = cameraManager.camera.position.clone();
      const distToLakeBAfterSwap = Math.hypot(
        posAfterSwap.x - lakeB.center.x,
        posAfterSwap.z - lakeB.center.y,
      );
      expect(distToLakeBAfterSwap).toBeCloseTo(radiusB, 3);

      // Subsequent frame advances smoothly along the new lakeB orbit ring with no jump.
      cameraManager.update(0.05);
      const posNext = cameraManager.camera.position;
      const distToLakeBNext = Math.hypot(
        posNext.x - lakeB.center.x,
        posNext.z - lakeB.center.y,
      );
      expect(distToLakeBNext).toBeCloseTo(radiusB, 3);
      expect(posNext.distanceTo(posAfterSwap)).toBeLessThan(2.0);
    } finally {
      cameraManager.dispose();
      terrainA.dispose();
      terrainB.dispose();
    }
  });

  it('keeps FirstPersonCameraController eye height above dynamic terrain.getEffectiveWaterLevel()', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('fp-water-check', QUALITY_PRESETS.low, era);

    try {
      const fp = new FirstPersonCameraController(terrain);
      const outPos = new THREE.Vector3();
      const outQuat = new THREE.Quaternion();

      // Raise seasonal water level far above spawn ground elevation.
      terrain.setWaterLevelOffset(16.0);
      const effectiveWater = terrain.getEffectiveWaterLevel();
      fp.getPose(outPos, outQuat);
      expect(outPos.y).toBeGreaterThanOrEqual(effectiveWater + 0.5 - 1e-4);

      // resetToSpawn also uses dynamic water level for look target and remains above water.
      fp.resetToSpawn();
      fp.getPose(outPos, outQuat);
      expect(Number.isFinite(outPos.x) && Number.isFinite(outPos.y) && Number.isFinite(outPos.z)).toBe(true);
      expect(outPos.y).toBeGreaterThanOrEqual(effectiveWater + 0.5 - 1e-4);
    } finally {
      terrain.dispose();
    }
  });

  it('applies custom waterBaseY and seasonal waterLevelOffset to SkySystem valley mist ribbons', () => {
    const era = getEraConfig('jurassic');
    const summit = new THREE.Vector3(120, 62, -110);
    const customWaterBaseY = 14.5;
    const skyDefault = new SkySystem(era, 'sky-water-base', summit, QUALITY_PRESETS.medium);
    const skyCustom = new SkySystem(
      era,
      'sky-water-base',
      summit,
      QUALITY_PRESETS.medium,
      customWaterBaseY,
    );
    const skyFallback = new SkySystem(
      era,
      'sky-water-base',
      summit,
      QUALITY_PRESETS.medium,
      Number.NaN,
    );

    try {
      const defaultRibbons = (
        skyDefault as unknown as { mistRibbons: Array<{ baseY: number }> }
      ).mistRibbons;
      const customRibbons = (
        skyCustom as unknown as { mistRibbons: Array<{ baseY: number }> }
      ).mistRibbons;
      const fallbackRibbons = (
        skyFallback as unknown as { mistRibbons: Array<{ baseY: number }> }
      ).mistRibbons;

      expect(customRibbons.length).toBeGreaterThan(0);
      expect(customRibbons.length).toBe(defaultRibbons.length);

      const deltaY = customWaterBaseY - DEFAULT_WATER_LEVEL;
      for (let i = 0; i < customRibbons.length; i += 1) {
        expect(customRibbons[i].baseY - defaultRibbons[i].baseY).toBeCloseTo(deltaY, 5);
        expect(fallbackRibbons[i].baseY).toBeCloseTo(defaultRibbons[i].baseY, 5);
      }

      // Verify seasonal waterLevelOffset dynamically lifts rendered mist instances.
      const weather = createMockWeather();
      const camPos = new THREE.Vector3(0, 25, 0);
      skyCustom.update(10, 0.26, weather, createMockSeason(0), camPos);
      const mistMesh = (
        skyCustom as unknown as { mistMesh: THREE.InstancedMesh }
      ).mistMesh;
      expect(mistMesh.visible).toBe(true);

      const matLow = new THREE.Matrix4();
      const matHigh = new THREE.Matrix4();
      const posLow = new THREE.Vector3();
      const posHigh = new THREE.Vector3();
      mistMesh.getMatrixAt(0, matLow);
      posLow.setFromMatrixPosition(matLow);

      skyCustom.update(10, 0.26, weather, createMockSeason(3.25), camPos);
      mistMesh.getMatrixAt(0, matHigh);
      posHigh.setFromMatrixPosition(matHigh);
      expect(posHigh.y - posLow.y).toBeCloseTo(3.25, 3);
    } finally {
      skyDefault.dispose();
      skyCustom.dispose();
      skyFallback.dispose();
    }
  });

  it('closes the nested disaster popover whenever HudController.setSettingsMenuOpen(false) is called', () => {
    const fakeHud = {
      settingsMenuOpen: true,
      settingsPopoverEl: { hidden: false },
      settingsToggleBtn: { setAttribute: vi.fn() },
      disasterMenuOpen: true,
      disasterPopoverEl: { hidden: false },
      disasterToggleBtn: { setAttribute: vi.fn() },
      tourMenuOpen: false,
      tourPopoverEl: { hidden: true },
      tourToggleBtn: { setAttribute: vi.fn() },
      setTourMenuOpen: HudController.prototype.setTourMenuOpen,
      setDisasterMenuOpen: HudController.prototype.setDisasterMenuOpen,
    };

    HudController.prototype.setSettingsMenuOpen.call(
      fakeHud as unknown as HudController,
      false,
    );

    expect(fakeHud.settingsMenuOpen).toBe(false);
    expect(fakeHud.settingsPopoverEl.hidden).toBe(true);
    expect(fakeHud.disasterMenuOpen).toBe(false);
    expect(fakeHud.disasterPopoverEl.hidden).toBe(true);
    expect(fakeHud.disasterToggleBtn.setAttribute).toHaveBeenCalledWith('aria-expanded', 'false');
    expect(fakeHud.disasterToggleBtn.setAttribute).toHaveBeenCalledWith('aria-pressed', 'false');
  });
});
