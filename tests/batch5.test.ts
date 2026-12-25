import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type { EraId, FloraEnvironmentState } from '../src/data/types';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { HorizonSkirt } from '../src/world/horizonSkirt';
import { TerrainSystem, WORLD_HALF_SIZE } from '../src/world/terrain';

function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function angularDist(a: number, b: number): number {
  return Math.abs(wrapAngle(a - b));
}

describe('Batch 5 regression suite', () => {
  it('builds asymmetric paleogeography in HorizonSkirt with tall highland/volcano peaks, low opposite basin, and exact r===0 stitch', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const seeds = ['jurassic-valley-001', 'basin-horizon-77'];

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      for (const seed of seeds) {
        const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);
        const skirt = new HorizonSkirt(terrain, era, seed);

        try {
          const pos = skirt.mesh.geometry.getAttribute('position');
          const norm = skirt.mesh.geometry.getAttribute('normal');
          const col = skirt.mesh.geometry.getAttribute('color');

          expect(pos.count).toBeGreaterThan(1000);
          expect(norm.count).toBe(pos.count);
          expect(col.count).toBe(pos.count);

          const volcano = terrain.getVolcanoInfo();
          const volcanoAngle = Math.atan2(volcano.z, volcano.x);
          const riverPath = terrain.getRiverPath();
          const headwater = riverPath[0];
          const headwaterAngle = headwater
            ? Math.atan2(headwater.z, headwater.x)
            : volcanoAngle;
          const highlandCenterAngle = wrapAngle(
            volcanoAngle + wrapAngle(headwaterAngle - volcanoAngle) * 0.5,
          );
          const basinCenterAngle = wrapAngle(highlandCenterAngle + Math.PI);

          let borderCount = 0;
          let maxBorderStitchErr = 0;
          let maxRadial = 0;

          let highlandMaxY = -Infinity;
          let highlandSumY = 0;
          let highlandCount = 0;

          let basinMaxY = -Infinity;
          let basinSumY = 0;
          let basinCount = 0;

          for (let i = 0; i < pos.count; i += 1) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
            expect(
              Number.isFinite(norm.getX(i)) &&
                Number.isFinite(norm.getY(i)) &&
                Number.isFinite(norm.getZ(i)),
            ).toBe(true);
            expect(
              Number.isFinite(col.getX(i)) &&
                Number.isFinite(col.getY(i)) &&
                Number.isFinite(col.getZ(i)),
            ).toBe(true);

            const radial = Math.hypot(x, z);
            if (radial > maxRadial) {
              maxRadial = radial;
            }

            // Inner border ring (r === 0) sits right on ±250m with -0.16m tuck.
            if (Math.max(Math.abs(x), Math.abs(z)) <= WORLD_HALF_SIZE + 1e-4) {
              borderCount += 1;
              const err = Math.abs(y - (terrain.getHeightAt(x, z) - 0.16));
              if (err > maxBorderStitchErr) {
                maxBorderStitchErr = err;
              }
              continue;
            }

            // Compare outer distant rings across opposite paleogeographic sectors.
            if (radial >= 400) {
              const angle = Math.atan2(z, x);
              if (
                angularDist(angle, highlandCenterAngle) <= Math.PI / 3 ||
                angularDist(angle, volcanoAngle) <= Math.PI / 4
              ) {
                if (y > highlandMaxY) highlandMaxY = y;
                highlandSumY += y;
                highlandCount += 1;
              } else if (angularDist(angle, basinCenterAngle) <= Math.PI / 4) {
                if (y > basinMaxY) basinMaxY = y;
                basinSumY += y;
                basinCount += 1;
              }
            }
          }

          expect(borderCount).toBe(160);
          expect(maxBorderStitchErr).toBeLessThan(1e-3);
          expect(maxRadial).toBeGreaterThan(600);
          expect(maxRadial).toBeLessThan(670);

          expect(highlandCount).toBeGreaterThan(20);
          expect(basinCount).toBeGreaterThan(20);
          const highlandMeanY = highlandSumY / highlandCount;
          const basinMeanY = basinSumY / basinCount;

          // Highland/volcano cordillera peaks dramatically taller than opposite open floodplain basin.
          expect(highlandMaxY).toBeGreaterThan(85);
          expect(basinMaxY).toBeLessThan(24);
          expect(highlandMaxY - basinMaxY).toBeGreaterThan(60);
          expect(highlandMeanY).toBeGreaterThan(basinMeanY + 25);
          expect(basinMeanY).toBeLessThan(terrain.waterLevel + 8);
        } finally {
          skirt.dispose();
          terrain.dispose();
        }
      }
    }
  });

  it('builds TerrainSystem rugged stratovolcano, preserves 17-child invariant, and provides a dry gentle spawn point', () => {
    const eras: EraId[] = ['triassic', 'jurassic', 'cretaceous'];
    const seeds = ['jurassic-valley-001', 'volcano-crag-29'];

    for (const eraId of eras) {
      const era = getEraConfig(eraId);
      for (const seed of seeds) {
        const terrain = new TerrainSystem(seed, QUALITY_PRESETS.low, era);

        try {
          // Exact 17-child invariant (16 terrain chunks + 1 scree instanced mesh).
          expect(terrain.group.children.length).toBe(17);

          // Rugged stratovolcano summit, caldera bowl, and azimuthal flank/rim relief.
          const volcano = terrain.getVolcanoInfo();
          expect(Number.isFinite(volcano.summitY)).toBe(true);
          expect(Number.isFinite(volcano.calderaFloorY)).toBe(true);
          expect(volcano.summitY).toBeGreaterThanOrEqual(80);
          expect(volcano.summitY).toBeLessThanOrEqual(98);
          expect(volcano.summitY - volcano.calderaFloorY).toBeGreaterThanOrEqual(12);

          const flankRadius = volcano.baseRadius * 0.5;
          let flankMin = Infinity;
          let flankMax = -Infinity;
          let rimMin = Infinity;
          let rimMax = -Infinity;

          const samples = 48;
          for (let i = 0; i < samples; i += 1) {
            const angle = (i / samples) * Math.PI * 2;
            const c = Math.cos(angle);
            const s = Math.sin(angle);

            const flankY = terrain.getHeightAt(
              volcano.x + c * flankRadius,
              volcano.z + s * flankRadius,
            );
            const rimY = terrain.getHeightAt(
              volcano.x + c * volcano.rimRadius,
              volcano.z + s * volcano.rimRadius,
            );
            expect(Number.isFinite(flankY)).toBe(true);
            expect(Number.isFinite(rimY)).toBe(true);

            if (flankY < flankMin) flankMin = flankY;
            if (flankY > flankMax) flankMax = flankY;
            if (rimY < rimMin) rimMin = rimY;
            if (rimY > rimMax) rimMax = rimY;
          }

          // Deep barranco gullies/spines on mid-flanks and jagged breached caldera rim.
          expect(flankMax - flankMin).toBeGreaterThan(5.0);
          expect(rimMax - rimMin).toBeGreaterThan(3.0);

          // Guaranteed dry, gentle-slope spawn point inside playable bounds.
          const spawn = terrain.getRecommendedSpawnPoint();
          expect(
            Number.isFinite(spawn.x) &&
              Number.isFinite(spawn.y) &&
              Number.isFinite(spawn.z),
          ).toBe(true);
          expect(Math.abs(spawn.x)).toBeLessThanOrEqual(WORLD_HALF_SIZE);
          expect(Math.abs(spawn.z)).toBeLessThanOrEqual(WORLD_HALF_SIZE);

          const spawnSample = terrain.sampleAt(spawn.x, spawn.z);
          expect(spawnSample.waterDepth).toBe(0);
          expect(spawnSample.height).toBeGreaterThan(terrain.waterLevel + 1.0);
          expect(spawnSample.slope).toBeLessThan(0.2);
        } finally {
          terrain.dispose();
        }
      }
    }
  });

  it('keeps FloraSimulation stable with finite [0, 1] bounds under 100x large steps (dt = 0.25..0.5)', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.medium, era);
    const flora = new FloraSimulation(terrain, era, 'jurassic-valley-001', QUALITY_PRESETS.medium);

    try {
      const env: FloraEnvironmentState = {
        seasonMoistureMultiplier: 1.05,
        seasonGrowthMultiplier: 1.15,
        seasonFoliageDryness: 0.2,
        rainIntensity: 0.25,
        sunlightLevel: 0.9,
        windDirectionX: 0.8,
        windDirectionZ: 0.6,
        windStrength: 0.55,
        waterLevel: terrain.getEffectiveWaterLevel(),
      };

      // 4 full 100x frames (64 x 0.25s = 16s), including mild environmental shifts.
      for (let i = 0; i < 64; i += 1) {
        env.waterLevel = terrain.getEffectiveWaterLevel() + (i % 16 === 0 ? 0.4 : 0);
        flora.step(0.25, env);
      }

      // Stress with maximum clamped large steps (dt = 0.5) and mixed speed switches + invalid dt guards.
      for (let i = 0; i < 16; i += 1) {
        flora.step(0.5, env);
      }
      flora.step(1 / 30, env);
      flora.step(0.1, env);
      flora.step(0.25, env);
      flora.step(0, env);
      flora.step(Number.NaN, env);

      const stats = flora.getStats();
      expect(stats.totalActive).toBeGreaterThan(256);
      expect(stats.totalActive).toBe(
        stats.seeds + stats.saplings + stats.mature + stats.old + stats.dead,
      );

      const pool = flora.getPool();
      let activeVerified = 0;
      for (let i = 0; i < pool.length; i += 1) {
        const plant = pool[i];
        if (!plant.active) {
          continue;
        }
        activeVerified += 1;
        expect(Number.isFinite(plant.x)).toBe(true);
        expect(Number.isFinite(plant.y)).toBe(true);
        expect(Number.isFinite(plant.z)).toBe(true);
        expect(Number.isFinite(plant.ageSeconds)).toBe(true);
        expect(Number.isFinite(plant.heightScale)).toBe(true);
        expect(Number.isFinite(plant.seedCooldown)).toBe(true);

        expect(Number.isFinite(plant.health)).toBe(true);
        expect(plant.health).toBeGreaterThanOrEqual(0);
        expect(plant.health).toBeLessThanOrEqual(1);

        expect(Number.isFinite(plant.growthProgress)).toBe(true);
        expect(plant.growthProgress).toBeGreaterThanOrEqual(0);
        expect(plant.growthProgress).toBeLessThanOrEqual(1);

        expect(Number.isFinite(plant.decayProgress)).toBe(true);
        expect(plant.decayProgress).toBeGreaterThanOrEqual(0);
        expect(plant.decayProgress).toBeLessThanOrEqual(1);
      }
      expect(activeVerified).toBe(stats.totalActive);

      const internals = flora as unknown as {
        nutrients: Float32Array;
        insects: Float32Array;
      };
      for (let c = 0; c < internals.nutrients.length; c += 1) {
        const n = internals.nutrients[c];
        const ins = internals.insects[c];
        expect(Number.isFinite(n) && n >= 0 && n <= 1).toBe(true);
        expect(Number.isFinite(ins) && ins >= 0 && ins <= 1).toBe(true);
      }
    } finally {
      flora.dispose();
      terrain.dispose();
    }
  });
});
