import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  DisasterHazard,
  EraConfig,
  MeteorPhase,
  QualityLevel,
  QualityPresetConfig,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import type { TerrainSystem } from '../world/terrain';

const APPROACH_DURATION_SECONDS = 4.0;
const IMPACT_DURATION_SECONDS = 1.2;
const SHOCKWAVE_DURATION_SECONDS = 5.5;
const MAX_SHOCKWAVE_RADIUS = 340;
const IMPACT_CORE_RADIUS = 45;
const CRATER_HAZARD_RADIUS = 36;
const RING_SAMPLE_SPACING = 22;
const RING_DAMAGE_RADIUS = 18;

const MAX_PARTICLE_COUNT = 1100;
const ASH_COUNTS: Record<QualityLevel, number> = {
  low: 320,
  medium: 640,
  high: 1100,
};
const TRAIL_COUNTS: Record<QualityLevel, number> = {
  low: 160,
  medium: 320,
  high: 520,
};

const ASH_BOX_XZ = 68;
const ASH_BOX_HALF_XZ = ASH_BOX_XZ * 0.5;
const ASH_BOX_Y = 34;
const ASH_BOX_MIN_Y_OFFSET = -6;

const METEOR_START_ALTITUDE = 265;
const METEOR_HORIZONTAL_DISTANCE = 340;

const SHOCKWAVE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SHOCKWAVE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  uniform float uProgress;
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    // Bright leading edge near the ground tapering upward into atmospheric haze.
    float verticalFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.28, 1.0, vUv.y));
    float rim = 1.0 - abs(dot(normalize(vNormalWorld), normalize(vViewDir)));
    float fresnel = pow(clamp(rim, 0.0, 1.0), 1.4);

    vec3 hotCore = vec3(1.0, 0.88, 0.58);
    vec3 shockOrange = vec3(0.96, 0.42, 0.14);
    vec3 hazeTint = vec3(0.85, 0.56, 0.36);

    vec3 color = mix(shockOrange, hotCore, smoothstep(0.0, 0.25, 1.0 - vUv.y) * (1.0 - uProgress * 0.65));
    color = mix(color, hazeTint, uProgress * 0.45);

    float alpha = (verticalFade * (0.48 + 0.52 * fresnel)) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const DOME_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    vLocalPos = position;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const DOME_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  uniform float uHeat;
  varying vec3 vLocalPos;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    float h = clamp(vLocalPos.y, 0.0, 1.0);
    float facing = abs(dot(normalize(vNormalWorld), normalize(vViewDir)));
    float edgeGlow = pow(1.0 - facing, 1.25);

    vec3 whiteHot = vec3(1.0, 0.96, 0.82);
    vec3 molten = vec3(1.0, 0.46, 0.1);
    vec3 smokeRed = vec3(0.42, 0.14, 0.06);

    vec3 col = mix(smokeRed, molten, smoothstep(0.0, 0.7, uHeat));
    col = mix(col, whiteHot, clamp((1.0 - h * 0.6) * uHeat * 0.85, 0.0, 1.0));

    float rimBoost = 0.55 + edgeGlow * 0.65;
    float baseFade = smoothstep(0.0, 0.12, h);
    float alpha = clamp(uOpacity * rimBoost * (0.45 + 0.55 * baseFade), 0.0, 1.0);
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Atmosphere and camera feedback emitted by the meteor disaster.
 */
export interface MeteorAtmosphereContribution {
  skyDarkening: number;
  ashDensity: number;
  warmTint: number;
  cameraShake: number;
  flashIntensity: number;
}

/**
 * Late Cretaceous Chicxulub-style asteroid impact sequence with approach trail,
 * blinding impact flash, expanding fiery dome, valley-wide shockwave ring, and
 * persistent impact-winter aftermath with falling dark ash.
 * Keeps simultaneous draw calls <= 4 and hides all visuals when idle.
 */
export class MeteorDisaster {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;
  private readonly era: EraConfig;
  private readonly rng: SeededRandom;
  private readonly impactGroundY: number;
  private readonly impactPoint = new THREE.Vector3();
  private readonly startPoint = new THREE.Vector3();
  private readonly currentPos = new THREE.Vector3();
  private readonly travelDir = new THREE.Vector3();

  private phase: MeteorPhase = 'idle';
  private phaseTime = 0;
  private impactDamageApplied = false;
  private lastShockwaveDamageRadius = 0;
  private ashParticleCount: number;
  private trailParticleCount: number;

  // Exactly 4 renderable children in this.group (strict <= 4 draw calls budget).
  private readonly meteoroidMesh: THREE.Mesh<THREE.IcosahedronGeometry, THREE.MeshStandardMaterial>;
  private readonly impactDomeMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly shockwaveRingMesh: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly particlePoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;

  private readonly particlePositions = new Float32Array(MAX_PARTICLE_COUNT * 3);
  private readonly particleColors = new Float32Array(MAX_PARTICLE_COUNT * 3);
  private readonly ashSeeds = new Float32Array(MAX_PARTICLE_COUNT * 3);
  private readonly ashFallSpeeds = new Float32Array(MAX_PARTICLE_COUNT);
  private readonly trailOffsets = new Float32Array(MAX_PARTICLE_COUNT * 4);

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.terrain = terrain;
    this.era = era;
    this.rng = new SeededRandom(seed).fork('meteor');
    this.group.name = 'MeteorDisaster';
    this.group.visible = false;

    this.ashParticleCount = ASH_COUNTS[quality.level];
    this.trailParticleCount = TRAIL_COUNTS[quality.level];

    // Pick a dramatic valley impact site away from the volcano summit and inside
    // clear sightlines from the central basin.
    const lake = terrain.getLakeInfo();
    const volcano = terrain.getVolcanoSummit();
    let bestX = clamp(lake.center.x + 42, -135, 135);
    let bestZ = clamp(lake.center.y - 36, -135, 135);

    for (let attempt = 0; attempt < 24; attempt += 1) {
      const angle = this.rng.range(0, Math.PI * 2);
      const dist = this.rng.range(35, 105);
      const cx = clamp(lake.center.x + Math.cos(angle) * dist, -140, 140);
      const cz = clamp(lake.center.y + Math.sin(angle) * dist, -140, 140);
      const dxV = cx - volcano.x;
      const dzV = cz - volcano.z;
      if (dxV * dxV + dzV * dzV > 95 * 95) {
        bestX = cx;
        bestZ = cz;
        break;
      }
    }

    this.impactGroundY = terrain.getHeightAt(bestX, bestZ);
    const impactY = Math.max(this.impactGroundY, terrain.getEffectiveWaterLevel());
    this.impactPoint.set(bestX, impactY, bestZ);

    // Choose a high diagonal entry azimuth opposite the volcano side so the streak
    // crosses cleanly through the valley sky.
    const approachAngle = Math.atan2(bestZ - volcano.z, bestX - volcano.x) + this.rng.range(-0.55, 0.55);
    this.startPoint.set(
      bestX + Math.cos(approachAngle) * METEOR_HORIZONTAL_DISTANCE,
      impactY + METEOR_START_ALTITUDE,
      bestZ + Math.sin(approachAngle) * METEOR_HORIZONTAL_DISTANCE,
    );
    this.travelDir.subVectors(this.impactPoint, this.startPoint).normalize();
    this.currentPos.copy(this.startPoint);

    // 1. Blazing meteoroid body (displaced craggy sphere with incandescent glow).
    const meteorGeo = new THREE.IcosahedronGeometry(7.2, 2);
    const posAttr = meteorGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i += 1) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const bump = 0.86 + this.rng.next() * 0.28;
      posAttr.setXYZ(i, vx * bump, vy * bump, vz * bump);
    }
    meteorGeo.computeVertexNormals();

    const meteorMat = new THREE.MeshStandardMaterial({
      color: '#4a2012',
      emissive: '#ff7a22',
      emissiveIntensity: 3.2,
      roughness: 0.72,
      metalness: 0.15,
    });
    this.meteoroidMesh = new THREE.Mesh(meteorGeo, meteorMat);
    this.meteoroidMesh.name = 'MeteoroidBody';
    this.meteoroidMesh.visible = false;
    this.meteoroidMesh.frustumCulled = false;

    // 2. Expanding fiery impact hemisphere dome.
    const domeGeo = new THREE.SphereGeometry(1, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const domeMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
        uHeat: { value: 1 },
      },
      vertexShader: DOME_VERTEX_SHADER,
      fragmentShader: DOME_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.impactDomeMesh = new THREE.Mesh(domeGeo, domeMat);
    this.impactDomeMesh.name = 'MeteorImpactDome';
    this.impactDomeMesh.position.set(bestX, impactY - 1.5, bestZ);
    this.impactDomeMesh.visible = false;
    this.impactDomeMesh.frustumCulled = false;

    // 3. Expanding glowing 3D shockwave ring sweeping across the valley.
    const ringGeo = new THREE.CylinderGeometry(1.0, 0.94, 1.0, 72, 1, true);
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
        uProgress: { value: 0 },
      },
      vertexShader: SHOCKWAVE_VERTEX_SHADER,
      fragmentShader: SHOCKWAVE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.shockwaveRingMesh = new THREE.Mesh(ringGeo, ringMat);
    this.shockwaveRingMesh.name = 'MeteorShockwaveRing';
    this.shockwaveRingMesh.position.set(bestX, impactY + 14, bestZ);
    this.shockwaveRingMesh.visible = false;
    this.shockwaveRingMesh.frustumCulled = false;

    // 4. Shared particle system for fiery entry trail (approach) and dark falling
    //    ash (aftermath), ensuring total renderables never exceed 4 draw calls.
    for (let i = 0; i < MAX_PARTICLE_COUNT; i += 1) {
      this.ashSeeds[i * 3] = this.rng.range(-ASH_BOX_HALF_XZ, ASH_BOX_HALF_XZ);
      this.ashSeeds[i * 3 + 1] = this.rng.range(0, ASH_BOX_Y);
      this.ashSeeds[i * 3 + 2] = this.rng.range(-ASH_BOX_HALF_XZ, ASH_BOX_HALF_XZ);
      this.ashFallSpeeds[i] = this.rng.range(1.6, 3.8);

      // Trail offsets: lateral spread (x, y, z) and trail distance fraction (w).
      this.trailOffsets[i * 4] = this.rng.range(-1, 1);
      this.trailOffsets[i * 4 + 1] = this.rng.range(-1, 1);
      this.trailOffsets[i * 4 + 2] = this.rng.range(-1, 1);
      this.trailOffsets[i * 4 + 3] = this.rng.range(0, 1);
    }

    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.particlePositions, 3),
    );
    particleGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.particleColors, 3),
    );
    particleGeo.setDrawRange(0, 0);

    const particleMat = new THREE.PointsMaterial({
      size: 2.2,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.particlePoints = new THREE.Points(particleGeo, particleMat);
    this.particlePoints.name = 'MeteorParticles';
    this.particlePoints.visible = false;
    this.particlePoints.frustumCulled = false;

    this.group.add(
      this.meteoroidMesh,
      this.impactDomeMesh,
      this.shockwaveRingMesh,
      this.particlePoints,
    );
  }

  /**
   * Returns true only in eras where asteroid impacts are historically allowed
   * (Late Cretaceous exclusively).
   */
  canTrigger(): boolean {
    return this.era.rules.allowMeteor === true;
  }

  /**
   * Initiates the meteor impact sequence if permitted and currently idle.
   */
  trigger(): boolean {
    if (!this.canTrigger() || this.phase !== 'idle') {
      return false;
    }

    const impactY = Math.max(this.impactGroundY, this.terrain.getEffectiveWaterLevel());
    this.impactPoint.y = impactY;
    this.startPoint.y = impactY + METEOR_START_ALTITUDE;
    this.travelDir.subVectors(this.impactPoint, this.startPoint).normalize();
    this.impactDomeMesh.position.y = impactY - 1.5;
    this.shockwaveRingMesh.position.y = impactY + 14;

    this.phase = 'approach';
    this.phaseTime = 0;
    this.impactDamageApplied = false;
    this.lastShockwaveDamageRadius = 0;
    this.currentPos.copy(this.startPoint);
    this.group.visible = true;
    return true;
  }

  /**
   * Returns the current phase of the meteor impact sequence.
   */
  getPhase(): MeteorPhase {
    return this.phase;
  }

  /**
   * Returns true once the meteor has reached the persistent impact-winter aftermath.
   */
  isResetAvailable(): boolean {
    return this.phase === 'aftermath';
  }

  /**
   * Advances the impact phase machine and applies blast/shockwave flora damage.
   */
  step(dt: number, flora: FloraSimulation): void {
    if (this.phase === 'idle' || this.phase === 'aftermath') {
      return;
    }

    const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
    this.phaseTime += safeDt;

    if (this.phase === 'approach') {
      const p = clamp01(this.phaseTime / APPROACH_DURATION_SECONDS);
      const eased = Math.pow(p, 1.32);
      this.currentPos.lerpVectors(this.startPoint, this.impactPoint, eased);

      if (this.phaseTime >= APPROACH_DURATION_SECONDS) {
        const overflow = this.phaseTime - APPROACH_DURATION_SECONDS;
        this.phase = 'impact';
        this.phaseTime = overflow;
        this.currentPos.copy(this.impactPoint);
        this.applyImpactCoreDamage(flora);
      }
      return;
    }

    if (this.phase === 'impact') {
      if (!this.impactDamageApplied) {
        this.applyImpactCoreDamage(flora);
      }

      if (this.phaseTime >= IMPACT_DURATION_SECONDS) {
        const overflow = this.phaseTime - IMPACT_DURATION_SECONDS;
        this.phase = 'shockwave';
        this.phaseTime = overflow;
        this.lastShockwaveDamageRadius = 0;
      }
      return;
    }

    if (this.phase === 'shockwave') {
      const p = clamp01(this.phaseTime / SHOCKWAVE_DURATION_SECONDS);
      const currentRadius = Math.pow(p, 0.85) * MAX_SHOCKWAVE_RADIUS;

      if (currentRadius > this.lastShockwaveDamageRadius) {
        this.applyShockwaveAnnulusDamage(flora, this.lastShockwaveDamageRadius, currentRadius);
        this.lastShockwaveDamageRadius = currentRadius;
      }

      if (this.phaseTime >= SHOCKWAVE_DURATION_SECONDS) {
        // Ensure any remaining outer belt is swept cleanly even at 100x speed.
        if (this.lastShockwaveDamageRadius < MAX_SHOCKWAVE_RADIUS) {
          this.applyShockwaveAnnulusDamage(
            flora,
            this.lastShockwaveDamageRadius,
            MAX_SHOCKWAVE_RADIUS,
          );
          this.lastShockwaveDamageRadius = MAX_SHOCKWAVE_RADIUS;
        }
        this.phase = 'aftermath';
        this.phaseTime = 0;
      }
    }
  }

  /**
   * Updates meshes, shaders, and particle buffers for the current render frame.
   */
  updateVisuals(simTimeSeconds: number, cameraPosition: THREE.Vector3): void {
    if (this.phase === 'idle') {
      this.group.visible = false;
      this.meteoroidMesh.visible = false;
      this.impactDomeMesh.visible = false;
      this.shockwaveRingMesh.visible = false;
      this.particlePoints.visible = false;
      return;
    }

    this.group.visible = true;

    if (this.phase === 'approach') {
      const p = clamp01(this.phaseTime / APPROACH_DURATION_SECONDS);
      this.meteoroidMesh.visible = true;
      this.meteoroidMesh.position.copy(this.currentPos);
      this.meteoroidMesh.rotation.set(simTimeSeconds * 2.1, simTimeSeconds * 1.4, simTimeSeconds * 0.9);
      const scalePulse = 1.0 + Math.sin(simTimeSeconds * 24) * 0.06;
      this.meteoroidMesh.scale.setScalar(scalePulse * (1.0 + p * 0.25));
      this.meteoroidMesh.material.emissiveIntensity = 2.8 + p * 3.5;

      this.impactDomeMesh.visible = false;
      this.shockwaveRingMesh.visible = false;

      this.updateTrailParticles(p);
      return;
    }

    if (this.phase === 'impact') {
      const p = clamp01(this.phaseTime / IMPACT_DURATION_SECONDS);
      this.meteoroidMesh.visible = false;
      this.particlePoints.visible = false;
      this.shockwaveRingMesh.visible = false;

      this.impactDomeMesh.visible = true;
      const domeRadius = 14 + Math.pow(p, 0.55) * 86;
      this.impactDomeMesh.scale.set(domeRadius, domeRadius * 0.78, domeRadius);
      this.impactDomeMesh.material.uniforms.uOpacity.value = 1.0 - p * 0.22;
      this.impactDomeMesh.material.uniforms.uHeat.value = 1.0 - p * 0.35;
      return;
    }

    if (this.phase === 'shockwave') {
      const p = clamp01(this.phaseTime / SHOCKWAVE_DURATION_SECONDS);
      this.meteoroidMesh.visible = false;
      this.particlePoints.visible = false;

      // Keep the fiery dome expanding and fading during the first half of the shockwave.
      if (p < 0.52) {
        const dp = p / 0.52;
        this.impactDomeMesh.visible = true;
        const domeRadius = 100 + dp * 68;
        this.impactDomeMesh.scale.set(domeRadius, domeRadius * 0.72, domeRadius);
        this.impactDomeMesh.material.uniforms.uOpacity.value = (1.0 - dp) * 0.72;
        this.impactDomeMesh.material.uniforms.uHeat.value = Math.max(0.1, 0.65 - dp * 0.55);
      } else {
        this.impactDomeMesh.visible = false;
      }

      this.shockwaveRingMesh.visible = true;
      const ringRadius = Math.max(12, Math.pow(p, 0.85) * MAX_SHOCKWAVE_RADIUS);
      const ringHeight = 28 + p * 38;
      this.shockwaveRingMesh.position.set(
        this.impactPoint.x,
        this.impactPoint.y + ringHeight * 0.32,
        this.impactPoint.z,
      );
      this.shockwaveRingMesh.scale.set(ringRadius, ringHeight, ringRadius);
      this.shockwaveRingMesh.material.uniforms.uProgress.value = p;
      this.shockwaveRingMesh.material.uniforms.uOpacity.value = Math.max(
        0,
        (1.0 - Math.pow(p, 1.8)) * 0.92,
      );
      return;
    }

    // Aftermath: persistent falling dark impact-winter ash wrapped around the camera.
    this.meteoroidMesh.visible = false;
    this.impactDomeMesh.visible = false;
    this.shockwaveRingMesh.visible = false;
    this.updateAshParticles(simTimeSeconds, cameraPosition);
  }

  /**
   * Appends active spatial hazards for non-violent fauna avoidance.
   */
  getHazards(out: DisasterHazard[]): void {
    if (this.phase === 'idle') {
      return;
    }

    if (this.phase === 'approach') {
      const p = clamp01(this.phaseTime / APPROACH_DURATION_SECONDS);
      if (p > 0.68) {
        out.push({
          type: 'meteor',
          x: this.impactPoint.x,
          z: this.impactPoint.z,
          radius: 115,
          lethalRadius: 0,
          intensity: (p - 0.68) / 0.32,
        });
      }
      return;
    }

    if (this.phase === 'impact') {
      out.push({
        type: 'meteor',
        x: this.impactPoint.x,
        z: this.impactPoint.z,
        radius: 150,
        lethalRadius: 42,
        intensity: 1.0,
      });
      return;
    }

    if (this.phase === 'shockwave') {
      const p = clamp01(this.phaseTime / SHOCKWAVE_DURATION_SECONDS);
      const ringRadius = Math.pow(p, 0.85) * MAX_SHOCKWAVE_RADIUS;
      out.push({
        type: 'meteor',
        x: this.impactPoint.x,
        z: this.impactPoint.z,
        radius: ringRadius + 40,
        lethalRadius: Math.min(48, ringRadius * 0.2),
        intensity: Math.max(0.3, 1.0 - p * 0.6),
      });
      return;
    }

    // Lingering hot impact basin that animals gently steer clear of.
    out.push({
      type: 'meteor',
      x: this.impactPoint.x,
      z: this.impactPoint.z,
      radius: CRATER_HAZARD_RADIUS,
      lethalRadius: 0,
      intensity: 0.35,
    });
  }

  /**
   * Computes sky darkening, ash density, warm tint, shake, and flash contributions.
   */
  getAtmosphereContribution(): MeteorAtmosphereContribution {
    if (this.phase === 'idle') {
      return {
        skyDarkening: 0,
        ashDensity: 0,
        warmTint: 0,
        cameraShake: 0,
        flashIntensity: 0,
      };
    }

    if (this.phase === 'approach') {
      const p = clamp01(this.phaseTime / APPROACH_DURATION_SECONDS);
      return {
        skyDarkening: p * 0.24,
        ashDensity: p * 0.1,
        warmTint: 0.14 + p * 0.44,
        cameraShake: Math.pow(p, 2.2) * 0.32,
        flashIntensity: p > 0.9 ? ((p - 0.9) / 0.1) * 0.35 : 0,
      };
    }

    if (this.phase === 'impact') {
      const p = clamp01(this.phaseTime / IMPACT_DURATION_SECONDS);
      return {
        skyDarkening: lerp(0.35, 0.68, p),
        ashDensity: lerp(0.25, 0.6, p),
        warmTint: lerp(1.0, 0.72, p),
        cameraShake: lerp(1.0, 0.85, p),
        flashIntensity: lerp(1.0, 0.22, Math.pow(p, 0.7)),
      };
    }

    if (this.phase === 'shockwave') {
      const p = clamp01(this.phaseTime / SHOCKWAVE_DURATION_SECONDS);
      return {
        skyDarkening: lerp(0.68, 0.85, p),
        ashDensity: lerp(0.6, 0.85, p),
        warmTint: lerp(0.72, 0.08, p),
        cameraShake: lerp(0.85, 0.12, Math.pow(p, 0.8)),
        flashIntensity: lerp(0.22, 0.0, Math.min(1, p * 2.2)),
      };
    }

    // Impact-winter aftermath.
    return {
      skyDarkening: 0.85,
      ashDensity: 0.85,
      warmTint: 0.06,
      cameraShake: 0,
      flashIntensity: 0,
    };
  }

  /**
   * Scales particle budgets when the user changes graphics quality presets.
   */
  applyQuality(quality: QualityPresetConfig): void {
    this.ashParticleCount = ASH_COUNTS[quality.level];
    this.trailParticleCount = TRAIL_COUNTS[quality.level];
  }

  /**
   * Releases all Three.js geometries and materials created by this disaster.
   */
  dispose(): void {
    this.meteoroidMesh.geometry.dispose();
    this.meteoroidMesh.material.dispose();
    this.impactDomeMesh.geometry.dispose();
    this.impactDomeMesh.material.dispose();
    this.shockwaveRingMesh.geometry.dispose();
    this.shockwaveRingMesh.material.dispose();
    this.particlePoints.geometry.dispose();
    this.particlePoints.material.dispose();
    this.group.clear();
  }

  private applyImpactCoreDamage(flora: FloraSimulation): void {
    this.impactDamageApplied = true;
    flora.damagePlantsInRadius(this.impactPoint.x, this.impactPoint.z, IMPACT_CORE_RADIUS, 2.0);
  }

  private applyShockwaveAnnulusDamage(
    flora: FloraSimulation,
    prevRadius: number,
    nextRadius: number,
  ): void {
    const midRadius = (prevRadius + nextRadius) * 0.5;
    if (midRadius < IMPACT_CORE_RADIUS * 0.5) {
      return;
    }

    const circumference = Math.PI * 2 * midRadius;
    const sampleCount = Math.max(8, Math.min(42, Math.ceil(circumference / RING_SAMPLE_SPACING)));
    // Damage falls off gently with distance so outer valley keeps survivors for recovery.
    const distNorm = clamp01(midRadius / MAX_SHOCKWAVE_RADIUS);
    const damageAmount = lerp(1.15, 0.34, distNorm);

    for (let i = 0; i < sampleCount; i += 1) {
      const angle = (i / sampleCount) * Math.PI * 2;
      const sx = this.impactPoint.x + Math.cos(angle) * midRadius;
      const sz = this.impactPoint.z + Math.sin(angle) * midRadius;
      flora.damagePlantsInRadius(sx, sz, RING_DAMAGE_RADIUS, damageAmount);
    }
  }

  private updateTrailParticles(approachProgress: number): void {
    const count = this.trailParticleCount;
    const trailLength = 85 + approachProgress * 145;

    for (let i = 0; i < count; i += 1) {
      const ox = this.trailOffsets[i * 4];
      const oy = this.trailOffsets[i * 4 + 1];
      const oz = this.trailOffsets[i * 4 + 2];
      const distFrac = this.trailOffsets[i * 4 + 3];

      const backDist = distFrac * trailLength;
      const spread = 3.2 + distFrac * 18.0;

      const px = this.currentPos.x - this.travelDir.x * backDist + ox * spread;
      const py = this.currentPos.y - this.travelDir.y * backDist + oy * spread;
      const pz = this.currentPos.z - this.travelDir.z * backDist + oz * spread;

      this.particlePositions[i * 3] = px;
      this.particlePositions[i * 3 + 1] = py;
      this.particlePositions[i * 3 + 2] = pz;

      // White-gold near meteoroid tail transitioning into fiery orange then dark ember.
      const heat = 1.0 - distFrac;
      this.particleColors[i * 3] = lerp(0.45, 1.0, heat);
      this.particleColors[i * 3 + 1] = lerp(0.14, 0.92, heat * heat);
      this.particleColors[i * 3 + 2] = lerp(0.08, 0.56, Math.pow(heat, 3.0));
    }

    const geo = this.particlePoints.geometry;
    geo.setDrawRange(0, count);
    (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    const mat = this.particlePoints.material;
    mat.size = 3.4;
    mat.opacity = 0.88;
    mat.blending = THREE.AdditiveBlending;
    this.particlePoints.visible = true;
  }

  private updateAshParticles(simTimeSeconds: number, cameraPosition: THREE.Vector3): void {
    const count = this.ashParticleCount;

    for (let i = 0; i < count; i += 1) {
      const seedX = this.ashSeeds[i * 3];
      const seedY = this.ashSeeds[i * 3 + 1];
      const seedZ = this.ashSeeds[i * 3 + 2];
      const fallSpeed = this.ashFallSpeeds[i];

      const driftX = simTimeSeconds * 1.65 + Math.sin(simTimeSeconds * 0.6 + i) * 1.4;
      const driftZ = simTimeSeconds * 0.9 + Math.cos(simTimeSeconds * 0.45 + i) * 1.4;

      const wx = wrapCoord(seedX + driftX - cameraPosition.x, ASH_BOX_XZ) + cameraPosition.x;
      const wz = wrapCoord(seedZ + driftZ - cameraPosition.z, ASH_BOX_XZ) + cameraPosition.z;
      const wy =
        wrapPositive(seedY - simTimeSeconds * fallSpeed, ASH_BOX_Y) +
        cameraPosition.y +
        ASH_BOX_MIN_Y_OFFSET;

      this.particlePositions[i * 3] = wx;
      this.particlePositions[i * 3 + 1] = wy;
      this.particlePositions[i * 3 + 2] = wz;

      // Dark charcoal ash flakes with slight warm-gray variation.
      const tone = 0.14 + (i % 7) * 0.025;
      this.particleColors[i * 3] = tone * 1.08;
      this.particleColors[i * 3 + 1] = tone;
      this.particleColors[i * 3 + 2] = tone * 0.96;
    }

    const geo = this.particlePoints.geometry;
    geo.setDrawRange(0, count);
    (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    const mat = this.particlePoints.material;
    mat.size = 0.85;
    mat.opacity = 0.72;
    mat.blending = THREE.NormalBlending;
    this.particlePoints.visible = true;
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapCoord(offset: number, span: number): number {
  const half = span * 0.5;
  const wrapped = ((offset + half) % span + span) % span;
  return wrapped - half;
}

function wrapPositive(value: number, span: number): number {
  return ((value % span) + span) % span;
}
