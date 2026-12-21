import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  DisasterHazard,
  QualityLevel,
  QualityPresetConfig,
  WeatherState,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import type { TerrainSystem } from '../world/terrain';

const ERUPTION_DURATION_SECONDS = 65;
const BUILDUP_END = 10;
const PEAK_END = 34;
const WANING_END = 50;

const PLUME_COUNTS: Record<QualityLevel, number> = {
  low: 48,
  medium: 64,
  high: 80,
};

const ASH_COUNTS: Record<QualityLevel, number> = {
  low: 500,
  medium: 900,
  high: 1400,
};

const LAVA_PATH_COUNT = 4;
const LAVA_SEGMENTS_PER_PATH = 52;
const LAVA_MAX_SEGMENTS = LAVA_PATH_COUNT * LAVA_SEGMENTS_PER_PATH;
const LAVA_STEP_METERS = 2.65;
const LAVA_HEIGHT_OFFSET = 0.25;
const LAVA_IGNITE_INTERVAL_SECONDS = 1.6;
const FLORA_SCORCH_INTERVAL_SECONDS = 0.45;

const ASH_BOX_XZ = 64;
const ASH_BOX_HALF_XZ = ASH_BOX_XZ * 0.5;
const ASH_BOX_Y = 36;
const ASH_BOX_MIN_Y_OFFSET = -8;

interface LavaSegment {
  pathIndex: number;
  t: number;
  x: number;
  y: number;
  z: number;
  width: number;
  length: number;
  quat: THREE.Quaternion;
  isVegetatedFoot: boolean;
}

interface LavaPath {
  segments: LavaSegment[];
  tipIndex: number;
}

interface PlumeParticle {
  phase: number;
  speed: number;
  radialAngle: number;
  radialSpread: number;
  wobblePhase: number;
  baseScale: number;
}

/**
 * Simulated volcanic eruption disaster featuring:
 * - Rising ash and smoke column drifting downwind (`InstancedMesh`, 1 draw call)
 * - Camera-wrapped falling volcanic ash (`THREE.Points`, 1 draw call)
 * - Four downhill steepest-descent glowing lava flows (`InstancedMesh`, 1 draw call)
 *
 * Uses 3 draw calls while active and 0 draw calls when idle.
 */
export class VolcanoDisaster {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;
  private readonly seed: string;
  private readonly summit: THREE.Vector3;

  private active = false;
  private elapsed = 0;
  private intensity = 0;
  private lavaProgress = 0;
  private lavaMoltenHeat = 0;
  private ashDensity = 0;
  private skyDarkening = 0;
  private warmTint = 0;
  private cameraShake = 0;

  private scorchCooldown = 0;
  private igniteCooldown = 0;
  private nextIgnitePath = 0;
  private readonly ignitedPaths = new Uint8Array(LAVA_PATH_COUNT);

  // Ash column advection / particles
  private plumeCapacity = 0;
  private plumeMeta: PlumeParticle[] = [];
  private readonly plumeGeometry: THREE.BufferGeometry;
  private readonly plumeMaterial: THREE.MeshBasicMaterial;
  private plumeMesh: THREE.InstancedMesh;

  // Falling ash particles wrapped around camera
  private ashCount = 0;
  private ashBaseX = new Float32Array(0);
  private ashBaseY = new Float32Array(0);
  private ashBaseZ = new Float32Array(0);
  private ashFallSpeed = new Float32Array(0);
  private ashFlutterPhase = new Float32Array(0);
  private ashPositions = new Float32Array(0);
  private ashGeometry: THREE.BufferGeometry;
  private ashPositionAttr: THREE.BufferAttribute;
  private readonly ashMaterial: THREE.PointsMaterial;
  private readonly ashPoints: THREE.Points;
  private ashDriftX = 0;
  private ashDriftZ = 0;
  private ashFallOffset = 0;

  // Downhill lava flow segments
  private readonly lavaPaths: LavaPath[] = [];
  private readonly lavaGeometry: THREE.BufferGeometry;
  private readonly lavaMaterial: THREE.MeshBasicMaterial;
  private readonly lavaMesh: THREE.InstancedMesh;
  private totalLavaSegments = 0;

  // Reusable scratch objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly colorGlowHot = new THREE.Color('#ffbd38');
  private readonly colorGlowMolten = new THREE.Color('#ff490b');
  private readonly colorGlowCrust = new THREE.Color('#801c07');
  private readonly colorCooledBasalt = new THREE.Color('#231e1d');
  private readonly colorPlumeEmber = new THREE.Color('#cf531d');
  private readonly colorPlumeSoot = new THREE.Color('#2d2928');
  private readonly colorPlumeAsh = new THREE.Color('#4c4542');

  private readonly scratchNormal = new THREE.Vector3();
  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchBasis = new THREE.Matrix4();

  constructor(terrain: TerrainSystem, seed: string, quality: QualityPresetConfig) {
    this.group.name = 'VolcanoDisaster';
    this.group.visible = false;

    this.terrain = terrain;
    this.seed = seed;
    this.summit = terrain.getVolcanoSummit();

    const rng = new SeededRandom(seed).fork('volcano-disaster');

    // 1. Plume geometry with baked underside-to-top shading for volumetric depth.
    this.plumeGeometry = createShadedPuffGeometry();
    this.plumeMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      fog: true,
    });
    this.plumeCapacity = PLUME_COUNTS[quality.level];
    this.plumeMeta = this.createPlumeMeta(this.plumeCapacity);
    this.plumeMesh = new THREE.InstancedMesh(
      this.plumeGeometry,
      this.plumeMaterial,
      this.plumeCapacity,
    );
    this.plumeMesh.name = 'VolcanoAshPlume';
    this.plumeMesh.frustumCulled = false;
    this.plumeMesh.visible = false;
    this.group.add(this.plumeMesh);

    // 2. Falling volcanic ash points around camera.
    this.ashGeometry = new THREE.BufferGeometry();
    this.ashPositionAttr = new THREE.BufferAttribute(new Float32Array(0), 3);
    this.ashGeometry.setAttribute('position', this.ashPositionAttr);
    this.ashMaterial = new THREE.PointsMaterial({
      color: 0x3b3532,
      size: 0.44,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
      fog: true,
    });
    this.ashPoints = new THREE.Points(this.ashGeometry, this.ashMaterial);
    this.ashPoints.name = 'VolcanoFallingAsh';
    this.ashPoints.frustumCulled = false;
    this.ashPoints.visible = false;
    this.group.add(this.ashPoints);

    // 3. Precomputed downhill lava flows sharing a single InstancedMesh draw call.
    this.lavaGeometry = createLavaSegmentGeometry();
    this.lavaMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      fog: true,
    });
    this.lavaMesh = new THREE.InstancedMesh(
      this.lavaGeometry,
      this.lavaMaterial,
      LAVA_MAX_SEGMENTS,
    );
    this.lavaMesh.name = 'VolcanoLavaFlows';
    this.lavaMesh.frustumCulled = false;
    this.lavaMesh.visible = false;
    this.lavaMesh.count = 0;
    this.group.add(this.lavaMesh);

    this.precomputeLavaPaths(rng.fork('lava-paths'));
    this.applyQuality(quality);
  }

  /**
   * Starts a ~65 sim-second volcanic eruption cycle.
   * Returns false if an eruption is already in progress.
   */
  trigger(): boolean {
    if (this.active) {
      return false;
    }

    this.active = true;
    this.elapsed = 0;
    this.intensity = 0.05;
    this.lavaProgress = 0;
    this.lavaMoltenHeat = 1;
    this.ashDensity = 0.08;
    this.skyDarkening = 0.06;
    this.warmTint = 0.08;
    this.cameraShake = 0.14;
    this.scorchCooldown = 0.15;
    this.igniteCooldown = 2.0;
    this.nextIgnitePath = 0;
    this.ignitedPaths.fill(0);

    this.group.visible = true;
    this.plumeMesh.visible = true;
    this.lavaMesh.visible = true;
    this.ashPoints.visible = true;
    return true;
  }

  isActive(): boolean {
    return this.active;
  }

  getIntensity(): number {
    return this.intensity;
  }

  /**
   * Advances eruption state, ash fall drift, lava progression, flora scorching,
   * and foothill fire ignition checks.
   */
  step(
    dt: number,
    _simTimeSeconds: number,
    flora: FloraSimulation,
    weather: WeatherState,
    onLavaIgniteFire?: (x: number, z: number) => void,
  ): void {
    if (!this.active || dt <= 0) {
      return;
    }

    this.elapsed += dt;
    if (this.elapsed >= ERUPTION_DURATION_SECONDS) {
      this.resetToIdle();
      return;
    }

    const t = this.elapsed;

    // Eruption intensity envelope: buildup -> peak -> waning -> cooling
    if (t < BUILDUP_END) {
      const k = t / BUILDUP_END;
      this.intensity = lerp(0.08, 0.62, smoothstep(k));
      this.lavaProgress = lerp(0.04, 0.24, k);
      this.lavaMoltenHeat = 1.0;
      this.skyDarkening = lerp(0.05, 0.35, k);
      this.ashDensity = lerp(0.08, 0.42, k);
      this.warmTint = lerp(0.08, 0.32, k);
      this.cameraShake = lerp(0.14, 0.44, k);
    } else if (t < PEAK_END) {
      const k = (t - BUILDUP_END) / (PEAK_END - BUILDUP_END);
      const pulse = 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.3);
      this.intensity = clamp01(0.92 + pulse);
      this.lavaProgress = lerp(0.24, 1.0, smoothstep(Math.min(1, k * 1.15)));
      this.lavaMoltenHeat = 1.0;
      this.skyDarkening = lerp(0.35, 0.66, Math.min(1, k * 1.5));
      this.ashDensity = lerp(0.42, 0.72, Math.min(1, k * 1.4));
      this.warmTint = lerp(0.32, 0.56, Math.min(1, k * 1.4));
      this.cameraShake = clamp01(0.38 + 0.16 * Math.abs(Math.sin(t * 1.7)));
    } else if (t < WANING_END) {
      const k = (t - PEAK_END) / (WANING_END - PEAK_END);
      this.intensity = lerp(0.86, 0.24, smoothstep(k));
      this.lavaProgress = 1.0;
      this.lavaMoltenHeat = lerp(1.0, 0.42, k);
      this.skyDarkening = lerp(0.66, 0.28, k);
      this.ashDensity = lerp(0.72, 0.34, k);
      this.warmTint = lerp(0.56, 0.22, k);
      this.cameraShake = lerp(0.32, 0.04, k);
    } else {
      const k = (t - WANING_END) / (ERUPTION_DURATION_SECONDS - WANING_END);
      this.intensity = lerp(0.24, 0.0, k);
      this.lavaProgress = 1.0;
      this.lavaMoltenHeat = lerp(0.42, 0.0, smoothstep(k));
      this.skyDarkening = lerp(0.28, 0.0, k);
      this.ashDensity = lerp(0.34, 0.0, k);
      this.warmTint = lerp(0.22, 0.0, k);
      this.cameraShake = 0;
    }

    // Advance falling ash drift downwind.
    const windSpeed = 2.4 + weather.windStrength * 3.8;
    this.ashDriftX = wrapCentered(this.ashDriftX + weather.windDirectionX * windSpeed * dt, ASH_BOX_XZ);
    this.ashDriftZ = wrapCentered(this.ashDriftZ + weather.windDirectionZ * windSpeed * dt, ASH_BOX_XZ);
    this.ashFallOffset += (4.5 + this.ashDensity * 2.5) * dt;

    // Update visible tip segment index per lava flow path.
    for (let p = 0; p < this.lavaPaths.length; p += 1) {
      const path = this.lavaPaths[p];
      path.tipIndex = Math.max(
        0,
        Math.min(path.segments.length - 1, Math.floor(this.lavaProgress * path.segments.length)),
      );
    }

    // Periodically scorch nearby plants along volcano slopes and active lava paths.
    this.scorchCooldown -= dt;
    if (this.scorchCooldown <= 0) {
      this.scorchCooldown = FLORA_SCORCH_INTERVAL_SECONDS;
      const scorchAmount = (0.18 + this.lavaMoltenHeat * 0.34) * FLORA_SCORCH_INTERVAL_SECONDS;

      flora.damagePlantsInRadius(this.summit.x, this.summit.z, 32, scorchAmount * 1.1);

      if (this.lavaMoltenHeat > 0.18) {
        for (let p = 0; p < this.lavaPaths.length; p += 1) {
          const path = this.lavaPaths[p];
          if (path.segments.length === 0) {
            continue;
          }
          const stride = 6;
          for (let s = 2; s <= path.tipIndex; s += stride) {
            const seg = path.segments[s];
            flora.damagePlantsInRadius(seg.x, seg.z, 8.5, scorchAmount);
          }
          const tip = path.segments[path.tipIndex];
          flora.damagePlantsInRadius(tip.x, tip.z, 10.5, scorchAmount * 1.35);
        }
      }
    }

    // Ignite wildfires when molten lava reaches vegetated lower foothills.
    if (onLavaIgniteFire && this.lavaMoltenHeat > 0.48 && weather.rainIntensity < 0.35) {
      this.igniteCooldown -= dt;
      if (this.igniteCooldown <= 0) {
        this.igniteCooldown = LAVA_IGNITE_INTERVAL_SECONDS;
        for (let attempt = 0; attempt < this.lavaPaths.length; attempt += 1) {
          const p = (this.nextIgnitePath + attempt) % this.lavaPaths.length;
          if (this.ignitedPaths[p]) {
            continue;
          }
          const path = this.lavaPaths[p];
          for (let s = Math.floor(path.segments.length * 0.45); s <= path.tipIndex; s += 1) {
            const seg = path.segments[s];
            if (seg.isVegetatedFoot && this.terrain.getWaterDepthAt(seg.x, seg.z) <= 0.05) {
              this.ignitedPaths[p] = 1;
              onLavaIgniteFire(seg.x, seg.z);
              break;
            }
          }
          this.nextIgnitePath = (p + 1) % this.lavaPaths.length;
          break;
        }
      }
    }
  }

  /**
   * Updates instanced ash column, camera-wrapped falling ash, and lava flows.
   */
  updateVisuals(
    simTimeSeconds: number,
    cameraPosition: THREE.Vector3,
    weather: WeatherState,
  ): void {
    if (!this.active) {
      return;
    }

    this.updatePlumeVisuals(simTimeSeconds, weather);
    this.updateAshVisuals(simTimeSeconds, cameraPosition);
    this.updateLavaVisuals(simTimeSeconds);
  }

  /**
   * Appends active volcano crater and lava-flow hazards for fauna avoidance.
   */
  getHazards(out: DisasterHazard[]): void {
    if (!this.active) {
      return;
    }

    out.push({
      type: 'volcano',
      x: this.summit.x,
      z: this.summit.z,
      radius: 46,
      lethalRadius: 20,
      intensity: Math.max(0.3, this.intensity),
    });

    if (this.lavaMoltenHeat < 0.2) {
      return;
    }

    for (let p = 0; p < this.lavaPaths.length; p += 1) {
      const path = this.lavaPaths[p];
      if (path.segments.length === 0 || path.tipIndex < 4) {
        continue;
      }
      const tip = path.segments[path.tipIndex];
      out.push({
        type: 'volcano',
        x: tip.x,
        z: tip.z,
        radius: 18,
        lethalRadius: 6.5,
        intensity: this.lavaMoltenHeat,
      });
    }
  }

  getAtmosphereContribution(): {
    skyDarkening: number;
    ashDensity: number;
    warmTint: number;
    cameraShake: number;
  } {
    return {
      skyDarkening: this.skyDarkening,
      ashDensity: this.ashDensity,
      warmTint: this.warmTint,
      cameraShake: this.cameraShake,
    };
  }

  applyQuality(quality: QualityPresetConfig): void {
    const targetPlume = PLUME_COUNTS[quality.level];
    if (targetPlume !== this.plumeCapacity) {
      this.rebuildPlumeMesh(targetPlume);
    }

    const targetAsh = ASH_COUNTS[quality.level];
    if (targetAsh !== this.ashCount) {
      this.rebuildAshParticles(targetAsh);
    }
  }

  dispose(): void {
    this.plumeMesh.dispose();
    this.lavaMesh.dispose();
    this.plumeGeometry.dispose();
    this.plumeMaterial.dispose();
    this.ashGeometry.dispose();
    this.ashMaterial.dispose();
    this.lavaGeometry.dispose();
    this.lavaMaterial.dispose();
    this.lavaPaths.length = 0;
  }

  private resetToIdle(): void {
    this.active = false;
    this.elapsed = 0;
    this.intensity = 0;
    this.lavaProgress = 0;
    this.lavaMoltenHeat = 0;
    this.ashDensity = 0;
    this.skyDarkening = 0;
    this.warmTint = 0;
    this.cameraShake = 0;

    this.group.visible = false;
    this.plumeMesh.visible = false;
    this.ashPoints.visible = false;
    this.lavaMesh.visible = false;
    this.lavaMesh.count = 0;
  }

  private createPlumeMeta(count: number): PlumeParticle[] {
    const rng = new SeededRandom(this.seed).fork(`volcano-plume-${count}`);
    const meta = new Array<PlumeParticle>(count);
    for (let i = 0; i < count; i += 1) {
      meta[i] = {
        phase: i / count + rng.range(-0.008, 0.008),
        speed: rng.range(0.085, 0.125),
        radialAngle: rng.range(0, Math.PI * 2),
        radialSpread: rng.range(0.25, 1.0),
        wobblePhase: rng.range(0, Math.PI * 2),
        baseScale: rng.range(0.82, 1.28),
      };
    }
    return meta;
  }

  private rebuildPlumeMesh(count: number): void {
    this.group.remove(this.plumeMesh);
    this.plumeMesh.dispose();

    this.plumeCapacity = count;
    this.plumeMeta = this.createPlumeMeta(count);

    this.plumeMesh = new THREE.InstancedMesh(
      this.plumeGeometry,
      this.plumeMaterial,
      count,
    );
    this.plumeMesh.name = 'VolcanoAshPlume';
    this.plumeMesh.frustumCulled = false;
    this.plumeMesh.visible = this.active;
    this.group.add(this.plumeMesh);
  }

  private rebuildAshParticles(count: number): void {
    this.ashCount = count;
    const rng = new SeededRandom(this.seed).fork(`volcano-ash-${count}`);

    this.ashBaseX = new Float32Array(count);
    this.ashBaseY = new Float32Array(count);
    this.ashBaseZ = new Float32Array(count);
    this.ashFallSpeed = new Float32Array(count);
    this.ashFlutterPhase = new Float32Array(count);
    this.ashPositions = new Float32Array(count * 3);

    for (let i = 0; i < count; i += 1) {
      this.ashBaseX[i] = rng.range(-ASH_BOX_HALF_XZ, ASH_BOX_HALF_XZ);
      this.ashBaseY[i] = rng.range(0, ASH_BOX_Y);
      this.ashBaseZ[i] = rng.range(-ASH_BOX_HALF_XZ, ASH_BOX_HALF_XZ);
      this.ashFallSpeed[i] = rng.range(0.65, 1.35);
      this.ashFlutterPhase[i] = rng.range(0, Math.PI * 2);
    }

    this.ashGeometry.dispose();
    this.ashGeometry = new THREE.BufferGeometry();
    this.ashPositionAttr = new THREE.BufferAttribute(this.ashPositions, 3);
    this.ashPositionAttr.setUsage(THREE.DynamicDrawUsage);
    this.ashGeometry.setAttribute('position', this.ashPositionAttr);
    this.ashPoints.geometry = this.ashGeometry;
  }

  private precomputeLavaPaths(rng: SeededRandom): void {
    // Orient two primary flows facing the central valley/lake so they read clearly
    // from the overlook, and spread two secondary flows down opposite flanks.
    const toCenterAngle = Math.atan2(-this.summit.z, -this.summit.x);
    const angleOffsets = [-0.42, 0.38, -1.55, 1.48];

    let count = 0;
    for (let p = 0; p < LAVA_PATH_COUNT; p += 1) {
      const startAngle = toCenterAngle + angleOffsets[p] + rng.range(-0.14, 0.14);
      const radialX = Math.cos(startAngle);
      const radialZ = Math.sin(startAngle);

      // Scan radially outward from the caldera center to find the outer rim crest,
      // then start just beyond it so every lava stream spills down the outer slope.
      let rimRadius = 20;
      let rimHeight = -Infinity;
      for (let r = 12; r <= 34; r += 2) {
        const h = this.terrain.getHeightAt(
          this.summit.x + radialX * r,
          this.summit.z + radialZ * r,
        );
        if (h > rimHeight) {
          rimHeight = h;
          rimRadius = r;
        }
      }

      const startRadius = rimRadius + 2.2;
      let x = this.summit.x + radialX * startRadius;
      let z = this.summit.z + radialZ * startRadius;
      let dirX = radialX;
      let dirZ = radialZ;

      const segments: LavaSegment[] = [];
      let prevHeight = this.terrain.getHeightAt(x, z);

      for (let s = 0; s < LAVA_SEGMENTS_PER_PATH; s += 1) {
        if (count >= LAVA_MAX_SEGMENTS) {
          break;
        }
        if (Math.abs(x) > 236 || Math.abs(z) > 236) {
          break;
        }

        const waterDepth = this.terrain.getWaterDepthAt(x, z);
        if (s > 6 && waterDepth > 0.55) {
          break;
        }

        const y = this.terrain.getHeightAt(x, z);
        const normal = this.terrain.getNormalAt(x, z, this.scratchNormal);

        // Terrain normal is (-dh/dx, 1, -dh/dz) normalized, so (normal.x, normal.z)
        // points directly downhill along the steepest descent direction.
        const descentX = normal.x;
        const descentZ = normal.z;
        const descentLen = Math.hypot(descentX, descentZ);

        if (descentLen > 0.03) {
          const dnX = descentX / descentLen;
          const dnZ = descentZ / descentLen;
          // Gently bias upper flank segments outward from the caldera so flows never curl back in.
          const outX = x - this.summit.x;
          const outZ = z - this.summit.z;
          const outLen = Math.hypot(outX, outZ) || 1;
          const radialBlend = s < 10 ? 0.35 : 0.1;
          const targetX = dnX * (1 - radialBlend) + (outX / outLen) * radialBlend;
          const targetZ = dnZ * (1 - radialBlend) + (outZ / outLen) * radialBlend;
          const blendX = dirX * 0.38 + targetX * 0.62;
          const blendZ = dirZ * 0.38 + targetZ * 0.62;
          const blendLen = Math.hypot(blendX, blendZ) || 1;
          dirX = blendX / blendLen;
          dirZ = blendZ / blendLen;
        } else if (s > 24 && prevHeight - y < 0.05) {
          // Slight lateral wiggle across flat foothills before stalling.
          const jitter = rng.range(-0.18, 0.18);
          const cosJ = Math.cos(jitter);
          const sinJ = Math.sin(jitter);
          const rx = dirX * cosJ - dirZ * sinJ;
          const rz = dirX * sinJ + dirZ * cosJ;
          dirX = rx;
          dirZ = rz;
        }

        // Build orthonormal orientation matrix aligned to terrain normal and flow tangent.
        this.scratchForward.set(dirX, 0, dirZ);
        const fDotN = this.scratchForward.dot(normal);
        this.scratchForward.addScaledVector(normal, -fDotN).normalize();
        this.scratchRight.crossVectors(normal, this.scratchForward).normalize();
        this.scratchBasis.makeBasis(this.scratchRight, normal, this.scratchForward);
        const quat = new THREE.Quaternion().setFromRotationMatrix(this.scratchBasis);

        const t = s / (LAVA_SEGMENTS_PER_PATH - 1);
        const width = lerp(3.4, 6.2, Math.sin(Math.min(1, t * 1.1) * Math.PI * 0.5)) * rng.range(0.88, 1.16);
        const isVegetatedFoot = s > 18 && waterDepth <= 0.05 && y < 40 && normal.y > 0.7;

        segments.push({
          pathIndex: p,
          t,
          x,
          y: y + LAVA_HEIGHT_OFFSET,
          z,
          width,
          length: LAVA_STEP_METERS * 1.48,
          quat,
          isVegetatedFoot,
        });
        count += 1;
        prevHeight = y;

        x += dirX * LAVA_STEP_METERS;
        z += dirZ * LAVA_STEP_METERS;
      }

      this.lavaPaths.push({ segments, tipIndex: 0 });
    }
    this.totalLavaSegments = count;
  }

  private updatePlumeVisuals(simTimeSeconds: number, weather: WeatherState): void {
    const visible = this.intensity > 0.02 || this.ashDensity > 0.04;
    this.plumeMesh.visible = visible;
    if (!visible) {
      return;
    }

    const windDrift = 38 + weather.windStrength * 52;
    const heightScale = lerp(0.45, 1.0, Math.min(1, this.intensity * 1.25));
    const maxPlumeHeight = 112 * heightScale;
    const opacityTarget = clamp01(0.28 + Math.max(this.intensity, this.ashDensity) * 0.68);
    this.plumeMaterial.opacity = opacityTarget;

    for (let i = 0; i < this.plumeCapacity; i += 1) {
      const meta = this.plumeMeta[i];
      const life = ((meta.phase + simTimeSeconds * meta.speed) % 1 + 1) % 1;
      const easedHeight = Math.pow(life, 0.85);
      const y = this.summit.y - 3 + easedHeight * maxPlumeHeight;

      const radialRadius = (2.8 + Math.pow(life, 1.2) * 20.0) * meta.radialSpread;
      const swirlAngle = meta.radialAngle + life * 1.8 + Math.sin(simTimeSeconds * 0.6 + meta.wobblePhase) * 0.35;

      const driftAmount = Math.pow(life, 1.45) * windDrift;
      const x = this.summit.x + Math.cos(swirlAngle) * radialRadius + weather.windDirectionX * driftAmount;
      const z = this.summit.z + Math.sin(swirlAngle) * radialRadius + weather.windDirectionZ * driftAmount;

      const grow = lerp(4.8, 22.0, Math.pow(life, 0.72));
      const fadeEnd = life > 0.82 ? lerp(1.0, 0.15, (life - 0.82) / 0.18) : 1.0;
      const scale = grow * meta.baseScale * fadeEnd * lerp(0.55, 1.0, Math.min(1, this.intensity + 0.25));

      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(
        simTimeSeconds * 0.18 + meta.wobblePhase,
        swirlAngle,
        Math.sin(simTimeSeconds * 0.25 + meta.phase * 12) * 0.3,
      );
      this.dummy.scale.set(scale * 1.15, scale * 0.86, scale * 1.15);
      this.dummy.updateMatrix();
      this.plumeMesh.setMatrixAt(i, this.dummy.matrix);

      // Base glows warm incandescent orange during peak; upper plume transitions to dark ash.
      if (life < 0.2 && this.lavaMoltenHeat > 0.15) {
        const emberMix = (1 - life / 0.2) * this.intensity * this.lavaMoltenHeat;
        this.scratchColor.copy(this.colorPlumeSoot).lerp(this.colorPlumeEmber, emberMix * 0.92);
      } else {
        const ashMix = smoothstep(Math.min(1, (life - 0.18) / 0.75));
        this.scratchColor.copy(this.colorPlumeSoot).lerp(this.colorPlumeAsh, ashMix);
      }
      this.plumeMesh.setColorAt(i, this.scratchColor);
    }

    this.plumeMesh.instanceMatrix.needsUpdate = true;
    if (this.plumeMesh.instanceColor) {
      this.plumeMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateAshVisuals(simTimeSeconds: number, cameraPosition: THREE.Vector3): void {
    const visible = this.ashDensity > 0.02;
    this.ashPoints.visible = visible;
    if (!visible) {
      return;
    }

    this.ashMaterial.opacity = clamp01(this.ashDensity * 0.85);
    const camX = cameraPosition.x;
    const camY = cameraPosition.y;
    const camZ = cameraPosition.z;
    const pos = this.ashPositions;

    for (let i = 0; i < this.ashCount; i += 1) {
      const flutter = Math.sin(simTimeSeconds * 1.7 + this.ashFlutterPhase[i]) * 0.9;
      const wx = wrapCentered(this.ashBaseX[i] + this.ashDriftX + flutter, ASH_BOX_XZ);
      const wz = wrapCentered(this.ashBaseZ[i] + this.ashDriftZ - flutter * 0.6, ASH_BOX_XZ);
      const wy = positiveMod(this.ashBaseY[i] - this.ashFallOffset * this.ashFallSpeed[i], ASH_BOX_Y);

      const idx = i * 3;
      pos[idx] = camX + wx;
      pos[idx + 1] = camY + ASH_BOX_MIN_Y_OFFSET + wy;
      pos[idx + 2] = camZ + wz;
    }

    this.ashPositionAttr.needsUpdate = true;
  }

  private updateLavaVisuals(simTimeSeconds: number): void {
    if (this.totalLavaSegments === 0 || this.lavaProgress <= 0.01) {
      this.lavaMesh.visible = false;
      this.lavaMesh.count = 0;
      return;
    }

    this.lavaMesh.visible = true;
    let instanceIdx = 0;

    for (let p = 0; p < this.lavaPaths.length; p += 1) {
      const path = this.lavaPaths[p];
      const maxSeg = path.tipIndex;
      for (let s = 0; s <= maxSeg; s += 1) {
        const seg = path.segments[s];
        const tipGlow = maxSeg > 0 && s >= maxSeg - 2 ? 0.25 : 0;
        const flicker = 0.08 * Math.sin(simTimeSeconds * 5.2 + s * 0.9 + p * 2.1);

        const thickness = lerp(0.55, 0.95, this.lavaMoltenHeat);
        this.dummy.position.set(seg.x, seg.y, seg.z);
        this.dummy.quaternion.copy(seg.quat);
        this.dummy.scale.set(seg.width, thickness, seg.length);
        this.dummy.updateMatrix();
        this.lavaMesh.setMatrixAt(instanceIdx, this.dummy.matrix);

        // Hot yellow-orange core near summit and active tip, cooling to crusted basalt.
        const heat = clamp01(this.lavaMoltenHeat * (1.0 - seg.t * 0.34 + tipGlow) + flicker);
        if (heat > 0.78) {
          this.scratchColor
            .copy(this.colorGlowMolten)
            .lerp(this.colorGlowHot, (heat - 0.78) / 0.22);
        } else if (heat > 0.36) {
          this.scratchColor
            .copy(this.colorGlowCrust)
            .lerp(this.colorGlowMolten, (heat - 0.36) / 0.42);
        } else {
          this.scratchColor
            .copy(this.colorCooledBasalt)
            .lerp(this.colorGlowCrust, heat / 0.36);
        }
        this.lavaMesh.setColorAt(instanceIdx, this.scratchColor);
        instanceIdx += 1;
      }
    }

    this.lavaMesh.count = instanceIdx;
    this.lavaMesh.instanceMatrix.needsUpdate = true;
    if (this.lavaMesh.instanceColor) {
      this.lavaMesh.instanceColor.needsUpdate = true;
    }
  }
}

/**
 * Low-poly puff geometry with baked bottom-to-top ambient vertex shading.
 */
function createShadedPuffGeometry(): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(1, 1);
  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Subtle organic puff perturbation.
    const wobble = 1.0 + 0.1 * Math.sin(x * 3.1 + y * 2.4) * Math.cos(z * 2.9);
    pos.setXYZ(i, x * wobble, y * wobble, z * wobble);

    const shade = lerp(0.58, 1.08, clamp01((y + 1) * 0.5));
    const idx = i * 3;
    colors[idx] = shade;
    colors[idx + 1] = shade;
    colors[idx + 2] = shade;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Beveled slab segment geometry with darkened outer crust edges for lava streams.
 */
function createLavaSegmentGeometry(): THREE.BufferGeometry {
  const geom = new THREE.BoxGeometry(1, 0.72, 1, 2, 1, 1);
  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    // Slightly crown the molten center and taper edges toward terrain.
    const edgeFactor = Math.abs(x) * 2;
    const adjustedY = y > 0 ? y * lerp(1.15, 0.62, edgeFactor) : y;
    pos.setY(i, adjustedY);

    const coreBright = lerp(1.08, 0.42, edgeFactor);
    const idx = i * 3;
    colors[idx] = coreBright;
    colors[idx + 1] = coreBright * lerp(1.0, 0.68, edgeFactor);
    colors[idx + 2] = coreBright * lerp(0.95, 0.45, edgeFactor);
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function positiveMod(value: number, mod: number): number {
  const r = value % mod;
  return r < 0 ? r + mod : r;
}

function wrapCentered(value: number, span: number): number {
  const half = span * 0.5;
  return positiveMod(value + half, span) - half;
}
