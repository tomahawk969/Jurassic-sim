import * as THREE from 'three';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  WeatherState,
} from '../data/types';
import type { SkyAtmosphereOutput } from './sky';
import type { TerrainSystem } from './terrain';

const SUBDIVISIONS_BY_QUALITY: Record<QualityLevel, number> = {
  low: 128,
  medium: 192,
  high: 256,
};

/**
 * Renders the single-draw-call valley lake and meandering river surface with
 * baked depth/flow attributes, dynamic seasonal water-level offset, shoreline
 * feathering, diurnal sky/sun/moon reflections, rain ripple agitation, and
 * exponential distance fog matching scene.fog.
 */
export class WaterSystem {
  readonly mesh: THREE.Mesh;

  private readonly terrain: TerrainSystem;
  private readonly material: THREE.ShaderMaterial;
  private readonly tempSunDir = new THREE.Vector3();
  private geometry: THREE.BufferGeometry;
  private currentSubdivisions: number;
  private disposed = false;

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    quality: QualityPresetConfig,
  ) {
    this.terrain = terrain;
    this.currentSubdivisions = SUBDIVISIONS_BY_QUALITY[quality.level];
    this.geometry = this.buildGeometry(this.currentSubdivisions);
    this.material = createWaterMaterial(era);

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'WaterSurface';
    this.mesh.position.y = terrain.waterLevel;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 1;
  }

  /**
   * Updates shader uniforms for simulation time, diurnal atmosphere/celestial
   * lighting, weather agitation, and seasonal water-level offset.
   */
  update(
    simTimeSeconds: number,
    atmosphere: SkyAtmosphereOutput,
    weather: WeatherState,
    waterLevelOffset: number,
    underwaterBlend = 0,
    underwaterFogColor?: THREE.Color,
    underwaterFogDensity?: number,
  ): void {
    if (this.disposed) {
      return;
    }

    this.mesh.position.y = this.terrain.waterLevel + waterLevelOffset;

    // Reconstruct solar direction opposite moon azimuth at exact sunElevation.
    const elev = THREE.MathUtils.clamp(atmosphere.sunElevation, -1, 1);
    const horizScale = Math.sqrt(Math.max(0, 1 - elev * elev));
    const oppX = -atmosphere.moonDirection.x;
    const oppZ = -atmosphere.moonDirection.z;
    const oppLen = Math.hypot(oppX, oppZ);
    if (oppLen > 1e-4) {
      this.tempSunDir.set(
        (oppX / oppLen) * horizScale,
        elev,
        (oppZ / oppLen) * horizScale,
      );
    } else {
      this.tempSunDir.set(horizScale, elev, 0);
    }

    const uniforms = this.material.uniforms;
    uniforms.uTime.value = simTimeSeconds;
    uniforms.uWaterLevelOffset.value = waterLevelOffset;
    (uniforms.uSunDirection.value as THREE.Vector3).copy(this.tempSunDir);
    (uniforms.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    uniforms.uSunIntensity.value = atmosphere.sunIntensity;
    (uniforms.uSkyTopColor.value as THREE.Color).copy(atmosphere.skyTopColor);
    (uniforms.uSkyHorizonColor.value as THREE.Color).copy(
      atmosphere.skyHorizonColor,
    );
    (uniforms.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    uniforms.uFogDensity.value = atmosphere.fogDensity;
    uniforms.uUnderwaterBlend.value = THREE.MathUtils.clamp(
      Number.isFinite(underwaterBlend) ? underwaterBlend : 0,
      0,
      1,
    );
    if (underwaterFogColor) {
      (uniforms.uUnderwaterFogColor.value as THREE.Color).copy(underwaterFogColor);
    }
    if (underwaterFogDensity !== undefined && Number.isFinite(underwaterFogDensity)) {
      uniforms.uUnderwaterFogDensity.value = underwaterFogDensity;
    }
    (uniforms.uMoonDirection.value as THREE.Vector3)
      .copy(atmosphere.moonDirection)
      .normalize();
    uniforms.uMoonIntensity.value = atmosphere.moonIntensity;
    uniforms.uRainIntensity.value = weather.rainIntensity;
    uniforms.uWindStrength.value = weather.windStrength;

    const windX = Number.isFinite(weather.windDirectionX)
      ? weather.windDirectionX
      : 0.8;
    const windZ = Number.isFinite(weather.windDirectionZ)
      ? weather.windDirectionZ
      : 0.6;
    const windLen = Math.hypot(windX, windZ);
    const windDirUniform = uniforms.uWindDirection.value as THREE.Vector2;
    if (windLen > 1e-4) {
      windDirUniform.set(windX / windLen, windZ / windLen);
    } else {
      windDirUniform.set(0.8, 0.6);
    }
  }

  /**
   * Rebuilds the water grid only when the quality preset changes subdivision count.
   */
  applyQuality(quality: QualityPresetConfig): void {
    if (this.disposed) {
      return;
    }

    const nextSubdivisions = SUBDIVISIONS_BY_QUALITY[quality.level];
    if (nextSubdivisions === this.currentSubdivisions) {
      return;
    }

    this.currentSubdivisions = nextSubdivisions;
    const oldGeometry = this.geometry;
    this.geometry = this.buildGeometry(nextSubdivisions);
    this.mesh.geometry = this.geometry;
    oldGeometry.dispose();
  }

  /**
   * Disposes water geometry and shader material.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
  }

  private buildGeometry(subdivisions: number): THREE.BufferGeometry {
    const size = this.terrain.bounds.size;
    const geometry = new THREE.PlaneGeometry(
      size,
      size,
      subdivisions,
      subdivisions,
    );
    geometry.rotateX(-Math.PI / 2);

    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const vertexCount = posAttr.count;
    const depthArray = new Float32Array(vertexCount);
    const flowArray = new Float32Array(vertexCount * 2);
    const flowTemp = new THREE.Vector2();

    for (let i = 0; i < vertexCount; i += 1) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);

      // Bake signed depth relative to baseline terrain.waterLevel so
      // uWaterLevelOffset shifts shorelines accurately without geometry rebuilds.
      depthArray[i] = this.terrain.waterLevel - this.terrain.getHeightAt(x, z);

      this.terrain.getRiverFlowAt(x, z, flowTemp);
      flowArray[i * 2] = flowTemp.x;
      flowArray[i * 2 + 1] = flowTemp.y;
    }

    geometry.setAttribute('aDepth', new THREE.BufferAttribute(depthArray, 1));
    geometry.setAttribute('aFlow', new THREE.BufferAttribute(flowArray, 2));
    return geometry;
  }
}

function createWaterMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uWaterLevelOffset: { value: 0 },
      uSunDirection: { value: new THREE.Vector3(0.5, 0.65, 0.5).normalize() },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunIntensity: { value: 1.5 },
      uSkyTopColor: { value: new THREE.Color(era.atmosphere.skyTopColor) },
      uSkyHorizonColor: {
        value: new THREE.Color(era.atmosphere.skyHorizonColor),
      },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
      uUnderwaterBlend: { value: 0 },
      uUnderwaterFogColor: { value: new THREE.Color('#0d3b3e') },
      uUnderwaterFogDensity: { value: 0.048 },
      uMoonDirection: {
        value: new THREE.Vector3(-0.5, 0.65, -0.5).normalize(),
      },
      uMoonIntensity: { value: 0 },
      uRainIntensity: { value: 0 },
      uWindStrength: { value: 0.5 },
      uWindDirection: { value: new THREE.Vector2(0.8, 0.6) },
    },
    vertexShader: /* glsl */ `
      attribute float aDepth;
      attribute vec2 aFlow;

      uniform float uTime;
      uniform float uWaterLevelOffset;

      varying float vDepth;
      varying vec2 vFlow;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      void main() {
        vDepth = aDepth + uWaterLevelOffset;
        vFlow = aFlow;

        vec4 worldPos = modelMatrix * vec4(position, 1.0);

        // Subtle vertex swell damped near shorelines and narrow fast river channels
        // so edges never detach from banks.
        float depthMask = smoothstep(0.05, 0.9, max(vDepth, 0.0));
        float riverDamp = 1.0 - 0.55 * smoothstep(0.2, 0.8, length(aFlow));
        float waveA = sin(worldPos.x * 0.42 + uTime * 1.15) * cos(worldPos.z * 0.36 - uTime * 0.85);
        float waveB = sin((worldPos.x + worldPos.z) * 0.25 - uTime * 0.95);
        worldPos.y += (waveA * 0.025 + waveB * 0.015) * depthMask * riverDamp;

        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyTopColor;
      uniform vec3 uSkyHorizonColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uUnderwaterBlend;
      uniform vec3 uUnderwaterFogColor;
      uniform float uUnderwaterFogDensity;
      uniform vec3 uMoonDirection;
      uniform float uMoonIntensity;
      uniform float uRainIntensity;
      uniform float uWindStrength;
      uniform vec2 uWindDirection;

      varying float vDepth;
      varying vec2 vFlow;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      const float WATER_PI = 3.14159265;
      const float FLOW_TILE_SIZE = 5.5;

      // Fixed rotation matrices (+37 deg, -53 deg) and exact transposes for gradient pull-back.
      const mat2 ROT_P37 = mat2(0.79863551, 0.60181502, -0.60181502, 0.79863551);
      const mat2 ROT_P37_T = mat2(0.79863551, -0.60181502, 0.60181502, 0.79863551);
      const mat2 ROT_M53 = mat2(0.60181502, -0.79863551, 0.79863551, 0.60181502);
      const mat2 ROT_M53_T = mat2(0.60181502, 0.79863551, -0.79863551, 0.60181502);

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      vec2 hash22(vec2 p) {
        return vec2(hash21(p), hash21(p + vec2(37.17, 73.91)));
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      // Analytical gradient (d/dx, d/dy) of quintic value noise so surface normals stay C1-smooth.
      vec2 valueNoiseGrad(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 f2 = f * f;
        vec2 u = f2 * f * (f * (f * 6.0 - 15.0) + 10.0);
        vec2 du = 30.0 * f2 * (f * (f - 2.0) + 1.0);

        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));

        float k1 = b - a;
        float k2 = c - a;
        float k3 = a - b - c + d;

        return vec2(
          (k1 + k3 * u.y) * du.x,
          (k2 + k3 * u.x) * du.y
        );
      }

      // Analytical radial gradient of one concentric raindrop ring layer.
      vec2 rainRingGrad(vec2 p, float scale, float timeRate, float freq, float time) {
        vec2 cell = fract(p) - 0.5;
        vec2 id = floor(p);
        float t = fract(time * timeRate + hash21(id));
        float d = length(cell);
        float edgeMask = smoothstep(0.0, 0.07, d) * (1.0 - smoothstep(0.24, 0.44, d));
        if (edgeMask <= 0.001) {
          return vec2(0.0);
        }
        float lifeMask = smoothstep(0.0, 0.12, t) * (1.0 - t);
        float phase = (d - t * 0.45) * freq;
        float env = exp(-d * 9.5) * lifeMask * edgeMask;
        float dRingDd = (freq * cos(phase) - 9.5 * sin(phase)) * env;
        vec2 radialDir = cell / max(d, 1e-4);
        return radialDir * (dRingDd * scale);
      }

      // Subtle concentric raindrop ripple interference gradient when raining.
      vec2 rainRippleGrad(vec2 xz, float time) {
        vec2 gA = rainRingGrad(xz * 0.55, 0.55, 1.38, 24.0, time);
        vec2 gB = ROT_P37_T * rainRingGrad(ROT_P37 * xz * 0.78 + vec2(0.37, 0.61), 0.78, 1.64, 22.0, time);
        return (gA + gB) * 0.5;
      }

      // Anisotropic flow-aligned ripple gradient inside one local tile cell,
      // combining 3 rotated non-harmonic dual-phase advected octaves and pulling
      // each octave's gradient back into flow-basis coordinates (dH/dalong, dH/dacross).
      vec2 riverCellGrad(
        vec2 rel,
        vec2 cellId,
        vec2 flowDir,
        vec2 flowPerp,
        float adv0,
        float adv1,
        float w0,
        float w1,
        float detailFade
      ) {
        float along = dot(rel, flowDir);
        float across = dot(rel, flowPerp);
        vec2 cellSeed = hash22(cellId) * 47.0;

        // Subtle downstream elongation without creating parallel horizontal stripes.
        vec2 aniso = vec2(0.85, 1.35);
        vec2 base0 = vec2(along - adv0, across) * aniso;
        vec2 base1 = vec2(along - adv1, across) * aniso;

        // Octave 0 (0 deg, scale 0.31): broad advected current swells.
        vec2 p0 = base0 * 0.31 + cellSeed;
        vec2 p1 = base1 * 0.31 + cellSeed + vec2(17.3, 9.1);
        vec2 g0 = (valueNoiseGrad(p0) * w0 + valueNoiseGrad(p1) * w1) * 0.31;

        // Octave 1 (+37 deg, scale 0.67): mid-scale cross-chop pulled back via ROT_P37_T.
        vec2 q0 = (ROT_P37 * base0) * 0.67 + cellSeed + vec2(5.4, -8.2);
        vec2 q1 = (ROT_P37 * base1) * 0.67 + cellSeed + vec2(22.7, 0.9);
        vec2 g1 = (ROT_P37_T * (valueNoiseGrad(q0) * w0 + valueNoiseGrad(q1) * w1)) * 0.67;

        // Octave 2 (-53 deg, scale 1.43 * detailFade): fine wavelets pulled back via ROT_M53_T.
        vec2 r0 = (ROT_M53 * base0) * 1.43 + cellSeed + vec2(-11.7, 4.9);
        vec2 r1 = (ROT_M53 * base1) * 1.43 + cellSeed + vec2(5.6, 14.0);
        vec2 g2 = (ROT_M53_T * (valueNoiseGrad(r0) * w0 + valueNoiseGrad(r1) * w1)) * (1.43 * detailFade);

        return (g0 * 0.92 + g1 * 0.46 + g2 * 0.20) * aniso;
      }

      // Coherent directional river ripple gradient using variance-preserving 2x2 local tiles
      // so curved river meanders never suffer world-origin rotation shear.
      vec2 riverRippleGrad(
        vec2 xz,
        vec2 flowDir,
        vec2 flowPerp,
        float flowSpeed,
        float time,
        float detailFade
      ) {
        float phase0 = fract(time * 0.24);
        float phase1 = fract(time * 0.24 + 0.5);
        float w0 = sin(WATER_PI * phase0);
        float w1 = sin(WATER_PI * phase1);
        float adv0 = flowSpeed * 5.2 * phase0;
        float adv1 = flowSpeed * 5.2 * phase1;

        vec2 g = xz / FLOW_TILE_SIZE;
        vec2 i0 = floor(g);
        vec2 f = fract(g);
        vec2 u = f * f * (3.0 - 2.0 * f);

        float w00 = (1.0 - u.x) * (1.0 - u.y);
        float w10 = u.x * (1.0 - u.y);
        float w01 = (1.0 - u.x) * u.y;
        float w11 = u.x * u.y;
        float tileNorm = inversesqrt(w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11);

        vec2 gradBasis =
          riverCellGrad((f - vec2(0.0, 0.0)) * FLOW_TILE_SIZE, i0 + vec2(0.0, 0.0), flowDir, flowPerp, adv0, adv1, w0, w1, detailFade) * w00 +
          riverCellGrad((f - vec2(1.0, 0.0)) * FLOW_TILE_SIZE, i0 + vec2(1.0, 0.0), flowDir, flowPerp, adv0, adv1, w0, w1, detailFade) * w10 +
          riverCellGrad((f - vec2(0.0, 1.0)) * FLOW_TILE_SIZE, i0 + vec2(0.0, 1.0), flowDir, flowPerp, adv0, adv1, w0, w1, detailFade) * w01 +
          riverCellGrad((f - vec2(1.0, 1.0)) * FLOW_TILE_SIZE, i0 + vec2(1.0, 1.0), flowDir, flowPerp, adv0, adv1, w0, w1, detailFade) * w11;

        gradBasis *= tileNorm * 0.82;
        return flowDir * gradBasis.x + flowPerp * gradBasis.y;
      }

      // Calm wind-driven lake ripple gradient combining 3 rotated, non-harmonic
      // dual-phase advected octaves (0 deg, +37 deg, -53 deg) pulled back to world XZ
      // via exact transpose matrices so lighting stays physically consistent and stripe-free.
      vec2 lakeRippleGrad(
        vec2 xz,
        vec2 flow,
        vec2 windDir,
        float windStrength,
        float time,
        float detailFade
      ) {
        float windRate = 0.36 + 0.28 * clamp(windStrength, 0.0, 2.0);
        float flowMag = length(flow);
        vec2 gentleFlow = flow * (min(flowMag, 0.30) / max(flowMag, 1e-4));
        vec2 drift = (windDir * windRate + gentleFlow * 0.95) * 2.2;

        // Staggered dual-phase cycles prevent synchronized cross-fade pulsing.
        float p0a = fract(time * 0.14);
        float p1a = fract(time * 0.14 + 0.5);
        float w0a = sin(WATER_PI * p0a);
        float w1a = sin(WATER_PI * p1a);

        float p0b = fract(time * 0.17 + 0.33);
        float p1b = fract(time * 0.17 + 0.83);
        float w0b = sin(WATER_PI * p0b);
        float w1b = sin(WATER_PI * p1b);

        float p0c = fract(time * 0.21 + 0.67);
        float p1c = fract(time * 0.21 + 0.17);
        float w0c = sin(WATER_PI * p0c);
        float w1c = sin(WATER_PI * p1c);

        // Octave 0 (0 deg, scale 0.31): broad non-periodic wind swell.
        vec2 a0 = (xz - drift * p0a) * 0.31;
        vec2 a1 = (xz - drift * p1a) * 0.31 + vec2(17.3, 9.1);
        vec2 g0 = (valueNoiseGrad(a0) * w0a + valueNoiseGrad(a1) * w1a) * 0.31;

        // Octave 1 (+37 deg, scale 0.67): mid-scale cross-ripples pulled back via ROT_P37_T.
        vec2 b0 = (ROT_P37 * (xz - drift * p0b)) * 0.67 + vec2(5.4, -8.2);
        vec2 b1 = (ROT_P37 * (xz - drift * p1b)) * 0.67 + vec2(22.7, 0.9);
        vec2 g1 = (ROT_P37_T * (valueNoiseGrad(b0) * w0b + valueNoiseGrad(b1) * w1b)) * 0.67;

        // Octave 2 (-53 deg, scale 1.43 * detailFade): fine surface wavelets pulled back via ROT_M53_T.
        vec2 c0 = (ROT_M53 * (xz - drift * p0c)) * 1.43 + vec2(-11.7, 4.9);
        vec2 c1 = (ROT_M53 * (xz - drift * p1c)) * 1.43 + vec2(5.6, 14.0);
        vec2 g2 = (ROT_M53_T * (valueNoiseGrad(c0) * w0c + valueNoiseGrad(c1) * w1c)) * (1.43 * detailFade);

        return g0 * 0.96 + g1 * 0.54 + g2 * 0.23;
      }

      // Flow-aligned rapids whitewater sample inside one local tile cell.
      float rapidsStreakCell(
        vec2 rel,
        vec2 cellId,
        vec2 flowDir,
        vec2 flowPerp,
        float adv0,
        float adv1,
        float w0,
        float w1
      ) {
        float along = dot(rel, flowDir);
        float across = dot(rel, flowPerp);
        vec2 cellSeed = hash22(cellId) * 39.0;

        vec2 rp0 = vec2(along * 0.42 - adv0, across * 2.2) + cellSeed;
        vec2 rp1 = vec2(along * 0.42 - adv1 + 9.4, across * 2.2 + 4.7) + cellSeed;
        float streakA = (valueNoise(rp0) - 0.5) * w0 + (valueNoise(rp1) - 0.5) * w1;

        vec2 rq0 = vec2(along * 0.78 - adv0 * 1.25 + 3.2, across * 3.8) + cellSeed;
        vec2 rq1 = vec2(along * 0.78 - adv1 * 1.25 + 12.6, across * 3.8 + 7.1) + cellSeed;
        float streakB = (valueNoise(rq0) - 0.5) * w0 + (valueNoise(rq1) - 0.5) * w1;

        return streakA * 0.6 + streakB * 0.4;
      }

      // Dual-layer sunlit caustic web advected with dual-phase flow so long runs never stretch.
      float causticLayer(vec2 p) {
        float a = valueNoise(p);
        float b = valueNoise(p * 1.63 + vec2(5.7, -3.9));
        float ridge = 1.0 - abs((a * 0.6 + b * 0.4) * 2.0 - 1.0);
        return pow(clamp(ridge, 0.0, 1.0), 4.0);
      }

      float causticPattern(vec2 xz, vec2 flow, float flowSpeed, float time) {
        float riverFactor = smoothstep(0.15, 0.55, flowSpeed);
        vec2 flowOffset = flow * mix(1.35, 2.35, riverFactor);
        float phase0 = fract(time * 0.14);
        float phase1 = fract(time * 0.14 + 0.5);
        float phaseBlend = abs(phase0 * 2.0 - 1.0);

        float driftScale = 1.0 - 0.65 * riverFactor;
        vec2 driftA = vec2(time * 0.34, -time * 0.27) * driftScale;
        vec2 driftB = vec2(-time * 0.28, time * 0.31) * driftScale;

        vec2 p0 = xz * 1.35 - flowOffset * phase0 + driftA;
        vec2 p1 = xz * 1.35 - flowOffset * phase1 + driftA + vec2(11.3, 6.7);
        float cA = mix(causticLayer(p0), causticLayer(p1), phaseBlend);

        vec2 q0 = xz * 2.15 - flowOffset * phase0 * 0.75 + driftB + vec2(3.1, 8.9);
        vec2 q1 = xz * 2.15 - flowOffset * phase1 * 0.75 + driftB + vec2(14.8, 2.4);
        float cB = mix(causticLayer(q0), causticLayer(q1), phaseBlend);

        return clamp(cA * 0.65 + cB * 0.65, 0.0, 1.2);
      }

      void main() {
        // Perturb shoreline threshold with low-frequency organic world noise so water
        // hugs riverbanks and coves seamlessly with zero polygonal sawtooth stair-stepping.
        float shoreEdgeNoise =
          valueNoise(vWorldPos.xz * 0.42 + vec2(3.7, -6.1)) * 0.65 +
          valueNoise(vWorldPos.xz * 1.05 - vec2(8.3, 2.9)) * 0.35;
        float organicDepth = vDepth + (shoreEdgeNoise - 0.5) * 0.16;

        // Discard dry land pixels cleanly to prevent z-fighting on terrain slopes.
        if (organicDepth <= -0.15) {
          discard;
        }

        float waterDepth = max(vDepth, 0.0);
        float flowSpeed = length(vFlow);
        vec2 flowDir = vFlow / max(flowSpeed, 1e-4);
        vec2 flowPerp = vec2(-flowDir.y, flowDir.x);

        // Smooth C1 transition from calm lake (flowSpeed <= 0.21) to coherent river current.
        float riverBlend = smoothstep(0.21, 0.62, flowSpeed);
        float detailFade = 1.0 - 0.42 * smoothstep(65.0, 185.0, max(0.0, vFogDepth));

        vec2 lakeGrad = vec2(0.0);
        if (riverBlend < 0.999) {
          lakeGrad = lakeRippleGrad(
            vWorldPos.xz,
            vFlow,
            uWindDirection,
            uWindStrength,
            uTime,
            detailFade
          );
        }

        vec2 riverGrad = vec2(0.0);
        if (riverBlend > 0.001) {
          riverGrad = riverRippleGrad(
            vWorldPos.xz,
            flowDir,
            flowPerp,
            flowSpeed,
            uTime,
            detailFade
          );
        }

        // Equal-power gradient blend keeps ripple contrast consistent across the river mouth
        // with zero finite-difference discontinuities or dead-flat transition seams.
        float lw = 1.0 - riverBlend;
        float rw = riverBlend;
        float blendNorm = inversesqrt(lw * lw + rw * rw);
        vec2 rippleGrad = (lakeGrad * lw + riverGrad * rw) * blendNorm;

        if (uRainIntensity > 0.01) {
          rippleGrad += rainRippleGrad(vWorldPos.xz, uTime) * (uRainIntensity * 0.075);
        }

        float bumpBase = mix(0.072, 0.095, smoothstep(0.21, 0.95, flowSpeed));
        float bumpStrength = bumpBase * (1.0 + clamp(uWindStrength, 0.0, 2.0) * 0.16 + uRainIntensity * 0.22);
        vec3 N = normalize(vec3(-rippleGrad.x * bumpStrength, 1.0, -rippleGrad.y * bumpStrength));

        // Beer-Lambert depth-graded water palette across 0-18m bathymetry:
        // crystal-clear turquoise-olive shallows (0-2.5m) -> rich emerald-teal mid-water (4-10m)
        // -> deep abyssal blue-green lagoon & thalweg (12-18m).
        vec3 shallowColor = vec3(0.16, 0.31, 0.23);
        vec3 midColor = vec3(0.042, 0.195, 0.185);
        vec3 deepColor = vec3(0.014, 0.088, 0.112);
        vec3 abyssColor = vec3(0.006, 0.044, 0.068);

        float ambientScale = clamp(0.16 + uSunIntensity * 0.42 + uMoonIntensity * 0.35, 0.16, 1.0);
        vec3 L = normalize(uSunDirection);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float sunStrength = clamp(uSunIntensity / 2.1, 0.0, 1.15);
        float moonStrength = clamp(uMoonIntensity / 0.4, 0.0, 1.2);
        vec3 Lm = normalize(uMoonDirection);

        // Subtle broken shoreline foam advected cleanly via dual-phase flow + breeze.
        float shoreBand = smoothstep(-0.05, 0.05, organicDepth) * (1.0 - smoothstep(0.06, 0.34, organicDepth));
        float foam = 0.0;
        if (shoreBand > 0.002) {
          float fPhase0 = fract(uTime * 0.18);
          float fPhase1 = fract(uTime * 0.18 + 0.5);
          float fBlend = abs(fPhase0 * 2.0 - 1.0);
          vec2 foamAdv = vFlow * 2.4 + uWindDirection * 0.35;
          float foamN0 = valueNoise(vWorldPos.xz * 1.8 - foamAdv * fPhase0);
          float foamN1 = valueNoise(vWorldPos.xz * 1.8 - foamAdv * fPhase1 + vec2(13.7, 5.9));
          float foamNoise = mix(foamN0, foamN1, fBlend);
          foam = shoreBand * smoothstep(0.42, 0.78, foamNoise) * (0.28 + 0.22 * clamp(flowSpeed, 0.0, 1.0));
        }

        // Flow-aligned river rapids whitewater streaks restricted to true riffles & headwaters.
        float shallowRiffle = 1.0 - smoothstep(1.2, 3.6, waterDepth);
        float rapidsMask = smoothstep(0.55, 1.05, flowSpeed) * smoothstep(0.04, 0.22, waterDepth) * (0.22 + 0.78 * shallowRiffle);
        float rapidsFoam = 0.0;
        if (rapidsMask > 0.004) {
          float rPhase0 = fract(uTime * 0.32);
          float rPhase1 = fract(uTime * 0.32 + 0.5);
          float rw0 = sin(WATER_PI * rPhase0);
          float rw1 = sin(WATER_PI * rPhase1);
          float rAdv0 = flowSpeed * 5.2 * rPhase0;
          float rAdv1 = flowSpeed * 5.2 * rPhase1;

          vec2 rg = vWorldPos.xz / FLOW_TILE_SIZE;
          vec2 ri0 = floor(rg);
          vec2 rf = fract(rg);
          vec2 ru = rf * rf * (3.0 - 2.0 * rf);

          float k00 = (1.0 - ru.x) * (1.0 - ru.y);
          float k10 = ru.x * (1.0 - ru.y);
          float k01 = (1.0 - ru.x) * ru.y;
          float k11 = ru.x * ru.y;
          float rNorm = inversesqrt(k00 * k00 + k10 * k10 + k01 * k01 + k11 * k11);

          float streakCentered =
            rapidsStreakCell((rf - vec2(0.0, 0.0)) * FLOW_TILE_SIZE, ri0 + vec2(0.0, 0.0), flowDir, flowPerp, rAdv0, rAdv1, rw0, rw1) * k00 +
            rapidsStreakCell((rf - vec2(1.0, 0.0)) * FLOW_TILE_SIZE, ri0 + vec2(1.0, 0.0), flowDir, flowPerp, rAdv0, rAdv1, rw0, rw1) * k10 +
            rapidsStreakCell((rf - vec2(0.0, 1.0)) * FLOW_TILE_SIZE, ri0 + vec2(0.0, 1.0), flowDir, flowPerp, rAdv0, rAdv1, rw0, rw1) * k01 +
            rapidsStreakCell((rf - vec2(1.0, 1.0)) * FLOW_TILE_SIZE, ri0 + vec2(1.0, 1.0), flowDir, flowPerp, rAdv0, rAdv1, rw0, rw1) * k11;

          float streakVal = 0.5 + streakCentered * rNorm;
          float streak = smoothstep(0.54, 0.86, streakVal);
          rapidsFoam = rapidsMask * streak * 0.34;
        }

        float totalFoam = clamp(foam + rapidsFoam, 0.0, 0.88);
        vec3 foamColor = mix(uSkyHorizonColor, vec3(0.88, 0.90, 0.86) * ambientScale, 0.65);
        float shoreAlpha = smoothstep(-0.08, 0.32, organicDepth);

        vec3 surfaceColor;
        float alpha;

        if (gl_FrontFacing) {
          // --- ABOVE-WATER VIEW ---
          float ndotv = clamp(dot(N, V), 0.0, 1.0);
          // Beer-Lambert optical path length tuned for 0-18m bathymetry:
          // crystal-clear in shallows (0-2.5m), emerald/teal across 4-10m, abyssal blue-green at 12-18m.
          float opticalDepth = waterDepth * mix(1.38, 1.0, ndotv);
          vec3 spectralTrans = exp(-vec3(0.32, 0.14, 0.16) * opticalDepth);
          float absorbFactor = 1.0 - exp(-0.22 * opticalDepth);

          // Subtle low-frequency world-space noise breaks up bathymetric contour bands.
          float depthColorNoise =
            (valueNoise(vWorldPos.xz * 0.095 + vec2(4.1, -7.3)) - 0.5) * 1.15 +
            (valueNoise(ROT_P37 * vWorldPos.xz * 0.23 - vec2(2.7, 5.9)) - 0.5) * 0.45;
          float colorDepth = max(waterDepth + depthColorNoise * smoothstep(0.15, 1.4, waterDepth), 0.0);

          float midBlend = smoothstep(0.4, 4.2, colorDepth);
          float deepBlend = smoothstep(3.0, 9.8, colorDepth);
          float abyssBlend = smoothstep(7.5, 15.5, colorDepth);
          vec3 baseWater = mix(shallowColor, midColor, midBlend);
          baseWater = mix(baseWater, deepColor, deepBlend);
          baseWater = mix(baseWater, abyssColor, abyssBlend);
          baseWater *= mix(vec3(0.84, 0.96, 1.0), vec3(1.12, 1.06, 0.94), spectralTrans.r);
          baseWater *= ambientScale;

          // Sunlit subsurface scattering & soft dual-layer caustics across 0.1-4.0m shallows.
          float shallowScatter = (1.0 - smoothstep(0.3, 4.2, waterDepth)) * max(L.y, 0.0) * sunStrength;
          baseWater += vec3(0.044, 0.072, 0.042) * shallowScatter;

          float causticDepth = smoothstep(0.08, 0.35, waterDepth) * (1.0 - smoothstep(1.8, 4.0, waterDepth));
          float causticSun = smoothstep(0.0, 0.04, L.y) * pow(max(L.y, 1e-4), 0.75);
          float causticMask = causticDepth * causticSun * sunStrength;
          float causticBoost = 0.0;
          if (causticMask > 0.005) {
            float caustics = causticPattern(vWorldPos.xz, vFlow, flowSpeed, uTime);
            vec3 causticTint = mix(vec3(0.22, 0.31, 0.20), uSunColor * 0.38, 0.62);
            baseWater += causticTint * caustics * causticMask * 0.42;
            causticBoost = caustics * causticMask;
          }

          // Schlick Fresnel sky reflection (reflects dawn/day/dusk/night sky seamlessly).
          float fresnel = 0.03 + 0.92 * pow(1.0 - ndotv, 4.5);
          fresnel *= smoothstep(-0.04, 0.38, vDepth);

          vec3 R = reflect(-V, N);
          float skyElev = clamp(R.y, 0.0, 1.0);
          vec3 skyReflect = mix(uSkyHorizonColor, uSkyTopColor, pow(max(skyElev, 1e-4), 0.6));
          surfaceColor = mix(baseWater, skyReflect, fresnel * 0.74);

          // Solar specular glint across ripples (softened at steep overhead angles and during rain).
          float specMask = smoothstep(-0.02, 0.25, vDepth);
          if (sunStrength > 0.005 && L.y > -0.05) {
            vec3 H = normalize(L + V);
            float ndoth = max(dot(N, H), 0.0);
            float glanceWeight = mix(0.42, 1.0, smoothstep(0.08, 0.55, 1.0 - ndotv));
            float rainSpecDamp = 1.0 - clamp(uRainIntensity, 0.0, 1.0) * 0.35;
            float specTight = pow(ndoth, 260.0) * 0.78 * glanceWeight * rainSpecDamp;
            float specBroad = pow(ndoth, 36.0) * 0.10 * glanceWeight;
            surfaceColor += uSunColor * (specTight + specBroad) * specMask * sunStrength;
          }

          // Cool silvery lunar specular glint across night ripples.
          if (moonStrength > 0.005 && Lm.y > -0.04) {
            vec3 Hm = normalize(Lm + V);
            float ndothm = max(dot(N, Hm), 0.0);
            float moonTight = pow(ndothm, 180.0) * 0.95;
            float moonBroad = pow(ndothm, 24.0) * 0.11;
            vec3 moonSpecColor = vec3(0.74, 0.85, 1.0);
            surfaceColor += moonSpecColor * (moonTight + moonBroad) * specMask * moonStrength;
          }

          surfaceColor = mix(surfaceColor, foamColor, totalFoam);

          // Depth-graded translucency: crystal-clear in shallows (0-2.5m), emerald-teal in
          // mid-depths (4-10m), and rich deep blue-green across 12-18m lagoon depths.
          float waterBodyAlpha = mix(0.14, 0.94, absorbFactor);
          alpha = clamp(
            shoreAlpha * clamp(waterBodyAlpha + fresnel * 0.42, 0.0, 0.95) +
              totalFoam * 0.28 +
              causticBoost * 0.035,
            0.0,
            0.96
          );

          // Exponential distance fog matching scene.fog (FogExp2).
          float dist = max(0.0, vFogDepth);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          surfaceColor = mix(surfaceColor, uFogColor, clamp(fogFactor, 0.0, 1.0));
        } else {
          // --- UNDERWATER UPWARD VIEW (Snell's window + Total Internal Reflection) ---
          const float WATER_IOR = 1.333;
          vec3 Nunder = -N;
          float cosTheta = clamp(dot(Nunder, V), 0.0, 1.0);

          // Critical angle of total internal reflection (~48.6 deg -> sin^2(theta_t) >= 1.0).
          float sin2T = WATER_IOR * WATER_IOR * (1.0 - cosTheta * cosTheta);
          float snellWindow = 1.0 - smoothstep(0.84, 1.04, sin2T);
          float snellRim = smoothstep(0.68, 0.94, sin2T) * (1.0 - smoothstep(0.94, 1.18, sin2T));

          // Exact NaN-free upward refracted sky ray through animated ripples.
          float cosT = sqrt(max(1.0 - min(sin2T, 1.0), 0.0));
          vec3 refrDir = normalize(WATER_IOR * (-V) + (WATER_IOR * cosTheta - cosT) * Nunder);
          vec3 refrSky = mix(uSkyHorizonColor, uSkyTopColor, pow(max(clamp(refrDir.y, 0.0, 1.0), 1e-4), 0.55));
          vec3 snellColor = mix(refrSky, refrSky * vec3(0.76, 0.96, 0.94), 0.34);

          // Backlit sunlight & moonlight shimmering down through Snell's window ripples.
          if (sunStrength > 0.005 && L.y > -0.05) {
            float sunAlign = max(dot(refrDir, L), 0.0);
            float sunCore = pow(sunAlign, 96.0) * 1.15;
            float sunHalo = pow(sunAlign, 10.0) * 0.26;
            snellColor += uSunColor * (sunCore + sunHalo) * sunStrength;
          }
          if (moonStrength > 0.005 && Lm.y > -0.04) {
            float moonAlign = max(dot(refrDir, Lm), 0.0);
            vec3 moonCol = vec3(0.72, 0.86, 1.0);
            snellColor += moonCol * (pow(moonAlign, 64.0) * 0.72 + pow(moonAlign, 10.0) * 0.16) * moonStrength;
          }

          // Outside Snell's window: shimmering silvery-teal Total Internal Reflection ceiling.
          vec3 Runder = reflect(-V, Nunder);
          vec3 underLightDir = normalize(vec3(L.x, -max(abs(L.y), 0.25), L.z));
          float rippleShade = 0.76 + 0.24 * clamp(dot(Nunder, underLightDir), 0.0, 1.0);
          vec3 tirColor = mix(deepColor * 1.25, midColor * 1.18, smoothstep(-0.85, -0.08, Runder.y)) * ambientScale * rippleShade;
          tirColor += mix(uSkyHorizonColor, vec3(0.10, 0.28, 0.28), 0.62) * (0.20 * ambientScale);

          // Underside sun-glint ripples along the TIR surface.
          if (sunStrength > 0.005 && L.y > 0.0) {
            vec3 Hunder = normalize(underLightDir + V);
            float underSpec = pow(max(dot(Nunder, Hunder), 0.0), 42.0) * 0.24 * sunStrength;
            tirColor += mix(vec3(0.45, 0.82, 0.78), uSunColor, 0.5) * underSpec;
          }

          surfaceColor = mix(tirColor, snellColor, snellWindow);
          surfaceColor += mix(uSkyHorizonColor, vec3(0.56, 0.86, 0.84), 0.45) *
            snellRim * (0.28 * ambientScale + 0.18 * sunStrength);
          surfaceColor = mix(surfaceColor, foamColor * 0.82, totalFoam * 0.55);

          // Blend distant underside ceiling smoothly into scene's underwater aqua fog.
          float dist = max(0.0, vFogDepth);
          float baseUnderDensity = max(uFogDensity * 2.2, 0.024);
          float underFogDensity = mix(baseUnderDensity, uUnderwaterFogDensity, uUnderwaterBlend);
          float underFogFactor = 1.0 - exp(-underFogDensity * underFogDensity * dist * dist);
          vec3 fallbackMurk = mix(vec3(0.025, 0.115, 0.125) * ambientScale, uFogColor, 0.22);
          vec3 underMurkColor = mix(fallbackMurk, uUnderwaterFogColor, uUnderwaterBlend);
          surfaceColor = mix(surfaceColor, underMurkColor, clamp(underFogFactor, 0.0, 1.0));

          alpha = clamp(
            mix(
              shoreAlpha * mix(0.84, 0.52, snellWindow) + totalFoam * 0.22,
              shoreAlpha * mix(0.96, 0.62, snellWindow) + totalFoam * 0.18,
              clamp(underFogFactor * 0.75, 0.0, 1.0)
            ),
            0.0,
            0.98
          );
        }

        gl_FragColor = vec4(surfaceColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
