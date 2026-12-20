import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  DisasterAtmosphereEffects,
  DisasterHazard,
  DisasterStats,
  DisasterType,
  EraConfig,
  QualityPresetConfig,
  SeasonState,
  WeatherState,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import type { TerrainSystem } from '../world/terrain';
import { MeteorDisaster } from './meteor';
import { VolcanoDisaster } from './volcano';
import { WildfireDisaster } from './wildfire';

const RANDOM_EVENT_MIN_INTERVAL = 260;
const RANDOM_EVENT_MAX_INTERVAL = 480;
const LIGHTNING_RAIN_THRESHOLD = 0.7;
const LIGHTNING_DRYNESS_THRESHOLD = 0.35;

/**
 * Orchestrates all natural disaster subsystems (volcano eruption, cellular wildfire,
 * and Late Cretaceous asteroid impact), bridging lightning ignitions, lava fires,
 * rare deterministic random events, hazard aggregation, and atmospheric effects.
 */
export class DisasterManager {
  readonly group = new THREE.Group();

  private readonly volcano: VolcanoDisaster;
  private readonly wildfire: WildfireDisaster;
  private readonly meteor: MeteorDisaster;
  private readonly rng: SeededRandom;

  private readonly activeHazards: DisasterHazard[] = [];
  private randomEventsEnabled = false;
  private cameraShakeEnabled = true;
  private eventsTriggered = 0;

  private lastLightningSimTime = -Infinity;
  private nextRandomEventSimTime: number;
  private lastFlora: FloraSimulation | null = null;
  private pendingWildfireTrigger = false;

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.group.name = 'DisasterManager';
    this.rng = new SeededRandom(seed).fork('disaster-manager');

    this.volcano = new VolcanoDisaster(terrain, seed, quality);
    this.wildfire = new WildfireDisaster(terrain, seed, quality);
    this.meteor = new MeteorDisaster(terrain, era, seed, quality);

    this.group.add(this.volcano.group, this.wildfire.group, this.meteor.group);
    this.nextRandomEventSimTime = this.rng.range(
      RANDOM_EVENT_MIN_INTERVAL,
      RANDOM_EVENT_MAX_INTERVAL,
    );
  }

  /**
   * Manually triggers a volcanic eruption if one is not already active.
   */
  triggerVolcano(): boolean {
    const started = this.volcano.trigger();
    if (started) {
      this.eventsTriggered += 1;
    }
    return started;
  }

  /**
   * Manually ignites a visible dry forested spot in the valley.
   */
  triggerWildfire(): boolean {
    if (!this.lastFlora) {
      this.pendingWildfireTrigger = true;
      return true;
    }

    const started = this.wildfire.igniteRandomForestSpot(this.lastFlora);
    if (started) {
      this.eventsTriggered += 1;
    }
    return started;
  }

  /**
   * Manually triggers the asteroid impact sequence. Always returns false in
   * Triassic and Jurassic eras.
   */
  triggerMeteor(): boolean {
    if (!this.canTriggerMeteor()) {
      return false;
    }

    const started = this.meteor.trigger();
    if (started) {
      this.eventsTriggered += 1;
    }
    return started;
  }

  /**
   * Returns true only when the current era permits an asteroid impact.
   */
  canTriggerMeteor(): boolean {
    return this.meteor.canTrigger();
  }

  /**
   * Enables or disables rare deterministic random disaster scheduling.
   */
  setRandomEventsEnabled(enabled: boolean): void {
    this.randomEventsEnabled = enabled;
  }

  /**
   * Returns whether random disaster scheduling is enabled.
   */
  isRandomEventsEnabled(): boolean {
    return this.randomEventsEnabled;
  }

  /**
   * Enables or disables procedural camera shake emitted by disasters.
   */
  setCameraShakeEnabled(enabled: boolean): void {
    this.cameraShakeEnabled = enabled;
  }

  /**
   * Returns whether disaster camera shake is enabled.
   */
  isCameraShakeEnabled(): boolean {
    return this.cameraShakeEnabled;
  }

  /**
   * Advances all disaster simulations, processes lightning and lava fire ignitions,
   * evaluates optional random events, and refreshes the active hazard list.
   */
  step(
    dt: number,
    simTimeSeconds: number,
    flora: FloraSimulation,
    weather: WeatherState,
    season: SeasonState,
  ): void {
    this.lastFlora = flora;

    if (this.pendingWildfireTrigger) {
      this.pendingWildfireTrigger = false;
      if (this.wildfire.igniteRandomForestSpot(flora)) {
        this.eventsTriggered += 1;
      }
    }

    // Watch for newly occurring lightning strikes that can ignite dry vegetation.
    const lightning = weather.lastLightning;
    if (lightning && lightning.simTimeSeconds > this.lastLightningSimTime) {
      this.lastLightningSimTime = lightning.simTimeSeconds;
      const canIgnite =
        weather.rainIntensity < LIGHTNING_RAIN_THRESHOLD ||
        season.foliageDryness > LIGHTNING_DRYNESS_THRESHOLD;
      if (canIgnite) {
        const drynessFactor = clamp01(season.foliageDryness);
        const rainPenalty = clamp01(weather.rainIntensity * 0.65);
        const igniteProbability = clamp01(0.22 + drynessFactor * 0.45 - rainPenalty);
        if (this.rng.chance(igniteProbability)) {
          const wasActive = this.wildfire.isActive();
          if (this.wildfire.igniteAt(lightning.x, lightning.z, flora) && !wasActive) {
            this.eventsTriggered += 1;
          }
        }
      }
    }

    // Step volcano with callback allowing molten lava tongues to ignite brushfires.
    this.volcano.step(dt, simTimeSeconds, flora, weather, (lx, lz) => {
      const wasActive = this.wildfire.isActive();
      const ignited = this.wildfire.igniteAt(lx, lz, flora);
      if (ignited && !wasActive) {
        this.eventsTriggered += 1;
      }
    });

    this.wildfire.step(dt, flora, weather, season);
    this.meteor.step(dt, flora);

    // Optional rare deterministic disaster scheduling when enabled by user.
    if (this.randomEventsEnabled && simTimeSeconds >= this.nextRandomEventSimTime) {
      const noneActive =
        !this.volcano.isActive() &&
        !this.wildfire.isActive() &&
        this.meteor.getPhase() === 'idle';

      if (noneActive) {
        this.triggerRandomEvent(flora, weather, season);
      }

      this.nextRandomEventSimTime =
        simTimeSeconds +
        this.rng.range(RANDOM_EVENT_MIN_INTERVAL, RANDOM_EVENT_MAX_INTERVAL);
    }

    // Rebuild pre-allocated hazard buffer for fauna fleeing and avoidance.
    this.activeHazards.length = 0;
    this.volcano.getHazards(this.activeHazards);
    this.wildfire.getHazards(this.activeHazards);
    this.meteor.getHazards(this.activeHazards);
  }

  /**
   * Updates all disaster visual meshes, shaders, and particle buffers for rendering.
   */
  updateVisuals(
    simTimeSeconds: number,
    cameraPosition: THREE.Vector3,
    weather: WeatherState,
  ): void {
    this.volcano.updateVisuals(simTimeSeconds, cameraPosition, weather);
    this.wildfire.updateVisuals(simTimeSeconds, weather);
    this.meteor.updateVisuals(simTimeSeconds, cameraPosition);
  }

  /**
   * Returns combined atmospheric darkening, ash density, tint, flash, and shake.
   */
  getAtmosphereEffects(): DisasterAtmosphereEffects {
    const v = this.volcano.getAtmosphereContribution();
    const w = this.wildfire.getAtmosphereContribution();
    const m = this.meteor.getAtmosphereContribution();

    const rawShake = Math.max(v.cameraShake, w.cameraShake, m.cameraShake);

    return {
      skyDarkening: combineScreen(v.skyDarkening, w.skyDarkening, m.skyDarkening),
      ashDensity: combineScreen(v.ashDensity, w.ashDensity, m.ashDensity),
      warmTint: combineScreen(v.warmTint, w.warmTint, m.warmTint),
      flashIntensity: clamp01(m.flashIntensity),
      cameraShake: this.cameraShakeEnabled ? clamp01(rawShake) : 0,
    };
  }

  /**
   * Returns the current frame's spatial hazards for fauna reaction and avoidance.
   */
  getActiveHazards(): readonly DisasterHazard[] {
    return this.activeHazards;
  }

  /**
   * Returns aggregated disaster telemetry for HUD banners and debug metrics.
   */
  getStats(): DisasterStats {
    const meteorPhase = this.meteor.getPhase();
    const volcanoActive = this.volcano.isActive();
    const wildfireActive = this.wildfire.isActive();

    let activeDisaster: DisasterType | null = null;
    if (meteorPhase !== 'idle') {
      activeDisaster = 'meteor';
    } else if (volcanoActive) {
      activeDisaster = 'volcano';
    } else if (wildfireActive) {
      activeDisaster = 'wildfire';
    }

    return {
      activeDisaster,
      volcanoActive,
      volcanoIntensity: this.volcano.getIntensity(),
      wildfireActive,
      burningCells: this.wildfire.getBurningCellCount(),
      burnedCells: this.wildfire.getBurnedCellCount(),
      meteorPhase,
      meteorResetAvailable: this.meteor.isResetAvailable(),
      randomEventsEnabled: this.randomEventsEnabled,
      cameraShakeEnabled: this.cameraShakeEnabled,
      eventsTriggered: this.eventsTriggered,
    };
  }

  /**
   * Propagates graphics quality preset changes to all disaster subsystems.
   */
  applyQuality(quality: QualityPresetConfig): void {
    this.volcano.applyQuality(quality);
    this.wildfire.applyQuality(quality);
    this.meteor.applyQuality(quality);
  }

  /**
   * Releases all GPU resources owned by every disaster subsystem.
   */
  dispose(): void {
    this.volcano.dispose();
    this.wildfire.dispose();
    this.meteor.dispose();
    this.group.clear();
  }

  private triggerRandomEvent(
    flora: FloraSimulation,
    weather: WeatherState,
    season: SeasonState,
  ): void {
    const roll = this.rng.next();

    // Very rare asteroid impact allowed exclusively in Late Cretaceous.
    if (this.canTriggerMeteor() && roll < 0.08) {
      if (this.meteor.trigger()) {
        this.eventsTriggered += 1;
      }
      return;
    }

    // Prefer wildfire during warm dry weather, otherwise trigger volcanic eruption.
    const dryEnoughForFire =
      season.foliageDryness > 0.38 && weather.rainIntensity < 0.25;
    if (dryEnoughForFire && roll < 0.58) {
      if (this.wildfire.igniteRandomForestSpot(flora)) {
        this.eventsTriggered += 1;
      }
      return;
    }

    if (this.volcano.trigger()) {
      this.eventsTriggered += 1;
    }
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function combineScreen(a: number, b: number, c: number): number {
  const ca = clamp01(a);
  const cb = clamp01(b);
  const cc = clamp01(c);
  return clamp01(1 - (1 - ca) * (1 - cb) * (1 - cc));
}
