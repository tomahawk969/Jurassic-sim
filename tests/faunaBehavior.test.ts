import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS } from '../src/core/quality';
import { SimulationClock } from '../src/core/time';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type { DayPhase, FaunaEnvironmentInput } from '../src/data/types';
import { computePackIntercept } from '../src/fauna/behaviorPlanner';
import { activityKey } from '../src/fauna/ecology';
import { FaunaSimulation } from '../src/fauna/faunaSimulation';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { TerrainSystem } from '../src/world/terrain';

function createEnv(
  waterLevel: number,
  overrides: Partial<FaunaEnvironmentInput> = {},
): FaunaEnvironmentInput {
  return {
    dayPhase: 'day',
    sunlightLevel: 0.9,
    fogMultiplier: 1,
    rainIntensity: 0,
    thirstRateMultiplier: 1,
    shadeSeekingBias: 0.25,
    waterLevel,
    ...overrides,
  };
}

describe('Advanced Dinosaur AI & 24h Daily Life', () => {
  it('precomputes multi-source drinking spots (lake, river, waterfall) and supports river/waterfall visits', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.low, era);
    const flora = new FloraSimulation(terrain, era, 'jurassic-valley-001', QUALITY_PRESETS.low);
    const fauna = new FaunaSimulation(terrain, flora, era, 'jurassic-valley-001', QUALITY_PRESETS.low);

    try {
      const metrics = fauna.getBehaviorMetrics();
      expect(metrics.waterSpotCounts.lake).toBeGreaterThan(10);
      expect(metrics.waterSpotCounts.river).toBeGreaterThan(5);
      expect(metrics.waterSpotCounts.waterfall).toBeGreaterThan(0);

      // Place a thirsty herbivore near the river plunge pool during hot midday so it chooses waterfall/river water
      const river = terrain.getRiverPath();
      const plunge =
        river.find((n) => n.t >= 0.16 && terrain.getHeightAt(n.x, n.z) <= terrain.waterLevel + 0.5) ??
        river[Math.floor(river.length * 0.24)];
      const herbivore = fauna.getPool().find((r) => r.active && r.speciesId === 'stegosaurus')!;
      Object.assign(herbivore, {
        state: 'wander',
        stateTimer: 0,
        thirst: 0.72,
        hunger: 0.15,
        energy: 0.85,
        x: plunge.x + 12,
        z: plunge.z + 12,
        y: terrain.getHeightAt(plunge.x + 12, plunge.z + 12),
      });
      herbivore.mind.water = null;

      fauna.step(
        0.5,
        createEnv(terrain.getEffectiveWaterLevel(), {
          dayPhase: 'day',
          shadeSeekingBias: 0.55,
          thirstRateMultiplier: 1.25,
        }),
      );

      expect(herbivore.state).toBe('drink');
      expect(['waterfallVisit', 'riverDrink']).toContain(herbivore.mind.intent);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('coordinates pack hunting with distinct flanking intercept trajectories', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('pack-hunt-seed', QUALITY_PRESETS.medium, era);
    const flora = new FloraSimulation(terrain, era, 'pack-hunt-seed', QUALITY_PRESETS.medium);
    const fauna = new FaunaSimulation(terrain, flora, era, 'pack-hunt-seed', QUALITY_PRESETS.medium);

    try {
      const pool = fauna.getPool();
      const predators = pool.filter((r) => r.active && r.speciesId === 'allosaurus');
      const prey = pool.find((r) => r.active && r.speciesId === 'stegosaurus')!;
      expect(predators.length).toBeGreaterThanOrEqual(2);

      const [leader, flanker] = predators;
      const baseX = prey.x;
      const baseZ = prey.z;

      Object.assign(prey, {
        state: 'wander',
        vx: 3.2,
        vz: 0.4,
        health: 0.7,
        energy: 0.7,
      });
      Object.assign(leader, {
        state: 'wander',
        stateTimer: 0,
        hunger: 0.65,
        thirst: 0.1,
        energy: 0.9,
        satiatedCooldown: 0,
        x: baseX - 24,
        z: baseZ,
        y: terrain.getHeightAt(baseX - 24, baseZ),
      });
      Object.assign(flanker, {
        state: 'wander',
        stateTimer: 10,
        hunger: 0.55,
        thirst: 0.1,
        energy: 0.9,
        satiatedCooldown: 0,
        x: baseX - 28,
        z: baseZ + 12,
        y: terrain.getHeightAt(baseX - 28, baseZ + 12),
      });

      // Verify geometric flanking separates left/right/center intercepts
      const aimCenter = { x: 0, z: 0 };
      const aimLeft = { x: 0, z: 0 };
      const aimRight = { x: 0, z: 0 };
      computePackIntercept(flanker, prey, 0, 10, 236, aimCenter);
      computePackIntercept(flanker, prey, 1, 10, 236, aimLeft);
      computePackIntercept(flanker, prey, -1, 10, 236, aimRight);
      expect(Math.hypot(aimLeft.x - aimCenter.x, aimLeft.z - aimCenter.z)).toBeGreaterThan(5);
      expect(Math.hypot(aimLeft.x - aimRight.x, aimLeft.z - aimRight.z)).toBeGreaterThan(10);

      fauna.step(0.5, createEnv(terrain.getEffectiveWaterLevel(), { dayPhase: 'dusk' }));

      expect(leader.state).toBe('hunt');
      expect(flanker.state).toBe('hunt');
      expect(flanker.mind.intent).toBe('packFlank');
      expect(activityKey(flanker)).toBe('faunaIntent.packFlank');
      expect(fauna.getBehaviorMetrics().packHuntsCoordinated).toBeGreaterThanOrEqual(1);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('seeks tall canopy shelter during rainstorms and evacuates herds together from wildfire hazards', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('shelter-seed', QUALITY_PRESETS.low, era);
    const flora = new FloraSimulation(terrain, era, 'shelter-seed', QUALITY_PRESETS.low);
    const fauna = new FaunaSimulation(terrain, flora, era, 'shelter-seed', QUALITY_PRESETS.low);

    try {
      const waterLevel = terrain.getEffectiveWaterLevel();
      const stormEnv = createEnv(waterLevel, {
        dayPhase: 'day',
        rainIntensity: 0.85,
        sunlightLevel: 0.4,
      });

      // Advance 25s of heavy thunderstorm; terrestrial dinosaurs should seek canopy & shelter
      for (let t = 0; t < 50; t += 1) {
        fauna.step(0.5, stormEnv);
      }

      const shelteringOrSeeking = fauna
        .getPool()
        .filter(
          (r) =>
            r.active &&
            (r.mind.intent === 'seekShelter' || r.mind.intent === 'shelter'),
        );
      expect(
        shelteringOrSeeking.length + fauna.getBehaviorMetrics().stormSheltersTaken,
      ).toBeGreaterThan(0);

      // Now trigger a wildfire right beside an active herd and verify herd-wide evacuation
      const herdLeader = fauna
        .getPool()
        .find((r) => r.active && r.speciesId === 'brachiosaurus' && r.state !== 'die')!;
      const herdMate = fauna
        .getPool()
        .find(
          (r) =>
            r.active &&
            r.id !== herdLeader.id &&
            r.speciesId === 'brachiosaurus' &&
            r.herdId === herdLeader.herdId,
        );
      if (herdMate) {
        herdMate.x = herdLeader.x + 10;
        herdMate.z = herdLeader.z + 8;
        herdMate.state = 'wander';
      }

      fauna.step(
        0.5,
        createEnv(waterLevel, {
          hazards: [
            {
              type: 'wildfire',
              x: herdLeader.x + 4,
              z: herdLeader.z,
              radius: 26,
              lethalRadius: 6,
              intensity: 0.9,
            },
          ],
        }),
      );

      expect(herdLeader.state).toBe('flee');
      expect(herdLeader.mind.intent).toBe('evacuateHazard');
      expect(activityKey(herdLeader)).toBe('faunaIntent.evacuateHazard');
      if (herdMate) {
        expect(herdMate.state).toBe('flee');
        expect(herdMate.mind.intent).toBe('evacuateHazard');
      }
      expect(fauna.getBehaviorMetrics().hazardEvacuations).toBeGreaterThanOrEqual(1);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('produces structured 24-hour diurnal routines with predominantly purposeful activities (not aimless wandering)', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('jurassic-valley-001', QUALITY_PRESETS.low, era);
    const flora = new FloraSimulation(terrain, era, 'jurassic-valley-001', QUALITY_PRESETS.low);
    const fauna = new FaunaSimulation(terrain, flora, era, 'jurassic-valley-001', QUALITY_PRESETS.low);

    try {
      const daySeconds = SimulationClock.DAY_DURATION_SECONDS; // 600s = 24 simulated hours
      const stepDt = 0.5;
      const totalSteps = Math.round(daySeconds / stepDt);
      const waterLevel = terrain.getEffectiveWaterLevel();

      let totalSamples = 0;
      let purposefulSamples = 0;
      let nightSamples = 0;
      let nightSleepSamples = 0;
      let daySamples = 0;
      let daySleepSamples = 0;

      for (let s = 0; s < totalSteps; s += 1) {
        const progress = s / totalSteps; // 0.0 (00:00) -> 1.0 (24:00)
        const hour = progress * 24;
        const dayPhase: DayPhase =
          hour < 5.2 || hour >= 19.2
            ? 'night'
            : hour < 7.5
              ? 'dawn'
              : hour < 17.0
                ? 'day'
                : 'dusk';
        const sunlightLevel =
          dayPhase === 'night'
            ? 0.06
            : Math.max(0.18, Math.sin(((hour - 5.2) / 14.0) * Math.PI));
        // Include a realistic afternoon rain squall from 14:00 to 15:15
        const rainIntensity = hour >= 14.0 && hour <= 15.25 ? 0.72 : 0.0;
        const shadeSeekingBias = hour >= 11.5 && hour <= 13.8 ? 0.62 : 0.22;

        fauna.step(
          stepDt,
          createEnv(waterLevel, {
            dayPhase,
            sunlightLevel,
            rainIntensity,
            shadeSeekingBias,
          }),
        );

        // Sample every 10 sim seconds (24 sim minutes)
        if (s % 20 === 0) {
          for (const rec of fauna.getPool()) {
            if (!rec.active || rec.state === 'die') continue;
            totalSamples += 1;
            const key = activityKey(rec);
            if (key !== 'faunaState.wander') {
              purposefulSamples += 1;
            }
            if (dayPhase === 'night') {
              nightSamples += 1;
              if (rec.state === 'sleep' || rec.mind.intent === 'bedDown' || rec.mind.intent === 'roost') {
                nightSleepSamples += 1;
              }
            } else if (dayPhase === 'day' && rainIntensity < 0.1) {
              daySamples += 1;
              if (rec.state === 'sleep') {
                daySleepSamples += 1;
              }
            }
          }
        }
      }

      const stats = fauna.getStats();
      const metrics = fauna.getBehaviorMetrics();
      const purposefulRatio = purposefulSamples / Math.max(1, totalSamples);
      const nightRestRatio = nightSleepSamples / Math.max(1, nightSamples);
      const daySleepRatio = daySleepSamples / Math.max(1, daySamples);

      expect(stats.grazesCompleted).toBeGreaterThan(8);
      expect(stats.drinksCompleted).toBeGreaterThan(8);
      expect(metrics.herdMigrationsStarted).toBeGreaterThanOrEqual(2);
      expect(metrics.stormSheltersTaken).toBeGreaterThanOrEqual(1);
      // Dinosaurs spend > 75% of the full 24h day on concrete purposeful activities
      expect(purposefulRatio).toBeGreaterThan(0.75);
      // Clear diurnal rhythm: substantially more rest/sleep at night than during clear daytime
      expect(nightRestRatio).toBeGreaterThan(daySleepRatio);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  }, 30000);
});
