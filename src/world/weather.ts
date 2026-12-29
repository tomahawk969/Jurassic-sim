import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  SeasonState,
  WeatherMode,
  WeatherState,
  WeatherType,
} from '../data/types';

interface WeatherProfile {
  cloudCover: number;
  rainIntensity: number;
  fogMultiplier: number;
  windBase: number;
  stormDarkening: number;
}

const WEATHER_PROFILES: Record<WeatherType, WeatherProfile> = {
  clear: {
    cloudCover: 0.22,
    rainIntensity: 0.0,
    fogMultiplier: 0.85,
    windBase: 0.65,
    stormDarkening: 0.0,
  },
  cloudy: {
    cloudCover: 0.78,
    rainIntensity: 0.0,
    fogMultiplier: 1.22,
    windBase: 0.9,
    stormDarkening: 0.32,
  },
  rain: {
    cloudCover: 0.92,
    rainIntensity: 0.68,
    fogMultiplier: 1.65,
    windBase: 1.22,
    stormDarkening: 0.52,
  },
  thunderstorm: {
    cloudCover: 1.0,
    rainIntensity: 1.0,
    fogMultiplier: 2.05,
    windBase: 1.68,
    stormDarkening: 0.82,
  },
  fog: {
    cloudCover: 0.6,
    rainIntensity: 0.0,
    fogMultiplier: 3.15,
    windBase: 0.35,
    stormDarkening: 0.24,
  },
};

const WEATHER_TYPES: readonly WeatherType[] = [
  'clear',
  'cloudy',
  'rain',
  'thunderstorm',
  'fog',
];

const RAIN_STREAK_COUNTS: Record<QualityLevel, number> = {
  low: 480,
  medium: 960,
  high: 1600,
};

const RAIN_BOX_XZ = 54;
const RAIN_BOX_HALF_XZ = RAIN_BOX_XZ * 0.5;
const RAIN_BOX_Y = 30;
const RAIN_BOX_MIN_Y_OFFSET = -8;
const BOLT_SEGMENTS = 10;

const RAIN_HIGHLIGHT_COLOR = new THREE.Color('#dbe8f0');

/**
 * Manages procedural weather transitions, wind dynamics, deterministic
 * lightning flashes, and camera-wrapped 3D world-space rain streaks.
 */
export class WeatherSystem {
  readonly group = new THREE.Group();

  private readonly eraHumidity: number;
  private readonly seed: string;
  private readonly schedulerRng: SeededRandom;
  private readonly lightningRng: SeededRandom;

  private readonly windPhaseA: number;
  private readonly windPhaseB: number;
  private readonly windPhaseC: number;
  private readonly windPhaseD: number;
  private readonly baseWindAngle: number;

  private mode: WeatherMode = 'auto';
  private state: WeatherState;

  private fromProfile: WeatherProfile;
  private currentWindBase: number;
  private transitionElapsed = 1;
  private transitionDuration = 1;
  private holdTimer: number;
  private lightningCooldown = 2.5;

  // Rain advection state: horizontal wraps at box size, vertical stays continuous for per-drop speed.
  private rainDriftX = 0;
  private rainFallDistance = 0;
  private rainDriftZ = 0;

  // 3D rain streaks geometry and pre-allocated per-drop attributes.
  private rainDropCount = 0;
  private rainBaseX = new Float32Array(0);
  private rainBaseY = new Float32Array(0);
  private rainBaseZ = new Float32Array(0);
  private rainSpeedScale = new Float32Array(0);
  private rainLengthScale = new Float32Array(0);
  private rainPositions = new Float32Array(0);
  private rainGeometry: THREE.BufferGeometry;
  private rainPositionAttr: THREE.BufferAttribute;
  private readonly rainMaterial: THREE.LineBasicMaterial;
  private readonly rainLines: THREE.LineSegments;
  private readonly scratchRainColor = new THREE.Color();

  // Optional subtle distant lightning bolt mesh shown briefly on strike.
  private readonly boltPositions = new Float32Array((BOLT_SEGMENTS + 1) * 3);
  private readonly boltGeometry: THREE.BufferGeometry;
  private readonly boltPositionAttr: THREE.BufferAttribute;
  private readonly boltMaterial: THREE.LineBasicMaterial;
  private readonly boltLine: THREE.Line;

  constructor(era: EraConfig, seed: string, quality: QualityPresetConfig) {
    this.group.name = 'WeatherSystem';
    this.eraHumidity = clamp01(era.atmosphere.humidity);
    this.seed = seed;

    const rootRng = new SeededRandom(seed).fork('weather');
    this.schedulerRng = rootRng.fork('scheduler');
    this.lightningRng = rootRng.fork('lightning');

    this.baseWindAngle = rootRng.range(0.45, 0.85);
    this.windPhaseA = rootRng.range(0, Math.PI * 2);
    this.windPhaseB = rootRng.range(0, Math.PI * 2);
    this.windPhaseC = rootRng.range(0, Math.PI * 2);
    this.windPhaseD = rootRng.range(0, Math.PI * 2);

    const initialProfile = WEATHER_PROFILES.clear;
    this.fromProfile = { ...initialProfile };
    this.currentWindBase = initialProfile.windBase;
    this.holdTimer = this.schedulerRng.range(45, 75);

    this.state = {
      mode: 'auto',
      current: 'clear',
      target: 'clear',
      transitionProgress: 1,
      cloudCover: initialProfile.cloudCover,
      rainIntensity: initialProfile.rainIntensity,
      fogMultiplier: initialProfile.fogMultiplier,
      windStrength: this.evaluateWindStrength(0, initialProfile.windBase),
      windDirectionX: Math.cos(this.baseWindAngle),
      windDirectionZ: Math.sin(this.baseWindAngle),
      stormDarkening: initialProfile.stormDarkening,
      lightningFlash: 0,
      lastLightning: null,
    };
    this.updateWindState(0, initialProfile.windBase);

    this.rainGeometry = new THREE.BufferGeometry();
    this.rainPositionAttr = new THREE.BufferAttribute(this.rainPositions, 3);
    this.rainMaterial = new THREE.LineBasicMaterial({
      color: 0xcfdce6,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(this.rainGeometry, this.rainMaterial);
    this.rainLines.name = 'RainStreaks';
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.group.add(this.rainLines);

    this.boltGeometry = new THREE.BufferGeometry();
    this.boltPositionAttr = new THREE.BufferAttribute(this.boltPositions, 3);
    this.boltPositionAttr.setUsage(THREE.DynamicDrawUsage);
    this.boltGeometry.setAttribute('position', this.boltPositionAttr);
    this.boltMaterial = new THREE.LineBasicMaterial({
      color: 0xeaf2ff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
    });
    this.boltLine = new THREE.Line(this.boltGeometry, this.boltMaterial);
    this.boltLine.name = 'DistantLightningBolt';
    this.boltLine.frustumCulled = false;
    this.boltLine.visible = false;
    this.group.add(this.boltLine);

    this.applyQuality(quality);
  }

  /**
   * Advances weather state machine, wind, precipitation drift, and lightning.
   */
  step(dt: number, simTimeSeconds: number, season: SeasonState): WeatherState {
    const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);

    // Schedule next automatic weather transition once current hold expires.
    if (this.mode === 'auto' && this.state.transitionProgress >= 1) {
      this.holdTimer -= safeDt;
      if (this.holdTimer <= 0) {
        const nextType = this.pickNextWeatherType(season);
        const duration = this.schedulerRng.range(35, 55);
        this.beginTransition(nextType, duration);
      }
    }

    // Advance smooth weather transition interpolation.
    if (this.state.transitionProgress < 1) {
      this.transitionElapsed += safeDt;
      const rawProgress = clamp01(this.transitionElapsed / this.transitionDuration);
      const eased = smoothstep01(rawProgress);
      const targetProfile = WEATHER_PROFILES[this.state.target];

      this.state.transitionProgress = rawProgress;
      this.state.cloudCover = lerp(this.fromProfile.cloudCover, targetProfile.cloudCover, eased);
      this.state.rainIntensity = lerp(
        this.fromProfile.rainIntensity,
        targetProfile.rainIntensity,
        eased,
      );
      this.state.fogMultiplier = lerp(
        this.fromProfile.fogMultiplier,
        targetProfile.fogMultiplier,
        eased,
      );
      this.currentWindBase = lerp(this.fromProfile.windBase, targetProfile.windBase, eased);
      this.state.stormDarkening = lerp(
        this.fromProfile.stormDarkening,
        targetProfile.stormDarkening,
        eased,
      );

      if (rawProgress >= 1) {
        this.state.current = this.state.target;
        this.holdTimer = this.pickHoldDuration(this.state.current);
      }
    }

    // Smooth wind direction and gusting.
    this.updateWindState(simTimeSeconds, this.currentWindBase);

    // Accumulate rain drift so streaks stay anchored in world space.
    if (this.state.rainIntensity > 0.01 && safeDt > 0) {
      const fallSpeed = 24.0 + this.state.rainIntensity * 6.5;
      const windTiltX = this.state.windDirectionX * this.state.windStrength * 5.2;
      const windTiltZ = this.state.windDirectionZ * this.state.windStrength * 5.2;

      this.rainDriftX = positiveMod(this.rainDriftX + windTiltX * safeDt, RAIN_BOX_XZ);
      this.rainFallDistance += fallSpeed * safeDt;
      this.rainDriftZ = positiveMod(this.rainDriftZ + windTiltZ * safeDt, RAIN_BOX_XZ);
    }

    // Rapidly decay active lightning flash and trigger new seeded strikes in storms.
    if (this.state.lightningFlash > 0) {
      this.state.lightningFlash *= Math.exp(-safeDt * 11.5);
      if (this.state.lightningFlash < 0.002) {
        this.state.lightningFlash = 0;
      }
    }

    const stormActive =
      this.state.current === 'thunderstorm' ||
      (this.state.target === 'thunderstorm' && this.state.transitionProgress > 0.45);

    if (stormActive) {
      this.lightningCooldown -= safeDt;
      if (this.lightningCooldown <= 0) {
        this.triggerLightning(simTimeSeconds);
        this.lightningCooldown = this.lightningRng.range(5.5, 16.0);
      }
    } else {
      // Keep a short lead-in delay ready for when the next thunderstorm builds.
      this.lightningCooldown = Math.min(this.lightningCooldown, 3.0);
    }

    return this.getState();
  }

  /**
   * Updates camera-wrapped 3D rain streaks and distant lightning bolt visibility
   * with zero per-frame allocations.
   */
  updateVisuals(
    simTimeSeconds: number,
    cameraPosition: THREE.Vector3,
    fogColor: THREE.Color,
    underwaterBlend = 0,
  ): void {
    const airVisibility = Math.max(0, 1 - underwaterBlend * 1.8);
    const rain = this.state.rainIntensity;
    if (rain <= 0.02 || this.rainDropCount === 0 || airVisibility <= 0.02) {
      this.rainLines.visible = false;
    } else {
      this.rainLines.visible = true;

      const activeDrops = Math.max(
        1,
        Math.min(
          this.rainDropCount,
          Math.round(this.rainDropCount * (0.22 + 0.78 * rain)),
        ),
      );
      this.rainGeometry.setDrawRange(0, activeDrops * 2);

      this.scratchRainColor.copy(fogColor).lerp(RAIN_HIGHLIGHT_COLOR, 0.35);
      this.rainMaterial.color.copy(this.scratchRainColor);
      this.rainMaterial.opacity = Math.min(0.65, 0.14 + rain * 0.44) * airVisibility;

      const minX = cameraPosition.x - RAIN_BOX_HALF_XZ;
      const minY = cameraPosition.y + RAIN_BOX_MIN_Y_OFFSET;
      const minZ = cameraPosition.z - RAIN_BOX_HALF_XZ;

      const windTiltX = this.state.windDirectionX * this.state.windStrength * 0.24;
      const windTiltZ = this.state.windDirectionZ * this.state.windStrength * 0.24;
      const fallBase = 1.0 + rain * 0.25;

      const positions = this.rainPositions;
      const baseX = this.rainBaseX;
      const baseY = this.rainBaseY;
      const baseZ = this.rainBaseZ;
      const speedScale = this.rainSpeedScale;
      const lengthScale = this.rainLengthScale;

      for (let i = 0; i < activeDrops; i += 1) {
        const dropSpeed = speedScale[i];
        const wx =
          minX + positiveMod(baseX[i] + this.rainDriftX - minX, RAIN_BOX_XZ);
        const wy =
          minY + positiveMod(baseY[i] - this.rainFallDistance * dropSpeed - minY, RAIN_BOX_Y);
        const wz =
          minZ + positiveMod(baseZ[i] + this.rainDriftZ - minZ, RAIN_BOX_XZ);

        const streakLen = lengthScale[i] * fallBase;
        const idx = i * 6;
        positions[idx] = wx;
        positions[idx + 1] = wy;
        positions[idx + 2] = wz;
        positions[idx + 3] = wx - windTiltX * streakLen;
        positions[idx + 4] = wy + streakLen;
        positions[idx + 5] = wz - windTiltZ * streakLen;
      }

      this.rainPositionAttr.needsUpdate = true;
    }

    if (this.state.lightningFlash > 0.04 && this.state.lastLightning !== null && airVisibility > 0.15) {
      const flicker = 0.82 + 0.18 * Math.sin(simTimeSeconds * 70);
      this.boltLine.visible = true;
      this.boltMaterial.opacity =
        Math.min(0.95, this.state.lightningFlash * 0.95 * flicker) * airVisibility;
    } else {
      this.boltLine.visible = false;
    }
  }

  /**
   * Switches between automatic climate-driven weather and an explicit weather mode.
   */
  setMode(mode: WeatherMode): void {
    this.mode = mode;
    this.state.mode = mode;

    if (mode === 'auto') {
      if (this.state.transitionProgress >= 1) {
        this.holdTimer = Math.min(this.holdTimer, this.schedulerRng.range(18, 36));
      }
      return;
    }

    if (this.state.current !== mode || this.state.target !== mode) {
      const manualDuration = this.schedulerRng.range(8, 12);
      this.beginTransition(mode, manualDuration);
    }
  }

  /**
   * Returns the active weather control mode.
   */
  getMode(): WeatherMode {
    return this.mode;
  }

  /**
   * Returns a snapshot of the current weather state.
   */
  getState(): WeatherState {
    return {
      ...this.state,
      lastLightning: this.state.lastLightning
        ? { ...this.state.lastLightning }
        : null,
    };
  }

  /**
   * Updates rain streak buffer density to match the active quality preset.
   */
  applyQuality(quality: QualityPresetConfig): void {
    const targetCount = RAIN_STREAK_COUNTS[quality.level];
    if (targetCount === this.rainDropCount) {
      return;
    }

    this.rainDropCount = targetCount;
    this.rainBaseX = new Float32Array(targetCount);
    this.rainBaseY = new Float32Array(targetCount);
    this.rainBaseZ = new Float32Array(targetCount);
    this.rainSpeedScale = new Float32Array(targetCount);
    this.rainLengthScale = new Float32Array(targetCount);
    this.rainPositions = new Float32Array(targetCount * 2 * 3);

    const dropRng = new SeededRandom(this.seed).fork('rain-drops');
    for (let i = 0; i < targetCount; i += 1) {
      this.rainBaseX[i] = dropRng.range(0, RAIN_BOX_XZ);
      this.rainBaseY[i] = dropRng.range(0, RAIN_BOX_Y);
      this.rainBaseZ[i] = dropRng.range(0, RAIN_BOX_XZ);
      this.rainSpeedScale[i] = dropRng.range(0.86, 1.18);
      this.rainLengthScale[i] = dropRng.range(0.85, 1.45);
    }

    const oldGeometry = this.rainGeometry;
    const newGeometry = new THREE.BufferGeometry();
    const newAttr = new THREE.BufferAttribute(this.rainPositions, 3);
    newAttr.setUsage(THREE.DynamicDrawUsage);
    newGeometry.setAttribute('position', newAttr);
    newGeometry.setDrawRange(0, 0);

    this.rainGeometry = newGeometry;
    this.rainPositionAttr = newAttr;
    this.rainLines.geometry = newGeometry;
    oldGeometry.dispose();
  }

  /**
   * Disposes all rain and lightning geometries and materials.
   */
  dispose(): void {
    this.group.remove(this.rainLines);
    this.group.remove(this.boltLine);
    this.rainGeometry.dispose();
    this.rainMaterial.dispose();
    this.boltGeometry.dispose();
    this.boltMaterial.dispose();
  }

  private beginTransition(nextTarget: WeatherType, durationSeconds: number): void {
    this.fromProfile = {
      cloudCover: this.state.cloudCover,
      rainIntensity: this.state.rainIntensity,
      fogMultiplier: this.state.fogMultiplier,
      windBase: this.currentWindBase,
      stormDarkening: this.state.stormDarkening,
    };
    this.state.target = nextTarget;
    this.state.transitionProgress = 0;
    this.transitionElapsed = 0;
    this.transitionDuration = Math.max(1, durationSeconds);
  }

  private pickNextWeatherType(season: SeasonState): WeatherType {
    const humidityFactor = clamp01(season.wetness * 0.68 + this.eraHumidity * 0.32);

    const rawWeights: Record<WeatherType, number> = {
      clear: lerp(0.55, 0.2, humidityFactor),
      cloudy: 0.25,
      rain: lerp(0.08, 0.32, humidityFactor),
      thunderstorm: lerp(0.03, 0.17, humidityFactor),
      fog: lerp(0.09, 0.14, humidityFactor),
    };

    // Avoid picking the exact same regime back-to-back so auto weather stays dynamic.
    rawWeights[this.state.current] = 0;

    let totalWeight = 0;
    for (let i = 0; i < WEATHER_TYPES.length; i += 1) {
      totalWeight += rawWeights[WEATHER_TYPES[i]];
    }

    if (totalWeight <= 0) {
      return 'clear';
    }

    let roll = this.schedulerRng.range(0, totalWeight);
    for (let i = 0; i < WEATHER_TYPES.length; i += 1) {
      const candidate = WEATHER_TYPES[i];
      roll -= rawWeights[candidate];
      if (roll <= 0) {
        return candidate;
      }
    }

    return WEATHER_TYPES[WEATHER_TYPES.length - 1];
  }

  private pickHoldDuration(type: WeatherType): number {
    switch (type) {
      case 'thunderstorm':
        return this.schedulerRng.range(35, 70);
      case 'fog':
        return this.schedulerRng.range(35, 65);
      case 'rain':
        return this.schedulerRng.range(45, 85);
      case 'cloudy':
        return this.schedulerRng.range(45, 95);
      case 'clear':
      default:
        return this.schedulerRng.range(55, 115);
    }
  }

  private updateWindState(simTimeSeconds: number, windBase: number): void {
    const angle =
      this.baseWindAngle +
      Math.sin(simTimeSeconds * 0.017 + this.windPhaseA) * 0.52 +
      Math.sin(simTimeSeconds * 0.0053 + this.windPhaseB) * 0.32;

    this.state.windDirectionX = Math.cos(angle);
    this.state.windDirectionZ = Math.sin(angle);
    this.state.windStrength = this.evaluateWindStrength(simTimeSeconds, windBase);
  }

  private evaluateWindStrength(simTimeSeconds: number, windBase: number): number {
    const gust =
      Math.sin(simTimeSeconds * 0.21 + this.windPhaseC) * 0.16 +
      Math.sin(simTimeSeconds * 0.53 + this.windPhaseD) * 0.07;
    return Math.max(0.15, windBase + gust * (0.6 + windBase * 0.45));
  }

  private triggerLightning(simTimeSeconds: number): void {
    const angle = this.lightningRng.range(0, Math.PI * 2);
    const dist = this.lightningRng.range(105, 225);
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist;
    const intensity = this.lightningRng.range(0.68, 1.0);

    this.state.lightningFlash = intensity;
    this.state.lastLightning = {
      x,
      z,
      simTimeSeconds,
      intensity,
    };

    // Build a subtle jagged distant bolt descending from cloud base (~155m) to ~8m.
    const topY = 155;
    const bottomY = 8;
    for (let i = 0; i <= BOLT_SEGMENTS; i += 1) {
      const t = i / BOLT_SEGMENTS;
      const jitterScale = Math.sin(t * Math.PI) * 9.5;
      const jx = i === 0 || i === BOLT_SEGMENTS ? 0 : this.lightningRng.range(-jitterScale, jitterScale);
      const jz = i === 0 || i === BOLT_SEGMENTS ? 0 : this.lightningRng.range(-jitterScale, jitterScale);
      const idx = i * 3;
      this.boltPositions[idx] = x + jx;
      this.boltPositions[idx + 1] = lerp(topY, bottomY, t);
      this.boltPositions[idx + 2] = z + jz;
    }
    this.boltPositionAttr.needsUpdate = true;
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

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function positiveMod(value: number, modulus: number): number {
  const m = value % modulus;
  return m < 0 ? m + modulus : m;
}
