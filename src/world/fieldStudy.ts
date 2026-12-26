import { rainFilm } from './forestLight';
import { mistStrength } from './understory';
import { Population } from './population';
import { QUALITY_PRESETS } from '../core/quality';
import { SimulationClock } from '../core/time';
import { getEraConfig } from '../data/eras/eraRegistry';
import type { EraId } from '../data/types';
import { FaunaSimulation } from '../fauna/faunaSimulation';
import { FloraSimulation } from '../flora/floraSimulation';
import { SeasonSystem } from './season';
import { TerrainSystem } from './terrain';
import { WeatherSystem } from './weather';

export type Climate = 'auto' | 'dry' | 'rain';

// A repeatable experiment independent of the 3D camera and rendering frame rate.
export class FieldStudy {
  readonly terrain: TerrainSystem;
  readonly flora: FloraSimulation;
  readonly population: Population;
  readonly fauna: FaunaSimulation;
  private readonly season: SeasonSystem;
  private readonly weather: WeatherSystem;
  film = 0;
  mist = 0;
  wind = 0;
  private readonly humidity: number;
  time = 0;
  offset: number;
  climate: Climate = 'auto';

  constructor(
    readonly eraId: EraId,
    seed = 'jurassic-valley-001',
  ) {
    const era = getEraConfig(eraId);
    this.humidity = era.atmosphere.humidity;
    const quality = QUALITY_PRESETS.medium;
    this.terrain = new TerrainSystem(seed, quality, era);
    this.flora = new FloraSimulation(this.terrain, era, seed, quality);
    this.fauna = new FaunaSimulation(this.terrain, this.flora, era, seed, quality);
    this.population = new Population(this.fauna.speciesList);
    this.population.record(0, this.climate, this.fauna.getStats().bySpecies);
    this.season = new SeasonSystem(era, seed);
    this.weather = new WeatherSystem(era, seed, quality);
    this.offset = this.season.getState().waterLevelOffset;
    this.terrain.setWaterLevelOffset(this.offset);
  }

  get rainIntensity() {
    return this.weather.getState().rainIntensity;
  }

  get days() {
    return SimulationClock.FOREST_START + this.time / SimulationClock.DAY_DURATION_SECONDS;
  }

  setClimate(climate: Climate) {
    this.climate = climate;
    this.weather.setMode(climate === 'dry' ? 'clear' : climate);
  }

  tick() {
    const dt = 0.25;
    this.time += dt;
    const season = this.season.update(this.time);
    const weather = this.weather.step(dt, this.time, season);
    const dry = this.climate === 'dry',
      rain = this.climate === 'rain';
    const goal = dry ? -0.52 : rain ? 0.55 : season.waterLevelOffset;
    this.offset += Math.min(0.006, Math.max(-0.006, goal - this.offset));
    this.terrain.setWaterLevelOffset(this.offset);
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const p = this.days % 1;
    const sunlightLevel =
      Math.max(0.06, Math.sin((p - 0.25) * 2 * Math.PI)) * (1 - 0.4 * weather.rainIntensity);
    this.film = rainFilm(this.film, weather.rainIntensity, sunlightLevel, dt);
    this.mist = mistStrength(
      this.humidity,
      sunlightLevel,
      this.film,
      weather.rainIntensity,
      weather.windStrength,
    );
    this.wind = weather.windDirectionX * weather.windStrength;
    const common = { waterLevel, sunlightLevel, rainIntensity: weather.rainIntensity };
    this.flora.step(dt, {
      ...common,
      seasonMoistureMultiplier: dry ? 0.55 : rain ? 1.38 : season.moistureMultiplier,
      seasonGrowthMultiplier: dry ? 0.68 : rain ? 1.32 : season.growthMultiplier,
      seasonFoliageDryness: dry ? 1 : rain ? 0 : season.foliageDryness,
      windDirectionX: weather.windDirectionX,
      windDirectionZ: weather.windDirectionZ,
      windStrength: weather.windStrength,
    });
    this.fauna.step(dt, {
      ...common,
      dayPhase: p < 0.22 || p >= 0.78 ? 'night' : p < 0.3 ? 'dawn' : p < 0.7 ? 'day' : 'dusk',
      fogMultiplier: weather.fogMultiplier,
      thirstRateMultiplier: dry ? 1.42 : rain ? 0.82 : season.thirstRateMultiplier,
      shadeSeekingBias: dry ? 0.92 : rain ? 0.22 : season.shadeSeekingBias,
    });
    if (this.time % 5 === 0) {
      this.population.record(this.time, this.climate, this.fauna.getStats().bySpecies);
    }
  }

  dispose() {
    this.fauna.dispose();
    this.flora.dispose();
    this.weather.dispose();
    this.terrain.dispose();
  }
}

// Advance the real simulation in short slices and stop at an occupied nest.
// Allow cancellation on slow devices and bound the search during extinction.
export class NestSearch {
  private until = 0;
  get active() {
    return this.until > 0;
  }
  cancel() {
    this.until = 0;
  }
  start(study: FieldStudy) {
    this.until = study.time + 1200;
  }
  step(study: FieldStudy) {
    const start = performance.now();
    while (this.active) {
      const nest = study.fauna.nests[0];
      if (nest || study.time >= this.until) {
        this.cancel();
        return (
          nest &&
          study.fauna
            .getPool()
            .find(
              (a) =>
                a.active &&
                a.state !== 'die' &&
                (a.mind.serial === nest.first || a.mind.serial === nest.second),
            )
        );
      }
      study.tick();
      if (performance.now() - start >= 16) break;
    }
  }
}
