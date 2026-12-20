import { SeededRandom } from '../core/seededRandom';
import { SimulationClock } from '../core/time';
import type { EraConfig, SeasonState, SeasonType } from '../data/types';

/**
 * Simulates multi-day wet/dry seasonal oscillations driven by era humidity
 * and a deterministic seed, modulating water elevation, soil moisture, plant
 * growth, foliage dryness, and fauna behavioral biases.
 */
export class SeasonSystem {
  static readonly YEAR_DURATION_DAYS = 4;

  private static readonly YEAR_DURATION_SECONDS =
    SimulationClock.DAY_DURATION_SECONDS * SeasonSystem.YEAR_DURATION_DAYS;

  private readonly eraHumidity: number;
  private readonly yearPhaseA: number;
  private readonly yearPhaseB: number;
  private state: SeasonState;

  constructor(era: EraConfig, seed: string) {
    this.eraHumidity = clamp01(era.atmosphere.humidity);
    const rng = new SeededRandom(seed).fork('season');
    this.yearPhaseA = rng.range(0, Math.PI * 2);
    this.yearPhaseB = rng.range(0, Math.PI * 2);
    this.state = this.evaluate(0);
  }

  /**
   * Advances and returns the seasonal climate state for `simTimeSeconds`.
   */
  update(simTimeSeconds: number): SeasonState {
    this.state = this.evaluate(simTimeSeconds);
    return this.getState();
  }

  /**
   * Returns a shallow copy of the current seasonal climate state.
   */
  getState(): SeasonState {
    return { ...this.state };
  }

  private evaluate(simTimeSeconds: number): SeasonState {
    const safeTime = Math.max(0, Number.isFinite(simTimeSeconds) ? simTimeSeconds : 0);
    const totalYears = safeTime / SeasonSystem.YEAR_DURATION_SECONDS;
    const yearNumber = Math.floor(totalYears) + 1;
    const yearProgress = totalYears - Math.floor(totalYears);

    // Subtle seeded multi-year climate variation that ramps in after Year 1 start.
    const interAnnualWeight = smoothstep(0.0, 0.25, totalYears);
    const interAnnualMod =
      (Math.sin(totalYears * Math.PI * 0.73 + this.yearPhaseA) * 0.03 +
        Math.cos(totalYears * Math.PI * 1.19 + this.yearPhaseB) * 0.015) *
      interAnnualWeight;

    // Arid eras (Late Triassic, humidity < 0.48) exhibit a distinct monsoon regime:
    // a short, sharp rainy peak (~32% of the year) and a long, hot dry season with
    // deeper seasonal water-level swings (-0.52m to +0.48m).
    const isMonsoonEra = this.eraHumidity < 0.48;
    let wetness: number;
    let waterLevelOffset: number;
    let moistureMultiplier: number;
    let growthMultiplier: number;
    let foliageDryness: number;
    let thirstRateMultiplier: number;
    let shadeSeekingBias: number;

    if (isMonsoonEra) {
      const monsoonPulse = 0.5 + 0.5 * Math.cos((yearProgress - 0.2) * Math.PI * 2);
      const sharpPeak = Math.pow(monsoonPulse, 2.6);
      wetness = clamp01(0.06 + 0.92 * sharpPeak + interAnnualMod);
      waterLevelOffset = lerp(-0.52, 0.48, wetness);
      moistureMultiplier = lerp(0.55, 1.38, wetness);
      growthMultiplier = lerp(0.68, 1.32, wetness);
      foliageDryness = smoothstep(0.7, 0.05, wetness);
      thirstRateMultiplier = lerp(1.42, 0.82, wetness);
      shadeSeekingBias = lerp(0.92, 0.22, wetness);
    } else {
      // Sinusoidal annual curve: starts near early wet (t=0), peaks wet at 0.25,
      // transitions into dry through 0.50-0.95, and peaks dry at 0.75.
      const seasonalSine = Math.sin(yearProgress * Math.PI * 2);
      // Humid eras lean wetter; drier temperate eras stay balanced around 0.60.
      const humidityBias = (this.eraHumidity - 0.6) * 0.25;
      wetness = clamp01(0.5 + 0.48 * seasonalSine + humidityBias + interAnnualMod);
      waterLevelOffset = lerp(-0.45, 0.55, wetness);
      moistureMultiplier = lerp(0.65, 1.3, wetness);
      growthMultiplier = lerp(0.72, 1.25, wetness);
      foliageDryness = smoothstep(0.65, 0.08, wetness);
      thirstRateMultiplier = lerp(1.35, 0.85, wetness);
      shadeSeekingBias = lerp(0.85, 0.15, wetness);
    }

    const season: SeasonType = wetness >= 0.5 ? 'wet' : 'dry';

    return {
      season,
      yearNumber,
      yearProgress,
      wetness,
      waterLevelOffset,
      moistureMultiplier,
      growthMultiplier,
      foliageDryness,
      thirstRateMultiplier,
      shadeSeekingBias,
    };
  }
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
