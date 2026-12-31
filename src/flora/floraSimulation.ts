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
const INV_DECAY_DURATION = 1 / DECAY_DURATION_SECONDS;
const SPAWN_CLEAR_RADIUS = 8.5;
const SPAWN_CLEAR_RADIUS_SQ = SPAWN_CLEAR_RADIUS * SPAWN_CLEAR_RADIUS;
const VOLCANO_CRATER_EXCLUDE_RADIUS = 28;
const VOLCANO_CRATER_EXCLUDE_RADIUS_SQ =
  VOLCANO_CRATER_EXCLUDE_RADIUS * VOLCANO_CRATER_EXCLUDE_RADIUS;
const MAX_DISPERSALS_PER_STEP = 16;
const MAX_STEP_DT = 0.5;
const MAX_PLANT_STEP_DT = 2.0;
const MIN_SLICE_ACTIVE_PLANTS = 256;
const MAX_SWEEP_SLICES = 4;
const TOP_K_SCRATCH_CAPACITY = 128;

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

interface ExclusionZone {
  x: number;
  z: number;
  radiusSq: number;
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
  private readonly slotLastSimTime = new Float64Array(POOL_CAPACITY);

  // Precomputed flat species tables to eliminate per-plant string comparisons and switches.
  private readonly speciesLayerCode: Uint8Array;
  private readonly speciesShadeAtten: Float32Array;
  private readonly speciesCanopyShade: Float32Array;
  private readonly speciesPrefMoistMin: Float32Array;
  private readonly speciesPrefMoistMax: Float32Array;
  private readonly speciesDroughtThreshold: Float32Array;
  private readonly speciesLightReq: Float32Array;
  private readonly speciesInvLightReq: Float32Array;
  private readonly speciesGrowthRate: Float32Array;
  private readonly speciesRecoveryRate: Float32Array;
  private readonly speciesMaxAge: Float32Array;
  private readonly speciesOldAgeThreshold: Float32Array;
  private readonly speciesSeedInterval: Float32Array;
  private readonly speciesEdibleNutrition: Float32Array;
  private readonly speciesBlocksMovement: Uint8Array;
  private readonly speciesTrunkRadius: Float32Array;
  private readonly maxTrunkRadius: number;

  // 25x25 spatial grid (20x20m cells over [-250, 250]).
  private readonly cellPlants: number[][] = new Array<number[]>(CELL_COUNT);
  private readonly cellCanopyCounts = new Uint16Array(CELL_COUNT);
  private readonly cellUnderstoryCounts = new Uint16Array(CELL_COUNT);
  private readonly cellGroundCounts = new Uint16Array(CELL_COUNT);
  private readonly layerCounts: readonly [Uint16Array, Uint16Array, Uint16Array];
  private readonly layerCaps = new Int32Array(3);
  // Local nutrient availability and a renewable proxy for small invertebrate prey.
  private readonly nutrients = new Float32Array(CELL_COUNT);
  private readonly insects = new Float32Array(CELL_COUNT).fill(1);
  private readonly cellShade = new Float32Array(CELL_COUNT);
  private readonly cellShadeDirty = new Uint8Array(CELL_COUNT);
  private readonly dirtyShadeQueue = new Int16Array(CELL_COUNT);
  private dirtyShadeCount = 0;

  private readonly spawnPoint: THREE.Vector3;
  private readonly volcanoSummit: THREE.Vector3;
  private readonly exclusionZones: ExclusionZone[];
  private readonly scratchFlow = new THREE.Vector2();
  private readonly scratchCandidates: CandidateMatch[] = [];
  private readonly scratchTopSlots = new Int32Array(TOP_K_SCRATCH_CAPACITY);
  private readonly scratchTopDistSq = new Float32Array(TOP_K_SCRATCH_CAPACITY);

  private quality: QualityPresetConfig;
  private cellCapCanopy = 7;
  private cellCapUnderstory = 10;
  private cellCapGround = 20;
  private maxActivePlants = 7200;
  private targetTotalPlants = 5000;
  private pioneerAccumSeconds = 0;
  private simTimeSeconds = 0;
  private sweepCursor = 0;

  private countSeeds = 0;
  private countSaplings = 0;
  private countMature = 0;
  private countOld = 0;
  private countDead = 0;

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
    exclusionZones: ReadonlyArray<{ x: number; z: number; radius: number }> = [],
  ) {
    this.terrain = terrain;
    this.seed = seed;
    this.quality = quality;
    this.exclusionZones = [];
    for (let i = 0; i < exclusionZones.length; i += 1) {
      const zone = exclusionZones[i];
      if (
        zone.radius > 0 &&
        Number.isFinite(zone.x) &&
        Number.isFinite(zone.z) &&
        Number.isFinite(zone.radius)
      ) {
        this.exclusionZones.push({
          x: zone.x,
          z: zone.z,
          radiusSq: zone.radius * zone.radius,
        });
      }
    }
    this.speciesList = getFloraSpeciesForEra(era);
    this.layerCounts = [
      this.cellCanopyCounts,
      this.cellUnderstoryCounts,
      this.cellGroundCounts,
    ];

    const speciesCount = this.speciesList.length;
    this.speciesLayerCode = new Uint8Array(speciesCount);
    this.speciesShadeAtten = new Float32Array(speciesCount);
    this.speciesCanopyShade = new Float32Array(speciesCount);
    this.speciesPrefMoistMin = new Float32Array(speciesCount);
    this.speciesPrefMoistMax = new Float32Array(speciesCount);
    this.speciesDroughtThreshold = new Float32Array(speciesCount);
    this.speciesLightReq = new Float32Array(speciesCount);
    this.speciesInvLightReq = new Float32Array(speciesCount);
    this.speciesGrowthRate = new Float32Array(speciesCount);
    this.speciesRecoveryRate = new Float32Array(speciesCount);
    this.speciesMaxAge = new Float32Array(speciesCount);
    this.speciesOldAgeThreshold = new Float32Array(speciesCount);
    this.speciesSeedInterval = new Float32Array(speciesCount);
    this.speciesEdibleNutrition = new Float32Array(speciesCount);
    this.speciesBlocksMovement = new Uint8Array(speciesCount);
    this.speciesTrunkRadius = new Float32Array(speciesCount);

    let maxTrunk = 1.0;
    for (let i = 0; i < speciesCount; i += 1) {
      const sp = this.speciesList[i];
      this.speciesById.set(sp.id, i);
      const layerCode = LAYER_SEED_ORDER[sp.canopyLayer];
      this.speciesLayerCode[i] = layerCode;
      this.speciesShadeAtten[i] = layerCode === 1 ? 0.55 : layerCode === 2 ? 0.85 : 0;
      this.speciesCanopyShade[i] = sp.canopyShade;
      this.speciesPrefMoistMin[i] = sp.preferredMoisture[0];
      this.speciesPrefMoistMax[i] = sp.preferredMoisture[1];
      this.speciesDroughtThreshold[i] = sp.preferredMoisture[0] * 0.45;
      this.speciesLightReq[i] = sp.lightRequirement;
      this.speciesInvLightReq[i] = 1 / Math.max(0.05, sp.lightRequirement);
      this.speciesGrowthRate[i] = sp.growthRatePerSec;
      this.speciesRecoveryRate[i] = sp.recoveryRatePerSec;
      this.speciesMaxAge[i] = sp.maxAgeSeconds;
      this.speciesOldAgeThreshold[i] = sp.maxAgeSeconds * 0.72;
      this.speciesSeedInterval[i] = sp.seedIntervalSeconds;
      this.speciesEdibleNutrition[i] = sp.edibleNutrition;
      this.speciesBlocksMovement[i] = sp.blocksMovement ? 1 : 0;
      this.speciesTrunkRadius[i] = sp.trunkRadiusM;
      if (sp.trunkRadiusM > maxTrunk) {
        maxTrunk = sp.trunkRadiusM;
      }
    }
    this.maxTrunkRadius = maxTrunk;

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
   * Advances active plants through growth, environmental stress, stage
   * transitions, decay, and wind/water seed dispersal.
   *
   * At larger fixed steps (10x/100x time-lapse, `dt >= 0.08s`), the plant sweep
   * is time-sliced across round-robin batches using exact per-slot elapsed time
   * so CPU cost stays bounded while preserving long-term growth and ecology.
   */
  step(dt: number, env: FloraEnvironmentState): void {
    if (!Number.isFinite(dt) || dt <= 0) {
      return;
    }

    const stepDt = Math.min(dt, MAX_STEP_DT);
    this.simTimeSeconds += stepDt;
    this.recomputeAllDirtyShade();

    const envMoistMult = Math.max(0, env.seasonMoistureMultiplier);
    const envGrowthMult = Math.max(0, env.seasonGrowthMultiplier);
    const envSunlight = Math.max(0, env.sunlightLevel);
    const envWaterLevel = env.waterLevel;
    const nutrientDecay = Math.max(0, 1 - stepDt / 320);
    const insectGainBase =
      stepDt * 0.004 * Math.max(0, env.seasonGrowthMultiplier + env.rainIntensity * 0.4);

    for (let i = 0; i < CELL_COUNT; i += 1) {
      this.nutrients[i] *= nutrientDecay;
      const groundNorm = this.cellGroundCounts[i] * 0.25;
      const habitat =
        0.28 + 0.44 * this.cellShade[i] + 0.28 * (groundNorm > 1 ? 1 : groundNorm);
      const nextInsects = this.insects[i] + insectGainBase * habitat;
      this.insects[i] = nextInsects > 1 ? 1 : nextInsects;
    }

    let dispersalsThisStep = 0;
    const totalActiveAtStart = this.activeCount;
    if (totalActiveAtStart > 0) {
      let sliceCount = 1;
      if (totalActiveAtStart > MIN_SLICE_ACTIVE_PLANTS && stepDt >= 0.08) {
        sliceCount = Math.min(
          MAX_SWEEP_SLICES,
          Math.max(1, Math.floor(1.0 / stepDt + 1e-6)),
        );
      }

      const targetVisits =
        sliceCount === 1
          ? totalActiveAtStart
          : Math.min(totalActiveAtStart, Math.ceil(totalActiveAtStart / sliceCount));

      let idx = this.sweepCursor >= this.activeCount ? 0 : this.sweepCursor;
      let visited = 0;

      const nowSimTime = this.simTimeSeconds;
      const pool = this.pool;
      const activeIndices = this.activeIndices;
      const slotSpeciesIdx = this.slotSpeciesIdx;
      const slotBaseMoisture = this.slotBaseMoisture;
      const slotLastSimTime = this.slotLastSimTime;
      const nutrients = this.nutrients;
      const cellShade = this.cellShade;
      const layerCounts = this.layerCounts;
      const layerCaps = this.layerCaps;
      const speciesList = this.speciesList;
      const speciesLayerCode = this.speciesLayerCode;
      const speciesShadeAtten = this.speciesShadeAtten;
      const speciesPrefMoistMin = this.speciesPrefMoistMin;
      const speciesPrefMoistMax = this.speciesPrefMoistMax;
      const speciesDroughtThreshold = this.speciesDroughtThreshold;
      const speciesLightReq = this.speciesLightReq;
      const speciesInvLightReq = this.speciesInvLightReq;
      const speciesGrowthRate = this.speciesGrowthRate;
      const speciesRecoveryRate = this.speciesRecoveryRate;
      const speciesMaxAge = this.speciesMaxAge;
      const speciesOldAgeThreshold = this.speciesOldAgeThreshold;
      const speciesSeedInterval = this.speciesSeedInterval;

      while (visited < targetVisits && this.activeCount > 0) {
        if (idx >= this.activeCount) {
          idx = 0;
        }
        const slotId = activeIndices[idx];
        const plant = pool[slotId];
        const speciesIdx = slotSpeciesIdx[slotId];
        if (!plant.active || speciesIdx < 0) {
          idx += 1;
          visited += 1;
          continue;
        }

        const rawPlantDt = nowSimTime - slotLastSimTime[slotId];
        if (rawPlantDt <= 0) {
          idx += 1;
          visited += 1;
          continue;
        }
        const plantDt =
          rawPlantDt > MAX_PLANT_STEP_DT ? MAX_PLANT_STEP_DT : rawPlantDt;
        slotLastSimTime[slotId] = nowSimTime;

        const cellIdx = plant.cellIndex;

        if (plant.stage === 'dead') {
          plant.ageSeconds += plantDt;
          plant.decayProgress = Math.min(
            1,
            plant.decayProgress + plantDt * INV_DECAY_DURATION,
          );
          if (plant.decayProgress >= 1) {
            this.deposit(plant.x, plant.z, 0.12);
            this.deactivatePlant(slotId);
            // Swap-remove moved the last active slot into `idx`; re-evaluate `idx`.
            visited += 1;
            continue;
          }
          idx += 1;
          visited += 1;
          continue;
        }

        plant.ageSeconds += plantDt;

        // Evaluate local moisture suitability scaled by seasonal multiplier.
        const localMoisture = clamp01(slotBaseMoisture[slotId] * envMoistMult);
        const moistureFactor = computeRangeSuitability(
          localMoisture,
          speciesPrefMoistMin[speciesIdx],
          speciesPrefMoistMax[speciesIdx],
          0.2,
        );

        // Evaluate sunlight attenuated by cell canopy/understory shade.
        const effectiveLight =
          envSunlight * (1 - cellShade[cellIdx] * speciesShadeAtten[speciesIdx]);
        const lightFactor =
          effectiveLight >= speciesLightReq[speciesIdx]
            ? 1
            : Math.max(0.25, effectiveLight * speciesInvLightReq[speciesIdx]);

        // Evaluate local layer density headroom.
        const layerCode = speciesLayerCode[speciesIdx];
        const layerCap = layerCaps[layerCode];
        const layerCount = layerCounts[layerCode][cellIdx];
        const rawHeadroom = (layerCap - layerCount + 1) / (layerCap > 1 ? layerCap : 1);
        const headroom = rawHeadroom < 0.2 ? 0.2 : rawHeadroom > 1 ? 1 : rawHeadroom;

        const cellNutrient = nutrients[cellIdx];

        // Flooding or extreme drought causes gradual health stress; otherwise recover.
        if (envWaterLevel > plant.y + 0.35) {
          plant.health = Math.max(0, plant.health - 0.04 * plantDt);
        } else if (localMoisture < speciesDroughtThreshold[speciesIdx]) {
          plant.health = Math.max(0, plant.health - 0.008 * plantDt);
        } else if (plant.health < 1) {
          plant.health = Math.min(
            1,
            plant.health +
              speciesRecoveryRate[speciesIdx] *
                (1 + cellNutrient * 0.9) *
                moistureFactor *
                envGrowthMult *
                plantDt,
          );
        }

        if (plant.health <= 0) {
          this.transitionStage(plant, speciesList[speciesIdx], 'dead');
          idx += 1;
          visited += 1;
          continue;
        }

        // Advance growth progress.
        const effectiveGrowth =
          speciesGrowthRate[speciesIdx] *
          (1 + cellNutrient * 0.65) *
          moistureFactor *
          lightFactor *
          envGrowthMult *
          headroom;
        plant.growthProgress = clamp01(plant.growthProgress + effectiveGrowth * plantDt);

        // Stage progression.
        if (plant.stage === 'seed') {
          if (plant.growthProgress >= 0.15) {
            this.transitionStage(plant, speciesList[speciesIdx], 'sapling');
          }
        } else if (plant.stage === 'sapling') {
          if (plant.growthProgress >= 0.45) {
            this.transitionStage(plant, speciesList[speciesIdx], 'mature');
          }
        } else if (plant.stage === 'mature') {
          if (
            plant.growthProgress >= 0.88 &&
            plant.ageSeconds >= speciesOldAgeThreshold[speciesIdx]
          ) {
            this.transitionStage(plant, speciesList[speciesIdx], 'old');
          }
        } else if (plant.stage === 'old') {
          if (plant.ageSeconds >= speciesMaxAge[speciesIdx]) {
            this.transitionStage(plant, speciesList[speciesIdx], 'dead');
            idx += 1;
            visited += 1;
            continue;
          }
        }

        // Seed/spore dispersal from mature & old healthy plants.
        if ((plant.stage === 'mature' || plant.stage === 'old') && plant.health > 0.4) {
          plant.seedCooldown -= plantDt;
          if (plant.seedCooldown <= 0) {
            plant.seedCooldown =
              speciesSeedInterval[speciesIdx] * this.simRng.range(0.8, 1.25);

            if (
              dispersalsThisStep < MAX_DISPERSALS_PER_STEP &&
              this.activeCount < this.maxActivePlants &&
              this.freeCount > 0
            ) {
              dispersalsThisStep += 1;
              this.tryDisperseSeed(plant, speciesList[speciesIdx], speciesIdx, env);
            }
          }
        }

        idx += 1;
        visited += 1;
      }

      this.sweepCursor = this.activeCount > 0 ? idx % this.activeCount : 0;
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
    const speciesIdx = this.slotSpeciesIdx[id];
    if (speciesIdx < 0) return 0;
    const nutrition = this.speciesEdibleNutrition[speciesIdx];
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
    if (radius <= 0 || maxResults <= 0 || this.activeCount === 0) {
      return [];
    }

    const minCx = coordToCell(x - radius);
    const maxCx = coordToCell(x + radius);
    const minCz = coordToCell(z - radius);
    const maxCz = coordToCell(z + radius);
    const radiusSq = radius * radius;
    const limit = Math.min(maxResults, this.activeCount);

    if (limit <= TOP_K_SCRATCH_CAPACITY) {
      const topSlots = this.scratchTopSlots;
      const topDistSq = this.scratchTopDistSq;
      const pool = this.pool;
      const slotSpeciesIdx = this.slotSpeciesIdx;
      const speciesEdibleNutrition = this.speciesEdibleNutrition;

      let count = 0;
      let worstDistSq = radiusSq;

      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const rowOffset = cz * GRID_DIM;
        for (let cx = minCx; cx <= maxCx; cx += 1) {
          const list = this.cellPlants[rowOffset + cx];
          for (let i = 0; i < list.length; i += 1) {
            const slotId = list[i];
            const plant = pool[slotId];
            if (
              !plant.active ||
              plant.stage === 'dead' ||
              plant.stage === 'seed' ||
              plant.health <= 0.15
            ) {
              continue;
            }
            const speciesIdx = slotSpeciesIdx[slotId];
            if (speciesIdx < 0 || speciesEdibleNutrition[speciesIdx] <= 0) {
              continue;
            }

            const dx = plant.x - x;
            const dz = plant.z - z;
            const distSq = dx * dx + dz * dz;
            if (distSq > radiusSq) {
              continue;
            }
            if (count === limit && distSq >= worstDistSq) {
              continue;
            }

            let insertPos = count < limit ? count : limit - 1;
            while (insertPos > 0 && distSq < topDistSq[insertPos - 1]) {
              topDistSq[insertPos] = topDistSq[insertPos - 1];
              topSlots[insertPos] = topSlots[insertPos - 1];
              insertPos -= 1;
            }
            topDistSq[insertPos] = distSq;
            topSlots[insertPos] = slotId;
            if (count < limit) {
              count += 1;
            }
            if (count === limit) {
              worstDistSq = topDistSq[limit - 1];
            }
          }
        }
      }

      if (count === 0) {
        return [];
      }
      const results = new Array<PlantRecord>(count);
      for (let i = 0; i < count; i += 1) {
        results[i] = pool[topSlots[i]];
      }
      return results;
    }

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
          if (speciesIdx < 0 || this.speciesEdibleNutrition[speciesIdx] <= 0) {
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
    const count = Math.min(limit, this.scratchCandidates.length);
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
    const searchRadius = agentRadius + this.maxTrunkRadius;
    const minCx = coordToCell(x - searchRadius);
    const maxCx = coordToCell(x + searchRadius);
    const minCz = coordToCell(z - searchRadius);
    const maxCz = coordToCell(z + searchRadius);
    const pool = this.pool;
    const slotSpeciesIdx = this.slotSpeciesIdx;
    const speciesBlocksMovement = this.speciesBlocksMovement;
    const speciesTrunkRadius = this.speciesTrunkRadius;

    for (let cz = minCz; cz <= maxCz; cz += 1) {
      const rowOffset = cz * GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const list = this.cellPlants[rowOffset + cx];
        for (let i = 0; i < list.length; i += 1) {
          const slotId = list[i];
          const speciesIdx = slotSpeciesIdx[slotId];
          if (speciesIdx < 0 || speciesBlocksMovement[speciesIdx] === 0) {
            continue;
          }
          const plant = pool[slotId];
          if (!plant.active || plant.stage === 'seed') {
            continue;
          }
          if (plant.stage === 'dead' && plant.decayProgress > 0.75) {
            continue;
          }

          let trunkScale = 1;
          if (plant.stage === 'sapling') {
            trunkScale = 0.45;
          } else if (plant.stage === 'dead') {
            trunkScale = 0.7;
          }
          const combined = speciesTrunkRadius[speciesIdx] * trunkScale + agentRadius;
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
      this.slotLastSimTime[i] = 0;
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
    this.simTimeSeconds = 0;
    this.sweepCursor = 0;
    this.dirtyShadeCount = 0;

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
    this.layerCaps[0] = this.cellCapCanopy;
    this.layerCaps[1] = this.cellCapUnderstory;
    this.layerCaps[2] = this.cellCapGround;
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

      if (species.blocksMovement) {
        const sdx = tx - this.spawnPoint.x;
        const sdz = tz - this.spawnPoint.z;
        if (sdx * sdx + sdz * sdz < SPAWN_CLEAR_RADIUS_SQ) {
          continue;
        }
      }

      const cellIdx = coordsToCellIndex(tx, tz);
      if (
        this.getCellLayerCount(cellIdx, species.canopyLayer) >=
        this.getLayerCap(species.canopyLayer)
      ) {
        continue;
      }

      if (!this.passesCheapSiteCheck(tx, tz, species)) {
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

      if (species.blocksMovement) {
        const sdx = x - this.spawnPoint.x;
        const sdz = z - this.spawnPoint.z;
        if (sdx * sdx + sdz * sdz < SPAWN_CLEAR_RADIUS_SQ) {
          continue;
        }
      }

      const cellIdx = coordsToCellIndex(x, z);
      if (
        this.getCellLayerCount(cellIdx, species.canopyLayer) >=
        this.getLayerCap(species.canopyLayer)
      ) {
        continue;
      }

      if (!this.passesCheapSiteCheck(x, z, species)) {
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

    if (species.blocksMovement) {
      const sdx = tx - this.spawnPoint.x;
      const sdz = tz - this.spawnPoint.z;
      if (sdx * sdx + sdz * sdz < SPAWN_CLEAR_RADIUS_SQ) {
        return;
      }
    }

    const cellIdx = coordsToCellIndex(tx, tz);
    if (
      this.getCellLayerCount(cellIdx, species.canopyLayer) >= this.getLayerCap(species.canopyLayer)
    ) {
      return;
    }

    if (!this.passesCheapSiteCheck(tx, tz, species)) {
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

  private isInsideExclusionZone(x: number, z: number): boolean {
    const zones = this.exclusionZones;
    for (let i = 0; i < zones.length; i += 1) {
      const zone = zones[i];
      const dx = x - zone.x;
      const dz = z - zone.z;
      if (dx * dx + dz * dz <= zone.radiusSq) {
        return true;
      }
    }
    return false;
  }

  private passesCheapSiteCheck(
    x: number,
    z: number,
    species: FloraSpeciesConfig,
  ): boolean {
    if (this.isInsideExclusionZone(x, z)) {
      return false;
    }

    const vdx = x - this.volcanoSummit.x;
    const vdz = z - this.volcanoSummit.z;
    if (vdx * vdx + vdz * vdz < VOLCANO_CRATER_EXCLUDE_RADIUS_SQ) {
      return false;
    }

    const height = this.terrain.getHeightAt(x, z);
    if (height < this.terrain.getEffectiveWaterLevel() + 0.08) {
      return false;
    }

    const [minElev, maxElev] = species.preferredElevation;
    if (height < minElev - 1.0 || height > maxElev + 2.0) {
      return false;
    }

    return true;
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
    if (this.isInsideExclusionZone(x, z)) {
      return false;
    }
    if (sample.waterDepth > 0 || sample.height < sample.waterLevel + 0.08) {
      return false;
    }
    if (this.terrain.isInRiverChannel(x, z, 1.5)) {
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
    this.slotLastSimTime[slotId] = this.simTimeSeconds;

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
      this.markCellShadeDirty(cellIdx);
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
        this.markCellShadeDirty(cellIdx);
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
    this.slotLastSimTime[slotId] = 0;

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
      this.markCellShadeDirty(plant.cellIndex);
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

  private markCellShadeDirty(cellIdx: number): void {
    if (cellIdx >= 0 && this.cellShadeDirty[cellIdx] === 0) {
      this.cellShadeDirty[cellIdx] = 1;
      this.dirtyShadeQueue[this.dirtyShadeCount] = cellIdx;
      this.dirtyShadeCount += 1;
    }
  }

  private recomputeAllDirtyShade(): void {
    const count = this.dirtyShadeCount;
    if (count === 0) {
      return;
    }
    this.dirtyShadeCount = 0;
    const pool = this.pool;
    const slotSpeciesIdx = this.slotSpeciesIdx;
    const speciesCanopyShade = this.speciesCanopyShade;

    for (let q = 0; q < count; q += 1) {
      const c = this.dirtyShadeQueue[q];
      this.cellShadeDirty[c] = 0;
      const list = this.cellPlants[c];
      let shadeSum = 0;
      for (let i = 0; i < list.length; i += 1) {
        const slotId = list[i];
        const plant = pool[slotId];
        if (!plant.active || plant.stage === 'dead' || plant.stage === 'seed') {
          continue;
        }
        const speciesIdx = slotSpeciesIdx[slotId];
        if (speciesIdx < 0) {
          continue;
        }
        const baseShade = speciesCanopyShade[speciesIdx];
        if (baseShade <= 0) {
          continue;
        }
        const stageFactor = plant.stage === 'sapling' ? 0.45 : 1.0;
        shadeSum += baseShade * stageFactor;
      }
      this.cellShade[c] = shadeSum > 0.85 ? 0.85 : shadeSum;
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
