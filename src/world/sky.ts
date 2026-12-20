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

  private readonly cloudGeometry: THREE.IcosahedronGeometry;
  private readonly cloudMaterial: THREE.MeshLambertMaterial;
  private readonly cloudMesh: THREE.InstancedMesh;
  private readonly cloudPuffs: CloudPuffRecord[] = [];
  private baseCloudCount = MAX_CLOUD_PUFFS;
  private cloudDriftX = 0;
  private cloudDriftZ = 0;
  private lastSimTime = 0;

  private readonly plumeGeometry: THREE.IcosahedronGeometry;
  private readonly plumeMaterial: THREE.ShaderMaterial;
  private readonly plumeMesh: THREE.InstancedMesh;
  private readonly plumeAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly plumeAlphaArray: Float32Array;
  private readonly plumeWisps: PlumeWispRecord[] = [];

  // Baseline era palette colors.
  private readonly eraSkyTop: THREE.Color;
  private readonly eraSkyHorizon: THREE.Color;
  private readonly eraFogColor: THREE.Color;
  private readonly eraFogDensity: number;
  private readonly eraSunColor: THREE.Color;
  private readonly eraAmbientColor: THREE.Color;

  // Phase & weather palette constants (read-only scratch targets).
  private readonly dawnTopColor = new THREE.Color('#2a4563');
  private readonly dawnHorizonColor = new THREE.Color('#e39f79');
  private readonly dawnFogColor = new THREE.Color('#b69b8a');
  private readonly dawnSunColor = new THREE.Color('#ffb56e');

  private readonly duskTopColor = new THREE.Color('#212a48');
  private readonly duskHorizonColor = new THREE.Color('#dc7750');
  private readonly duskFogColor = new THREE.Color('#866366');
  private readonly duskSunColor = new THREE.Color('#ff884a');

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
  ) {
    this.volcanoSummit = volcanoSummit.clone();
    this.currentQuality = quality;
    this.group.name = 'SkySystem';

    this.eraSkyTop = new THREE.Color(era.atmosphere.skyTopColor);
    this.eraSkyHorizon = new THREE.Color(era.atmosphere.skyHorizonColor);
    this.eraFogColor = new THREE.Color(era.atmosphere.fogColor);
    this.eraFogDensity = era.atmosphere.fogDensity;
    this.eraSunColor = new THREE.Color(era.atmosphere.sunColor);
    this.eraAmbientColor = new THREE.Color(era.atmosphere.ambientColor);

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

    // 4. World-space 3D cloud clusters (single InstancedMesh draw call).
    this.cloudGeometry = new THREE.IcosahedronGeometry(1, 1);
    this.cloudMaterial = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      depthWrite: true,
      fog: true,
    });
    this.cloudMesh = new THREE.InstancedMesh(
      this.cloudGeometry,
      this.cloudMaterial,
      MAX_CLOUD_PUFFS,
    );
    this.cloudMesh.name = 'WorldClouds';
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.castShadow = false;
    this.cloudMesh.receiveShadow = false;
    this.buildCloudData(rng);
    this.group.add(this.cloudMesh);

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
    const dayWeight = smoothstep(0.01, 0.32, sunElevation);
    const nightWeight = 1.0 - smoothstep(-0.15, 0.01, sunElevation);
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
      .lerp(this.eraSunColor, dayWeight);
    out.sunIntensity = Math.max(
      0,
      2.1 * sunElevFactor * Math.max(0.15, sunClearAtten) * disasterLightAtten,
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
    (skyUniforms.uSkyTopColor.value as THREE.Color).copy(out.skyTopColor);
    (skyUniforms.uSkyHorizonColor.value as THREE.Color).copy(out.skyHorizonColor);
    (skyUniforms.uFogColor.value as THREE.Color).copy(out.fogColor);
    (skyUniforms.uSunColor.value as THREE.Color).copy(out.sunColor);
    (skyUniforms.uSunDirection.value as THREE.Vector3).copy(this.sunDirection);
    skyUniforms.uSunIntensity.value = out.sunIntensity;
    (skyUniforms.uMoonDirection.value as THREE.Vector3).copy(this.moonDirection);
    skyUniforms.uMoonIntensity.value = out.moonIntensity;
    skyUniforms.uCloudCover.value = weather.cloudCover;
    skyUniforms.uStormDarkening.value = effectiveDarkening;
    skyUniforms.uLightningFlash.value = effectiveFlash;

    // Update 3D starfield dome (visible only in twilight/night and through breaks in clouds).
    const starTwilightFade = 1.0 - smoothstep(-0.14, 0.06, sunElevation);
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
    this.hemiLight.color.copy(this.tempHemiSky);
    this.hemiLight.groundColor.copy(this.tempHemiGround);
    this.hemiLight.intensity =
      THREE.MathUtils.lerp(0.95, 0.42, nightWeight) * (1.0 - effectiveDarkening * 0.35) +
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
      twilightWeight,
      nightWeight,
      effectiveDarkening,
      effectiveFlash,
    );
    this.updatePlume(
      simTimeSeconds,
      weather,
      out,
      isDayLight,
      nightWeight,
      effectiveFlash,
    );

    return out;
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

    this.baseCloudCount = CLOUD_COUNT_BY_QUALITY[quality.level];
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
    const baseColors = [
      new THREE.Color('#f7f4ec'),
      new THREE.Color('#eef2ee'),
      new THREE.Color('#e3ebe5'),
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
      clusters.push({
        x: rng.range(CLOUD_MIN_XZ, CLOUD_MAX_XZ),
        y: rng.range(90, 128),
        z: rng.range(CLOUD_MIN_XZ, CLOUD_MAX_XZ),
        radiusX: rng.range(13, 24),
        radiusZ: rng.range(9, 17),
        height: rng.range(3.8, 6.2),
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

      const isCore = layer === 0 && subIndex === 0;
      const offsetRadius = isCore ? 0 : rng.range(0.3, 1.05);
      const offsetAngle = rng.range(0, Math.PI * 2);
      const localX = Math.cos(offsetAngle) * cluster.radiusX * offsetRadius;
      const localZ = Math.sin(offsetAngle) * cluster.radiusZ * offsetRadius;

      const cosY = Math.cos(cluster.yaw);
      const sinY = Math.sin(cluster.yaw);
      const worldOffsetX = localX * cosY - localZ * sinY;
      const worldOffsetZ = localX * sinY + localZ * cosY;

      const yJitter = isCore ? 1.4 : rng.range(-2.4, 3.2);
      const puffScaleFactor = isCore
        ? rng.range(0.82, 1.0)
        : rng.range(0.45, 0.78);

      this.cloudPuffs.push({
        baseX: cluster.x + worldOffsetX,
        baseY: THREE.MathUtils.clamp(cluster.y + yJitter, 88, 132),
        baseZ: cluster.z + worldOffsetZ,
        scaleX: cluster.radiusX * 0.62 * puffScaleFactor,
        scaleY: cluster.height * puffScaleFactor,
        scaleZ: cluster.radiusZ * 0.65 * puffScaleFactor,
        rotY: rng.range(0, Math.PI * 2),
        rotZ: rng.range(-0.12, 0.12),
        bobPhase: rng.range(0, Math.PI * 2),
        bobAmplitude: rng.range(0.18, 0.48),
      });

      const baseTone = rng.pick(baseColors);
      tint.copy(baseTone);
      if (yJitter < 0) {
        tint.offsetHSL(0, -0.02, -0.06);
      } else {
        tint.offsetHSL(0, 0, rng.range(-0.02, 0.03));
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
        pushPuff(clusters[c], 0, s);
      }
    }

    if (this.cloudMesh.instanceColor) {
      this.cloudMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateClouds(
    simTimeSeconds: number,
    dt: number,
    weather: WeatherState,
    twilightWeight: number,
    nightWeight: number,
    storm: number,
    flash: number,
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

    // Tint clouds dynamically across day, twilight, night, storm, and lightning.
    this.tempCloudTint.setRGB(1, 1, 1);
    this.tempCloudTint.lerp(this.tempCloudWarm, twilightWeight * 0.58);
    this.tempCloudTint.lerp(this.tempCloudNight, nightWeight * 0.85);
    this.tempCloudTint.lerp(this.tempCloudStorm, storm * 0.72);
    if (flash > 0.001) {
      this.tempCloudTint.lerp(this.lightningTint, flash * 0.55);
    }
    this.cloudMaterial.color.copy(this.tempCloudTint);
    this.cloudMaterial.opacity = THREE.MathUtils.lerp(0.74, 0.94, Math.max(cover, storm));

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
      uStormDarkening: { value: 0 },
      uLightningFlash: { value: 0 },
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
      uniform float uStormDarkening;
      uniform float uLightningFlash;

      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float elevation = clamp(dir.y, -0.25, 1.0);

        // Vertical atmospheric sky gradient from horizon to zenith.
        float zenithBlend = pow(clamp(elevation, 0.0, 1.0), 0.55);
        vec3 skyColor = mix(uSkyHorizonColor, uSkyTopColor, zenithBlend);

        // Soft misty band blending the lower sky seamlessly into scene.fog.
        float horizonMist = 1.0 - smoothstep(-0.02, 0.24, elevation);
        skyColor = mix(skyColor, uFogColor, horizonMist * 0.92);

        if (elevation < 0.0) {
          float belowFactor = smoothstep(0.0, -0.18, elevation);
          skyColor = mix(skyColor, uFogColor, belowFactor);
        }

        float aboveHorizon = smoothstep(-0.04, 0.06, dir.y);
        float discCloudClear = max(0.08, 1.0 - uCloudCover * 0.85 - uStormDarkening * 0.55);
        float haloCloudClear = max(0.22, 1.0 - uStormDarkening * 0.65);

        // Solar Mie scattering halo + crisp sun disc.
        vec3 sunDir = normalize(uSunDirection);
        float sunRiseFade = smoothstep(-0.08, 0.06, sunDir.y);
        float sunCos = max(dot(dir, sunDir), 0.0);
        float sunStrength = clamp(uSunIntensity / 2.1, 0.0, 1.15);
        float mieWide = pow(sunCos, 6.0) * 0.26 * (0.35 + 0.65 * sunStrength);
        float mieTight = pow(sunCos, 64.0) * 0.55 * (0.25 + 0.75 * sunStrength);
        float sunDisc = smoothstep(0.99918, 0.99972, sunCos);

        skyColor += uSunColor * (mieWide + mieTight) * aboveHorizon * sunRiseFade * haloCloudClear;
        skyColor = mix(
          skyColor,
          uSunColor * 1.85,
          sunDisc * aboveHorizon * sunRiseFade * discCloudClear * (0.25 + 0.75 * sunStrength)
        );

        // Crisp lunar disc + cool moon halo, gently muted during bright midday.
        vec3 moonDir = normalize(uMoonDirection);
        float moonRiseFade = smoothstep(-0.06, 0.06, moonDir.y);
        float daylightMute = 1.0 - smoothstep(0.08, 0.45, sunDir.y) * 0.72;
        float moonCos = max(dot(dir, moonDir), 0.0);
        float moonHalo = (pow(moonCos, 16.0) * 0.13 + pow(moonCos, 100.0) * 0.30) * (0.35 + 0.65 * clamp(uMoonIntensity / 0.4, 0.0, 1.0));
        float moonDisc = smoothstep(0.99945, 0.99975, moonCos);

        skyColor += uMoonColor * moonHalo * aboveHorizon * moonRiseFade * daylightMute * haloCloudClear;
        skyColor = mix(
          skyColor,
          uMoonColor * 1.25,
          moonDisc * aboveHorizon * moonRiseFade * daylightMute * discCloudClear
        );

        // Brief sheet-lightning glow across storm clouds.
        skyColor += vec3(0.76, 0.85, 1.0) * uLightningFlash * (0.18 + 0.34 * (1.0 - zenithBlend));

        gl_FragColor = vec4(skyColor, 1.0);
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
