import { cornerSpeed, immersion, settle, steer, steerShore, wrapAngle } from './steering';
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
import { chooseNestKindForSpecies, parentOfNest, stepNestIncubation } from './nests';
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
  HabitatAnchors,
  HabitatSite,
  NestKind,
  NestRecord,
  QualityPresetConfig,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import { getFloraSpecies } from '../flora/speciesRegistry';
import type { TerrainSystem } from '../world/terrain';
import { getFaunaSpeciesForEra } from './faunaRegistry';

const POOL_CAPACITY = 116;
const EDGE_LIMIT = 236;
const VOLCANO_EXCLUDE_RADIUS = 30;
const VOLCANO_MAX_HEIGHT = 36;
const SPAWN_CAMERA_CLEARANCE = 11;
const DECAY_DURATION_SECONDS = 90;
const LOD_THROTTLE_DISTANCE = 140;
const MAX_SUBSTEP_SECONDS = 0.5;
const MIGRATION_CHECK_INTERVAL = 6.0;
const MIGRATION_COOLDOWN_SECONDS = 42.0;
const MAX_ACTIVE_NESTS = 8;
const INITIAL_NEST_PROGRESS: readonly number[] = [0.22, 0.56, 0.84];
const EMPTY_HABITAT_ANCHORS: HabitatAnchors = {
  shelters: [],
  dens: [],
  basking: [],
  roosts: [],
  nesting: [],
};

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

interface SwimSpot {
  x: number;
  z: number;
  groundY: number;
  depth: number;
  basinId: number;
}

interface BaskSpot {
  x: number;
  z: number;
  groundY: number;
  waterX: number;
  waterZ: number;
}

/**
 * Autonomous Mesozoic fauna ecosystem simulator backed by a pre-allocated
 * 116-slot record pool. Drives an 8-state behavioral machine with herd/flock
 * dynamics, predator-prey ecology, non-fatal herbivore browsing, flying
 * pterosaur foraging, aquatic & semiaquatic freshwater navigation,
 * terrain/water/trunk avoidance, distant AI LOD throttling, and
 * anti-extinction edge migrations.
 *
 * Heading convention: `0` faces `+Z`; forward vector is `(sin(heading), cos(heading))`.
 */
export class FaunaSimulation {
  readonly speciesList: readonly FaunaSpeciesConfig[];

  private readonly terrain: TerrainSystem;
  private readonly flora: FloraSimulation;
  private readonly habitats: HabitatAnchors;
  private readonly rng: SeededRandom;
  private readonly herdRng: SeededRandom;
  private readonly nestRng: SeededRandom;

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
  // Keep the chosen bypass direction briefly, without changing the animal's actual goal.
  private readonly bypassHeading = new Float32Array(POOL_CAPACITY);
  private readonly bypassTime = new Float32Array(POOL_CAPACITY);
  private readonly slotStalking = new Uint8Array(POOL_CAPACITY);
  private readonly slotPackRole = new Int8Array(POOL_CAPACITY);
  private readonly slotWaterKind: WaterSpotKind[] = new Array<WaterSpotKind>(POOL_CAPACITY).fill('lake');
  private readonly slotTargetScale = new Float32Array(POOL_CAPACITY);
  private readonly slotThermalPhase = new Float32Array(POOL_CAPACITY);
  private readonly slotThermalDir = new Int8Array(POOL_CAPACITY);
  private readonly slotThermalIndex = new Int8Array(POOL_CAPACITY);
  private readonly slotSwimBasin = new Int16Array(POOL_CAPACITY);
  private readonly slotBreathTimer = new Float32Array(POOL_CAPACITY);
  private readonly slotBreathWindow = new Float32Array(POOL_CAPACITY);
  private readonly slotBaskCooldown = new Float32Array(POOL_CAPACITY);
  private readonly slotBaskWaterX = new Float32Array(POOL_CAPACITY);
  private readonly slotBaskWaterZ = new Float32Array(POOL_CAPACITY);
  private readonly slotBaskNoted = new Uint8Array(POOL_CAPACITY);
  private readonly speciesLivingCounts: Int32Array;
  private readonly speciesActiveCounts: Int32Array;
  private readonly speciesMigrationCooldown: Float32Array;
  private readonly speciesTargetCounts: Int32Array;
  private readonly herdHomes = new Map<number, { x: number; z: number }>();
  private readonly herdDirectives = new Map<number, HerdDirective>();
  private readonly packAimScratch = { x: 0, z: 0 };

  // Precomputed shoreline drinking spots, deep swim waypoints, basking sandbars,
  // lake air spots, dry roosting ridges, and thermal updrafts.
  private readonly waterSpots: WaterSpot[] = [];
  private readonly swimSpots: SwimSpot[] = [];
  private readonly lakeBasinSwimSpots: SwimSpot[] = [];
  private readonly baskSpots: BaskSpot[] = [];
  private readonly flightWaterSpots: FlightSpot[] = [];
  private readonly roostSpots: FlightSpot[] = [];
  private habitatRoostCount = 0;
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
  private nextEventId = 1;
  private lastHerdMigrationNoteTime = -Infinity;
  private elapsed = 0;
  private fish = 12;
  private readonly routes = new Map<
    number,
    { x: number; z: number; remaining: number; seconds: number; retries: number; path: ReturnType<typeof detour> }
  >();
  readonly events: {
    id: number;
    time: number;
    species: string;
    kind: string;
    serial: number;
    animalId: number;
    generation: number;
    x: number;
    y: number;
    z: number;
    targetSpecies?: string;
  }[] = [];
  private note(record: FaunaRecord, kind: string, targetSpecies?: string) {
    this.events.unshift({
      id: this.nextEventId++,
      time: this.elapsed,
      species: record.speciesId,
      kind,
      serial: record.mind.serial,
      animalId: record.id,
      generation: record.generation,
      x: record.x,
      y: record.y,
      z: record.z,
      ...(targetSpecies !== undefined ? { targetSpecies } : {}),
    });
    if (this.events.length > 32) this.events.pop();
  }

  private readonly nests: NestRecord[] = [];
  private nextNestId = 1;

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
    habitats?: HabitatAnchors,
  ) {
    this.terrain = terrain;
    this.flora = flora;
    this.habitats = habitats
      ? {
          shelters: habitats.shelters ?? [],
          dens: habitats.dens ?? [],
          basking: habitats.basking ?? [],
          roosts: habitats.roosts ?? [],
          nesting: habitats.nesting ?? [],
        }
      : EMPTY_HABITAT_ANCHORS;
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
    this.nestRng = new SeededRandom(seed).fork('fauna-nests');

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
      this.slotSwimBasin[i] = 0;
      this.slotBreathTimer[i] = 24;
      this.slotBreathWindow[i] = 0;
      this.slotBaskCooldown[i] = 0;
      this.slotBaskWaterX[i] = 0;
      this.slotBaskWaterZ[i] = 0;
      this.slotBaskNoted[i] = 0;
    }

    this.precomputeNavigationSpots();
    this.updateQualityTargets(quality);
    this.seedInitialFauna();
    this.seedInitialNests();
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
   * Returns the pre-allocated pool of 116 fauna records (active and inactive slots).
   */
  getPool(): readonly FaunaRecord[] {
    return this.pool;
  }

  /**
   * Returns the fixed capacity of the fauna record pool (116).
   */
  getPoolCapacity(): number {
    return POOL_CAPACITY;
  }

  /**
   * Returns all currently active guarded egg nests in the valley.
   */
  getNests(): readonly NestRecord[] {
    return this.nests;
  }

  /**
   * Returns the number of active guarded egg nests.
   */
  getActiveNestCount(): number {
    return this.nests.length;
  }

  /**
   * Returns the active guarded nest owned by the animal with the given `serial`,
   * or null if the animal is not currently guarding a nest.
   */
  getNestForAnimal(serial: number): NestRecord | null {
    if (serial <= 0) {
      return null;
    }
    for (let i = 0; i < this.nests.length; i += 1) {
      const nest = this.nests[i];
      if (nest.parentASerial === serial || nest.parentBSerial === serial) {
        return nest;
      }
    }
    return null;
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
      this.slotSwimBasin[i] = 0;
      this.slotBreathTimer[i] = 0;
      this.slotBreathWindow[i] = 0;
      this.slotBaskCooldown[i] = 0;
      this.slotBaskWaterX[i] = 0;
      this.slotBaskWaterZ[i] = 0;
      this.slotBaskNoted[i] = 0;
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
    }
    this.freeCount = POOL_CAPACITY;
    this.activeCount = 0;
    this.speciesLivingCounts.fill(0);
    this.speciesActiveCounts.fill(0);
    this.speciesMigrationCooldown.fill(0);
    this.nests.length = 0;
    this.nextNestId = 1;
    this.herdHomes.clear();
    this.herdDirectives.clear();
  }

  private stepFixed(dt: number, env: FaunaEnvironmentInput): void {
    this.tickCount += 1;
    this.elapsed += dt;
    this.updateNests(dt, env);
    this.fish = Math.min(18, this.fish + dt * 0.08 * (1 + env.rainIntensity));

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
        } else if (species.locomotion === 'aquatic') {
          const groundY = this.terrain.getHeightAt(record.x, record.z);
          record.y = lerp(record.y, groundY + 0.12, Math.min(1, dt * 1.4));
          record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 3));
        } else if (species.locomotion === 'semiaquatic') {
          const groundY = this.terrain.getHeightAt(record.x, record.z);
          record.y = lerp(record.y, groundY, Math.min(1, dt * 2.2));
          record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 4));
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
      if (this.slotBaskCooldown[slotId] > 0) {
        this.slotBaskCooldown[slotId] = Math.max(0, this.slotBaskCooldown[slotId] - dt);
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
      if (species.locomotion === 'aquatic') {
        record.thirst = 0;
      } else if (
        species.locomotion === 'semiaquatic' &&
        env.waterLevel - this.terrain.getHeightAt(record.x, record.z) > 0.18
      ) {
        record.thirst = Math.max(0, record.thirst - dt * 0.1);
      } else {
        record.thirst = clamp01(
          record.thirst + species.thirstRatePerSec * sleepMult * thirstMult * dt,
        );
      }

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
      const lastState = record.state;
      this.bypassTime[slotId] = Math.max(0, this.bypassTime[slotId] - dt);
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
      } else if (species.locomotion === 'aquatic') {
        this.updateAquaticAnimal(
          record,
          species,
          speciesIdx,
          dt,
          env,
          sightScale,
          isNight,
          allowHeavyQuery,
        );
      } else if (species.locomotion === 'semiaquatic') {
        this.updateSemiaquaticAnimal(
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

      if (record.state !== lastState) {
        this.bypassTime[slotId] = 0;
        this.routes.delete(slotId);
      }
      if (record.heading === lastHeading) {
        settle(record, dt);
        if (record.vx === 0 && record.vz === 0) record.bank *= Math.exp(-5 * dt);
      }

      if (species.locomotion !== 'flying' && species.locomotion !== 'aquatic') {
        const isBipedStride =
          species.locomotion === 'biped' || species.archetype === 'spinosaurus';
        const stride = strideMetres(species.id, species.bodyHeightM, isBipedStride);
        const distance = Math.hypot(record.x - lastX, record.z - lastZ);
        record.stridePhase =
          (record.stridePhase + distance / Math.max(0.01, stride * record.scale)) % 1;
      }
      // Advance animation stride/wing/flipper cycle phase proportional to ground speed.
      const speed = Math.hypot(record.vx, record.vz);
      const strideRate =
        species.locomotion === 'flying'
          ? record.state === 'sleep' && speed < 0.5
            ? 0.4
            : 4.2 + speed * 0.12
          : species.locomotion === 'aquatic'
            ? record.state === 'sleep'
              ? 0.9
              : 1.6 + speed * 0.62
            : record.state === 'sleep' && speed < 0.25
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

        // A chase can outlast the initial alarm. Do not briefly resume wandering.
        if (safe && threat.state === 'hunt' && this.getTargetAnimal(threat) === record &&
            dist < species.sightRangeM) {
          safe = false;
          record.stateTimer = 2;
        }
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
          record.hunger > 0.88
        ) {
          this.enterWander(record, species);
        } else if (record.stateTimer <= 0) {
          // Reassess the weather under cover without taking a step back into the storm.
          if (computeDiurnalDrives(species, env).preferStormShelter) record.stateTimer = 8;
          else this.enterWander(record, species);
        }
        return;
      }

      if (record.mind.intent === 'denRest' && env.rainIntensity >= 0.42) {
        if (record.thirst > 0.88 || record.hunger > 0.88) {
          this.enterWander(record, species);
        } else if (record.stateTimer <= 0) {
          record.stateTimer = 8;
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
        const laidNest = this.completeReproduction(record, mate, species, speciesIdx, env.waterLevel);
        this.enterWander(record, species);
        if (laidNest !== null) {
          this.assignGuardNestTarget(record, species, laidNest, env.waterLevel);
        }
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
        if (!next) return;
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
      // Face the resource before lowering the head. Standing in water needs no pivot.
      if (!atWater && distance > 0.15) {
        const face = Math.atan2(record.targetX - record.x, record.targetZ - record.z);
        steer(record, face, species.turnSpeedRadps, dt);
        if (Math.abs(wrapAngle(face - record.heading)) > 0.45) return;
      }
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
        (species.locomotion !== 'flying' &&
          (targetSpecies.locomotion === 'flying' || targetSpecies.locomotion === 'aquatic')) ||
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
        this.note(record, 'hunt', target.speciesId);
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
      // Separate entry and exit distances prevent gait flicker at striking range.
      const stalking = isAmbush && packRole === 0 && !preyFleeingMe &&
        dist > (this.slotStalking[record.id] ? 20 : 24);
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

      record.targetX = aimX;
      record.targetZ = aimZ;
      this.moveTerrestrialToward(record, species, aimX, aimZ, chaseSpeed, dt, env.waterLevel);
      return;
    }

    if (record.mind.scanning > 0 && record.thirst < 0.78 && record.hunger < 0.8) {
      record.vx = record.vz = 0;
      return;
    }

    const drives = computeDiurnalDrives(species, env);

    // Arriving at a rock shelter, predator den, or tall canopy tree -> settle into sheltered/den/shade rest.
    if (
      (record.mind.intent === 'seekShelter' ||
        record.mind.intent === 'shadeRest' ||
        record.mind.intent === 'denRest') &&
      Math.hypot(record.targetX - record.x, record.targetZ - record.z) < 6.0
    ) {
      if (record.mind.intent === 'seekShelter' && drives.preferStormShelter) {
        this.stormSheltersTaken += 1;
        this.note(record, 'shelter');
        this.enterSleep(record, false, 'shelter');
        return;
      }
      if (
        record.mind.intent === 'denRest' &&
        (drives.preferDenRest || isNight) &&
        record.hunger < 0.78 &&
        record.thirst < 0.78
      ) {
        this.enterSleep(record, isNight, 'denRest');
        return;
      }
      if (record.mind.intent === 'shadeRest' && drives.preferShadeRest &&
          record.energy < 0.9 && record.hunger < 0.78 && record.thirst < 0.78) {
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
      const shelterTarget = this.findShelterTarget(record, species, env.waterLevel, true);
      if (shelterTarget !== null) {
        if (Math.hypot(shelterTarget.x - record.x, shelterTarget.z - record.z) < 6.0) {
          this.stormSheltersTaken += 1;
          this.note(record, 'shelter');
          this.enterSleep(record, false, 'shelter');
          return;
        }
        record.mind.intent = 'seekShelter';
        record.targetX = shelterTarget.x;
        record.targetZ = shelterTarget.z;
        record.stateTimer = this.travelBudget(record, species);
      }
    }

    // Parent guarding its active nest: stay attentively outside the nest rim until timer expires.
    if (record.mind.intent === 'guardNest') {
      const ownNest = this.getNestForAnimal(record.mind.serial);
      if (ownNest === null || record.hunger >= 0.72 || record.thirst >= 0.72) {
        record.mind.intent = 'none';
        record.stateTimer = 0;
      } else {
        const bounds = this.getNestGuardBounds(species, ownNest.radius);
        const distToNest = Math.hypot(ownNest.x - record.x, ownNest.z - record.z);
        const distToGuardPt = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
        if (
          distToNest >= bounds.minDist * 0.9 &&
          distToNest <= bounds.maxDist + 0.5 &&
          distToGuardPt <= Math.max(2.0, species.bodyRadiusM * 1.25)
        ) {
          record.vx = 0;
          record.vz = 0;
          record.y = this.terrain.getHeightAt(record.x, record.z);
          record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
          const faceNest = Math.atan2(ownNest.x - record.x, ownNest.z - record.z);
          steer(record, faceNest, species.turnSpeedRadps * 0.7, dt);
          if (record.stateTimer > 0) {
            return;
          }
        }
      }
    }

    // End a leg within one stride of the waypoint, including on light-query ticks.
    const arrived = Math.hypot(record.targetX - record.x, record.targetZ - record.z) <=
      Math.max(1.2, species.bodyRadiusM, species.walkSpeedMps * dt * 1.2);
    if (arrived) {
      record.vx = record.vz = 0;
      if (record.stateTimer > 0 && record.thirst < 0.78 && record.hunger < 0.8) {
        record.stateTimer = 0;
        record.mind.scanning = 0.7 + (record.id % 5) * 0.15;
        return;
      }
      record.stateTimer = 0;
      if (!allowHeavyQuery) return;
    }

    // Wander state: evaluate structured diurnal drives and select next purposeful behavior.
    if (allowHeavyQuery && record.stateTimer <= 0) {
      // 1. Storm sheltering if heavy rain persists (dens/shelters prioritized over canopy).
      if (drives.preferStormShelter && record.hunger < 0.82 && record.thirst < 0.82) {
        const shelterTarget = this.findShelterTarget(record, species, env.waterLevel, true);
        if (shelterTarget !== null) {
          if (Math.hypot(shelterTarget.x - record.x, shelterTarget.z - record.z) < 6.0) {
            this.stormSheltersTaken += 1;
            this.note(record, 'shelter');
            this.enterSleep(record, false, 'shelter');
            return;
          }
          record.mind.intent = 'seekShelter';
          record.targetX = shelterTarget.x;
          record.targetZ = shelterTarget.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 2. Sleep when tired, bedding down at night, or resting in a predator den / shade during hot midday.
      const exhausted = record.energy < 0.24 && record.thirst < 0.86 && record.hunger < 0.86;
      const nightRest =
        drives.isNightRestWindow &&
        record.energy <= (isHerbivore ? 1.0 : drives.sleepEnergyMax) &&
        record.hunger < (isCarnivore ? 0.42 : 0.78) &&
        record.thirst < 0.78 &&
        this.rng.chance(drives.sleepChance);
      if (exhausted || nightRest) {
        if (isCarnivore && record.hunger < 0.48 && record.thirst < 0.72) {
          const den = this.findHabitatSiteTarget(
            record,
            species,
            env.waterLevel,
            this.habitats.dens,
            130,
          );
          if (den !== null) {
            const denDist = Math.hypot(den.x - record.x, den.z - record.z);
            if (denDist < 6.5) {
              this.enterSleep(record, isNight, 'denRest');
              return;
            }
            if (record.energy > 0.15 || denDist < 28) {
              record.mind.intent = 'denRest';
              record.targetX = den.x;
              record.targetZ = den.z;
              record.stateTimer = this.travelBudget(record, species);
              return;
            }
          }
        }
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

      // 4.5. Parents with an active nest prefer returning within 4-8m to attend & guard it.
      if (record.hunger < 0.72 && record.thirst < 0.72 && record.energy > 0.26) {
        const ownNest = this.getNestForAnimal(record.mind.serial);
        if (ownNest !== null) {
          this.assignGuardNestTarget(record, species, ownNest, env.waterLevel);
          return;
        }
      }

      // 5. Midday shade/den rest when fed & hydrated during peak sun heat.
      if (
        drives.preferShadeRest &&
        record.hunger < 0.48 &&
        record.thirst < 0.50 &&
        record.energy < drives.sleepEnergyMax &&
        this.rng.chance(drives.sleepChance)
      ) {
        if (isCarnivore) {
          const den = this.findHabitatSiteTarget(
            record,
            species,
            env.waterLevel,
            this.habitats.dens,
            130,
          );
          if (den !== null) {
            if (Math.hypot(den.x - record.x, den.z - record.z) < 6.5) {
              this.enterSleep(record, false, 'denRest');
              return;
            }
            record.mind.intent = 'denRest';
            record.targetX = den.x;
            record.targetZ = den.z;
            record.stateTimer = this.travelBudget(record, species);
            return;
          }
        }
        const shelter = this.findShelterTarget(record, species, env.waterLevel, false);
        if (shelter !== null) {
          if (Math.hypot(shelter.x - record.x, shelter.z - record.z) < 7.5) {
            this.enterSleep(record, false, 'shadeRest');
            return;
          }
          record.mind.intent = 'shadeRest';
          record.targetX = shelter.x;
          record.targetZ = shelter.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 6. Reproduce when mature, healthy, fed, not already guarding a nest, and below population ceiling.
      if (
        record.ageStage === 'adult' &&
        record.reproCooldown <= 0 &&
        record.hunger < 0.48 &&
        record.thirst < 0.52 &&
        record.energy > 0.42 &&
        record.health > 0.7 &&
        this.getNestForAnimal(record.mind.serial) === null &&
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
      if (record.stateTimer <= 0 || (record.mind.scanning > 0 && record.thirst < 0.78 && record.hunger < 0.8)) {
        record.vx = record.vz = 0;
        return;
      }
    }

    const travelBoost =
      record.mind.intent === 'seekShelter'
        ? 1.24
        : record.mind.intent === 'seasonalMigrate' || record.mind.intent === 'herdMigrate'
          ? 1.08
          : 1.0;

    const next = this.resourceWaypoint(record, species, env.waterLevel, dt);
    if (!next) return;
    this.moveTerrestrialToward(
      record,
      species,
      next.x,
      next.z,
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

  private updateAquaticAnimal(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    dt: number,
    env: FaunaEnvironmentInput,
    _sightScale: number,
    isNight: boolean,
    allowHeavyQuery: boolean,
  ): void {
    const basinId = this.slotSwimBasin[record.id];
    const waterLevel = env.waterLevel;

    // Flee state: dive deeper and swim swiftly away from predators/hazards inside deep water.
    if (record.state === 'flee') {
      this.slotBreathWindow[record.id] = 0;
      const threat = this.getTargetAnimal(record);
      if (record.targetAnimalId >= 0 && threat === undefined) {
        this.clearTargetAnimal(record);
      }
      let fleeX = record.targetX;
      let fleeZ = record.targetZ;
      let safe = record.stateTimer <= 0;

      if (threat !== undefined && threat.state !== 'die') {
        const dist = Math.hypot(record.x - threat.x, record.z - threat.z);
        if (dist > species.sightRangeM * 1.1 && record.stateTimer < 3.5) {
          safe = true;
        } else {
          const escapeSpot = this.pickEscapeSwimSpot(record, threat.x, threat.z, waterLevel, basinId);
          if (escapeSpot !== null) {
            fleeX = escapeSpot.x;
            fleeZ = escapeSpot.z;
            record.targetX = fleeX;
            record.targetZ = fleeZ;
          }
        }
      }

      if (safe) {
        this.enterWander(record, species);
        return;
      }

      const groundAtTarget = this.terrain.getHeightAt(fleeX, fleeZ);
      const diveY = clamp(
        groundAtTarget + 0.95,
        groundAtTarget + 0.8,
        Math.max(groundAtTarget + 0.8, waterLevel - 0.9),
      );
      record.targetY = diveY;
      this.moveAquaticToward(
        record,
        species,
        fleeX,
        diveY,
        fleeZ,
        species.runSpeedMps * (record.energy < 0.14 ? 0.78 : 1.0),
        dt,
        waterLevel,
        false,
      );
      return;
    }

    // Sleep state: slow, buoyant mid-water drift in deep basin.
    if (record.state === 'sleep') {
      this.slotBreathWindow[record.id] = 0;
      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (dist < 6 || !this.isDeepWaterNavigable(record.targetX, record.targetZ, waterLevel, 2.0)) {
        const spot = this.pickCruiseSwimSpot(record, waterLevel, basinId);
        if (spot !== null) {
          record.targetX = spot.x;
          record.targetZ = spot.z;
        }
      }
      const gHere = this.terrain.getHeightAt(record.x, record.z);
      const restY = clamp(
        waterLevel - Math.max(1.6, (waterLevel - gHere) * 0.42),
        gHere + 0.8,
        Math.max(gHere + 0.8, waterLevel - 0.8),
      );
      record.targetY = restY;
      this.moveAquaticToward(
        record,
        species,
        record.targetX,
        restY,
        record.targetZ,
        species.walkSpeedMps * 0.25,
        dt,
        waterLevel,
        false,
      );
      if (record.stateTimer <= 0 || record.energy >= 0.9 || record.hunger > 0.82) {
        this.enterWander(record, species);
      }
      return;
    }

    // Graze state: dive to hunt schooling fish in deep river/lagoon channels.
    if (record.state === 'graze') {
      this.slotBreathWindow[record.id] = 0;
      if (
        record.stateTimer <= 0 ||
        !this.isDeepWaterNavigable(record.targetX, record.targetZ, waterLevel, 2.0)
      ) {
        this.enterWander(record, species);
        return;
      }

      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      const groundTarget = this.terrain.getHeightAt(record.targetX, record.targetZ);
      const depthTarget = Math.max(0, waterLevel - groundTarget);
      const huntY = clamp(
        waterLevel - Math.min(depthTarget - 0.85, Math.max(2.2, depthTarget * 0.65)),
        groundTarget + 0.8,
        Math.max(groundTarget + 0.8, waterLevel - 0.85),
      );
      record.targetY = huntY;

      if (dist > 5.2) {
        record.mind.feeding = 0;
        this.moveAquaticToward(
          record,
          species,
          record.targetX,
          huntY,
          record.targetZ,
          species.walkSpeedMps * 1.28,
          dt,
          waterLevel,
          false,
        );
        return;
      }

      // Circle smoothly while snatching fish underwater.
      record.mind.feeding += dt;
      this.moveAquaticToward(
        record,
        species,
        record.targetX,
        huntY,
        record.targetZ,
        species.walkSpeedMps * 0.52,
        dt,
        waterLevel,
        false,
      );
      if (record.mind.feeding >= 1.5) {
        this.fish = Math.max(0, this.fish - 0.45);
        record.hunger = Math.max(0, record.hunger - 0.62);
        record.energy = clamp01(record.energy + 0.08);
        record.mind.food = { x: record.x, z: record.z, ttl: 260 };
        this.grazesCompleted += 1;
        this.note(record, 'fish');
        this.enterWander(record, species);
      }
      return;
    }

    // Reproduce state: meet an adult mate in deep water.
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
      if (dist <= 6.0) {
        this.completeReproduction(record, mate, species, speciesIdx, waterLevel);
        this.enterWander(record, species);
      } else {
        this.moveAquaticToward(
          record,
          species,
          mate.x,
          mate.y,
          mate.z,
          species.walkSpeedMps * 1.05,
          dt,
          waterLevel,
          false,
        );
      }
      return;
    }

    // Wander state: cruise deep 3D paths with periodic brief surface breaths.
    record.mind.intent = 'patrol';
    if (this.slotBreathWindow[record.id] > 0) {
      this.slotBreathWindow[record.id] = Math.max(0, this.slotBreathWindow[record.id] - dt);
    } else {
      this.slotBreathTimer[record.id] -= dt;
      if (this.slotBreathTimer[record.id] <= 0) {
        this.slotBreathWindow[record.id] = 2.6;
        this.slotBreathTimer[record.id] = this.rng.range(20, 36);
      }
    }
    const isBreathing = this.slotBreathWindow[record.id] > 0;

    const distToTarget = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
    if (
      (allowHeavyQuery && record.stateTimer <= 0) ||
      distToTarget < 6.5 ||
      !this.isDeepWaterNavigable(record.targetX, record.targetZ, waterLevel, 2.0)
    ) {
      if (allowHeavyQuery && record.hunger > 0.34) {
        const huntSpot = this.pickCruiseSwimSpot(record, waterLevel, basinId);
        if (huntSpot !== null) {
          record.state = 'graze';
          record.mind.intent = 'forage';
          record.mind.feeding = 0;
          record.targetX = huntSpot.x;
          record.targetZ = huntSpot.z;
          record.targetY = clamp(
            huntSpot.groundY + Math.max(0.85, (waterLevel - huntSpot.groundY) * 0.32),
            huntSpot.groundY + 0.8,
            Math.max(huntSpot.groundY + 0.8, waterLevel - 0.85),
          );
          record.stateTimer = this.rng.range(18, 32);
          return;
        }
      }

      if (
        allowHeavyQuery &&
        (record.energy < 0.24 ||
          (isNight && record.energy < 0.78 && record.hunger < 0.7 && this.rng.chance(0.45)))
      ) {
        this.enterSleep(record, isNight, 'none');
        return;
      }

      if (
        allowHeavyQuery &&
        record.ageStage === 'adult' &&
        record.reproCooldown <= 0 &&
        record.hunger < 0.5 &&
        record.energy > 0.45 &&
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
          record.stateTimer = 24;
          return;
        }
      }

      const nextSpot = this.pickCruiseSwimSpot(record, waterLevel, basinId);
      if (nextSpot !== null) {
        record.targetX = nextSpot.x;
        record.targetZ = nextSpot.z;
        const minSub = nextSpot.groundY + 0.8;
        const maxSub = Math.max(minSub, waterLevel - 0.8);
        record.targetY = lerp(minSub, maxSub, this.rng.range(0.22, 0.82));
      }
      record.stateTimer = this.rng.range(6, 14);
    }

    const gHere = this.terrain.getHeightAt(record.x, record.z);
    const desiredY = isBreathing
      ? Math.max(gHere + 0.8, waterLevel - 0.35)
      : record.targetY;
    this.moveAquaticToward(
      record,
      species,
      record.targetX,
      desiredY,
      record.targetZ,
      species.walkSpeedMps,
      dt,
      waterLevel,
      isBreathing,
    );
  }

  private updateSemiaquaticAnimal(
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
    const waterLevel = env.waterLevel;
    const isCarnivore = species.diet === 'carnivore';
    const isHerbivore = species.diet === 'herbivore';
    const isSpinosaurus = species.archetype === 'spinosaurus';

    // Flee state (escaping predators or disaster hazards).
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
        if (dist > species.sightRangeM * 1.15 && record.stateTimer < 3.5) {
          safe = true;
        } else if (isHerbivore && waterLevel - this.terrain.getHeightAt(record.x, record.z) > 1.2) {
          // Safe in deep water away from terrestrial predators.
          safe = dist > 16;
        } else {
          const inv = dist > 0.01 ? 1 / dist : 0;
          fleeX = clamp(record.x + dx * inv * 34, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
          fleeZ = clamp(record.z + dz * inv * 34, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
          record.targetX = fleeX;
          record.targetZ = fleeZ;
        }
      }

      if (safe) {
        this.enterWander(record, species);
        return;
      }

      this.moveSemiaquaticToward(
        record,
        species,
        fleeX,
        fleeZ,
        species.runSpeedMps * rainSlow * (record.energy < 0.14 ? 0.76 : 1.0),
        dt,
        waterLevel,
        false,
      );
      return;
    }

    // Sleep / basking state: haul out onto a gentle sunny dry sandbar (waterDepth === 0) and rest.
    if (record.state === 'sleep') {
      const groundY = this.terrain.getHeightAt(record.x, record.z);
      const currentDepth = Math.max(0, waterLevel - groundY);
      const targetGroundY = this.terrain.getHeightAt(record.targetX, record.targetZ);
      const distToBask = Math.hypot(record.targetX - record.x, record.targetZ - record.z);

      // Abort basking if the target sandbar became flooded or timeout expired while still in water.
      const maxRainForRest = record.mind.intent === 'bask' ? 0.35 : 0.65;
      if (
        (currentDepth > 0.02 && targetGroundY <= waterLevel + 0.01) ||
        record.stateTimer <= 0 ||
        record.hunger > 0.86 ||
        env.rainIntensity > maxRainForRest
      ) {
        this.slotBaskCooldown[record.id] = this.rng.range(30, 60);
        this.enterWander(record, species);
        return;
      }

      // Walk/swim out onto the dry basking sandbar/stone before settling down.
      if (currentDepth > 0.01 || distToBask > 3.5) {
        const next = this.resourceWaypoint(record, species, waterLevel, dt);
        if (!next) {
          this.slotBaskCooldown[record.id] = 45;
          return;
        }
        this.moveSemiaquaticToward(
          record,
          species,
          next.x,
          next.z,
          species.walkSpeedMps * 0.9 * rainSlow,
          dt,
          waterLevel,
          false,
        );
        return;
      }

      // Settled on dry sunlit sandbar or basking slab: face toward water and rest/bask peacefully.
      record.vx = 0;
      record.vz = 0;
      record.y = groundY;
      record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
      record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 4));
      const wx = this.slotBaskWaterX[record.id] - record.x;
      const wz = this.slotBaskWaterZ[record.id] - record.z;
      if (wx * wx + wz * wz > 0.25) {
        const faceH = Math.atan2(wx, wz);
        steerShore(record, species, faceH, 0, dt);
      }

      if (record.mind.intent === 'bask' && this.slotBaskNoted[record.id] === 0) {
        this.slotBaskNoted[record.id] = 1;
        this.note(record, 'bask');
        record.stateTimer = Math.max(record.stateTimer, this.nestRng.range(10, 18));
      }

      if (record.stateTimer <= 0 || record.energy >= 0.95 || record.thirst > 0.82) {
        this.slotBaskCooldown[record.id] = this.rng.range(50, 95);
        this.enterWander(record, species);
      }
      return;
    }

    // Hunt state (Deinosuchus ambushing drinking/shoreline herbivores or scavenging).
    if (record.state === 'hunt') {
      const target = this.getTargetAnimal(record);
      const targetSpeciesIdx = target !== undefined ? this.slotSpeciesIdx[target.id] : -1;
      const targetSpecies =
        targetSpeciesIdx >= 0 ? this.speciesList[targetSpeciesIdx] : undefined;
      if (
        target === undefined ||
        targetSpecies === undefined ||
        targetSpecies.locomotion === 'flying' ||
        targetSpecies.locomotion === 'aquatic' ||
        record.stateTimer <= 0
      ) {
        this.enterWander(record, species);
        return;
      }

      const dist = Math.hypot(target.x - record.x, target.z - record.z);
      if (target.state === 'die') {
        if (target.mind.meat < 0.01 || target.decayProgress >= 0.72) {
          this.enterWander(record, species);
          return;
        }
        if (dist <= species.bodyRadiusM + targetSpecies.bodyRadiusM + 1.8) {
          record.hunger -= consumeMeat(target.mind, record.hunger);
          record.energy = clamp01(record.energy + 0.14);
          record.satiatedCooldown = record.hunger > 0.3 ? 10 : this.rng.range(55, 90);
          this.note(record, 'scavenge');
          this.enterWander(record, species);
        } else {
          this.moveSemiaquaticToward(
            record,
            species,
            target.x,
            target.z,
            species.walkSpeedMps * 1.15 * rainSlow,
            dt,
            waterLevel,
            false,
          );
        }
        return;
      }

      if (dist <= species.bodyRadiusM + targetSpecies.bodyRadiusM + 1.65) {
        this.transitionToDie(target, targetSpeciesIdx, 'predation');
        record.hunger -= consumeMeat(target.mind, record.hunger);
        record.energy = clamp01(record.energy - 0.1);
        record.satiatedCooldown = record.hunger > 0.3 ? 10 : this.rng.range(55, 95);
        this.huntsCompleted += 1;
        this.note(record, 'hunt', target.speciesId);
        this.enterWander(record, species);
        return;
      }

      // Abort if prey escaped far inland away from waterways.
      const nearestWater = this.findNearestSwimSpot(target.x, target.z, waterLevel, -1, 1.4);
      const targetFarFromWater =
        nearestWater !== null && Math.hypot(target.x - nearestWater.x, target.z - nearestWater.z) > 52;
      if (dist > species.sightRangeM * 1.25 || (targetFarFromWater && dist > 22)) {
        this.enterWander(record, species);
        return;
      }

      record.targetX = target.x;
      record.targetZ = target.z;
      // Stealth cruise in water until striking range, then explosive ambush lunge.
      const stalking = dist > (this.slotStalking[record.id] ? 14 : 18);
      this.slotStalking[record.id] = stalking ? 1 : 0;
      const chaseSpeed =
        (stalking ? species.walkSpeedMps * 1.2 : species.runSpeedMps) *
        rainSlow *
        (record.energy < 0.16 ? 0.75 : 1.0);
      this.moveSemiaquaticToward(
        record,
        species,
        target.x,
        target.z,
        chaseSpeed,
        dt,
        waterLevel,
        false,
      );
      return;
    }

    // Drink state (slip back into river/lake if dehydrated after basking).
    if (record.state === 'drink') {
      const depthHere = Math.max(0, waterLevel - this.terrain.getHeightAt(record.x, record.z));
      if (depthHere > 0.22) {
        record.thirst = 0;
        this.drinksCompleted += 1;
        this.drinksBySource.river += 1;
        this.note(record, 'drink');
        this.enterWander(record, species);
        return;
      }
      if (record.stateTimer <= 0) {
        this.enterWander(record, species);
        return;
      }
      this.moveSemiaquaticToward(
        record,
        species,
        record.targetX,
        record.targetZ,
        species.walkSpeedMps * rainSlow,
        dt,
        waterLevel,
        false,
      );
      return;
    }

    // Graze state: fishing in river/lake channels, or shoreline/aquatic herbivory for Proganochelys.
    if (record.state === 'graze') {
      if (record.stateTimer <= 0) {
        this.enterWander(record, species);
        return;
      }

      // Proganochelys browsing a real terrestrial shoreline plant.
      if (isHerbivore && record.targetPlantId >= 0) {
        const plant = this.flora.getPlantById(record.targetPlantId);
        if (!plant || !plant.active || plant.stage === 'dead') {
          this.enterWander(record, species);
          return;
        }
        const dist = Math.hypot(plant.x - record.x, plant.z - record.z);
        const reach = Math.max(2.4, species.bodyRadiusM * 1.9);
        if (dist > reach) {
          record.mind.feeding = 0;
          const next = this.resourceWaypoint(record, species, waterLevel, dt);
          if (!next) return;
          this.moveSemiaquaticToward(
            record,
            species,
            next.x,
            next.z,
            species.walkSpeedMps * rainSlow,
            dt,
            waterLevel,
            false,
          );
          return;
        }
        record.vx = 0;
        record.vz = 0;
        record.y = this.terrain.getHeightAt(record.x, record.z);
        if (dist > 0.15) {
          const face = Math.atan2(plant.x - record.x, plant.z - record.z);
          steerShore(record, species, face, immersion(species, waterLevel - record.y), dt);
          if (Math.abs(wrapAngle(face - record.heading)) > 0.45) return;
        }
        record.mind.feeding += dt;
        if (record.mind.feeding >= 2.6) {
          const meal = this.flora.browse(record.targetPlantId);
          if (meal > 0.01) {
            record.hunger = Math.max(0, record.hunger - meal);
            record.energy = clamp01(record.energy + 0.06);
            record.mind.food = { x: plant.x, z: plant.z, ttl: 300 };
            this.grazesCompleted += 1;
            this.note(record, 'graze');
          }
          this.enterWander(record, species);
        }
        return;
      }

      // Diving/dipping in river channel or lake bay to hunt fish (or aquatic vegetation for Proganochelys).
      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      const diving = dist < 9.5;
      if (dist > 5.0) {
        record.mind.feeding = 0;
        const next = this.resourceWaypoint(record, species, waterLevel, dt);
        if (!next) return;
        this.moveSemiaquaticToward(
          record,
          species,
          next.x,
          next.z,
          species.walkSpeedMps * (isSpinosaurus ? 1.18 : 1.22) * rainSlow,
          dt,
          waterLevel,
          diving,
        );
        return;
      }

      record.mind.feeding += dt;
      this.moveSemiaquaticToward(
        record,
        species,
        record.targetX,
        record.targetZ,
        species.walkSpeedMps * 0.42 * rainSlow,
        dt,
        waterLevel,
        true,
      );
      if (record.mind.feeding >= 1.8) {
        if (!isHerbivore) {
          this.fish = Math.max(0, this.fish - 0.45);
          this.note(record, 'fish');
        } else {
          this.note(record, 'graze');
        }
        record.hunger = Math.max(0, record.hunger - 0.58);
        record.energy = clamp01(record.energy + 0.08);
        record.mind.food = { x: record.x, z: record.z, ttl: 280 };
        this.grazesCompleted += 1;
        this.enterWander(record, species);
      }
      return;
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
      if (dist <= Math.max(5.0, species.bodyRadiusM * 3.0)) {
        const laidNest = this.completeReproduction(record, mate, species, speciesIdx, waterLevel);
        this.enterWander(record, species);
        if (laidNest !== null) {
          this.assignGuardNestTarget(record, species, laidNest, waterLevel);
        }
      } else {
        this.moveSemiaquaticToward(
          record,
          species,
          mate.x,
          mate.z,
          species.walkSpeedMps * rainSlow,
          dt,
          waterLevel,
          false,
        );
      }
      return;
    }

    // Wander state: cruise deep river channels & lake bays, patrol banks, guard nest, hunt, or haul out to bask.
    if (record.mind.intent === 'guardNest') {
      const ownNest = this.getNestForAnimal(record.mind.serial);
      if (ownNest === null || record.hunger >= 0.72 || record.thirst >= 0.72) {
        record.mind.intent = 'patrol';
        record.stateTimer = 0;
      } else {
        const bounds = this.getNestGuardBounds(species, ownNest.radius);
        const distToNest = Math.hypot(ownNest.x - record.x, ownNest.z - record.z);
        const distToGuardPt = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
        if (
          distToNest >= bounds.minDist * 0.9 &&
          distToNest <= bounds.maxDist + 0.5 &&
          distToGuardPt <= Math.max(2.2, species.bodyRadiusM * 1.3)
        ) {
          const groundY = this.terrain.getHeightAt(record.x, record.z);
          record.vx = 0;
          record.vz = 0;
          record.y = Math.max(groundY, record.y);
          record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
          const faceNest = Math.atan2(ownNest.x - record.x, ownNest.z - record.z);
          steerShore(record, species, faceNest, immersion(species, Math.max(0, waterLevel - groundY)), dt);
          if (record.stateTimer > 0) {
            return;
          }
        }
      }
    } else {
      record.mind.intent = 'patrol';
    }
    const distToTarget = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
    if ((allowHeavyQuery && record.stateTimer <= 0) || distToTarget < 5.5) {
      // 1. Deinosuchus shoreline ambush predation + carcass scavenging + fallback fishing.
      if (allowHeavyQuery && isCarnivore && record.hunger > 0.32 && record.satiatedCooldown <= 0) {
        if (species.preySpeciesIds.length > 0) {
          const prey = this.findShorelinePrey(record, species, speciesIdx, sightScale, waterLevel);
          if (prey !== null) {
            record.state = 'hunt';
            record.mind.intent = 'none';
            this.setTargetAnimal(record, prey);
            record.targetX = prey.x;
            record.targetZ = prey.z;
            record.stateTimer = this.rng.range(20, 32);
            this.note(record, 'ambush', prey.speciesId);
            return;
          }
        }
        const carcass = this.findNearestCarcass(record, species, species.sightRangeM);
        if (carcass !== null) {
          record.state = 'hunt';
          record.mind.intent = 'none';
          this.setTargetAnimal(record, carcass);
          record.targetX = carcass.x;
          record.targetZ = carcass.z;
          record.stateTimer = this.rng.range(18, 28);
          return;
        }
        if (record.hunger > 0.68) {
          const swimSpot = this.pickCruiseSwimSpot(record, waterLevel, -1);
          if (swimSpot !== null) {
            record.state = 'graze';
            record.mind.intent = 'forage';
            record.mind.feeding = 0;
            record.targetPlantId = -1;
            record.targetX = swimSpot.x;
            record.targetZ = swimSpot.z;
            record.stateTimer = this.rng.range(20, 34);
            return;
          }
        }
      }

      // 2. Piscivores (Phytosaur, Goniopholis, Spinosaurus) fish in deep channels & lake bays.
      if (allowHeavyQuery && species.diet === 'piscivore' && record.hunger > 0.34) {
        const swimSpot = this.pickCruiseSwimSpot(record, waterLevel, -1);
        if (swimSpot !== null) {
          record.state = 'graze';
          record.mind.intent = 'forage';
          record.mind.feeding = 0;
          record.targetPlantId = -1;
          record.targetX = swimSpot.x;
          record.targetZ = swimSpot.z;
          record.stateTimer = this.rng.range(20, 36);
          return;
        }
      }

      // 3. Proganochelys grazes shoreline plants or aquatic vegetation in coves.
      if (allowHeavyQuery && isHerbivore && record.hunger > 0.34) {
        const plant = this.rng.chance(0.55) ? this.findPreferredPlant(record, species) : null;
        if (plant !== null && Math.hypot(plant.x - record.x, plant.z - record.z) < 42) {
          record.state = 'graze';
          record.mind.intent = 'forage';
          record.mind.feeding = 0;
          record.targetPlantId = plant.id;
          record.targetX = plant.x;
          record.targetZ = plant.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
        const swimSpot = this.pickCruiseSwimSpot(record, waterLevel, -1);
        if (swimSpot !== null) {
          record.state = 'graze';
          record.mind.intent = 'forage';
          record.mind.feeding = 0;
          record.targetPlantId = -1;
          record.targetX = swimSpot.x;
          record.targetZ = swimSpot.z;
          record.stateTimer = this.rng.range(18, 30);
          return;
        }
      }

      // 4. Hydrate in water if thirsty after spending time on shore.
      if (allowHeavyQuery && record.thirst > 0.55) {
        const waterSpot = this.findNearestSwimSpot(record.x, record.z, waterLevel, -1, 1.4);
        if (waterSpot !== null) {
          record.state = 'drink';
          record.mind.intent = 'riverDrink';
          record.targetX = waterSpot.x;
          record.targetZ = waterSpot.z;
          record.stateTimer = this.travelBudget(record, species);
          return;
        }
      }

      // 5. Haul out onto sunlit riparian basking stones/logs or dry sandbars to bask/rest.
      const sunnyBask =
        env.dayPhase === 'day' &&
        env.rainIntensity < 0.2 &&
        env.sunlightLevel > 0.6 &&
        this.slotBaskCooldown[record.id] <= 0 &&
        record.hunger < 0.65 &&
        record.mind.stress < 0.3 &&
        this.rng.chance(0.42);
      const nightOrTired =
        record.energy < 0.28 ||
        (isNight && record.energy < 0.85 && record.hunger < 0.72 && this.rng.chance(0.68));
      if (allowHeavyQuery && (sunnyBask || nightOrTired)) {
        const bask = sunnyBask
          ? (this.pickHabitatBaskSpot(record, waterLevel) ?? this.pickBaskSpot(record, waterLevel))
          : this.pickBaskSpot(record, waterLevel);
        if (bask !== null) {
          this.enterSleep(record, isNight, sunnyBask ? 'bask' : 'none');
          this.slotBaskNoted[record.id] = 0;
          record.targetX = bask.x;
          record.targetZ = bask.z;
          this.slotBaskWaterX[record.id] = bask.waterX;
          this.slotBaskWaterZ[record.id] = bask.waterZ;
          record.stateTimer = isNight
            ? this.rng.range(26, 44)
            : Math.max(this.travelBudget(record, species), this.rng.range(22, 36));
          return;
        }
      }

      // 5.5. Parents with an active nest prefer returning within 4-8m to attend & guard it.
      if (allowHeavyQuery && record.hunger < 0.72 && record.thirst < 0.72 && record.energy > 0.26) {
        const ownNest = this.getNestForAnimal(record.mind.serial);
        if (ownNest !== null) {
          this.assignGuardNestTarget(record, species, ownNest, waterLevel);
          return;
        }
      }

      // 6. Reproduce when mature, fed, not already guarding a nest, and below population ceiling.
      if (
        allowHeavyQuery &&
        record.ageStage === 'adult' &&
        record.reproCooldown <= 0 &&
        record.hunger < 0.5 &&
        record.thirst < 0.55 &&
        record.energy > 0.45 &&
        record.health > 0.7 &&
        this.getNestForAnimal(record.mind.serial) === null &&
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

      // 7. Patrol deep river channels & lake bays (plus occasional riverbank patrol for Spinosaurus / shore patrol).
      const patrolBank =
        this.baskSpots.length > 0 &&
        env.rainIntensity < 0.4 &&
        this.rng.chance(isSpinosaurus ? 0.28 : 0.16);
      if (patrolBank) {
        const bank = this.pickBaskSpot(record, waterLevel);
        if (bank !== null) {
          record.targetX = bank.x;
          record.targetZ = bank.z;
          record.stateTimer = this.rng.range(8, 16);
          return;
        }
      }
      const nextSwim = this.pickCruiseSwimSpot(record, waterLevel, -1);
      if (nextSwim !== null) {
        record.targetX = nextSwim.x;
        record.targetZ = nextSwim.z;
      }
      record.stateTimer = this.rng.range(8, 16);
    }

    const next = this.resourceWaypoint(record, species, waterLevel, dt);
    if (!next) return;
    this.moveSemiaquaticToward(
      record,
      species,
      next.x,
      next.z,
      species.walkSpeedMps * rainSlow,
      dt,
      waterLevel,
      false,
    );
  }

  private moveAquaticToward(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    targetX: number,
    targetY: number,
    targetZ: number,
    speed: number,
    dt: number,
    waterLevel: number,
    isBreathing: boolean,
  ): void {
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

    // Gentle pod cohesion & separation with nearby aquatic conspecifics (zero allocations).
    let sepX = 0;
    let sepZ = 0;
    let alignX = 0;
    let alignZ = 0;
    let cohX = 0;
    let cohZ = 0;
    let mates = 0;
    const sepR = Math.max(2.6, species.bodyRadiusM * 3.0);
    const sepRSq = sepR * sepR;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) continue;
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') continue;
      const otherSIdx = this.slotSpeciesIdx[otherId];
      if (otherSIdx < 0) continue;
      const otherLoco = this.speciesList[otherSIdx].locomotion;
      if (otherLoco !== 'aquatic' && otherLoco !== 'semiaquatic') continue;

      const ox = record.x - other.x;
      const oz = record.z - other.z;
      const dSq = ox * ox + oz * oz;
      if (dSq > 0.001 && dSq < sepRSq) {
        const d = Math.sqrt(dSq);
        const w = (sepR - d) / sepR;
        sepX += (ox / d) * w;
        sepZ += (oz / d) * w;
      }
      if (
        other.speciesId === record.speciesId &&
        record.state === 'wander' &&
        dSq < 34 * 34
      ) {
        alignX += Math.sin(other.heading);
        alignZ += Math.cos(other.heading);
        cohX += other.x;
        cohZ += other.z;
        mates += 1;
      }
    }

    if (mates > 0) {
      const aLen = Math.hypot(alignX, alignZ);
      if (aLen > 0.01) {
        dx += (alignX / aLen) * 0.35;
        dz += (alignZ / aLen) * 0.35;
      }
      const cx = cohX / mates - record.x;
      const cz = cohZ / mates - record.z;
      const cDist = Math.hypot(cx, cz);
      if (cDist > 8) {
        dx += (cx / cDist) * 0.28;
        dz += (cz / cDist) * 0.28;
      }
    }
    dx += sepX * 1.1;
    dz += sepZ * 1.1;

    const desiredHeading = Math.atan2(dx, dz);
    const stepDist = speed * dt;
    const lookAhead = Math.max(stepDist * 1.5, 4.5);
    const midStep = stepDist * 0.5;
    const route = this.clearHeading(record, desiredHeading, (sinH, cosH, probe) =>
      this.isDeepWaterNavigable(record.x + sinH * midStep, record.z + cosH * midStep, waterLevel, 2.0) &&
      this.isDeepWaterNavigable(record.x + sinH * stepDist, record.z + cosH * stepDist, waterLevel, 2.0) &&
      (!probe || this.isDeepWaterNavigable(record.x + sinH * lookAhead, record.z + cosH * lookAhead, waterLevel, 2.0)));
    const foundDeepDir = route !== undefined;
    let chosenHeading = route ?? desiredHeading;

    if (!foundDeepDir) {
      // Steer straight back toward the nearest deep swim waypoint so it never beaches.
      const deepFallback =
        this.findNearestSwimSpot(record.x, record.z, waterLevel, this.slotSwimBasin[record.id], 2.2) ??
        this.findNearestSwimSpot(record.x, record.z, waterLevel, -1, 2.2);
      if (deepFallback !== null) {
        chosenHeading = Math.atan2(deepFallback.x - record.x, deepFallback.z - record.z);
      }
    }

    steer(record, chosenHeading, species.turnSpeedRadps, dt);
    const angleDiff = wrapAngle(chosenHeading - record.heading);
    const turnRate = record.turnRate;
    record.bank = lerp(record.bank, clamp(-turnRate * 0.3, -0.42, 0.42), Math.min(1, dt * 5));

    const moveSin = Math.sin(record.heading);
    const moveCos = Math.cos(record.heading);
    const turnScale = cornerSpeed(angleDiff);
    const fwdStep = stepDist * turnScale;
    const oldX = record.x;
    const oldZ = record.z;
    const candX = clamp(oldX + moveSin * fwdStep, -EDGE_LIMIT + 4, EDGE_LIMIT - 4);
    const candZ = clamp(oldZ + moveCos * fwdStep, -EDGE_LIMIT + 4, EDGE_LIMIT - 4);

    const curDepth = waterLevel - this.terrain.getHeightAt(oldX, oldZ);
    const candDepth = waterLevel - this.terrain.getHeightAt(candX, candZ);
    if (candDepth >= 2.0 || (curDepth < 2.0 && candDepth > curDepth)) {
      record.x = candX;
      record.z = candZ;
    } else {
      // Gently pull toward the nearest deep basin spot if seasonal water receded or bank approached.
      const deepSpot =
        this.findNearestSwimSpot(oldX, oldZ, waterLevel, this.slotSwimBasin[record.id], 2.2) ??
        this.findNearestSwimSpot(oldX, oldZ, waterLevel, -1, 2.2);
      if (deepSpot !== null) {
        const toDeepX = deepSpot.x - oldX;
        const toDeepZ = deepSpot.z - oldZ;
        const toDeepLen = Math.hypot(toDeepX, toDeepZ);
        if (toDeepLen > 0.05) {
          const pull = Math.min(toDeepLen, Math.max(0.6, stepDist * 0.85));
          const nx = oldX + (toDeepX / toDeepLen) * pull;
          const nz = oldZ + (toDeepZ / toDeepLen) * pull;
          if (waterLevel - this.terrain.getHeightAt(nx, nz) >= Math.min(2.0, curDepth)) {
            record.x = nx;
            record.z = nz;
            if (record.state === 'wander') {
              record.targetX = deepSpot.x;
              record.targetZ = deepSpot.z;
            }
          }
        }
      }
    }

    // Final deep-water safety invariant: if still shallower than 2.0m (e.g. abrupt water drop), nudge deeper.
    let groundY = this.terrain.getHeightAt(record.x, record.z);
    if (waterLevel - groundY < 2.0) {
      const deepSpot =
        this.findNearestSwimSpot(record.x, record.z, waterLevel, this.slotSwimBasin[record.id], 2.2) ??
        this.findNearestSwimSpot(record.x, record.z, waterLevel, -1, 2.2);
      if (deepSpot !== null) {
        record.x = deepSpot.x;
        record.z = deepSpot.z;
        groundY = this.terrain.getHeightAt(record.x, record.z);
      }
    }

    record.vx = (record.x - oldX) / Math.max(0.001, dt);
    record.vz = (record.z - oldZ) / Math.max(0.001, dt);

    // Smooth 3D vertical cruising strictly between groundY + 0.8m and waterLevel - 0.8m (rising to -0.35m to breathe).
    const minY = groundY + 0.8;
    const maxY = isBreathing
      ? Math.max(minY, waterLevel - 0.35)
      : Math.max(minY, waterLevel - 0.8);
    const clampedTargetY = clamp(targetY, minY, maxY);
    const prevY = record.y;
    record.y = lerp(record.y, clampedTargetY, Math.min(1, dt * 2.2));
    record.y = clamp(record.y, minY, Math.max(minY, isBreathing ? waterLevel - 0.32 : waterLevel - 0.78));

    const vy = (record.y - prevY) / Math.max(0.001, dt);
    const horizSpeed = Math.hypot(record.vx, record.vz);
    const desiredPitch = clamp(-Math.atan2(vy, Math.max(0.8, horizSpeed)), -0.42, 0.42);
    record.pitch = lerp(record.pitch, desiredPitch, Math.min(1, dt * 4.5));
  }

  private moveSemiaquaticToward(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    targetX: number,
    targetZ: number,
    baseSpeed: number,
    dt: number,
    waterLevel: number,
    diving: boolean,
  ): void {
    const curGroundY = this.terrain.getHeightAt(record.x, record.z);
    const curDepth = Math.max(0, waterLevel - curGroundY);
    const swim = immersion(species, curDepth);
    const landScale = species.archetype === 'spinosaurus' ? 1 : 0.86;
    const mediumScale = lerp(landScale, 1.15, swim);
    const speed = baseSpeed * mediumScale * (0.72 + 0.28 * Math.min(1, record.energy / 0.28));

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

    // Separation from nearby non-flying animals (zero allocations).
    let sepX = 0;
    let sepZ = 0;
    const sepR = Math.max(2.6, species.bodyRadiusM * 2.4);
    const sepRSq = sepR * sepR;
    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) continue;
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') continue;
      const otherSIdx = this.slotSpeciesIdx[otherId];
      if (otherSIdx < 0 || this.speciesList[otherSIdx].locomotion === 'flying') continue;
      const ox = record.x - other.x;
      const oz = record.z - other.z;
      const dSq = ox * ox + oz * oz;
      if (dSq > 0.001 && dSq < sepRSq) {
        const d = Math.sqrt(dSq);
        const w = (sepR - d) / sepR;
        sepX += (ox / d) * w;
        sepZ += (oz / d) * w;
      }
    }

    if (Math.abs(record.x) > EDGE_LIMIT - 16 || Math.abs(record.z) > EDGE_LIMIT - 16) {
      const toCenterLen = Math.hypot(record.x, record.z) || 1;
      dx += (-record.x / toCenterLen) * 1.4;
      dz += (-record.z / toCenterLen) * 1.4;
    }
    dx += sepX * 0.85;
    dz += sepZ * 0.85;

    const desiredHeading = Math.atan2(dx, dz);
    const stepDist = speed * dt;
    // Look far enough ahead to turn before reaching a steep bank.
    const lookAhead = Math.max(stepDist, Math.min(5, speed * 1.15 + species.bodyRadiusM * 0.65));
    const route = this.clearHeading(record, desiredHeading, (sinH, cosH, probe) =>
      this.isSemiaquaticNavigable(record.x + sinH * stepDist, record.z + cosH * stepDist, species, waterLevel) &&
      (!probe || this.isSemiaquaticNavigable(record.x + sinH * lookAhead, record.z + cosH * lookAhead,
        species, waterLevel)));

    // When boxed in, face the escape route before moving. Never translate
    // sideways toward the river independently of the animal's heading.
    const rescue = route === undefined
      ? this.findNearestSwimSpot(record.x, record.z, waterLevel, -1, 1.4)
      : null;
    const chosenHeading = route ?? (rescue
      ? Math.atan2(rescue.x - record.x, rescue.z - record.z)
      : desiredHeading);
    const turnScale = steerShore(record, species, chosenHeading, swim, dt);

    const oldX = record.x;
    const oldZ = record.z;
    const step = Math.min(dist, stepDist * turnScale);
    const moveSin = Math.sin(record.heading);
    const moveCos = Math.cos(record.heading);
    for (let scale = 1; scale >= 0.125; scale *= 0.5) {
      const x = oldX + moveSin * step * scale;
      const z = oldZ + moveCos * step * scale;
      if (this.isSemiaquaticNavigable(x, z, species, waterLevel)) {
        record.x = x;
        record.z = z;
        break;
      }
    }

    record.vx = (record.x - oldX) / Math.max(0.001, dt);
    record.vz = (record.z - oldZ) / Math.max(0.001, dt);

    // Smoothly blend between grounded wading/walking and buoyant swimming (never below groundY!).
    const groundY = this.terrain.getHeightAt(record.x, record.z);
    const depth = Math.max(0, waterLevel - groundY);
    const prevY = record.y;

    const afloat = immersion(species, depth);
    const floatY = this.getSemiTargetWaterY(species, groundY, waterLevel, depth, diving);
    const targetY = lerp(groundY, floatY, afloat);
    record.y = Math.max(groundY, lerp(record.y, targetY, 1 - Math.exp(-(9 - 5 * afloat) * dt)));
    if (afloat === 0 && record.y - groundY < 0.04) record.y = groundY;
    const sampleStep = Math.max(1.2, species.bodyLengthM * 0.25);
    const aheadY = this.terrain.getHeightAt(
      record.x + moveSin * sampleStep,
      record.z + moveCos * sampleStep,
    );
    const landPitch = clamp(-Math.atan2(aheadY - groundY, sampleStep), -0.32, 0.32);
    const vy = (record.y - prevY) / Math.max(0.001, dt);
    const waterPitch = clamp(-Math.atan2(vy, Math.max(0.9, Math.hypot(record.vx, record.vz))), -0.34, 0.34);
    record.pitch = lerp(record.pitch, lerp(landPitch, waterPitch, afloat), 1 - Math.exp(-5 * dt));
  }

  private getSemiTargetWaterY(
    species: FaunaSpeciesConfig,
    groundY: number,
    waterLevel: number,
    depth: number,
    diving: boolean,
  ): number {
    if (species.archetype === 'spinosaurus') {
      const target = diving
        ? waterLevel - Math.min(depth * 0.55, 4.8)
        : waterLevel - 2.45;
      return Math.max(groundY + 0.12, Math.min(target, waterLevel - 0.6));
    }
    if (species.archetype === 'proganochelys') {
      const target = diving
        ? waterLevel - Math.min(depth * 0.55, 2.8)
        : waterLevel - 0.55;
      return Math.max(groundY + 0.12, Math.min(target, waterLevel - 0.32));
    }
    const surfaceFloat = waterLevel - species.bodyHeightM * 0.72;
    const diveTarget = waterLevel - Math.min(depth * 0.52, Math.max(3.6, species.bodyHeightM * 2.2));
    const chosen = diving ? diveTarget : surfaceFloat;
    return Math.max(groundY + 0.12, Math.min(chosen, waterLevel - 0.18));
  }

  private isDeepWaterNavigable(
    x: number,
    z: number,
    waterLevel: number,
    minDepth = 2.0,
  ): boolean {
    if (Math.abs(x) > EDGE_LIMIT - 4 || Math.abs(z) > EDGE_LIMIT - 4) {
      return false;
    }
    const groundY = this.terrain.getHeightAt(x, z);
    return waterLevel - groundY >= minDepth;
  }

  private isSemiaquaticNavigable(
    x: number,
    z: number,
    species: FaunaSpeciesConfig,
    waterLevel: number,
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
    const depth = Math.max(0, waterLevel - groundY);
    const { nx, nz } = this.terrain.sampleSurface(x, z);
    const slope = Math.hypot(nx, nz);
    if (depth > 0.25) {
      return slope <= 0.75;
    }
    if (slope > Math.max(species.maxSlope, 0.46)) {
      return false;
    }
    if (this.flora.isBlockedByTree(x, z, species.bodyRadiusM * 0.65)) {
      return false;
    }
    return true;
  }

  private findNearestSwimSpot(
    x: number,
    z: number,
    waterLevel: number,
    basinId = -1,
    minDepth = 1.8,
  ): SwimSpot | null {
    const list = basinId === 0 && this.lakeBasinSwimSpots.length > 0
      ? this.lakeBasinSwimSpots
      : this.swimSpots;
    let best: SwimSpot | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < list.length; i += 1) {
      const spot = list[i];
      if (basinId >= 0 && spot.basinId !== basinId) continue;
      if (waterLevel - spot.groundY < minDepth) continue;
      const dx = spot.x - x;
      const dz = spot.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = spot;
      }
    }
    return best;
  }

  private pickCruiseSwimSpot(
    record: FaunaRecord,
    waterLevel: number,
    basinId = -1,
  ): SwimSpot | null {
    const list = basinId === 0 && this.lakeBasinSwimSpots.length > 0
      ? this.lakeBasinSwimSpots
      : this.swimSpots;
    const len = list.length;
    if (len === 0) return null;

    let best: SwimSpot | null = null;
    let bestScore = -Infinity;
    const startIdx = Math.floor(this.rng.next() * len);
    const maxSamples = Math.min(len, 18);

    for (let k = 0; k < maxSamples; k += 1) {
      const spot = list[(startIdx + k * 3) % len];
      if (basinId >= 0 && spot.basinId !== basinId) continue;
      const depth = waterLevel - spot.groundY;
      if (depth < 1.8) continue;
      const dist = Math.hypot(spot.x - record.x, spot.z - record.z);
      if (dist < 10) continue;
      // Favor smooth 16-85m cruising legs with low perceived risk.
      const distPref = Math.max(0, 1 - Math.abs(dist - 42) / 52);
      const forward = ((spot.x - record.x) * Math.sin(record.heading) +
        (spot.z - record.z) * Math.cos(record.heading)) / dist;
      const score = distPref * 25 + forward * 7 + Math.min(3.5, depth) * 2 -
        risk(record.mind, spot.x, spot.z);
      if (score > bestScore) {
        bestScore = score;
        best = spot;
      }
    }
    if (best !== null) {
      return best;
    }
    return this.findNearestSwimSpot(record.x, record.z, waterLevel, basinId, 1.6);
  }

  private pickEscapeSwimSpot(
    record: FaunaRecord,
    threatX: number,
    threatZ: number,
    waterLevel: number,
    basinId = -1,
  ): SwimSpot | null {
    const list = basinId === 0 && this.lakeBasinSwimSpots.length > 0
      ? this.lakeBasinSwimSpots
      : this.swimSpots;
    let best: SwimSpot | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const spot = list[i];
      if (basinId >= 0 && spot.basinId !== basinId) continue;
      if (waterLevel - spot.groundY < 1.8) continue;
      const distFromThreat = Math.hypot(spot.x - threatX, spot.z - threatZ);
      const distFromMe = Math.hypot(spot.x - record.x, spot.z - record.z);
      const score = distFromThreat - distFromMe * 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = spot;
      }
    }
    return best;
  }

  private pickHabitatBaskSpot(record: FaunaRecord, waterLevel: number): BaskSpot | null {
    const sites = this.habitats.basking;
    if (sites.length === 0) return null;

    let best: BaskSpot | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < sites.length; i += 1) {
      const site = sites[i];
      const gy = this.terrain.getHeightAt(site.x, site.z);
      if (gy <= waterLevel + 0.02) continue;
      const dist = Math.hypot(site.x - record.x, site.z - record.z);
      if (dist > 100) continue;
      const siteRisk = risk(record.mind, site.x, site.z);
      if (siteRisk >= 60) continue;
      const score = dist + siteRisk * 1.4;
      if (score < bestScore) {
        bestScore = score;
        best = {
          x: site.x,
          z: site.z,
          groundY: gy,
          waterX: site.x + Math.sin(site.facing) * 6,
          waterZ: site.z + Math.cos(site.facing) * 6,
        };
      }
    }
    return best;
  }

  private pickBaskSpot(record: FaunaRecord, waterLevel: number): BaskSpot | null {
    const len = this.baskSpots.length;
    if (len === 0) return null;

    let best: BaskSpot | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < len; i += 1) {
      const spot = this.baskSpots[i];
      // Must be strictly dry (waterDepth === 0) at the current seasonal waterLevel.
      if (spot.groundY <= waterLevel + 0.02) continue;
      const dist = Math.hypot(spot.x - record.x, spot.z - record.z);
      if (dist > 110) continue;
      const score = dist + risk(record.mind, spot.x, spot.z) * 1.4;
      if (score < bestScore) {
        bestScore = score;
        best = spot;
      }
    }
    if (best !== null) {
      return best;
    }
    // Fallback: pick closest dry basking spot anywhere along river/lake.
    for (let i = 0; i < len; i += 1) {
      const spot = this.baskSpots[i];
      if (spot.groundY <= waterLevel + 0.02) continue;
      const dist = Math.hypot(spot.x - record.x, spot.z - record.z);
      if (dist < bestScore) {
        bestScore = dist;
        best = spot;
      }
    }
    return best;
  }

  private findShorelinePrey(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    sightScale: number,
    waterLevel: number,
  ): FaunaRecord | null {
    const preySet = this.preySets[speciesIdx];
    const range = Math.max(species.sightRangeM * sightScale, species.hearingRangeM);
    let best: FaunaRecord | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) continue;
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') continue;
      if (!preySet.has(other.speciesId)) continue;

      const dist = Math.hypot(other.x - record.x, other.z - record.z);
      if (dist > range) continue;

      // Prefer drinking or shoreline herbivores near water rather than upland herds.
      const nearWaterSpot = this.findNearestSwimSpot(other.x, other.z, waterLevel, -1, 1.4);
      const waterDist =
        nearWaterSpot !== null
          ? Math.hypot(other.x - nearWaterSpot.x, other.z - nearWaterSpot.z)
          : 999;
      if (other.state !== 'drink' && waterDist > 38 && dist > 28) {
        continue;
      }

      const drinkBonus = other.state === 'drink' ? 0.65 : 1.0;
      const score = dist * drinkBonus + waterDist * 0.35;
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  // Search both sides of obstacles. Prefer continuing a viable detour over
  // reversing at the next tree, but recheck the terrain on every step.
  private clearHeading(
    record: FaunaRecord,
    desired: number,
    clear: (sin: number, cos: number, probe: boolean) => boolean,
  ): number | undefined {
    const id = record.id;
    const detouring = this.bypassTime[id] > 0;
    const previous = this.bypassHeading[id];
    if (detouring && clear(Math.sin(previous), Math.cos(previous), true)) return previous;
    let best = -Infinity;
    let chosen: number | undefined;
    for (const offset of STEER_OFFSETS) {
      const heading = desired + offset;
      const score = Math.cos(offset) + 0.7 * Math.cos(heading - record.heading)
        + (detouring ? 0.45 * Math.cos(heading - previous) : 0);
      if (score <= best) continue;
      if (!clear(Math.sin(heading), Math.cos(heading), Math.abs(offset) <= 1.5)) continue;
      if (offset === 0) {
        this.bypassTime[id] = 0;
        return desired;
      }
      best = score;
      chosen = heading;
    }
    if (chosen !== undefined) {
      this.bypassHeading[id] = chosen;
      this.bypassTime[id] = 0.85;
    }
    return chosen;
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
      if (
        otherSIdx < 0 ||
        this.speciesList[otherSIdx].locomotion === 'flying' ||
        this.speciesList[otherSIdx].locomotion === 'aquatic'
      ) {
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
          // Slightly prefer same-herd adults when choosing a protector.
          const biasSq =
            record.mind.guardian === other.mind.serial
              ? dSq * 0.24
              : other.herdId === record.herdId
                ? dSq * 0.72
                : dSq;
          if (biasSq < nearestAdultDistSq) {
            nearestAdultDistSq = biasSq;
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

    if (foundAdult) {
      const ax = nearestAdultX - record.x;
      const az = nearestAdultZ - record.z;
      const aDist = Math.hypot(ax, az);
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
    const route = this.clearHeading(record, desiredHeading, (sinH, cosH, probe) =>
      this.isTerrestrialWalkable(record.x + sinH * stepDist, record.z + cosH * stepDist,
        species, waterLevel, maxWaterAllowed) &&
      (!probe || this.isTerrestrialWalkable(record.x + sinH * lookAhead, record.z + cosH * lookAhead,
        species, waterLevel, maxWaterAllowed)));
    const hasWalkableDirection = route !== undefined;
    const chosenHeading = route ?? desiredHeading;

    // Smoothly turn toward chosen heading and advance along actual heading (no crab-walking).
    steer(record, chosenHeading, species.turnSpeedRadps, dt);
    const angleDiff = wrapAngle(chosenHeading - record.heading);
    record.bank = lerp(
      record.bank,
      clamp(-record.turnRate * 0.08, -0.18, 0.18),
      Math.min(1, dt * 6),
    );

    if (hasWalkableDirection) {
      const turnSpeedScale = cornerSpeed(angleDiff);
      const forwardStep = Math.min(dist, stepDist * turnSpeedScale);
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
          // Hold position while steering clears the obstacle.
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
      // A sleeping predator should not repeatedly scatter a passing herd.
      if (other.state === 'sleep') continue;
      const effectiveRange =
        maxRange *
        Math.min(
          1,
          (0.68 + 0.2 * record.mind.caution + 0.12 * record.mind.stress) *
            (other.state !== 'hunt' ? 0.52 : this.slotStalking[other.id] ? 0.72 : 1),
        );
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      const distSq = dx * dx + dz * dz;
      // Recovery from a previous alarm never masks a pursuit or close contact.
      if (other.state !== 'hunt' && distSq > 14 * 14 &&
          (this.slotAlertTimer[record.id] > 0 || dx * other.vx + dz * other.vz > 0)) continue;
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
        (this.speciesList[otherSpeciesIdx].locomotion === 'flying' ||
          this.speciesList[otherSpeciesIdx].locomotion === 'aquatic')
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
        (this.speciesList[otherSpeciesIdx].locomotion === 'flying' ||
          this.speciesList[otherSpeciesIdx].locomotion === 'aquatic')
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
      if (risk(record.mind, p.x, p.z) >= 60) continue;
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
      route = { x, z, remaining: distance, seconds: 0, retries: 0, path: [] };
      this.routes.set(record.id, route);
    }
    route.seconds += dt;
    if (route.seconds >= 3.5) {
      if (distance > route.remaining - Math.min(1.2, species.walkSpeedMps * 1.5)) {
        // One local detour, then remember the inaccessible patch and seek another.
        if (route.retries > 0) {
          record.mind.avoid = { x, z, ttl: 35 };
          if (record.state === 'drink') record.mind.water = null;
          this.enterWander(record, species);
          record.vx = record.vz = 0;
          record.stateTimer = 0;
          record.mind.scanning = 1.25;
          return null;
        }
        route.retries++;
        this.bypassTime[record.id] = 0;
        route.path = detour(record, route, (px, pz) => {
          if (species.locomotion === 'semiaquatic')
            return this.isSemiaquaticNavigable(px, pz, species, water);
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
      } else route.retries = 0;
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
        other.reproCooldown > 0 ||
        this.getNestForAnimal(other.mind.serial) !== null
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
   * Finds the nearest dry, walkable anchor within a habitat category (rock shelters or predator dens).
   */
  private findHabitatSiteTarget(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    waterLevel: number,
    sites: readonly HabitatSite[],
    maxRange: number,
  ): { x: number; z: number } | null {
    if (sites.length === 0) return null;

    let bestX = 0;
    let bestZ = 0;
    let bestScore = Infinity;
    let found = false;

    for (let i = 0; i < sites.length; i += 1) {
      const site = sites[i];
      const dist = Math.hypot(site.x - record.x, site.z - record.z);
      if (dist > maxRange) continue;
      const gy = this.terrain.getHeightAt(site.x, site.z);
      if (gy <= waterLevel + 0.12) continue;
      const siteRisk = risk(record.mind, site.x, site.z);
      if (siteRisk >= 60) continue;
      const score = dist + siteRisk;
      if (score >= bestScore) continue;

      const sinF = Math.sin(site.facing);
      const cosF = Math.cos(site.facing);
      const offsets: ReadonlyArray<readonly [number, number]> = [
        [0, 0],
        [sinF * 1.4, cosF * 1.4],
        [-sinF * 0.9, -cosF * 0.9],
        [cosF * 1.4, -sinF * 1.4],
        [-cosF * 1.4, sinF * 1.4],
      ];
      for (let o = 0; o < offsets.length; o += 1) {
        const px = clamp(site.x + offsets[o][0], -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        const pz = clamp(site.z + offsets[o][1], -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        if (
          this.terrain.getHeightAt(px, pz) > waterLevel + 0.1 &&
          this.isTerrestrialWalkable(px, pz, species, waterLevel, 0.05)
        ) {
          bestScore = score;
          bestX = px;
          bestZ = pz;
          found = true;
          break;
        }
      }
    }

    return found ? { x: bestX, z: bestZ } : null;
  }

  /**
   * Resolves a real habitat shelter target first (predator dens -> rock shelters for carnivores,
   * rock shelters for herbivores), falling back to a tall canopy tree if none is within 120m.
   */
  private findShelterTarget(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    waterLevel: number,
    forStorm: boolean,
  ): { x: number; z: number } | null {
    if (forStorm) {
      if (species.diet === 'carnivore') {
        const den = this.findHabitatSiteTarget(record, species, waterLevel, this.habitats.dens, 120);
        if (den !== null) return den;
      }
      const shelter = this.findHabitatSiteTarget(
        record,
        species,
        waterLevel,
        this.habitats.shelters,
        120,
      );
      if (shelter !== null) return shelter;
    } else if (species.diet !== 'carnivore') {
      const shelter = this.findHabitatSiteTarget(
        record,
        species,
        waterLevel,
        this.habitats.shelters,
        95,
      );
      if (shelter !== null) return shelter;
    }
    return this.findShelterCanopy(record, species, waterLevel);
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
        if (risk(record.mind, sx, sz) >= 60) continue;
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
      this.note(leader, 'packHunt', prey.speciesId);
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
      if (
        species.socialMode !== 'herd' ||
        species.locomotion === 'flying' ||
        species.locomotion === 'aquatic' ||
        species.locomotion === 'semiaquatic'
      ) {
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
      let leadMember: FaunaRecord | null = null;
      for (let i = 0; i < this.activeCount; i += 1) {
        const rec = this.pool[this.activeIndices[i]];
        if (rec.active && rec.state !== 'die' && rec.herdId === herdId) {
          sumX += rec.x;
          sumZ += rec.z;
          memberCount += 1;
          if (leadMember === null) {
            leadMember = rec;
          }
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
        if (
          leadMember !== null &&
          (dir.phase === 'seasonalMigration' ||
            dir.phase === 'morningWater' ||
            dir.phase === 'eveningWater') &&
          this.elapsed - this.lastHerdMigrationNoteTime >= 24
        ) {
          this.lastHerdMigrationNoteTime = this.elapsed;
          this.note(leadMember, 'migration');
        }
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
    if (this.habitatRoostCount > 0 && this.rng.chance(0.85)) {
      const idx = Math.floor(this.rng.next() * this.habitatRoostCount);
      return this.roostSpots[idx];
    }
    return this.rng.pick(this.roostSpots);
  }

  private enterDefensiveStand(record: FaunaRecord, threat: FaunaRecord): void {
    danger(record.mind, threat.x, threat.z);
    record.mind.feeding = 0;
    record.mind.intent = 'none';
    this.bypassTime[record.id] = 0;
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
    this.bypassTime[record.id] = 0;
    record.state = 'flee';
    this.setTargetAnimal(record, threat);
    record.targetX = clamp(record.x + (dx / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    record.targetZ = clamp(record.z + (dz / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    if (species.locomotion === 'aquatic') {
      const escape = this.pickEscapeSwimSpot(
        record,
        threat.x,
        threat.z,
        this.terrain.getEffectiveWaterLevel(),
        this.slotSwimBasin[record.id],
      );
      if (escape !== null) {
        record.targetX = escape.x;
        record.targetZ = escape.z;
      }
    } else if (species.locomotion === 'semiaquatic' && species.diet === 'herbivore') {
      const refuge = this.findNearestSwimSpot(
        record.x,
        record.z,
        this.terrain.getEffectiveWaterLevel(),
        -1,
        1.6,
      );
      if (refuge !== null) {
        record.targetX = refuge.x;
        record.targetZ = refuge.z;
      }
    }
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
    this.bypassTime[record.id] = 0;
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
    } else if (species.locomotion === 'aquatic') {
      const escape = this.pickEscapeSwimSpot(
        record,
        hazardX,
        hazardZ,
        this.terrain.getEffectiveWaterLevel(),
        this.slotSwimBasin[record.id],
      );
      if (escape !== null) {
        record.targetX = escape.x;
        record.targetZ = escape.z;
      }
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
        if (this.slotAlertTimer[otherId] > 0 && threat.state !== 'hunt' && threatDist > 14) continue;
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
    if (record.state === 'flee') this.slotAlertTimer[record.id] = 4;
    this.routes.delete(record.id);
    record.mind.feeding = 0;
    record.mind.roost = null;
    record.mind.intent =
      species.locomotion === 'flying'
        ? 'soar'
        : species.locomotion === 'aquatic' || species.locomotion === 'semiaquatic'
          ? 'patrol'
          : 'none';
    record.state = 'wander';
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    record.stateTimer = this.rng.range(2.5, 6.0);
    record.targetX = record.x + Math.sin(record.heading) * 12;
    record.targetZ = record.z + Math.cos(record.heading) * 12;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    this.slotBaskNoted[record.id] = 0;
    if (species.locomotion === 'flying') {
      this.pickFlightWanderTarget(record, this.terrain.getEffectiveWaterLevel());
    } else if (species.locomotion === 'aquatic') {
      const spot = this.pickCruiseSwimSpot(
        record,
        this.terrain.getEffectiveWaterLevel(),
        this.slotSwimBasin[record.id],
      );
      if (spot !== null) {
        record.targetX = spot.x;
        record.targetZ = spot.z;
        const wl = this.terrain.getEffectiveWaterLevel();
        const minSub = spot.groundY + 0.8;
        const maxSub = Math.max(minSub, wl - 0.8);
        record.targetY = lerp(minSub, maxSub, 0.5);
      }
    } else if (species.locomotion === 'semiaquatic') {
      const spot = this.pickCruiseSwimSpot(record, this.terrain.getEffectiveWaterLevel(), -1);
      if (spot !== null) {
        record.targetX = spot.x;
        record.targetZ = spot.z;
      }
    }
  }

  private enterSleep(
    record: FaunaRecord,
    isNight: boolean,
    intent: FaunaIntent = 'none',
  ): void {
    record.state = 'sleep';
    record.vx = record.vz = 0;
    record.mind.intent = intent;
    this.clearTargetAnimal(record);
    record.targetPlantId = -1;
    this.slotDefenseTimer[record.id] = 0;
    this.slotStalking[record.id] = 0;
    this.slotPackRole[record.id] = 0;
    this.slotBaskNoted[record.id] = 0;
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
        // Patrol an ambush arc ~28m back from a waterhole or river crossing,
        // keeping the patrol center on dry walkable ground rather than mid-lake.
        const ang = Math.atan2(record.territoryZ - patrolWater.z, record.territoryX - patrolWater.x);
        const patrolX = lerp(record.territoryX, patrolWater.x + Math.cos(ang) * 28, 0.55);
        const patrolZ = lerp(record.territoryZ, patrolWater.z + Math.sin(ang) * 28, 0.55);
        if (this.isTerrestrialWalkable(patrolX, patrolZ, species, env.waterLevel, species.maxWaterDepthM)) {
          centerX = patrolX;
          centerZ = patrolZ;
        }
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

    // Midday shade-seeking bias toward predator dens, rock shelters, or tall forest foliage.
    if (
      env.dayPhase === 'day' &&
      env.sunlightLevel > 0.65 &&
      env.shadeSeekingBias > 0.38 &&
      this.rng.chance(env.shadeSeekingBias * 0.45)
    ) {
      const minLeg = Math.max(4, species.bodyRadiusM * 2);
      if (species.diet === 'carnivore' && record.hunger < 0.55) {
        const den = this.findHabitatSiteTarget(record, species, env.waterLevel, this.habitats.dens, 130);
        if (den !== null && Math.hypot(den.x - record.x, den.z - record.z) >= minLeg) {
          record.mind.intent = 'denRest';
          record.targetX = den.x;
          record.targetZ = den.z;
          record.stateTimer = this.rng.range(6, 12);
          return;
        }
      }
      const canopy = this.findShelterTarget(record, species, env.waterLevel, false);
      if (
        canopy !== null &&
        Math.hypot(canopy.x - record.x, canopy.z - record.z) >= minLeg
      ) {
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
    // Prefer a clear route ahead within the selected herd/territory destination.
    const forwardX = Math.sin(record.heading);
    const forwardZ = Math.cos(record.heading);
    let bestScore = -Infinity;
    let travel = 0;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const angle = this.rng.range(0, Math.PI * 2);
      const dist = this.rng.range(4, spreadRadius);
      const tx = clamp(centerX + Math.cos(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      const tz = clamp(centerZ + Math.sin(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      const dx = tx - record.x, dz = tz - record.z;
      const length = Math.hypot(dx, dz);
      const danger = risk(record.mind, tx, tz);
      if (length < Math.max(4, species.bodyRadiusM * 2) || danger >= 8) continue;
      const alignment = (dx * forwardX + dz * forwardZ) / length;
      const score = alignment - danger * 0.18 - 0.45 * dist / spreadRadius;
      if (score <= bestScore ||
          !this.isTerrestrialWalkable(tx, tz, species, env.waterLevel, species.maxWaterDepthM)) continue;
      const probe = Math.min(1, 4 / length);
      if (!this.isTerrestrialWalkable(record.x + dx * probe, record.z + dz * probe,
          species, env.waterLevel, species.maxWaterDepthM)) continue;
      bestScore = score;
      travel = length;
      record.targetX = tx;
      record.targetZ = tz;
    }
    if (travel === 0) {
      record.targetX = record.x;
      record.targetZ = record.z;
      record.stateTimer = 0;
      record.mind.scanning = 1.2;
      return;
    }
    record.stateTimer = clamp(travel / species.walkSpeedMps + 1.5, 6, 16);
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

  private computeNestRadius(species: FaunaSpeciesConfig, kind: NestKind): number {
    if (kind === 'mound') {
      return clamp(species.bodyRadiusM * 0.82, 1.1, 1.8);
    }
    if (kind === 'scrape') {
      return clamp(species.bodyRadiusM * 0.75, 0.75, 1.25);
    }
    return clamp(species.bodyRadiusM * 0.78, 0.9, 1.45);
  }

  private isNestSpotFree(x: number, z: number, minSpacing = 5.5): boolean {
    const minSq = minSpacing * minSpacing;
    for (let i = 0; i < this.nests.length; i += 1) {
      const existing = this.nests[i];
      const dx = existing.x - x;
      const dz = existing.z - z;
      if (dx * dx + dz * dz < minSq) {
        return false;
      }
    }
    return true;
  }

  private findDryNestSpot(
    nearX: number,
    nearZ: number,
    species: FaunaSpeciesConfig,
    waterLevel: number,
    maxHabitatDist: number,
    allowValleyFallback = false,
  ): { x: number; y: number; z: number; fromHabitat: boolean } | null {
    // 1. Prefer an unused dry sunlit nesting ground anchor from WorldHabitats.
    if (this.habitats.nesting.length > 0) {
      let bestSite: HabitatSite | null = null;
      let bestDist = maxHabitatDist;
      let bestY = 0;
      for (let i = 0; i < this.habitats.nesting.length; i += 1) {
        const site = this.habitats.nesting[i];
        if (!this.isNestSpotFree(site.x, site.z, 6.0)) continue;
        if (Math.hypot(site.x - this.volcanoX, site.z - this.volcanoZ) < VOLCANO_EXCLUDE_RADIUS + 8) {
          continue;
        }
        const gy = this.terrain.getHeightAt(site.x, site.z);
        if (gy <= waterLevel + 0.35 || gy > VOLCANO_MAX_HEIGHT - 2) continue;
        const dist = Math.hypot(site.x - nearX, site.z - nearZ);
        if (dist <= bestDist) {
          bestDist = dist;
          bestSite = site;
          bestY = gy;
        }
      }
      if (bestSite !== null) {
        return { x: bestSite.x, y: bestY, z: bestSite.z, fromHabitat: true };
      }
    }

    // 2. Search dry flat land in expanding rings around the parent.
    const treeClearance = Math.max(1.1, species.bodyRadiusM * 0.65);
    for (let pass = 0; pass < 2; pass += 1) {
      const maxSlope = pass === 0 ? 0.24 : 0.34;
      for (let i = 0; i < 48; i += 1) {
        const ang = i * 2.39996 + (pass * 0.5);
        const dist = 2.6 + Math.floor(i / 8) * 3.8;
        const x = clamp(nearX + Math.sin(ang) * dist, -EDGE_LIMIT + 14, EDGE_LIMIT - 14);
        const z = clamp(nearZ + Math.cos(ang) * dist, -EDGE_LIMIT + 14, EDGE_LIMIT - 14);
        if (!this.isNestSpotFree(x, z, 5.5)) continue;
        if (Math.hypot(x - this.volcanoX, z - this.volcanoZ) < VOLCANO_EXCLUDE_RADIUS + 8) continue;
        const sample = this.terrain.sampleAt(x, z);
        if (
          sample.waterDepth === 0 &&
          sample.height > waterLevel + 0.35 &&
          sample.height < VOLCANO_MAX_HEIGHT - 2 &&
          sample.slope <= maxSlope &&
          !this.flora.isBlockedByTree(x, z, treeClearance)
        ) {
          return { x, y: sample.height, z, fromHabitat: false };
        }
      }
    }

    // 3. Startup-only valley-wide dry flat land fallback.
    if (allowValleyFallback) {
      for (let i = 0; i < 64; i += 1) {
        const ang = (i / 64) * Math.PI * 2 + 0.17;
        const dist = this.lakeRadius + 24 + (i % 5) * 22;
        const x = clamp(this.lakeX + Math.cos(ang) * dist, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
        const z = clamp(this.lakeZ + Math.sin(ang) * dist, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
        if (!this.isNestSpotFree(x, z, 8.0)) continue;
        if (Math.hypot(x - this.volcanoX, z - this.volcanoZ) < VOLCANO_EXCLUDE_RADIUS + 12) continue;
        if (Math.hypot(x - this.spawnX, z - this.spawnZ) < SPAWN_CAMERA_CLEARANCE + 4) continue;
        const sample = this.terrain.sampleAt(x, z);
        if (
          sample.waterDepth === 0 &&
          sample.height > waterLevel + 0.4 &&
          sample.height < VOLCANO_MAX_HEIGHT - 2 &&
          sample.slope <= 0.26 &&
          !this.flora.isBlockedByTree(x, z, treeClearance)
        ) {
          return { x, y: sample.height, z, fromHabitat: false };
        }
      }
    }

    return null;
  }

  private getNestGuardBounds(
    species: FaunaSpeciesConfig,
    nestRadius: number,
  ): { minDist: number; maxDist: number; attendDist: number } {
    const minDist = Math.max(
      4.2,
      nestRadius * 1.35 + Math.max(species.bodyRadiusM, species.bodyLengthM * 0.28) + 1.0,
    );
    const maxDist = Math.max(8.5, minDist + 3.0);
    const attendDist = Math.max(11, nestRadius * 1.5 + 8.5, maxDist + 1.5);
    return { minDist, maxDist, attendDist };
  }

  private assignGuardNestTarget(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    nest: NestRecord,
    waterLevel: number,
  ): void {
    record.mind.intent = 'guardNest';
    const distToNest = Math.hypot(nest.x - record.x, nest.z - record.z);
    const { minDist, maxDist } = this.getNestGuardBounds(species, nest.radius);

    if (distToNest >= minDist * 0.92 && distToNest <= maxDist) {
      record.targetX = record.x;
      record.targetZ = record.z;
      record.stateTimer = this.nestRng.range(5.0, 9.0);
      return;
    }

    const baseAng = Math.atan2(record.z - nest.z, record.x - nest.x);
    const preferredDist = minDist + 0.5;
    let chosenX = clamp(nest.x + Math.cos(baseAng) * preferredDist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
    let chosenZ = clamp(nest.z + Math.sin(baseAng) * preferredDist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);

    for (let ring = 0; ring < 2; ring += 1) {
      const dist = preferredDist + ring * 1.4;
      let found = false;
      for (let a = 0; a < 12; a += 1) {
        const ang = baseAng + (a % 2 === 0 ? 1 : -1) * Math.ceil(a / 2) * (Math.PI / 6);
        const cx = clamp(nest.x + Math.cos(ang) * dist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        const cz = clamp(nest.z + Math.sin(ang) * dist, -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
        const ok =
          species.locomotion === 'semiaquatic'
            ? this.isSemiaquaticNavigable(cx, cz, species, waterLevel)
            : this.isTerrestrialWalkable(cx, cz, species, waterLevel, species.maxWaterDepthM);
        if (ok) {
          chosenX = cx;
          chosenZ = cz;
          found = true;
          break;
        }
      }
      if (found) break;
    }

    record.targetX = chosenX;
    record.targetZ = chosenZ;
    record.stateTimer = this.travelBudget(record, species);
  }

  private seedInitialNests(): void {
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const candidates: Array<{
      species: FaunaSpeciesConfig;
      kind: NestKind;
      parentA: FaunaRecord;
      parentB: FaunaRecord;
    }> = [];

    for (let sIdx = 0; sIdx < this.speciesList.length; sIdx += 1) {
      const species = this.speciesList[sIdx];
      if (species.locomotion === 'aquatic' || species.locomotion === 'flying') {
        continue;
      }
      let firstAdult: FaunaRecord | null = null;
      let sameHerdMate: FaunaRecord | null = null;
      let anyMate: FaunaRecord | null = null;
      for (let i = 0; i < this.activeCount; i += 1) {
        const rec = this.pool[this.activeIndices[i]];
        if (!rec.active || rec.state === 'die' || rec.speciesId !== species.id || rec.ageStage !== 'adult') {
          continue;
        }
        if (firstAdult === null) {
          firstAdult = rec;
        } else {
          if (anyMate === null) {
            anyMate = rec;
          }
          if (sameHerdMate === null && rec.herdId === firstAdult.herdId) {
            sameHerdMate = rec;
            break;
          }
        }
      }
      const partner = sameHerdMate ?? anyMate;
      if (firstAdult !== null && partner !== null) {
        candidates.push({
          species,
          kind: chooseNestKindForSpecies(species),
          parentA: firstAdult,
          parentB: partner,
        });
      }
    }

    if (candidates.length === 0) {
      return;
    }

    // Prioritize species variety (mound / twig / scrape) while deterministically keeping the lead species first.
    const selected: typeof candidates = [];
    const usedKinds = new Set<NestKind>();
    const usedSpecies = new Set<string>();

    const lead = candidates[0];
    selected.push(lead);
    usedKinds.add(lead.kind);
    usedSpecies.add(lead.species.id);

    for (let i = 1; i < candidates.length && selected.length < INITIAL_NEST_PROGRESS.length; i += 1) {
      if (!usedKinds.has(candidates[i].kind)) {
        selected.push(candidates[i]);
        usedKinds.add(candidates[i].kind);
        usedSpecies.add(candidates[i].species.id);
      }
    }
    for (let i = 1; i < candidates.length && selected.length < INITIAL_NEST_PROGRESS.length; i += 1) {
      if (!usedSpecies.has(candidates[i].species.id)) {
        selected.push(candidates[i]);
        usedSpecies.add(candidates[i].species.id);
      }
    }

    for (let idx = 0; idx < selected.length; idx += 1) {
      const { species, kind, parentA, parentB } = selected[idx];
      const spot = this.findDryNestSpot(parentA.x, parentA.z, species, waterLevel, 260, true);
      if (spot === null) {
        continue;
      }
      const radius = this.computeNestRadius(species, kind);
      const eggCount = Math.min(5, Math.max(2, 2 + Math.floor(this.nestRng.next() * 4)));
      const duration = this.nestRng.range(78, 108);
      const progress = INITIAL_NEST_PROGRESS[this.nests.length] ?? 0.5;
      const bounds = this.getNestGuardBounds(species, radius);

      // When placed onto a WorldHabitats sunlit nesting clearing, gently position parentA beside it
      // at full body-length clearance so giant sauropods guard outside the mound without clipping.
      if (
        spot.fromHabitat &&
        Math.hypot(spot.x - this.spawnX, spot.z - this.spawnZ) > SPAWN_CAMERA_CLEARANCE + 4
      ) {
        let placed = false;
        for (let ring = 0; ring < 2 && !placed; ring += 1) {
          const guardDist = bounds.minDist + 0.5 + ring * 1.4;
          for (let a = 0; a < 12; a += 1) {
            const ang = (a / 12) * Math.PI * 2;
            const gx = clamp(spot.x + Math.cos(ang) * guardDist, -EDGE_LIMIT + 14, EDGE_LIMIT - 14);
            const gz = clamp(spot.z + Math.sin(ang) * guardDist, -EDGE_LIMIT + 14, EDGE_LIMIT - 14);
            const ok =
              species.locomotion === 'semiaquatic'
                ? this.isSemiaquaticNavigable(gx, gz, species, waterLevel)
                : this.isTerrestrialWalkable(gx, gz, species, waterLevel, 0.05);
            if (ok && Math.hypot(gx - this.spawnX, gz - this.spawnZ) > SPAWN_CAMERA_CLEARANCE) {
              parentA.x = gx;
              parentA.z = gz;
              parentA.y = this.terrain.getHeightAt(gx, gz);
              parentA.heading = Math.atan2(spot.x - gx, spot.z - gz);
              parentA.mind.intent = 'guardNest';
              parentA.targetX = gx;
              parentA.targetZ = gz;
              parentA.stateTimer = this.nestRng.range(5.0, 9.0);
              placed = true;
              break;
            }
          }
        }
      }

      const attended =
        Math.hypot(parentA.x - spot.x, parentA.z - spot.z) <= bounds.attendDist ||
        Math.hypot(parentB.x - spot.x, parentB.z - spot.z) <= bounds.attendDist;

      this.nests.push({
        id: this.nextNestId++,
        speciesId: species.id,
        kind,
        x: spot.x,
        y: spot.y,
        z: spot.z,
        radius,
        eggCount,
        herdId: parentA.herdId,
        parentASerial: parentA.mind.serial,
        parentBSerial: parentB.mind.serial,
        homeX: parentA.territoryX,
        homeZ: parentA.territoryZ,
        duration,
        progress,
        floodedSeconds: 0,
        attended,
      });
    }
  }

  private updateNests(dt: number, env: FaunaEnvironmentInput): void {
    for (let i = this.nests.length - 1; i >= 0; i -= 1) {
      const nest = this.nests[i];
      const nestSpecIdx = this.speciesById.get(nest.speciesId);
      const nestSpecies = nestSpecIdx !== undefined ? this.speciesList[nestSpecIdx] : undefined;
      const attendRadius =
        nestSpecies !== undefined
          ? this.getNestGuardBounds(nestSpecies, nest.radius).attendDist
          : Math.max(11, nest.radius * 1.5 + 8.5);

      let attendingParent: FaunaRecord | null = null;
      let attendingDist = Infinity;
      let anyParent: FaunaRecord | null = null;

      for (let j = 0; j < this.activeCount; j += 1) {
        const candidate = this.pool[this.activeIndices[j]];
        if (!candidate.active || candidate.state === 'die' || !parentOfNest(candidate, nest)) {
          continue;
        }
        if (anyParent === null) {
          anyParent = candidate;
        }
        const dist = Math.hypot(candidate.x - nest.x, candidate.z - nest.z);
        if (dist <= attendRadius && dist < attendingDist) {
          attendingDist = dist;
          attendingParent = candidate;
        }
      }

      nest.attended = attendingParent !== null;
      const status = stepNestIncubation(nest, env, dt);
      if (status === 'waiting') {
        continue;
      }

      this.nests.splice(i, 1);
      if (status === 'lost') {
        continue;
      }

      const speciesIdx = this.speciesById.get(nest.speciesId);
      if (
        speciesIdx === undefined ||
        this.freeCount <= 0 ||
        this.speciesLivingCounts[speciesIdx] >= this.getSpeciesCap(speciesIdx)
      ) {
        continue;
      }

      const species = this.speciesList[speciesIdx];
      let spawnX = nest.x;
      let spawnZ = nest.z;
      for (let a = 0; a < 8; a += 1) {
        const ang = (a / 8) * Math.PI * 2 + this.nestRng.range(-0.2, 0.2);
        const r = Math.max(1.2, nest.radius + 0.65);
        const cx = clamp(nest.x + Math.sin(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
        const cz = clamp(nest.z + Math.cos(ang) * r, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
        const ok =
          species.locomotion === 'semiaquatic'
            ? this.isSemiaquaticNavigable(cx, cz, species, env.waterLevel)
            : this.isTerrestrialWalkable(cx, cz, species, env.waterLevel, species.maxWaterDepthM);
        if (ok) {
          spawnX = cx;
          spawnZ = cz;
          break;
        }
      }

      const offspring = this.spawnAnimal(
        species,
        speciesIdx,
        nest.herdId,
        spawnX,
        spawnZ,
        'juvenile',
        nest.homeX,
        nest.homeZ,
        env.waterLevel,
      );
      if (offspring !== null) {
        offspring.ageSeconds = 0;
        offspring.scale = 0.56;
        const guardianSerial =
          attendingParent?.mind.serial ?? anyParent?.mind.serial ?? nest.parentASerial;
        offspring.mind.guardian = guardianSerial;
        offspring.mind.guardianSerial = guardianSerial;
        this.births += 1;
        this.note(offspring, 'hatch');
      }
    }
  }

  private completeReproduction(
    parentA: FaunaRecord,
    parentB: FaunaRecord,
    species: FaunaSpeciesConfig,
    speciesIdx: number,
    waterLevel: number,
  ): NestRecord | null {
    if (this.freeCount <= 0) {
      return null;
    }

    const cooldown = species.reproCooldownSeconds * this.rng.range(0.85, 1.18);
    parentA.reproCooldown = cooldown;
    parentB.reproCooldown = cooldown;
    parentA.energy = clamp01(parentA.energy - 0.14);

    // Egg-laying terrestrial & semiaquatic species lay a guarded egg clutch when capacity allows
    // and neither parent is already tending an active nest (aquatic live-bearers & overflow spawn directly).
    const canLayNest =
      species.locomotion !== 'aquatic' &&
      species.locomotion !== 'flying' &&
      this.nests.length < MAX_ACTIVE_NESTS &&
      this.getNestForAnimal(parentA.mind.serial) === null &&
      this.getNestForAnimal(parentB.mind.serial) === null;

    if (canLayNest) {
      const spot = this.findDryNestSpot(parentA.x, parentA.z, species, waterLevel, 65, false);
      if (spot !== null) {
        const kind = chooseNestKindForSpecies(species);
        const radius = this.computeNestRadius(species, kind);
        const bounds = this.getNestGuardBounds(species, radius);
        const eggCount = Math.min(5, Math.max(2, 2 + Math.floor(this.nestRng.next() * 4)));
        const duration = this.nestRng.range(75, 110);
        const nest: NestRecord = {
          id: this.nextNestId++,
          speciesId: species.id,
          kind,
          x: spot.x,
          y: spot.y,
          z: spot.z,
          radius,
          eggCount,
          herdId: parentA.herdId,
          parentASerial: parentA.mind.serial,
          parentBSerial: parentB.mind.serial,
          homeX: parentA.territoryX,
          homeZ: parentA.territoryZ,
          duration,
          progress: 0,
          floodedSeconds: 0,
          attended: Math.hypot(parentA.x - spot.x, parentA.z - spot.z) <= bounds.attendDist,
        };
        this.nests.push(nest);
        parentA.mind.intent = 'guardNest';
        this.note(parentA, 'nest');
        return nest;
      }
    }

    let spawnX = parentA.x + this.rng.range(-4, 4);
    let spawnZ = parentA.z + this.rng.range(-4, 4);
    spawnX = clamp(spawnX, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
    spawnZ = clamp(spawnZ, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);

    if (species.locomotion === 'aquatic') {
      if (waterLevel - this.terrain.getHeightAt(spawnX, spawnZ) < 1.8) {
        spawnX = parentA.x;
        spawnZ = parentA.z;
      }
    } else if (species.locomotion !== 'flying') {
      const groundY = this.terrain.getHeightAt(spawnX, spawnZ);
      if (Math.max(0, waterLevel - groundY) > species.maxWaterDepthM) {
        spawnX = parentA.x;
        spawnZ = parentA.z;
      }
    }

    const offspring = this.spawnAnimal(
      species,
      speciesIdx,
      parentA.herdId,
      spawnX,
      spawnZ,
      'juvenile',
      parentA.territoryX,
      parentA.territoryZ,
      waterLevel,
    );

    if (offspring !== null) {
      if (species.locomotion === 'aquatic') {
        this.slotSwimBasin[offspring.id] = this.slotSwimBasin[parentA.id];
      }
      offspring.mind.guardian = parentA.mind.serial;
      offspring.mind.guardianSerial = parentA.mind.serial;
      this.note(offspring, 'birth');
      this.births += 1;
    }
    return null;
  }

  private updateAgeStage(record: FaunaRecord, species: FaunaSpeciesConfig, dt: number): void {
    let nextStage: FaunaAgeStage = 'adult';
    if (record.ageSeconds < species.adultAgeSeconds) {
      nextStage = 'juvenile';
    } else if (record.ageSeconds >= species.lifespanSeconds * 0.78) {
      nextStage = 'elder';
    }

    if (nextStage !== 'juvenile') {
      record.mind.guardian = -1;
      record.mind.guardianSerial = undefined;
    }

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
      } else if (species.locomotion === 'aquatic') {
        const pool = this.lakeBasinSwimSpots.length > 0 ? this.lakeBasinSwimSpots : this.swimSpots;
        if (pool.length > 0) {
          const spot = this.rng.pick(pool);
          x = spot.x;
          z = spot.z;
          found = true;
        }
      } else if (species.locomotion === 'semiaquatic') {
        if (this.swimSpots.length > 0) {
          const spot = this.rng.pick(this.swimSpots);
          x = spot.x;
          z = spot.z;
          found = true;
        } else if (this.baskSpots.length > 0) {
          const spot = this.rng.pick(this.baskSpots);
          x = spot.x;
          z = spot.z;
          found = true;
        }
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

    // 3. Dry elevated roosting ridges for pterosaurs (prepend 3D cliff stick-roost habitats first).
    this.habitatRoostCount = 0;
    for (let i = 0; i < this.habitats.roosts.length; i += 1) {
      const roost = this.habitats.roosts[i];
      const gy = Math.max(roost.y, this.terrain.getHeightAt(roost.x, roost.z));
      if (gy > waterLevel + 2) {
        this.roostSpots.push({ x: roost.x, z: roost.z, groundY: gy });
        this.habitatRoostCount += 1;
      }
    }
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

    // 6. Precompute deep-water navigation waypoints (`swimSpots`, waterDepth >= 2.5m)
    // across central lagoon (14-18m) & deep river thalweg reaches (8-12m), skipping ~0.30m gravel fords.
    const minSwimSpacingSq = 8.5 * 8.5;
    const addSwimSpot = (x: number, z: number, groundY: number, basinId: number): boolean => {
      const depth = waterLevel - groundY;
      if (depth < 2.5 || Math.abs(x) > EDGE_LIMIT - 8 || Math.abs(z) > EDGE_LIMIT - 8) {
        return false;
      }
      for (let i = 0; i < this.swimSpots.length; i += 1) {
        const ex = this.swimSpots[i];
        const dx = ex.x - x;
        const dz = ex.z - z;
        if (dx * dx + dz * dz < minSwimSpacingSq) {
          return false;
        }
      }
      this.swimSpots.push({ x, z, groundY, depth, basinId });
      return true;
    };

    // 6a. Deep central lagoon swimming bowl (basinId = 0).
    addSwimSpot(this.lakeX, this.lakeZ, this.terrain.getHeightAt(this.lakeX, this.lakeZ), 0);
    const lakeRingFracs = [0.22, 0.44, 0.64, 0.78];
    for (let rIdx = 0; rIdx < lakeRingFracs.length; rIdx += 1) {
      const rad = this.lakeRadius * lakeRingFracs[rIdx];
      const angCount = rIdx === 0 ? 8 : rIdx === 1 ? 14 : 18;
      for (let a = 0; a < angCount; a += 1) {
        const ang = (a / angCount) * Math.PI * 2 + rIdx * 0.2;
        const sx = this.lakeX + Math.cos(ang) * rad;
        const sz = this.lakeZ + Math.sin(ang) * rad;
        addSwimSpot(sx, sz, this.terrain.getHeightAt(sx, sz), 0);
      }
    }

    // 6b. Deep river thalweg reaches (following wider 45-65m channel, skipping shallow gravel fords).
    const riverOffsets = [-0.52, -0.28, 0, 0.28, 0.52];
    let currentRiverSeg = 1;
    let inDeepReach = false;
    const lakeConnectedSegments = new Set<number>();
    for (let i = 0; i < riverPath.length; i += 1) {
      const node = riverPath[i];
      if (node.t < 0.22 || node.t > 0.96) continue;
      const perpX = -node.tz;
      const perpZ = node.tx;
      let bestX = node.x;
      let bestZ = node.z;
      let bestGroundY = this.terrain.getHeightAt(node.x, node.z);
      let bestDepth = waterLevel - bestGroundY;

      for (let o = 0; o < riverOffsets.length; o += 1) {
        const ox = node.x + perpX * node.halfWidth * riverOffsets[o];
        const oz = node.z + perpZ * node.halfWidth * riverOffsets[o];
        const gy = this.terrain.getHeightAt(ox, oz);
        const depth = waterLevel - gy;
        if (depth > bestDepth) {
          bestDepth = depth;
          bestGroundY = gy;
          bestX = ox;
          bestZ = oz;
        }
      }

      if (bestDepth < 2.5) {
        inDeepReach = false;
        continue;
      }
      if (!inDeepReach) {
        currentRiverSeg += 1;
        inDeepReach = true;
      }
      const nearLake = Math.hypot(bestX - this.lakeX, bestZ - this.lakeZ) <= this.lakeRadius * 1.25;
      if (nearLake) {
        lakeConnectedSegments.add(currentRiverSeg);
      }
      addSwimSpot(bestX, bestZ, bestGroundY, nearLake ? 0 : currentRiverSeg);
    }

    // Merge river reaches contiguous with the lake into basinId = 0 so aquatic species
    // smoothly cruise between the lake bowl and lower river without hitting any ford.
    for (let i = 0; i < this.swimSpots.length; i += 1) {
      const spot = this.swimSpots[i];
      if (lakeConnectedSegments.has(spot.basinId)) {
        spot.basinId = 0;
      }
      if (spot.basinId === 0) {
        this.lakeBasinSwimSpots.push(spot);
      }
    }
    if (this.swimSpots.length === 0) {
      const fallbackGy = this.terrain.getHeightAt(this.lakeX, this.lakeZ);
      const fallback: SwimSpot = {
        x: this.lakeX,
        z: this.lakeZ,
        groundY: fallbackGy,
        depth: Math.max(2.0, waterLevel - fallbackGy),
        basinId: 0,
      };
      this.swimSpots.push(fallback);
      this.lakeBasinSwimSpots.push(fallback);
    } else if (this.lakeBasinSwimSpots.length === 0) {
      for (let i = 0; i < this.swimSpots.length; i += 1) {
        this.lakeBasinSwimSpots.push(this.swimSpots[i]);
      }
    }

    // 7. Precompute gentle sunlit dry basking sandbars (`baskSpots`, waterDepth === 0)
    // along riverbanks and lake margins for semiaquatic hauling out.
    const minBaskSpacingSq = 7.5 * 7.5;
    const addBaskSpot = (
      x: number,
      z: number,
      waterX: number,
      waterZ: number,
    ): boolean => {
      if (Math.abs(x) > EDGE_LIMIT - 12 || Math.abs(z) > EDGE_LIMIT - 12) return false;
      if (Math.hypot(x - this.volcanoX, z - this.volcanoZ) < VOLCANO_EXCLUDE_RADIUS + 10) {
        return false;
      }
      const sample = this.terrain.sampleAt(x, z);
      if (
        sample.waterDepth !== 0 ||
        sample.height <= waterLevel + 0.06 ||
        sample.height > waterLevel + 2.2 ||
        sample.slope > 0.28 ||
        this.flora.isBlockedByTree(x, z, 1.8)
      ) {
        return false;
      }
      for (let i = 0; i < this.baskSpots.length; i += 1) {
        const ex = this.baskSpots[i];
        const dx = ex.x - x;
        const dz = ex.z - z;
        if (dx * dx + dz * dz < minBaskSpacingSq) {
          return false;
        }
      }
      this.baskSpots.push({ x, z, groundY: sample.height, waterX, waterZ });
      return true;
    };

    // 7a. River sandbars & point bars.
    for (let i = 0; i < riverPath.length; i += 2) {
      const node = riverPath[i];
      if (node.t < 0.24 || node.t > 0.94) continue;
      const perpX = -node.tz;
      const perpZ = node.tx;
      for (const side of [-1, 1]) {
        for (let wMul = 0.95; wMul <= 1.85; wMul += 0.1) {
          const bx = node.x + perpX * side * node.halfWidth * wMul;
          const bz = node.z + perpZ * side * node.halfWidth * wMul;
          if (addBaskSpot(bx, bz, node.x, node.z)) {
            break;
          }
        }
      }
    }

    // 7b. Lake shore sandbars & sunlit beaches.
    for (let i = 0; i < 36; i += 1) {
      const ang = (i / 36) * Math.PI * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const waterX = this.lakeX + cosA * (this.lakeRadius * 0.65);
      const waterZ = this.lakeZ + sinA * (this.lakeRadius * 0.65);
      for (let r = this.lakeRadius * 0.85; r <= this.lakeRadius * 1.48; r += 2.2) {
        const bx = this.lakeX + cosA * r;
        const bz = this.lakeZ + sinA * r;
        if (addBaskSpot(bx, bz, waterX, waterZ)) {
          break;
        }
      }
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
        let spawnBasinId = 0;
        if (species.locomotion === 'flying') {
          x = clamp(home.x + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
          z = clamp(home.z + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
        } else if (species.locomotion === 'aquatic') {
          const deepPool =
            this.lakeBasinSwimSpots.length > 0 ? this.lakeBasinSwimSpots : this.swimSpots;
          const spot = deepPool[(i * 3 + sIdx) % deepPool.length];
          spawnBasinId = spot.basinId;
          x = spot.x;
          z = spot.z;
          for (let attempt = 0; attempt < 12; attempt += 1) {
            const cx = clamp(spot.x + this.rng.range(-10, 10), -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
            const cz = clamp(spot.z + this.rng.range(-10, 10), -EDGE_LIMIT + 10, EDGE_LIMIT - 10);
            if (waterLevel - this.terrain.getHeightAt(cx, cz) >= 2.5) {
              x = cx;
              z = cz;
              break;
            }
          }
        } else if (species.locomotion === 'semiaquatic') {
          // Spawn ~70% directly in river/lake water and ~30% on adjacent gentle banks so waterways immediately come alive.
          const useBank = this.baskSpots.length > 0 && i % 3 === 2;
          if (useBank) {
            const bank = this.baskSpots[(i * 5 + sIdx * 3) % this.baskSpots.length];
            x = bank.x;
            z = bank.z;
          } else if (this.swimSpots.length > 0) {
            const spot = this.swimSpots[(i * 4 + sIdx * 3) % this.swimSpots.length];
            x = spot.x;
            z = spot.z;
          }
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
          if (species.locomotion === 'aquatic') {
            this.slotSwimBasin[record.id] = spawnBasinId;
          }
          record.hunger = this.rng.range(0.05, 0.38);
          record.thirst = species.locomotion === 'aquatic' ? 0 : this.rng.range(0.05, 0.34);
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

    if (species.locomotion === 'aquatic') {
      const deepPool =
        this.lakeBasinSwimSpots.length > 0 ? this.lakeBasinSwimSpots : this.swimSpots;
      if (deepPool.length > 0) {
        const idx = Math.floor((groupIndex / Math.max(1, groupCount)) * deepPool.length);
        const spot = deepPool[idx % deepPool.length];
        return { x: spot.x, z: spot.z };
      }
      return { x: this.lakeX, z: this.lakeZ };
    }

    if (species.locomotion === 'semiaquatic') {
      if (this.swimSpots.length > 0) {
        const idx = Math.floor((groupIndex / Math.max(1, groupCount)) * this.swimSpots.length);
        const spot = this.swimSpots[idx % this.swimSpots.length];
        return { x: spot.x, z: spot.z };
      }
      if (this.baskSpots.length > 0) {
        const idx = Math.floor((groupIndex / Math.max(1, groupCount)) * this.baskSpots.length);
        const spot = this.baskSpots[idx % this.baskSpots.length];
        return { x: spot.x, z: spot.z };
      }
      return { x: this.lakeX, z: this.lakeZ };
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
    let y: number;
    if (species.locomotion === 'flying') {
      y = Math.max(groundY, waterLevel) + this.rng.range(15, 30);
    } else if (species.locomotion === 'aquatic') {
      const minSub = groundY + 0.8;
      const maxSub = Math.max(minSub, waterLevel - 0.8);
      y = clamp(lerp(minSub, maxSub, this.rng.range(0.28, 0.78)), minSub, maxSub);
    } else if (species.locomotion === 'semiaquatic') {
      const depth = Math.max(0, waterLevel - groundY);
      const floatY = this.getSemiTargetWaterY(species, groundY, waterLevel, depth, false);
      y = lerp(groundY, floatY, immersion(species, depth));
    } else {
      y = groundY;
    }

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

    this.bypassTime[slotId] = 0;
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
    record.thirst = species.locomotion === 'aquatic' ? 0 : 0.12;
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

    if (species.locomotion === 'aquatic' || species.locomotion === 'semiaquatic') {
      record.mind.intent = 'patrol';
      const initialSwim = this.pickCruiseSwimSpot(
        record,
        waterLevel,
        species.locomotion === 'aquatic' ? 0 : -1,
      );
      if (initialSwim !== null) {
        record.targetX = initialSwim.x;
        record.targetZ = initialSwim.z;
      }
    }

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
    this.slotSwimBasin[slotId] = 0;
    this.slotBreathTimer[slotId] = this.rng.range(14, 34);
    this.slotBreathWindow[slotId] = 0;
    this.slotBaskCooldown[slotId] = this.rng.range(12, 42);
    this.slotBaskWaterX[slotId] = this.lakeX;
    this.slotBaskWaterZ[slotId] = this.lakeZ;
    this.slotBaskNoted[slotId] = 0;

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
    this.slotSwimBasin[slotId] = 0;
    this.slotBreathTimer[slotId] = 0;
    this.slotBreathWindow[slotId] = 0;
    this.slotBaskCooldown[slotId] = 0;
    this.slotBaskWaterX[slotId] = 0;
    this.slotBaskWaterZ[slotId] = 0;
    this.slotBaskNoted[slotId] = 0;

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
