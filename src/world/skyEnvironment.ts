import * as THREE from 'three';
import type { QualityLevel } from '../data/types';
import type { SkyAtmosphereOutput } from './sky';

const ENV_INTENSITY_BY_QUALITY: Record<QualityLevel, number> = {
  low: 0.34,
  medium: 0.48,
  high: 0.62,
};

const MIN_REFRESH_INTERVAL_MS: Record<QualityLevel, number> = {
  low: 5500,
  medium: 2400,
  high: 1600,
};

/**
 * Generates a throttled PMREM procedural sky cubemap and assigns it to
 * `scene.environment`, giving wet terrain, water edges, rock outcrops, and
 * PBR dinosaur skins realistic time-of-day sky reflections without per-frame stalls.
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
  private readonly lastHorizon = new THREE.Color();
  private readonly lastSunColor = new THREE.Color();
  private readonly lastTop = new THREE.Color();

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
    this.domeGeometry = new THREE.SphereGeometry(1, 20, 12);
    this.domeMaterial = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#3c6878') },
        uHorizonColor: { value: new THREE.Color('#9ebaa8') },
        uGroundColor: { value: new THREE.Color('#3c4435') },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.4).normalize() },
        uSunColor: { value: new THREE.Color('#ffe9c2') },
        uSunStrength: { value: 1.0 },
        uMoonDir: { value: new THREE.Vector3(-0.4, 0.5, -0.4).normalize() },
        uMoonStrength: { value: 0.0 },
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
        uniform vec3 uGroundColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunStrength;
        uniform vec3 uMoonDir;
        uniform float uMoonStrength;

        varying vec3 vDir;

        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          vec3 col;
          if (y >= 0.0) {
            col = mix(uHorizonColor, uTopColor, pow(clamp(y, 0.0, 1.0), 0.55));
          } else {
            col = mix(uHorizonColor * 0.72, uGroundColor, smoothstep(0.0, -0.55, y));
          }

          float sunCos = max(dot(d, normalize(uSunDir)), 0.0);
          float sunGlow = (pow(sunCos, 6.0) * 0.35 + pow(sunCos, 42.0) * 1.15) * uSunStrength;
          col += uSunColor * sunGlow * smoothstep(-0.08, 0.12, y);

          float moonCos = max(dot(d, normalize(uMoonDir)), 0.0);
          float moonGlow = pow(moonCos, 24.0) * 0.42 * uMoonStrength;
          col += vec3(0.68, 0.78, 0.96) * moonGlow * smoothstep(-0.05, 0.12, y);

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

    const changed =
      this.dirty ||
      sunDelta > 0.055 ||
      horizonDelta > 0.08 ||
      topDelta > 0.08 ||
      sunColorDelta > 0.09;

    const minInterval = MIN_REFRESH_INTERVAL_MS[this.quality];
    if (!changed || (!this.dirty && nowMs - this.lastBakeMs < minInterval)) {
      return;
    }

    const u = this.domeMaterial.uniforms;
    (u.uTopColor.value as THREE.Color).copy(atmosphere.skyTopColor);
    (u.uHorizonColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (u.uGroundColor.value as THREE.Color)
      .copy(groundTint)
      .multiplyScalar(0.32 + atmosphere.sunlightLevel * 0.55);
    (u.uSunDir.value as THREE.Vector3).copy(sunDirection).normalize();
    (u.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    u.uSunStrength.value = THREE.MathUtils.clamp(atmosphere.sunIntensity / 1.9, 0, 1.3);
    (u.uMoonDir.value as THREE.Vector3).copy(atmosphere.moonDirection).normalize();
    u.uMoonStrength.value = THREE.MathUtils.clamp(atmosphere.moonIntensity / 0.42, 0, 1.0);

    const nextTarget = this.pmremGenerator.fromScene(this.envScene, 0.04);
    const prevTarget = this.envRenderTarget;
    this.envRenderTarget = nextTarget;
    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity = ENV_INTENSITY_BY_QUALITY[this.quality];
    prevTarget?.dispose();

    this.lastSunY = sunDirection.y;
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
