import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  DayPhase,
  DisasterAtmosphereEffects,
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  SeasonState,
  WeatherState,
} from '../data/types';
import { DEFAULT_WATER_LEVEL } from './terrain';

const SKY_DOME_RADIUS = 680;
const STAR_DOME_RADIUS = 640;
const STAR_COUNT = 920;

const SHADOW_FRUSTUM_HALF_EXTENT = 90;
const SHADOW_LIGHT_DISTANCE = 220;

const CLOUD_MIN_XZ = -340;
const CLOUD_MAX_XZ = 340;
const CLOUD_SPAN = CLOUD_MAX_XZ - CLOUD_MIN_XZ;
const CLOUD_EDGE_FADE = 48;
const MAX_CLOUD_PUFFS = 340;

const PLUME_COUNT = 18;

const CLOUD_COUNT_BY_QUALITY: Record<QualityLevel, number> = {
  low: 160,
  medium: 240,
  high: 340,
};

const MAX_MIST_RIBBONS = 44;

const MIST_COUNT_BY_QUALITY: Record<QualityLevel, number> = {
  low: 24,
  medium: 34,
  high: 44,
};

/**
 * Per-frame atmospheric, celestial, and lighting state produced by `SkySystem`
 * for consumption by `WaterSystem`, `WeatherSystem`, `FloraSimulation`, and `main.ts`.
 */
export interface SkyAtmosphereOutput {
  dayPhase: DayPhase;
  sunElevation: number; // sin(angle), -1..1
  sunlightLevel: number; // 0..1 photosynthetic & ambient brightness
  skyTopColor: THREE.Color;
  skyHorizonColor: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  moonDirection: THREE.Vector3;
  moonIntensity: number;
}

interface CloudPuffRecord {
  baseX: number;
  baseY: number;
  baseZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  rotY: number;
  rotZ: number;
  bobPhase: number;
  bobAmplitude: number;
}

interface PlumeWispRecord {
  phaseOffset: number;
  riseHeight: number;
  baseRadius: number;
  maxRadius: number;
  swirlRadius: number;
  swirlSpeed: number;
  swirlPhase: number;
  driftMultiplier: number;
  cycleDuration: number;
}

interface MistRibbonRecord {
  baseX: number;
  baseY: number;
  baseZ: number;
  scaleX: number;
  scaleZ: number;
  rotY: number;
  driftSpeed: number;
  bobPhase: number;
  bobAmp: number;
}

const DEFAULT_INIT_WEATHER: WeatherState = {
  mode: 'auto',
  current: 'clear',
  target: 'clear',
  transitionProgress: 1,
  cloudCover: 0.28,
  rainIntensity: 0,
  fogMultiplier: 1,
  windStrength: 0.55,
  windDirectionX: 0.85,
  windDirectionZ: 0.52,
  stormDarkening: 0,
  lightningFlash: 0,
  lastLightning: null,
};

const DEFAULT_INIT_SEASON: SeasonState = {
  season: 'wet',
  yearNumber: 1,
  yearProgress: 0,
  wetness: 0.72,
  waterLevelOffset: 0.1,
  moistureMultiplier: 1,
  growthMultiplier: 1,
  foliageDryness: 0.08,
  thirstRateMultiplier: 1,
  shadeSeekingBias: 0.25,
};

/**
 * Manages the procedural diurnal sky dome, 3D twinkling starfield, sun/moon
 * orbital arc with continuous texel-snapped directional shadows, weather-reactive
 * 3D cloud clusters, and the volcano steam plume.
 */
export class SkySystem {
  readonly group = new THREE.Group();
  readonly sunLight: THREE.DirectionalLight;
  readonly sunDirection = new THREE.Vector3();
  readonly moonDirection = new THREE.Vector3();

  private readonly volcanoSummit: THREE.Vector3;
  private readonly orbitEast = new THREE.Vector3();
  private readonly orbitUp = new THREE.Vector3();
  private readonly moonOrbitUp = new THREE.Vector3();
  private readonly moonPhaseOffset: number;

  private readonly skyDomeGeometry: THREE.SphereGeometry;
  private readonly skyDomeMaterial: THREE.ShaderMaterial;
  private readonly skyDomeMesh: THREE.Mesh;

  private readonly starsGeometry: THREE.BufferGeometry;
  private readonly starsMaterial: THREE.ShaderMaterial;
  private readonly starsPoints: THREE.Points;

  private readonly hemiLight: THREE.HemisphereLight;

  private cloudGeometry: THREE.BufferGeometry;
  private readonly cloudMaterial: THREE.ShaderMaterial;
  private readonly cloudMesh: THREE.InstancedMesh;
  private readonly cloudMetaArray: Float32Array;
  private readonly cloudMetaAttr: THREE.InstancedBufferAttribute;
  private readonly cloudPuffs: CloudPuffRecord[] = [];
  private currentCloudQuality: QualityLevel;
  private baseCloudCount = MAX_CLOUD_PUFFS;
  private cloudDriftX = 0;
  private cloudDriftZ = 0;
  private lastSimTime = 0;

  private readonly mistGeometry: THREE.PlaneGeometry;
  private readonly mistMaterial: THREE.ShaderMaterial;
  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistRibbons: MistRibbonRecord[] = [];
  private activeMistCount = MAX_MIST_RIBBONS;
  private mistDriftX = 0;
  private mistDriftZ = 0;
  private readonly eraHumidity: number;
  private readonly waterBaseY: number;

  private readonly plumeGeometry: THREE.IcosahedronGeometry;
  private readonly plumeMaterial: THREE.ShaderMaterial;
  private readonly plumeMesh: THREE.InstancedMesh;
  private readonly plumeAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly plumeAlphaArray: Float32Array;
  private readonly plumeWisps: PlumeWispRecord[] = [];
  private underwaterBlend = 0;
  private readonly underwaterColor = new THREE.Color('#0d3b3e');

  // Baseline era palette colors.
  private readonly eraSkyTop: THREE.Color;
  private readonly eraSkyHorizon: THREE.Color;
  private readonly eraFogColor: THREE.Color;
  private readonly eraFogDensity: number;
  private readonly eraSunColor: THREE.Color;
  private readonly eraAmbientColor: THREE.Color;

  // Phase & weather palette constants (read-only scratch targets).
  private readonly dawnTopColor = new THREE.Color('#264366');
  private readonly dawnHorizonColor = new THREE.Color('#eca477');
  private readonly dawnFogColor = new THREE.Color('#bf9d88');
  private readonly dawnSunColor = new THREE.Color('#ffb86c');

  private readonly duskTopColor = new THREE.Color('#1d284a');
  private readonly duskHorizonColor = new THREE.Color('#e57b4e');
  private readonly duskFogColor = new THREE.Color('#8e6564');
  private readonly duskSunColor = new THREE.Color('#ff8444');

  private readonly nightTopColor = new THREE.Color('#060b18');
  private readonly nightHorizonColor = new THREE.Color('#131f36');
  private readonly nightFogColor = new THREE.Color('#0c1424');
  private readonly nightAmbientColor = new THREE.Color('#192438');
  private readonly moonLightColor = new THREE.Color('#b2cdf2');

  private readonly stormTopBase = new THREE.Color('#26303c');
  private readonly stormHorizonBase = new THREE.Color('#434d56');
  private readonly lightningTint = new THREE.Color('#c8dcff');
  private readonly ashTopBase = new THREE.Color('#241f1e');
  private readonly ashHorizonBase = new THREE.Color('#4a3c35');
  private readonly disasterWarmTint = new THREE.Color('#d96b30');
  private readonly disasterFlashTint = new THREE.Color('#fff2d6');

  // Pre-allocated scratch vectors/colors for zero per-frame allocations.
  private readonly lightRight = new THREE.Vector3();
  private readonly lightUp = new THREE.Vector3();
  private readonly tempShadowDir = new THREE.Vector3();
  private readonly tempFocus = new THREE.Vector3();
  private readonly tempPos = new THREE.Vector3();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempEuler = new THREE.Euler();
  private readonly tempScale = new THREE.Vector3();
  private readonly tempMatrix = new THREE.Matrix4();

  private readonly tempTwilightTop = new THREE.Color();
  private readonly tempTwilightHorizon = new THREE.Color();
  private readonly tempTwilightFog = new THREE.Color();
  private readonly tempTwilightSun = new THREE.Color();
  private readonly tempStormTop = new THREE.Color();
  private readonly tempStormHorizon = new THREE.Color();
  private readonly tempAshTop = new THREE.Color();
  private readonly tempAshHorizon = new THREE.Color();
  private readonly tempWarmHaze = new THREE.Color();
  private readonly tempHemiSky = new THREE.Color();
  private readonly tempHemiGround = new THREE.Color();
  private readonly tempCloudTint = new THREE.Color();
  private readonly tempCloudNight = new THREE.Color('#42526e');
  private readonly tempCloudStorm = new THREE.Color('#39414c');
  private readonly tempCloudWarm = new THREE.Color('#f2a57c');

  private readonly output: SkyAtmosphereOutput;

  private currentQuality: QualityPresetConfig;
  private lastShadowMapSize = 0;
  private disposed = false;

  constructor(
    era: EraConfig,
    seed: string,
    volcanoSummit: THREE.Vector3,
    quality: QualityPresetConfig,
    waterBaseY: number = DEFAULT_WATER_LEVEL,
  ) {
    this.volcanoSummit = volcanoSummit.clone();
    this.currentQuality = quality;
    this.waterBaseY = Number.isFinite(waterBaseY)
      ? waterBaseY
      : DEFAULT_WATER_LEVEL;
    this.group.name = 'SkySystem';

    this.eraSkyTop = new THREE.Color(era.atmosphere.skyTopColor);
    this.eraSkyHorizon = new THREE.Color(era.atmosphere.skyHorizonColor);
    this.eraFogColor = new THREE.Color(era.atmosphere.fogColor);
    this.eraFogDensity = era.atmosphere.fogDensity;
    this.eraSunColor = new THREE.Color(era.atmosphere.sunColor);
    this.eraAmbientColor = new THREE.Color(era.atmosphere.ambientColor);
    this.eraHumidity = THREE.MathUtils.clamp(era.atmosphere.humidity, 0, 1);

    this.output = {
      dayPhase: 'dawn',
      sunElevation: 0,
      sunlightLevel: 0.5,
      skyTopColor: this.eraSkyTop.clone(),
      skyHorizonColor: this.eraSkyHorizon.clone(),
      fogColor: this.eraFogColor.clone(),
      fogDensity: this.eraFogDensity,
      sunColor: this.eraSunColor.clone(),
      sunIntensity: 1.0,
      moonDirection: new THREE.Vector3(0, 1, 0),
      moonIntensity: 0,
    };

    const rng = new SeededRandom(seed).fork('sky');

    // Seeded diurnal orbital plane relative to the volcano for sculpted shadows.
    const volcanoAzimuth = Math.atan2(volcanoSummit.z, volcanoSummit.x);
    const sideSign = rng.chance(0.5) ? 1 : -1;
    const arcAzimuth = volcanoAzimuth + sideSign * rng.range(1.12, 1.66);
    const orbitalTilt = rng.range(0.28, 0.44); // ~16°–25° from vertical
    const cosTilt = Math.cos(orbitalTilt);
    const sinTilt = Math.sin(orbitalTilt) * (rng.chance(0.5) ? 1 : -1);

    this.orbitEast
      .set(Math.cos(arcAzimuth), 0, Math.sin(arcAzimuth))
      .normalize();
    const orbitPerpX = -Math.sin(arcAzimuth);
    const orbitPerpZ = Math.cos(arcAzimuth);
    this.orbitUp
      .set(orbitPerpX * sinTilt, cosTilt, orbitPerpZ * sinTilt)
      .normalize();

    // Moon follows a slightly offset inclined path opposite the sun.
    const moonTiltOffset = rng.range(-0.14, 0.14);
    this.moonPhaseOffset = rng.range(-0.1, 0.1);
    this.moonOrbitUp
      .set(
        orbitPerpX * (sinTilt + moonTiltOffset),
        cosTilt,
        orbitPerpZ * (sinTilt + moonTiltOffset),
      )
      .normalize();

    // 1. Procedural diurnal sky dome.
    this.skyDomeGeometry = new THREE.SphereGeometry(SKY_DOME_RADIUS, 32, 20);
    this.skyDomeMaterial = createSkyDomeMaterial(era);
    this.skyDomeMesh = new THREE.Mesh(this.skyDomeGeometry, this.skyDomeMaterial);
    this.skyDomeMesh.name = 'SkyDome';
    this.skyDomeMesh.frustumCulled = false;
    this.skyDomeMesh.renderOrder = -10;
    this.group.add(this.skyDomeMesh);

    // 2. Seeded 3D starfield dome (1 draw call, hidden during daytime).
    const starResources = createStarfield(rng.fork('stars'));
    this.starsGeometry = starResources.geometry;
    this.starsMaterial = starResources.material;
    this.starsPoints = new THREE.Points(this.starsGeometry, this.starsMaterial);
    this.starsPoints.name = 'Starfield';
    this.starsPoints.frustumCulled = false;
    this.starsPoints.renderOrder = -9;
    this.group.add(this.starsPoints);

    // 3. Hemisphere + directional sun/moon lighting rig.
    this.hemiLight = new THREE.HemisphereLight(
      era.atmosphere.skyHorizonColor,
      era.atmosphere.ambientColor,
      0.95,
    );
    this.group.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(era.atmosphere.sunColor, 2.1);
    this.sunLight.shadow.camera.left = -SHADOW_FRUSTUM_HALF_EXTENT;
    this.sunLight.shadow.camera.right = SHADOW_FRUSTUM_HALF_EXTENT;
    this.sunLight.shadow.camera.top = SHADOW_FRUSTUM_HALF_EXTENT;
    this.sunLight.shadow.camera.bottom = -SHADOW_FRUSTUM_HALF_EXTENT;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 460;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.group.add(this.sunLight);
    this.group.add(this.sunLight.target);

    // 4. World-space 3D backlit cloud clusters (single InstancedMesh draw call).
    this.currentCloudQuality = quality.level;
    this.cloudMetaArray = new Float32Array(MAX_CLOUD_PUFFS * 2);
    this.cloudMetaAttr = new THREE.InstancedBufferAttribute(
      this.cloudMetaArray,
      2,
    );
    this.cloudGeometry = createCloudPuffGeometry(quality.level);
    this.cloudGeometry.setAttribute('aPuffMeta', this.cloudMetaAttr);
    this.cloudMaterial = createCloudMaterial(era);
    this.cloudMesh = new THREE.InstancedMesh(
      this.cloudGeometry,
      this.cloudMaterial,
      MAX_CLOUD_PUFFS,
    );
    this.cloudMesh.name = 'WorldClouds';
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.castShadow = false;
    this.cloudMesh.receiveShadow = false;
    this.cloudMesh.renderOrder = -1;
    this.buildCloudData(rng);
    this.group.add(this.cloudMesh);

    // 4b. Low valley morning mist ribbons (single InstancedMesh draw call).
    this.mistGeometry = new THREE.PlaneGeometry(1, 1, 1, 1);
    this.mistGeometry.rotateX(-Math.PI / 2);
    this.mistMaterial = createMistMaterial(era);
    this.mistMesh = new THREE.InstancedMesh(
      this.mistGeometry,
      this.mistMaterial,
      MAX_MIST_RIBBONS,
    );
    this.mistMesh.name = 'ValleyMorningMist';
    this.mistMesh.frustumCulled = false;
    this.mistMesh.castShadow = false;
    this.mistMesh.receiveShadow = false;
    this.mistMesh.renderOrder = 2;
    this.buildMistData(rng.fork('valleyMist'), volcanoAzimuth);
    this.group.add(this.mistMesh);

    // 5. Volcano steam/smoke plume (single InstancedMesh draw call).
    this.plumeGeometry = new THREE.IcosahedronGeometry(1, 1);
    this.plumeAlphaArray = new Float32Array(PLUME_COUNT);
    this.plumeAlphaAttr = new THREE.InstancedBufferAttribute(
      this.plumeAlphaArray,
      1,
    );
    this.plumeAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.plumeGeometry.setAttribute('aAlpha', this.plumeAlphaAttr);

    this.plumeMaterial = createPlumeMaterial(era);
    this.plumeMesh = new THREE.InstancedMesh(
      this.plumeGeometry,
      this.plumeMaterial,
      PLUME_COUNT,
    );
    this.plumeMesh.name = 'VolcanoPlume';
    this.plumeMesh.frustumCulled = false;
    this.plumeMesh.castShadow = false;
    this.plumeMesh.receiveShadow = false;
    this.plumeMesh.renderOrder = 2;
    this.buildPlumeData(rng);
    this.group.add(this.plumeMesh);

    this.applyQuality(quality);
    this.update(
      0,
      0.25,
      DEFAULT_INIT_WEATHER,
      DEFAULT_INIT_SEASON,
      new THREE.Vector3(0, 20, 0),
    );
  }

  /**
   * Advances diurnal sun/moon positions, sky dome shader, starfield visibility,
   * texel-snapped directional shadows, weather-reactive clouds, and volcano plume.
   */
  update(
    simTimeSeconds: number,
    dayProgress: number,
    weather: WeatherState,
    season: SeasonState,
    cameraPosition: THREE.Vector3,
    disasterEffects?: DisasterAtmosphereEffects,
  ): SkyAtmosphereOutput {
    if (this.disposed) {
      return this.output;
    }

    const wrappedDay = ((dayProgress % 1) + 1) % 1;
    const dayAngle = (wrappedDay - 0.25) * Math.PI * 2;
    const cosDay = Math.cos(dayAngle);
    const sinDay = Math.sin(dayAngle);

    // Sun orbital position: 0.25 = sunrise, 0.50 = midday, 0.75 = sunset, 0.0 = midnight.
    this.sunDirection
      .copy(this.orbitEast)
      .multiplyScalar(cosDay)
      .addScaledVector(this.orbitUp, sinDay)
      .normalize();

    const moonAngle = dayAngle + this.moonPhaseOffset;
    this.moonDirection
      .copy(this.orbitEast)
      .multiplyScalar(-Math.cos(moonAngle))
      .addScaledVector(this.moonOrbitUp, -Math.sin(moonAngle))
      .normalize();

    const sunElevation = this.sunDirection.y;
    const dayPhase = classifyDayPhase(sunElevation, wrappedDay);

    // Continuous C1 weights: nightWeight + twilightWeight + dayWeight == 1.0.
    // Extended deep-twilight window (-0.22..0.01) smooths twilight-to-night transitions.
    const dayWeight = smoothstep(0.02, 0.34, sunElevation);
    const nightWeight = 1.0 - smoothstep(-0.22, 0.01, sunElevation);
    const twilightWeight = Math.max(0, 1.0 - dayWeight - nightWeight);
    const duskMix = smoothstep(0.42, 0.58, wrappedDay);

    this.tempTwilightTop
      .copy(this.dawnTopColor)
      .lerp(this.duskTopColor, duskMix);
    this.tempTwilightHorizon
      .copy(this.dawnHorizonColor)
      .lerp(this.duskHorizonColor, duskMix);
    this.tempTwilightFog
      .copy(this.dawnFogColor)
      .lerp(this.duskFogColor, duskMix);
    this.tempTwilightSun
      .copy(this.dawnSunColor)
      .lerp(this.duskSunColor, duskMix);

    const out = this.output;
    out.dayPhase = dayPhase;
    out.sunElevation = sunElevation;
    out.moonDirection.copy(this.moonDirection);

    // Blend sky top, horizon, and fog across night -> twilight -> day.
    blendWeightedColors(
      out.skyTopColor,
      this.nightTopColor,
      nightWeight,
      this.tempTwilightTop,
      twilightWeight,
      this.eraSkyTop,
      dayWeight,
    );
    blendWeightedColors(
      out.skyHorizonColor,
      this.nightHorizonColor,
      nightWeight,
      this.tempTwilightHorizon,
      twilightWeight,
      this.eraSkyHorizon,
      dayWeight,
    );
    blendWeightedColors(
      out.fogColor,
      this.nightFogColor,
      nightWeight,
      this.tempTwilightFog,
      twilightWeight,
      this.eraFogColor,
      dayWeight,
    );

    // Storm darkening desaturates and dims sky & fog proportionally to ambient daylight.
    const storm = THREE.MathUtils.clamp(weather.stormDarkening, 0, 1);
    const dDarkening = THREE.MathUtils.clamp(disasterEffects?.skyDarkening ?? 0, 0, 1);
    const dAsh = THREE.MathUtils.clamp(disasterEffects?.ashDensity ?? 0, 0, 1);
    const dFlash = THREE.MathUtils.clamp(disasterEffects?.flashIntensity ?? 0, 0, 1);
    const dWarm = THREE.MathUtils.clamp(disasterEffects?.warmTint ?? 0, 0, 1);

    const dayBrightness = THREE.MathUtils.lerp(0.16, 1.0, 1.0 - nightWeight);
    this.tempStormTop.copy(this.stormTopBase).multiplyScalar(dayBrightness);
    this.tempStormHorizon
      .copy(this.stormHorizonBase)
      .multiplyScalar(dayBrightness);

    const stormBlend = storm * 0.74;
    out.skyTopColor.lerp(this.tempStormTop, stormBlend);
    out.skyHorizonColor.lerp(this.tempStormHorizon, stormBlend);
    out.fogColor.lerp(this.tempStormHorizon, stormBlend * 0.92);

    // Disaster darkening (volcanic ash plume, wildfire smoke, impact dust).
    if (dDarkening > 0.001) {
      const ashScale = THREE.MathUtils.lerp(0.22, 1.0, 1.0 - nightWeight);
      this.tempAshTop.copy(this.ashTopBase).multiplyScalar(ashScale);
      this.tempAshHorizon.copy(this.ashHorizonBase).multiplyScalar(ashScale);
      out.skyTopColor.lerp(this.tempAshTop, dDarkening * 0.82);
      out.skyHorizonColor.lerp(this.tempAshHorizon, dDarkening * 0.78);
      out.fogColor.lerp(this.tempAshHorizon, dDarkening * 0.8);
    }

    // Warm volcanic / wildfire horizon haze tint.
    if (dWarm > 0.001) {
      const warmScale = THREE.MathUtils.lerp(0.45, 1.0, 1.0 - nightWeight);
      this.tempWarmHaze.copy(this.disasterWarmTint).multiplyScalar(warmScale);
      out.skyTopColor.lerp(this.tempWarmHaze, dWarm * 0.24);
      out.skyHorizonColor.lerp(this.tempWarmHaze, dWarm * 0.46);
      out.fogColor.lerp(this.tempWarmHaze, dWarm * 0.42);
    }

    // Lightning flash briefly brightens sky and fog.
    const flash = THREE.MathUtils.clamp(weather.lightningFlash, 0, 1);
    if (flash > 0.001) {
      out.skyTopColor.lerp(this.lightningTint, flash * 0.35);
      out.skyHorizonColor.lerp(this.lightningTint, flash * 0.42);
      out.fogColor.lerp(this.lightningTint, flash * 0.34);
    }

    // Blinding disaster impact flash cleanly brightens sky and fog.
    if (dFlash > 0.001) {
      out.skyTopColor.lerp(this.disasterFlashTint, dFlash * 0.82);
      out.skyHorizonColor.lerp(this.disasterFlashTint, dFlash * 0.88);
      out.fogColor.lerp(this.disasterFlashTint, dFlash * 0.78);
    }

    // Fog density reacts to weather, dawn/wet moisture, era baseline, and volcanic ash (up to 3.5x).
    const dawnMistBoost = twilightWeight * (1.0 - duskMix) * 0.14;
    const wetSeasonBoost = season.wetness * 0.12;
    const ashFogMultiplier = 1.0 + dAsh * 2.5;
    const rawFogDensity =
      this.eraFogDensity *
      Math.max(0.5, weather.fogMultiplier) *
      (1.0 + dawnMistBoost + wetSeasonBoost) *
      ashFogMultiplier;
    const maxFogDensity = THREE.MathUtils.lerp(0.026, 0.055, dAsh);
    out.fogDensity = THREE.MathUtils.clamp(rawFogDensity, 0.0018, maxFogDensity);

    // Sun & moon lighting intensities attenuated by storm clouds and disaster darkening.
    const disasterLightAtten = Math.max(0.12, 1.0 - dDarkening * 0.78 - dAsh * 0.12);
    const sunClearAtten = 1.0 - storm * 0.76 - weather.cloudCover * 0.22;
    const sunElevFactor = smoothstep(-0.02, 0.18, sunElevation);
    out.sunColor
      .copy(this.tempTwilightSun)
      .lerp(this.eraSunColor, smoothstep(0.01,0.48,sunElevation));
    out.sunIntensity = Math.max(
      0,
      2.62 * sunElevFactor * Math.max(0.15, sunClearAtten) * disasterLightAtten,
    );

    const moonElevFactor = smoothstep(-0.02, -0.14, sunElevation) * smoothstep(-0.02, 0.12, this.moonDirection.y);
    const moonClearAtten = 1.0 - storm * 0.55 - weather.cloudCover * 0.25;
    out.moonIntensity = Math.max(
      0,
      0.41 * moonElevFactor * Math.max(0.25, moonClearAtten) * Math.max(0.25, 1.0 - dDarkening * 0.65),
    );

    // Photosynthetic & ambient sunlight level [0.03 .. 1.0].
    const rawSunlight =
      smoothstep(-0.08, 0.38, sunElevation) *
      Math.max(0.2, 1.0 - weather.cloudCover * 0.26 - storm * 0.44) *
      disasterLightAtten;
    out.sunlightLevel = THREE.MathUtils.clamp(0.03 + rawSunlight * 0.97, 0.03, 1.0);

    const effectiveDarkening = Math.max(storm, dDarkening * 0.85);
    const effectiveFlash = Math.min(1.0, flash + dFlash * 0.95);

    // Update sky dome centering and uniforms.
    this.skyDomeMesh.position.set(cameraPosition.x, 0, cameraPosition.z);
    const skyUniforms = this.skyDomeMaterial.uniforms;
    skyUniforms.uUnderwaterBlend.value = this.underwaterBlend;
    (skyUniforms.uUnderwaterColor.value as THREE.Color).copy(this.underwaterColor);
    (skyUniforms.uSkyTopColor.value as THREE.Color).copy(out.skyTopColor);
    (skyUniforms.uSkyHorizonColor.value as THREE.Color).copy(out.skyHorizonColor);
    (skyUniforms.uFogColor.value as THREE.Color).copy(out.fogColor);
    (skyUniforms.uSunColor.value as THREE.Color).copy(out.sunColor);
    (skyUniforms.uSunDirection.value as THREE.Vector3).copy(this.sunDirection);
    skyUniforms.uSunIntensity.value = out.sunIntensity;
    (skyUniforms.uMoonDirection.value as THREE.Vector3).copy(this.moonDirection);
    skyUniforms.uMoonIntensity.value = out.moonIntensity;
    skyUniforms.uCloudCover.value = weather.cloudCover;
    (skyUniforms.uCloudFlow.value as THREE.Vector2).set(
      this.cloudDriftX * 0.002,
      this.cloudDriftZ * 0.002,
    );
    skyUniforms.uStormDarkening.value = effectiveDarkening;
    skyUniforms.uLightningFlash.value = effectiveFlash;
    skyUniforms.uTwilightWeight.value = twilightWeight;
    skyUniforms.uNightWeight.value = nightWeight;
    skyUniforms.uDuskMix.value = duskMix;

    // Update 3D starfield dome (visible only in twilight/night and through breaks in clouds).
    const starTwilightFade = 1.0 - smoothstep(-0.16, 0.04, sunElevation);
    const starCloudAtten =
      (1.0 - smoothstep(0.2, 0.84, weather.cloudCover)) *
      Math.max(0, 1.0 - effectiveDarkening * 0.9);
    const starVisibility = starTwilightFade * starCloudAtten;
    this.starsPoints.visible = starVisibility > 0.005;
    if (this.starsPoints.visible) {
      this.starsPoints.position.set(cameraPosition.x, 0, cameraPosition.z);
      this.starsMaterial.uniforms.uTime.value = simTimeSeconds;
      this.starsMaterial.uniforms.uStarVisibility.value = starVisibility;
    }

    // Smoothly transition sunLight between sun (day) and moon (night) with zero pop.
    const isDayLight = sunElevation > -0.02;
    if (isDayLight) {
      this.tempShadowDir.copy(this.sunDirection);
      this.sunLight.color.copy(out.sunColor);
      this.sunLight.intensity = out.sunIntensity + flash * 1.45 + dFlash * 2.2;
    } else {
      this.tempShadowDir.copy(this.moonDirection);
      this.sunLight.color.copy(this.moonLightColor);
      this.sunLight.intensity = out.moonIntensity + flash * 1.45 + dFlash * 2.2;
    }
    if (flash > 0.001) {
      this.sunLight.color.lerp(this.lightningTint, flash * 0.65);
    }
    if (dFlash > 0.001) {
      this.sunLight.color.lerp(this.disasterFlashTint, dFlash * 0.8);
    }

    // Clamp shadow light elevation slightly above horizon to prevent shadow-map stretching.
    if (this.tempShadowDir.y < 0.14) {
      this.tempShadowDir.y = 0.14;
      this.tempShadowDir.normalize();
    }

    // Recompute orthonormal light-space basis every frame for texel-snapped shadows.
    this.lightRight.set(0, 1, 0).cross(this.tempShadowDir);
    if (this.lightRight.lengthSq() < 1e-6) {
      this.lightRight.set(1, 0, 0);
    } else {
      this.lightRight.normalize();
    }
    this.lightUp
      .crossVectors(this.tempShadowDir, this.lightRight)
      .normalize();

    this.tempFocus.set(cameraPosition.x, 0, cameraPosition.z);
    const mapSize = Math.max(1, this.currentQuality.shadowMapSize);
    const texelSize = (SHADOW_FRUSTUM_HALF_EXTENT * 2) / mapSize;
    const u = this.tempFocus.dot(this.lightRight);
    const v = this.tempFocus.dot(this.lightUp);
    const w = this.tempFocus.dot(this.tempShadowDir);
    const snappedU = Math.round(u / texelSize) * texelSize;
    const snappedV = Math.round(v / texelSize) * texelSize;

    this.sunLight.target.position
      .copy(this.lightRight)
      .multiplyScalar(snappedU)
      .addScaledVector(this.lightUp, snappedV)
      .addScaledVector(this.tempShadowDir, w);
    this.sunLight.position
      .copy(this.sunLight.target.position)
      .addScaledVector(this.tempShadowDir, SHADOW_LIGHT_DISTANCE);
    this.sunLight.target.updateMatrixWorld();

    // Update hemisphere light for dawn/day/dusk/night/storm/lightning/disasters.
    this.tempHemiSky.copy(out.skyHorizonColor).lerp(out.skyTopColor, 0.25);
    this.tempHemiGround
      .copy(this.eraAmbientColor)
      .lerp(this.nightAmbientColor, nightWeight);
    this.tempHemiGround.lerp(this.tempStormTop, effectiveDarkening * 0.45);
    if (dWarm > 0.001) {
      this.tempHemiGround.lerp(this.tempWarmHaze, dWarm * 0.28);
    }
    if (flash > 0.001) {
      this.tempHemiSky.lerp(this.lightningTint, flash * 0.5);
      this.tempHemiGround.lerp(this.lightningTint, flash * 0.22);
    }
    if (dFlash > 0.001) {
      this.tempHemiSky.lerp(this.disasterFlashTint, dFlash * 0.85);
      this.tempHemiGround.lerp(this.disasterFlashTint, dFlash * 0.6);
    }
    // Diffuse skylight fills deep forest shadows on clear mornings.
    this.tempHemiSky.lerp(this.eraSunColor,dayWeight*.18*(1-effectiveDarkening));
    this.hemiLight.color.copy(this.tempHemiSky);
    this.hemiLight.groundColor.copy(this.tempHemiGround);
    this.hemiLight.intensity =
      THREE.MathUtils.lerp(1.96, 0.42, nightWeight) * (1.0 - effectiveDarkening * 0.35) +
      flash * 0.65 +
      dFlash * 1.35;

    // Accumulate continuous wind drift for clouds across dynamic wind changes.
    let dt = simTimeSeconds - this.lastSimTime;
    if (dt < 0 || dt > 10) {
      dt = 0;
    }
    this.lastSimTime = simTimeSeconds;

    this.updateClouds(
      simTimeSeconds,
      dt,
      weather,
      out,
      twilightWeight,
      nightWeight,
      effectiveDarkening,
      effectiveFlash,
      dWarm,
      dFlash,
    );
    this.updateMist(
      simTimeSeconds,
      dt,
      wrappedDay,
      sunElevation,
      dayPhase,
      weather,
      season,
      out,
      nightWeight,
    );
    this.updatePlume(
      simTimeSeconds,
      weather,
      out,
      isDayLight,
      nightWeight,
      effectiveFlash,
    );

    if (this.underwaterBlend > 0.35) {
      this.cloudMesh.visible = false;
      this.mistMesh.visible = false;
      this.plumeMesh.visible = false;
      this.starsPoints.visible = false;
    }

    return out;
  }

  /**
   * Smoothly transitions the sky dome and above-water atmospheric layers when the
   * camera dives underwater so horizontal underwater views merge cleanly into aqua murk.
   */
  setUnderwaterBlend(blend: number, color: THREE.Color): void {
    if (this.disposed) {
      return;
    }
    const clamped = THREE.MathUtils.clamp(Number.isFinite(blend) ? blend : 0, 0, 1);
    this.underwaterBlend = clamped;
    this.underwaterColor.copy(color);
    const skyUniforms = this.skyDomeMaterial.uniforms;
    skyUniforms.uUnderwaterBlend.value = clamped;
    (skyUniforms.uUnderwaterColor.value as THREE.Color).copy(color);
    if (clamped > 0.35) {
      this.cloudMesh.visible = false;
      this.mistMesh.visible = false;
      this.plumeMesh.visible = false;
      this.starsPoints.visible = false;
    }
  }

  /**
   * Applies shadow quality and cloud puff budget without reallocating textures unnecessarily.
   */
  applyQuality(quality: QualityPresetConfig): void {
    if (this.disposed) {
      return;
    }
    this.currentQuality = quality;
    this.sunLight.castShadow = quality.shadowsEnabled;

    if (this.lastShadowMapSize !== quality.shadowMapSize) {
      this.lastShadowMapSize = quality.shadowMapSize;
      this.sunLight.shadow.mapSize.set(
        quality.shadowMapSize,
        quality.shadowMapSize,
      );
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }

    if (this.currentCloudQuality !== quality.level) {
      const nextCloudGeo = createCloudPuffGeometry(quality.level);
      nextCloudGeo.setAttribute('aPuffMeta', this.cloudMetaAttr);
      const oldCloudGeo = this.cloudGeometry;
      this.cloudGeometry = nextCloudGeo;
      this.cloudMesh.geometry = nextCloudGeo;
      oldCloudGeo.dispose();
      this.currentCloudQuality = quality.level;
    }

    this.baseCloudCount = CLOUD_COUNT_BY_QUALITY[quality.level];
    this.activeMistCount = MIST_COUNT_BY_QUALITY[quality.level];
    this.mistMesh.count = this.activeMistCount;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.starsMaterial.uniforms.uPixelRatio.value = Math.min(
      dpr,
      quality.maxPixelRatio,
    );
  }

  /**
   * Disposes all GPU geometries, materials, and shadow render targets owned by SkySystem.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.skyDomeGeometry.dispose();
    this.skyDomeMaterial.dispose();
    this.starsGeometry.dispose();
    this.starsMaterial.dispose();
    this.cloudGeometry.dispose();
    this.cloudMaterial.dispose();
    this.mistGeometry.dispose();
    this.mistMaterial.dispose();
    this.plumeGeometry.dispose();
    this.plumeMaterial.dispose();

    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.sunLight.dispose();
    this.hemiLight.dispose();
    this.group.clear();
  }

  private buildCloudData(rng: SeededRandom): void {
    const clusterCount = 40;
    const extraClusterCount = 4;
    const crownColors = [
      new THREE.Color('#fbf7ef'),
      new THREE.Color('#f4f6f3'),
      new THREE.Color('#eff3f1'),
    ];
    const baseColors = [
      new THREE.Color('#e6ebe9'),
      new THREE.Color('#dde5e9'),
      new THREE.Color('#e3e8e6'),
    ];
    const tint = new THREE.Color();

    interface ClusterSeed {
      x: number;
      y: number;
      z: number;
      radiusX: number;
      radiusZ: number;
      height: number;
      yaw: number;
    }

    const clusters: ClusterSeed[] = [];
    for (let i = 0; i < clusterCount + extraClusterCount; i += 1) {
      const baseRadius = rng.range(12, 21);
      clusters.push({
        x: rng.range(CLOUD_MIN_XZ, CLOUD_MAX_XZ),
        y: rng.range(92, 126),
        z: rng.range(CLOUD_MIN_XZ, CLOUD_MAX_XZ),
        radiusX: baseRadius * rng.range(0.95, 1.25),
        radiusZ: baseRadius * rng.range(0.82, 1.08),
        height: rng.range(5.4, 8.6),
        yaw: rng.range(0, Math.PI * 2),
      });
    }

    const pushPuff = (
      cluster: ClusterSeed,
      layer: number,
      subIndex: number,
    ): void => {
      const idx = this.cloudPuffs.length;
      if (idx >= MAX_CLOUD_PUFFS) {
        return;
      }

      const isCoreTower = layer === 0 && subIndex === 0;
      const isCrown = layer === 1;
      const isFringe = layer === 2;

      let offsetRadius: number;
      let offsetAngle: number;
      let yJitter: number;
      let puffScaleXZ: number;
      let puffScaleY: number;
      let puffHeight: number;

      if (isCoreTower) {
        offsetRadius = rng.range(0.0, 0.14);
        offsetAngle = rng.range(0, Math.PI * 2);
        yJitter = rng.range(1.6, 3.2);
        puffScaleXZ = rng.range(0.76, 0.94);
        puffScaleY = rng.range(0.96, 1.24);
        puffHeight = rng.range(0.74, 0.90);
      } else if (layer === 0) {
        // Broad overlapping condensation base foundation forming cohesive cumulus undersides.
        const sectorAngle = ((subIndex - 1) / 3) * Math.PI * 2;
        offsetAngle = sectorAngle + rng.range(-0.45, 0.45);
        offsetRadius = rng.range(0.28, 0.64);
        yJitter = rng.range(-1.6, 0.1);
        puffScaleXZ = rng.range(0.64, 0.86);
        puffScaleY = rng.range(0.64, 0.86);
        puffHeight = rng.range(0.06, 0.28);
      } else if (isCrown) {
        // Billowing upper cumulus domes catching direct warm sunlight.
        offsetAngle = subIndex * Math.PI + rng.range(-0.85, 0.85);
        offsetRadius = rng.range(0.10, 0.44);
        yJitter = rng.range(2.4, 5.2);
        puffScaleXZ = rng.range(0.52, 0.74);
        puffScaleY = rng.range(0.82, 1.18);
        puffHeight = rng.range(0.82, 1.0);
      } else if (isFringe) {
        // Soft wispy perimeter tufts feathering cluster silhouettes.
        offsetAngle = rng.range(0, Math.PI * 2);
        offsetRadius = rng.range(0.50, 0.88);
        yJitter = rng.range(-1.0, 1.6);
        puffScaleXZ = rng.range(0.42, 0.64);
        puffScaleY = rng.range(0.52, 0.76);
        puffHeight = rng.range(0.28, 0.62);
      } else {
        // Extra cluster supplementary puffs.
        offsetAngle = rng.range(0, Math.PI * 2);
        offsetRadius = rng.range(0.20, 0.72);
        yJitter = rng.range(-1.2, 2.8);
        puffScaleXZ = rng.range(0.52, 0.78);
        puffScaleY = rng.range(0.66, 0.96);
        puffHeight = THREE.MathUtils.clamp((yJitter + 1.6) / 4.8, 0.12, 0.9);
      }

      const localX = Math.cos(offsetAngle) * cluster.radiusX * offsetRadius;
      const localZ = Math.sin(offsetAngle) * cluster.radiusZ * offsetRadius;

      const cosY = Math.cos(cluster.yaw);
      const sinY = Math.sin(cluster.yaw);
      const worldOffsetX = localX * cosY - localZ * sinY;
      const worldOffsetZ = localX * sinY + localZ * cosY;

      const baseScale = (cluster.radiusX + cluster.radiusZ) * 0.34 * puffScaleXZ;
      this.cloudPuffs.push({
        baseX: cluster.x + worldOffsetX,
        baseY: THREE.MathUtils.clamp(cluster.y + yJitter, 88, 138),
        baseZ: cluster.z + worldOffsetZ,
        scaleX: baseScale * rng.range(0.92, 1.16),
        scaleY: cluster.height * puffScaleY,
        scaleZ: baseScale * rng.range(0.86, 1.10),
        rotY: rng.range(0, Math.PI * 2),
        rotZ: rng.range(-0.07, 0.07),
        bobPhase: rng.range(0, Math.PI * 2),
        bobAmplitude: rng.range(0.16, 0.42),
      });

      this.cloudMetaArray[idx * 2] = puffHeight;
      this.cloudMetaArray[idx * 2 + 1] = rng.range(0, 1);

      const palette = puffHeight > 0.55 ? crownColors : baseColors;
      tint.copy(rng.pick(palette));
      if (puffHeight < 0.35) {
        tint.offsetHSL(0, -0.015, -0.05);
      } else {
        tint.offsetHSL(0, 0, rng.range(-0.015, 0.025));
      }
      this.cloudMesh.setColorAt(idx, tint);
    };

    for (let s = 0; s < 4; s += 1) {
      for (let c = 0; c < clusterCount; c += 1) {
        pushPuff(clusters[c], 0, s);
      }
    }
    for (let s = 0; s < 2; s += 1) {
      for (let c = 0; c < clusterCount; c += 1) {
        pushPuff(clusters[c], 1, s);
      }
    }
    for (let s = 0; s < 2; s += 1) {
      for (let c = 0; c < clusterCount; c += 1) {
        pushPuff(clusters[c], 2, s);
      }
    }
    for (let c = clusterCount; c < clusters.length; c += 1) {
      for (let s = 0; s < 5; s += 1) {
        pushPuff(clusters[c], s < 3 ? 0 : s === 3 ? 1 : 2, s);
      }
    }

    this.cloudMetaAttr.needsUpdate = true;
    if (this.cloudMesh.instanceColor) {
      this.cloudMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateClouds(
    simTimeSeconds: number,
    dt: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
    twilightWeight: number,
    nightWeight: number,
    storm: number,
    flash: number,
    disasterWarm: number,
    disasterFlash: number,
  ): void {
    const cover = THREE.MathUtils.clamp(weather.cloudCover, 0, 1);
    const activeCount = Math.min(
      this.baseCloudCount,
      Math.max(0, Math.round(this.baseCloudCount * THREE.MathUtils.lerp(0.22, 1.0, cover))),
    );
    this.cloudMesh.count = activeCount;
    this.cloudMesh.visible = activeCount > 0;
    if (activeCount === 0) {
      return;
    }

    // Tint clouds dynamically across day, twilight, night, storm, lightning, and disasters.
    this.tempCloudTint.setRGB(1, 1, 1);
    this.tempCloudTint.lerp(this.tempCloudWarm, twilightWeight * 0.52);
    this.tempCloudTint.lerp(this.tempCloudNight, nightWeight * 0.82);
    this.tempCloudTint.lerp(this.tempCloudStorm, storm * 0.72);
    if (disasterWarm > 0.001) {
      this.tempCloudTint.lerp(this.disasterWarmTint, disasterWarm * 0.42);
    }
    if (flash > 0.001) {
      this.tempCloudTint.lerp(this.lightningTint, flash * 0.55);
    }
    if (disasterFlash > 0.001) {
      this.tempCloudTint.lerp(this.disasterFlashTint, disasterFlash * 0.75);
    }

    const cloudUniforms = this.cloudMaterial.uniforms;
    (cloudUniforms.uCloudTint.value as THREE.Color).copy(this.tempCloudTint);
    // Keep 3D puffs lush in fair/partly cloudy skies, but soften opacity during heavy storms
    // so they blend seamlessly into the procedural storm deck instead of reading like flat stickers.
    const fairOpacity = THREE.MathUtils.lerp(0.68, 0.82, cover);
    const stormFade = 1.0 - smoothstep(0.35, 0.92, storm) * 0.58;
    cloudUniforms.uOpacity.value = fairOpacity * stormFade;
    (cloudUniforms.uSunDirection.value as THREE.Vector3).copy(this.sunDirection);
    (cloudUniforms.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    cloudUniforms.uSunIntensity.value = atmosphere.sunIntensity;
    (cloudUniforms.uMoonDirection.value as THREE.Vector3).copy(this.moonDirection);
    cloudUniforms.uMoonIntensity.value = atmosphere.moonIntensity;
    (cloudUniforms.uSkyTopColor.value as THREE.Color).copy(atmosphere.skyTopColor);
    (cloudUniforms.uSkyHorizonColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (cloudUniforms.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    cloudUniforms.uFogDensity.value = atmosphere.fogDensity;
    cloudUniforms.uStormDarkening.value = storm;
    cloudUniforms.uLightningFlash.value = flash;
    cloudUniforms.uTwilightWeight.value = twilightWeight;
    cloudUniforms.uNightWeight.value = nightWeight;

    const windSpeed = 1.2 + weather.windStrength * 3.4;
    this.cloudDriftX += weather.windDirectionX * windSpeed * dt;
    this.cloudDriftZ += weather.windDirectionZ * windSpeed * dt;

    const fullness = THREE.MathUtils.lerp(0.72, 1.22, cover);

    for (let i = 0; i < activeCount; i += 1) {
      const puff = this.cloudPuffs[i];
      const wrappedX = wrapCoord(
        puff.baseX + this.cloudDriftX,
        CLOUD_MIN_XZ,
        CLOUD_SPAN,
      );
      const wrappedZ = wrapCoord(
        puff.baseZ + this.cloudDriftZ,
        CLOUD_MIN_XZ,
        CLOUD_SPAN,
      );

      const edgeDistX = CLOUD_MAX_XZ - Math.abs(wrappedX);
      const edgeDistZ = CLOUD_MAX_XZ - Math.abs(wrappedZ);
      const fadeX = smoothstep(0, CLOUD_EDGE_FADE, edgeDistX);
      const fadeZ = smoothstep(0, CLOUD_EDGE_FADE, edgeDistZ);
      const edgeScale = fadeX * fadeZ * fullness;

      const bobY =
        Math.sin(simTimeSeconds * 0.25 + puff.bobPhase) * puff.bobAmplitude;
      this.tempPos.set(wrappedX, puff.baseY + bobY, wrappedZ);
      this.tempEuler.set(0, puff.rotY, puff.rotZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(
        puff.scaleX * edgeScale,
        puff.scaleY * edgeScale,
        puff.scaleZ * edgeScale,
      );
      this.tempMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.cloudMesh.setMatrixAt(i, this.tempMatrix);
    }

    this.cloudMesh.instanceMatrix.needsUpdate = true;
  }

  private buildMistData(rng: SeededRandom, volcanoAzimuth: number): void {
    const phases = new Float32Array(MAX_MIST_RIBBONS);
    // Align a loose river corridor opposite the volcano so mist hugs lake & lowland banks.
    const corridorAngle = volcanoAzimuth + Math.PI + rng.range(-0.55, 0.55);
    const dirX = Math.cos(corridorAngle);
    const dirZ = Math.sin(corridorAngle);
    const perpX = -dirZ;
    const perpZ = dirX;

    for (let i = 0; i < MAX_MIST_RIBBONS; i += 1) {
      const zone = i % 3;
      let baseX: number;
      let baseZ: number;
      let baseY: number;
      let scaleX: number;
      let scaleZ: number;

      if (zone === 0) {
        // Central lake mist blankets hovering just above the water.
        const r = Math.sqrt(rng.range(0, 1)) * 56;
        const a = rng.range(0, Math.PI * 2);
        baseX = Math.cos(a) * r;
        baseZ = Math.sin(a) * r;
        baseY = this.waterBaseY + rng.range(1.5, 5.2);
        scaleX = rng.range(36, 68);
        scaleZ = rng.range(24, 46);
      } else if (zone === 1) {
        // River corridor drifting wisps away from the volcano cone.
        const along = rng.range(-125, 130);
        const across = rng.range(-28, 28) + Math.sin(along * 0.032) * 18;
        baseX = dirX * along + perpX * across;
        baseZ = dirZ * along + perpZ * across;
        baseY = this.waterBaseY + rng.range(2.0, 6.8);
        scaleX = rng.range(32, 62);
        scaleZ = rng.range(18, 34);
      } else {
        // Broad low valley floor mist banks.
        const r = rng.range(48, 130);
        let a = rng.range(0, Math.PI * 2);
        // Push away from the volcano quadrant so ribbons never clip its upper cone.
        const angleDiff = Math.atan2(Math.sin(a - volcanoAzimuth), Math.cos(a - volcanoAzimuth));
        if (Math.abs(angleDiff) < 0.72) {
          a = volcanoAzimuth + Math.PI + rng.range(-1.1, 1.1);
        }
        baseX = Math.cos(a) * r;
        baseZ = Math.sin(a) * r;
        baseY = this.waterBaseY + rng.range(3.5, 9.0);
        scaleX = rng.range(40, 74);
        scaleZ = rng.range(24, 48);
      }

      this.mistRibbons.push({
        baseX,
        baseY,
        baseZ,
        scaleX,
        scaleZ,
        rotY: zone === 1 ? corridorAngle + rng.range(-0.45, 0.45) : rng.range(0, Math.PI * 2),
        driftSpeed: rng.range(0.55, 1.35),
        bobPhase: rng.range(0, Math.PI * 2),
        bobAmp: rng.range(0.25, 0.7),
      });
      phases[i] = rng.range(0, Math.PI * 2);
    }

    const phaseAttr = new THREE.InstancedBufferAttribute(phases, 1);
    this.mistGeometry.setAttribute('aMistPhase', phaseAttr);
  }

  private updateMist(
    simTimeSeconds: number,
    dt: number,
    wrappedDay: number,
    sunElevation: number,
    dayPhase: DayPhase,
    weather: WeatherState,
    season: SeasonState,
    atmosphere: SkyAtmosphereOutput,
    nightWeight: number,
  ): void {
    // Humidity baseline: humid Jurassic lingers, dry Triassic clears fast under bright sun.
    const humidityFactor = THREE.MathUtils.lerp(
      0.24,
      1.0,
      smoothstep(0.32, 0.85, this.eraHumidity),
    );

    // Morning / dawn coolness peak, gentle evening linger, fade gently in bright midday.
    const isMorning = wrappedDay < 0.52;
    const morningPeak = isMorning
      ? smoothstep(-0.14, 0.04, sunElevation) * (1.0 - smoothstep(0.16, 0.54, sunElevation))
      : 0.0;
    const dawnBonus = dayPhase === 'dawn' ? 0.35 : 0.0;
    const twilightLinger = (1.0 - smoothstep(0.18, 0.48, sunElevation)) * 0.28;
    const coolnessFactor = THREE.MathUtils.clamp(
      0.1 + morningPeak * 0.88 + dawnBonus + twilightLinger,
      0.06,
      1.0,
    );

    // Weather fog and wet season boost low valley mist.
    const isFogWeather =
      weather.current === 'fog' || weather.target === 'fog';
    const fogBoost = THREE.MathUtils.clamp(
      (weather.fogMultiplier - 1.0) * 0.65 + (isFogWeather ? 0.55 : 0.0),
      0.0,
      0.85,
    );
    const wetBoost = 0.65 + THREE.MathUtils.clamp(season.wetness, 0, 1) * 0.55;
    const rainMist = weather.rainIntensity * 0.28;

    // Fade gently to near-zero during bright dry afternoon/midday.
    const dryClearFade =
      smoothstep(0.35, 0.72, sunElevation) *
      (1.0 - this.eraHumidity * 0.7) *
      (1.0 - Math.min(1.0, fogBoost * 1.4 + rainMist));

    const intensity = THREE.MathUtils.clamp(
      (humidityFactor * coolnessFactor * wetBoost + fogBoost + rainMist) *
        (1.0 - dryClearFade * 0.88) *
        THREE.MathUtils.lerp(1.0, 0.62, nightWeight),
      0,
      1,
    );

    this.mistMesh.visible = intensity > 0.015 && this.activeMistCount > 0;
    if (!this.mistMesh.visible) {
      return;
    }

    const driftRate = 0.65 + weather.windStrength * 1.4;
    this.mistDriftX += weather.windDirectionX * driftRate * dt;
    this.mistDriftZ += weather.windDirectionZ * driftRate * dt;

    const span = 240;
    const minCoord = -120;
    for (let i = 0; i < this.activeMistCount; i += 1) {
      const ribbon = this.mistRibbons[i];
      const x = wrapCoord(ribbon.baseX + this.mistDriftX * ribbon.driftSpeed, minCoord, span);
      const z = wrapCoord(ribbon.baseZ + this.mistDriftZ * ribbon.driftSpeed, minCoord, span);
      const y =
        ribbon.baseY +
        season.waterLevelOffset +
        Math.sin(simTimeSeconds * 0.22 + ribbon.bobPhase) * ribbon.bobAmp;

      // Softly shrink ribbons near the outer wrap edge to prevent popping.
      const edgeFadeX = smoothstep(0, 32, Math.abs(minCoord) - Math.abs(x));
      const edgeFadeZ = smoothstep(0, 32, Math.abs(minCoord) - Math.abs(z));
      const edgeScale = 0.35 + 0.65 * edgeFadeX * edgeFadeZ;

      this.tempPos.set(x, y, z);
      this.tempEuler.set(0, ribbon.rotY, 0);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(
        ribbon.scaleX * edgeScale,
        1,
        ribbon.scaleZ * edgeScale,
      );
      this.tempMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.mistMesh.setMatrixAt(i, this.tempMatrix);
    }

    this.mistMesh.count = this.activeMistCount;
    this.mistMesh.instanceMatrix.needsUpdate = true;

    const mistUniforms = this.mistMaterial.uniforms;
    mistUniforms.uTime.value = simTimeSeconds;
    mistUniforms.uMistIntensity.value = intensity;
    (mistUniforms.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    mistUniforms.uFogDensity.value = atmosphere.fogDensity;
    (mistUniforms.uSkyHorizonColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (mistUniforms.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    (mistUniforms.uSunDirection.value as THREE.Vector3).copy(this.sunDirection);
    mistUniforms.uSunIntensity.value = atmosphere.sunIntensity;
  }

  private buildPlumeData(rng: SeededRandom): void {
    for (let i = 0; i < PLUME_COUNT; i += 1) {
      this.plumeWisps.push({
        phaseOffset: i / PLUME_COUNT + rng.range(0, 0.03),
        riseHeight: rng.range(28, 38),
        baseRadius: rng.range(1.6, 2.3),
        maxRadius: rng.range(5.4, 7.6),
        swirlRadius: rng.range(1.2, 2.8),
        swirlSpeed: rng.range(1.2, 2.2),
        swirlPhase: rng.range(0, Math.PI * 2),
        driftMultiplier: rng.range(0.9, 1.35),
        cycleDuration: rng.range(13, 16),
      });
    }
  }

  private updatePlume(
    simTimeSeconds: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
    isDayLight: boolean,
    nightWeight: number,
    flash: number,
  ): void {
    const summit = this.volcanoSummit;
    const windSpeed = 1.1 + weather.windStrength * 2.1;
    const windX = weather.windDirectionX * windSpeed;
    const windZ = weather.windDirectionZ * windSpeed;

    for (let i = 0; i < PLUME_COUNT; i += 1) {
      const wisp = this.plumeWisps[i];
      const rawPhase =
        (simTimeSeconds / wisp.cycleDuration + wisp.phaseOffset) % 1;
      const t = rawPhase < 0 ? rawPhase + 1 : rawPhase;

      const rise = Math.pow(t, 0.88) * wisp.riseHeight;
      const windDrift = t * t * 14 * wisp.driftMultiplier;
      const swirlAngle = t * Math.PI * 2 * wisp.swirlSpeed + wisp.swirlPhase;
      const swirlAmp = wisp.swirlRadius * t;

      const x =
        summit.x +
        windX * 0.45 * windDrift +
        Math.cos(swirlAngle) * swirlAmp;
      const y = summit.y - 0.6 + rise;
      const z =
        summit.z +
        windZ * 0.45 * windDrift +
        Math.sin(swirlAngle) * swirlAmp;

      const radius = THREE.MathUtils.lerp(
        wisp.baseRadius,
        wisp.maxRadius,
        Math.pow(t, 0.65),
      );
      const squashY = THREE.MathUtils.lerp(0.85, 0.62, t);

      this.tempPos.set(x, y, z);
      this.tempEuler.set(t * 0.6, swirlAngle * 0.5, t * 0.3);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(radius, radius * squashY, radius * 0.95);
      this.tempMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.plumeMesh.setMatrixAt(i, this.tempMatrix);

      const fadeIn = smoothstep(0.0, 0.16, t);
      const fadeOut = 1.0 - smoothstep(0.45, 1.0, t);
      this.plumeAlphaArray[i] = 0.34 * fadeIn * fadeOut;
    }

    this.plumeMesh.instanceMatrix.needsUpdate = true;
    this.plumeAlphaAttr.needsUpdate = true;

    // Tint plume with active celestial light, sky ambient, fog, and lightning.
    const plumeUniforms = this.plumeMaterial.uniforms;
    (plumeUniforms.uSunDirection.value as THREE.Vector3).copy(
      isDayLight ? this.sunDirection : this.moonDirection,
    );
    const activeLightColor = plumeUniforms.uSunColor.value as THREE.Color;
    if (isDayLight) {
      activeLightColor
        .copy(atmosphere.sunColor)
        .multiplyScalar(0.35 + atmosphere.sunIntensity * 0.35);
    } else {
      activeLightColor
        .copy(this.moonLightColor)
        .multiplyScalar(0.28 + atmosphere.moonIntensity * 0.9);
    }
    if (flash > 0.001) {
      activeLightColor.lerp(this.lightningTint, flash * 0.6);
    }

    (plumeUniforms.uSkyColor.value as THREE.Color)
      .copy(atmosphere.skyHorizonColor)
      .multiplyScalar(THREE.MathUtils.lerp(1.0, 0.55, nightWeight));
    (plumeUniforms.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    plumeUniforms.uFogDensity.value = atmosphere.fogDensity;
  }
}

function classifyDayPhase(sunElevation: number, dayProgress: number): DayPhase {
  if (sunElevation < -0.08) {
    return 'night';
  }
  if (sunElevation <= 0.22) {
    return dayProgress < 0.5 ? 'dawn' : 'dusk';
  }
  return 'day';
}

function wrapCoord(value: number, min: number, span: number): number {
  return ((((value - min) % span) + span) % span) + min;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function blendWeightedColors(
  out: THREE.Color,
  a: THREE.Color,
  wa: number,
  b: THREE.Color,
  wb: number,
  c: THREE.Color,
  wc: number,
): void {
  out.setRGB(
    a.r * wa + b.r * wb + c.r * wc,
    a.g * wa + b.g * wb + c.g * wc,
    a.b * wa + b.b * wb + c.b * wc,
  );
}

function createStarfield(rng: SeededRandom): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  const positions = new Float32Array(STAR_COUNT * 3);
  const sizes = new Float32Array(STAR_COUNT);
  const phases = new Float32Array(STAR_COUNT);
  const speeds = new Float32Array(STAR_COUNT);
  const colors = new Float32Array(STAR_COUNT * 3);

  const starPalettes = [
    new THREE.Color('#eef4ff'),
    new THREE.Color('#cfe0ff'),
    new THREE.Color('#fff1d9'),
    new THREE.Color('#d8e8ff'),
  ];

  for (let i = 0; i < STAR_COUNT; i += 1) {
    // Distribute uniformly on the upper hemisphere above y >= 0.03 * R.
    const u = rng.range(0.03, 1.0);
    const sinTheta = Math.sqrt(Math.max(0, 1 - u * u));
    const phi = rng.range(0, Math.PI * 2);

    positions[i * 3] = STAR_DOME_RADIUS * sinTheta * Math.cos(phi);
    positions[i * 3 + 1] = STAR_DOME_RADIUS * u;
    positions[i * 3 + 2] = STAR_DOME_RADIUS * sinTheta * Math.sin(phi);

    // Most stars are subtle pinpoints; a small fraction are brighter guide stars.
    sizes[i] = rng.chance(0.14) ? rng.range(3.2, 4.8) : rng.range(1.6, 3.0);
    phases[i] = rng.range(0, Math.PI * 2);
    speeds[i] = rng.range(1.1, 3.2);

    const tint = rng.pick(starPalettes);
    const brightness = rng.range(0.65, 1.0);
    colors[i * 3] = tint.r * brightness;
    colors[i * 3 + 1] = tint.g * brightness;
    colors[i * 3 + 2] = tint.b * brightness;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aTwinklePhase', new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute('aTwinkleSpeed', new THREE.BufferAttribute(speeds, 1));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uStarVisibility: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aTwinklePhase;
      attribute float aTwinkleSpeed;
      attribute vec3 aColor;

      uniform float uTime;
      uniform float uPixelRatio;

      varying vec3 vColor;
      varying float vTwinkle;
      varying float vElevation;

      void main() {
        vColor = aColor;
        vElevation = normalize(position).y;
        vTwinkle = 0.72 + 0.28 * sin(uTime * aTwinkleSpeed + aTwinklePhase);

        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * uPixelRatio;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStarVisibility;

      varying vec3 vColor;
      varying float vTwinkle;
      varying float vElevation;

      void main() {
        vec2 centered = gl_PointCoord - vec2(0.5);
        float distSq = dot(centered, centered);
        if (distSq > 0.25) {
          discard;
        }

        float core = exp(-distSq * 18.0);
        float horizonFade = smoothstep(0.03, 0.20, vElevation);
        float alpha = core * vTwinkle * horizonFade * uStarVisibility;
        if (alpha <= 0.004) {
          discard;
        }

        gl_FragColor = vec4(vColor * alpha, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { geometry, material };
}

const CLOUD_NOISE = /* glsl */ `
  float cloudCell(vec2 p) {
    vec3 q = fract(p.xyx * vec3(0.1031, 0.11369, 0.13787));
    q += dot(q, q.yzx + 19.19);
    return fract((q.x + q.y) * q.z);
  }

  float cloudNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(
      mix(cloudCell(i), cloudCell(i + vec2(1.0, 0.0)), u.x),
      mix(cloudCell(i + vec2(0.0, 1.0)), cloudCell(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float cloudFbm(vec2 p) {
    mat2 rot = mat2(1.62, 1.18, -1.18, 1.62);
    float sum = 0.0;
    float amp = 0.50;
    for (int i = 0; i < 5; i++) {
      sum += amp * cloudNoise(p);
      p = rot * p + vec2(17.3, 9.7);
      amp *= 0.50;
    }
    return sum;
  }

  float billows(vec2 p) {
    // Two-stage domain warp produces wind-sheared cirrus wisps and organic cumulus billows.
    vec2 warp1 = vec2(
      cloudNoise(p * 0.65 + vec2(3.1, 7.4)),
      cloudNoise(p * 0.65 + vec2(11.8, 2.3))
    ) - 0.5;
    vec2 warp2 = vec2(
      cloudNoise(p * 1.45 + warp1 * 1.10 + vec2(5.7, 13.1)),
      cloudNoise(p * 1.45 + warp1 * 1.10 + vec2(19.2, 4.6))
    ) - 0.5;
    return cloudFbm(p + warp1 * 0.90 + warp2 * 0.34);
  }
`;

function createCloudPuffGeometry(level: QualityLevel): THREE.BufferGeometry {
  const widthSegments = level === 'low' ? 12 : level === 'medium' ? 14 : 16;
  const heightSegments = level === 'low' ? 8 : level === 'medium' ? 10 : 11;
  const geometry = new THREE.SphereGeometry(1, widthSegments, heightSegments);

  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const tmpNormal = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i += 1) {
    const nx = posAttr.getX(i);
    const ny = posAttr.getY(i);
    const nz = posAttr.getZ(i);

    // Gently flatten condensation base while keeping a rounded billowy crown.
    const sculptedY = ny < 0 ? ny * 0.74 : ny * (1.0 + 0.06 * ny);
    // Smooth 3D harmonic lobes purely from unit direction -> 100% seam-free at UV meridian & poles.
    const horiz = Math.max(0, 1.0 - ny * ny);
    const lobe =
      1.0 +
      0.072 * (nx * nx - nz * nz) * horiz +
      0.052 * Math.sin(nx * 3.1 + nz * 2.3) * horiz +
      0.044 * Math.cos(nz * 3.4 - ny * 2.1) * horiz;

    posAttr.setXYZ(i, nx * lobe, sculptedY * lobe, nz * lobe);

    // Analytical smooth ellipsoidal normal prevents seam shading creases on sculpted spheres.
    tmpNormal.set(nx, ny / (ny < 0 ? 0.78 : 1.0), nz).normalize();
    normAttr.setXYZ(i, tmpNormal.x, tmpNormal.y, tmpNormal.z);
  }

  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
  return geometry;
}

function createSkyDomeMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSkyTopColor: { value: new THREE.Color(era.atmosphere.skyTopColor) },
      uSkyHorizonColor: {
        value: new THREE.Color(era.atmosphere.skyHorizonColor),
      },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunDirection: { value: new THREE.Vector3(0.5, 0.5, 0.5).normalize() },
      uSunIntensity: { value: 1.5 },
      uMoonColor: { value: new THREE.Color('#dce9ff') },
      uMoonDirection: {
        value: new THREE.Vector3(-0.5, 0.5, -0.5).normalize(),
      },
      uMoonIntensity: { value: 0 },
      uCloudCover: { value: 0.25 },
      uCloudFlow: { value: new THREE.Vector2() },
      uStormDarkening: { value: 0 },
      uLightningFlash: { value: 0 },
      uTwilightWeight: { value: 0 },
      uNightWeight: { value: 0 },
      uDuskMix: { value: 0 },
      uUnderwaterBlend: { value: 0 },
      uUnderwaterColor: { value: new THREE.Color('#0d3b3e') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;

      void main() {
        vWorldDir = normalize(position);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTopColor;
      uniform vec3 uSkyHorizonColor;
      uniform vec3 uFogColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDirection;
      uniform float uSunIntensity;
      uniform vec3 uMoonColor;
      uniform vec3 uMoonDirection;
      uniform float uMoonIntensity;
      uniform float uCloudCover;
      uniform vec2 uCloudFlow;
      ${CLOUD_NOISE}
      uniform float uStormDarkening;
      uniform float uLightningFlash;
      uniform float uTwilightWeight;
      uniform float uNightWeight;
      uniform float uDuskMix;
      uniform float uUnderwaterBlend;
      uniform vec3 uUnderwaterColor;

      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        vec3 sunDir = normalize(uSunDirection);
        vec3 moonDir = normalize(uMoonDirection);

        float elevation = clamp(dir.y, -0.25, 1.0);
        float posElev = max(elevation, 0.0);

        // Rayleigh-like optical-depth zenith-to-horizon atmospheric gradient.
        float rayleighCurve = 1.0 - exp(-pow(max(posElev, 1e-4), 0.72) * 3.15);
        float zenithBlend = clamp(rayleighCurve / 0.957, 0.0, 1.0);

        // Mid-sky Rayleigh scattering enriches zenith depth away from the sun and softens toward solar azimuth.
        float sunDot = dot(dir, sunDir);
        float antiSun = clamp(0.5 - 0.5 * sunDot, 0.0, 1.0);
        float clearSky = max(0.18, 1.0 - uStormDarkening * 0.74);

        vec3 rayleighMid = mix(uSkyHorizonColor, uSkyTopColor, 0.54);
        vec3 deepZenith = uSkyTopColor * mix(vec3(1.0), vec3(0.88, 0.94, 1.08), (1.0 - uNightWeight) * clearSky * 0.55);
        vec3 skyColor = mix(uSkyHorizonColor, rayleighMid, smoothstep(0.0, 0.42, zenithBlend));
        skyColor = mix(skyColor, deepZenith, smoothstep(0.28, 1.0, zenithBlend));
        // Subtle anti-solar Rayleigh deepening in mid-to-upper atmosphere during clear daylight.
        skyColor = mix(
          skyColor,
          deepZenith * 0.94,
          antiSun * smoothstep(0.08, 0.65, posElev) * (1.0 - uNightWeight) * clearSky * 0.22
        );

        // Azimuthal alignment on horizontal plane for dawn/dusk horizon bands even just below horizon.
        float dirXZLen = length(dir.xz);
        vec2 dirXZ = dirXZLen > 1e-4 ? dir.xz / dirXZLen : vec2(1.0, 0.0);
        float sunXZLen = length(sunDir.xz);
        vec2 sunXZ = sunXZLen > 1e-4 ? sunDir.xz / sunXZLen : vec2(1.0, 0.0);
        float sunAzimuth = clamp(dot(dirXZ, sunXZ) * 0.5 + 0.5, 0.0, 1.0);
        float sunAzimuthTight = pow(max(sunAzimuth, 1e-4), 2.35);
        float sunAzimuthWide = pow(max(sunAzimuth, 1e-4), 0.90);

        // Warm golden-hour horizon band at dawn & dusk + gentle anti-solar Belt of Venus twilight arc.
        float goldenElev = smoothstep(-0.20, -0.02, sunDir.y) * (1.0 - smoothstep(0.08, 0.34, sunDir.y));
        float deepTwilightArc = smoothstep(-0.22, -0.05, sunDir.y) * (1.0 - smoothstep(0.02, 0.18, sunDir.y));
        float horizonBand = exp(-posElev * 6.4) * smoothstep(-0.08, 0.02, elevation);
        float upperBand = exp(-posElev * 2.5) * smoothstep(-0.05, 0.06, elevation);

        vec3 dawnBandCol = vec3(1.00, 0.65, 0.36);
        vec3 duskBandCol = vec3(0.98, 0.42, 0.22);
        vec3 goldenCoreCol = mix(dawnBandCol, duskBandCol, uDuskMix);
        vec3 goldenUpperCol = mix(vec3(0.95, 0.58, 0.48), vec3(0.84, 0.34, 0.40), uDuskMix);

        float goldenClear = max(0.16, 1.0 - uStormDarkening * 0.72);
        skyColor += goldenCoreCol * horizonBand * (0.24 + 0.76 * sunAzimuthTight) * goldenElev * goldenClear * 0.54;
        skyColor += goldenUpperCol * upperBand * (0.18 + 0.82 * sunAzimuthWide) * goldenElev * goldenClear * 0.22;

        // Dusty rose Belt of Venus above cool Earth's shadow wedge opposite the setting/rising sun.
        float antiAzimuth = pow(max(1.0 - sunAzimuth, 1e-4), 1.6);
        float venusArch = smoothstep(0.02, 0.11, posElev) * (1.0 - smoothstep(0.12, 0.30, posElev));
        float earthShadow = 1.0 - smoothstep(0.0, 0.08, posElev);
        skyColor += vec3(0.46, 0.26, 0.40) * venusArch * antiAzimuth * deepTwilightArc * goldenClear * 0.26;
        skyColor = mix(skyColor, skyColor * vec3(0.58, 0.64, 0.82), earthShadow * antiAzimuth * deepTwilightArc * 0.38);

        // Smooth deep-twilight-to-night indigo transition keeping midnight deep and crisp for stars.
        float midnightPurity = smoothstep(0.45, 1.0, uNightWeight);
        skyColor = mix(skyColor, mix(uSkyHorizonColor, uSkyTopColor, zenithBlend), midnightPurity * 0.35);

        // Soft misty band blending the lower sky seamlessly into scene.fog.
        float horizonMist = 1.0 - smoothstep(-0.01, 0.20, elevation);
        skyColor = mix(skyColor, uFogColor, horizonMist * 0.90);

        // Gentle luminous solar-horizon bleed above the fog seam during golden hour.
        skyColor += goldenCoreCol * exp(-posElev * 8.5) * smoothstep(-0.01, 0.04, elevation)
          * sunAzimuthTight * goldenElev * goldenClear * 0.16;

        if (elevation < 0.0) {
          float belowFactor = smoothstep(0.0, -0.16, elevation);
          skyColor = mix(skyColor, uFogColor, belowFactor);
        }

        float aboveHorizon = smoothstep(-0.04, 0.05, dir.y);
        float discCloudClear = max(0.16, 1.0 - uCloudCover * 0.56 - uStormDarkening * 0.62);
        float haloCloudClear = max(0.22, 1.0 - uStormDarkening * 0.65);

        // Solar disc with limb-darkening, multi-layered Mie corona, and low-sun flattening/reddening.
        float sunCos = sunDot;
        float sunCosPos = max(sunCos, 0.0);
        float sunRiseFade = smoothstep(-0.09, 0.04, sunDir.y);
        float sunStrength = clamp(uSunIntensity / 2.2, 0.0, 1.15);
        float sunLowFactor = 1.0 - smoothstep(-0.02, 0.20, sunDir.y);

        vec3 sunRefUp = abs(sunDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 sunRight = normalize(cross(sunRefUp, sunDir));
        vec3 sunUp = normalize(cross(sunDir, sunRight));
        vec3 sunDelta = dir - sunDir * sunCos;

        // Atmospheric refraction slightly flattens and widens the low horizon sun.
        float sunFlattenY = 1.0 + 0.22 * sunLowFactor * sunLowFactor;
        float sunAngularRadius = mix(0.0275, 0.0320, sunLowFactor);
        vec2 sunDiscUv = vec2(dot(sunDelta, sunRight), dot(sunDelta, sunUp) * sunFlattenY) / sunAngularRadius;
        float sunR = length(sunDiscUv);

        float sunEdgeSoft = mix(0.04, 0.085, sunLowFactor);
        float sunDiscMask = (1.0 - smoothstep(1.0 - sunEdgeSoft, 1.0 + sunEdgeSoft * 0.6, sunR)) * step(0.0, sunCos);

        float sunMu = sqrt(max(0.0, 1.0 - min(sunR * sunR, 1.0)));
        float sunLimbDark = mix(0.42, 1.0, pow(max(sunMu, 1e-4), 0.55));
        vec3 lowSunRedden = vec3(1.0, mix(1.0, 0.54, sunLowFactor), mix(1.0, 0.22, sunLowFactor));
        vec3 sunCoreCol = mix(uSunColor, vec3(1.0, 0.98, 0.92), 0.48 * (1.0 - sunLowFactor * 0.52)) * lowSunRedden;
        vec3 sunLimbCol = uSunColor * vec3(1.0, 0.62, 0.30) * lowSunRedden;
        vec3 sunDiscCol = mix(sunLimbCol, sunCoreCol, pow(max(sunMu, 1e-4), 0.62)) * sunLimbDark;

        float airmassBoost = 1.0 + sunLowFactor * 0.42;
        float mieBroad = pow(max(sunCosPos, 1e-4), 4.5) * 0.16 * airmassBoost * (0.30 + 0.70 * sunStrength);
        float mieAureole = pow(max(sunCosPos, 1e-4), 28.0) * 0.30 * (0.28 + 0.72 * sunStrength);
        float mieCorona = pow(max(sunCosPos, 1e-4), 175.0) * 0.58 * (0.25 + 0.75 * sunStrength);
        float limbCorona = exp(-sunR * 1.55) * 0.32 * step(0.0, sunCos) * (0.25 + 0.75 * sunStrength);

        vec3 coronaCol = uSunColor * mix(vec3(1.0), vec3(1.0, 0.62, 0.30), sunLowFactor * 0.85);
        vec3 broadCol = mix(uSunColor, vec3(1.0, 0.58, 0.28), sunLowFactor * 0.75);

        skyColor += (broadCol * mieBroad + coronaCol * (mieAureole + mieCorona + limbCorona))
          * aboveHorizon * sunRiseFade * haloCloudClear;

        float sunDiscVis = sunDiscMask * aboveHorizon * sunRiseFade * discCloudClear * (0.35 + 0.65 * sunStrength);
        skyColor = mix(
          skyColor,
          sunDiscCol * mix(2.35, 2.15, sunLowFactor),
          clamp(sunDiscVis, 0.0, 1.0)
        );

        // Lunar disc with moon-local tangent-space procedural maria & limb shading + cool silver halo.
        float moonRiseFade = smoothstep(-0.06, 0.05, moonDir.y);
        float daylightMute = 1.0 - smoothstep(0.08, 0.45, sunDir.y) * 0.78;
        float moonCos = dot(dir, moonDir);
        float moonCosPos = max(moonCos, 0.0);
        float moonStrength = clamp(uMoonIntensity / 0.40, 0.0, 1.0);
        float moonNightBoost = mix(0.45, 1.0, uNightWeight);

        vec3 moonRefUp = abs(moonDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 moonRight = normalize(cross(moonRefUp, moonDir));
        vec3 moonUp = normalize(cross(moonDir, moonRight));
        vec3 moonDelta = dir - moonDir * moonCos;

        float moonAngularRadius = 0.0275;
        vec2 moonLocal = vec2(dot(moonDelta, moonRight), dot(moonDelta, moonUp)) / moonAngularRadius;
        float moonR = length(moonLocal);
        float moonDiscMask = (1.0 - smoothstep(0.94, 1.04, moonR)) * step(0.0, moonCos);

        // Tightly confined cool-silver atmospheric lunar halo so stars remain crisp across the sky.
        float moonInnerHalo = exp(-moonR * 1.18) * 0.24 * step(0.0, moonCos);
        float moonMidHalo = pow(max(moonCosPos, 1e-4), 96.0) * 0.28;
        float moonOuterHalo = pow(max(moonCosPos, 1e-4), 26.0) * 0.075;
        float moonHaloFactor = (moonInnerHalo + moonMidHalo + moonOuterHalo)
          * (0.35 + 0.65 * moonStrength) * moonNightBoost;
        vec3 moonHaloColor = mix(uMoonColor, vec3(0.74, 0.86, 1.0), 0.50);

        skyColor += moonHaloColor * moonHaloFactor * aboveHorizon * moonRiseFade * daylightMute * haloCloudClear;

        if (moonDiscMask > 0.001) {
          float moonZ = sqrt(max(0.0, 1.0 - min(moonR * moonR, 1.0)));
          vec3 moonSphereN = normalize(vec3(moonLocal.x, moonLocal.y, max(moonZ, 0.001)));

          // Spherical selenographic coordinates so lunar maria foreshorten realistically at the limb.
          vec2 lunarSph = vec2(
            atan(moonSphereN.x, max(moonSphereN.z, 0.001)),
            asin(clamp(moonSphereN.y, -0.9999, 0.9999))
          );
          mat2 lunarTilt = mat2(0.92, -0.39, 0.39, 0.92);
          vec2 luv = lunarTilt * lunarSph;

          vec2 mWarp = vec2(
            cloudNoise(luv * 2.6 + vec2(4.1, 1.7)),
            cloudNoise(luv * 2.6 + vec2(9.3, 6.4))
          ) - 0.5;
          float mariaFbm = billows(luv * 2.15 + mWarp * 0.72 + vec2(2.4, 5.1));
          float regolithDetail = cloudFbm(luv * 5.8 + vec2(11.2, 3.7));
          float microCraters = cloudNoise(luv * 14.5 + vec2(3.7, 8.2));

          // Asymmetric selenographic basalt mare basins in spherical [-pi/2, pi/2] coordinates
          // leaving bright cratered southern highlands and natural irregular bays.
          vec2 pProcellarum = (luv - vec2(-0.62, 0.06)) * vec2(1.05, 0.78);
          vec2 pImbrium = luv - vec2(-0.24, 0.48);
          vec2 pSerenitatis = luv - vec2(0.24, 0.42);
          vec2 pTranquillitatis = (luv - vec2(0.48, 0.06)) * vec2(0.95, 1.15);
          vec2 pFecunditatis = luv - vec2(0.58, -0.28);
          vec2 pCrisium = (luv - vec2(0.90, 0.24)) * vec2(1.5, 1.2);
          vec2 pNubium = luv - vec2(-0.24, -0.34);

          float basins = clamp(
            exp(-dot(pProcellarum, pProcellarum) * 3.1) * 0.88 +
            exp(-dot(pImbrium, pImbrium) * 4.4) * 0.90 +
            exp(-dot(pSerenitatis, pSerenitatis) * 6.2) * 0.80 +
            exp(-dot(pTranquillitatis, pTranquillitatis) * 4.8) * 0.84 +
            exp(-dot(pFecunditatis, pFecunditatis) * 7.2) * 0.64 +
            exp(-dot(pCrisium, pCrisium) * 14.0) * 0.82 +
            exp(-dot(pNubium, pNubium) * 7.8) * 0.52,
            0.0,
            1.0
          );
          // Modulate basin shapes with multi-octave domain-warped FBM for organic mare shores.
          float mariaField = basins * 0.74 + (mariaFbm - 0.35) * 0.56;
          float mariaMask = smoothstep(0.46, 0.72, mariaField);

          // Bright southern highland ray scatter (Tycho-like highland prominence).
          vec2 pTycho = luv - vec2(-0.10, -0.68);
          float highlandBright = exp(-dot(pTycho, pTycho) * 5.0) * 0.16;

          vec3 highlandAlbedo = vec3(0.94, 0.96, 0.99) * (0.84 + 0.24 * regolithDetail + 0.08 * microCraters + highlandBright);
          vec3 mariaAlbedo = vec3(0.36, 0.40, 0.47) * (0.82 + 0.28 * regolithDetail + 0.08 * microCraters);
          vec3 lunarAlbedo = mix(highlandAlbedo, mariaAlbedo, mariaMask * 0.92);

          // Lommel-Seeliger-like regolith limb shading + gentle off-axis 3D gibbous relief.
          vec3 moonLightLocal = normalize(vec3(0.32, 0.22, 0.92));
          float moonDiff = clamp(dot(moonSphereN, moonLightLocal), 0.0, 1.0);
          float lunarLimb = mix(0.42, 1.0, pow(max(moonZ, 1e-4), 0.44));
          float lunarPhase = mix(0.58, 1.06, smoothstep(0.04, 0.84, moonDiff));
          vec3 moonSurface = lunarAlbedo * uMoonColor * lunarLimb * lunarPhase * mix(0.98, 1.16, uNightWeight);

          float moonDiscVis = moonDiscMask * aboveHorizon * moonRiseFade * daylightMute * max(discCloudClear, 0.55);
          skyColor = mix(skyColor, moonSurface, clamp(moonDiscVis, 0.0, 1.0));
        }

        // High-altitude domain-warped cloud deck with wispy cirrus edges & sun/moon rim lighting.
        if (elevation > 0.012) {
          vec2 uv = dir.xz / (elevation + 0.09) * vec2(2.1, 3.6) - uCloudFlow;
          float density = billows(uv);
          float cirrusWisp = billows(uv * vec2(1.75, 0.78) + vec2(4.2, -1.9) - uCloudFlow * 0.45);

          float coverLo = 0.56 - 0.34 * uCloudCover;
          float coverHi = 0.86 - 0.36 * uCloudCover;
          float coreMass = smoothstep(coverLo, coverHi, density);
          float wispyFringe = smoothstep(coverLo - 0.16, coverHi - 0.04, density) * 0.36;
          float cirrusStreaks = smoothstep(0.58, 0.86, cirrusWisp) * 0.28 * (1.0 - uStormDarkening * 0.65);
          float cloudDensity = clamp(max(coreMass, wispyFringe) + cirrusStreaks * (1.0 - coreMass * 0.6), 0.0, 1.0);

          // Directional thickness offset toward the dominant celestial body for sun/moon edge rim light.
          vec2 activeLightRaw = mix(sunDir.xz, moonDir.xz, uNightWeight);
          float activeLightLen = length(activeLightRaw);
          vec2 activeLightXZ = activeLightLen > 1e-4 ? activeLightRaw / activeLightLen : vec2(1.0, 0.0);
          float lightSideDensity = cloudFbm(uv + activeLightXZ * 0.22);
          float lightFacing = clamp(0.5 + (density - lightSideDensity) * 2.4, 0.0, 1.0);

          float thinEdge = smoothstep(0.02, 0.34, cloudDensity) * (1.0 - smoothstep(0.40, 0.92, cloudDensity));
          float sunForwardRim = (pow(max(sunCosPos, 1e-4), 5.0) * 0.45 + pow(max(sunCosPos, 1e-4), 20.0) * 0.85)
            * sunRiseFade * (0.30 + 0.70 * sunStrength);
          float moonForwardRim = (pow(max(moonCosPos, 1e-4), 8.0) * 0.22 + pow(max(moonCosPos, 1e-4), 32.0) * 0.55)
            * moonRiseFade * moonStrength * uNightWeight;

          vec3 cloudShadowCol = mix(uSkyTopColor * 0.64, uFogColor * 0.88, 0.42);
          vec3 cloudSunLitCol = mix(uSkyHorizonColor * 1.05, uSunColor * 1.12, 0.42 + uTwilightWeight * 0.38);
          vec3 cloudTwilightUnder = mix(vec3(0.98, 0.64, 0.42), vec3(0.94, 0.46, 0.36), uDuskMix);
          cloudSunLitCol = mix(cloudSunLitCol, cloudTwilightUnder, uTwilightWeight * 0.42 * goldenClear);

          vec3 dayCloud = mix(cloudShadowCol, cloudSunLitCol, clamp(0.28 + lightFacing * 0.52 + sunCosPos * 0.20, 0.0, 1.0));
          vec3 nightCloud = mix(
            uSkyTopColor * 0.68,
            mix(uSkyHorizonColor * 0.78, uMoonColor * 0.30, 0.38),
            clamp(0.18 + lightFacing * 0.44 + moonCosPos * 0.32, 0.0, 1.0)
          );
          vec3 litCloud = mix(dayCloud, nightCloud, uNightWeight);
          litCloud *= 0.78 + 0.34 * density - 0.36 * uStormDarkening;

          // Luminous directional sun & moon silver-lining rims along wispy edges.
          float rimClear = max(0.25, 1.0 - uStormDarkening * 0.65);
          litCloud += coronaCol * sunForwardRim * (0.28 + 0.72 * thinEdge) * rimClear * 0.58;
          litCloud += moonHaloColor * moonForwardRim * (0.22 + 0.78 * thinEdge) * rimClear * 0.42;

          float horizonFade = smoothstep(0.012, 0.22, elevation);
          // Keep night deck subtler in clear/moderate weather so stars and lunar maria shine cleanly.
          float nightDeckScale = mix(1.0, 0.56 + 0.40 * uStormDarkening, uNightWeight);
          float deckAlpha = cloudDensity * horizonFade * (0.36 + 0.50 * uCloudCover) * nightDeckScale;
          skyColor = mix(skyColor, litCloud, clamp(deckAlpha, 0.0, 0.90));
        }

        // Brief sheet-lightning glow across storm clouds.
        skyColor += vec3(0.76, 0.85, 1.0) * uLightningFlash * (0.18 + 0.34 * (1.0 - zenithBlend));

        // When submerged, smoothly dissolve distant air sky into deep underwater aqua murk
        // (while WaterSurface renders bright refracted sky overhead inside Snell's window).
        if (uUnderwaterBlend > 0.001) {
          skyColor = mix(skyColor, uUnderwaterColor, clamp(uUnderwaterBlend, 0.0, 1.0));
        }

        gl_FragColor = vec4(skyColor, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createCloudMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uCloudTint: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 0.85 },
      uSunDirection: { value: new THREE.Vector3(0.5, 0.5, 0.5).normalize() },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunIntensity: { value: 1.5 },
      uMoonDirection: { value: new THREE.Vector3(-0.5, 0.5, -0.5).normalize() },
      uMoonIntensity: { value: 0.0 },
      uSkyTopColor: { value: new THREE.Color(era.atmosphere.skyTopColor) },
      uSkyHorizonColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
      uStormDarkening: { value: 0.0 },
      uLightningFlash: { value: 0.0 },
      uTwilightWeight: { value: 0.0 },
      uNightWeight: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aPuffMeta;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalViewDir;
      varying float vFogDepth;
      varying vec3 vInstanceColor;
      varying vec3 vPuff;
      varying float vPuffHeight;
      varying float vPuffSeed;

      void main() {
        #ifdef USE_INSTANCING_COLOR
          vInstanceColor = instanceColor;
        #else
          vInstanceColor = vec3(1.0);
        #endif

        vPuff = position;
        vPuffHeight = aPuffMeta.x;
        vPuffSeed = aPuffMeta.y;

        mat4 instMat = modelMatrix * instanceMatrix;
        vec4 worldPos = instMat * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;

        // Smooth analytical ellipsoidal normal via inverse-transpose scaling so
        // non-uniformly stretched puffs shade volumetrically without faceting.
        vec3 localN = normalize(normal);
        vec3 c0 = instMat[0].xyz;
        vec3 c1 = instMat[1].xyz;
        vec3 c2 = instMat[2].xyz;
        float len0Sq = max(dot(c0, c0), 1e-4);
        float len1Sq = max(dot(c1, c1), 1e-4);
        float len2Sq = max(dot(c2, c2), 1e-4);
        vWorldNormal = normalize(
          c0 * (localN.x / len0Sq) +
          c1 * (localN.y / len1Sq) +
          c2 * (localN.z / len2Sq)
        );

        // View direction mapped back into unscaled puff-local unit-sphere space so
        // Fresnel edge dissolve stays isotropic and fluffy even on flat undersides.
        vec3 toCam = cameraPosition - worldPos.xyz;
        vLocalViewDir = vec3(
          dot(toCam, c0) / len0Sq,
          dot(toCam, c1) / len1Sq,
          dot(toCam, c2) / len2Sq
        );

        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      ${CLOUD_NOISE}
      uniform vec3 uCloudTint;
      uniform float uOpacity;
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uMoonDirection;
      uniform float uMoonIntensity;
      uniform vec3 uSkyTopColor;
      uniform vec3 uSkyHorizonColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uStormDarkening;
      uniform float uLightningFlash;
      uniform float uTwilightWeight;
      uniform float uNightWeight;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalViewDir;
      varying float vFogDepth;
      varying vec3 vInstanceColor;
      varying vec3 vPuff;
      varying float vPuffHeight;
      varying float vPuffSeed;

      void main() {
        vec3 viewToCloud = normalize(vWorldPos - cameraPosition);
        vec3 V = -viewToCloud;

        // Isotropic unit-sphere Fresnel dissolves silhouettes smoothly from ANY viewing angle
        // (both side horizon views and looking straight up at flat cumulus bases).
        vec3 pDir = normalize(vPuff);
        float localNdotV = clamp(dot(pDir, normalize(vLocalViewDir)), 0.0, 1.0);
        float worldNdotV = clamp(dot(normalize(vWorldNormal), V), 0.0, 1.0);
        float ndotv = min(localNdotV, worldNdotV * 0.35 + localNdotV * 0.65);

        vec2 puffUv = vec2(
          pDir.x * 2.15 + pDir.z * 1.45,
          pDir.y * 2.25 - pDir.z * 0.95
        ) + vec2(vPuffSeed * 23.1, vPuffSeed * 13.7);
        float density = billows(puffUv);
        float fineWisp = cloudNoise(pDir.xz * 4.8 + pDir.y * 3.4 + vec2(vPuffSeed * 11.3, 4.7));
        float combinedDensity = mix(density, fineWisp, 0.25);

        // Deep wispy FBM silhouette carving + soft Fresnel feathering removes any hard polygonal edges.
        float fresnelCore = pow(max(ndotv, 1e-4), 1.85);
        float rimGuard = smoothstep(0.14, 0.66, ndotv);
        float edgeCarve = (combinedDensity - 0.50) * mix(1.48, 0.56, fresnelCore);
        float edgeFeather = smoothstep(0.20, 0.88, fresnelCore + edgeCarve) * rimGuard;
        edgeFeather = edgeFeather * edgeFeather * (3.0 - 2.0 * edgeFeather);

        // Gently thin night clouds in clear skies and dissolve storm puffs softly into the overcast deck.
        float nightAlphaScale = mix(1.0, 0.52 + 0.36 * uStormDarkening, uNightWeight);
        float alpha = uOpacity * edgeFeather * nightAlphaScale;
        if (alpha <= 0.004) {
          discard;
        }

        // Subtle procedural micro-billow normal perturbation gives fluffy volumetric surface relief.
        vec3 bumpOffset = vec3(
          density - 0.5,
          (fineWisp - 0.5) * 0.8,
          (combinedDensity - 0.5)
        ) * 0.48;
        vec3 N = normalize(normalize(vWorldNormal) + bumpOffset);

        vec3 sunDir = normalize(uSunDirection);
        vec3 moonDir = normalize(uMoonDirection);
        float sunStrength = clamp(uSunIntensity / 2.2, 0.0, 1.15);
        float moonStrength = clamp(uMoonIntensity / 0.40, 0.0, 1.15);

        // Strong vertical light-scattering combining local normal height and cluster stack height.
        float localHeight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        float verticalHeight = clamp(
          localHeight * 0.54 + vPuffHeight * 0.46 + (combinedDensity - 0.50) * 0.18,
          0.0,
          1.0
        );
        float sunWrap = smoothstep(-0.38, 0.88, dot(N, sunDir));
        float moonWrap = smoothstep(-0.38, 0.88, dot(N, moonDir));
        // Multi-scatter powder lift softens dense cumulus cores.
        float powder = 1.0 - 0.36 * exp(-combinedDensity * 3.2);

        // Cool blue-gray shadowed cloud bases vs bright warm sunlit crowns.
        vec3 coolBaseDay = mix(
          mix(uSkyTopColor * 0.52, vec3(0.40, 0.48, 0.60), 0.46),
          uFogColor * 0.80,
          0.22
        );
        vec3 twilightBase = mix(coolBaseDay, vec3(0.36, 0.30, 0.44), uTwilightWeight * 0.58);
        vec3 coolShadow = mix(twilightBase, vec3(0.20, 0.24, 0.30), uStormDarkening * 0.55);

        vec3 warmCrown = mix(
          vec3(1.06, 1.01, 0.94),
          uSunColor * 1.26,
          0.46 + uTwilightWeight * 0.44
        );

        float dayScatter = clamp(
          pow(max(verticalHeight, 1e-4), 1.10) * 0.58 + sunWrap * (0.30 + 0.18 * verticalHeight),
          0.0,
          1.0
        );
        vec3 midBounce = mix(coolShadow, warmCrown, 0.55)
          * mix(vec3(0.95, 0.98, 1.02), vec3(1.07, 0.96, 0.87), uTwilightWeight);
        vec3 dayLit = mix(coolShadow, midBounce, smoothstep(0.0, 0.52, dayScatter));
        dayLit = mix(dayLit, warmCrown, smoothstep(0.40, 0.94, dayScatter));
        dayLit *= mix(0.86, 1.08, powder);

        vec3 nightBase = mix(uSkyTopColor * 0.72, vec3(0.08, 0.11, 0.18), 0.55);
        vec3 nightCrown = mix(vec3(0.26, 0.33, 0.48), vec3(0.50, 0.60, 0.76), moonStrength * 0.78);
        float nightScatter = clamp(verticalHeight * 0.48 + moonWrap * 0.52, 0.0, 1.0);
        vec3 nightLit = mix(nightBase, nightCrown, nightScatter);

        vec3 baseLit = mix(dayLit, nightLit, uNightWeight);

        // Mie forward-scattering silver lining along wispy sunlit/moonlit rims.
        float sunFwdCos = max(dot(viewToCloud, sunDir), 1e-4);
        float sunForward = pow(sunFwdCos, 4.5);
        float sunForwardTight = pow(sunFwdCos, 18.0);
        float rimThinness = (0.24 + 0.76 * pow(max(1.0 - ndotv, 1e-4), 1.35))
          * (0.52 + 0.48 * (1.0 - combinedDensity));
        float silverAtten = mix(1.0, 0.36, uStormDarkening);
        vec3 sunSilver = uSunColor * (sunForward * 0.55 + sunForwardTight * 0.55)
          * rimThinness * (0.42 + 0.58 * sunStrength) * (0.44 + uTwilightWeight * 0.46) * silverAtten;

        float moonForward = pow(max(dot(viewToCloud, moonDir), 1e-4), 6.0);
        vec3 moonSilver = vec3(0.72, 0.85, 1.0) * moonForward * rimThinness
          * moonStrength * uNightWeight * 0.34 * silverAtten;

        vec3 litCloud = baseLit * vInstanceColor * uCloudTint * (0.84 + 0.32 * combinedDensity)
          + sunSilver + moonSilver;
        // Blend storm puff color seamlessly into the sky-dome storm deck so clouds look volumetric, not pasted.
        vec3 stormDeckColor = mix(uSkyHorizonColor, uSkyTopColor, 0.44);
        litCloud = mix(
          litCloud,
          stormDeckColor * (0.86 + 0.24 * combinedDensity),
          uStormDarkening * 0.72
        );
        litCloud += vec3(0.76, 0.86, 1.0) * uLightningFlash * (0.26 + 0.40 * (1.0 - verticalHeight));

        // Exponential distance fog matching scene.fog (FogExp2).
        float dist = max(0.0, vFogDepth);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        vec3 finalColor = mix(litCloud, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(finalColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createMistMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0.0 },
      uMistIntensity: { value: 0.0 },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
      uSkyHorizonColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunDirection: { value: new THREE.Vector3(0.5, 0.5, 0.5).normalize() },
      uSunIntensity: { value: 1.5 },
    },
    vertexShader: /* glsl */ `
      attribute float aMistPhase;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vPhase;

      void main() {
        vUv = uv;
        vPhase = aMistPhase;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        // A horizontal layer degenerates to a bright line at eye height.
        // Give the bank vertical depth for grazing views.
        vec3 center=instanceMatrix[3].xyz;
        vec3 eye=normalize(cameraPosition-center);
        float lowView=1.-smoothstep(.09,.48,abs(eye.y));
        vec3 across=normalize(vec3(eye.z+.0001,0.,-eye.x));
        vec3 bank=center+across*(uv.x-.5)*length(instanceMatrix[0].xyz);
        bank.y+=(uv.y-.5)*length(instanceMatrix[2].xyz)*.29;
        worldPos.xyz=mix(worldPos.xyz,bank,lowView);
        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uMistIntensity;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uSkyHorizonColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDirection;
      uniform float uSunIntensity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vPhase;

      float mistHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.12);
        return fract(p.x * p.y);
      }

      float mistNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mistHash(i), mistHash(i + vec2(1.0, 0.0)), u.x),
          mix(mistHash(i + vec2(0.0, 1.0)), mistHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        // Soft radial alpha falloff so horizontal ribbons blend seamlessly into terrain/water.
        vec2 centered = (vUv - 0.5) * 2.0;
        float rSq = dot(centered, centered);
        if (rSq >= 1.0) {
          discard;
        }
        float radial = pow(max(1.0 - rSq, 1e-4), 1.9);

        // Organic scrolling wispy breakup.
        vec2 wispUv = vUv * vec2(3.2, 2.4) + vec2(uTime * 0.032 + vPhase, -uTime * 0.018);
        float wisp = mistNoise(wispUv) * 0.65 + mistNoise(wispUv * 2.15 - vec2(uTime * 0.025)) * 0.35;
        float breath = 0.85 + 0.15 * sin(uTime * 0.28 + vPhase);

        // Gently fade mist very close to camera to avoid hard plane slicing.
        float nearFade = smoothstep(5.0, 18.0, vFogDepth);
        float alpha = radial * (0.48 + 0.52 * wisp) * breath * nearFade * uMistIntensity * 0.41;
        if (alpha <= 0.004) {
          discard;
        }

        // Subtle forward warm scatter when backlit by low morning sun.
        vec3 viewToMist = normalize(vWorldPos - cameraPosition);
        vec3 sunDir = normalize(uSunDirection);
        float sunScatter = pow(max(dot(viewToMist, sunDir), 0.0), 3.0) * clamp(uSunIntensity / 2.1, 0.0, 1.0);
        vec3 baseMist = mix(uFogColor, uSkyHorizonColor, 0.38);
        vec3 mistColor = baseMist + uSunColor * sunScatter * 0.28;

        // Exponential distance fog matching scene.fog (FogExp2).
        float dist = max(0.0, vFogDepth);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        vec3 finalColor = mix(mistColor, uFogColor, clamp(fogFactor * 0.85, 0.0, 1.0));

        gl_FragColor = vec4(finalColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createPlumeMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDirection: { value: new THREE.Vector3(0.5, 0.5, 0.5).normalize() },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSkyColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;

      varying float vAlpha;
      varying float vFogDepth;
      varying vec3 vWorldNormal;

      void main() {
        vAlpha = aAlpha;
        mat4 instanceMat = modelMatrix * instanceMatrix;
        vec4 worldPos = instanceMat * vec4(position, 1.0);
        vWorldNormal = normalize(mat3(instanceMat) * normal);
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying float vAlpha;
      varying float vFogDepth;
      varying vec3 vWorldNormal;

      void main() {
        if (vAlpha <= 0.004) {
          discard;
        }

        vec3 n = normalize(vWorldNormal);
        float ndotl = dot(n, normalize(uSunDirection)) * 0.5 + 0.5;
        vec3 baseSmoke = vec3(0.56, 0.55, 0.52);
        vec3 litSmoke = baseSmoke * mix(uSkyColor * 0.85, uSunColor * 1.15, ndotl);

        float dist = max(0.0, vFogDepth);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        vec3 finalColor = mix(litSmoke, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(finalColor, vAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
