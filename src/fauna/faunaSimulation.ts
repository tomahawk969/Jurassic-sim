import { strideMetres } from './gait';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  FaunaAIState,
  FaunaAgeStage,
  FaunaEnvironmentInput,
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

interface WaterSpot {
  x: number;
  z: number;
  groundY: number;
}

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

  private readonly speciesById = new Map<string, number>();
  private readonly pool: FaunaRecord[] = new Array<FaunaRecord>(POOL_CAPACITY);
  private readonly freeStack = new Int32Array(POOL_CAPACITY);
  private freeCount = POOL_CAPACITY;

  private readonly activeIndices = new Int32Array(POOL_CAPACITY);
  private readonly activePos = new Int32Array(POOL_CAPACITY);
  private activeCount = 0;

  private readonly slotSpeciesIdx = new Int16Array(POOL_CAPACITY);
  private readonly slotAlertTimer = new Float32Array(POOL_CAPACITY);
  private readonly speciesLivingCounts: Int32Array;
  private readonly speciesActiveCounts: Int32Array;
  private readonly speciesMigrationCooldown: Float32Array;
  private readonly speciesTargetCounts: Int32Array;
  private readonly herdHomes = new Map<number, { x: number; z: number }>();

  // Precomputed shoreline drinking spots, lake air spots, and dry roosting ridges.
  private readonly waterSpots: WaterSpot[] = [];
  private readonly flightWaterSpots: FlightSpot[] = [];
  private readonly roostSpots: FlightSpot[] = [];
  private readonly edgePassSpots: FlightSpot[] = [];

  private readonly lakeX: number;
  private readonly lakeZ: number;
  private readonly lakeRadius: number;
  private readonly volcanoX: number;
  private readonly volcanoZ: number;
  private readonly spawnX: number;
  private readonly spawnZ: number;

  private quality: QualityPresetConfig;
  private nextHerdId = 1;
  private tickCount = 0;
  private migrationCheckTimer = 4.0;

  // Cumulative ecological event counters.
  private births = 0;
  private deaths = 0;
  private migrations = 0;
  private huntsCompleted = 0;
  private grazesCompleted = 0;
  private drinksCompleted = 0;
  private fleesTriggered = 0;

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

    this.rng = new SeededRandom(seed).fork('fauna-sim');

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
   * Looks up a single active fauna record by slot id.
   */
  getAnimalById(id: number): FaunaRecord | undefined {
    if (id < 0 || id >= POOL_CAPACITY) {
      return undefined;
    }
    const record = this.pool[id];
    return record.active ? record : undefined;
  }

  /**
   * Returns a lightweight camera-follow snapshot for the requested animal id,
   * or null if the slot is invalid or inactive.
   */
  getFollowTargetPose(id: number): FollowTargetPose | null {
    const record = this.getAnimalById(id);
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
      this.activePos[i] = -1;
      this.slotSpeciesIdx[i] = -1;
      this.slotAlertTimer[i] = 0;
      this.freeStack[i] = POOL_CAPACITY - 1 - i;
    }
    this.freeCount = POOL_CAPACITY;
    this.activeCount = 0;
    this.speciesLivingCounts.fill(0);
    this.speciesActiveCounts.fill(0);
    this.speciesMigrationCooldown.fill(0);
    this.herdHomes.clear();
  }

  private stepFixed(dt: number, env: FaunaEnvironmentInput): void {
    this.tickCount += 1;

    // Decay per-species migration cooldowns.
    for (let s = 0; s < this.speciesList.length; s += 1) {
      if (this.speciesMigrationCooldown[s] > 0) {
        this.speciesMigrationCooldown[s] = Math.max(0, this.speciesMigrationCooldown[s] - dt);
      }
    }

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
          this.deactivateAnimal(slotId);
          // Swap-remove moved the last active slot into `i`; re-evaluate `i`.
          continue;
        }
        i += 1;
        continue;
      }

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

      // Advance age and life stage transitions.
      record.ageSeconds += dt;
      this.updateAgeStage(record, species);
      if (record.ageSeconds >= species.lifespanSeconds) {
        this.transitionToDie(record, speciesIdx);
        i += 1;
        continue;
      }

      // Advance metabolic needs.
      const sleepMult = record.state === 'sleep' ? 0.35 : 1.0;
      const runMult = record.state === 'flee' || record.state === 'hunt' ? 1.55 : 1.0;
      const thirstMult = Math.max(0.65, env.thirstRateMultiplier);
      record.hunger = clamp01(record.hunger + species.hungerRatePerSec * sleepMult * runMult * dt);
      record.thirst = clamp01(
        record.thirst + species.thirstRatePerSec * sleepMult * thirstMult * dt,
      );

      if (record.state === 'sleep') {
        record.energy = clamp01(record.energy + 0.045 * dt);
      } else {
        const energyMult =
          record.state === 'flee' || record.state === 'hunt'
            ? 2.2
            : record.state === 'graze' || record.state === 'drink'
              ? 0.5
              : 1.0;
        record.energy = clamp01(record.energy - species.energyDrainPerSec * energyMult * dt);
      }

      // Health recovery or starvation/dehydration decline.
      if (record.hunger >= 0.98 || record.thirst >= 0.98) {
        record.health = Math.max(0, record.health - 0.012 * dt);
      } else if (record.hunger < 0.72 && record.thirst < 0.72 && record.health < 1) {
        record.health = Math.min(1, record.health + 0.008 * dt);
      }

      if (record.health <= 0) {
        this.transitionToDie(record, speciesIdx);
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
            const score = (1 - dist / hazard.radius) + Math.max(0, hazard.intensity);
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
            this.transitionToDie(record, speciesIdx);
            i += 1;
            continue;
          }
        }

        if (threatScore >= 0) {
          this.enterHazardFlee(record, threatHazardX, threatHazardZ, species);
        }
      }

      // Check predator threats (skipped while already fleeing or with no predators).
      if (
        allowHeavyQuery &&
        species.predatorSpeciesIds.length > 0 &&
        record.state !== 'flee'
      ) {
        const threat = this.findNearestPredator(record, species, sightScale);
        if (threat !== null) {
          this.enterFlee(record, threat, species);
          this.alertHerdMembers(record, threat);
        }
      }

      // Run state machine update.
      record.stateTimer -= dt;
      const lastX = record.x;
      const lastZ = record.z;
      if (species.locomotion === 'flying') {
        this.updateFlyingAnimal(record, species, speciesIdx, dt, env, sightScale, rainSlow, isNight, allowHeavyQuery);
      } else {
        this.updateTerrestrialAnimal(record, species, speciesIdx, dt, env, sightScale, rainSlow, isNight, allowHeavyQuery);
      }

      if (species.locomotion !== 'flying') {
        const stride = strideMetres(species.id,species.bodyHeightM,species.locomotion==='biped');
        const distance = Math.hypot(record.x-lastX,record.z-lastZ);
        record.stridePhase=(record.stridePhase+distance/Math.max(.01,stride*record.scale))%1;
      }
      // Advance animation stride/wing cycle phase proportional to ground speed.
      const speed = Math.hypot(record.vx, record.vz);
      const strideRate =
        species.locomotion === 'flying'
          ? record.state === 'sleep'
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
    const isSmallPackCarnivore =
      species.id === 'compsognathus' || species.id === 'coelophysis';

    // Flee state.
    if (record.state === 'flee') {
      const threat = this.getAnimalById(record.targetAnimalId);
      let fleeX = record.targetX;
      let fleeZ = record.targetZ;
      let safe = record.stateTimer <= 0;

      if (threat !== undefined && threat.state !== 'die') {
        const dx = record.x - threat.x;
        const dz = record.z - threat.z;
        const dist = Math.hypot(dx, dz);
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

      const fleeSpeed =
        species.runSpeedMps * rainSlow * (record.energy < 0.12 ? 0.72 : 1.0);
      this.moveTerrestrialToward(record, species, fleeX, fleeZ, fleeSpeed, dt, env.waterLevel);
      return;
    }

    // Sleep state.
    if (record.state === 'sleep') {
      record.vx = 0;
      record.vz = 0;
      record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
      record.y = this.terrain.getHeightAt(record.x, record.z);
      if (
        record.stateTimer <= 0 ||
        record.energy >= 0.92 ||
        record.thirst > 0.88 ||
        record.hunger > 0.9
      ) {
        this.enterWander(record, species);
      }
      return;
    }

    // Reproduce state.
    if (record.state === 'reproduce') {
      const mate = this.getAnimalById(record.targetAnimalId);
      if (
        mate === undefined ||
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

    // Drink state.
    if (record.state === 'drink') {
      const waterDepthAtPos = Math.max(
        0,
        env.waterLevel - this.terrain.getHeightAt(record.x, record.z),
      );
      const distToTarget = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (distToTarget <= Math.max(2.6, species.bodyRadiusM * 1.4) || waterDepthAtPos >= 0.03) {
        // Drinking in place at the safe shoreline.
        record.vx = 0;
        record.vz = 0;
        record.y = this.terrain.getHeightAt(record.x, record.z);
        record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
        if (record.stateTimer <= 0) {
          record.thirst = 0;
          record.energy = clamp01(record.energy + 0.08);
          this.drinksCompleted += 1;
          this.enterWander(record, species);
        }
      } else {
        this.moveTerrestrialToward(
          record,
          species,
          record.targetX,
          record.targetZ,
          species.walkSpeedMps * rainSlow,
          dt,
          env.waterLevel,
        );
        if (record.stateTimer <= -18) {
          // Fallback if path to bank took too long.
          record.thirst = Math.max(0, record.thirst - 0.55);
          this.drinksCompleted += 1;
          this.enterWander(record, species);
        }
      }
      return;
    }

    // Graze state (herbivore browsing + small pack carnivore foraging/scavenging).
    if (record.state === 'graze') {
      if (isSmallPackCarnivore) {
        const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
        if (dist <= 2.2) {
          record.vx = 0;
          record.vz = 0;
          record.y = this.terrain.getHeightAt(record.x, record.z);
          if (record.stateTimer <= 0) {
            record.hunger = Math.max(0, record.hunger - 0.62);
            record.energy = clamp01(record.energy + 0.06);
            this.grazesCompleted += 1;
            this.enterWander(record, species);
          }
        } else {
          this.moveTerrestrialToward(
            record,
            species,
            record.targetX,
            record.targetZ,
            species.walkSpeedMps * 1.15 * rainSlow,
            dt,
            env.waterLevel,
          );
          if (record.stateTimer <= -12) {
            record.hunger = Math.max(0, record.hunger - 0.45);
            this.grazesCompleted += 1;
            this.enterWander(record, species);
          }
        }
        return;
      }

      const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
      if (dist <= Math.max(3.0, species.bodyRadiusM * 1.65)) {
        record.vx = 0;
        record.vz = 0;
        record.y = this.terrain.getHeightAt(record.x, record.z);
        record.bank = lerp(record.bank, 0, Math.min(1, dt * 4));
        if (record.stateTimer <= 0) {
          if (record.targetPlantId >= 0) {
            this.flora.damagePlant(record.targetPlantId, 0.28);
          }
          record.hunger = Math.max(0, record.hunger - 0.62);
          record.energy = clamp01(record.energy + 0.07);
          this.grazesCompleted += 1;
          record.targetPlantId = -1;
          this.enterWander(record, species);
        }
      } else {
        this.moveTerrestrialToward(
          record,
          species,
          record.targetX,
          record.targetZ,
          species.walkSpeedMps * rainSlow,
          dt,
          env.waterLevel,
        );
        if (record.stateTimer <= -16) {
          record.hunger = Math.max(0, record.hunger - 0.35);
          this.grazesCompleted += 1;
          record.targetPlantId = -1;
          this.enterWander(record, species);
        }
      }
      return;
    }

    // Hunt state (carnivores chasing prey or approaching a carcass).
    if (record.state === 'hunt') {
      const target = this.getAnimalById(record.targetAnimalId);
      if (target === undefined || record.stateTimer <= 0) {
        if (isSmallPackCarnivore && allowHeavyQuery) {
          this.enterForage(record, species);
        } else {
          this.enterWander(record, species);
        }
        return;
      }

      const targetSpeciesIdx = this.slotSpeciesIdx[target.id];
      const targetRadius =
        targetSpeciesIdx >= 0 ? this.speciesList[targetSpeciesIdx].bodyRadiusM : 0.8;
      const dist = Math.hypot(target.x - record.x, target.z - record.z);

      // Scavenge an already-dying carcass (non-violent).
      if (target.state === 'die') {
        if (dist <= species.bodyRadiusM + targetRadius + 1.8) {
          record.hunger = 0;
          record.energy = clamp01(record.energy + 0.14);
          record.satiatedCooldown = this.rng.range(110, 170);
          this.huntsCompleted += 1;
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
      if (dist <= species.bodyRadiusM + targetRadius + 1.45) {
        this.transitionToDie(target, targetSpeciesIdx);
        record.hunger = 0;
        record.energy = clamp01(record.energy - 0.12);
        record.satiatedCooldown = this.rng.range(135, 215);
        this.huntsCompleted += 1;
        this.enterWander(record, species);
        return;
      }

      // Give prey a chance to outrun the predator cleanly.
      if (dist > species.sightRangeM * 1.35) {
        this.enterWander(record, species);
        return;
      }

      const chaseSpeed =
        species.runSpeedMps * rainSlow * (record.energy < 0.16 ? 0.72 : 1.0);
      this.moveTerrestrialToward(
        record,
        species,
        target.x,
        target.z,
        chaseSpeed,
        dt,
        env.waterLevel,
      );
      return;
    }

    // Wander state: evaluate drives and select next behavior.
    if (allowHeavyQuery && record.stateTimer <= 0) {
      // 1. Sleep when tired (or resting at night when mostly satisfied).
      if (
        record.energy < 0.24 ||
        (isNight && record.energy < 0.62 && record.hunger < 0.72 && record.thirst < 0.72 && this.rng.chance(0.5))
      ) {
        this.enterSleep(record, isNight);
        return;
      }

      // 2. Drink when thirsty.
      if (record.thirst > 0.56) {
        const spot = this.findNearestWaterSpot(record.x, record.z, env.waterLevel);
        if (spot !== null) {
          record.state = 'drink';
          record.targetX = spot.x;
          record.targetZ = spot.z;
          record.stateTimer = this.rng.range(2.5, 4.8);
          return;
        }
      }

      // 3. Eat: hunt/scavenge for carnivores, graze for herbivores.
      if (isCarnivore && record.hunger > 0.42 && record.satiatedCooldown <= 0) {
        if (species.preySpeciesIds.length > 0) {
          const prey = this.findNearestPrey(record, species, sightScale);
          if (prey !== null) {
            record.state = 'hunt';
            record.targetAnimalId = prey.id;
            record.targetX = prey.x;
            record.targetZ = prey.z;
            record.stateTimer = this.rng.range(18, 28);
            return;
          }
        }
        // Check for a nearby carcass to scavenge.
        const carcass = this.findNearestCarcass(record, species.sightRangeM * 1.15);
        if (carcass !== null) {
          record.state = 'hunt';
          record.targetAnimalId = carcass.id;
          record.targetX = carcass.x;
          record.targetZ = carcass.z;
          record.stateTimer = this.rng.range(18, 28);
          return;
        }
        // Small pack carnivore foraging fallback (compsognathus, coelophysis) so packs stay balanced when prey is scarce.
        if (isSmallPackCarnivore) {
          this.enterForage(record, species);
          return;
        }
      }

      if (isHerbivore && record.hunger > 0.4) {
        const plant = this.findPreferredPlant(record, species);
        if (plant !== null) {
          record.state = 'graze';
          record.targetPlantId = plant.id;
          record.targetX = plant.x;
          record.targetZ = plant.z;
          record.stateTimer = this.rng.range(2.6, 4.8);
          return;
        }
      }

      // 4. Reproduce when mature, healthy, fed, and below population ceiling.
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
          record.targetAnimalId = mate.id;
          record.targetX = mate.x;
          record.targetZ = mate.z;
          record.stateTimer = 26;
          return;
        }
      }

      // Otherwise choose a new wander waypoint with herd/territory bias.
      this.pickTerrestrialWanderTarget(record, species, env);
    }

    this.moveTerrestrialToward(
      record,
      species,
      record.targetX,
      record.targetZ,
      species.walkSpeedMps * rainSlow,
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

    // Sleep (perched on dry ridge or bank).
    if (record.state === 'sleep') {
      const groundY = this.terrain.getHeightAt(record.x, record.z);
      record.y = lerp(record.y, groundY + 0.08, Math.min(1, dt * 1.5));
      record.vx = 0;
      record.vz = 0;
      record.pitch = lerp(record.pitch, 0, Math.min(1, dt * 3));
      record.bank = lerp(record.bank, 0, Math.min(1, dt * 3));
      if (record.stateTimer <= 0 || record.energy >= 0.92) {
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
      if (dist < 5.5 || record.stateTimer <= 0) {
        if (record.state === 'graze') {
          record.hunger = Math.max(0, record.hunger - 0.65);
          record.energy = clamp01(record.energy + 0.08);
          this.grazesCompleted += 1;
        } else {
          record.thirst = 0;
          record.energy = clamp01(record.energy + 0.06);
          this.drinksCompleted += 1;
        }
        this.enterWander(record, species);
      }
      return;
    }

    // Reproduce in flock mid-air.
    if (record.state === 'reproduce') {
      const mate = this.getAnimalById(record.targetAnimalId);
      if (
        mate === undefined ||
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

    // Wander / soar above the valley.
    if (allowHeavyQuery && record.stateTimer <= 0) {
      if (
        record.energy < 0.25 ||
        (isNight && record.energy < 0.62 && this.rng.chance(0.45))
      ) {
        const roost = this.pickRoostSpot();
        if (roost !== null) {
          record.state = 'sleep';
          record.targetX = roost.x;
          record.targetZ = roost.z;
          record.targetY = roost.groundY + 0.08;
          record.stateTimer = this.rng.range(10, 22);
          return;
        }
      }

      if (record.thirst > 0.56 && this.flightWaterSpots.length > 0) {
        const spot = this.rng.pick(this.flightWaterSpots);
        record.state = 'drink';
        record.targetX = spot.x;
        record.targetZ = spot.z;
        record.targetY = env.waterLevel + 1.85;
        record.stateTimer = 18;
        return;
      }

      if (record.hunger > 0.44 && this.flightWaterSpots.length > 0) {
        const spot = this.rng.pick(this.flightWaterSpots);
        record.state = 'graze';
        record.targetX = spot.x;
        record.targetZ = spot.z;
        record.targetY = env.waterLevel + 1.9;
        record.stateTimer = 18;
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
          record.targetAnimalId = mate.id;
          record.stateTimer = 20;
          return;
        }
      }

      this.pickFlightWanderTarget(record, env.waterLevel);
    }

    const dist = Math.hypot(record.targetX - record.x, record.targetZ - record.z);
    if (dist < 14) {
      this.pickFlightWanderTarget(record, env.waterLevel);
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

    // Soft separation from other terrestrial animals to prevent overlapping piles.
    let sepX = 0;
    let sepZ = 0;
    const sepRadius = Math.max(2.8, species.bodyRadiusM * 2.4);
    const sepRadiusSq = sepRadius * sepRadius;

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
    }

    // Inward pull if approaching playable valley edges.
    if (Math.abs(record.x) > EDGE_LIMIT - 16 || Math.abs(record.z) > EDGE_LIMIT - 16) {
      const toCenterLen = Math.hypot(record.x, record.z) || 1;
      dx += (-record.x / toCenterLen) * 1.4;
      dz += (-record.z / toCenterLen) * 1.4;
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
    let moved = false;
    let chosenHeading = desiredHeading;
    let nextX = record.x;
    let nextZ = record.z;

    for (let k = 0; k < STEER_OFFSETS.length; k += 1) {
      const testHeading = desiredHeading + STEER_OFFSETS[k];
      const sinH = Math.sin(testHeading);
      const cosH = Math.cos(testHeading);
      const candX = clamp(record.x + sinH * stepDist, -EDGE_LIMIT, EDGE_LIMIT);
      const candZ = clamp(record.z + cosH * stepDist, -EDGE_LIMIT, EDGE_LIMIT);
      const probeX = clamp(record.x + sinH * lookAhead, -EDGE_LIMIT, EDGE_LIMIT);
      const probeZ = clamp(record.z + cosH * lookAhead, -EDGE_LIMIT, EDGE_LIMIT);

      if (
        this.isTerrestrialWalkable(candX, candZ, species, waterLevel, maxWaterAllowed) &&
        (k >= 6 || this.isTerrestrialWalkable(probeX, probeZ, species, waterLevel, maxWaterAllowed))
      ) {
        chosenHeading = testHeading;
        nextX = candX;
        nextZ = candZ;
        moved = true;
        break;
      }
    }

    // Smoothly turn toward chosen heading.
    const angleDiff = wrapAngle(chosenHeading - record.heading);
    const maxTurn = species.turnSpeedRadps * dt;
    const appliedTurn = clamp(angleDiff, -maxTurn, maxTurn);
    record.heading = wrapAngle(record.heading + appliedTurn);
    record.bank = lerp(record.bank, clamp(-appliedTurn / Math.max(0.01, dt) * 0.08, -0.18, 0.18), Math.min(1, dt * 6));

    if (moved) {
      const oldX = record.x;
      const oldZ = record.z;
      record.x = nextX;
      record.z = nextZ;
      record.vx = (record.x - oldX) / Math.max(0.001, dt);
      record.vz = (record.z - oldZ) / Math.max(0.001, dt);
    } else {
      // Gentle escape nudge toward valley center if boxed in.
      const toCenterLen = Math.hypot(record.x, record.z) || 1;
      const escX = clamp(record.x - (record.x / toCenterLen) * stepDist * 0.5, -EDGE_LIMIT, EDGE_LIMIT);
      const escZ = clamp(record.z - (record.z / toCenterLen) * stepDist * 0.5, -EDGE_LIMIT, EDGE_LIMIT);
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

    // Gentle flock cohesion and separation with nearby pterosaurs.
    let cohX = 0;
    let cohZ = 0;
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
        cohCount += 1;
      }
    }

    if (cohCount > 0 && record.state === 'wander') {
      dx += (cohX / cohCount - record.x) * 0.28;
      dz += (cohZ / cohCount - record.z) * 0.28;
    }
    dx += sepX * 14;
    dz += sepZ * 14;

    const desiredHeading = Math.atan2(dx, dz);
    const angleDiff = wrapAngle(desiredHeading - record.heading);
    const maxTurn = species.turnSpeedRadps * dt;
    const appliedTurn = clamp(angleDiff, -maxTurn, maxTurn);
    record.heading = wrapAngle(record.heading + appliedTurn);

    const turnRate = appliedTurn / Math.max(0.001, dt);
    record.bank = lerp(record.bank, clamp(-turnRate * 0.42, -0.58, 0.58), Math.min(1, dt * 4));

    const sinH = Math.sin(record.heading);
    const cosH = Math.cos(record.heading);
    record.x = clamp(record.x + sinH * speed * dt, -EDGE_LIMIT, EDGE_LIMIT);
    record.z = clamp(record.z + cosH * speed * dt, -EDGE_LIMIT, EDGE_LIMIT);
    record.vx = sinH * speed;
    record.vz = cosH * speed;

    const groundOrWater = Math.max(this.terrain.getHeightAt(record.x, record.z), waterLevel);
    const minAlt = record.state === 'graze' || record.state === 'drink' ? groundOrWater + 1.3 : groundOrWater + 12;
    const maxAlt = groundOrWater + 34;
    const clampedTargetY = clamp(targetY, minAlt, maxAlt);
    const prevY = record.y;
    record.y = lerp(record.y, clampedTargetY, Math.min(1, dt * 1.4));
    record.y = clamp(record.y, minAlt - 0.3, maxAlt + 4);

    const vy = (record.y - prevY) / Math.max(0.001, dt);
    const desiredPitch = clamp(-Math.atan2(vy, Math.max(1, speed)), -0.42, 0.42);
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

    // Approximate slope via small finite difference to avoid full sampleAt allocation.
    const step = 0.8;
    const hx = this.terrain.getHeightAt(x + step, z) - groundY;
    const hz = this.terrain.getHeightAt(x, z + step) - groundY;
    const slope = Math.hypot(hx, hz) / Math.hypot(hx, hz, step);
    if (slope > species.maxSlope) {
      return false;
    }

    if (this.flora.isBlockedByTree(x, z, species.bodyRadiusM * 0.72)) {
      return false;
    }

    return true;
  }

  private findNearestPredator(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    sightScale: number,
  ): FaunaRecord | null {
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
      if (!species.predatorSpeciesIds.includes(other.speciesId)) {
        continue;
      }
      // Relaxed alert when predator is sleeping far away.
      const effectiveRange = other.state === 'sleep' ? maxRange * 0.45 : maxRange;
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

  private findNearestPrey(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    sightScale: number,
  ): FaunaRecord | null {
    const range = Math.max(species.sightRangeM * sightScale, species.hearingRangeM);
    let best: FaunaRecord | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state === 'die') {
        continue;
      }
      if (!species.preySpeciesIds.includes(other.speciesId)) {
        continue;
      }
      const dx = other.x - record.x;
      const dz = other.z - record.z;
      const dist = Math.hypot(dx, dz);
      if (dist > range) {
        continue;
      }
      // Slightly prefer wounded, sleeping, or juvenile prey.
      const vulnBias =
        other.ageStage === 'juvenile' ? 0.8 : other.state === 'sleep' ? 0.85 : 1.0;
      const score = dist * vulnBias;
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    return best;
  }

  private findNearestCarcass(record: FaunaRecord, maxRange: number): FaunaRecord | null {
    let best: FaunaRecord | null = null;
    let bestDistSq = maxRange * maxRange;

    for (let i = 0; i < this.activeCount; i += 1) {
      const otherId = this.activeIndices[i];
      if (otherId === record.id) {
        continue;
      }
      const other = this.pool[otherId];
      if (!other.active || other.state !== 'die' || other.decayProgress >= 0.72) {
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
    const candidates = this.flora.findEdiblePlantsInRadius(record.x, record.z, 55, 16);
    if (candidates.length === 0) {
      const wider = this.flora.findEdiblePlantsInRadius(record.x, record.z, 110, 12);
      if (wider.length === 0) {
        return null;
      }
      const p = wider[0];
      return { id: p.id, x: p.x, z: p.z };
    }

    // First pass: healthy plant in preferred canopy layer.
    for (let i = 0; i < candidates.length; i += 1) {
      const plant = candidates[i];
      if (plant.health < 0.35) {
        continue;
      }
      const pSpec = getFloraSpecies(plant.speciesId);
      if (pSpec !== undefined && species.preferredFloraLayers.includes(pSpec.canopyLayer)) {
        return { id: plant.id, x: plant.x, z: plant.z };
      }
    }

    // Second pass: any healthy edible plant.
    for (let i = 0; i < candidates.length; i += 1) {
      if (candidates[i].health >= 0.32) {
        return { id: candidates[i].id, x: candidates[i].x, z: candidates[i].z };
      }
    }

    // Fallback: closest available edible plant.
    return { id: candidates[0].id, x: candidates[0].x, z: candidates[0].z };
  }

  private findReproMate(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
  ): FaunaRecord | null {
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
    x: number,
    z: number,
    waterLevel: number,
  ): WaterSpot | null {
    let best: WaterSpot | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < this.waterSpots.length; i += 1) {
      const spot = this.waterSpots[i];
      const depth = Math.max(0, waterLevel - spot.groundY);
      if (depth > 0.48) {
        continue;
      }
      const dx = spot.x - x;
      const dz = spot.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = spot;
      }
    }

    return best ?? (this.waterSpots.length > 0 ? this.waterSpots[0] : null);
  }

  private pickRoostSpot(): FlightSpot | null {
    if (this.roostSpots.length === 0) {
      return null;
    }
    return this.rng.pick(this.roostSpots);
  }

  private enterFlee(
    record: FaunaRecord,
    threat: FaunaRecord,
    species: FaunaSpeciesConfig,
  ): void {
    const dx = record.x - threat.x;
    const dz = record.z - threat.z;
    const dist = Math.hypot(dx, dz) || 1;
    record.state = 'flee';
    record.targetAnimalId = threat.id;
    record.targetX = clamp(record.x + (dx / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    record.targetZ = clamp(record.z + (dz / dist) * 42, -EDGE_LIMIT, EDGE_LIMIT);
    record.stateTimer = this.rng.range(6.5, 11.5);
    record.targetPlantId = -1;
    this.slotAlertTimer[record.id] = 6.0;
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
    }

    record.state = 'flee';
    record.targetAnimalId = -1;
    record.targetPlantId = -1;
    record.targetX = clamp(record.x + dirX * 56, -EDGE_LIMIT, EDGE_LIMIT);
    record.targetZ = clamp(record.z + dirZ * 56, -EDGE_LIMIT, EDGE_LIMIT);
    if (species.locomotion === 'flying') {
      record.targetY = Math.max(record.y, this.terrain.getEffectiveWaterLevel() + 24);
    }
    record.stateTimer = Math.max(record.stateTimer, this.rng.range(6.0, 9.5));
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
        (other.x - source.x) * (other.x - source.x) +
        (other.z - source.z) * (other.z - source.z);
      if (distSq <= 32 * 32) {
        const otherSpec = this.speciesList[this.slotSpeciesIdx[otherId]];
        this.enterFlee(other, threat, otherSpec);
      }
    }
  }

  private enterWander(record: FaunaRecord, species: FaunaSpeciesConfig): void {
    record.state = 'wander';
    record.targetAnimalId = -1;
    record.targetPlantId = -1;
    record.stateTimer = this.rng.range(3.5, 8.5);
    if (species.locomotion === 'flying') {
      this.pickFlightWanderTarget(record, this.terrain.getEffectiveWaterLevel());
    }
  }

  private enterSleep(record: FaunaRecord, isNight: boolean): void {
    record.state = 'sleep';
    record.targetAnimalId = -1;
    record.targetPlantId = -1;
    record.stateTimer = isNight ? this.rng.range(16, 30) : this.rng.range(10, 20);
  }

  private enterForage(record: FaunaRecord, species: FaunaSpeciesConfig): void {
    const plant = this.findPreferredPlant(record, species);
    record.state = 'graze';
    record.targetPlantId = -1;
    if (plant !== null) {
      record.targetX = plant.x + this.rng.range(-2.5, 2.5);
      record.targetZ = plant.z + this.rng.range(-2.5, 2.5);
    } else {
      record.targetX = clamp(record.x + this.rng.range(-20, 20), -EDGE_LIMIT, EDGE_LIMIT);
      record.targetZ = clamp(record.z + this.rng.range(-20, 20), -EDGE_LIMIT, EDGE_LIMIT);
    }
    record.stateTimer = this.rng.range(1.8, 3.2);
  }

  private pickTerrestrialWanderTarget(
    record: FaunaRecord,
    species: FaunaSpeciesConfig,
    env: FaunaEnvironmentInput,
  ): void {
    let centerX = record.territoryX;
    let centerZ = record.territoryZ;

    // Herd cohesion: bias gently toward the average position of living herd mates.
    if (species.socialMode === 'herd') {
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
        centerX = lerp(centerX, sumX / count, 0.55);
        centerZ = lerp(centerZ, sumZ / count, 0.55);
      }
    }

    // Subtle midday shade-seeking bias toward nearby forest foliage.
    if (env.shadeSeekingBias > 0.35 && this.rng.chance(env.shadeSeekingBias * 0.4)) {
      const shady = this.flora.findEdiblePlantsInRadius(record.x, record.z, 45, 4);
      if (shady.length > 0) {
        record.targetX = clamp(shady[0].x + this.rng.range(-4, 4), -EDGE_LIMIT, EDGE_LIMIT);
        record.targetZ = clamp(shady[0].z + this.rng.range(-4, 4), -EDGE_LIMIT, EDGE_LIMIT);
        record.stateTimer = this.rng.range(5, 11);
        return;
      }
    }

    // Try a few candidate waypoints inside the species territory.
    const wanderRadius = Math.min(48, species.territoryRadiusM * 0.55);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const angle = this.rng.range(0, Math.PI * 2);
      const dist = this.rng.range(10, wanderRadius);
      const tx = clamp(centerX + Math.cos(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      const tz = clamp(centerZ + Math.sin(angle) * dist, -EDGE_LIMIT + 12, EDGE_LIMIT - 12);
      if (this.isTerrestrialWalkable(tx, tz, species, env.waterLevel, species.maxWaterDepthM)) {
        record.targetX = tx;
        record.targetZ = tz;
        record.stateTimer = this.rng.range(6, 14);
        return;
      }
    }

    record.targetX = clamp(centerX, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    record.targetZ = clamp(centerZ, -EDGE_LIMIT + 18, EDGE_LIMIT - 18);
    record.stateTimer = this.rng.range(4, 9);
  }

  private pickFlightWanderTarget(record: FaunaRecord, waterLevel: number): void {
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
    if (this.freeCount <= 0) {
      return;
    }

    const cooldown = species.reproCooldownSeconds * this.rng.range(0.85, 1.18);
    parentA.reproCooldown = cooldown;
    parentB.reproCooldown = cooldown;
    parentA.energy = clamp01(parentA.energy - 0.14);

    let spawnX = parentA.x + this.rng.range(-4, 4);
    let spawnZ = parentA.z + this.rng.range(-4, 4);
    spawnX = clamp(spawnX, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);
    spawnZ = clamp(spawnZ, -EDGE_LIMIT + 8, EDGE_LIMIT - 8);

    if (species.locomotion !== 'flying') {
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
      this.births += 1;
    }
  }

  private updateAgeStage(record: FaunaRecord, species: FaunaSpeciesConfig): void {
    let nextStage: FaunaAgeStage = 'adult';
    if (record.ageSeconds < species.adultAgeSeconds) {
      nextStage = 'juvenile';
    } else if (record.ageSeconds >= species.lifespanSeconds * 0.78) {
      nextStage = 'elder';
    }

    if (record.ageStage !== nextStage) {
      record.ageStage = nextStage;
      if (nextStage === 'juvenile') {
        record.scale = this.rng.range(0.56, 0.72);
      } else if (nextStage === 'adult') {
        record.scale = this.rng.range(0.92, 1.08);
      } else {
        record.scale = this.rng.range(0.96, 1.04);
      }
    } else if (nextStage === 'juvenile') {
      const growT = clamp01(record.ageSeconds / Math.max(1, species.adultAgeSeconds));
      record.scale = lerp(0.56, 0.94, growT);
    }
  }

  private transitionToDie(record: FaunaRecord, speciesIdx: number): void {
    if (record.state === 'die') {
      return;
    }
    record.state = 'die';
    record.health = 0;
    record.decayProgress = 0;
    record.vx = 0;
    record.vz = 0;
    record.targetAnimalId = -1;
    record.targetPlantId = -1;
    if (speciesIdx >= 0) {
      this.speciesLivingCounts[speciesIdx] = Math.max(
        0,
        this.speciesLivingCounts[speciesIdx] - 1,
      );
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
        this.migrations += 1;
      }
    }
  }

  private precomputeNavigationSpots(): void {
    const waterLevel = this.terrain.getEffectiveWaterLevel();

    // 1. Safe shoreline drinking spots sampled around the valley lake & river.
    const step = 14;
    for (let x = -170; x <= 170; x += step) {
      for (let z = -170; z <= 170; z += step) {
        const groundY = this.terrain.getHeightAt(x, z);
        const depth = Math.max(0, waterLevel - groundY);
        if (depth >= 0.02 && depth <= 0.36) {
          const sample = this.terrain.sampleAt(x, z);
          if (sample.slope < 0.42) {
            this.waterSpots.push({ x, z, groundY });
          }
        }
      }
    }

    // Fallback ring around lake perimeter if sparse grid missed shallow ledges.
    if (this.waterSpots.length < 16) {
      for (let i = 0; i < 48; i += 1) {
        const angle = (i / 48) * Math.PI * 2;
        for (let r = this.lakeRadius * 0.72; r <= this.lakeRadius * 1.38; r += 3.5) {
          const sx = this.lakeX + Math.cos(angle) * r;
          const sz = this.lakeZ + Math.sin(angle) * r;
          const gy = this.terrain.getHeightAt(sx, sz);
          const depth = waterLevel - gy;
          if (depth >= -0.25 && depth <= 0.35) {
            this.waterSpots.push({ x: sx, z: sz, groundY: gy });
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
  }

  private updateQualityTargets(quality: QualityPresetConfig): void {
    const scale =
      quality.level === 'low' ? 0.72 : quality.level === 'medium' ? 0.86 : 1.0;

    for (let i = 0; i < this.speciesList.length; i += 1) {
      const species = this.speciesList[i];
      const scaled = Math.round(species.initialCountHigh * scale);
      this.speciesTargetCounts[i] = clamp(
        scaled,
        species.minPopulation,
        species.maxPopulation,
      );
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
        homes.push({ herdId, x: homePos.x, z: homePos.z });
      }

      for (let i = 0; i < count; i += 1) {
        const home = homes[i % homes.length];
        const stage: FaunaAgeStage =
          i === 0 ? 'adult' : this.rng.chance(0.22) ? 'juvenile' : this.rng.chance(0.84) ? 'adult' : 'elder';

        let x = home.x;
        let z = home.z;
        if (species.locomotion === 'flying') {
          x = clamp(home.x + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
          z = clamp(home.z + this.rng.range(-28, 28), -EDGE_LIMIT + 20, EDGE_LIMIT - 20);
        } else {
          for (let attempt = 0; attempt < 24; attempt += 1) {
            const spread = species.socialMode === 'territorial' ? 18 : 16;
            const cx = clamp(home.x + this.rng.range(-spread, spread), -EDGE_LIMIT + 16, EDGE_LIMIT - 16);
            const cz = clamp(home.z + this.rng.range(-spread, spread), -EDGE_LIMIT + 16, EDGE_LIMIT - 16);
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
      const angle = (groupIndex / Math.max(1, groupCount)) * Math.PI * 2 + this.rng.range(-0.3, 0.3);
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

    let ageSeconds = 0;
    let scale = 1;
    if (ageStage === 'juvenile') {
      ageSeconds = this.rng.range(0, species.adultAgeSeconds * 0.6);
      scale = lerp(0.56, 0.84, ageSeconds / Math.max(1, species.adultAgeSeconds));
    } else if (ageStage === 'adult') {
      ageSeconds = this.rng.range(species.adultAgeSeconds, species.lifespanSeconds * 0.65);
      scale = this.rng.range(0.92, 1.08);
    } else {
      ageSeconds = this.rng.range(species.lifespanSeconds * 0.78, species.lifespanSeconds * 0.92);
      scale = this.rng.range(0.96, 1.04);
    }

    record.active = true;
    record.speciesId = species.id;
    record.herdId = herdId;
    record.x = x;
    record.y = y;
    record.z = z;
    record.vx = 0;
    record.vz = 0;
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
    record.targetPlantId = -1;

    this.slotSpeciesIdx[slotId] = speciesIdx;
    this.slotAlertTimer[slotId] = 0;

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
      this.speciesActiveCounts[speciesIdx] = Math.max(
        0,
        this.speciesActiveCounts[speciesIdx] - 1,
      );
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

    record.active = false;
    this.slotSpeciesIdx[slotId] = -1;
    this.slotAlertTimer[slotId] = 0;

    this.freeStack[this.freeCount] = slotId;
    this.freeCount += 1;
  }
}

export function createEmptyRecord(id: number): FaunaRecord {
  return {
    id,
    active: false,
    speciesId: '',
    herdId: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vz: 0,
    heading: 0,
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

function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
