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
  low: 72,
  medium: 112,
  high: 144,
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
    (uniforms.uMoonDirection.value as THREE.Vector3)
      .copy(atmosphere.moonDirection)
      .normalize();
    uniforms.uMoonIntensity.value = atmosphere.moonIntensity;
    uniforms.uRainIntensity.value = weather.rainIntensity;
    uniforms.uWindStrength.value = weather.windStrength;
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
    side: THREE.FrontSide,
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
      uMoonDirection: {
        value: new THREE.Vector3(-0.5, 0.65, -0.5).normalize(),
      },
      uMoonIntensity: { value: 0 },
      uRainIntensity: { value: 0 },
      uWindStrength: { value: 0.5 },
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

        // Subtle vertex swell damped near the shoreline so edges never detach from banks.
        float depthMask = smoothstep(0.05, 0.9, max(vDepth, 0.0));
        float waveA = sin(worldPos.x * 0.42 + uTime * 1.15) * cos(worldPos.z * 0.36 - uTime * 0.85);
        float waveB = sin((worldPos.x + worldPos.z) * 0.25 - uTime * 0.95);
        worldPos.y += (waveA * 0.025 + waveB * 0.015) * depthMask;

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
      uniform vec3 uMoonDirection;
      uniform float uMoonIntensity;
      uniform float uRainIntensity;
      uniform float uWindStrength;

      varying float vDepth;
      varying vec2 vFlow;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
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

      // Subtle concentric raindrop ripple interference when raining.
      float rainRippleField(vec2 xz, float time) {
        vec2 cellA = fract(xz * 0.55) - 0.5;
        vec2 idA = floor(xz * 0.55);
        float tA = fract(time * 1.45 + hash21(idA));
        float dA = length(cellA);
        float ringA = sin((dA - tA * 0.45) * 36.0) * exp(-dA * 7.5) * (1.0 - tA);

        vec2 cellB = fract(xz * 0.78 + vec2(0.37, 0.61)) - 0.5;
        vec2 idB = floor(xz * 0.78 + vec2(0.37, 0.61));
        float tB = fract(time * 1.72 + hash21(idB));
        float dB = length(cellB);
        float ringB = sin((dB - tB * 0.45) * 34.0) * exp(-dB * 7.5) * (1.0 - tB);

        return (ringA + ringB) * 0.5;
      }

      // Multi-octave water ripple heightfield with dual-phase flow advection
      // so varying river currents never stretch or pop over long sim runs.
      float rippleHeight(vec2 xz, vec2 flow, float time, float rainAmt) {
        float flowSpeed = length(flow);
        vec2 flowOffset = flow * 2.2;

        float phase0 = fract(time * 0.14);
        float phase1 = fract(time * 0.14 + 0.5);
        float phaseBlend = abs(phase0 * 2.0 - 1.0);

        vec2 p0 = xz * 0.48 - flowOffset * phase0;
        vec2 p1 = xz * 0.48 - flowOffset * phase1 + vec2(17.3, 9.1);

        float n0 = valueNoise(p0) * 0.65 + valueNoise(p0 * 2.15 + vec2(time * 0.18, -time * 0.14)) * 0.35;
        float n1 = valueNoise(p1) * 0.65 + valueNoise(p1 * 2.15 + vec2(time * 0.18, -time * 0.14)) * 0.35;
        float advected = mix(n0, n1, phaseBlend);

        float ambient =
          sin(xz.x * 1.15 + time * 1.05) * 0.25 +
          cos(xz.y * 1.32 - time * 0.92) * 0.25 +
          sin((xz.x - xz.y) * 0.85 + time * 0.72) * 0.20;

        float flowWeight = clamp(flowSpeed * 1.6, 0.2, 1.0);
        float baseH = advected * (0.65 + 0.45 * flowWeight) + ambient * 0.22;
        if (rainAmt > 0.01) {
          baseH += rainRippleField(xz, time) * rainAmt * 0.36;
        }
        return baseH;
      }

      // Dual-layer sunlit caustic web advected with dual-phase flow so long runs never stretch.
      float causticLayer(vec2 p) {
        float a = valueNoise(p);
        float b = valueNoise(p * 1.63 + vec2(5.7, -3.9));
        float ridge = 1.0 - abs((a * 0.6 + b * 0.4) * 2.0 - 1.0);
        return pow(clamp(ridge, 0.0, 1.0), 4.0);
      }

      float causticPattern(vec2 xz, vec2 flow, float time) {
        vec2 flowOffset = flow * 1.35;
        float phase0 = fract(time * 0.14);
        float phase1 = fract(time * 0.14 + 0.5);
        float phaseBlend = abs(phase0 * 2.0 - 1.0);

        vec2 driftA = vec2(time * 0.34, -time * 0.27);
        vec2 driftB = vec2(-time * 0.28, time * 0.31);

        vec2 p0 = xz * 1.35 - flowOffset * phase0 + driftA;
        vec2 p1 = xz * 1.35 - flowOffset * phase1 + driftA + vec2(11.3, 6.7);
        float cA = mix(causticLayer(p0), causticLayer(p1), phaseBlend);

        vec2 q0 = xz * 2.15 - flowOffset * phase0 * 0.75 + driftB + vec2(3.1, 8.9);
        vec2 q1 = xz * 2.15 - flowOffset * phase1 * 0.75 + driftB + vec2(14.8, 2.4);
        float cB = mix(causticLayer(q0), causticLayer(q1), phaseBlend);

        return clamp(cA * 0.65 + cB * 0.65, 0.0, 1.2);
      }

      void main() {
        // Discard dry land pixels cleanly to prevent z-fighting on terrain slopes.
        if (vDepth <= -0.15) {
          discard;
        }

        float waterDepth = max(vDepth, 0.0);
        float flowSpeed = length(vFlow);

        // Compute finite-difference surface normal from animated ripples.
        float eps = 0.18;
        float hC = rippleHeight(vWorldPos.xz, vFlow, uTime, uRainIntensity);
        float hX = rippleHeight(vWorldPos.xz + vec2(eps, 0.0), vFlow, uTime, uRainIntensity);
        float hZ = rippleHeight(vWorldPos.xz + vec2(0.0, eps), vFlow, uTime, uRainIntensity);
        float bumpBase = mix(0.045, 0.09, clamp(flowSpeed * 0.9, 0.0, 1.0));
        float bumpStrength = bumpBase * (1.0 + clamp(uWindStrength, 0.0, 2.0) * 0.16 + uRainIntensity * 0.45);
        vec3 N = normalize(vec3((hC - hX) / eps * bumpStrength, 1.0, (hC - hZ) / eps * bumpStrength));

        // Depth-based color transition: warm clear olive-teal shallows -> deep jade-blue,
        // attenuated naturally at night so deep water tracks diurnal brightness.
        vec3 shallowColor = vec3(0.14, 0.22, 0.145);
        vec3 midColor = vec3(0.065, 0.155, 0.145);
        vec3 deepColor = vec3(0.022, 0.085, 0.098);

        float midBlend = smoothstep(0.12, 1.15, waterDepth);
        float deepBlend = smoothstep(1.0, 2.7, waterDepth);
        vec3 baseWater = mix(shallowColor, midColor, midBlend);
        baseWater = mix(baseWater, deepColor, deepBlend);

        float ambientScale = clamp(0.16 + uSunIntensity * 0.42 + uMoonIntensity * 0.35, 0.16, 1.0);
        baseWater *= ambientScale;

        // Subtle sunlit subsurface scattering and dual-layer caustics in shallow clear water.
        vec3 L = normalize(uSunDirection);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float sunStrength = clamp(uSunIntensity / 2.1, 0.0, 1.15);
        float shallowScatter = (1.0 - smoothstep(0.15, 1.4, waterDepth)) * max(L.y, 0.0) * sunStrength;
        baseWater += vec3(0.035, 0.055, 0.025) * shallowScatter;

        float causticDepth = smoothstep(0.02, 0.14, waterDepth) * (1.0 - smoothstep(0.25, 1.35, waterDepth));
        float causticMask = causticDepth * max(L.y, 0.0) * sunStrength;
        if (causticMask > 0.005) {
          float caustics = causticPattern(vWorldPos.xz, vFlow, uTime);
          vec3 causticTint = mix(vec3(0.12, 0.22, 0.15), uSunColor * 0.28, 0.55);
          baseWater += causticTint * caustics * causticMask;
        }

        // Schlick Fresnel sky reflection (reflects dawn/day/dusk/night sky seamlessly).
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.03 + 0.92 * pow(1.0 - ndotv, 4.5);
        fresnel *= smoothstep(-0.04, 0.38, vDepth);

        vec3 R = reflect(-V, N);
        float skyElev = clamp(R.y, 0.0, 1.0);
        vec3 skyReflect = mix(uSkyHorizonColor, uSkyTopColor, pow(skyElev, 0.6));
        vec3 surfaceColor = mix(baseWater, skyReflect, fresnel * 0.74);

        // Solar specular glint across ripples.
        float specMask = smoothstep(-0.02, 0.25, vDepth);
        if (sunStrength > 0.005 && L.y > -0.05) {
          vec3 H = normalize(L + V);
          float ndoth = max(dot(N, H), 0.0);
          float specTight = pow(ndoth, 220.0) * 1.45;
          float specBroad = pow(ndoth, 28.0) * 0.14;
          surfaceColor += uSunColor * (specTight + specBroad) * specMask * sunStrength;
        }

        // Cool silvery lunar specular glint across night ripples.
        float moonStrength = clamp(uMoonIntensity / 0.4, 0.0, 1.2);
        vec3 Lm = normalize(uMoonDirection);
        if (moonStrength > 0.005 && Lm.y > -0.04) {
          vec3 Hm = normalize(Lm + V);
          float ndothm = max(dot(N, Hm), 0.0);
          float moonTight = pow(ndothm, 180.0) * 0.95;
          float moonBroad = pow(ndothm, 24.0) * 0.11;
          vec3 moonSpecColor = vec3(0.74, 0.85, 1.0);
          surfaceColor += moonSpecColor * (moonTight + moonBroad) * specMask * moonStrength;
        }

        // Subtle broken shoreline foam hint modulated by animated ripple noise and rain.
        float shoreBand = smoothstep(-0.04, 0.04, vDepth) * (1.0 - smoothstep(0.05, 0.30, vDepth));
        float foamNoise = valueNoise(vWorldPos.xz * 1.8 - vFlow * uTime * 0.6 + vec2(uTime * 0.12));
        float foam = shoreBand * smoothstep(0.42, 0.78, foamNoise) * (0.28 + 0.22 * clamp(flowSpeed, 0.0, 1.0));

        // Subtle flow-aligned river rapids whitewater streaks where flowSpeed is elevated.
        float rapidsMask = smoothstep(0.45, 0.95, flowSpeed) * smoothstep(0.02, 0.18, vDepth);
        float rapidsFoam = 0.0;
        if (rapidsMask > 0.004) {
          vec2 flowDir = vFlow / max(flowSpeed, 0.0001);
          vec2 flowPerp = vec2(-flowDir.y, flowDir.x);
          float along = dot(vWorldPos.xz, flowDir);
          float across = dot(vWorldPos.xz, flowPerp);

          float rPhase0 = fract(uTime * 0.32);
          float rPhase1 = fract(uTime * 0.32 + 0.5);
          float rBlend = abs(rPhase0 * 2.0 - 1.0);
          float adv = flowSpeed * 5.2;

          vec2 rp0 = vec2(along * 0.42 - adv * rPhase0, across * 2.2);
          vec2 rp1 = vec2(along * 0.42 - adv * rPhase1 + 9.4, across * 2.2 + 4.7);
          float streakA = mix(valueNoise(rp0), valueNoise(rp1), rBlend);

          vec2 rq0 = vec2(along * 0.78 - adv * rPhase0 * 1.25 + 3.2, across * 3.8);
          vec2 rq1 = vec2(along * 0.78 - adv * rPhase1 * 1.25 + 12.6, across * 3.8 + 7.1);
          float streakB = mix(valueNoise(rq0), valueNoise(rq1), rBlend);

          float streak = smoothstep(0.54, 0.86, streakA * 0.6 + streakB * 0.4);
          rapidsFoam = rapidsMask * streak * 0.52;
        }

        float totalFoam = clamp(foam + rapidsFoam, 0.0, 0.88);
        vec3 foamColor = mix(uSkyHorizonColor, vec3(0.88, 0.90, 0.86) * ambientScale, 0.65);
        surfaceColor = mix(surfaceColor, foamColor, totalFoam);

        // Smooth shoreline alpha feathering + deeper opacity inland.
        float shoreAlpha = smoothstep(-0.08, 0.24, vDepth);
        float depthAlpha = mix(0.38, 0.93, smoothstep(0.0, 2.0, waterDepth));
        float alpha = clamp(shoreAlpha * depthAlpha + totalFoam * 0.25, 0.0, 0.96);

        // Exponential distance fog matching scene.fog (FogExp2).
        float dist = max(0.0, vFogDepth);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        vec3 finalColor = mix(surfaceColor, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(finalColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
