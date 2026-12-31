import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { QUALITY_PRESETS } from '../src/core/quality';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import type {
  EraId,
  FaunaEnvironmentInput,
  FloraEnvironmentState,
  NestKind,
  NestRecord,
} from '../src/data/types';
import { activityKey } from '../src/fauna/ecology';
import { createEmptyRecord, FaunaSimulation } from '../src/fauna/faunaSimulation';
import { NestRenderer } from '../src/fauna/nestRenderer';
import { stepNestIncubation } from '../src/fauna/nests';
import { FloraSimulation } from '../src/flora/floraSimulation';
import { I18n } from '../src/ui/i18n';
import { MinimapController, type MinimapFrame } from '../src/ui/minimap';
import { WorldHabitats } from '../src/world/habitats';
import { WorldLandmarks } from '../src/world/landmarks';
import { TerrainSystem } from '../src/world/terrain';
import { LivingWaterfront } from '../src/world/waterfront';

const ERAS: readonly EraId[] = ['triassic', 'jurassic', 'cretaceous'];
const DEFAULT_SEED = 'jurassic-valley-001';

function createFaunaEnv(
  waterLevel: number,
  overrides: Partial<FaunaEnvironmentInput> = {},
): FaunaEnvironmentInput {
  return {
    dayPhase: 'day',
    sunlightLevel: 0.92,
    fogMultiplier: 1,
    rainIntensity: 0,
    thirstRateMultiplier: 1,
    shadeSeekingBias: 0.25,
    waterLevel,
    ...overrides,
  };
}

function createFloraEnv(waterLevel: number): FloraEnvironmentState {
  return {
    seasonMoistureMultiplier: 1.0,
    seasonGrowthMultiplier: 1.1,
    seasonFoliageDryness: 0.1,
    rainIntensity: 0.15,
    sunlightLevel: 0.9,
    windDirectionX: 0.8,
    windDirectionZ: 0.6,
    windStrength: 0.35,
    waterLevel,
  };
}

function assertFiniteUnitNormals(root: THREE.Object3D, label: string): number {
  let meshCount = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshCount += 1;
    const pos = obj.geometry.getAttribute('position');
    const norm = obj.geometry.getAttribute('normal');
    expect(pos, `${label}:${obj.name} missing position`).toBeDefined();
    expect(norm, `${label}:${obj.name} missing normal`).toBeDefined();
    expect(pos.count, `${label}:${obj.name} empty geometry`).toBeGreaterThan(0);
    expect(norm.count, `${label}:${obj.name} normal count mismatch`).toBe(pos.count);

    let nonFinitePos = 0;
    let nonFiniteNorm = 0;
    let minLen = Infinity;
    let maxLen = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        nonFinitePos += 1;
      }
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      const len = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(len)) {
        nonFiniteNorm += 1;
      } else {
        if (len < minLen) minLen = len;
        if (len > maxLen) maxLen = len;
      }
    }
    expect(nonFinitePos, `${label}:${obj.name} non-finite positions`).toBe(0);
    expect(nonFiniteNorm, `${label}:${obj.name} non-finite normals`).toBe(0);
    expect(minLen, `${label}:${obj.name} min normal length`).toBeGreaterThan(0.9);
    expect(maxLen, `${label}:${obj.name} max normal length`).toBeLessThanOrEqual(1.05);
  });
  return meshCount;
}

describe('Batch 10: Guarded Egg Nests, Storm Shelters, Predator Dens, Basking Sites & Cliff Roosts', () => {
  it('generates WorldHabitats sites, valid unit-normal meshes, quality/dispose lifecycle, and flora exclusion across all 3 eras', () => {
    for (const eraId of ERAS) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem(DEFAULT_SEED, QUALITY_PRESETS.low, era);
      const landmarks = new WorldLandmarks(terrain, era, DEFAULT_SEED, QUALITY_PRESETS.low);
      const habitats = new WorldHabitats(
        terrain,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.low,
        landmarks.getExclusionZones(),
      );
      const exclusionZones = [
        ...landmarks.getExclusionZones(),
        ...habitats.getExclusionZones(),
      ];
      const flora = new FloraSimulation(
        terrain,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.low,
        exclusionZones,
      );
      const waterfront = new LivingWaterfront(
        terrain,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.high,
        exclusionZones,
      );

      try {
        const anchors = habitats.getAnchors();
        expect(anchors.shelters.length, `${eraId} shelters`).toBeGreaterThanOrEqual(3);
        expect(anchors.dens.length, `${eraId} dens`).toBeGreaterThanOrEqual(2);
        expect(anchors.basking.length, `${eraId} basking`).toBeGreaterThanOrEqual(4);
        expect(anchors.roosts.length, `${eraId} roosts`).toBeGreaterThanOrEqual(2);
        expect(anchors.nesting.length, `${eraId} nesting`).toBeGreaterThanOrEqual(3);

        // Verify ZERO LivingWaterfront reeds, boulders, or driftwood inside exclusion zones.
        const wfInternal = waterfront as unknown as {
          reedRecords: Array<{ x: number; z: number }>;
          boulderRecords: Array<{ x: number; z: number }>;
          driftwoodRecords: Array<{ x: number; z: number }>;
        };
        for (const [kind, records] of [
          ['reed', wfInternal.reedRecords],
          ['boulder', wfInternal.boulderRecords],
          ['driftwood', wfInternal.driftwoodRecords],
        ] as const) {
          for (const rec of records) {
            for (const zone of exclusionZones) {
              const dist = Math.hypot(rec.x - zone.x, rec.z - zone.z);
              expect(
                dist,
                `${eraId} waterfront ${kind} inside exclusion zone (${zone.x.toFixed(1)},${zone.z.toFixed(1)}, r=${zone.radius})`,
              ).toBeGreaterThanOrEqual(zone.radius - 1e-4);
            }
          }
        }

        // Verify finite positions & unit normals (length > 0.9) on every mesh.
        const meshCount = assertFiniteUnitNormals(habitats.group, `WorldHabitats(${eraId})`);
        expect(meshCount).toBeGreaterThan(0);

        // Verify clean applyQuality toggling shadows.
        habitats.applyQuality(QUALITY_PRESETS.high);
        habitats.group.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            expect(obj.castShadow).toBe(true);
            expect(obj.receiveShadow).toBe(true);
          }
        });
        habitats.applyQuality(QUALITY_PRESETS.low);
        habitats.group.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            expect(obj.castShadow).toBe(false);
            expect(obj.receiveShadow).toBe(true);
          }
        });

        // Verify ZERO FloraSimulation plants inside combined landmarks + habitats exclusion zones
        // initially AND after stepping flora dispersal/growth.
        const assertNoPlantsInExclusionZones = (phase: string) => {
          for (const plant of flora.getPool()) {
            if (!plant.active) continue;
            for (const zone of exclusionZones) {
              const dist = Math.hypot(plant.x - zone.x, plant.z - zone.z);
              expect(
                dist,
                `${eraId} (${phase}) plant ${plant.speciesId} inside exclusion zone (${zone.x.toFixed(1)},${zone.z.toFixed(1)}, r=${zone.radius})`,
              ).toBeGreaterThanOrEqual(zone.radius - 1e-4);
            }
          }
        };

        assertNoPlantsInExclusionZones('initial');

        const floraEnv = createFloraEnv(terrain.getEffectiveWaterLevel());
        for (let step = 0; step < 8; step += 1) {
          flora.step(2.0, floraEnv);
        }
        assertNoPlantsInExclusionZones('after-step');
      } finally {
        waterfront.dispose();
        habitats.dispose();
        expect(habitats.group.children.length).toBe(0);
        flora.dispose();
        landmarks.dispose();
        terrain.dispose();
      }
    }
  }, 20_000);

  it('renders mound, twig, and scrape nests with 2-5 eggs, wobble near hatching, valid normals, and clean dispose in NestRenderer', () => {
    const renderer = new NestRenderer(QUALITY_PRESETS.high);
    try {
      const kinds: NestKind[] = ['mound', 'twig', 'scrape'];
      const nests: NestRecord[] = [
        {
          id: 1,
          speciesId: 'brachiosaurus',
          kind: 'mound',
          x: 10,
          y: 2,
          z: -12,
          radius: 1.5,
          eggCount: 2,
          herdId: 1,
          parentASerial: 101,
          parentBSerial: 102,
          homeX: 10,
          homeZ: -12,
          duration: 90,
          progress: 0.45,
          floodedSeconds: 0,
          attended: true,
        },
        {
          id: 2,
          speciesId: 'triceratops',
          kind: 'twig',
          x: -18,
          y: 3,
          z: 14,
          radius: 1.15,
          eggCount: 4,
          herdId: 2,
          parentASerial: 201,
          parentBSerial: 202,
          homeX: -18,
          homeZ: 14,
          duration: 85,
          progress: 0.65,
          floodedSeconds: 0,
          attended: true,
        },
        {
          id: 3,
          speciesId: 'ankylosaurus',
          kind: 'scrape',
          x: 24,
          y: 1.8,
          z: 22,
          radius: 0.95,
          eggCount: 5,
          herdId: 3,
          parentASerial: 301,
          parentBSerial: 302,
          homeX: 24,
          homeZ: 22,
          duration: 80,
          progress: 0.92,
          floodedSeconds: 0,
          attended: true,
        },
      ];

      renderer.update(nests, 0);
      expect(renderer.group.children.length).toBe(3);

      // Verify every nest architecture mesh & exact egg count (2..5) is toggled cleanly.
      const expectedMeshByKind: Record<NestKind, string> = {
        mound: 'NestMound',
        twig: 'NestTwig',
        scrape: 'NestScrape',
      };
      for (let i = 0; i < kinds.length; i += 1) {
        const slotRoot = renderer.group.children[i];
        expect(slotRoot.visible).toBe(true);
        const activeName = expectedMeshByKind[kinds[i]];
        for (const kind of kinds) {
          const mesh = slotRoot.getObjectByName(expectedMeshByKind[kind])!;
          expect(mesh.visible).toBe(expectedMeshByKind[kind] === activeName);
        }
        let visibleEggs = 0;
        for (let e = 0; e < 5; e += 1) {
          const egg = slotRoot.getObjectByName(`NestEgg${e}`)!;
          if (egg.visible) visibleEggs += 1;
        }
        expect(visibleEggs).toBe(nests[i].eggCount);
      }

      // Verify 3-egg layout as well.
      nests[0].eggCount = 3;
      renderer.update(nests, 0);
      let threeCount = 0;
      for (let e = 0; e < 5; e += 1) {
        if (renderer.group.children[0].getObjectByName(`NestEgg${e}`)!.visible) {
          threeCount += 1;
        }
      }
      expect(threeCount).toBe(3);

      // Verify egg wobble: static below progress 0.85, animated at progress >= 0.85.
      const calmEgg = renderer.group.children[0].getObjectByName('NestEgg0')!;
      const hatchingEgg = renderer.group.children[2].getObjectByName('NestEgg0')!;
      renderer.update(nests, 0);
      const calmRotZ0 = calmEgg.rotation.z;
      const hatchRotZ0 = hatchingEgg.rotation.z;
      renderer.update(nests, 0.2);
      expect(calmEgg.rotation.z).toBeCloseTo(calmRotZ0, 6);
      expect(Math.abs(hatchingEgg.rotation.z - hatchRotZ0)).toBeGreaterThan(0.05);

      // Verify finite unit normals (length > 0.9) on every mesh in NestRenderer.
      const meshCount = assertFiniteUnitNormals(renderer.group, 'NestRenderer');
      expect(meshCount).toBeGreaterThanOrEqual(3 * 8);

      // Verify applyQuality shadow toggles.
      renderer.applyQuality(QUALITY_PRESETS.low);
      renderer.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          expect(obj.castShadow).toBe(false);
          expect(obj.receiveShadow).toBe(true);
        }
      });

      // Updating with empty list hides pooled slots cleanly.
      renderer.update([], 1.0);
      for (const child of renderer.group.children) {
        expect(child.visible).toBe(false);
      }
    } finally {
      renderer.dispose();
      expect(renderer.group.children.length).toBe(0);
    }
  });

  it('integrates guarded nests, incubation hatching/flood-loss, storm shelters, predator denRest, basking, and Pterosaur roosts across all 3 eras', () => {
    // 1. Direct unit verification of stepNestIncubation (normal hatch + >= 10s flood loss).
    const testNest: NestRecord = {
      id: 99,
      speciesId: 'stegosaurus',
      kind: 'mound',
      x: 0,
      y: 2.0,
      z: 0,
      radius: 1.2,
      eggCount: 3,
      herdId: 1,
      parentASerial: 10,
      parentBSerial: 11,
      homeX: 0,
      homeZ: 0,
      duration: 20,
      progress: 0.9,
      floodedSeconds: 0,
      attended: true,
    };
    expect(stepNestIncubation(testNest, { waterLevel: 0.5, rainIntensity: 0 }, 1.0)).toBe('waiting');
    expect(testNest.progress).toBeCloseTo(0.95, 5);
    expect(stepNestIncubation(testNest, { waterLevel: 0.5, rainIntensity: 0 }, 1.5)).toBe('hatch');
    expect(testNest.progress).toBe(1);

    const floodedNest: NestRecord = { ...testNest, id: 100, progress: 0.4, floodedSeconds: 0 };
    expect(stepNestIncubation(floodedNest, { waterLevel: 2.2, rainIntensity: 0.5 }, 5.0)).toBe('waiting');
    expect(floodedNest.floodedSeconds).toBeCloseTo(5.0, 5);
    expect(stepNestIncubation(floodedNest, { waterLevel: 2.2, rainIntensity: 0.5 }, 4.9)).toBe('waiting');
    expect(stepNestIncubation(floodedNest, { waterLevel: 2.2, rainIntensity: 0.5 }, 0.2)).toBe('lost');

    // 2. Full FaunaSimulation + WorldHabitats integration across all 3 eras.
    const eraCarnivore: Record<EraId, string> = {
      triassic: 'herrerasaurus',
      jurassic: 'allosaurus',
      cretaceous: 'tyrannosaurus',
    };
    const eraSemiaquatic: Record<EraId, string> = {
      triassic: 'phytosaur',
      jurassic: 'goniopholis',
      cretaceous: 'deinosuchus',
    };

    for (const eraId of ERAS) {
      const era = getEraConfig(eraId);
      const terrain = new TerrainSystem(DEFAULT_SEED, QUALITY_PRESETS.low, era);
      const landmarks = new WorldLandmarks(terrain, era, DEFAULT_SEED, QUALITY_PRESETS.low);
      const habitats = new WorldHabitats(
        terrain,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.low,
        landmarks.getExclusionZones(),
      );
      const exclusionZones = [
        ...landmarks.getExclusionZones(),
        ...habitats.getExclusionZones(),
      ];
      const flora = new FloraSimulation(
        terrain,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.low,
        exclusionZones,
      );
      const anchors = habitats.getAnchors();
      const fauna = new FaunaSimulation(
        terrain,
        flora,
        era,
        DEFAULT_SEED,
        QUALITY_PRESETS.low,
        anchors,
      );

      try {
        const waterLevel = terrain.getEffectiveWaterLevel();

        // A. Seeded guarded nests at startup (2-3 per era).
        const initialNests = fauna.getNests();
        expect(initialNests.length, `${eraId} initial nests`).toBeGreaterThanOrEqual(2);
        expect(initialNests.length, `${eraId} initial nests`).toBeLessThanOrEqual(3);
        expect(fauna.getActiveNestCount()).toBe(initialNests.length);
        for (const nest of initialNests) {
          expect(nest.eggCount).toBeGreaterThanOrEqual(2);
          expect(nest.eggCount).toBeLessThanOrEqual(5);
          expect(nest.y).toBeGreaterThan(waterLevel - 0.05);
          expect(fauna.getNestForAnimal(nest.parentASerial)?.id).toBe(nest.id);
        }

        // B. Nest incubation hatch -> juvenile with guardianSerial + 'hatch' event + births++
        const hatchTarget = initialNests[initialNests.length - 1];
        const hatchSpecies = hatchTarget.speciesId;
        const hatchParentSerials = new Set([hatchTarget.parentASerial, hatchTarget.parentBSerial]);
        const birthsBefore = fauna.getStats().births;
        const eventsBefore = fauna.events.length;
        // Free headroom if species happens to be at cap on low quality.
        const extraAdult = fauna
          .getPool()
          .find(
            (r) =>
              r.active &&
              r.speciesId === hatchSpecies &&
              !hatchParentSerials.has(r.mind.serial),
          );
        if (extraAdult) {
          extraAdult.state = 'die';
          extraAdult.health = 0;
        }
        hatchTarget.progress = 0.995;
        hatchTarget.attended = true;
        fauna.step(1.0, createFaunaEnv(waterLevel));

        expect(fauna.getStats().births, `${eraId} births after hatch`).toBeGreaterThan(birthsBefore);
        const hatchEvent = fauna.events
          .slice(eventsBefore)
          .find((ev) => ev.kind === 'hatch' && ev.species === hatchSpecies);
        expect(hatchEvent, `${eraId} hatch event`).toBeDefined();
        const hatchling = fauna
          .getPool()
          .find(
            (r) =>
              r.active &&
              r.speciesId === hatchSpecies &&
              r.ageStage === 'juvenile' &&
              r.mind.guardianSerial !== undefined &&
              hatchParentSerials.has(r.mind.guardianSerial),
          );
        expect(hatchling, `${eraId} juvenile with guardianSerial`).toBeDefined();

        // C. Submerged nest floods & is lost after >= 10s (without hatching).
        const floodTarget = fauna.getNests()[0];
        expect(floodTarget).toBeDefined();
        const floodId = floodTarget.id;
        const birthsBeforeFlood = fauna.getStats().births;
        floodTarget.progress = 0.35;
        floodTarget.floodedSeconds = 0;
        const floodedWaterLevel = floodTarget.y + 0.6;
        for (let i = 0; i < 22; i += 1) {
          fauna.step(0.5, createFaunaEnv(floodedWaterLevel, { rainIntensity: 0.7 }));
        }
        expect(fauna.getNests().some((n) => n.id === floodId), `${eraId} flooded nest removed`).toBe(false);
        expect(fauna.getStats().births).toBe(birthsBeforeFlood);

        // D. Storm sheltering uses physical shelters / dens.
        const shelterSite = anchors.shelters[0];
        const herbivore = fauna
          .getPool()
          .find(
            (r) =>
              r.active &&
              r.state !== 'die' &&
              fauna.getNestForAnimal(r.mind.serial) === null &&
              r.speciesId !== eraCarnivore[eraId] &&
              r.speciesId !== eraSemiaquatic[eraId] &&
              r.speciesId !== 'pterosaur' &&
              r.speciesId !== 'leptocleidus' &&
              r.speciesId !== 'spinosaurus' &&
              r.speciesId !== 'proganochelys',
          );
        expect(herbivore, `${eraId} herbivore for storm shelter`).toBeDefined();
        const sx = shelterSite.x + Math.cos(shelterSite.facing) * 14;
        const sz = shelterSite.z + Math.sin(shelterSite.facing) * 14;
        Object.assign(herbivore!, {
          state: 'wander',
          stateTimer: 0,
          hunger: 0.15,
          thirst: 0.15,
          energy: 0.85,
          x: sx,
          z: sz,
          y: terrain.getHeightAt(sx, sz),
        });
        herbivore!.mind.intent = 'none';
        fauna.step(0.5, createFaunaEnv(waterLevel, { rainIntensity: 0.9, sunlightLevel: 0.35 }));
        expect(['seekShelter', 'shelter']).toContain(herbivore!.mind.intent);
        const distToAnyShelter = Math.min(
          ...anchors.shelters.map((s) => Math.hypot(herbivore!.targetX - s.x, herbivore!.targetZ - s.z)),
        );
        expect(distToAnyShelter, `${eraId} storm target near physical shelter`).toBeLessThan(8.0);

        // E. Carnivores use physical dens for denRest.
        const denSite = anchors.dens[0];
        const carnivore = fauna
          .getPool()
          .find((r) => r.active && r.state !== 'die' && r.speciesId === eraCarnivore[eraId]);
        expect(carnivore, `${eraId} carnivore for denRest`).toBeDefined();
        const dx = denSite.x + Math.cos(denSite.facing) * 12;
        const dz = denSite.z + Math.sin(denSite.facing) * 12;
        Object.assign(carnivore!, {
          state: 'wander',
          stateTimer: 0,
          hunger: 0.15,
          thirst: 0.15,
          energy: 0.2,
          satiatedCooldown: 20,
          x: dx,
          z: dz,
          y: terrain.getHeightAt(dx, dz),
        });
        carnivore!.mind.intent = 'none';
        fauna.step(0.5, createFaunaEnv(waterLevel, { dayPhase: 'night', sunlightLevel: 0.05 }));
        expect(carnivore!.mind.intent, `${eraId} carnivore denRest`).toBe('denRest');
        expect(activityKey(carnivore!)).toBe('activity.denRest');
        const distToAnyDen = Math.min(
          ...anchors.dens.map((d) => Math.hypot(carnivore!.targetX - d.x, carnivore!.targetZ - d.z)),
        );
        expect(distToAnyDen, `${eraId} carnivore target near physical den`).toBeLessThan(8.0);

        // F. Semiaquatic species use habitat basking sites.
        const baskSite = anchors.basking[0];
        const semi = fauna
          .getPool()
          .find(
            (r) =>
              r.active &&
              r.state !== 'die' &&
              r.speciesId === eraSemiaquatic[eraId] &&
              fauna.getNestForAnimal(r.mind.serial) === null,
          ) ??
          fauna
            .getPool()
            .find((r) => r.active && r.state !== 'die' && r.speciesId === eraSemiaquatic[eraId]);
        expect(semi, `${eraId} semiaquatic for basking`).toBeDefined();
        const bx = baskSite.x + Math.sin(baskSite.facing) * 6;
        const bz = baskSite.z + Math.cos(baskSite.facing) * 6;
        const baskEnv = createFaunaEnv(waterLevel, {
          dayPhase: 'day',
          rainIntensity: 0,
          sunlightLevel: 0.95,
        });
        const baskCooldowns = (fauna as unknown as { slotBaskCooldown: Float32Array })
          .slotBaskCooldown;
        for (let attempt = 0; attempt < 20 && semi!.mind.intent !== 'bask'; attempt += 1) {
          baskCooldowns[semi!.id] = 0;
          Object.assign(semi!, {
            state: 'wander',
            stateTimer: 0,
            hunger: 0.18,
            thirst: 0.1,
            energy: 0.65,
            x: bx,
            z: bz,
            y: Math.max(terrain.getHeightAt(bx, bz), waterLevel - 0.5),
          });
          semi!.mind.intent = 'none';
          semi!.mind.stress = 0;
          fauna.step(0.5, baskEnv);
        }
        expect(semi!.mind.intent, `${eraId} semiaquatic basking intent`).toBe('bask');
        expect(activityKey(semi!)).toBe('activity.bask');
        const distToAnyBask = Math.min(
          ...anchors.basking.map((b) => Math.hypot(semi!.targetX - b.x, semi!.targetZ - b.z)),
        );
        expect(distToAnyBask, `${eraId} basking target near habitat basking site`).toBeLessThan(8.0);

        // G. Habitat cliff roosts are integrated into roostSpots across all eras,
        // and Jurassic Pterosaurs actively select them when roosting.
        const roostSpots = fauna as unknown as {
          roostSpots: Array<{ x: number; z: number; groundY: number }>;
          habitatRoostCount: number;
        };
        expect(roostSpots.habitatRoostCount, `${eraId} habitatRoostCount`).toBeGreaterThanOrEqual(2);
        for (const roost of anchors.roosts) {
          const found = roostSpots.roostSpots.some(
            (spot) => Math.hypot(spot.x - roost.x, spot.z - roost.z) < 0.01,
          );
          expect(found, `${eraId} roost ${roost.id} integrated into roostSpots`).toBe(true);
        }

        if (eraId === 'jurassic') {
          const ptero = fauna
            .getPool()
            .find((r) => r.active && r.state !== 'die' && r.speciesId === 'pterosaur');
          expect(ptero, 'jurassic pterosaur present').toBeDefined();
          let landedOnHabitatRoost = false;
          for (let attempt = 0; attempt < 10 && !landedOnHabitatRoost; attempt += 1) {
            Object.assign(ptero!, {
              state: 'wander',
              stateTimer: 0,
              hunger: 0.2,
              thirst: 0.1,
              energy: 0.18,
            });
            ptero!.mind.intent = 'none';
            ptero!.mind.roost = null;
            fauna.step(0.5, createFaunaEnv(waterLevel, { dayPhase: 'night', sunlightLevel: 0.05 }));
            if (ptero!.mind.intent === 'roost') {
              const distToHabitatRoost = Math.min(
                ...anchors.roosts.map((roost) =>
                  Math.hypot(ptero!.targetX - roost.x, ptero!.targetZ - roost.z),
                ),
              );
              if (distToHabitatRoost < 0.5) {
                landedOnHabitatRoost = true;
              }
            }
          }
          expect(landedOnHabitatRoost, 'jurassic pterosaur chose a habitat cliff roost').toBe(true);
        }
      } finally {
        fauna.dispose();
        flora.dispose();
        habitats.dispose();
        landmarks.dispose();
        terrain.dispose();
      }
    }
  }, 20_000);

  it('renders nests and shelters on MinimapController without throwing or breaking existing draw order', () => {
    const drawOps: Array<{ op: string; fill?: string; stroke?: string }> = [];
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(() => drawOps.push({ op: 'fillRect', fill: mockCtx.fillStyle })),
      strokeRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(() => drawOps.push({ op: 'riverCurve' })),
      arc: vi.fn(() =>
        drawOps.push({ op: 'arc', fill: mockCtx.fillStyle, stroke: mockCtx.strokeStyle }),
      ),
      rect: vi.fn(),
      fill: vi.fn(() => drawOps.push({ op: 'fill', fill: mockCtx.fillStyle })),
      stroke: vi.fn(() => drawOps.push({ op: 'stroke', stroke: mockCtx.strokeStyle })),
    };

    const makeMockEl = (tag: string) => ({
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
    });

    const origDocument = globalThis.document;
    try {
      (globalThis as unknown as { document: unknown }).document = {
        documentElement: { lang: '' },
        title: '',
        createElement: (tag: string) => makeMockEl(tag),
      };

      const mount = makeMockEl('div') as unknown as HTMLElement;
      const minimap = new MinimapController(mount, { i18n: new I18n('en') });
      const activeHerb = Object.assign(createEmptyRecord(0), {
        active: true,
        speciesId: 'stegosaurus',
        x: 15,
        z: -20,
      });

      const frame: MinimapFrame = {
        halfSize: 250,
        lake: { x: 0, z: 0, radius: 64 },
        riverPath: [
          { x: -120, z: -120, halfWidth: 16 },
          { x: -50, z: -50, halfWidth: 18 },
          { x: 0, z: 0, halfWidth: 20 },
        ],
        volcano: { x: 140, z: -130 },
        hazards: [],
        shelters: [
          { x: -45, z: 50, kind: 'shelter' },
          { x: 90, z: -70, kind: 'den' },
        ],
        nests: [
          { x: 32, z: 42, progress: 0.45 },
          { x: -62, z: -28, progress: 0.9 },
        ],
        fauna: [activeHerb],
        classify: () => 'herbivore',
        camera: { x: 0, z: 45, yaw: 0 },
      };

      expect(() => minimap.update(frame, 1000)).not.toThrow();

      // Verify shelter diamond (#d4c29a), den diamond (#d98a5f), and golden nest rings (#f4d58d)
      // render cleanly AFTER volcano and BEFORE fauna dots.
      const volcanoIdx = drawOps.findIndex((o) => o.op === 'fill' && o.fill === '#a83c32');
      const shelterIdx = drawOps.findIndex((o) => o.op === 'fill' && o.fill === '#d4c29a');
      const denIdx = drawOps.findIndex((o) => o.op === 'fill' && o.fill === '#d98a5f');
      const nestStrokeOps = drawOps.filter((o) => o.op === 'stroke' && o.stroke === '#f4d58d');
      const firstNestIdx = drawOps.findIndex((o) => o.op === 'stroke' && o.stroke === '#f4d58d');
      const faunaIdx = drawOps.findIndex((o) => o.op === 'fill' && o.fill === '#74c69d');

      expect(volcanoIdx).toBeGreaterThan(-1);
      expect(shelterIdx).toBeGreaterThan(volcanoIdx);
      expect(denIdx).toBeGreaterThan(volcanoIdx);
      expect(nestStrokeOps.length).toBe(2);
      expect(firstNestIdx).toBeGreaterThan(shelterIdx);
      expect(faunaIdx).toBeGreaterThan(firstNestIdx);

      // Backwards compatibility: omitting nests and shelters still renders without throwing.
      const minimalFrame: MinimapFrame = {
        halfSize: 250,
        lake: { x: 0, z: 0, radius: 64 },
        volcano: { x: 140, z: -130 },
        hazards: [],
        fauna: [activeHerb],
        classify: () => 'herbivore',
        camera: { x: 0, z: 45, yaw: 0 },
      };
      expect(() => minimap.update(minimalFrame, 1250)).not.toThrow();

      minimap.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
    }
  });
});
