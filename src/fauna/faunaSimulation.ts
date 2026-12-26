import { type Nest, incubation, parentOf } from './nests';
import { cornerSpeed, settle, steer, wrapAngle } from './steering';
import {
  computeDiurnalDrives,
  computePackIntercept,
  isPackHunterSpecies,
  type HerdDirective,
  type TaggedWaterSpot,
  type WaterSpotKind,
} from './behaviorPlanner';
import { detour } from './detour';
import { activityKey, newMemory, elapse, danger, risk, canProtect, consumeMeat } from './ecology';
import { strideMetres } from './gait';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  FaunaAIState,
  FaunaAgeStage,
  FaunaEnvironmentInput,
  FaunaIntent,
  FaunaRecord,
  FaunaSpeciesConfig,
  FaunaStats,
  FollowTargetPose,
  QualityPresetConfig,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import { getFloraSpecies } from '../flora/speciesRegistry';
import type { TerrainSystem } from '../world/terrain';
import { getFaunaSpeciesForEra } from './faunaRegistry';

const POOL_CAPACITY = 96;
const EDGE_LIMIT = 236;
const VOLCANO_EXCLUDE_RADIUS = 30;
const VOLCANO_MAX_HEIGHT = 36;
const SPAWN_CAMERA_CLEARANCE = 11;
const DECAY_DURATION_SECONDS = 90;
const LOD_THROTTLE_DISTANCE = 140;
const MAX_SUBSTEP_SECONDS = 0.5;
const MIGRATION_CHECK_INTERVAL = 6.0;
const MIGRATION_COOLDOWN_SECONDS = 42.0;

const ALL_AI_STATES: readonly FaunaAIState[] = [
  'wander',
  'graze',
  'drink',
  'hunt',
  'flee',
  'sleep',
  'reproduce',
  'die',
];

const STEER_OFFSETS = [0, 0.45, -0.45, 0.95, -0.95, 1.5, -1.5, 2.2, -2.2, Math.PI];

type WaterSpot = TaggedWaterSpot;

interface FlightSpot {
  x: number;
  z: number;
  groundY: number;
}

/**
 * Autonomous Mesozoic fauna ecosystem simulator backed by a pre-allocated
 * 96-slot record pool. Drives an 8-state behavioral machine with herd/flock
 * dynamics, predator-prey ecology, non-fatal herbivore browsing, flying
 * pterosaur foraging, terrain/water/trunk avoidance, distant AI LOD throttling,
 * and anti-extinction edge migrations.
 *
 * Heading convention: `0` faces `+Z`; forward vector is `(sin(heading), cos(heading))`.
 */
export class FaunaSimulation {
  readonly speciesList: readonly FaunaSpeciesConfig[];

  private readonly terrain: TerrainSystem;
  private readonly flora: FloraSimulation;
  private readonly rng: SeededRandom;
  private readonly herdRng: SeededRandom;

  private readonly speciesById = new Map<string, number>();
  private readonly predatorSets: readonly ReadonlySet<string>[];
  private readonly preySets: readonly ReadonlySet<string>[];
  private readonly pool: FaunaRecord[] = new Array<FaunaRecord>(POOL_CAPACITY);
  private readonly freeStack = new Int32Array(POOL_CAPACITY);
  private freeCount = POOL_CAPACITY;

  private readonly activeIndices = new Int32Array(POOL_CAPACITY);
  private readonly activePos = new Int32Array(POOL_CAPACITY);
  private activeCount = 0;

  private readonly slotGeneration = new Uint32Array(POOL_CAPACITY);
  private readonly slotTargetGen = new Uint32Array(POOL_CAPACITY);
  private readonly slotSpeciesIdx = new Int16Array(POOL_CAPACITY);
  private readonly slotAlertTimer = new Float32Array(POOL_CAPACITY);
  private readonly slotDefenseTimer = new Float32Array(POOL_CAPACITY);
  private readonly slotDefenseCooldown = new Float32Array(POOL_CAPACITY);
  private readonly slotDeterredTargetId = new Int16Array(POOL_CAPACITY);
  private readonly slotDeterredTargetGen = new Uint32Array(POOL_CAPACITY);
  private readonly slotDeterredTimer = new Float32Array(POOL_CAPACITY);
  private readonly slotStalking = new Uint8Array(POOL_CAPACITY);
  private readonly slotPackRole = new Int8Array(POOL_CAPACITY);
  private readonly slotWaterKind: WaterSpotKind[] = new Array<WaterSpotKind>(POOL_CAPACITY).fill('lake');
  private readonly slotTargetScale = new Float32Array(POOL_CAPACITY);
  private readonly slotThermalPhase = new Float32Array(POOL_CAPACITY);
  private readonly slotThermalDir = new Int8Array(POOL_CAPACITY);
  private readonly slotThermalIndex = new Int8Array(POOL_CAPACITY);
  private readonly speciesLivingCounts: Int32Array;
  private readonly speciesActiveCounts: Int32Array;
  private readonly speciesMigrationCooldown: Float32Array;
  private readonly speciesTargetCounts: Int32Array;
  private readonly herdHomes = new Map<number, { x: number; z: number }>();
  private readonly herdDirectives = new Map<number, HerdDirective>();
  private readonly packAimScratch = { x: 0, z: 0 };

  // Precomputed shoreline drinking spots, lake air spots, dry roosting ridges, and thermal updrafts.
  private readonly waterSpots: WaterSpot[] = [];
  private readonly flightWaterSpots: FlightSpot[] = [];
  private readonly roostSpots: FlightSpot[] = [];
  private readonly edgePassSpots: FlightSpot[] = [];
  private readonly thermalSpots: FlightSpot[] = [];

  private readonly lakeX: number;
  private readonly lakeZ: number;
  private readonly lakeRadius: number;
  private readonly volcanoX: number;
  private readonly volcanoZ: number;
  private readonly spawnX: number;
  private readonly spawnZ: number;
  private waterfallPlungeX = 0;
  private waterfallPlungeZ = 0;
  private hasWaterfallPlunge = false;

  private quality: QualityPresetConfig;
  private nextHerdId = 1;
  private tickCount = 0;
  private migrationCheckTimer = 4.0;

  // Cumulative ecological event counters.
  private serial = 0;
  private elapsed = 0;
  private fish = 12;
  private readonly routes = new Map<
    number,
    { x: number; z: number; remaining: number; seconds: number; path: ReturnType<typeof detour> }
  >();
  readonly events: { time: number; species: string; kind: string; serial: number }[] = [];
  private note(record: FaunaRecord, kind: string) {
    this.events.unshift({
      time: this.elapsed,
      species: record.speciesId,
      kind,
      serial: record.mind.serial,
    });
    if (this.events.length > 32) this.events.pop();
  }

  readonly nests: Nest[] = [];
  private births = 0;
  private deaths = 0;
  private migrations = 0;
  private huntsCompleted = 0;
  private grazesCompleted = 0;
  private drinksCompleted = 0;
  private fleesTriggered = 0;
  private packHuntsCoordinated = 0;
  private herdMigrationsStarted = 0;
  private stormSheltersTaken = 0;
  private hazardEvacuations = 0;
  private readonly drinksBySource: Record<WaterSpotKind, number> = {
    lake: 0,
    river: 0,
    waterfall: 0,
  };

  constructor(
    terrain: TerrainSystem,
    flora: FloraSimulation,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.terrain = terrain;
    this.flora = flora;
    this.quality = quality;
    this.speciesList = getFaunaSpeciesForEra(era);

    this.speciesLivingCounts = new Int32Array(this.speciesList.length);
    this.speciesActiveCounts = new Int32Array(this.speciesList.length);
    this.speciesMigrationCooldown = new Float32Array(this.speciesList.length);
    this.speciesTargetCounts = new Int32Array(this.speciesList.length);

    for (let i = 0; i < this.speciesList.length; i += 1) {
      this.speciesById.set(this.speciesList[i].id, i);
    }
    this.predatorSets = this.speciesList.map((species) => new Set(species.predatorSpeciesIds));
    this.preySets = this.speciesList.map((species) => new Set(species.preySpeciesIds));

    this.rng = new SeededRandom(seed).fork('fauna-sim');
    this.herdRng = new SeededRandom(seed).fork('fauna-herds');

    const lakeInfo = terrain.getLakeInfo();
    this.lakeX = lakeInfo.center.x;
    this.lakeZ = lakeInfo.center.y;
    this.lakeRadius = lakeInfo.radius;

    const summit = terrain.getVolcanoSummit();
    this.volcanoX = summit.x;
    this.volcanoZ = summit.z;

    const spawn = terrain.getRecommendedSpawnPoint();
    this.spawnX = spawn.x;
    this.spawnZ = spawn.z;

    for (let i = 0; i < POOL_CAPACITY; i += 1) {
      this.pool[i] = createEmptyRecord(i);
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
      this.activePos[i] = -1;
      this.slotSpeciesIdx[i] = -1;
      this.slotDeterredTargetId[i] = -1;
      this.slotTargetScale[i] = 1;
      this.slotThermalDir[i] = 1;
    }

    this.precomputeNavigationSpots();
    this.updateQualityTargets(quality);
    this.seedInitialFauna();
  }

  /**
   * Advances all active fauna by `dt` simulated seconds (internally subdivided
   * into stable steps of at most 0.5s).
   */
  step(dt: number, env: FaunaEnvironmentInput): void {
    if (dt <= 0 || !Number.isFinite(dt)) {
      return;
    }

    let remaining = Math.min(dt, 30);
    while (remaining > 0) {
      const subDt = remaining > MAX_SUBSTEP_SECONDS ? MAX_SUBSTEP_SECONDS : remaining;
      remaining -= subDt;
      this.stepFixed(subDt, env);
    }
  }

  /**
   * Returns the pre-allocated pool of 96 fauna records (active and inactive slots).
   */
  getPool(): readonly FaunaRecord[] {
    return this.pool;
  }

  /**
   * Returns the fixed capacity of the fauna record pool (96).
   */
  getPoolCapacity(): number {
    return POOL_CAPACITY;
  }

  /**
   * Returns the current slot generation counter for a pool index (0 if out of range).
   */
  getSlotGeneration(id: number): number {
    if (id < 0 || id >= POOL_CAPACITY) {
      return 0;
    }
    return this.slotGeneration[id];
  }

  /**
   * Looks up a single active fauna record by slot id, optionally verifying
   * that the slot's generation matches `expectedGeneration`.
   */
  getAnimalById(id: number, expectedGeneration?: number): FaunaRecord | undefined {
    if (id < 0 || id >= POOL_CAPACITY) {
      return undefined;
    }
    const record = this.pool[id];
    if (!record.active) {
      return undefined;
    }
    if (expectedGeneration !== undefined && this.slotGeneration[id] !== expectedGeneration) {
      return undefined;
    }
    return record;
  }

  /**
   * Returns a lightweight camera-follow snapshot for the requested animal id,
   * or null if the slot is invalid, inactive, or recycled to a new generation.
   */
  getFollowTargetPose(id: number, expectedGeneration?: number): FollowTargetPose | null {
    const record = this.getAnimalById(id, expectedGeneration);
    if (record === undefined) {
      return null;
    }
    const speciesIdx = this.slotSpeciesIdx[id];
    const species = speciesIdx >= 0 ? this.speciesList[speciesIdx] : undefined;
    if (species === undefined) {
      return null;
    }

    return {
      id: record.id,
      generation: record.generation,
      activityKey: activityKey(record),
      stress: record.mind.stress,
      speciesId: record.speciesId,
      x: record.x,
      y: record.y,
      z: record.z,
      heading: record.heading,
      bodyHeightM: species.bodyHeightM * record.scale,
      bodyLengthM: species.bodyLengthM * record.scale,
      state: record.state,
      ageStage: record.ageStage,
      hunger: record.hunger,
      thirst: record.thirst,
      energy: record.energy,
      health: record.health,
    };
  }

  /**
   * Finds the nearest living (non-dying) animal to world `(x, z)`, optionally
   * restricted to a species id and excluding a specific animal id.
   */
  getNearestLivingAnimalId(
    x: number,
    z: number,
    preferredSpeciesId?: string,
    excludeId?: number,
  ): number | null {
    let bestId: number | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < this.activeCount; i += 1) {
      const id = this.activeIndices[i];
      if (id === excludeId) {
        continue;
      }
      const record = this.pool[id];
      if (!record.active || record.state === 'die') {
        continue;
      }
      if (preferredSpeciesId !== undefined && record.speciesId !== preferredSpeciesId) {
        continue;
      }
      const dx = record.x - x;
      const dz = record.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestId = id;
      }
    }

    return bestId;
  }

  /**
   * Returns active animal ids sorted ascending for deterministic target cycling.
   */
  getOrderedActiveIds(): number[] {
    const ids = new Array<number>(this.activeCount);
    for (let i = 0; i < this.activeCount; i += 1) {
      ids[i] = this.activeIndices[i];
    }
    ids.sort((a, b) => a - b);
    return ids;
  }

  /**
   * Returns a snapshot of population counts and cumulative ecological metrics.
   */
  getStats(): FaunaStats {
    const bySpecies: Record<string, number> = {};
    for (let i = 0; i < this.speciesList.length; i += 1) {
      bySpecies[this.speciesList[i].id] = 0;
    }

    const byState: Record<FaunaAIState, number> = {
      wander: 0,
      graze: 0,
      drink: 0,
      hunt: 0,
      flee: 0,
      sleep: 0,
      reproduce: 0,
      die: 0,
    };

    for (let i = 0; i < this.activeCount; i += 1) {
      const record = this.pool[this.activeIndices[i]];
      if (!record.active) {
        continue;
      }
      if (record.state !== 'die') {
        bySpecies[record.speciesId] = (bySpecies[record.speciesId] ?? 0) + 1;
      }
      byState[record.state] += 1;
    }

    // Ensure every state key exists and totalActive reflects all active slots.
    for (let i = 0; i < ALL_AI_STATES.length; i += 1) {
      const s = ALL_AI_STATES[i];
      if (byState[s] === undefined) {
        byState[s] = 0;
      }
    }

    return {
      totalActive: this.activeCount,
      bySpecies,
      byState,
      births: this.births,
      deaths: this.deaths,
      migrations: this.migrations,
      huntsCompleted: this.huntsCompleted,
      grazesCompleted: this.grazesCompleted,
      drinksCompleted: this.drinksCompleted,
      fleesTriggered: this.fleesTriggered,
    };
  }

  /**
   * Returns detailed advanced-AI telemetry (drinking by landmark source,
   * coordinated pack hunts, herd migrations, storm sheltering, and hazard evacuations).
   */
  getBehaviorMetrics(): {
    drinksBySource: Record<WaterSpotKind, number>;
    waterSpotCounts: Record<WaterSpotKind, number>;
    packHuntsCoordinated: number;
    herdMigrationsStarted: number;
    stormSheltersTaken: number;
    hazardEvacuations: number;
  } {
    const waterSpotCounts: Record<WaterSpotKind, number> = {
      lake: 0,
      river: 0,
      waterfall: 0,
    };
    for (let i = 0; i < this.waterSpots.length; i += 1) {
      waterSpotCounts[this.waterSpots[i].kind] += 1;
    }
    return {
      drinksBySource: { ...this.drinksBySource },
      waterSpotCounts,
      packHuntsCoordinated: this.packHuntsCoordinated,
      herdMigrationsStarted: this.herdMigrationsStarted,
      stormSheltersTaken: this.stormSheltersTaken,
      hazardEvacuations: this.hazardEvacuations,
    };
  }

  /**
   * Adjusts target population ceilings when quality preset changes without
   * resetting existing animal histories or positions.
   */
  applyQuality(quality: QualityPresetConfig): void {
    this.quality = quality;
    this.updateQualityTargets(quality);

    // Gently reduce excess population above new target, never below minPopulation.
    for (let sIdx = 0; sIdx < this.speciesList.length; sIdx += 1) {
      const species = this.speciesList[sIdx];
      const cap = Math.max(species.minPopulation, this.speciesTargetCounts[sIdx]);
      while (this.speciesLivingCounts[sIdx] > cap) {
        let removed = false;
        for (let i = this.activeCount - 1; i >= 0; i -= 1) {
          const slotId = this.activeIndices[i];
          const record = this.pool[slotId];
          if (
            this.slotSpeciesIdx[slotId] === sIdx &&
            record.state !== 'die' &&
            record.ageStage === 'elder'
          ) {
            this.deactivateAnimal(slotId);
            removed = true;
            break;
          }
        }
        if (!removed) {
          for (let i = this.activeCount - 1; i >= 0; i -= 1) {
            const slotId = this.activeIndices[i];
            if (this.slotSpeciesIdx[slotId] === sIdx && this.pool[slotId].state !== 'die') {
              this.deactivateAnimal(slotId);
              removed = true;
              break;
            }
          }
        }
        if (!removed) {
          break;
        }
      }
    }
  }

  /**
   * Releases all active fauna records and cached navigation arrays.
   */
  dispose(): void {
    for (let i = 0; i < POOL_CAPACITY; i += 1) {
      const record = this.pool[i];
      record.active = false;
      record.targetAnimalId = -1;
      record.targetAnimalGen = 0;
      this.activePos[i] = -1;
      this.slotTargetGen[i] = 0;
      this.slotSpeciesIdx[i] = -1;
      this.slotAlertTimer[i] = 0;
      this.slotDefenseTimer[i] = 0;
      this.slotDefenseCooldown[i] = 0;
      this.slotDeterredTargetId[i] = -1;
      this.slotDeterredTargetGen[i] = 0;
      this.slotDeterredTimer[i] = 0;
      this.slotStalking[i] = 0;
      this.slotPackRole[i] = 0;
      this.slotWaterKind[i] = 'lake';
      this.slotTargetScale[i] = 1;
      this.slotThermalPhase[i] = 0;
      this.slotThermalDir[i] = 1;
      this.slotThermalIndex[i] = 0;
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
    }
    this.freeCount = POOL_CAPACITY;
    this.activeCount = 0;
    this.speciesLivingCounts.fill(0);
    this.speciesActiveCounts.fill(0);
    this.speciesMigrationCooldown.fill(0);
    this.nests.length=0;
    this.herdHomes.clear();
    this.herdDirectives.clear();
  }

  private stepFixed(dt: number, env: FaunaEnvironmentInput): void {
    this.tickCount += 1;
    this.elapsed += dt;
    this.advanceNests(dt, env);
    this.fish = Math.min(12, this.fish + dt * 0.045 * (1 + env.rainIntensity));

    // Decay per-species migration cooldowns.
    for (let s = 0; s < this.speciesList.length; s += 1) {
      if (this.speciesMigrationCooldown[s] > 0) {
        this.speciesMigrationCooldown[s] = Math.max(0, this.speciesMigrationCooldown[s] - dt);
      }
    }

    // Advance shared herd diurnal & seasonal migration directives.
    this.updateHerdDirectives(dt, env);

    // Effective perception scale based on fog and daylight.
    const fogFactor = 1 / Math.max(0.85, Math.min(2.4, env.fogMultiplier));
    const lightFactor = 0.55 + 0.45 * clamp01(env.sunlightLevel);
    const sightScale = Math.max(0.35, fogFactor * lightFactor);
    const rainSlow = 1 - clamp01(env.rainIntensity) * 0.12;
    const isNight = env.dayPhase === 'night';

    let i = 0;
    while (i < this.activeCount) {
      const slotId = this.activeIndices[i];
      const record = this.pool[slotId];
      const speciesIdx = this.slotSpeciesIdx[slotId];

      if (!record.active || speciesIdx < 0) {
        i += 1;
        continue;
      }

      const species = this.speciesList[speciesIdx];

      // Handle terminal decaying state.
      if (record.state === 'die') {
        record.ageSeconds += dt;
        record.decayProgress += dt / DECAY_DURATION_SECONDS;
        record.vx = 0;
        record.vz = 0;
        record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
        if (species.locomotion === 'flying') {
          const groundY = this.terrain.getHeightAt(record.x, record.z);
          record.y = Math.max(groundY + 0.05, record.y - dt * 6.5);
          record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 3));
        } else {
          record.y = this.terrain.getHeightAt(record.x, record.z);
          record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 4));
        }

        if (record.decayProgress >= 1) {
          this.flora.deposit(record.x, record.z, 0.18 + record.mind.meat * 0.32);
          this.note(record, 'decay');
          this.deactivateAnimal(slotId);
          // Swap-remove moved the last active slot into `i`; re-evaluate `i`.
          continue;
        }
        i += 1;
        continue;
      }

      elapse(record.mind, dt, record.state === 'sleep');
      record.mind.guarding = false;
      // Tick cooldowns and alerts.
      if (record.reproCooldown > 0) {
        record.reproCooldown = Math.max(0, record.reproCooldown - dt);
      }
      if (record.satiatedCooldown > 0) {
        record.satiatedCooldown = Math.max(0, record.satiatedCooldown - dt);
      }
      if (this.slotAlertTimer[slotId] > 0) {
        this.slotAlertTimer[slotId] = Math.max(0, this.slotAlertTimer[slotId] - dt);
      }
      if (this.slotDefenseTimer[slotId] > 0) {
        this.slotDefenseTimer[slotId] = Math.max(0, this.slotDefenseTimer[slotId] - dt);
      }
      if (this.slotDefenseCooldown[slotId] > 0) {
        this.slotDefenseCooldown[slotId] = Math.max(0, this.slotDefenseCooldown[slotId] - dt);
      }
      if (this.slotDeterredTimer[slotId] > 0) {
        this.slotDeterredTimer[slotId] = Math.max(0, this.slotDeterredTimer[slotId] - dt);
        if (this.slotDeterredTimer[slotId] === 0) {
          this.slotDeterredTargetId[slotId] = -1;
          this.slotDeterredTargetGen[slotId] = 0;
        }
      }

      // Advance age and life stage transitions.
      record.ageSeconds += dt;
      this.updateAgeStage(record, species, dt);
      if (record.ageSeconds >= species.lifespanSeconds) {
        this.transitionToDie(record, speciesIdx, 'age');
        i += 1;
        continue;
      }

      // Advance metabolic needs (stalking predators and standing defenders conserve energy).
      const isDefending = record.state === 'flee' && this.slotDefenseTimer[slotId] > 0;
      const isStalking = record.state === 'hunt' && this.slotStalking[slotId] === 1;
      const sleepMult = record.state === 'sleep' ? 0.35 : 1.0;
      const runMult = isDefending
        ? 1.0
        : isStalking
          ? 1.05
          : record.state === 'flee' || record.state === 'hunt'
            ? 1.55
            : 1.0;
      const thirstMult = Math.max(0.65, env.thirstRateMultiplier);
      record.hunger = clamp01(record.hunger + species.hungerRatePerSec * sleepMult * runMult * dt);
      record.thirst = clamp01(
        record.thirst + species.thirstRatePerSec * sleepMult * thirstMult * dt,
      );

      if (record.state === 'sleep') {
        record.energy = clamp01(record.energy + 0.045 * dt);
      } else {
        const energyMult = isDefending
          ? 0.7
          : isStalking
            ? 0.85
            : record.state === 'flee' || record.state === 'hunt'
              ? 2.2
              : record.state === 'graze' || record.state === 'drink'
                ? 0.5
                : 1.0;
        record.energy = clamp01(
          record.energy -
            species.energyDrainPerSec * energyMult * (1 + 0.32 * record.mind.stress) * dt,
        );
      }

      // Health recovery or starvation/dehydration decline.
      if (record.hunger >= 0.98 || record.thirst >= 0.98) {
        record.health = Math.max(0, record.health - 0.012 * dt);
      } else if (record.hunger < 0.72 && record.thirst < 0.72 && record.health < 1) {
        record.health = Math.min(1, record.health + 0.008 * dt);
      }

      if (record.health <= 0) {
        this.transitionToDie(
          record,
          speciesIdx,
          record.thirst >= 0.98 ? 'dehydration' : 'starvation',
        );
        i += 1;
        continue;
      }

      // Distant AI LOD throttling for expensive perception/search queries.
      let allowHeavyQuery = true;
      if (env.cameraX !== undefined && env.cameraZ !== undefined) {
        const camDistSq =
          (record.x - env.cameraX) * (record.x - env.cameraX) +
          (record.z - env.cameraZ) * (record.z - env.cameraZ);
        if (camDistSq > LOD_THROTTLE_DISTANCE * LOD_THROTTLE_DISTANCE) {
          allowHeavyQuery = (this.tickCount + record.id) % 3 === 0;
        }
      }

      // Check active disaster hazards: flee outer radius, take non-violent damage in lethal core.
      if (env.hazards !== undefined && env.hazards.length > 0) {
        let hazardLethalDps = 0;
        let threatHazardX = 0;
        let threatHazardZ = 0;
        let threatScore = -1;

        for (let h = 0; h < env.hazards.length; h += 1) {
          const hazard = env.hazards[h];
          const hx = record.x - hazard.x;
          const hz = record.z - hazard.z;
          const distSq = hx * hx + hz * hz;

          if (hazard.lethalRadius > 0 && distSq <= hazard.lethalRadius * hazard.lethalRadius) {
            const dps = 0.65 * Math.max(0.25, hazard.intensity);
            if (dps > hazardLethalDps) {
              hazardLethalDps = dps;
            }
          }

          if (hazard.radius > 0 && distSq <= hazard.radius * hazard.radius) {
            const dist = Math.sqrt(distSq);
            const score = 1 - dist / hazard.radius + Math.max(0, hazard.intensity);
            if (score > threatScore) {
              threatScore = score;
              threatHazardX = hazard.x;
              threatHazardZ = hazard.z;
            }
          }
        }

        if (hazardLethalDps > 0) {
          record.health = Math.max(0, record.health - hazardLethalDps * dt);
          if (record.health <= 0) {
            this.transitionToDie(record, speciesIdx, 'hazard');
            i += 1;
            continue;
          }
        }

        if (threatScore >= 0) {
          this.enterHazardFlee(record, threatHazardX, threatHazardZ, species);
          this.alertHerdToHazard(record, threatHazardX, threatHazardZ);
        }
      }

      // Check predator threats (skipped while already fleeing or with no predators).
      if (allowHeavyQuery && species.predatorSpeciesIds.length > 0 && record.state !== 'flee') {
        const threat = this.findNearestPredator(record, species, speciesIdx, sightScale);
        if (threat !== null) {
          const threatDist = Math.hypot(threat.x - record.x, threat.z - record.z);
          if (
            isDefensiveHerbivore(record) &&
            threatDist < 14 &&
            this.slotDefenseCooldown[slotId] <= 0
          ) {
            this.enterDefensiveStand(record, threat);
          } else {
            this.enterFlee(record, threat, species);
          }
          this.alertHerdMembers(record, threat);
          this.note(record, 'alarm');
        }
      }

      // Run state machine update.
      record.stateTimer -= dt;
      const lastHeading = record.heading;
      const lastX = record.x;
      const lastZ = record.z;
      if (species.locomotion === 'flying') {
        this.updateFlyingAnimal(
          record,
          species,
          speciesIdx,
          dt,
          env,
          sightScale,
          rainSlow,
          isNight,
          allowHeavyQuery,
        );
      } else {
        this.updateTerrestrialAnimal(
          record,
          species,
          speciesIdx,
          dt,
          env,
          sightScale,
          rainSlow,
          isNight,
          allowHeavyQuery,
        );
      }

      if (record.heading === lastHeading) settle(record, dt);
      if (species.locomotion !== 'flying') {
        const stride = strideMetres(
          species.id,
          species.bodyHeightM,
          species.locomotion === 'biped',
        );
        const distance = Math.hypot(record.x - lastX, record.z - lastZ);
        record.stridePhase =
          (record.stridePhase + distance / Math.max(0.01, stride * record.scale)) % 1;
      }
      // Advance animation stride/wing cycle phase proportional to ground speed.
      const speed = Math.hypot(record.vx, record.vz);
      const strideRate =
        species.locomotion === 'flying'
          ? record.state === 'sleep' && speed < 0.5
            ? 0.4
            : 4.2 + speed * 0.12
          : record.state === 'sleep'
            ? 0.35
            : 1.0 + speed * (1.15 / Math.max(0.7, species.bodyLengthM * 0.25));
      record.animPhase = (record.animPhase + dt * strideRate) % (Math.PI * 200);

      i += 1;
    }

    // Periodic anti-extinction migration check.
    this.migrationCheckTimer -= dt;
    if (this.migrationCheckTimer <= 0) {
      this.migrationCheckTimer = MIGRATION_CHECK_INTERVAL;
      this.checkMigrations(env.waterLevel);
    }
  }

  private updateTerrestrialAnimal(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    dt: number,
    env: FaunaEnvironmentInput,
    sightScale: number,
    rainSlow: number,
    isNight: boolean,
    allowHeavyQuery: boolean,
  ): void {
    const isCarnivore = species.diet === 'carnivore';
    const isHerbivore = species.diet === 'herbivore';
    const isPackCarnivore = isSmallPackCarnivore(species.id);

    // Flee state.
    if (record.state === 'flee') {
      const threat = this.getTargetAnimal(record);
      if (record.targetAnimalId >= 0 && threat === undefined) {
        this.clearTargetAnimal(record);
      }
      let fleeX = record.targetX;
      let fleeZ = record.targetZ;
      let safe = record.stateTimer <= 0;

      if (threat !== undefined && threat.state !== 'die') {
        const dx = record.x - threat.x;
        const dz = record.z - threat.z;
        const dist = Math.hypot(dx, dz);

        // A healthy herd adult attempts to stand between a nearby calf and the threat.
        if (
          isHerbivore &&
          species.socialMode === 'herd' &&
          record.ageStage === 'adult' &&
          dist < 24 &&
          !safe
        ) {
          let calf: FaunaRecord | undefined;
          for (let ci = 0; ci < this.activeCount; ci += 1) {
            const child = this.pool[this.activeIndices[ci]];
            if (child.active && child.state !== 'die' && canProtect(record, child)) {
              calf = child;
              break;
            }
          }
          if (calf) {
            const span = Math.hypot(threat.x - calf.x, threat.z - calf.z) || 1;
            const f = Math.min(0.6, (species.bodyRadiusM * 2 + 2) / span);
            const tx = lerp(calf.x, threat.x, f),
              tz = lerp(calf.z, threat.z, f);
            record.mind.guarding = true;
            if (Math.hypot(tx - record.x, tz - record.z) > 1.6) {
              this.moveTerrestrialToward(
                record,
                species,
                tx,
                tz,
                species.runSpeedMps * 0.82 * rainSlow,
                dt,
                env.waterLevel,
              );
            } else {
              record.vx = record.vz = 0;
              steer(record, Math.atan2(-dx, -dz), species.turnSpeedRadps, dt);
            }
            return;
          }
        }

        // Large armored/giant adults hold ground briefly and face close predators.
        if (isDefensiveHerbivore(record)) {
          if (
            this.slotDefenseTimer[record.id] <= 0 &&
            this.slotDefenseCooldown[record.id] <= 0 &&
            dist < 14
          ) {
            this.slotDefenseTimer[record.id] = this.rng.range(3.5, 6.0);
            this.slotDefenseCooldown[record.id] = 14.0;
            record.stateTimer = Math.max(record.stateTimer, 4.5);
          }

          if (this.slotDefenseTimer[record.id] > 0 && dist < 16) {
            const faceHeading = Math.atan2(threat.x - record.x, threat.z - record.z);
            steer(record, faceHeading, species.turnSpeedRadps * 1.25, dt);
            record.vx = 0;
            record.vz = 0;
            record.bank = lerp(record.bank, 0, Math.min(1, dt * 5));
            record.y = this.terrain.getHeightAt(record.x, record.z);
            record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 4));
            return;
          }
        }

        if (dist > species.sightRangeM * 1.15 && record.stateTimer < 4) {
          safe = true;
        } else {
          const inv = dist > 0.01 ? 1 / dist : 0;
          fleeX = record.x + dx * inv * 32;
          fleeZ = record.z + dz * inv * 32;
          record.targetX = fleeX;
          record.targetZ = fleeZ;
        }
      }

      if (safe) {
        this.enterWander(record, species);
        return;
      }

      const fleeSpeed = species.runSpeedMps * rainSlow * (record.energy < 0.12 ? 0.72 : 1.0);
      this.moveTerrestrialToward(record, species, fleeX, fleeZ, fleeSpeed, dt, env.waterLevel);
      return;
    }

    // Sleep state (night bedding, midday shade rest, or storm canopy shelter).
    if (record.state === 'sleep') {
      record.vx = 0;
      record.vz = 0;
      record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
      record.y = this.terrain.getHeightAt(record.x, record.z);

      const shelteringInStorm = record.mind.intent === 'shelter';
      if (shelteringInStorm) {
        if (
          env.rainIntensity < 0.28 ||
          record.thirst > 0.88 ||
          record.hunger > 0.88 ||
          record.stateTimer <= 0
        ) {
          this.enterWander(record, species);
        }
        return;
      }

      // Diurnal herbivores stay peacefully asleep through the night until dawn unless
      // hungry, thirsty, or their rest timer ends; daytime naps end once rested.
      const dawnWake =
        isHerbivore && env.dayPhase === 'dawn' && record.energy >= 0.58;
      const energyWake =
        (!isHerbivore || env.dayPhase !== 'night') && record.energy >= 0.94;
      if (
        dawnWake ||
        energyWake ||
        record.stateTimer <= 0 ||
        record.thirst > 0.88 ||
        record.hunger > 0.9
      ) {
        this.enterWander(record, species);
      }
      return;
    }

    // Parents take turns returning to the nest. Threats and basic needs take priority.
    if (
      record.state === 'wander' &&
      record.energy > 0.31 &&
      record.hunger < 0.58 &&
      record.thirst < 0.57 &&
      !isNight
    ) {
      const nest = this.nests.find((n) => parentOf(record, n));
      if (nest) {
        const shift = Math.floor(nest.progress * 4) % 2;
        const partner = record.mind.serial === nest.first ? nest.second : nest.first;
        const onDuty = (shift === 0 ? nest.first : nest.second) === record.mind.serial;
        if (
          onDuty ||
          !this.pool.some(
            (a) =>
              a.active &&
              a.mind.serial === partner &&
              a.state === 'wander' &&
              a.energy > 0.31 &&
              a.thirst < 0.57 &&
              a.hunger < 0.58,
          )
        ) {
          record.mind.guarding = true;
          const dx = nest.x - record.x,
            dz = nest.z - record.z;
          if (Math.hypot(dx, dz) > species.bodyRadiusM + 2) {
            this.moveTerrestrialToward(
              record,
              species,
              nest.x,
              nest.z,
              species.walkSpeedMps * rainSlow,
              dt,
              env.waterLevel,
            );
          } else {
            record.vx = record.vz = 0;
            record.bank *= Math.exp(-5 * dt);
            steer(record, Math.atan2(dx, dz), species.turnSpeedRadps, dt);
          }
          return;
        }
      }
    }

    // Reproduce state.
    if (record.state === 'reproduce') {
      const mate = this.getTargetAnimal(record);
      if (
        mate === undefined ||
        mate.speciesId !== species.id ||
        mate.reproCooldown > 0 ||
        record.reproCooldown > 0 ||
        mate.ageStage !== 'adult' ||
        mate.state === 'flee' ||
        mate.state === 'die' ||
        this.speciesLivingCounts[speciesIdx] >= this.getSpeciesCap(speciesIdx) ||
        record.stateTimer <= 0
      ) {
        this.enterWander(record, species);
        return;
      }

      const dist = Math.hypot(mate.x - record.x, mate.z - record.z);
      if (dist <= Math.max(4.5, species.bodyRadiusM * 3.0)) {
        this.completeReproduction(record, mate, species, speciesIdx, env.waterLevel);
        this.enterWander(record, species);
      } else {
        this.moveTerrestrialToward(
          record,
          species,
          mate.x,
          mate.z,
          species.walkSpeedMps * 0.95 * rainSlow,
          dt,
          env.waterLevel,
        );
      }
      return;
    }

    // Traveling does not count toward the time spent drinking or eating.
    if (record.state === 'drink' || record.state === 'graze') {
      const drinking = record.state === 'drink';
      const m = record.mind;
      let distance = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      const reach = Math.max(drinking ? 2.4 : 2.8, species.bodyRadiusM * 1.75);
      const plant = this.flora.getPlantById(record.targetPlantId);
      // Stop at the first reachable shoreline, even if another bank was the goal.
      if (
        drinking &&
        distance > reach &&
        record.y < env.waterLevel + 1.4 &&
        record.y >= env.waterLevel
      ) {
        for (let i = 0; i < 8; i++) {
          const angle = record.heading + (i * Math.PI) / 4;
          const x = record.x + Math.sin(angle) * reach,
            z = record.z + Math.cos(angle) * reach;
          if (this.terrain.getHeightAt(x, z) < env.waterLevel) {
            record.targetX = x;
            record.targetZ = z;
            distance = reach;
            break;
          }
        }
      }
      const atWater = drinking && record.y < env.waterLevel;
      const invalid = drinking
        ? !atWater && this.terrain.getHeightAt(record.targetX, record.targetZ) > env.waterLevel
        : isHerbivore &&
          (!plant ||
            plant.stage === 'dead' ||
            plant.y < env.waterLevel - 0.12 ||
            plant.x !== record.targetX ||
            plant.z !== record.targetZ);
      if (
        invalid ||
        record.stateTimer <= 0 ||
        (!drinking && record.thirst > 0.94 && record.hunger < 0.89)
      ) {
        m.avoid = { x: record.targetX, z: record.targetZ, ttl: 48 };
        if (drinking) m.water = null;
        this.enterWander(record, species);
        return;
      }
      if (!atWater && distance > reach) {
        m.feeding = 0;
        const next = this.resourceWaypoint(record, species, env.waterLevel, dt);
        this.moveTerrestrialToward(
          record,
          species,
          next.x,
          next.z,
          species.walkSpeedMps * rainSlow,
          dt,
          env.waterLevel,
        );
        return;
      }
      record.vx = record.vz = 0;
      record.y = this.terrain.getHeightAt(record.x, record.z);
      steer(
        record,
        Math.atan2(record.targetX - record.x, record.targetZ - record.z),
        species.turnSpeedRadps,
        dt,
      );
      m.feeding += dt;
      if (m.feeding < (drinking ? 2.6 : 3.2)) return;
      if (drinking) {
        m.water = {
          x: atWater ? record.x : record.targetX,
          z: atWater ? record.z : record.targetZ,
          ttl: 650,
        };
        record.thirst = 0;
        this.drinksCompleted++;
        this.drinksBySource[this.slotWaterKind[record.id]] += 1;
        this.note(record, this.slotWaterKind[record.id] === 'waterfall' ? 'waterfallDrink' : 'drink');
      } else {
        const meal = isPackCarnivore
          ? this.flora.forageAt(record.x, record.z)
          : this.flora.browse(record.targetPlantId);
        if (meal <= 0.01) {
          this.enterWander(record, species);
          return;
        }
        record.hunger = Math.max(0, record.hunger - meal);
        m.food = { x: record.targetX, z: record.targetZ, ttl: 320 };
        this.grazesCompleted++;
        this.note(record, 'graze');
      }
      record.energy = clamp01(record.energy + 0.06);
      this.enterWander(record, species);
      return;
    }

    // Hunt state (carnivores chasing prey or approaching a carcass).
    if (record.state === 'hunt') {
      const target = this.getTargetAnimal(record);
      const targetSpeciesIdx = target !== undefined ? this.slotSpeciesIdx[target.id] : -1;
      const targetSpecies =
        targetSpeciesIdx >= 0 ? this.speciesList[targetSpeciesIdx] : undefined;
      if (
        target === undefined ||
        targetSpecies === undefined ||
        (species.locomotion !== 'flying' && targetSpecies.locomotion === 'flying') ||
        record.stateTimer <= 0
      ) {
        if (isPackCarnivore && allowHeavyQuery) {
          this.enterForage(record, species);
        } else {
          this.enterWander(record, species);
        }
        return;
      }

      const targetRadius = targetSpecies.bodyRadiusM;
      const dist = Math.hypot(target.x - record.x, target.z - record.z);

      // A dependent calf near a fit guardian is a less attractive target.
      if (
        target.state !== 'die' &&
        target.ageStage === 'juvenile' &&
        dist < 13 &&
        record.hunger < 0.84 &&
        this.hasActiveGuardian(target)
      ) {
        this.slotDeterredTargetId[record.id] = target.id;
        this.slotDeterredTargetGen[record.id] = target.generation;
        this.slotDeterredTimer[record.id] = 20;
        this.enterWander(record, species);
        this.note(record, 'repelled');
        return;
      }
      // Scavenge an already-dying carcass (non-violent).
      if (target.state === 'die') {
        this.slotStalking[record.id] = 0;
        if (target.mind.meat < 0.01 || target.decayProgress >= 0.72) {
          this.enterWander(record, species);
          return;
        }
        if (dist <= species.bodyRadiusM + targetRadius + 1.8) {
          record.hunger -= consumeMeat(target.mind, record.hunger);
          this.note(record, 'scavenge');
          record.energy = clamp01(record.energy + 0.14);
          record.satiatedCooldown = record.hunger > 0.3 ? 8 : this.rng.range(55, 90);
          this.enterWander(record, species);
        } else {
          this.moveTerrestrialToward(
            record,
            species,
            target.x,
            target.z,
            species.walkSpeedMps * 1.15 * rainSlow,
            dt,
            env.waterLevel,
          );
        }
        return;
      }

      // Live pursuit takedown.
      if (
        dist <= species.bodyRadiusM + targetRadius + 1.45 &&
        !(this.slotDefenseTimer[target.id] > 0 && record.hunger < 0.78)
      ) {
        this.slotStalking[record.id] = 0;
        this.slotPackRole[record.id] = 0;
        this.transitionToDie(target, targetSpeciesIdx, 'predation');
        record.hunger -= consumeMeat(target.mind, record.hunger);
        this.note(record, 'hunt');
        record.energy = clamp01(record.energy - 0.12);
        record.satiatedCooldown = record.hunger > 0.3 ? 8 : this.rng.range(55, 95);
        this.huntsCompleted += 1;
        this.summonPackToCarcass(record, target);
        this.enterWander(record, species);
        return;
      }

      // Give prey a chance to outrun the predator cleanly.
      if (dist > species.sightRangeM * 1.35) {
        this.slotStalking[record.id] = 0;
        this.enterWander(record, species);
        return;
      }

      // Non-desperate predators break off against armored/giant adults holding a defensive stand.
      if (
        isDefensiveHerbivore(target) &&
        dist < 14 &&
        record.hunger < 0.78 &&
        (this.slotDefenseTimer[target.id] > 0 ||
          (target.state === 'flee' &&
            target.targetAnimalId === record.id &&
            target.targetAnimalGen === record.generation &&
            Math.hypot(target.vx, target.vz) < 0.5))
      ) {
        this.slotStalking[record.id] = 0;
        this.slotDeterredTargetId[record.id] = target.id;
        this.slotDeterredTargetGen[record.id] = target.generation;
        this.slotDeterredTimer[record.id] = 18.0;
        const altPrey = this.findNearestPrey(record, species, speciesIdx, sightScale, target.id);
        if (altPrey !== null) {
          this.setTargetAnimal(record, altPrey);
          record.targetX = altPrey.x;
          record.targetZ = altPrey.z;
          record.stateTimer = this.rng.range(16, 26);
        } else {
          const invDist = 1 / Math.max(0.01, dist);
          const backX = clamp(
            record.x - (target.x - record.x) * invDist * 28,
            -EDGE_LIMIT + 12,
            EDGE_LIMIT - 12,
          );
          const backZ = clamp(
            record.z - (target.z - record.z) * invDist * 28,
            -EDGE_LIMIT + 12,
            EDGE_LIMIT - 12,
          );
          this.enterWander(record, species);
          record.targetX = backX;
          record.targetZ = backZ;
          record.stateTimer = this.rng.range(6, 11);
        }
        return;
      }

      // Stalk-to-sprint ambush pacing and coordinated pack flanking intercept.
      const isAmbush = isAmbushPredator(species.id);
      const packRole = this.slotPackRole[record.id] as -1 | 0 | 1;
      const preyFleeingMe =
        target.state === 'flee' &&
        target.targetAnimalId === record.id &&
        target.targetAnimalGen === record.generation;
      const stalking = isAmbush && packRole === 0 && dist > 22 && !preyFleeingMe;
      this.slotStalking[record.id] = stalking ? 1 : 0;

      const chaseSpeed =
        (stalking ? species.walkSpeedMps * 1.15 : species.runSpeedMps) *
        rainSlow *
        (record.energy < 0.16 ? 0.72 : 1.0);

      let aimX = target.x;
      let aimZ = target.z;
      if (packRole !== 0 || isAmbush) {
        computePackIntercept(record, target, packRole, chaseSpeed, EDGE_LIMIT, this.packAimScratch);
        aimX = this.packAimScratch.x;
        aimZ = this.packAimScratch.z;
      }

      this.moveTerrestrialToward(record, species, aimX, aimZ, chaseSpeed, dt, env.waterLevel);
      return;
    }

    if (record.mind.scanning > 0 && record.thirst < 0.78 && record.hunger < 0.8) {
      record.vx = record.vz = 0;
      return;
    }

    const drives = computeDiurnalDrives(species, env);

    // Arriving beneath a tall canopy tree during a storm or hot midday -> settle into sheltered rest.
    if (
      (record.mind.intent === 'seekShelter' || record.mind.intent === 'shadeRest') &&
      Math.hypot(record.targetX - record.x, record.targetZ - record.z) < 5.5
    ) {
      if (record.mind.intent === 'seekShelter' && drives.preferStormShelter) {
        this.stormSheltersTaken += 1;
        this.note(record, 'shelter');
        this.enterSleep(record, false, 'shelter');
        return;
      }
      if (record.mind.intent === 'shadeRest' && drives.preferShadeRest) {
        this.enterSleep(record, false, 'shadeRest');
        return;
      }
    }

    // Immediate storm sheltering response when heavy rain breaks out while wandering.
    if (
      allowHeavyQuery &&
      drives.preferStormShelter &&
      record.mind.intent !== 'seekShelter' &&
      record.hunger < 0.82 &&
      record.thirst < 0.82
    ) {
      const canopy = this.findShelterCanopy(record, species, env.waterLevel);
      if (canopy !== null) {
        if (Math.hypot(canopy.x - record.x, canopy.z - record.z) < 6.0) {
          this.stormSheltersTaken += 1;
          this.note(record, 'shelter');
          this.enterSleep(record, false, 'shelter');
          return;
        }
        record.mind.intent = 'seekShelter';
        record.targetX = canopy.x;
        record.targetZ = canopy.z;
        record.stateTimer = this.travelBudget(record, species);
      }
    }

    // Wander state: evaluate structured diurnal drives and select next purposeful behavior.
    if (allowHeavyQuery && record.stateTimer <= 0) {
      // 1. Storm sheltering if heavy rain persists.
      if (drives.preferStormShelter && record.hunger < 0.82 && record.thirst < 0.82) {
        const canopy = this.findShelterCanopy(record, species, env.waterLevel);
        if (canopy !== null) {
          if (Math.hypot(canopy.x - record.x, canopy.z - record.z) < 6.0) {
            this.stormSheltersTaken += 1;
            this.note(record, 'shelter');
            this.enterSleep(record, false, 'shelter');
            return;
          }
          record.mind.intent = 'seekShelter';
          record.targetX = canopy.x;
          record.targetZ = canopy.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 2. Sleep when tired, bedding down at night, or resting in shade during hot midday.
      const exhausted = record.energy < 0.24 && record.thirst < 0.86 && record.hunger < 0.86;
      const nightRest =
        drives.isNightRestWindow &&
        record.energy <= (isHerbivore ? 1.0 : drives.sleepEnergyMax) &&
        record.hunger < (isCarnivore ? 0.42 : 0.78) &&
        record.thirst < 0.78 &&
        this.rng.chance(drives.sleepChance);
      if (exhausted || nightRest) {
        if (nightRest && species.socialMode === 'herd') {
          const directive = this.herdDirectives.get(record.herdId);
          if (
            directive &&
            Math.hypot(directive.goalX - record.x, directive.goalZ - record.z) > 28 &&
            record.energy > 0.35
          ) {
            record.mind.intent = 'bedDown';
            record.targetX = clamp(
              directive.goalX + this.rng.range(-9, 9),
              -EDGE_LIMIT + 12,
              EDGE_LIMIT - 12,
            );
            record.targetZ = clamp(
              directive.goalZ + this.rng.range(-9, 9),
              -EDGE_LIMIT + 12,
              EDGE_LIMIT - 12,
            );
            record.stateTimer = this.rng.range(8, 15);
            return;
          }
        }
        this.enterSleep(record, isNight, 'none');
        return;
      }

      // 3. Drink when thirsty (lowered at dawn/dusk so herds perform daily water treks to lake/river/waterfall).
      if (
        record.thirst > drives.drinkThreshold &&
        (record.hunger < 0.86 || record.thirst >= record.hunger - 0.04)
      ) {
        const spot = this.findNearestWaterSpot(
          record,
          env.waterLevel,
          species,
          drives.preferWaterfallCool,
        );
        if (spot !== null) {
          record.state = 'drink';
          this.slotWaterKind[record.id] = spot.kind;
          record.mind.intent =
            spot.kind === 'waterfall'
              ? 'waterfallVisit'
              : spot.kind === 'river'
                ? 'riverDrink'
                : env.dayPhase === 'dawn'
                  ? 'morningDrink'
                  : 'none';
          record.targetX = spot.x;
          record.targetZ = spot.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 4. Eat: coordinated pack hunt / ambush / scavenge for carnivores, purposeful grazing for herbivores.
      if (isCarnivore && record.hunger > drives.huntThreshold && record.satiatedCooldown <= 0) {
        if (species.preySpeciesIds.length > 0) {
          const prey = this.findNearestPrey(record, species, speciesIdx, sightScale);
          if (prey !== null) {
            record.state = 'hunt';
            record.mind.intent = 'none';
            this.slotPackRole[record.id] = 0;
            this.setTargetAnimal(record, prey);
            record.targetX = prey.x;
            record.targetZ = prey.z;
            record.stateTimer = this.rng.range(18, 28);
            this.coordinatePackHunt(record, prey, species);
            return;
          }
        }
        // Check for a nearby carcass to scavenge.
        const carcass = this.findNearestCarcass(record, species, species.sightRangeM * 1.25);
        if (carcass !== null) {
          record.state = 'hunt';
          record.mind.intent = 'none';
          this.slotPackRole[record.id] = 0;
          this.setTargetAnimal(record, carcass);
          record.targetX = carcass.x;
          record.targetZ = carcass.z;
          record.stateTimer = this.rng.range(18, 28);
          return;
        }
        // Small pack carnivore foraging fallback (compsognathus, coelophysis) so packs stay balanced when prey is scarce.
        if (isPackCarnivore) {
          this.enterForage(record, species);
          return;
        }
      }

      if (isHerbivore && record.hunger > drives.eatThreshold) {
        const plant = this.findPreferredPlant(record, species);
        if (plant !== null) {
          record.state = 'graze';
          record.mind.intent = 'forage';
          record.targetPlantId = plant.id;
          record.targetX = plant.x;
          record.targetZ = plant.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 5. Midday shade rest under canopy when fed & hydrated during peak sun heat.
      if (
        drives.preferShadeRest &&
        record.hunger < 0.48 &&
        record.thirst < 0.50 &&
        record.energy < drives.sleepEnergyMax &&
        this.rng.chance(drives.sleepChance)
      ) {
        const canopy = this.findShelterCanopy(record, species, env.waterLevel);
        if (canopy !== null) {
          if (Math.hypot(canopy.x - record.x, canopy.z - record.z) < 7.5) {
            this.enterSleep(record, false, 'shadeRest');
            return;
          }
          record.mind.intent = 'shadeRest';
          record.targetX = canopy.x;
          record.targetZ = canopy.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 6. Reproduce when mature, healthy, fed, and below population ceiling.
      if (
        record.ageStage === 'adult' &&
        record.reproCooldown <= 0 &&
        record.hunger < 0.48 &&
        record.thirst < 0.52 &&
        record.energy > 0.42 &&
        record.health > 0.7 &&
        this.speciesLivingCounts[speciesIdx] < this.getSpeciesCap(speciesIdx)
      ) {
        const mate = this.findReproMate(record, species);
        if (mate !== null) {
          record.state = 'reproduce';
          record.mind.intent = 'none';
          this.setTargetAnimal(record, mate);
          record.targetX = mate.x;
          record.targetZ = mate.z;
          record.stateTimer = 26;
          return;
        }
      }

      if (this.rng.chance(0.08 * record.mind.caution + 0.36 * record.mind.stress)) {
        record.mind.scanning = this.rng.range(1.1, 2.6);
      }
      // 7. Purposeful herd migration, seasonal travel, waterfall visit, or predator territory patrol.
      this.pickTerrestrialWanderTarget(record, species, env);
    }

    const travelBoost =
      record.mind.intent === 'seekShelter'
        ? 1.24
        : record.mind.intent === 'seasonalMigrate' || record.mind.intent === 'herdMigrate'
          ? 1.08
          : 1.0;

    this.moveTerrestrialToward(
      record,
      species,
      record.targetX,
      record.targetZ,
      species.walkSpeedMps * travelBoost * rainSlow,
      dt,
      env.waterLevel,
    );
  }

  private updateFlyingAnimal(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    dt: number,
    env: FaunaEnvironmentInput,
    _sightScale: number,
    rainSlow: number,
    isNight: boolean,
    allowHeavyQuery: boolean,
  ): void {
    // Flee state (e.g. escaping an active disaster hazard).
    if (record.state === 'flee') {
      record.mind.roost = null;
      if (record.stateTimer <= 0) {
        this.enterWander(record, species);
        return;
      }
      this.moveFlyingToward(
        record,
        species,
        record.targetX,
        Math.max(env.waterLevel + 18, record.targetY),
        record.targetZ,
        species.runSpeedMps * rainSlow,
        dt,
        env.waterLevel,
      );
      return;
    }

    // Approach a dry roost before descending. A failed approach gives no rest.
    if (record.state === 'wander' && record.mind.roost) {
      const roost = record.mind.roost;
      if (
        record.stateTimer <= 0 ||
        record.thirst > 0.89 ||
        record.hunger > 0.9 ||
        roost.groundY <= env.waterLevel
      ) {
        this.enterWander(record, species);
      } else if (
        Math.hypot(record.x - roost.x, record.z - roost.z) < 5 &&
        record.y < roost.groundY + 5 &&
        this.terrain.getHeightAt(record.x, record.z) > env.waterLevel
      ) {
        const roostIntent: FaunaIntent =
          env.rainIntensity >= 0.48 ? 'shelter' : 'roost';
        if (roostIntent === 'shelter') {
          this.stormSheltersTaken += 1;
          this.note(record, 'shelter');
        }
        record.mind.roost = null;
        this.enterSleep(record, isNight, roostIntent);
      } else {
        this.moveFlyingToward(
          record,
          species,
          roost.x,
          roost.groundY + 1,
          roost.z,
          species.walkSpeedMps * rainSlow,
          dt,
          env.waterLevel,
        );
      }
      return;
    }

    // Sleep (perched on dry ridge or bank).
    if (record.state === 'sleep') {
      const distToRoost = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (distToRoost > 6) {
        if (record.stateTimer <= 0 || record.thirst > 0.89 || record.hunger > 0.9) {
          this.enterWander(record, species);
          return;
        }
        const roostGroundY = this.terrain.getHeightAt(record.targetX, record.targetZ);
        if (roostGroundY <= env.waterLevel) {
          this.enterWander(record, species);
          return;
        }
        this.moveFlyingToward(
          record,
          species,
          record.targetX,
          roostGroundY + 1,
          record.targetZ,
          species.walkSpeedMps * rainSlow,
          dt,
          env.waterLevel,
        );
        return;
      }

      const groundY = this.terrain.getHeightAt(record.x, record.z);
      record.y = lerp(record.y, groundY + 0.08, Math.min(1, dt * 1.5));
      record.vx = 0;
      record.vz = 0;
      record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 3));
      record.bank = lerp(record.bank, 0, Math.min(1, dt * 3));
      if (
        record.stateTimer <= 0 ||
        record.energy >= 0.94 ||
        (env.dayPhase === 'dawn' && env.rainIntensity < 0.35 && record.energy >= 0.55)
      ) {
        this.enterWander(record, species);
      }
      return;
    }

    // Fishing (graze) or drinking: swoop low over lake/river.
    if (record.state === 'graze' || record.state === 'drink') {
      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (dist < 10) {
        record.targetY = env.waterLevel + 1.85;
      } else {
        record.targetY = env.waterLevel + 7.5;
      }
      this.moveFlyingToward(
        record,
        species,
        record.targetX,
        record.targetY,
        record.targetZ,
        species.walkSpeedMps * 0.92 * rainSlow,
        dt,
        env.waterLevel,
      );
      if (record.stateTimer <= 0) {
        this.enterWander(record, species);
        return;
      }
      if (
        Math.hypot(record.targetX - record.x, record.targetZ - record.z) < 5.5 &&
        record.y <= env.waterLevel + 4 &&
        this.terrain.getHeightAt(record.x, record.z) < env.waterLevel
      ) {
        if (record.state === 'graze') {
          if (this.fish < 1) {
            this.enterWander(record, species);
            return;
          }
          this.fish--;
          this.note(record, 'fish');
          record.mind.food = { x: record.x, z: record.z, ttl: 320 };
          record.hunger = Math.max(0, record.hunger - 0.65);
          record.energy = clamp01(record.energy + 0.08);
          this.grazesCompleted += 1;
        } else {
          record.thirst = 0;
          this.note(record, 'drink');
          record.mind.water = { x: record.x, z: record.z, ttl: 650 };
          record.energy = clamp01(record.energy + 0.06);
          this.drinksCompleted += 1;
          this.drinksBySource.lake += 1;
        }
        this.enterWander(record, species);
      }
      return;
    }

    // Reproduce in flock mid-air.
    if (record.state === 'reproduce') {
      const mate = this.getTargetAnimal(record);
      if (
        mate === undefined ||
        mate.speciesId !== species.id ||
        mate.reproCooldown > 0 ||
        record.reproCooldown > 0 ||
        mate.ageStage !== 'adult' ||
        mate.state === 'flee' ||
        mate.state === 'die' ||
        this.speciesLivingCounts[speciesIdx] >= this.getSpeciesCap(speciesIdx) ||
        record.stateTimer <= 0
      ) {
        this.enterWander(record, species);
        return;
      }
      const dist = Math.hypot(mate.x - record.x, mate.z - record.z);
      if (dist < 10) {
        this.completeReproduction(record, mate, species, speciesIdx, env.waterLevel);
        this.enterWander(record, species);
      } else {
        this.moveFlyingToward(
          record,
          species,
          mate.x,
          Math.max(env.waterLevel + 14, mate.y),
          mate.z,
          species.walkSpeedMps * 1.15 * rainSlow,
          dt,
          env.waterLevel,
        );
      }
      return;
    }

    // Wander / soar above the valley with diurnal fishing & storm/night roosting.
    const flightDrives = computeDiurnalDrives(species, env);
    if (allowHeavyQuery && record.stateTimer <= 0) {
      if (
        record.thirst < 0.78 &&
        record.hunger < 0.78 &&
        (flightDrives.preferStormShelter ||
          record.energy < 0.25 ||
          (isNight && record.energy < flightDrives.sleepEnergyMax && this.rng.chance(flightDrives.sleepChance)))
      ) {
        const roost = this.pickRoostSpot();
        if (roost !== null) {
          record.mind.roost = roost;
          record.mind.intent = flightDrives.preferStormShelter ? 'seekShelter' : 'roost';
          record.targetX = roost.x;
          record.targetZ = roost.z;
          record.targetY = roost.groundY + 0.08;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      if (record.thirst > flightDrives.drinkThreshold && this.flightWaterSpots.length > 0) {
        const spot = this.flightBank(record.mind.water, env.waterLevel);
        record.state = 'drink';
        record.mind.intent = env.dayPhase === 'dawn' ? 'morningDrink' : 'none';
        record.targetX = spot.x;
        record.targetZ = spot.z;
        record.targetY = env.waterLevel + 1.85;
        record.stateTimer = this.travelBudget(record, species);
        return;
      }

      if (record.hunger > flightDrives.eatThreshold && this.flightWaterSpots.length > 0) {
        const spot = this.flightBank(record.mind.food, env.waterLevel);
        record.state = 'graze';
        record.mind.intent = 'forage';
        record.targetX = spot.x;
        record.targetZ = spot.z;
        record.targetY = env.waterLevel + 1.9;
        record.stateTimer = this.travelBudget(record, species);
        return;
      }

      if (
        record.ageStage === 'adult' &&
        record.reproCooldown <= 0 &&
        record.hunger < 0.5 &&
        record.thirst < 0.55 &&
        record.energy > 0.45 &&
        this.speciesLivingCounts[speciesIdx] < this.getSpeciesCap(speciesIdx)
      ) {
        const mate = this.findReproMate(record, species);
        if (mate !== null) {
          record.state = 'reproduce';
          record.mind.intent = 'none';
          this.setTargetAnimal(record, mate);
          record.stateTimer = 20;
          return;
        }
      }

      record.mind.intent = 'soar';
      this.pickFlightWanderTarget(record, env.waterLevel);
    }

    // Circle gentle thermal updrafts with smooth climb/glide altitude waves.
    if (this.thermalSpots.length > 0) {
      this.slotThermalPhase[record.id] =
        (this.slotThermalPhase[record.id] + dt * 0.42) % (Math.PI * 2);
      const tIdx =
        ((this.slotThermalIndex[record.id] % this.thermalSpots.length) + this.thermalSpots.length) %
        this.thermalSpots.length;
      const thermal = this.thermalSpots[tIdx];
      const ang = Math.atan2(record.x - thermal.x, record.z - thermal.z);
      const dir = this.slotThermalDir[record.id] >= 0 ? 1 : -1;
      const nextAng = ang + dir * 0.72;
      const orbitRadius = 26 + (record.id % 4) * 5;
      const tx = clamp(
        thermal.x + Math.sin(nextAng) * orbitRadius,
        -EDGE_LIMIT + 18,
        EDGE_LIMIT - 18,
      );
      const tz = clamp(
        thermal.z + Math.cos(nextAng) * orbitRadius,
        -EDGE_LIMIT + 18,
        EDGE_LIMIT - 18,
      );
      const base = Math.max(this.terrain.getHeightAt(tx, tz), env.waterLevel);
      const wave = Math.sin(this.slotThermalPhase[record.id]);
      record.targetX = tx;
      record.targetZ = tz;
      record.targetY = base + 21 + wave * 7.5;
    } else {
      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (dist < 14) {
        this.pickFlightWanderTarget(record, env.waterLevel);
      }
    }

    this.moveFlyingToward(
      record,
      species,
      record.targetX,
      record.targetY,
      record.targetZ,
      species.walkSpeedMps * rainSlow,
      dt,
      env.waterLevel,
    );
  }

  private moveTerrestrialToward(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    targetX: number,
    targetZ: number,
    speed: number,
    dt: number,
    waterLevel: number,
  ): void {
    // Fatigue reduces sustained speed without stranding thirsty animals.
    speed *= 0.68 + 0.32 * Math.min(1, record.energy / 0.28);
    // Base steering vector toward goal.
    let dx = targetX - record.x;
    let dz = targetZ - record.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.01) {
      dx /= dist;
      dz /= dist;
    } else {
      dx = Math.sin(record.heading);
      dz = Math.cos(record.heading);
    }

    // Single zero-allocation pass for separation, boid herd alignment/cohesion, pack coordination, and juvenile protection.
    let sepX = 0;
    let sepZ = 0;
    let alignX = 0;
    let alignZ = 0;
    let cohX = 0;
    let cohZ = 0;
    let mateCount = 0;
    let nearestAdultX = 0;
    let nearestAdultZ = 0;
    let nearestAdultDistSq = 85 * 85;
    let foundAdult = false;

    const sepRadius = Math.max(2.8, species.bodyRadiusM * 2.4);
    const sepRadiusSq = sepRadius * sepRadius;
    const isPackSpecies = isSmallPackCarnivore(species.id);
    const useBoids =
      (species.socialMode === 'herd' || isPackSpecies) &&
      (record.state === 'wander' ||
        record.state === 'flee' ||
        (isPackSpecies && record.state === 'graze'));
    const boidRadiusSq = isPackSpecies ? 36 * 36 : 42 * 42;
    let adultSerial = -1, guardianAlive = false;
    const protectJuvenile =
      record.ageStage === 'juvenile' && (record.state === 'wander' || record.state === 'flee');

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') {
        continue;
      }
      const otherSIdx = this.slotSpeciesIdx[otherId];
      if (otherSIdx < 0 || this.speciesList[otherSIdx].locomotion === 'flying') {
        continue;
      }
      const ox = record.x - other.x;
      const oz = record.z - other.z;
      const dSq = ox * ox + oz * oz;
      if (dSq > 0.001 && dSq < sepRadiusSq) {
        const d = Math.sqrt(dSq);
        const weight = (sepRadius - d) / sepRadius;
        sepX += (ox / d) * weight;
        sepZ += (oz / d) * weight;
      }

      if (other.speciesId === record.speciesId) {
        if (useBoids && dSq < boidRadiusSq && (other.herdId === record.herdId || isPackSpecies)) {
          if (other.state !== 'sleep') {
            alignX += Math.sin(other.heading);
            alignZ += Math.cos(other.heading);
          }
          cohX += other.x;
          cohZ += other.z;
          mateCount += 1;
        }

        if (protectJuvenile && other.ageStage === 'adult') {
          if(other.mind.serial===record.mind.guardian) guardianAlive = true;
          // Stay bonded even when another herd passes closer by.
          const biasSq =
            record.mind.guardian === other.mind.serial
              ? -1
              : other.herdId === record.herdId
                ? dSq * 0.72
                : dSq;
          if (biasSq < nearestAdultDistSq) {
            nearestAdultDistSq = biasSq;
            adultSerial = other.mind.serial;
            nearestAdultX = other.x;
            nearestAdultZ = other.z;
            foundAdult = true;
          }
        }
      }
    }

    // Inward pull if approaching playable valley edges.
    if (Math.abs(record.x) > EDGE_LIMIT - 16 || Math.abs(record.z) > EDGE_LIMIT - 16) {
      const toCenterLen = Math.hypot(record.x, record.z) || 1;
      dx += (-record.x / toCenterLen) * 1.4;
      dz += (-record.z / toCenterLen) * 1.4;
    }

    if (mateCount > 0) {
      const alignLen = Math.hypot(alignX, alignZ);
      const aX = alignLen > 0.01 ? alignX / alignLen : 0;
      const aZ = alignLen > 0.01 ? alignZ / alignLen : 0;

      const avgX = cohX / mateCount - record.x;
      const avgZ = cohZ / mateCount - record.z;
      const cohDist = Math.hypot(avgX, avgZ);
      const cohMinDist = isPackSpecies ? 5.5 : 10.0;
      let cX = 0;
      let cZ = 0;
      if (cohDist > cohMinDist) {
        const cohFactor = Math.min(1, (cohDist - cohMinDist) / 14);
        cX = (avgX / cohDist) * cohFactor;
        cZ = (avgZ / cohDist) * cohFactor;
      }

      if (record.state === 'wander') {
        dx += aX * (isPackSpecies ? 0.48 : 0.55) + cX * (isPackSpecies ? 0.52 : 0.35);
        dz += aZ * (isPackSpecies ? 0.48 : 0.55) + cZ * (isPackSpecies ? 0.52 : 0.35);
      } else if (record.state === 'flee') {
        dx += aX * 0.42 + cX * 0.25;
        dz += aZ * 0.42 + cZ * 0.25;
      } else {
        // Coordinated pack foraging movement.
        dx += aX * 0.24 + cX * 0.38;
        dz += aZ * 0.24 + cZ * 0.38;
      }
    }

    if (protectJuvenile && !foundAdult) record.mind.guardian = -1;
    if (foundAdult) {
      const ax = nearestAdultX - record.x;
      const az = nearestAdultZ - record.z;
      const aDist = Math.hypot(ax, az);
      if (!guardianAlive) record.mind.guardian = aDist < 24 ? adultSerial : -1;
      if (aDist > 6.0) {
        const pull = (record.state === 'flee' ? 0.85 : 1.15) * Math.min(1, (aDist - 6.0) / 12);
        dx += (ax / aDist) * pull;
        dz += (az / aDist) * pull;
      }
    }

    dx += sepX * 0.9;
    dz += sepZ * 0.9;

    const desiredHeading = Math.atan2(dx, dz);
    const allowShallowBank = record.state === 'drink';
    const maxWaterAllowed = allowShallowBank
      ? Math.min(0.4, species.maxWaterDepthM)
      : species.maxWaterDepthM;

    const stepDist = speed * dt;
    const lookAhead = Math.max(stepDist, Math.min(3.5, species.bodyRadiusM * 1.15));
    let hasWalkableDirection = false;
    let chosenHeading = desiredHeading;

    for (let k = 0; k < STEER_OFFSETS.length; k += 1) {
      const testHeading = desiredHeading + STEER_OFFSETS[k];
      const sinH = Math.sin(testHeading);
      const cosH = Math.cos(testHeading);
      const candX = record.x + sinH * stepDist;
      const candZ = record.z + cosH * stepDist;
      const probeX = record.x + sinH * lookAhead;
      const probeZ = record.z + cosH * lookAhead;

      if (
        this.isTerrestrialWalkable(candX, candZ, species, waterLevel, maxWaterAllowed) &&
        (k >= 6 || this.isTerrestrialWalkable(probeX, probeZ, species, waterLevel, maxWaterAllowed))
      ) {
        chosenHeading = testHeading;
        hasWalkableDirection = true;
        break;
      }
    }

    // Smoothly turn toward chosen heading and advance along actual heading (no crab-walking).
    const angleDiff = wrapAngle(chosenHeading - record.heading);
    steer(record, chosenHeading, species.turnSpeedRadps, dt);
    record.bank = lerp(
      record.bank,
      clamp(-record.turnRate * 0.037, -0.08, 0.08),
      1 - Math.exp(-6 * dt),
    );

    if (hasWalkableDirection) {
      const turnSpeedScale = cornerSpeed(angleDiff);
      const forwardStep = stepDist * turnSpeedScale;
      const moveSin = Math.sin(record.heading);
      const moveCos = Math.cos(record.heading);
      const oldX = record.x;
      const oldZ = record.z;
      const actualX = oldX + moveSin * forwardStep;
      const actualZ = oldZ + moveCos * forwardStep;

      if (this.isTerrestrialWalkable(actualX, actualZ, species, waterLevel, maxWaterAllowed)) {
        record.x = actualX;
        record.z = actualZ;
        record.vx = (record.x - oldX) / Math.max(0.001, dt);
        record.vz = (record.z - oldZ) / Math.max(0.001, dt);
      } else {
        const shortStep = forwardStep * 0.4;
        const shortX = oldX + moveSin * shortStep;
        const shortZ = oldZ + moveCos * shortStep;
        if (this.isTerrestrialWalkable(shortX, shortZ, species, waterLevel, maxWaterAllowed)) {
          record.x = shortX;
          record.z = shortZ;
          record.vx = (record.x - oldX) / Math.max(0.001, dt);
          record.vz = (record.z - oldZ) / Math.max(0.001, dt);
        } else {
          // Keep steering in place without a second yaw impulse.
          record.vx = 0;
          record.vz = 0;
        }
      }
    } else {
      // Gentle escape nudge toward valley center if boxed in.
      const toCenterLen = Math.hypot(record.x, record.z) || 1;
      const escX = clamp(
        record.x - (record.x / toCenterLen) * stepDist * 0.5,
        -EDGE_LIMIT,
        EDGE_LIMIT,
      );
      const escZ = clamp(
        record.z - (record.z / toCenterLen) * stepDist * 0.5,
        -EDGE_LIMIT,
        EDGE_LIMIT,
      );
      const escDepth = Math.max(0, waterLevel - this.terrain.getHeightAt(escX, escZ));
      if (escDepth <= Math.max(species.maxWaterDepthM, 0.45)) {
        record.x = escX;
        record.z = escZ;
      }
      record.vx = 0;
      record.vz = 0;
    }

    // Keep feet strictly grounded on terrain surface.
    const groundY = this.terrain.getHeightAt(record.x, record.z);
    record.y = groundY;

    // Subtle body pitch aligned with terrain slope along heading.
    const sampleStep = Math.max(1.2, species.bodyLengthM * 0.25);
    const aheadY = this.terrain.getHeightAt(
      record.x + Math.sin(record.heading) * sampleStep,
      record.z + Math.cos(record.heading) * sampleStep,
    );
    const desiredPitch = clamp(-Math.atan2(aheadY - groundY, sampleStep), -0.32, 0.32);
    record.pitch = lerp(record.pitch, desiredPitch, Math.min(1, dt * 5));
  }

  private moveFlyingToward(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    targetX: number,
    targetY: number,
    targetZ: number,
    speed: number,
    dt: number,
    waterLevel: number,
  ): void {
    let dx = targetX - record.x;
    let dz = targetZ - record.z;

    // Gentle flock cohesion, heading alignment, and separation with nearby pterosaurs.
    let cohX = 0;
    let cohZ = 0;
    let alignX = 0;
    let alignZ = 0;
    let cohCount = 0;
    let sepX = 0;
    let sepZ = 0;
    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die' || other.speciesId !== record.speciesId) {
        continue;
      }
      const ox = other.x - record.x;
      const oz = other.z - record.z;
      const d = Math.hypot(ox, oz);
      if (d < 8 && d > 0.01) {
        sepX -= (ox / d) * ((8 - d) / 8);
        sepZ -= (oz / d) * ((8 - d) / 8);
      } else if (d < 52 && other.herdId === record.herdId) {
        cohX += other.x;
        cohZ += other.z;
        if (other.state !== 'sleep') {
          alignX += Math.sin(other.heading);
          alignZ += Math.cos(other.heading);
        }
        cohCount += 1;
      }
    }

    if (cohCount > 0 && record.state === 'wander') {
      dx += (cohX / cohCount - record.x) * 0.22;
      dz += (cohZ / cohCount - record.z) * 0.22;
      const alignLen = Math.hypot(alignX, alignZ);
      if (alignLen > 0.01) {
        dx += (alignX / alignLen) * 6.0;
        dz += (alignZ / alignLen) * 6.0;
      }
    }
    dx += sepX * 14;
    dz += sepZ * 14;

    const desiredHeading = Math.atan2(dx, dz);
    steer(record, desiredHeading, species.turnSpeedRadps, dt);
    const turnRate = record.turnRate;
    record.bank = lerp(record.bank, clamp(-turnRate * 0.42, -0.58, 0.58), Math.min(1, dt * 4));

    // Slightly slower during thermal climbs and slightly faster while gliding downhill.
    const climbDelta = targetY - record.y;
    const airSpeed = speed * clamp(1 - climbDelta * 0.016, 0.86, 1.18);
    const sinH = Math.sin(record.heading);
    const cosH = Math.cos(record.heading);
    record.x = clamp(record.x + sinH * airSpeed * dt, -EDGE_LIMIT, EDGE_LIMIT);
    record.z = clamp(record.z + cosH * airSpeed * dt, -EDGE_LIMIT, EDGE_LIMIT);
    record.vx = sinH * airSpeed;
    record.vz = cosH * airSpeed;

    const groundOrWater = Math.max(this.terrain.getHeightAt(record.x, record.z), waterLevel);
    const lowPass =
      record.state === 'graze' ||
      record.state === 'drink' ||
      record.state === 'sleep' ||
      record.mind.roost !== null;
    const minAlt = groundOrWater + (lowPass ? 1.3 : 12);
    const maxAlt = groundOrWater + 34;
    const clampedTargetY = clamp(targetY, minAlt, maxAlt);
    const prevY = record.y;
    record.y = lerp(record.y, clampedTargetY, Math.min(1, dt * 1.4));
    record.y = clamp(record.y, groundOrWater + 1, maxAlt + 4);

    const vy = (record.y - prevY) / Math.max(0.001, dt);
    const desiredPitch = clamp(-Math.atan2(vy, Math.max(1, airSpeed)), -0.42, 0.42);
    record.pitch = lerp(record.pitch, desiredPitch, Math.min(1, dt * 4));
  }

  private isTerrestrialWalkable(
    x: number,
    z: number,
    species: FaunaSpeciesConfig,
    waterLevel: number,
    maxWaterDepth: number,
  ): boolean {
    if (Math.abs(x) > EDGE_LIMIT || Math.abs(z) > EDGE_LIMIT) {
      return false;
    }

    const summitDist = Math.hypot(x - this.volcanoX, z - this.volcanoZ);
    if (summitDist < VOLCANO_EXCLUDE_RADIUS) {
      return false;
    }

    const groundY = this.terrain.getHeightAt(x, z);
    if (groundY > VOLCANO_MAX_HEIGHT && summitDist < 95) {
      return false;
    }

    const waterDepth = Math.max(0, waterLevel - groundY);
    if (waterDepth > maxWaterDepth) {
      return false;
    }

    // Use the rendered surface normal for steering, exact elevations for feet and water.
    const { nx, nz } = this.terrain.sampleSurface(x, z);
    const slope = Math.hypot(nx, nz);
    if (slope > species.maxSlope) {
      return false;
    }

    if (this.flora.isBlockedByTree(x, z, species.bodyRadiusM * 0.72)) {
      return false;
    }

    return true;
  }

  private setTargetAnimal(record: FaunaRecord, target: FaunaRecord): void {
    record.targetAnimalId = target.id;
    record.targetAnimalGen = target.generation;
    this.slotTargetGen[record.id] = target.generation;
  }

  private clearTargetAnimal(record: FaunaRecord): void {
    record.targetAnimalId = -1;
    record.targetAnimalGen = 0;
    this.slotTargetGen[record.id] = 0;
  }

  private getTargetAnimal(record: FaunaRecord): FaunaRecord | undefined {
    const targetId = record.targetAnimalId;
    if (targetId < 0 || targetId >= POOL_CAPACITY) {
      return undefined;
    }
    const expectedGen = record.targetAnimalGen;
    if (expectedGen <= 0) {
      return undefined;
    }
    return this.getAnimalById(targetId, expectedGen);
  }

  private findNearestPredator(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    sightScale: number,
  ): FaunaRecord | null {
    const predatorSet = this.predatorSets[speciesIdx];
    const sightRange = species.sightRangeM * sightScale;
    const hearRange = species.hearingRangeM;
    const maxRange = Math.max(sightRange, hearRange);
    const maxRangeSq = maxRange * maxRange;

    let best: FaunaRecord | null = null;
    let bestDistSq = maxRangeSq;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') {
        continue;
      }
      if (!predatorSet.has(other.speciesId)) {
        continue;
      }
      // Relaxed alert when predator is sleeping far away.
      const effectiveRange =
        maxRange *
        Math.min(
          1,
          (0.68 + 0.2 * record.mind.caution + 0.12 * record.mind.stress) *
            (other.state === 'sleep'
              ? 0.24
              : other.state !== 'hunt'
                ? 0.52
                : this.slotStalking[other.id]
                  ? 0.72
                  : 1),
        );
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < effectiveRange * effectiveRange && distSq < bestDistSq) {
        bestDistSq = distSq;
        best = other;
      }
    }

    return best;
  }

  private hasActiveGuardian(target: FaunaRecord): boolean {
    for (let i = 0; i < this.activeCount; i += 1) {
      const a = this.pool[this.activeIndices[i]];
      if (a.active && a.state !== 'die' && canProtect(a, target)) {
        return true;
      }
    }
    return false;
  }

  private findNearestPrey(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    sightScale: number,
    excludeId = -1,
  ): FaunaRecord | null {
    const preySet = this.preySets[speciesIdx];
    const range = Math.max(species.sightRangeM * sightScale, species.hearingRangeM);
    const deterredId =
      this.slotDeterredTimer[record.id] > 0 ? this.slotDeterredTargetId[record.id] : -1;
    const deterredGen =
      this.slotDeterredTimer[record.id] > 0 ? this.slotDeterredTargetGen[record.id] : 0;
    let best: FaunaRecord | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (
        otherId === record.id ||
        otherId === excludeId ||
        (otherId === deterredId && this.slotGeneration[otherId] === deterredGen)
      ) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') {
        continue;
      }
      if (!preySet.has(other.speciesId)) {
        continue;
      }
      const otherSpeciesIdx = this.slotSpeciesIdx[otherId];
      if (
        species.locomotion !== 'flying' &&
        otherSpeciesIdx >= 0 &&
        this.speciesList[otherSpeciesIdx].locomotion === 'flying'
      ) {
        continue;
      }
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      const dist = Math.hypot(dx, dz);
      if (dist > range) {
        continue;
      }
      // Slightly prefer wounded, sleeping, or juvenile prey; mildly avoid healthy armored adults.
      const vulnBias =
        other.ageStage === 'juvenile'
          ? 0.8
          : other.state === 'sleep'
            ? 0.85
            : isDefensiveHerbivore(other)
              ? 1.25
              : 1.0;
      const protectedCalf = other.ageStage === 'juvenile' && this.hasActiveGuardian(other);
      const score = dist * vulnBias * (0.6 + 0.4 * other.health) * (protectedCalf ? 2.5 : 1);
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  private findNearestCarcass(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    maxRange: number,
  ): FaunaRecord | null {
    let best: FaunaRecord | null = null;
    let bestDistSq = maxRange * maxRange;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (
        !other.active ||
        other.state !== 'die' ||
        other.decayProgress >= 0.72 ||
        other.mind.meat < 0.01
      ) {
        continue;
      }
      const otherSpeciesIdx = this.slotSpeciesIdx[otherId];
      if (
        species.locomotion !== 'flying' &&
        otherSpeciesIdx >= 0 &&
        this.speciesList[otherSpeciesIdx].locomotion === 'flying'
      ) {
        continue;
      }
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = other;
      }
    }

    return best;
  }

  private findPreferredPlant(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
  ): { id: number; x: number; z: number } | null {
    const candidates = this.flora.findEdiblePlantsInRadius(
      record.x,
      record.z,
      record.hunger > 0.76 ? 105 : 60,
      24,
    );
    let best = null,
      score = Infinity;
    for (const p of candidates) {
      const spec = getFloraSpecies(p.speciesId);
      if (!spec || p.y < this.terrain.getEffectiveWaterLevel() - 0.12) continue;
      const known =
        record.mind.food && Math.hypot(p.x - record.mind.food.x, p.z - record.mind.food.z) < 18;
      const preference = species.preferredFloraLayers.includes(spec.canopyLayer);
      const cost =
        Math.hypot(record.x - p.x, record.z - p.z) +
        risk(record.mind, p.x, p.z) -
        (known ? 6 : 0) -
        (preference ? 12 : 0) -
        14 * spec.edibleNutrition * p.health;
      if (cost < score) {
        score = cost;
        best = p;
      }
    }
    return best;
  }

  private resourceWaypoint(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    water: number,
    dt: number,
  ) {
    const x = record.targetX,
      z = record.targetZ;
    const distance = Math.hypot(x - record.x, z - record.z);
    let route = this.routes.get(record.id);
    if (!route || route.x !== x || route.z !== z) {
      route = { x, z, remaining: distance, seconds: 0, path: [] };
      this.routes.set(record.id, route);
    }
    route.seconds += dt;
    if (route.seconds > 6) {
      if (distance > route.remaining - 1.5) {
        route.path = detour(record, route, (px, pz) => {
          const surface = this.terrain.sampleSurface(px, pz);
          return (
            Math.abs(px) < EDGE_LIMIT &&
            Math.abs(pz) < EDGE_LIMIT &&
            Math.hypot(px - this.volcanoX, pz - this.volcanoZ) > VOLCANO_EXCLUDE_RADIUS &&
            Math.hypot(surface.nx, surface.nz) < species.maxSlope &&
            water - surface.h < species.maxWaterDepthM &&
            !this.flora.isBlockedByTree(px, pz, species.bodyRadiusM * 0.72)
          );
        });
      }
      route.remaining = distance;
      route.seconds = 0;
    }
    while (
      route.path.length &&
      Math.hypot(route.path[0].x - record.x, route.path[0].z - record.z) < 2.1
    )
      route.path.shift();
    return route.path[0] ?? route;
  }

  private travelBudget(record: FaunaRecord, species: FaunaSpeciesConfig) {
    return Math.min(
      140,
      15 +
        (1.7 * Math.hypot(record.targetX - record.x, record.targetZ - record.z)) /
          species.walkSpeedMps,
    );
  }

  private findReproMate(record: FaunaRecord, species: FaunaSpeciesConfig): FaunaRecord | null {
    const maxDist = species.socialMode === 'territorial' ? 95 : 42;
    const maxDistSq = maxDist * maxDist;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (
        !other.active ||
        other.health < 0.68 ||
        other.energy < 0.32 ||
        other.thirst > 0.62 ||
        other.hunger > 0.62 ||
        other.state === 'die' ||
        other.state === 'flee' ||
        other.speciesId !== record.speciesId ||
        other.ageStage !== 'adult' ||
        other.reproCooldown > 0
      ) {
        continue;
      }
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      if (dx * dx + dz * dz <= maxDistSq) {
        return other;
      }
    }

    return null;
  }

  private findNearestWaterSpot(
    record: FaunaRecord,
    waterLevel: number,
    species: FaunaSpeciesConfig,
    preferWaterfallCool = false,
  ): WaterSpot | null {
    let best: WaterSpot | null = null;
    let score = Infinity;
    const memory = record.mind.water;
    for (const spot of this.waterSpots) {
      const depth = waterLevel - spot.groundY;
      if (depth < 0 || depth > Math.min(0.35, species.maxWaterDepthM)) continue;
      const dist = Math.hypot(spot.x - record.x, spot.z - record.z);
      const familiar = memory && Math.hypot(spot.x - memory.x, spot.z - memory.z) < 14;
      // Gently reward natural riverbanks & cool waterfall mist plunge pool when within reach.
      const waterfallBonus =
        spot.kind === 'waterfall' && dist < 175
          ? preferWaterfallCool
            ? 54
            : 26
          : 0;
      const riverBonus = spot.kind === 'river' && dist < 105 ? 10 : 0;
      let cost =
        dist +
        risk(record.mind, spot.x, spot.z) -
        (familiar ? 16 : 0) -
        waterfallBonus -
        riverBonus;
      if (cost >= score) continue;
      // Prefer an unobstructed approach when several banks are near.
      for (let i = 1; i < 8; i++) {
        const site = this.terrain.sampleSurface(
          lerp(record.x, spot.x, i / 8),
          lerp(record.z, spot.z, i / 8),
        );
        if (Math.hypot(site.nx, site.nz) > species.maxSlope) cost += 13;
      }
      if (cost < score) {
        score = cost;
        best = spot;
      }
    }
    return best;
  }

  /**
   * Finds a dry walkable shelter position directly beneath a tall living canopy tree
   * for heavy storm sheltering or midday heat shade rest.
   */
  private findShelterCanopy(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    waterLevel: number,
  ): { x: number; z: number } | null {
    const candidates = this.flora.findEdiblePlantsInRadius(record.x, record.z, 76, 26);
    let bestX = 0;
    let bestZ = 0;
    let bestScore = Infinity;
    let found = false;
    const standDist = Math.max(3.2, species.bodyRadiusM * 1.45 + 1.4);

    for (let i = 0; i < candidates.length; i += 1) {
      const p = candidates[i];
      if (!p.active || p.stage === 'dead' || p.heightScale < 4.5) continue;
      const spec = getFloraSpecies(p.speciesId);
      const isCanopy = spec?.canopyLayer === 'canopy';
      const baseDist = Math.hypot(p.x - record.x, p.z - record.z);
      const score =
        baseDist +
        risk(record.mind, p.x, p.z) -
        (isCanopy ? 24 : 8) -
        Math.min(18, p.heightScale * 0.9);
      if (score >= bestScore) continue;

      // Pick a dry stand-under-canopy point beside the trunk so the animal doesn't clip the bole.
      const toAnimalAng = Math.atan2(record.z - p.z, record.x - p.x);
      for (let a = 0; a < 4; a += 1) {
        const ang = toAnimalAng + a * (Math.PI / 2);
        const sx = clamp(p.x + Math.cos(ang) * standDist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        const sz = clamp(p.z + Math.sin(ang) * standDist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        if (this.isTerrestrialWalkable(sx, sz, species, waterLevel, 0.02)) {
          bestScore = score;
          bestX = sx;
          bestZ = sz;
          found = true;
          break;
        }
      }
    }

    return found ? { x: bestX, z: bestZ } : null;
  }

  /**
   * Coordinates packmates of social predator species to join a live hunt with
   * left/right flanking intercept roles (`-1` / `+1`) around the lead pursuer (`0`).
   */
  private coordinatePackHunt(
    leader: FaunaRecord,
    prey: FaunaRecord,
    species: FaunaSpeciesConfig,
  ): void {
    if (!isPackHunterSpecies(species.id)) return;
    const maxFlankers = species.id === 'tyrannosaurus' ? 1 : 2;
    const joinRangeSq = 58 * 58;
    let joined = 0;

    for (let i = 0; i < this.activeCount && joined < maxFlankers; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === leader.id) continue;
      const mate = this.pool[otherId];
      if (
        !mate.active ||
        mate.speciesId !== leader.speciesId ||
        mate.state === 'die' ||
        mate.state === 'flee' ||
        mate.state === 'hunt' ||
        mate.satiatedCooldown > 0 ||
        mate.hunger < 0.24 ||
        mate.energy < 0.28
      ) {
        continue;
      }
      const dx = mate.x - leader.x;
      const dz = mate.z - leader.z;
      if (dx * dx + dz * dz > joinRangeSq) continue;

      const role: -1 | 1 = joined === 0 ? 1 : -1;
      mate.state = 'hunt';
      mate.mind.intent = 'packFlank';
      mate.mind.feeding = 0;
      this.setTargetAnimal(mate, prey);
      mate.targetX = prey.x;
      mate.targetZ = prey.z;
      mate.stateTimer = this.rng.range(18, 28);
      this.slotPackRole[otherId] = role;
      this.slotStalking[otherId] = 0;
      joined += 1;
    }

    if (joined > 0) {
      this.packHuntsCoordinated += 1;
      this.note(leader, 'packHunt');
    }
  }

  /**
   * Directs nearby hungry packmates to share a freshly downed carcass.
   */
  private summonPackToCarcass(killer: FaunaRecord, carcass: FaunaRecord): void {
    if (carcass.mind.meat < 0.05) return;
    const shareRangeSq = 46 * 46;
    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === killer.id) continue;
      const mate = this.pool[otherId];
      if (
        !mate.active ||
        mate.speciesId !== killer.speciesId ||
        mate.state === 'die' ||
        mate.state === 'flee' ||
        mate.hunger < 0.22
      ) {
        continue;
      }
      const dx = mate.x - carcass.x;
      const dz = mate.z - carcass.z;
      if (dx * dx + dz * dz > shareRangeSq) continue;
      mate.state = 'hunt';
      mate.mind.intent = 'none';
      this.slotPackRole[otherId] = 0;
      this.setTargetAnimal(mate, carcass);
      mate.targetX = carcass.x;
      mate.targetZ = carcass.z;
      mate.stateTimer = 24;
    }
  }

  /**
   * Updates shared herd diurnal & seasonal migration goals so herds move cohesively
   * between waterholes, upland foraging groves, waterfall/shade refuges, and bedding sites.
   */
  private updateHerdDirectives(dt: number, env: FaunaEnvironmentInput): void {
    const isDrySeason = env.thirstRateMultiplier > 1.07;

    for (const [herdId, dir] of this.herdDirectives) {
      dir.replanTimer -= dt;
      const phaseChanged = env.dayPhase !== dir.lastDayPhase;
      const seasonChanged = isDrySeason !== dir.migratingSeasonally;
      if (!phaseChanged && !seasonChanged && dir.replanTimer > 0) {
        continue;
      }

      const speciesIdx = this.speciesById.get(dir.speciesId);
      if (speciesIdx === undefined) continue;
      const species = this.speciesList[speciesIdx];
      if (species.socialMode !== 'herd' || species.locomotion === 'flying') {
        dir.lastDayPhase = env.dayPhase;
        dir.replanTimer = 120;
        continue;
      }

      // Compute living herd centroid as starting reference.
      let cx = dir.homeX;
      let cz = dir.homeZ;
      let memberCount = 0;
      let sumX = 0;
      let sumZ = 0;
      for (let i = 0; i < this.activeCount; i += 1) {
        const rec = this.pool[this.activeIndices[i]];
        if (rec.active && rec.state !== 'die' && rec.herdId === herdId) {
          sumX += rec.x;
          sumZ += rec.z;
          memberCount += 1;
        }
      }
      if (memberCount === 0) {
        dir.replanTimer = 45;
        continue;
      }
      cx = sumX / memberCount;
      cz = sumZ / memberCount;

      const prevGoalX = dir.goalX;
      const prevGoalZ = dir.goalZ;
      dir.lastDayPhase = env.dayPhase;
      dir.migratingSeasonally = isDrySeason;
      dir.replanTimer = this.herdRng.range(75, 130);

      let nextX = dir.homeX;
      let nextZ = dir.homeZ;

      if (isDrySeason && env.dayPhase !== 'night') {
        // Seasonal dry-season migration toward persistent lake/river/waterfall corridor.
        dir.phase = 'seasonalMigration';
        const anchor = this.pickWaterfrontRallyPoint(cx, cz, env.waterLevel, species, true);
        nextX = anchor.x;
        nextZ = anchor.z;
      } else if (env.dayPhase === 'dawn') {
        dir.phase = 'morningWater';
        const anchor = this.pickWaterfrontRallyPoint(cx, cz, env.waterLevel, species, false);
        nextX = anchor.x;
        nextZ = anchor.z;
      } else if (env.dayPhase === 'dusk') {
        dir.phase = 'eveningWater';
        const anchor = this.pickWaterfrontRallyPoint(cx, cz, env.waterLevel, species, false);
        nextX = anchor.x;
        nextZ = anchor.z;
      } else if (env.dayPhase === 'night') {
        dir.phase = 'nightBedding';
        // Sheltered dry grove slightly upland from open shoreline.
        const toOuterLen = Math.hypot(dir.homeX - this.lakeX, dir.homeZ - this.lakeZ) || 1;
        const bedX = clamp(
          dir.homeX + ((dir.homeX - this.lakeX) / toOuterLen) * 14,
          -EDGE_LIMIT + 20,
          EDGE_LIMIT - 20,
        );
        const bedZ = clamp(
          dir.homeZ + ((dir.homeZ - this.lakeZ) / toOuterLen) * 14,
          -EDGE_LIMIT + 20,
          EDGE_LIMIT - 20,
        );
        nextX = this.isTerrestrialWalkable(bedX, bedZ, species, env.waterLevel, 0.02)
          ? bedX
          : dir.homeX;
        nextZ = this.isTerrestrialWalkable(bedX, bedZ, species, env.waterLevel, 0.02)
          ? bedZ
          : dir.homeZ;
      } else if (env.shadeSeekingBias > 0.42 && this.herdRng.chance(0.5)) {
        dir.phase = 'middayRefuge';
        if (
          this.hasWaterfallPlunge &&
          Math.hypot(cx - this.waterfallPlungeX, cz - this.waterfallPlungeZ) < 185 &&
          this.herdRng.chance(0.65)
        ) {
          const ang = Math.atan2(cz - this.waterfallPlungeZ, cx - this.waterfallPlungeX);
          nextX = clamp(this.waterfallPlungeX + Math.cos(ang) * 18, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
          nextZ = clamp(this.waterfallPlungeZ + Math.sin(ang) * 18, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
        } else {
          const plants = this.flora.findEdiblePlantsInRadius(dir.homeX, dir.homeZ, 70, 12);
          const tall = plants.find((p) => p.heightScale >= 7 && p.y > env.waterLevel + 0.5);
          nextX = tall ? tall.x : dir.homeX;
          nextZ = tall ? tall.z : dir.homeZ;
        }
      } else {
        // Active daytime foraging circuit across lush groves in the valley.
        dir.phase = 'forageGrove';
        const angle = this.herdRng.range(0, Math.PI * 2);
        const dist = this.herdRng.range(24, Math.min(72, species.territoryRadiusM * 0.78));
        const candX = clamp(dir.homeX + Math.cos(angle) * dist, -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
        const candZ = clamp(dir.homeZ + Math.sin(angle) * dist, -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
        const nearbyFlora = this.flora.findEdiblePlantsInRadius(candX, candZ, 32, 4);
        if (nearbyFlora.length > 0 && nearbyFlora[0].y > env.waterLevel + 0.2) {
          nextX = nearbyFlora[0].x;
          nextZ = nearbyFlora[0].z;
        } else if (this.isTerrestrialWalkable(candX, candZ, species, env.waterLevel, 0.05)) {
          nextX = candX;
          nextZ = candZ;
        }
      }

      dir.goalX = nextX;
      dir.goalZ = nextZ;
      if (Math.hypot(nextX - prevGoalX, nextZ - prevGoalZ) > 22) {
        this.herdMigrationsStarted += 1;
      }
    }
  }

  private pickWaterfrontRallyPoint(
    fromX: number,
    fromZ: number,
    waterLevel: number,
    species: FaunaSpeciesConfig,
    favorWaterfallOrRiver: boolean,
  ): { x: number; z: number } {
    let bestSpot: WaterSpot | null = null;
    let bestCost = Infinity;
    for (let i = 0; i < this.waterSpots.length; i += 1) {
      const spot = this.waterSpots[i];
      const depth = waterLevel - spot.groundY;
      if (depth < -0.1 || depth > 0.4) continue;
      const dist = Math.hypot(spot.x - fromX, spot.z - fromZ);
      const kindBonus =
        spot.kind === 'waterfall'
          ? favorWaterfallOrRiver
            ? 62
            : 28
          : favorWaterfallOrRiver && spot.kind === 'river'
            ? 32
            : 0;
      const cost = dist - kindBonus;
      if (cost < bestCost) {
        bestCost = cost;
        bestSpot = spot;
      }
    }
    if (!bestSpot) {
      return { x: fromX, z: fromZ };
    }
    // Rally on dry ground ~14m back from the bank so the herd gathers comfortably near water.
    const outX = fromX - bestSpot.x;
    const outZ = fromZ - bestSpot.z;
    const outLen = Math.hypot(outX, outZ) || 1;
    const rx = clamp(bestSpot.x + (outX / outLen) * 14, -EDGE_LIMIT + 16, EDGE_LIMIT - 16);
    const rz = clamp(bestSpot.z + (outZ / outLen) * 14, -EDGE_LIMIT + 16, EDGE_LIMIT - 16);
    if (this.isTerrestrialWalkable(rx, rz, species, waterLevel, 0.05)) {
      return { x: rx, z: rz };
    }
    return { x: bestSpot.x, z: bestSpot.z };
  }

  private alertHerdToHazard(source: FaunaRecord, hazardX: number, hazardZ: number): void {
    const alertRangeSq = 46 * 46;
    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === source.id) continue;
      const other = this.pool[otherId];
      if (
        !other.active ||
        other.state === 'die' ||
        (other.state === 'flee' && other.mind.intent === 'evacuateHazard') ||
        other.speciesId !== source.speciesId ||
        other.herdId !== source.herdId
      ) {
        continue;
      }
      const dx = other.x - source.x;
      const dz = other.z - source.z;
      if (dx * dx + dz * dz <= alertRangeSq) {
        const otherSpec = this.speciesList[this.slotSpeciesIdx[otherId]];
        this.enterHazardFlee(other, hazardX, hazardZ, otherSpec);
      }
    }
  }

  private flightBank(known: FaunaRecord['mind']['water'], level: number) {
    if (known && this.terrain.getHeightAt(known.x, known.z) < level - 0.15 && this.rng.chance(0.65))
      return known;
    return this.rng.pick(this.flightWaterSpots);
  }

  private pickRoostSpot(): FlightSpot | null {
    if (this.roostSpots.length === 0) {
      return null;
    }
    return this.rng.pick(this.roostSpots);
  }

  private enterDefensiveStand(record: FaunaRecord, threat: FaunaRecord): void {
    danger(record.mind, threat.x, threat.z);
    record.mind.feeding = 0;
    record.mind.intent = 'none';
    record.state = 'flee';
    this.setTargetAnimal(record, threat);
    record.targetX = threat.x;
    record.targetZ = threat.z;
    record.stateTimer = this.rng.range(4.5, 7.5);
    record.targetPlantId = -1;
    record.vx = 0;
    record.vz = 0;
    this.slotDefenseTimer[record.id] = this.rng.range(3.5, 6.0);
    this.slotDefenseCooldown[record.id] = 14.0;
    this.slotAlertTimer[record.id] = 6.0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    this.fleesTriggered += 1;
  }

  private enterFlee(record: FaunaRecord, threat: FaunaRecord, species: FaunaSpeciesConfig): void {
    const dx = record.x - threat.x;
    const dz = record.z - threat.z;
    const dist = Math.hypot(dx, dz) || 1;
    danger(record.mind, threat.x, threat.z);
    record.mind.feeding = 0;
    record.mind.intent = 'none';
    record.state = 'flee';
    this.setTargetAnimal(record, threat);
    record.targetX = clamp(record.x + (dx / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    record.targetZ = clamp(record.z + (dz / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    record.stateTimer = this.rng.range(6.5, 11.5);
    record.targetPlantId = -1;
    this.slotAlertTimer[record.id] = 6.0;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    this.fleesTriggered += 1;

    // Slight adrenaline boost if herd-bound.
    if (species.socialMode === 'herd') {
      record.energy = Math.max(0.18, record.energy);
    }
  }

  private enterHazardFlee(
    record: FaunaRecord,
    hazardX: number,
    hazardZ: number,
    species: FaunaSpeciesConfig,
  ): void {
    const dx = record.x - hazardX;
    const dz = record.z - hazardZ;
    let dist = Math.hypot(dx, dz);
    let dirX = 1;
    let dirZ = 0;
    if (dist > 0.01) {
      dirX = dx / dist;
      dirZ = dz / dist;
    } else {
      dirX = Math.sin(record.heading);
      dirZ = Math.cos(record.heading);
    }

    if (record.state !== 'flee') {
      this.fleesTriggered += 1;
      this.hazardEvacuations += 1;
    }

    danger(record.mind, hazardX, hazardZ);
    record.mind.feeding = 0;
    record.mind.intent = 'evacuateHazard';
    record.state = 'flee';
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    record.targetX = clamp(record.x + dirX * 56, -EDGE_LIMIT, EDGE_LIMIT);
    record.targetZ = clamp(record.z + dirZ * 56, -EDGE_LIMIT, EDGE_LIMIT);
    if (species.locomotion === 'flying') {
      record.targetY = Math.max(record.y, this.terrain.getEffectiveWaterLevel() + 24);
    }
    record.mind.roost = null;
    record.stateTimer = this.rng.range(6.0, 9.5);
    this.slotAlertTimer[record.id] = 6.0;

    if (species.socialMode === 'herd') {
      record.energy = Math.max(0.18, record.energy);
    }
  }

  private alertHerdMembers(source: FaunaRecord, threat: FaunaRecord): void {
    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === source.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (
        !other.active ||
        other.state === 'die' ||
        other.state === 'flee' ||
        other.speciesId !== source.speciesId ||
        other.herdId !== source.herdId
      ) {
        continue;
      }
      const distSq =
        (other.x - source.x) * (other.x - source.x) + (other.z - source.z) * (other.z - source.z);
      if (distSq <= 32 * 32) {
        const threatDist = Math.hypot(threat.x - other.x, threat.z - other.z);
        if (
          isDefensiveHerbivore(other) &&
          threatDist < 14 &&
          this.slotDefenseCooldown[otherId] <= 0
        ) {
          this.enterDefensiveStand(other, threat);
        } else {
          const otherSpec = this.speciesList[this.slotSpeciesIdx[otherId]];
          this.enterFlee(other, threat, otherSpec);
        }
      }
    }
  }

  private enterWander(record: FaunaRecord, species: FaunaSpeciesConfig): void {
    this.routes.delete(record.id);
    record.mind.feeding = 0;
    record.mind.roost = null;
    record.mind.intent = species.locomotion === 'flying' ? 'soar' : 'none';
    record.state = 'wander';
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    record.stateTimer = this.rng.range(2.5, 6.0);
    record.targetX = record.x + Math.sin(record.heading) * 12;
    record.targetZ = record.z + Math.cos(record.heading) * 12;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    if (species.locomotion === 'flying') {
      this.pickFlightWanderTarget(record, this.terrain.getEffectiveWaterLevel());
    }
  }

  private enterSleep(
    record: FaunaRecord,
    isNight: boolean,
    intent: FaunaIntent = 'none',
  ): void {
    record.state = 'sleep';
    record.mind.intent = intent;
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    record.stateTimer =
      intent === 'shelter'
        ? this.rng.range(20, 36)
        : isNight
          ? this.rng.range(24, 42)
          : this.rng.range(12, 22);
  }

  private enterForage(record: FaunaRecord, species: FaunaSpeciesConfig): void {
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    record.mind.intent = 'forage';
    record.state = 'graze';
    record.targetPlantId = -1;

    // Coordinate foraging with a nearby packmate when available.
    if (isSmallPackCarnivore(species.id)) {
      let bestDistSq = 42 * 42;
      let packTargetX = 0;
      let packTargetZ = 0;
      let foundPackmate = false;
      for (let i = 0; i < this.activeCount; i += 1) {
        const otherId = this.activeIndices[i];
        if (otherId === record.id) {
          continue;
        }
        const other = this.pool[otherId];
        if (!other.active || other.state !== 'graze' || other.speciesId !== record.speciesId) {
          continue;
        }
        const dx = other.x - record.x;
        const dz = other.z - record.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          packTargetX = other.targetX;
          packTargetZ = other.targetZ;
          foundPackmate = true;
        }
      }
      if (foundPackmate) {
        record.targetX = clamp(packTargetX + this.rng.range(-5.5, 5.5), -EDGE_LIMIT, EDGE_LIMIT);
        record.targetZ = clamp(packTargetZ + this.rng.range(-5.5, 5.5), -EDGE_LIMIT, EDGE_LIMIT);
        record.stateTimer = this.travelBudget(record, species);
        return;
      }
    }

    const plant = this.findPreferredPlant(record, species);
    if (plant !== null) {
      record.targetX = plant.x + this.rng.range(-2.5, 2.5);
      record.targetZ = plant.z + this.rng.range(-2.5, 2.5);
    } else {
      record.targetX = clamp(record.x + this.rng.range(-20, 20), -EDGE_LIMIT, EDGE_LIMIT);
      record.targetZ = clamp(record.z + this.rng.range(-20, 20), -EDGE_LIMIT, EDGE_LIMIT);
    }
    record.stateTimer = this.travelBudget(record, species);
  }

  private pickTerrestrialWanderTarget(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    env: FaunaEnvironmentInput,
  ): void {
    let centerX = record.territoryX;
    let centerZ = record.territoryZ;
    let intent: FaunaIntent = 'none';

    // 1. Purposeful Herd Migration / Diurnal Directive
    if (species.socialMode === 'herd') {
      const directive = this.herdDirectives.get(record.herdId);
      if (directive) {
        centerX = directive.goalX;
        centerZ = directive.goalZ;
        const distToGoal = Math.hypot(directive.goalX - record.x, directive.goalZ - record.z);

        if (directive.phase === 'seasonalMigration') {
          intent = 'seasonalMigrate';
        } else if (directive.phase === 'nightBedding') {
          intent = 'bedDown';
        } else if (
          directive.phase === 'middayRefuge' &&
          this.hasWaterfallPlunge &&
          Math.hypot(directive.goalX - this.waterfallPlungeX, directive.goalZ - this.waterfallPlungeZ) < 35
        ) {
          intent = 'waterfallVisit';
        } else if (distToGoal > 18) {
          intent = 'herdMigrate';
        } else if (directive.phase === 'morningWater' || directive.phase === 'eveningWater') {
          intent = 'morningDrink';
        } else {
          intent = 'forage';
        }
      }

      // Blend gently with living herd mates so groups move together across the valley.
      let sumX = 0;
      let sumZ = 0;
      let count = 0;
      for (let i = 0; i < this.activeCount; i += 1) {
        const other = this.pool[this.activeIndices[i]];
        if (
          other.active &&
          other.state !== 'die' &&
          other.speciesId === record.speciesId &&
          other.herdId === record.herdId
        ) {
          sumX += other.x;
          sumZ += other.z;
          count += 1;
        }
      }
      if (count > 1) {
        centerX = lerp(centerX, sumX / count, 0.35);
        centerZ = lerp(centerZ, sumZ / count, 0.35);
      }
    } else if (species.diet === 'carnivore') {
      // 2. Predator Patrol: patrol game corridors & waterhole approaches during hunt windows.
      intent = 'patrol';
      if (this.waterSpots.length > 0 && (env.dayPhase === 'dawn' || env.dayPhase === 'dusk')) {
        const patrolWater = this.waterSpots[
          Math.abs(record.id * 17 + Math.floor(this.elapsed / 90)) % this.waterSpots.length
        ];
        // Patrol an ambush arc ~28m back from a waterhole or river crossing.
        const ang = Math.atan2(record.territoryZ - patrolWater.z, record.territoryX - patrolWater.x);
        centerX = lerp(record.territoryX, patrolWater.x + Math.cos(ang) * 28, 0.55);
        centerZ = lerp(record.territoryZ, patrolWater.z + Math.sin(ang) * 28, 0.55);
      }
    }

    // Dry-season refuge backup: remember closest wet bank known by herd mates.
    if (env.thirstRateMultiplier > 1.07 && species.socialMode === 'herd') {
      let refuge = null,
        best = Infinity;
      for (const peer of this.pool) {
        const bank = peer.mind.water;
        if (
          !bank ||
          !peer.active ||
          peer.state === 'die' ||
          peer.herdId !== record.herdId ||
          peer.speciesId !== record.speciesId
        )
          continue;
        const cost =
          Math.hypot(bank.x - record.x, bank.z - record.z) + risk(record.mind, bank.x, bank.z);
        if (cost < best && this.terrain.getHeightAt(bank.x, bank.z) <= env.waterLevel) {
          refuge = bank;
          best = cost;
        }
      }
      if (refuge) {
        const weight = Math.min(0.75, (env.thirstRateMultiplier - 1.07) * 2.8);
        centerX = lerp(centerX, refuge.x, weight);
        centerZ = lerp(centerZ, refuge.z, weight);
        intent = 'seasonalMigrate';
      }
    }

    // Midday shade-seeking bias toward tall forest foliage.
    if (env.shadeSeekingBias > 0.38 && this.rng.chance(env.shadeSeekingBias * 0.45)) {
      const canopy = this.findShelterCanopy(record, species, env.waterLevel);
      if (canopy !== null) {
        record.mind.intent = 'shadeRest';
        record.targetX = canopy.x;
        record.targetZ = canopy.z;
        record.stateTimer = this.rng.range(6, 12);
        return;
      }
    }

    record.mind.intent = intent;

    // Try candidate waypoints tightly clustered around the purposeful destination.
    const spreadRadius =
      intent === 'herdMigrate' || intent === 'seasonalMigrate' || intent === 'bedDown'
        ? 16
        : Math.min(42, species.territoryRadiusM * 0.5);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const angle = this.rng.range(0, Math.PI * 2);
      const dist = this.rng.range(4, spreadRadius);
      const tx = clamp(centerX + Math.cos(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      const tz = clamp(centerZ + Math.sin(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      if (
        risk(record.mind, tx, tz) < 8 &&
        this.isTerrestrialWalkable(tx, tz, species, env.waterLevel, species.maxWaterDepthM)
      ) {
        record.targetX = tx;
        record.targetZ = tz;
        record.stateTimer = this.rng.range(6, 13);
        return;
      }
    }

    record.targetX = clamp(centerX, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    record.targetZ = clamp(centerZ, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    record.stateTimer = this.rng.range(4, 9);
  }

  private pickFlightWanderTarget(record: FaunaRecord, waterLevel: number): void {
    if (this.thermalSpots.length > 0) {
      const currentIdx = this.slotThermalIndex[record.id];
      const step =
        this.thermalSpots.length > 1 ? Math.floor(this.rng.range(1, this.thermalSpots.length)) : 0;
      const nextIdx = (currentIdx + step) % this.thermalSpots.length;
      this.slotThermalIndex[record.id] = nextIdx;
      if (this.rng.chance(0.35)) {
        this.slotThermalDir[record.id] = this.slotThermalDir[record.id] >= 0 ? -1 : 1;
      }
      const thermal = this.thermalSpots[nextIdx];
      const ang = this.rng.range(0, Math.PI * 2);
      const orbitRadius = 26 + (record.id % 4) * 5;
      const tx = clamp(thermal.x + Math.sin(ang) * orbitRadius, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
      const tz = clamp(thermal.z + Math.cos(ang) * orbitRadius, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
      const base = Math.max(this.terrain.getHeightAt(tx, tz), waterLevel);
      record.targetX = tx;
      record.targetZ = tz;
      record.targetY = base + 21 + Math.sin(this.slotThermalPhase[record.id]) * 7.5;
      record.stateTimer = this.rng.range(12, 24);
      return;
    }

    const angle = this.rng.range(0, Math.PI * 2);
    const radius = this.rng.range(24, Math.max(70, this.lakeRadius * 2.5));
    const tx = clamp(this.lakeX + Math.cos(angle) * radius, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    const tz = clamp(this.lakeZ + Math.sin(angle) * radius, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    const base = Math.max(this.terrain.getHeightAt(tx, tz), waterLevel);
    record.targetX = tx;
    record.targetZ = tz;
    record.targetY = base + this.rng.range(14, 31);
    record.stateTimer = this.rng.range(5, 11);
  }

  private completeReproduction(
    parentA: FaunaRecord,
    parentB: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    waterLevel: number,
  ): void {
    const reserved = this.nests.filter((n) => n.index === speciesIdx).length;
    if (
      this.freeCount <= this.nests.length ||
      this.speciesLivingCounts[speciesIdx] + reserved >= this.getSpeciesCap(speciesIdx)
    )
      return;
    // Search dry ground in expanding rings. Flocks can court over open water.
    for (let i = 0; i < 48; i++) {
      const angle = i * 2.39996 + parentA.heading;
      const distance =
        (1 + Math.floor(i / 8)) *
        (species.locomotion === 'flying' ? 10 : Math.max(1.5, species.bodyRadiusM));
      const x = parentA.x + Math.sin(angle) * distance,
        z = parentA.z + Math.cos(angle) * distance;
      const y = this.terrain.getHeightAt(x, z);
      if (
        y <= waterLevel + 0.09 ||
        !this.isTerrestrialWalkable(x, z, species, waterLevel, 0) ||
        this.nests.some((n) => Math.hypot(x - n.x, z - n.z) < 4)
      )
        continue;
      const cooldown = species.reproCooldownSeconds * this.rng.range(0.85, 1.18);
      parentA.reproCooldown = parentB.reproCooldown = cooldown;
      parentA.energy = clamp01(parentA.energy - 0.14);
      this.nests.push({
        x,
        y,
        z,
        index: speciesIdx,
        first: parentA.mind.serial,
        second: parentB.mind.serial,
        herd: parentA.herdId,
        homeX: parentA.territoryX,
        homeZ: parentA.territoryZ,
        progress: 0,
        duration: clamp(species.adultAgeSeconds * 0.105, 21, 65),
        radius: clamp(species.bodyRadiusM * 0.54, 0.38, 1.2),
        flooded: 0,
        attended: false,
      });
      this.note(parentA, 'laid');
      return;
    }
  }

  private advanceNests(dt: number, env: FaunaEnvironmentInput) {
    for (let i = this.nests.length - 1; i >= 0; i--) {
      const nest = this.nests[i],
        species = this.speciesList[nest.index];
      const parents = this.pool.filter((a) => a.active && a.state !== 'die' && parentOf(a, nest));
      nest.attended = parents.some((a) => Math.hypot(a.x - nest.x, a.z - nest.z) < 12);
      const status = incubation(nest, env, dt);
      if (status === 'waiting') continue;
      this.nests.splice(i, 1);
      if (
        status === 'lost' ||
        this.speciesLivingCounts[nest.index] >= this.getSpeciesCap(nest.index) ||
        !this.isTerrestrialWalkable(nest.x, nest.z, species, env.waterLevel, 0)
      ) {
        if (parents[0]) this.note(parents[0], 'nestLost');
        continue;
      }
      const child = this.spawnAnimal(
        species,
        nest.index,
        nest.herd,
        nest.x,
        nest.z,
        'juvenile',
        nest.homeX,
        nest.homeZ,
        env.waterLevel,
      );
      if (!child) continue;
      child.ageSeconds = 0;
      child.scale = 0.56;
      const guardian = parents.sort(
        (a, b) => Math.hypot(a.x - nest.x, a.z - nest.z) - Math.hypot(b.x - nest.x, b.z - nest.z),
      )[0];
      child.mind.guardian = guardian?.mind.serial ?? -1;
      this.note(child, 'birth');
      this.births++;
    }
  }

  private updateAgeStage(record: FaunaRecord, species: FaunaSpeciesConfig, dt: number): void {
    let nextStage: FaunaAgeStage = 'adult';
    if (record.ageSeconds < species.adultAgeSeconds) {
      nextStage = 'juvenile';
    } else if (record.ageSeconds >= species.lifespanSeconds * 0.78) {
      nextStage = 'elder';
    }

    if (nextStage !== 'juvenile') record.mind.guardian = -1;
    record.ageStage = nextStage;
    const adultScale = this.slotTargetScale[record.id] > 0 ? this.slotTargetScale[record.id] : 1.0;
    let targetScale: number;
    if (nextStage === 'juvenile') {
      const growT = clamp01(record.ageSeconds / Math.max(1, species.adultAgeSeconds));
      targetScale = lerp(0.56, adultScale, growT);
    } else if (nextStage === 'adult') {
      targetScale = adultScale;
    } else {
      targetScale = clamp(adultScale * 0.98, 0.94, 1.05);
    }

    const blend = Math.min(1, Math.max(0, dt) * 1.5);
    record.scale = lerp(record.scale, targetScale, blend);
  }

  readonly mortality = { age: 0, starvation: 0, dehydration: 0, predation: 0, hazard: 0 };
  private transitionToDie(
    record: FaunaRecord,
    speciesIdx: number,
    cause: keyof FaunaSimulation['mortality'],
  ): void {
    if (record.state === 'die') {
      return;
    }
    record.mind.meat = Math.min(
      2.8,
      0.32 + this.speciesList[speciesIdx].bodyRadiusM * record.scale * 0.86,
    );
    this.mortality[cause]++;
    this.note(record, cause);
    record.state = 'die';
    record.health = 0;
    record.decayProgress = 0;
    record.vx = 0;
    record.vz = 0;
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    this.slotDefenseTimer[record.id] = 0;
    this.slotDefenseCooldown[record.id] = 0;
    this.slotDeterredTargetId[record.id] = -1;
    this.slotDeterredTargetGen[record.id] = 0;
    this.slotDeterredTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    record.mind.intent = 'none';
    if (speciesIdx >= 0) {
      this.speciesLivingCounts[speciesIdx] = Math.max(0, this.speciesLivingCounts[speciesIdx] - 1);
    }
    this.deaths += 1;
  }

  private checkMigrations(waterLevel: number): void {
    for (let sIdx = 0; sIdx < this.speciesList.length; sIdx += 1) {
      const species = this.speciesList[sIdx];
      if (
        this.speciesLivingCounts[sIdx] > species.minPopulation ||
        this.speciesMigrationCooldown[sIdx] > 0 ||
        this.freeCount <= 0
      ) {
        continue;
      }

      let x = 0;
      let z = 0;
      let found = false;

      if (species.locomotion === 'flying') {
        const angle = this.rng.range(0, Math.PI * 2);
        x = Math.cos(angle) * (EDGE_LIMIT - 16);
        z = Math.sin(angle) * (EDGE_LIMIT - 16);
        found = true;
      } else if (this.edgePassSpots.length > 0) {
        const pass = this.rng.pick(this.edgePassSpots);
        x = clamp(pass.x + this.rng.range(-8, 8), -EDGE_LIMIT + 4, EDGE_LIMIT - 4);
        z = clamp(pass.z + this.rng.range(-8, 8), -EDGE_LIMIT + 4, EDGE_LIMIT - 4);
        found = true;
      }

      if (!found) {
        continue;
      }

      // Join an existing herd home if available, else patrol inward around the valley.
      let terrX = x * 0.4;
      let terrZ = z * 0.4;
      let herdId = this.nextHerdId;
      for (let i = 0; i < this.activeCount; i += 1) {
        const other = this.pool[this.activeIndices[i]];
        if (other.active && other.state !== 'die' && other.speciesId === species.id) {
          herdId = other.herdId;
          terrX = other.territoryX;
          terrZ = other.territoryZ;
          break;
        }
      }
      if (herdId === this.nextHerdId) {
        this.nextHerdId += 1;
        this.herdHomes.set(herdId, { x: terrX, z: terrZ });
        this.herdDirectives.set(herdId, {
          herdId,
          speciesId: species.id,
          goalX: terrX,
          goalZ: terrZ,
          homeX: terrX,
          homeZ: terrZ,
          phase: 'forageGrove',
          replanTimer: 30,
          lastDayPhase: 'day',
          migratingSeasonally: false,
        });
      }

      const migrant = this.spawnAnimal(
        species,
        sIdx,
        herdId,
        x,
        z,
        'adult',
        terrX,
        terrZ,
        waterLevel,
      );

      if (migrant !== null) {
        migrant.targetX = terrX;
        migrant.targetZ = terrZ;
        migrant.heading = Math.atan2(terrX - x, terrZ - z);
        migrant.stateTimer = 14;
        this.speciesMigrationCooldown[sIdx] = MIGRATION_COOLDOWN_SECONDS;
        this.note(migrant, 'migration');
        this.migrations += 1;
      }
    }
  }

  private precomputeNavigationSpots(): void {
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const riverPath = this.terrain.getRiverPath();

    // Locate the waterfall plunge pool where the highland drop meets valley water level.
    let plungeNode = riverPath.length > 0 ? riverPath[Math.floor(riverPath.length * 0.24)] : null;
    for (let i = 0; i < riverPath.length; i += 1) {
      const n = riverPath[i];
      if (n.t >= 0.16 && this.terrain.getHeightAt(n.x, n.z) <= waterLevel + 0.5) {
        plungeNode = n;
        break;
      }
    }
    if (plungeNode) {
      this.waterfallPlungeX = plungeNode.x;
      this.waterfallPlungeZ = plungeNode.z;
      this.hasWaterfallPlunge = true;
    }

    const classifyWaterKind = (x: number, z: number): WaterSpotKind => {
      if (
        this.hasWaterfallPlunge &&
        Math.hypot(x - this.waterfallPlungeX, z - this.waterfallPlungeZ) < 26
      ) {
        return 'waterfall';
      }
      if (Math.hypot(x - this.lakeX, z - this.lakeZ) <= this.lakeRadius * 1.16) {
        return 'lake';
      }
      return 'river';
    };

    const minSpotSpacingSq = 6 * 6;
    let waterfallCount = 0;
    let lakeCount = 0;
    const addWaterSpot = (x: number, z: number, groundY: number, kind: WaterSpotKind): boolean => {
      for (let i = 0; i < this.waterSpots.length; i += 1) {
        const existing = this.waterSpots[i];
        const dx = existing.x - x;
        const dz = existing.z - z;
        if (dx * dx + dz * dz < minSpotSpacingSq) {
          return false;
        }
      }
      this.waterSpots.push({ x, z, groundY, kind });
      if (kind === 'waterfall') {
        waterfallCount += 1;
      } else if (kind === 'lake') {
        lakeCount += 1;
      }
      return true;
    };

    // 1a. Explicit bank-accessible drinking spots around the headwater waterfall plunge pool.
    if (plungeNode) {
      for (let i = 0; i < 24; i += 1) {
        const ang = (i / 24) * Math.PI * 2;
        for (let r = 3; r <= 24; r += 1.0) {
          const sx = clamp(plungeNode.x + Math.cos(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
          const sz = clamp(plungeNode.z + Math.sin(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
          const gy = this.terrain.getHeightAt(sx, sz);
          const depth = waterLevel - gy;
          if (depth >= 0.04 && depth <= 0.32) {
            // Check standing bank ~2.2m outward from the water edge is gently sloped.
            const bankX = clamp(sx + Math.cos(ang) * 2.2, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            const bankZ = clamp(sz + Math.sin(ang) * 2.2, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            if (this.terrain.sampleAt(bankX, bankZ).slope < 0.6) {
              addWaterSpot(sx, sz, gy, 'waterfall');
              break;
            }
          }
        }
      }
      // Compact plunge pools can have their gentle shallow lip within r < 3m of plungeNode.
      if (waterfallCount === 0) {
        for (let i = 0; i < 24 && waterfallCount === 0; i += 1) {
          const ang = (i / 24) * Math.PI * 2;
          for (let r = 0; r < 3; r += 0.5) {
            const sx = clamp(plungeNode.x + Math.cos(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            const sz = clamp(plungeNode.z + Math.sin(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            const gy = this.terrain.getHeightAt(sx, sz);
            const depth = waterLevel - gy;
            if (depth >= 0.02 && depth <= 0.35 && this.terrain.sampleAt(sx, sz).slope < 0.6) {
              addWaterSpot(sx, sz, gy, 'waterfall');
              break;
            }
          }
        }
      }
    }

    // 1b. Explicit shallow drinking spots along both banks of the meandering river.
    for (let i = 0; i < riverPath.length; i += 2) {
      const node = riverPath[i];
      if (node.t < 0.24 || node.t > 0.88) continue;
      if (Math.hypot(node.x - this.lakeX, node.z - this.lakeZ) <= this.lakeRadius * 1.15) continue;
      if (
        this.hasWaterfallPlunge &&
        Math.hypot(node.x - this.waterfallPlungeX, node.z - this.waterfallPlungeZ) < 24
      ) {
        continue;
      }
      const perpX = -node.tz;
      const perpZ = node.tx;
      for (const side of [-1, 1]) {
        for (let wMul = 0.72; wMul <= 1.38; wMul += 0.04) {
          const sx = clamp(node.x + perpX * side * node.halfWidth * wMul, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
          const sz = clamp(node.z + perpZ * side * node.halfWidth * wMul, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
          const gy = this.terrain.getHeightAt(sx, sz);
          const depth = waterLevel - gy;
          if (depth >= 0.04 && depth <= 0.30) {
            const bankX = clamp(sx + perpX * side * 2.2, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            const bankZ = clamp(sz + perpZ * side * 2.2, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
            if (this.terrain.sampleAt(bankX, bankZ).slope < 0.56) {
              addWaterSpot(sx, sz, gy, 'river');
              break;
            }
          }
        }
      }
    }

    // 1c. Safe shoreline drinking spots sampled around the valley lake & river.
    const step = 8;
    for (let x = -170; x <= 170; x += step) {
      for (let z = -170; z <= 170; z += step) {
        const groundY = this.terrain.getHeightAt(x, z);
        const depth = waterLevel - groundY;
        if (depth >= -0.6 && depth <= 0.95) {
          const sample = this.terrain.sampleAt(x, z);
          if (sample.slope < 0.42) {
            addWaterSpot(x, z, groundY, classifyWaterKind(x, z));
          }
        }
      }
    }

    // Fallback ring around lake perimeter if sparse grid missed shallow ledges.
    if (lakeCount <= 10 || this.waterSpots.length < 16) {
      for (let i = 0; i < 48; i += 1) {
        const angle = (i / 48) * Math.PI * 2;
        for (let r = this.lakeRadius * 0.72; r <= this.lakeRadius * 1.38; r += 3.5) {
          const sx = this.lakeX + Math.cos(angle) * r;
          const sz = this.lakeZ + Math.sin(angle) * r;
          const gy = this.terrain.getHeightAt(sx, sz);
          const depth = waterLevel - gy;
          if (depth >= -0.25 && depth <= 0.35) {
            addWaterSpot(sx, sz, gy, 'lake');
            break;
          }
        }
      }
    }

    // 2. Over-water fishing/drinking points for pterosaurs.
    for (let i = 0; i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      const dist = (i % 2 === 0 ? 0.45 : 0.72) * this.lakeRadius;
      const fx = this.lakeX + Math.cos(angle) * dist;
      const fz = this.lakeZ + Math.sin(angle) * dist;
      const gy = this.terrain.getHeightAt(fx, fz);
      if (waterLevel - gy > 0.2) {
        this.flightWaterSpots.push({ x: fx, z: fz, groundY: gy });
      }
    }
    if (this.flightWaterSpots.length === 0) {
      this.flightWaterSpots.push({ x: this.lakeX, z: this.lakeZ, groundY: waterLevel - 1 });
    }

    // 3. Dry elevated roosting ridges for pterosaurs.
    for (let i = 0; i < 48; i += 1) {
      const angle = (i / 48) * Math.PI * 2;
      const dist = 105 + (i % 3) * 32;
      const rx = Math.cos(angle) * dist;
      const rz = Math.sin(angle) * dist;
      const summitDist = Math.hypot(rx - this.volcanoX, rz - this.volcanoZ);
      if (summitDist < 42) {
        continue;
      }
      const gy = this.terrain.getHeightAt(rx, rz);
      if (gy > waterLevel + 6 && gy < 40) {
        this.roostSpots.push({ x: rx, z: rz, groundY: gy });
      }
    }

    // 4. Dry valley-edge pass spots for anti-extinction migrations.
    for (let i = 0; i < 48; i += 1) {
      const angle = (i / 48) * Math.PI * 2;
      const px = Math.cos(angle) * 212;
      const pz = Math.sin(angle) * 212;
      const summitDist = Math.hypot(px - this.volcanoX, pz - this.volcanoZ);
      if (summitDist < 65) {
        continue;
      }
      const sample = this.terrain.sampleAt(px, pz);
      if (sample.waterDepth === 0 && sample.slope < 0.48 && sample.height < 45) {
        this.edgePassSpots.push({ x: px, z: pz, groundY: sample.height });
      }
    }
    if (this.edgePassSpots.length === 0) {
      this.edgePassSpots.push({ x: -180, z: -160, groundY: this.terrain.getHeightAt(-180, -160) });
      this.edgePassSpots.push({ x: 180, z: -160, groundY: this.terrain.getHeightAt(180, -160) });
    }

    // 5. Gentle thermal updraft centers over sun-warmed lake rims and valley ridges.
    const thermalCount = 7;
    for (let i = 0; i < thermalCount; i += 1) {
      const angle = (i / thermalCount) * Math.PI * 2 + 0.3;
      const dist =
        i % 2 === 0 ? Math.max(46, this.lakeRadius * 1.45) : Math.max(88, this.lakeRadius * 2.2);
      const tx = clamp(this.lakeX + Math.cos(angle) * dist, -EDGE_LIMIT + 44, EDGE_LIMIT - 44);
      const tz = clamp(this.lakeZ + Math.sin(angle) * dist, -EDGE_LIMIT + 44, EDGE_LIMIT - 44);
      if (Math.hypot(tx - this.volcanoX, tz - this.volcanoZ) < 42) {
        continue;
      }
      this.thermalSpots.push({ x: tx, z: tz, groundY: this.terrain.getHeightAt(tx, tz) });
    }
    if (this.thermalSpots.length === 0) {
      this.thermalSpots.push({
        x: this.lakeX,
        z: this.lakeZ,
        groundY: Math.max(waterLevel, this.terrain.getHeightAt(this.lakeX, this.lakeZ)),
      });
    }
  }

  private updateQualityTargets(quality: QualityPresetConfig): void {
    const scale = quality.level === 'low' ? 0.72 : quality.level === 'medium' ? 0.86 : 1.0;

    for (let i = 0; i < this.speciesList.length; i += 1) {
      const species = this.speciesList[i];
      const scaled = Math.round(species.initialCountHigh * scale);
      this.speciesTargetCounts[i] = clamp(scaled, species.minPopulation, species.maxPopulation);
    }
  }

  private getSpeciesCap(speciesIdx: number): number {
    const species = this.speciesList[speciesIdx];
    const qualityFactor =
      this.quality.level === 'low' ? 0.75 : this.quality.level === 'medium' ? 0.88 : 1.0;
    return clamp(
      Math.round(species.maxPopulation * qualityFactor),
      species.minPopulation + 1,
      species.maxPopulation,
    );
  }

  private seedInitialFauna(): void {
    const waterLevel = this.terrain.getEffectiveWaterLevel();

    for (let sIdx = 0; sIdx < this.speciesList.length; sIdx += 1) {
      const species = this.speciesList[sIdx];
      const count = this.speciesTargetCounts[sIdx];
      const groupCount =
        species.socialMode === 'territorial'
          ? count
          : species.socialMode === 'flock'
            ? 2
            : Math.max(2, Math.round(count / 4));

      const homes: Array<{ herdId: number; x: number; z: number }> = [];
      for (let g = 0; g < groupCount; g += 1) {
        const homePos = this.findInitialHomeSpot(species, waterLevel, g, groupCount);
        const herdId = this.nextHerdId;
        this.nextHerdId += 1;
        this.herdHomes.set(herdId, homePos);
        this.herdDirectives.set(herdId, {
          herdId,
          speciesId: species.id,
          goalX: homePos.x,
          goalZ: homePos.z,
          homeX: homePos.x,
          homeZ: homePos.z,
          phase: 'forageGrove',
          replanTimer: 12 + ((herdId * 7) % 26),
          lastDayPhase: 'day',
          migratingSeasonally: false,
        });
        homes.push({ herdId, x: homePos.x, z: homePos.z });
      }

      for (let i = 0; i < count; i += 1) {
        const home = homes[i % homes.length];
        const stage: FaunaAgeStage =
          i === 0
            ? 'adult'
            : this.rng.chance(0.22)
              ? 'juvenile'
              : this.rng.chance(0.84)
                ? 'adult'
                : 'elder';

        let x = home.x;
        let z = home.z;
        if (species.locomotion === 'flying') {
          x = clamp(home.x + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
          z = clamp(home.z + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
        } else {
          for (let attempt = 0; attempt < 24; attempt += 1) {
            const spread = species.socialMode === 'territorial' ? 18 : 16;
            const cx = clamp(
              home.x + this.rng.range(-spread, spread),
              -EDGE_LIMIT + 16,
              EDGE_LIMIT - 16,
            );
            const cz = clamp(
              home.z + this.rng.range(-spread, spread),
              -EDGE_LIMIT + 16,
              EDGE_LIMIT - 16,
            );
            const sample = this.terrain.sampleAt(cx, cz);
            const distSpawn = Math.hypot(cx - this.spawnX, cz - this.spawnZ);
            if (
              sample.waterDepth === 0 &&
              sample.slope <= species.maxSlope * 0.85 &&
              Math.hypot(cx - this.volcanoX, cz - this.volcanoZ) > VOLCANO_EXCLUDE_RADIUS + 8 &&
              distSpawn > SPAWN_CAMERA_CLEARANCE &&
              !this.flora.isBlockedByTree(cx, cz, species.bodyRadiusM)
            ) {
              x = cx;
              z = cz;
              break;
            }
          }
        }

        const record = this.spawnAnimal(
          species,
          sIdx,
          home.herdId,
          x,
          z,
          stage,
          home.x,
          home.z,
          waterLevel,
        );
        if (record !== null) {
          record.hunger = this.rng.range(0.05, 0.38);
          record.thirst = this.rng.range(0.05, 0.34);
          record.energy = this.rng.range(0.55, 0.96);
          record.reproCooldown = this.rng.range(45, species.reproCooldownSeconds * 0.85);
          record.stateTimer = this.rng.range(2.0, 9.0);
        }
      }
    }
  }

  private findInitialHomeSpot(
    species: FaunaSpeciesConfig,
    waterLevel: number,
    groupIndex: number,
    groupCount: number,
  ): { x: number; z: number } {
    if (species.locomotion === 'flying') {
      const angle =
        (groupIndex / Math.max(1, groupCount)) * Math.PI * 2 + this.rng.range(-0.3, 0.3);
      return {
        x: this.lakeX + Math.cos(angle) * this.lakeRadius * 0.9,
        z: this.lakeZ + Math.sin(angle) * this.lakeRadius * 0.9,
      };
    }

    const baseAngle =
      (groupIndex / Math.max(1, groupCount)) * Math.PI * 2 + this.rng.range(-0.45, 0.45);
    const preferredMin = species.diet === 'carnivore' ? 88 : 66;
    const preferredMax = species.diet === 'carnivore' ? 165 : 148;

    for (let attempt = 0; attempt < 40; attempt += 1) {
      const angle = baseAngle + attempt * 0.22;
      const dist = this.rng.range(preferredMin, preferredMax);
      const cx = clamp(this.lakeX + Math.cos(angle) * dist, -EDGE_LIMIT + 22, EDGE_LIMIT - 22);
      const cz = clamp(this.lakeZ + Math.sin(angle) * dist, -EDGE_LIMIT + 22, EDGE_LIMIT - 22);
      const sample = this.terrain.sampleAt(cx, cz);
      const summitDist = Math.hypot(cx - this.volcanoX, cz - this.volcanoZ);
      const spawnDist = Math.hypot(cx - this.spawnX, cz - this.spawnZ);

      if (
        sample.waterDepth === 0 &&
        sample.height > waterLevel + 0.8 &&
        sample.height < VOLCANO_MAX_HEIGHT - 2 &&
        sample.slope <= species.maxSlope * 0.8 &&
        summitDist > VOLCANO_EXCLUDE_RADIUS + 14 &&
        spawnDist > SPAWN_CAMERA_CLEARANCE + 6 &&
        !this.flora.isBlockedByTree(cx, cz, species.bodyRadiusM)
      ) {
        return { x: cx, z: cz };
      }
    }

    return {
      x: clamp(this.spawnX + 26, -EDGE_LIMIT + 24, EDGE_LIMIT - 24),
      z: clamp(this.spawnZ + 22, -EDGE_LIMIT + 24, EDGE_LIMIT - 24),
    };
  }

  private spawnAnimal(
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    herdId: number,
    x: number,
    z: number,
    ageStage: FaunaAgeStage,
    territoryX: number,
    territoryZ: number,
    waterLevel: number,
  ): FaunaRecord | null {
    if (this.freeCount <= 0) {
      return null;
    }

    this.freeCount -= 1;
    const slotId = this.freeStack[this.freeCount];
    const record = this.pool[slotId];

    const groundY = this.terrain.getHeightAt(x, z);
    const y =
      species.locomotion === 'flying'
        ? Math.max(groundY, waterLevel) + this.rng.range(15, 30)
        : groundY;

    const adultScale = this.rng.range(0.92, 1.08);
    let ageSeconds = 0;
    let scale = adultScale;
    if (ageStage === 'juvenile') {
      ageSeconds = this.rng.range(0, species.adultAgeSeconds * 0.6);
      scale = lerp(0.56, adultScale, ageSeconds / Math.max(1, species.adultAgeSeconds));
    } else if (ageStage === 'adult') {
      ageSeconds = this.rng.range(species.adultAgeSeconds, species.lifespanSeconds * 0.65);
      scale = adultScale;
    } else {
      ageSeconds = this.rng.range(species.lifespanSeconds * 0.78, species.lifespanSeconds * 0.92);
      scale = clamp(adultScale * 0.98, 0.94, 1.05);
    }

    const nextGen = ((this.slotGeneration[slotId] + 1) >>> 0) || 1;
    this.slotGeneration[slotId] = nextGen;
    this.slotTargetGen[slotId] = 0;
    this.slotTargetScale[slotId] = adultScale;

    this.routes.delete(slotId);
    record.mind = newMemory(this.rng.seed, ++this.serial);
    record.generation = nextGen;
    record.active = true;
    record.speciesId = species.id;
    record.herdId = herdId;
    record.x = x;
    record.y = y;
    record.z = z;
    record.vx = 0;
    record.vz = 0;
    record.turnRate = record.lookTurn = record.tailTurn = 0;
    record.heading = this.rng.range(-Math.PI, Math.PI);
    record.pitch = 0;
    record.bank = 0;
    record.scale = scale;
    record.hueShift = this.rng.range(-0.06, 0.06);
    record.state = 'wander';
    record.stateTimer = this.rng.range(2, 7);
    record.animPhase = this.rng.range(0, Math.PI * 2);
    record.stridePhase = record.animPhase / (Math.PI * 2);
    record.ageStage = ageStage;
    record.ageSeconds = ageSeconds;
    record.hunger = 0.12;
    record.thirst = 0.12;
    record.energy = 0.9;
    record.health = 1.0;
    record.decayProgress = 0;
    record.reproCooldown = species.reproCooldownSeconds * 0.65;
    record.satiatedCooldown = 0;
    record.territoryX = territoryX;
    record.territoryZ = territoryZ;
    record.targetX = x + Math.sin(record.heading) * 18;
    record.targetZ = z + Math.cos(record.heading) * 18;
    record.targetY = y;
    record.targetAnimalId = -1;
    record.targetAnimalGen = 0;
    record.targetPlantId = -1;

    this.slotSpeciesIdx[slotId] = speciesIdx;
    this.slotAlertTimer[slotId] = 0;
    this.slotDefenseTimer[slotId] = 0;
    this.slotDefenseCooldown[slotId] = 0;
    this.slotDeterredTargetId[slotId] = -1;
    this.slotDeterredTargetGen[slotId] = 0;
    this.slotDeterredTimer[slotId] = 0;
    this.slotStalking[slotId] = 0;
    this.slotPackRole[slotId] = 0;
    this.slotWaterKind[slotId] = 'lake';
    this.slotThermalPhase[slotId] = this.rng.range(0, Math.PI * 2);
    this.slotThermalDir[slotId] = this.rng.chance(0.5) ? 1 : -1;
    this.slotThermalIndex[slotId] =
      this.thermalSpots.length > 0 ? Math.floor(this.rng.range(0, this.thermalSpots.length)) : 0;

    const pos = this.activeCount;
    this.activeIndices[pos] = slotId;
    this.activePos[slotId] = pos;
    this.activeCount += 1;

    this.speciesActiveCounts[speciesIdx] += 1;
    this.speciesLivingCounts[speciesIdx] += 1;

    return record;
  }

  private deactivateAnimal(slotId: number): void {
    const record = this.pool[slotId];
    if (!record.active) {
      return;
    }

    const speciesIdx = this.slotSpeciesIdx[slotId];
    if (speciesIdx >= 0) {
      this.speciesActiveCounts[speciesIdx] = Math.max(0, this.speciesActiveCounts[speciesIdx] - 1);
      if (record.state !== 'die') {
        this.speciesLivingCounts[speciesIdx] = Math.max(
          0,
          this.speciesLivingCounts[speciesIdx] - 1,
        );
      }
    }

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

    // Invalidate references before a pooled slot can become a different animal.
    for (const other of this.pool) {
      if (other.targetAnimalId === slotId) {
        this.clearTargetAnimal(other);
      }
      if (this.slotDeterredTargetId[other.id] === slotId) {
        this.slotDeterredTargetId[other.id] = -1;
        this.slotDeterredTargetGen[other.id] = 0;
      }
    }
    record.active = false;
    this.clearTargetAnimal(record);
    this.slotSpeciesIdx[slotId] = -1;
    this.slotAlertTimer[slotId] = 0;
    this.slotDefenseTimer[slotId] = 0;
    this.slotDefenseCooldown[slotId] = 0;
    this.slotDeterredTargetId[slotId] = -1;
    this.slotDeterredTargetGen[slotId] = 0;
    this.slotDeterredTimer[slotId] = 0;
    this.slotStalking[slotId] = 0;
    this.slotPackRole[slotId] = 0;
    this.slotWaterKind[slotId] = 'lake';
    this.slotTargetScale[slotId] = 1;
    this.slotThermalPhase[slotId] = 0;
    this.slotThermalDir[slotId] = 1;
    this.slotThermalIndex[slotId] = 0;

    this.freeStack[this.freeCount] = slotId;
    this.freeCount += 1;
  }
}

export function createEmptyRecord(id: number): FaunaRecord {
  return {
    id,
    generation: 0,
    mind: newMemory('', 0),
    active: false,
    speciesId: '',
    herdId: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    heading: 0,
    turnRate: 0,
    lookTurn: 0,
    tailTurn: 0,
    pitch: 0,
    bank: 0,
    scale: 1,
    hueShift: 0,
    state: 'wander',
    stateTimer: 0,
    animPhase: 0,
    stridePhase: 0,
    ageStage: 'adult',
    ageSeconds: 0,
    hunger: 0,
    thirst: 0,
    energy: 1,
    health: 1,
    decayProgress: 0,
    reproCooldown: 0,
    satiatedCooldown: 0,
    territoryX: 0,
    territoryZ: 0,
    targetX: 0,
    targetZ: 0,
    targetY: 0,
    targetAnimalId: -1,
    targetAnimalGen: 0,
    targetPlantId: -1,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function isAmbushPredator(speciesId: string): boolean {
  return (
    speciesId === 'allosaurus' ||
    speciesId === 'tyrannosaurus' ||
    speciesId === 'herrerasaurus' ||
    speciesId === 'postosuchus'
  );
}

function isSmallPackCarnivore(speciesId: string): boolean {
  return speciesId === 'compsognathus' || speciesId === 'coelophysis';
}

function isDefensiveHerbivore(record: FaunaRecord): boolean {
  if (record.health <= 0.65) {
    return false;
  }
  const id = record.speciesId;
  if (id === 'ankylosaurus' || id === 'triceratops' || id === 'stegosaurus') {
    return record.ageStage !== 'juvenile';
  }
  if (id === 'brachiosaurus') {
    return record.ageStage === 'adult';
  }
  return false;
}
