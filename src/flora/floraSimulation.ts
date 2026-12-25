import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  FloraEnvironmentState,
  FloraSpeciesConfig,
  FloraStats,
  PlantLifeStage,
  PlantRecord,
  QualityPresetConfig,
} from '../data/types';
import type { TerrainSystem } from '../world/terrain';
import { getFloraSpeciesForEra } from './speciesRegistry';

const POOL_CAPACITY = 8000;
const GRID_DIM = 25;
const CELL_SIZE = 20;
const GRID_HALF = 250;
const CELL_COUNT = GRID_DIM * GRID_DIM;

const DECAY_DURATION_SECONDS = 180;
const SPAWN_CLEAR_RADIUS = 8.5;
const VOLCANO_CRATER_EXCLUDE_RADIUS = 28;
const MAX_DISPERSALS_PER_STEP = 16;

const LAYER_SEED_ORDER: Record<FloraSpeciesConfig['canopyLayer'], number> = {
  canopy: 0,
  understory: 1,
  ground: 2,
};

const HUMID_BASE_TOTAL_TARGET = 5000;
const ARID_BASE_TOTAL_TARGET = 4100;

interface CandidateMatch {
  plant: PlantRecord;
  distSq: number;
}

/**
 * Spatial grid-accelerated flora ecosystem simulator managing a pre-allocated
 * pool of 8,000 plant records across 5-stage lifecycles and wind/water dispersal.
 */
export class FloraSimulation {
  readonly speciesList: readonly FloraSpeciesConfig[];

  private readonly terrain: TerrainSystem;
  private readonly seed: string;
  private readonly simRng: SeededRandom;

  private readonly speciesById = new Map<string, number>();
  private readonly seededSpeciesIndices: number[];
  private readonly baseSpeciesTargets: number[];
  private readonly eraBaseTotalTarget: number;
  private readonly pool: PlantRecord[] = new Array<PlantRecord>(POOL_CAPACITY);
  private readonly freeStack = new Int32Array(POOL_CAPACITY);
  private freeCount = POOL_CAPACITY;

  private readonly activeIndices = new Int32Array(POOL_CAPACITY);
  private readonly activePos = new Int32Array(POOL_CAPACITY);
  private activeCount = 0;

  // Static terrain properties cached per pool slot to avoid per-tick terrain queries.
  private readonly slotSpeciesIdx = new Int16Array(POOL_CAPACITY);
  private readonly slotBaseMoisture = new Float32Array(POOL_CAPACITY);

  // 25x25 spatial grid (20x20m cells over [-250, 250]).
  private readonly cellPlants: number[][] = new Array<number[]>(CELL_COUNT);
  private readonly cellCanopyCounts = new Uint16Array(CELL_COUNT);
  private readonly cellUnderstoryCounts = new Uint16Array(CELL_COUNT);
  private readonly cellGroundCounts = new Uint16Array(CELL_COUNT);
  // Local nutrient availability and a renewable proxy for small invertebrate prey.
  private readonly nutrients = new Float32Array(CELL_COUNT);
  private readonly insects = new Float32Array(CELL_COUNT).fill(1);
  private readonly cellShade = new Float32Array(CELL_COUNT);
  private readonly cellShadeDirty = new Uint8Array(CELL_COUNT);

  private readonly spawnPoint: THREE.Vector3;
  private readonly volcanoSummit: THREE.Vector3;
  private readonly scratchFlow = new THREE.Vector2();
  private readonly scratchCandidates: CandidateMatch[] = [];

  private quality: QualityPresetConfig;
  private cellCapCanopy = 7;
  private cellCapUnderstory = 10;
  private cellCapGround = 20;
  private maxActivePlants = 7200;
  private targetTotalPlants = 5000;
  private pioneerAccumSeconds = 0;

  private countSeeds = 0;
  private countSaplings = 0;
  private countMature = 0;
  private countOld = 0;
  private countDead = 0;

  constructor(terrain: TerrainSystem, era: EraConfig, seed: string, quality: QualityPresetConfig) {
    this.terrain = terrain;
    this.seed = seed;
    this.quality = quality;
    this.speciesList = getFloraSpeciesForEra(era);

    for (let i = 0; i < this.speciesList.length; i += 1) {
      this.speciesById.set(this.speciesList[i].id, i);
    }

    // Seed canopy first, then understory, then ground layer so shade-loving
    // understory/ground species benefit from realistic overstory distribution.
    this.seededSpeciesIndices = this.speciesList
      .map((_, index) => index)
      .sort((a, b) => {
        const layerDiff =
          LAYER_SEED_ORDER[this.speciesList[a].canopyLayer] -
          LAYER_SEED_ORDER[this.speciesList[b].canopyLayer];
        return layerDiff !== 0 ? layerDiff : a - b;
      });

    this.eraBaseTotalTarget =
      era.atmosphere.humidity < 0.48 ? ARID_BASE_TOTAL_TARGET : HUMID_BASE_TOTAL_TARGET;

    const totalWeight = this.speciesList.reduce(
      (sum, species) => sum + Math.max(0, species.targetWeight),
      0,
    );
    this.baseSpeciesTargets = this.seededSpeciesIndices.map((speciesIdx) => {
      const species = this.speciesList[speciesIdx];
      if (totalWeight <= 0) {
        return Math.round(this.eraBaseTotalTarget / Math.max(1, this.speciesList.length));
      }
      return Math.round(
        (Math.max(0, species.targetWeight) / totalWeight) * this.eraBaseTotalTarget,
      );
    });

    this.simRng = new SeededRandom(seed).fork('flora-sim');
    this.spawnPoint = terrain.getRecommendedSpawnPoint();
    this.volcanoSummit = terrain.getVolcanoSummit();

    for (let i = 0; i < POOL_CAPACITY; i += 1) {
      this.pool[i] = {
        id: i,
        active: false,
        speciesId: '',
        x: 0,
        y: 0,
        z: 0,
        rotationY: 0,
        leanX: 0,
        leanZ: 0,
        heightScale: 1,
        hueShift: 0,
        stage: 'seed',
        ageSeconds: 0,
        growthProgress: 0,
        health: 1,
        decayProgress: 0,
        seedCooldown: 0,
        cellIndex: -1,
      };
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
      this.activePos[i] = -1;
      this.slotSpeciesIdx[i] = -1;
    }

    for (let c = 0; c < CELL_COUNT; c += 1) {
      this.cellPlants[c] = [];
    }

    this.updateQualityLimits(quality);
    this.seedInitialForest(new SeededRandom(seed).fork('flora'));
    this.recomputeAllDirtyShade();
  }

  /**
   * Advances all active plants through growth, environmental stress, stage
   * transitions, decay, and wind/water seed dispersal.
   */
  step(dt: number, env: FloraEnvironmentState): void {
    if (dt <= 0) {
      return;
    }

    const stepDt = Math.min(dt, 0.5);
    this.recomputeAllDirtyShade();
    for (let i = 0; i < CELL_COUNT; i++) {
      this.nutrients[i] *= 1 - stepDt / 320;
      const habitat =
        0.28 + 0.44 * this.cellShade[i] + 0.28 * Math.min(1, this.cellGroundCounts[i] / 4);
      this.insects[i] = Math.min(
        1,
        this.insects[i] +
          stepDt * 0.004 * habitat * (env.seasonGrowthMultiplier + env.rainIntensity * 0.4),
      );
    }

    let dispersalsThisStep = 0;
    let idx = 0;

    while (idx < this.activeCount) {
      const slotId = this.activeIndices[idx];
      const plant = this.pool[slotId];
      const speciesIdx = this.slotSpeciesIdx[slotId];
      if (!plant.active || speciesIdx < 0) {
        idx += 1;
        continue;
      }

      const species = this.speciesList[speciesIdx];
      const cellIdx = plant.cellIndex;

      if (plant.stage === 'dead') {
        plant.ageSeconds += stepDt;
        plant.decayProgress += stepDt / DECAY_DURATION_SECONDS;
        if (plant.decayProgress >= 1) {
          this.deposit(plant.x, plant.z, 0.12);
          this.deactivatePlant(slotId);
          // Swap-remove moved the last active slot into `idx`; re-evaluate `idx`.
          continue;
        }
        idx += 1;
        continue;
      }

      plant.ageSeconds += stepDt;

      // Evaluate local moisture suitability scaled by seasonal multiplier.
      const localMoisture = clamp01(this.slotBaseMoisture[slotId] * env.seasonMoistureMultiplier);
      const moistureFactor = computeRangeSuitability(
        localMoisture,
        species.preferredMoisture[0],
        species.preferredMoisture[1],
        0.2,
      );

      // Evaluate sunlight attenuated by cell canopy/understory shade.
      const shade = this.cellShade[cellIdx];
      let shadeAttenuation = 0;
      if (species.canopyLayer === 'understory') {
        shadeAttenuation = shade * 0.55;
      } else if (species.canopyLayer === 'ground') {
        shadeAttenuation = shade * 0.85;
      }
      const effectiveLight = env.sunlightLevel * (1 - shadeAttenuation);
      const lightFactor =
        effectiveLight >= species.lightRequirement
          ? 1
          : Math.max(0.25, effectiveLight / Math.max(0.05, species.lightRequirement));

      // Evaluate local layer density headroom.
      const layerCap = this.getLayerCap(species.canopyLayer);
      const layerCount = this.getCellLayerCount(cellIdx, species.canopyLayer);
      const headroom = Math.max(
        0.2,
        Math.min(1, (layerCap - layerCount + 1) / Math.max(1, layerCap)),
      );

      // Flooding or extreme drought causes gradual health stress; otherwise recover.
      const flooded = env.waterLevel > plant.y + 0.35;
      if (flooded) {
        plant.health = Math.max(0, plant.health - 0.04 * stepDt);
      } else if (localMoisture < species.preferredMoisture[0] * 0.45) {
        plant.health = Math.max(0, plant.health - 0.008 * stepDt);
      } else if (plant.health < 1) {
        plant.health = Math.min(
          1,
          plant.health +
            species.recoveryRatePerSec *
              (1 + this.nutrients[cellIdx] * 0.9) *
              moistureFactor *
              env.seasonGrowthMultiplier *
              stepDt,
        );
      }

      if (plant.health <= 0) {
        this.transitionStage(plant, species, 'dead');
        idx += 1;
        continue;
      }

      // Advance growth progress.
      const effectiveGrowth =
        species.growthRatePerSec *
        (1 + this.nutrients[cellIdx] * 0.65) *
        moistureFactor *
        lightFactor *
        env.seasonGrowthMultiplier *
        headroom;
      plant.growthProgress = Math.min(1, plant.growthProgress + effectiveGrowth * stepDt);

      // Stage progression.
      if (plant.stage === 'seed') {
        if (plant.growthProgress >= 0.15) {
          this.transitionStage(plant, species, 'sapling');
        }
      } else if (plant.stage === 'sapling') {
        if (plant.growthProgress >= 0.45) {
          this.transitionStage(plant, species, 'mature');
        }
      } else if (plant.stage === 'mature') {
        if (plant.growthProgress >= 0.88 && plant.ageSeconds >= species.maxAgeSeconds * 0.72) {
          this.transitionStage(plant, species, 'old');
        }
      } else if (plant.stage === 'old') {
        if (plant.ageSeconds >= species.maxAgeSeconds) {
          this.transitionStage(plant, species, 'dead');
          idx += 1;
          continue;
        }
      }

      // Seed/spore dispersal from mature & old healthy plants.
      if ((plant.stage === 'mature' || plant.stage === 'old') && plant.health > 0.4) {
        plant.seedCooldown -= stepDt;
        if (plant.seedCooldown <= 0) {
          plant.seedCooldown = species.seedIntervalSeconds * this.simRng.range(0.8, 1.25);

          if (
            dispersalsThisStep < MAX_DISPERSALS_PER_STEP &&
            this.activeCount < this.maxActivePlants &&
            this.freeCount > 0
          ) {
            dispersalsThisStep += 1;
            this.tryDisperseSeed(plant, species, speciesIdx, env);
          }
        }
      }

      idx += 1;
    }

    // Wind-borne pioneer recolonization when living flora drops below 70% of target
    // so damaged or burned valleys steadily regrow into healthy ecosystems.
    const recoveryThreshold = this.targetTotalPlants * 0.7;
    const livingCount = this.getLivingCount();
    if (
      livingCount < recoveryThreshold &&
      this.activeCount < this.maxActivePlants &&
      this.freeCount > 0 &&
      this.speciesList.length > 0
    ) {
      const deficit = clamp01(1 - livingCount / Math.max(1, recoveryThreshold));
      const growthFactor = Math.max(0.35, env.seasonGrowthMultiplier);
      const seedsPerSec = (2.0 + 10.0 * deficit) * growthFactor;
      this.pioneerAccumSeconds += stepDt * seedsPerSec;

      let spawned = 0;
      const maxSpawnsPerStep = 6;
      while (
        this.pioneerAccumSeconds >= 1 &&
        spawned < maxSpawnsPerStep &&
        this.activeCount < this.maxActivePlants &&
        this.freeCount > 0
      ) {
        this.pioneerAccumSeconds -= 1;
        this.trySpawnPioneerSeed(env);
        spawned += 1;
      }
      if (this.pioneerAccumSeconds > maxSpawnsPerStep) {
        this.pioneerAccumSeconds = maxSpawnsPerStep;
      }
    } else {
      this.pioneerAccumSeconds = 0;
    }
  }

  deposit(x: number, z: number, amount: number) {
    const i = coordsToCellIndex(x, z);
    this.nutrients[i] = clamp01(this.nutrients[i] + amount);
  }

  fertilityAt(x: number, z: number) {
    return this.nutrients[coordsToCellIndex(x, z)];
  }

  forageAt(x: number, z: number) {
    const i = coordsToCellIndex(x, z);
    const meal = Math.min(0.53, this.insects[i]);
    this.insects[i] -= meal;
    return meal;
  }

  browse(id: number) {
    const p = this.getPlantById(id);
    if (!p || p.stage === 'dead' || p.stage === 'seed' || p.health <= 0.15) return 0;
    const nutrition = this.speciesList[this.slotSpeciesIdx[id]].edibleNutrition;
    if (nutrition <= 0) return 0;
    const portion = Math.min(1, (p.health - 0.12) / 0.26);
    this.damagePlant(id, 0.26 * portion);
    return nutrition * portion;
  }

  /**
   * Applies damage (e.g., herbivore browsing or disaster impact) to a plant.
   * Returns true if the plant was alive and received damage.
   */
  damagePlant(plantId: number, amount: number): boolean {
    if (plantId < 0 || plantId >= POOL_CAPACITY || amount <= 0) {
      return false;
    }
    const plant = this.pool[plantId];
    if (!plant.active || plant.stage === 'dead') {
      return false;
    }

    plant.health = Math.max(0, plant.health - amount);
    if (plant.health <= 0) {
      const speciesIdx = this.slotSpeciesIdx[plantId];
      if (speciesIdx >= 0) {
        this.transitionStage(plant, this.speciesList[speciesIdx], 'dead');
      }
    }
    return true;
  }

  /**
   * Applies damage to all active living plants within `radius` meters of world
   * `(x, z)` using the 25x25 spatial grid. Returns the number of plants damaged.
   */
  damagePlantsInRadius(x: number, z: number, radius: number, amount: number): number {
    if (radius <= 0 || amount <= 0) {
      return 0;
    }

    const minCx = coordToCell(x - radius);
    const maxCx = coordToCell(x + radius);
    const minCz = coordToCell(z - radius);
    const maxCz = coordToCell(z + radius);
    const radiusSq = radius * radius;
    let damagedCount = 0;

    for (let cz = minCz; cz <= maxCz; cz += 1) {
      const rowOffset = cz * GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const list = this.cellPlants[rowOffset + cx];
        for (let i = 0; i < list.length; i += 1) {
          const slotId = list[i];
          const plant = this.pool[slotId];
          if (!plant.active || plant.stage === 'dead') {
            continue;
          }
          const dx = plant.x - x;
          const dz = plant.z - z;
          if (dx * dx + dz * dz <= radiusSq) {
            if (this.damagePlant(slotId, amount)) {
              damagedCount += 1;
            }
          }
        }
      }
    }

    return damagedCount;
  }

  /**
   * Returns the current number of active living (non-dead) plants.
   */
  getLivingCount(): number {
    return Math.max(0, this.activeCount - this.countDead);
  }

  /**
   * Queries edible living plants (excluding tiny seeds) within `radius` meters
   * of world `(x, z)`, ordered nearest-first up to `maxResults`.
   */
  findEdiblePlantsInRadius(x: number, z: number, radius: number, maxResults = 16): PlantRecord[] {
    if (radius <= 0 || maxResults <= 0) {
      return [];
    }

    const minCx = coordToCell(x - radius);
    const maxCx = coordToCell(x + radius);
    const minCz = coordToCell(z - radius);
    const maxCz = coordToCell(z + radius);
    const radiusSq = radius * radius;

    this.scratchCandidates.length = 0;

    for (let cz = minCz; cz <= maxCz; cz += 1) {
      const rowOffset = cz * GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const list = this.cellPlants[rowOffset + cx];
        for (let i = 0; i < list.length; i += 1) {
          const slotId = list[i];
          const plant = this.pool[slotId];
          if (
            !plant.active ||
            plant.stage === 'dead' ||
            plant.stage === 'seed' ||
            plant.health <= 0.15
          ) {
            continue;
          }
          const speciesIdx = this.slotSpeciesIdx[slotId];
          if (speciesIdx < 0 || this.speciesList[speciesIdx].edibleNutrition <= 0) {
            continue;
          }

          const dx = plant.x - x;
          const dz = plant.z - z;
          const distSq = dx * dx + dz * dz;
          if (distSq <= radiusSq) {
            this.scratchCandidates.push({ plant, distSq });
          }
        }
      }
    }

    if (this.scratchCandidates.length === 0) {
      return [];
    }

    this.scratchCandidates.sort((a, b) => a.distSq - b.distSq);
    const count = Math.min(maxResults, this.scratchCandidates.length);
    const results = new Array<PlantRecord>(count);
    for (let i = 0; i < count; i += 1) {
      results[i] = this.scratchCandidates[i].plant;
    }
    return results;
  }

  /**
   * Zero-allocation spatial check returning true if a moving entity at `(x, z)`
   * with radius `agentRadius` intersects any movement-blocking tree trunk.
   */
  isBlockedByTree(x: number, z: number, agentRadius = 0.45): boolean {
    const searchRadius = agentRadius + 1.0;
    const minCx = coordToCell(x - searchRadius);
    const maxCx = coordToCell(x + searchRadius);
    const minCz = coordToCell(z - searchRadius);
    const maxCz = coordToCell(z + searchRadius);

    for (let cz = minCz; cz <= maxCz; cz += 1) {
      const rowOffset = cz * GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const list = this.cellPlants[rowOffset + cx];
        for (let i = 0; i < list.length; i += 1) {
          const slotId = list[i];
          const plant = this.pool[slotId];
          if (!plant.active || plant.stage === 'seed') {
            continue;
          }
          if (plant.stage === 'dead' && plant.decayProgress > 0.75) {
            continue;
          }

          const speciesIdx = this.slotSpeciesIdx[slotId];
          if (speciesIdx < 0) {
            continue;
          }
          const species = this.speciesList[speciesIdx];
          if (!species.blocksMovement) {
            continue;
          }

          let trunkScale = 1;
          if (plant.stage === 'sapling') {
            trunkScale = 0.45;
          } else if (plant.stage === 'dead') {
            trunkScale = 0.7;
          }
          const combined = species.trunkRadiusM * trunkScale + agentRadius;
          const dx = x - plant.x;
          const dz = z - plant.z;
          if (dx * dx + dz * dz < combined * combined) {
            return true;
          }
        }
      }
    }

    return false;
  }

  /**
   * Returns the active plant record for the given pool ID, or undefined if the
   * ID is out of range or currently inactive.
   */
  getPlantById(id: number): PlantRecord | undefined {
    if (!Number.isInteger(id) || id < 0 || id >= POOL_CAPACITY) {
      return undefined;
    }
    const plant = this.pool[id];
    return plant.active ? plant : undefined;
  }

  /**
   * Returns the pre-allocated plant pool array (active and inactive slots).
   */
  getPool(): readonly PlantRecord[] {
    return this.pool;
  }

  /**
   * Returns the fixed maximum capacity of the plant pool.
   */
  getPoolCapacity(): number {
    return POOL_CAPACITY;
  }

  /**
   * Returns current plant population statistics across all life stages.
   */
  getStats(): FloraStats {
    return {
      totalActive: this.activeCount,
      seeds: this.countSeeds,
      saplings: this.countSaplings,
      mature: this.countMature,
      old: this.countOld,
      dead: this.countDead,
      visibleInstances: 0,
    };
  }

  /**
   * Adjusts per-cell density caps and active plant population to match a new
   * graphics quality preset without resetting existing plant ages.
   */
  applyQuality(quality: QualityPresetConfig): void {
    const prevMultiplier = this.quality.foliageDensityMultiplier;
    this.quality = quality;
    this.updateQualityLimits(quality);

    // Thin excess plants if downgrading density.
    if (this.activeCount > this.maxActivePlants) {
      const thinRng = new SeededRandom(this.seed).fork(`thin-${quality.level}`);
      let attempts = 0;
      const maxAttempts = this.activeCount * 3;
      while (this.activeCount > this.maxActivePlants && attempts < maxAttempts) {
        attempts += 1;
        const pickPos = thinRng.int(0, this.activeCount - 1);
        const slotId = this.activeIndices[pickPos];
        const plant = this.pool[slotId];
        if (!plant.active) {
          continue;
        }
        // Prefer thinning ground-layer or young plants first.
        const speciesIdx = this.slotSpeciesIdx[slotId];
        const species = speciesIdx >= 0 ? this.speciesList[speciesIdx] : undefined;
        const preferKeep =
          species !== undefined &&
          species.canopyLayer === 'canopy' &&
          (plant.stage === 'mature' || plant.stage === 'old') &&
          thinRng.chance(0.65);
        if (!preferKeep) {
          this.deactivatePlant(slotId);
        }
      }
      // Fallback deterministic tail trim if random pass stopped short.
      while (this.activeCount > this.maxActivePlants && this.activeCount > 0) {
        this.deactivatePlant(this.activeIndices[this.activeCount - 1]);
      }
      this.recomputeAllDirtyShade();
      return;
    }

    // Top up missing flora when upgrading from a lower density preset.
    const desiredTarget = Math.min(
      this.maxActivePlants,
      Math.round(this.eraBaseTotalTarget * quality.foliageDensityMultiplier),
    );
    if (
      quality.foliageDensityMultiplier > prevMultiplier &&
      this.activeCount < Math.floor(desiredTarget * 0.85)
    ) {
      this.topUpForest(
        new SeededRandom(this.seed).fork(`topup-${quality.level}`),
        quality.foliageDensityMultiplier,
      );
      this.recomputeAllDirtyShade();
    }
  }

  /**
   * Clears spatial grid buckets and releases all active plant records.
   */
  dispose(): void {
    for (let i = 0; i < POOL_CAPACITY; i += 1) {
      const plant = this.pool[i];
      plant.active = false;
      plant.cellIndex = -1;
      this.activePos[i] = -1;
      this.slotSpeciesIdx[i] = -1;
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
    }
    this.freeCount = POOL_CAPACITY;
    this.activeCount = 0;
    this.countSeeds = 0;
    this.countSaplings = 0;
    this.countMature = 0;
    this.countOld = 0;
    this.countDead = 0;
    this.pioneerAccumSeconds = 0;

    for (let c = 0; c < CELL_COUNT; c += 1) {
      this.cellPlants[c].length = 0;
      this.cellCanopyCounts[c] = 0;
      this.cellUnderstoryCounts[c] = 0;
      this.cellGroundCounts[c] = 0;
      this.cellShade[c] = 0;
      this.cellShadeDirty[c] = 0;
    }
  }

  private updateQualityLimits(quality: QualityPresetConfig): void {
    const scale = Math.max(0.35, quality.foliageDensityMultiplier / 1.25);
    this.cellCapCanopy = Math.max(3, Math.round(7 * scale));
    this.cellCapUnderstory = Math.max(4, Math.round(10 * scale));
    this.cellCapGround = Math.max(8, Math.round(20 * scale));
    this.maxActivePlants = Math.min(
      POOL_CAPACITY - 200,
      Math.round(5600 * quality.foliageDensityMultiplier),
    );
    this.targetTotalPlants = Math.min(
      this.maxActivePlants,
      Math.round(this.eraBaseTotalTarget * quality.foliageDensityMultiplier),
    );
  }

  private trySpawnPioneerSeed(env: FloraEnvironmentState): void {
    const speciesIdx = this.simRng.int(0, this.speciesList.length - 1);
    const species = this.speciesList[speciesIdx];
    const effectiveMoistMult = Math.max(0.75, env.seasonMoistureMultiplier);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const tx = this.simRng.range(-246, 246);
      const tz = this.simRng.range(-246, 246);

      if (
        species.blocksMovement &&
        Math.hypot(tx - this.spawnPoint.x, tz - this.spawnPoint.z) < SPAWN_CLEAR_RADIUS
      ) {
        continue;
      }

      const cellIdx = coordsToCellIndex(tx, tz);
      if (
        this.getCellLayerCount(cellIdx, species.canopyLayer) >=
        this.getLayerCap(species.canopyLayer)
      ) {
        continue;
      }

      const sample = this.terrain.sampleAt(tx, tz);
      if (!this.isSiteSuitable(tx, tz, sample, species, effectiveMoistMult)) {
        continue;
      }

      this.spawnPlant(
        this.simRng,
        species,
        speciesIdx,
        tx,
        sample.height,
        tz,
        sample.moisture,
        'seed',
      );
      return;
    }
  }

  private seedInitialForest(rng: SeededRandom): void {
    const density = this.quality.foliageDensityMultiplier;
    const targets = this.computeSpeciesTargets(density);

    for (let o = 0; o < this.seededSpeciesIndices.length; o += 1) {
      const speciesIdx = this.seededSpeciesIndices[o];
      const species = this.speciesList[speciesIdx];
      const target = targets[o];
      this.populateSpecies(rng, species, speciesIdx, target, false);
    }
  }

  private topUpForest(rng: SeededRandom, density: number): void {
    const targets = this.computeSpeciesTargets(density);
    const currentCounts = new Int32Array(this.speciesList.length);

    for (let i = 0; i < this.activeCount; i += 1) {
      const slotId = this.activeIndices[i];
      const sIdx = this.slotSpeciesIdx[slotId];
      if (sIdx >= 0) {
        currentCounts[sIdx] += 1;
      }
    }

    for (let o = 0; o < this.seededSpeciesIndices.length; o += 1) {
      const speciesIdx = this.seededSpeciesIndices[o];
      const needed = Math.max(0, targets[o] - currentCounts[speciesIdx]);
      if (needed > 0) {
        this.populateSpecies(rng, this.speciesList[speciesIdx], speciesIdx, needed, false);
      }
    }
  }

  private computeSpeciesTargets(density: number): number[] {
    return this.baseSpeciesTargets.map((base) => Math.round(base * density));
  }

  private populateSpecies(
    rng: SeededRandom,
    species: FloraSpeciesConfig,
    speciesIdx: number,
    targetCount: number,
    seedsOnly: boolean,
  ): void {
    let placed = 0;
    const maxAttempts = Math.max(targetCount * 24, 600);

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (
        placed >= targetCount ||
        this.activeCount >= this.maxActivePlants ||
        this.freeCount <= 0
      ) {
        break;
      }

      const x = rng.range(-246, 246);
      const z = rng.range(-246, 246);

      if (
        species.blocksMovement &&
        Math.hypot(x - this.spawnPoint.x, z - this.spawnPoint.z) < SPAWN_CLEAR_RADIUS
      ) {
        continue;
      }

      const cellIdx = coordsToCellIndex(x, z);
      if (
        this.getCellLayerCount(cellIdx, species.canopyLayer) >=
        this.getLayerCap(species.canopyLayer)
      ) {
        continue;
      }

      const sample = this.terrain.sampleAt(x, z);
      if (!this.isSiteSuitable(x, z, sample, species, 1.0)) {
        continue;
      }

      // Bias placement toward optimal moisture & elevation so species cluster
      // naturally in their preferred habitats.
      const moistScore = computeRangeSuitability(
        sample.moisture,
        species.preferredMoisture[0],
        species.preferredMoisture[1],
        0.15,
      );
      const elevScore = computeRangeSuitability(
        sample.height,
        species.preferredElevation[0],
        species.preferredElevation[1],
        3.5,
      );
      if (!rng.chance(0.35 + 0.65 * moistScore * elevScore)) {
        continue;
      }

      const stage = seedsOnly ? 'seed' : pickInitialStage(rng);
      const spawned = this.spawnPlant(
        rng,
        species,
        speciesIdx,
        x,
        sample.height,
        z,
        sample.moisture,
        stage,
      );
      if (spawned !== null) {
        placed += 1;
      }
    }
  }

  private tryDisperseSeed(
    parent: PlantRecord,
    species: FloraSpeciesConfig,
    speciesIdx: number,
    env: FloraEnvironmentState,
  ): void {
    let dx = 0;
    let dz = 0;

    const useWater =
      species.dispersalMode === 'water' ||
      (species.dispersalMode === 'both' && this.simRng.chance(0.28));

    if (useWater) {
      this.terrain.getRiverFlowAt(parent.x, parent.z, this.scratchFlow);
      const flowSpeed = Math.hypot(this.scratchFlow.x, this.scratchFlow.y);
      if (flowSpeed > 0.02) {
        const travel = this.simRng.range(14, 38);
        const normX = this.scratchFlow.x / flowSpeed;
        const normZ = this.scratchFlow.y / flowSpeed;
        dx = normX * travel + this.simRng.range(-9, 9);
        dz = normZ * travel + this.simRng.range(-9, 9);
      } else {
        const angle = this.simRng.range(0, Math.PI * 2);
        const dist = this.simRng.range(2.5, species.dispersalRadiusM * 0.65);
        dx = Math.cos(angle) * dist;
        dz = Math.sin(angle) * dist;
      }
    } else {
      const drift = env.windStrength * species.dispersalRadiusM;
      const scatter = species.dispersalRadiusM * 0.65;
      dx =
        env.windDirectionX * drift * this.simRng.range(0.35, 1.15) +
        this.simRng.range(-scatter, scatter);
      dz =
        env.windDirectionZ * drift * this.simRng.range(0.35, 1.15) +
        this.simRng.range(-scatter, scatter);
    }

    const tx = parent.x + dx;
    const tz = parent.z + dz;
    if (Math.abs(tx) > 246 || Math.abs(tz) > 246) {
      return;
    }

    if (
      species.blocksMovement &&
      Math.hypot(tx - this.spawnPoint.x, tz - this.spawnPoint.z) < SPAWN_CLEAR_RADIUS
    ) {
      return;
    }

    const cellIdx = coordsToCellIndex(tx, tz);
    if (
      this.getCellLayerCount(cellIdx, species.canopyLayer) >= this.getLayerCap(species.canopyLayer)
    ) {
      return;
    }

    const sample = this.terrain.sampleAt(tx, tz);
    if (!this.isSiteSuitable(tx, tz, sample, species, env.seasonMoistureMultiplier)) {
      return;
    }

    this.spawnPlant(
      this.simRng,
      species,
      speciesIdx,
      tx,
      sample.height,
      tz,
      sample.moisture,
      'seed',
    );
  }

  private isSiteSuitable(
    x: number,
    z: number,
    sample: {
      height: number;
      waterLevel: number;
      waterDepth: number;
      slope: number;
      moisture: number;
      biomeZone: string;
    },
    species: FloraSpeciesConfig,
    seasonMoistureMultiplier: number,
  ): boolean {
    if (sample.waterDepth > 0 || sample.height < sample.waterLevel + 0.08) {
      return false;
    }
    if (sample.slope > species.maxSlope) {
      return false;
    }

    // Keep barren volcano summit crater and upper basalt cliffs free of vegetation.
    const summitDist = Math.hypot(x - this.volcanoSummit.x, z - this.volcanoSummit.z);
    if (summitDist < VOLCANO_CRATER_EXCLUDE_RADIUS) {
      return false;
    }
    if (sample.biomeZone === 'volcano' && sample.height > 38) {
      return false;
    }

    const [minElev, maxElev] = species.preferredElevation;
    if (sample.height < minElev - 1.0 || sample.height > maxElev + 2.0) {
      return false;
    }

    const effectiveMoisture = clamp01(sample.moisture * seasonMoistureMultiplier);
    const [minMoist, maxMoist] = species.preferredMoisture;
    if (effectiveMoisture < minMoist * 0.72 || effectiveMoisture > Math.min(1, maxMoist * 1.15)) {
      return false;
    }

    return true;
  }

  private spawnPlant(
    rng: SeededRandom,
    species: FloraSpeciesConfig,
    speciesIdx: number,
    x: number,
    y: number,
    z: number,
    baseMoisture: number,
    stage: PlantLifeStage,
  ): PlantRecord | null {
    if (this.freeCount <= 0) {
      return null;
    }

    this.freeCount -= 1;
    const slotId = this.freeStack[this.freeCount];
    const plant = this.pool[slotId];

    const cellIdx = coordsToCellIndex(x, z);
    const heightScale = rng.range(species.minHeightM, species.maxHeightM);

    let growthProgress = 0;
    let ageSeconds = 0;
    let decayProgress = 0;
    let health = 1;

    if (stage === 'seed') {
      growthProgress = rng.range(0, 0.1);
      ageSeconds = growthProgress * 0.25 * species.maxAgeSeconds;
    } else if (stage === 'sapling') {
      growthProgress = rng.range(0.16, 0.43);
      ageSeconds = rng.range(0.15, 0.35) * species.maxAgeSeconds;
    } else if (stage === 'mature') {
      growthProgress = rng.range(0.48, 0.85);
      ageSeconds = rng.range(0.36, 0.7) * species.maxAgeSeconds;
    } else if (stage === 'old') {
      growthProgress = rng.range(0.88, 1.0);
      ageSeconds = rng.range(0.73, 0.94) * species.maxAgeSeconds;
      health = rng.range(0.75, 1.0);
    } else {
      growthProgress = rng.range(0.7, 1.0);
      ageSeconds = species.maxAgeSeconds;
      health = 0;
      decayProgress = rng.range(0.05, 0.65);
    }

    plant.active = true;
    plant.speciesId = species.id;
    plant.x = x;
    plant.y = y;
    plant.z = z;
    plant.rotationY = rng.range(0, Math.PI * 2);
    plant.leanX = rng.range(-0.07, 0.07);
    plant.leanZ = rng.range(-0.07, 0.07);
    plant.heightScale = heightScale;
    plant.hueShift = rng.range(-0.06, 0.06);
    plant.stage = stage;
    plant.ageSeconds = ageSeconds;
    plant.growthProgress = growthProgress;
    plant.health = health;
    plant.decayProgress = decayProgress;
    plant.seedCooldown = rng.range(species.seedIntervalSeconds * 0.15, species.seedIntervalSeconds);
    plant.cellIndex = cellIdx;

    this.slotSpeciesIdx[slotId] = speciesIdx;
    this.slotBaseMoisture[slotId] = baseMoisture;

    // Register in dense active list.
    const pos = this.activeCount;
    this.activeIndices[pos] = slotId;
    this.activePos[slotId] = pos;
    this.activeCount += 1;

    // Register in spatial cell.
    this.cellPlants[cellIdx].push(slotId);
    this.adjustCellLayerCount(cellIdx, species.canopyLayer, 1);
    this.incrementStageCount(stage, 1);
    if (species.canopyShade > 0) {
      this.cellShadeDirty[cellIdx] = 1;
    }

    return plant;
  }

  private deactivatePlant(slotId: number): void {
    const plant = this.pool[slotId];
    if (!plant.active) {
      return;
    }

    const speciesIdx = this.slotSpeciesIdx[slotId];
    const cellIdx = plant.cellIndex;

    this.incrementStageCount(plant.stage, -1);
    if (speciesIdx >= 0) {
      const species = this.speciesList[speciesIdx];
      this.adjustCellLayerCount(cellIdx, species.canopyLayer, -1);
      if (species.canopyShade > 0) {
        this.cellShadeDirty[cellIdx] = 1;
      }
    }

    // Swap-remove from spatial cell array.
    if (cellIdx >= 0) {
      const list = this.cellPlants[cellIdx];
      const cellPos = list.indexOf(slotId);
      if (cellPos >= 0) {
        const lastIdx = list.length - 1;
        if (cellPos !== lastIdx) {
          list[cellPos] = list[lastIdx];
        }
        list.pop();
      }
    }

    // Swap-remove from dense activeIndices array.
    const pos = this.activePos[slotId];
    if (pos >= 0) {
      const lastPos = this.activeCount - 1;
      if (pos !== lastPos) {
        const movedId = this.activeIndices[lastPos];
        this.activeIndices[pos] = movedId;
        this.activePos[movedId] = pos;
      }
      this.activeCount = lastPos;
      this.activePos[slotId] = -1;
    }

    plant.active = false;
    plant.cellIndex = -1;
    this.slotSpeciesIdx[slotId] = -1;

    this.freeStack[this.freeCount] = slotId;
    this.freeCount += 1;
  }

  private transitionStage(
    plant: PlantRecord,
    species: FloraSpeciesConfig,
    nextStage: PlantLifeStage,
  ): void {
    if (plant.stage === nextStage) {
      return;
    }
    this.incrementStageCount(plant.stage, -1);
    plant.stage = nextStage;
    this.incrementStageCount(nextStage, 1);

    if (nextStage === 'dead') {
      plant.decayProgress = 0;
    }
    if (species.canopyShade > 0 && plant.cellIndex >= 0) {
      this.cellShadeDirty[plant.cellIndex] = 1;
    }
  }

  private incrementStageCount(stage: PlantLifeStage, delta: number): void {
    switch (stage) {
      case 'seed':
        this.countSeeds += delta;
        break;
      case 'sapling':
        this.countSaplings += delta;
        break;
      case 'mature':
        this.countMature += delta;
        break;
      case 'old':
        this.countOld += delta;
        break;
      case 'dead':
        this.countDead += delta;
        break;
    }
  }

  private getLayerCap(layer: FloraSpeciesConfig['canopyLayer']): number {
    switch (layer) {
      case 'canopy':
        return this.cellCapCanopy;
      case 'understory':
        return this.cellCapUnderstory;
      case 'ground':
        return this.cellCapGround;
    }
  }

  private getCellLayerCount(cellIdx: number, layer: FloraSpeciesConfig['canopyLayer']): number {
    switch (layer) {
      case 'canopy':
        return this.cellCanopyCounts[cellIdx];
      case 'understory':
        return this.cellUnderstoryCounts[cellIdx];
      case 'ground':
        return this.cellGroundCounts[cellIdx];
    }
  }

  private adjustCellLayerCount(
    cellIdx: number,
    layer: FloraSpeciesConfig['canopyLayer'],
    delta: number,
  ): void {
    if (cellIdx < 0) {
      return;
    }
    switch (layer) {
      case 'canopy':
        this.cellCanopyCounts[cellIdx] += delta;
        break;
      case 'understory':
        this.cellUnderstoryCounts[cellIdx] += delta;
        break;
      case 'ground':
        this.cellGroundCounts[cellIdx] += delta;
        break;
    }
  }

  private recomputeAllDirtyShade(): void {
    for (let c = 0; c < CELL_COUNT; c += 1) {
      if (this.cellShadeDirty[c] === 0) {
        continue;
      }
      this.cellShadeDirty[c] = 0;
      const list = this.cellPlants[c];
      let shadeSum = 0;
      for (let i = 0; i < list.length; i += 1) {
        const slotId = list[i];
        const plant = this.pool[slotId];
        if (!plant.active || plant.stage === 'dead' || plant.stage === 'seed') {
          continue;
        }
        const speciesIdx = this.slotSpeciesIdx[slotId];
        if (speciesIdx < 0) {
          continue;
        }
        const baseShade = this.speciesList[speciesIdx].canopyShade;
        if (baseShade <= 0) {
          continue;
        }
        const stageFactor = plant.stage === 'sapling' ? 0.45 : 1.0;
        shadeSum += baseShade * stageFactor;
      }
      this.cellShade[c] = Math.min(0.85, shadeSum);
    }
  }
}

function coordToCell(value: number): number {
  const raw = Math.floor((value + GRID_HALF) / CELL_SIZE);
  if (raw < 0) return 0;
  if (raw >= GRID_DIM) return GRID_DIM - 1;
  return raw;
}

function coordsToCellIndex(x: number, z: number): number {
  return coordToCell(z) * GRID_DIM + coordToCell(x);
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function computeRangeSuitability(value: number, min: number, max: number, falloff: number): number {
  if (value >= min && value <= max) {
    return 1;
  }
  const dist = value < min ? min - value : value - max;
  return Math.max(0.15, 1 - dist / Math.max(0.01, falloff));
}

function pickInitialStage(rng: SeededRandom): PlantLifeStage {
  const roll = rng.next();
  if (roll < 0.07) return 'seed';
  if (roll < 0.31) return 'sapling';
  if (roll < 0.83) return 'mature';
  if (roll < 0.97) return 'old';
  return 'dead';
}
