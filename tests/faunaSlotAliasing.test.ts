import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DroneCameraController } from '../src/camera/droneCamera';
import { QUALITY_PRESETS } from '../src/core/quality';
import { RendererManager } from '../src/core/renderer';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type { FaunaEnvironmentInput } from '../src/data/types';
import { FaunaSimulation } from '../src/fauna/faunaSimulation';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { TerrainSystem } from '../src/world/terrain';

function createBaseFaunaEnv(waterLevel: number): FaunaEnvironmentInput {
  return {
    dayPhase: 'day',
    sunlightLevel: 1,
    fogMultiplier: 1,
    rainIntensity: 0,
    thirstRateMultiplier: 1,
    shadeSeekingBias: 0,
    waterLevel,
  };
}

describe('FaunaSimulation slot generation anti-aliasing and P0 fixes', () => {
  it('increments slot generation on reuse and rejects stale follow/target references', () => {
    const era = getEraConfig('jurassic');
    const quality = QUALITY_PRESETS.low;
    const terrain = new TerrainSystem('slot-gen-test', quality, era);
    const flora = new FloraSimulation(terrain, era, 'slot-gen-test', quality);
    const fauna = new FaunaSimulation(terrain, flora, era, 'slot-gen-test', quality);

    try {
      const env = createBaseFaunaEnv(terrain.getEffectiveWaterLevel());
      const pool = fauna.getPool();

      const prey = pool.find((r) => r.active && r.speciesId === 'stegosaurus')!;
      const predator = pool.find((r) => r.active && r.speciesId === 'allosaurus')!;
      const mateA = pool.find(
        (r) => r.active && r.speciesId === 'brachiosaurus' && r.ageStage === 'adult',
      )!;
      const mateB = pool.find(
        (r) =>
          r.active &&
          r.id !== mateA.id &&
          r.speciesId === 'brachiosaurus' &&
          r.ageStage === 'adult',
      )!;

      const originalSlotId = prey.id;
      const originalGen = prey.generation;
      expect(originalGen).toBeGreaterThanOrEqual(1);
      expect(fauna.getSlotGeneration(originalSlotId)).toBe(originalGen);
      expect(fauna.getFollowTargetPose(originalSlotId, originalGen)?.generation).toBe(
        originalGen,
      );

      // Force prey to die and decay so its exact slot is pushed onto the top of the freeStack.
      Object.assign(prey, { state: 'die', decayProgress: 0.999, health: 0 });
      fauna.step(0.5, env);
      expect(prey.active).toBe(false);
      expect(fauna.getFollowTargetPose(originalSlotId, originalGen)).toBeNull();

      // The egg reserves capacity without consuming a slot until hatching.
      Object.assign(mateA, {
        state: 'reproduce',
        stateTimer: 15,
        reproCooldown: 0,
        hunger: 0.1,
        thirst: 0.1,
        energy: 0.9,
        health: 1,
        targetAnimalId: mateB.id,
        targetAnimalGen: mateB.generation,
      });
      Object.assign(mateB, {
        x: mateA.x + 1,
        z: mateA.z + 1,
        reproCooldown: 0,
        hunger: 0.1,
        thirst: 0.1,
        energy: 0.9,
        health: 1,
        state: 'wander',
        stateTimer: 15,
      });

      fauna.step(0.5, env);

      expect(prey.active).toBe(false);
      expect(fauna.nests).toHaveLength(1);
      const nest=fauna.nests[0];
      expect(fauna.getStats().births).toBe(0);
      expect(nest.first).toBe(mateA.mind.serial);
      expect(nest.y).toBeGreaterThan(env.waterLevel);
      // Advance only this egg to avoid unrelated deaths changing LIFO order.
      nest.progress=0.99999;
      fauna.step(0.5,env);
      expect(fauna.nests).toHaveLength(0);
      expect(fauna.getStats().births).toBe(1);
      const recycled = pool[originalSlotId];
      expect(recycled.ageSeconds).toBeLessThanOrEqual(0.5);
      expect([nest.first,nest.second]).toContain(recycled.mind.guardian);
      expect(recycled.active).toBe(true);
      expect(recycled.speciesId).toBe('brachiosaurus');
      expect(recycled.generation).toBe(originalGen + 1);
      expect(fauna.getSlotGeneration(originalSlotId)).toBe(originalGen + 1);

      // Stale generation references must NOT resolve to the new occupant.
      expect(fauna.getAnimalById(originalSlotId, originalGen)).toBeUndefined();
      expect(fauna.getFollowTargetPose(originalSlotId, originalGen)).toBeNull();
      expect(fauna.getFollowTargetPose(originalSlotId, recycled.generation)?.id).toBe(
        originalSlotId,
      );

      // A predator holding the stale (slotId, originalGen) must abort the hunt immediately.
      Object.assign(predator, {
        state: 'hunt',
        stateTimer: 20,
        hunger: 0.85,
        x: recycled.x + 1,
        z: recycled.z + 1,
        targetAnimalId: originalSlotId,
        targetAnimalGen: originalGen,
      });
      fauna.step(0.25, env);
      expect(predator.state).not.toBe('hunt');
      expect(recycled.state).not.toBe('die');
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('prevents terrestrial predators from hunting flying species', () => {
    const era = getEraConfig('jurassic');
    const quality = QUALITY_PRESETS.low;
    const terrain = new TerrainSystem('no-flying-prey', quality, era);
    const flora = new FloraSimulation(terrain, era, 'no-flying-prey', quality);
    const fauna = new FaunaSimulation(terrain, flora, era, 'no-flying-prey', quality);

    try {
      const env = createBaseFaunaEnv(terrain.getEffectiveWaterLevel());
      const pool = fauna.getPool();
      const predator = pool.find((r) => r.active && r.speciesId === 'allosaurus')!;
      const pterosaur = pool.find((r) => r.active && r.speciesId === 'pterosaur')!;

      Object.assign(predator, {
        state: 'hunt',
        stateTimer: 20,
        hunger: 0.9,
        x: pterosaur.x + 1,
        z: pterosaur.z + 1,
        targetAnimalId: pterosaur.id,
        targetAnimalGen: pterosaur.generation,
      });

      fauna.step(0.25, env);
      expect(predator.state).not.toBe('hunt');
      expect(pterosaur.state).not.toBe('die');
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('flies sleeping pterosaurs toward their dry roost before settling', () => {
    const era = getEraConfig('jurassic');
    const quality = QUALITY_PRESETS.low;
    const terrain = new TerrainSystem('pterosaur-roost', quality, era);
    const flora = new FloraSimulation(terrain, era, 'pterosaur-roost', quality);
    const fauna = new FaunaSimulation(terrain, flora, era, 'pterosaur-roost', quality);

    try {
      const waterLevel = terrain.getEffectiveWaterLevel();
      const env = createBaseFaunaEnv(waterLevel);
      const lake = terrain.getLakeInfo();
      const pterosaur = fauna.getPool().find((r) => r.active && r.speciesId === 'pterosaur')!;

      // Pick a dry elevated point well away from the lake center.
      let roostX = lake.center.x + lake.radius + 45;
      let roostZ = lake.center.y;
      for (let angle = 0; angle < Math.PI * 2; angle += 0.3) {
        const cx = lake.center.x + Math.cos(angle) * (lake.radius + 55);
        const cz = lake.center.y + Math.sin(angle) * (lake.radius + 55);
        if (terrain.getHeightAt(cx, cz) > waterLevel + 2) {
          roostX = cx;
          roostZ = cz;
          break;
        }
      }

      // Put pterosaur over the lake in sleep state with a distant roost (> 6m away).
      Object.assign(pterosaur, {
        state: 'sleep',
        stateTimer: 25,
        energy: 0.2,
        hunger: 0.2,
        thirst: 0.2,
        x: lake.center.x,
        z: lake.center.y,
        y: waterLevel + 18,
        targetX: roostX,
        targetZ: roostZ,
      });

      const startDist = Math.hypot(roostX - pterosaur.x, roostZ - pterosaur.z);
      expect(startDist).toBeGreaterThan(20);

      fauna.step(1.0, env);
      const afterDist = Math.hypot(roostX - pterosaur.x, roostZ - pterosaur.z);
      expect(Math.hypot(pterosaur.vx, pterosaur.vz)).toBeGreaterThan(1);
      expect(afterDist).toBeLessThan(startDist);
      expect(pterosaur.y).toBeGreaterThan(waterLevel + 0.5);

      // Once within 6m of the roost, it stops horizontally and settles onto the ground.
      const roostY = terrain.getHeightAt(roostX, roostZ);
      Object.assign(pterosaur, {
        x: roostX + 2,
        z: roostZ,
        y: roostY + 3,
      });
      fauna.step(0.5, env);
      expect(pterosaur.vx).toBe(0);
      expect(pterosaur.vz).toBe(0);
      expect(pterosaur.y).toBeLessThan(roostY + 3);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });

  it('smooths scale transitions across age stage boundaries', () => {
    const era = getEraConfig('jurassic');
    const quality = QUALITY_PRESETS.low;
    const terrain = new TerrainSystem('scale-smooth', quality, era);
    const flora = new FloraSimulation(terrain, era, 'scale-smooth', quality);
    const fauna = new FaunaSimulation(terrain, flora, era, 'scale-smooth', quality);

    try {
      const env = createBaseFaunaEnv(terrain.getEffectiveWaterLevel());
      const animal = fauna.getPool().find((r) => r.active && r.speciesId === 'brachiosaurus')!;
      const species = fauna.speciesList.find((s) => s.id === 'brachiosaurus')!;

      Object.assign(animal, {
        ageStage: 'juvenile',
        ageSeconds: species.adultAgeSeconds - 0.05,
        scale: 0.72,
      });

      fauna.step(0.25, env);
      expect(animal.ageStage).toBe('adult');
      // Must smoothly approach adult scale rather than snapping abruptly in one tick.
      expect(animal.scale).toBeGreaterThan(0.72);
      expect(animal.scale).toBeLessThan(0.9);
    } finally {
      fauna.dispose();
      flora.dispose();
      terrain.dispose();
    }
  });
});

describe('DroneCameraController dynamic water level & RendererManager screenshot guard', () => {
  it('enforces drone clearance above seasonal getEffectiveWaterLevel()', () => {
    const era = getEraConfig('jurassic');
    const terrain = new TerrainSystem('drone-water', QUALITY_PRESETS.low, era);
    try {
      const lake = terrain.getLakeInfo();
      const drone = new DroneCameraController(terrain);
      terrain.setWaterLevelOffset(4.5);

      const effectiveWater = terrain.getEffectiveWaterLevel();
      const pos = new THREE.Vector3(lake.center.x, effectiveWater - 5, lake.center.y);
      const quat = new THREE.Quaternion();
      drone.syncFromPose(pos, quat);

      const outPos = new THREE.Vector3();
      const outQuat = new THREE.Quaternion();
      drone.getPose(outPos, outQuat);
      expect(outPos.y).toBeGreaterThanOrEqual(effectiveWater + 1.8 - 1e-4);
    } finally {
      terrain.dispose();
    }
  });

  it('returns empty string from captureScreenshot when WebGL context is lost or disposed', () => {
    const renderSpy = vi.fn();
    const toDataUrlSpy = vi.fn(() => 'data:image/png;base64,abc');
    const fakeManager = {
      disposed: false,
      contextLost: true,
      render: renderSpy,
      domElement: { toDataURL: toDataUrlSpy },
    };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    const lostResult = RendererManager.prototype.captureScreenshot.call(
      fakeManager as unknown as RendererManager,
      scene,
      camera,
    );
    expect(lostResult).toBe('');
    expect(renderSpy).not.toHaveBeenCalled();
    expect(toDataUrlSpy).not.toHaveBeenCalled();

    fakeManager.contextLost = false;
    const okResult = RendererManager.prototype.captureScreenshot.call(
      fakeManager as unknown as RendererManager,
      scene,
      camera,
    );
    expect(okResult).toBe('data:image/png;base64,abc');
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(toDataUrlSpy).toHaveBeenCalledTimes(1);
  });
});
