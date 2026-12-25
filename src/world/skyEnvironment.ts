import * as THREE from 'three';
import type { QualityLevel } from '../data/types';
import type { SkyAtmosphereOutput } from './sky';

const ENV_INTENSITY_BY_QUALITY: Record<QualityLevel, number> = {
  low: 0.36,
  medium: 0.50,
  high: 0.64,
};

const MIN_REFRESH_INTERVAL_MS: Record<QualityLevel, number> = {
  low: 5500,
  medium: 2400,
  high: 1600,
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Generates a throttled PMREM procedural sky cubemap and assigns it to
 * `scene.environment`, giving wet terrain, water edges, rock outcrops, wet bark,
 * foliage, and PBR dinosaur skins realistic time-of-day sky reflections without
 * per-frame stalls.
 */
export class SkyEnvironment {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private pmremGenerator: THREE.PMREMGenerator;
  private readonly envScene: THREE.Scene;
  private readonly domeGeometry: THREE.SphereGeometry;
  private readonly domeMaterial: THREE.ShaderMaterial;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  private quality: QualityLevel;
  private dirty = true;
  private disposed = false;
  private lastBakeMs = -Infinity;
  private lastSunY = Number.NaN;
  private lastMoonY = Number.NaN;
  private lastMoonX = Number.NaN;
  private readonly lastHorizon = new THREE.Color();
  private readonly lastSunColor = new THREE.Color();
  private readonly lastTop = new THREE.Color();
  private readonly scratchGround = new THREE.Color();
  private readonly scratchSkyFill = new THREE.Color();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    quality: QualityLevel,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;

    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.envScene = new THREE.Scene();
    this.domeGeometry = new THREE.SphereGeometry(1, 24, 16);
    this.domeMaterial = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#3c6878') },
        uHorizonColor: { value: new THREE.Color('#9ebaa8') },
        uFogColor: { value: new THREE.Color('#8ea897') },
        uGroundColor: { value: new THREE.Color('#3c4435') },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
        uSunColor: { value: new THREE.Color('#ffe9c2') },
        uSunStrength: { value: 1.0 },
        uMoonDir: { value: new THREE.Vector3(-0.4, 0.5, -0.4).normalize() },
        uMoonStrength: { value: 0.0 },
        uGoldenFactor: { value: 0.0 },
        uDuskFactor: { value: 0.0 },
        uNightFactor: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uFogColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunStrength;
        uniform vec3 uMoonDir;
        uniform float uMoonStrength;
        uniform float uGoldenFactor;
        uniform float uDuskFactor;
        uniform float uNightFactor;

        varying vec3 vDir;

        void main() {
          vec3 d = normalize(vDir);
          vec3 sunDir = normalize(uSunDir);
          vec3 moonDir = normalize(uMoonDir);
          float y = d.y;

          float dirXZLen = length(d.xz);
          vec2 dirXZ = dirXZLen > 1e-4 ? d.xz / dirXZLen : vec2(1.0, 0.0);
          float sunXZLen = length(sunDir.xz);
          vec2 sunXZ = sunXZLen > 1e-4 ? sunDir.xz / sunXZLen : vec2(1.0, 0.0);
          float sunAzimuth = clamp(dot(dirXZ, sunXZ) * 0.5 + 0.5, 0.0, 1.0);
          float sunAzimuthTight = pow(max(sunAzimuth, 1e-4), 2.1);

          vec3 col;
          if (y >= 0.0) {
            // Rayleigh-like zenith-to-horizon gradient with soft fog-matched horizon skirt.
            float rayleighCurve = 1.0 - exp(-pow(max(y, 1e-4), 0.72) * 3.05);
            float zenithT = clamp(rayleighCurve / 0.953, 0.0, 1.0);
            col = mix(uHorizonColor, uTopColor, zenithT);
            float horizonMist = 1.0 - smoothstep(0.0, 0.22, y);
            col = mix(col, uFogColor, horizonMist * 0.48);

            // Warm golden-hour horizon band reflecting naturally on water, wet bark, and foliage.
            float horizonBand = exp(-y * 5.2);
            float upperBand = exp(-y * 2.1);
            vec3 goldenCore = mix(vec3(1.00, 0.66, 0.36), vec3(0.98, 0.44, 0.22), uDuskFactor);
            vec3 goldenUpper = mix(vec3(0.94, 0.58, 0.46), vec3(0.84, 0.36, 0.38), uDuskFactor);
            col += goldenCore * horizonBand * (0.26 + 0.74 * sunAzimuthTight) * uGoldenFactor * 0.62;
            col += goldenUpper * upperBand * (0.22 + 0.78 * sunAzimuth) * uGoldenFactor * 0.24;
          } else {
            // Balanced ground bounce: smooth transition from horizon bounce into forest floor earth tone.
            vec3 horizonBounce = mix(uHorizonColor, uFogColor, 0.45) * mix(0.68, 0.42, uNightFactor);
            // Subtle warm grazing bounce on wet ground during golden hour.
            vec3 goldenBounce = mix(vec3(0.92, 0.58, 0.34), vec3(0.86, 0.40, 0.24), uDuskFactor);
            horizonBounce += goldenBounce * (0.20 + 0.80 * sunAzimuthTight) * uGoldenFactor * 0.24;

            float groundT = smoothstep(0.0, -0.58, y);
            col = mix(horizonBounce, uGroundColor, groundT);
            // Slight sunlit bounce lift on ground directly beneath daytime sun.
            float dayBounceLift = (1.0 - uNightFactor) * uSunStrength * 0.10 * (1.0 - groundT * 0.55);
            col += uSunColor * dayBounceLift * (0.35 + 0.65 * sunAzimuth);
          }

          // Multi-layered warm solar corona for crisp specular glints and soft broad reflection.
          float sunCos = max(dot(d, sunDir), 0.0);
          float sunLow = 1.0 - smoothstep(-0.02, 0.22, sunDir.y);
          vec3 coronaTint = uSunColor * mix(vec3(1.0), vec3(1.0, 0.66, 0.34), sunLow * 0.80);
          float sunBroad = pow(max(sunCos, 1e-4), 4.5) * 0.24;
          float sunMid = pow(max(sunCos, 1e-4), 22.0) * 0.66;
          float sunCore = pow(max(sunCos, 1e-4), 120.0) * 2.15;
          float sunAbove = smoothstep(-0.10, 0.12, y) * smoothstep(-0.08, 0.05, sunDir.y);
          col += coronaTint * (sunBroad + sunMid + sunCore) * uSunStrength * sunAbove;

          // Cool silver-blue lunar reflection glow at night for water, wet bark, and leaves.
          float moonCos = max(dot(d, moonDir), 0.0);
          float moonBroad = pow(max(moonCos, 1e-4), 10.0) * 0.15;
          float moonTight = pow(max(moonCos, 1e-4), 64.0) * 0.90;
          float moonAbove = smoothstep(-0.06, 0.12, y) * smoothstep(-0.05, 0.06, moonDir.y);
          vec3 lunarTint = vec3(0.72, 0.84, 1.0);
          col += lunarTint * (moonBroad + moonTight) * uMoonStrength * moonAbove;

          // Gentle cool zenith sheen at night so wet foliage and water keep subtle nocturnal depth.
          col += vec3(0.06, 0.10, 0.18) * smoothstep(0.0, 0.85, y) * uNightFactor * (0.35 + 0.65 * uMoonStrength);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const domeMesh = new THREE.Mesh(this.domeGeometry, this.domeMaterial);
    this.envScene.add(domeMesh);
    this.scene.environmentIntensity = ENV_INTENSITY_BY_QUALITY[quality];
  }

  applyQuality(level: QualityLevel): void {
    this.quality = level;
    this.scene.environmentIntensity = ENV_INTENSITY_BY_QUALITY[level];
  }

  forceRefresh(): void {
    this.dirty = true;
  }

  handleContextRestored(): void {
    if (this.disposed) {
      return;
    }
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.scene.environment = null;
    this.pmremGenerator.dispose();
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.dirty = true;
  }

  update(
    atmosphere: SkyAtmosphereOutput,
    sunDirection: THREE.Vector3,
    groundTint: THREE.Color,
    nowMs = performance.now(),
    contextLost = false,
  ): void {
    if (this.disposed || contextLost) {
      return;
    }

    const sunDelta = Number.isNaN(this.lastSunY)
      ? 1
      : Math.abs(sunDirection.y - this.lastSunY);
    const moonDelta =
      Number.isNaN(this.lastMoonY) || Number.isNaN(this.lastMoonX)
        ? 1
        : Math.abs(atmosphere.moonDirection.y - this.lastMoonY) +
          Math.abs(atmosphere.moonDirection.x - this.lastMoonX) * 0.5;
    const horizonDelta =
      Math.abs(atmosphere.skyHorizonColor.r - this.lastHorizon.r) +
      Math.abs(atmosphere.skyHorizonColor.g - this.lastHorizon.g) +
      Math.abs(atmosphere.skyHorizonColor.b - this.lastHorizon.b);
    const topDelta =
      Math.abs(atmosphere.skyTopColor.r - this.lastTop.r) +
      Math.abs(atmosphere.skyTopColor.g - this.lastTop.g) +
      Math.abs(atmosphere.skyTopColor.b - this.lastTop.b);
    const sunColorDelta =
      Math.abs(atmosphere.sunColor.r - this.lastSunColor.r) +
      Math.abs(atmosphere.sunColor.g - this.lastSunColor.g) +
      Math.abs(atmosphere.sunColor.b - this.lastSunColor.b);

    const inGoldenBand = sunDirection.y > -0.18 && sunDirection.y < 0.26;
    const sunThreshold = inGoldenBand ? 0.032 : 0.055;
    const moonMoved = atmosphere.moonIntensity > 0.03 && moonDelta > 0.08;

    const changed =
      this.dirty ||
      sunDelta > sunThreshold ||
      moonMoved ||
      horizonDelta > 0.08 ||
      topDelta > 0.08 ||
      sunColorDelta > 0.09;

    const minInterval = MIN_REFRESH_INTERVAL_MS[this.quality];
    if (!changed || (!this.dirty && nowMs - this.lastBakeMs < minInterval)) {
      return;
    }

    const nightFactor = 1.0 - smoothstep(-0.22, 0.02, atmosphere.sunElevation);
    const goldenElev =
      smoothstep(-0.18, -0.02, sunDirection.y) *
      (1.0 - smoothstep(0.08, 0.34, sunDirection.y));
    const horizonLuma =
      atmosphere.skyHorizonColor.r * 0.3 +
      atmosphere.skyHorizonColor.g * 0.59 +
      atmosphere.skyHorizonColor.b * 0.11;
    const goldenFactor = THREE.MathUtils.clamp(
      goldenElev * THREE.MathUtils.clamp(horizonLuma * 2.2, 0.25, 1.0),
      0,
      1,
    );

    // Smooth dusk vs dawn warmth cue without phase-flip popping.
    const sunRedWarmth = THREE.MathUtils.clamp(
      (atmosphere.sunColor.r - atmosphere.sunColor.g - 0.32) * 2.4,
      0,
      1,
    );
    const duskFactor =
      atmosphere.dayPhase === 'dusk'
        ? THREE.MathUtils.lerp(0.7, 1.0, sunRedWarmth)
        : atmosphere.dayPhase === 'dawn'
          ? THREE.MathUtils.lerp(0.0, 0.3, sunRedWarmth)
          : sunRedWarmth;

    // Balanced ground bounce: rich earthy sunlit bounce by day, muted cool earth fill at night.
    const groundScale = THREE.MathUtils.lerp(
      0.22 + atmosphere.sunlightLevel * 0.50,
      0.14,
      nightFactor,
    );
    this.scratchSkyFill
      .copy(atmosphere.skyHorizonColor)
      .multiplyScalar(THREE.MathUtils.lerp(0.14, 0.10, nightFactor));
    this.scratchGround
      .copy(groundTint)
      .multiplyScalar(groundScale)
      .add(this.scratchSkyFill);

    const u = this.domeMaterial.uniforms;
    (u.uTopColor.value as THREE.Color).copy(atmosphere.skyTopColor);
    (u.uHorizonColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (u.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    (u.uGroundColor.value as THREE.Color).copy(this.scratchGround);
    (u.uSunDir.value as THREE.Vector3).copy(sunDirection).normalize();
    (u.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    u.uSunStrength.value = THREE.MathUtils.clamp(
      atmosphere.sunIntensity / 1.95,
      0,
      1.35,
    );
    (u.uMoonDir.value as THREE.Vector3)
      .copy(atmosphere.moonDirection)
      .normalize();
    u.uMoonStrength.value = THREE.MathUtils.clamp(
      atmosphere.moonIntensity / 0.40,
      0,
      1.05,
    );
    u.uGoldenFactor.value = goldenFactor;
    u.uDuskFactor.value = duskFactor;
    u.uNightFactor.value = nightFactor;

    const nextTarget = this.pmremGenerator.fromScene(this.envScene, 0.04);
    const prevTarget = this.envRenderTarget;
    this.envRenderTarget = nextTarget;
    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity = ENV_INTENSITY_BY_QUALITY[this.quality];
    prevTarget?.dispose();

    this.lastSunY = sunDirection.y;
    this.lastMoonY = atmosphere.moonDirection.y;
    this.lastMoonX = atmosphere.moonDirection.x;
    this.lastHorizon.copy(atmosphere.skyHorizonColor);
    this.lastTop.copy(atmosphere.skyTopColor);
    this.lastSunColor.copy(atmosphere.sunColor);
    this.lastBakeMs = nowMs;
    this.dirty = false;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.scene.environment = null;
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.pmremGenerator.dispose();
    this.domeGeometry.dispose();
    this.domeMaterial.dispose();
  }
}
