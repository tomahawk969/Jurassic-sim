import { ForestLight } from './forestLight';
import { createScree, surfaceSampler } from './scree';
import { createSurfaceTile, groundMaterial } from './surface';
import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  TerrainBiomeZone,
  TerrainSample,
  WorldBounds,
} from '../data/types';

export const WORLD_SIZE = 500;
export const WORLD_HALF_SIZE = 250;
export const DEFAULT_WATER_LEVEL = 6.0;

const CHUNK_GRID_COUNT = 4;
const RIVER_SEGMENTS = 112;
const NORMAL_SAMPLE_STEP = 0.45;

const QUALITY_GRID_SIZE: Record<QualityLevel, number> = {
  low: 128,
  medium: 192,
  high: 256,
};

export interface RiverPathNode {
  readonly x: number;
  readonly z: number;
  readonly tx: number;
  readonly tz: number;
  readonly halfWidth: number;
  readonly bedDepth: number;
  readonly t: number;
}

export interface VolcanoInfo {
  readonly x: number;
  readonly z: number;
  readonly baseRadius: number;
  readonly rimRadius: number;
  readonly summitY: number;
  readonly calderaFloorY: number;
  readonly notchAngle: number;
}

interface RiverNode {
  x: number;
  z: number;
  tx: number;
  tz: number;
  halfWidth: number;
  bedDepth: number;
  curvature: number;
  t: number;
}

interface RiverProjection {
  distance: number;
  signedDist: number;
  t: number;
  tx: number;
  tz: number;
  halfWidth: number;
  bedDepth: number;
  curvature: number;
}

interface VolcanoSurfaceMetrics {
  active: boolean;
  q: number;
  rEff: number;
  gully: number;
  ridge: number;
  rimBand: number;
  breach: number;
  benchRiser: number;
}

/**
 * Deterministic 2D gradient noise with quintic interpolation for C2-continuous
 * terrain elevation and analytical finite-difference normals.
 */
class Noise2D {
  private readonly perm = new Uint8Array(512);

  private static readonly GRAD_X = [1, -1, 1, -1, 1, -1, 0, 0];
  private static readonly GRAD_Y = [1, 1, -1, -1, 0, 0, 1, -1];

  constructor(rng: SeededRandom) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) {
      p[i] = i;
    }
    for (let i = 255; i > 0; i -= 1) {
      const j = rng.int(0, i);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i += 1) {
      this.perm[i] = p[i & 255];
    }
  }

  sample(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;

    const X = xi & 255;
    const Y = yi & 255;

    const u = fade(xf);
    const v = fade(yf);

    const aa = this.perm[this.perm[X] + Y] & 7;
    const ab = this.perm[this.perm[X] + Y + 1] & 7;
    const ba = this.perm[this.perm[X + 1] + Y] & 7;
    const bb = this.perm[this.perm[X + 1] + Y + 1] & 7;

    const x1 = lerp(
      Noise2D.GRAD_X[aa] * xf + Noise2D.GRAD_Y[aa] * yf,
      Noise2D.GRAD_X[ba] * (xf - 1) + Noise2D.GRAD_Y[ba] * yf,
      u,
    );
    const x2 = lerp(
      Noise2D.GRAD_X[ab] * xf + Noise2D.GRAD_Y[ab] * (yf - 1),
      Noise2D.GRAD_X[bb] * (xf - 1) + Noise2D.GRAD_Y[bb] * (yf - 1),
      u,
    );

    return lerp(x1, x2, v);
  }

  fbm(x: number, y: number, octaves: number, lacunarity = 2.02, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;

    for (let i = 0; i < octaves; i += 1) {
      sum += this.sample(x * freq, y * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }

    return norm > 0 ? sum / norm : 0;
  }

  ridged(x: number, y: number, octaves: number, lacunarity = 2.1, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;

    for (let i = 0; i < octaves; i += 1) {
      const n = 1 - Math.abs(this.sample(x * freq, y * freq));
      sum += n * n * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }

    return norm > 0 ? sum / norm : 0;
  }
}

/**
 * Generates and manages the deterministic 500x500m Mesozoic valley terrain,
 * including surrounding hills, a volcano with caldera, a meandering river,
 * a central lake, era-driven soil palettes, and 4x4 chunked Three.js meshes
 * with seamless vertex normals.
 */
export class TerrainSystem {
  readonly group = new THREE.Group();
  readonly seed: string;
  readonly bounds: WorldBounds = {
    size: WORLD_SIZE,
    halfSize: WORLD_HALF_SIZE,
    minX: -WORLD_HALF_SIZE,
    maxX: WORLD_HALF_SIZE,
    minZ: -WORLD_HALF_SIZE,
    maxZ: WORLD_HALF_SIZE,
  };
  readonly waterLevel = DEFAULT_WATER_LEVEL;
  private waterLevelOffset = 0;

  private readonly baseNoise: Noise2D;
  private readonly ridgeNoise: Noise2D;
  private readonly detailNoise: Noise2D;
  private readonly moistureNoise: Noise2D;

  // Macro landform parameters derived strictly from `seed`.
  private readonly lakeX: number;
  private readonly lakeZ: number;
  private readonly lakeRadius: number;
  private readonly lakeMaxDepth: number;
  private readonly lakeLobePhase: number;
  private readonly lakeLobePhase2: number;

  private readonly volcanoX: number;
  private readonly volcanoZ: number;
  private readonly volcanoBaseRadius: number;
  private readonly volcanoRimRadius: number;
  private readonly volcanoConeAmplitude: number;
  private readonly volcanoCalderaDepth: number;
  private readonly volcanoNotchAngle: number;
  private readonly volcanoAxisCos: number;
  private readonly volcanoAxisSin: number;
  private readonly volcanoButtressAngle: number;
  private readonly volcanoCragPhase: number;
  private readonly volcanoSummitPos: THREE.Vector3;

  private readonly riverNodes: RiverNode[] = [];
  private readonly riverChunks: Array<{
    start: number;
    end: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }> = [];
  private readonly riverChunkDistSq = new Float64Array(8);
  private riverMinX = 0;
  private riverMaxX = 0;
  private riverMinZ = 0;
  private riverMaxZ = 0;

  private readonly spawnPoint: THREE.Vector3;

  private readonly detailTexture: THREE.DataTexture;
  readonly forestLight = new ForestLight();
  sampleSurface!: ReturnType<typeof surfaceSampler>;
  private readonly shoreline = { value: DEFAULT_WATER_LEVEL };
  private readonly material: THREE.MeshStandardMaterial;
  private scree?: ReturnType<typeof createScree>;
  private chunkMeshes: THREE.Mesh[] = [];
  private currentGridSize = 0;

  // Scratch structs/vectors and resolved era soil palette to avoid per-vertex allocations.
  private readonly scratchColor = new THREE.Color();
  private readonly riverProjScratch: RiverProjection = {
    distance: 0,
    signedDist: 0,
    t: 0,
    tx: 0,
    tz: 0,
    halfWidth: 12,
    bedDepth: 4.8,
    curvature: 0,
  };
  private readonly volcanoMetrics: VolcanoSurfaceMetrics = {
    active: false,
    q: 1,
    rEff: 0,
    gully: 0,
    ridge: 0,
    rimBand: 0,
    breach: 0,
    benchRiser: 0,
  };
  private readonly colorWaterbed: THREE.Color;
  private readonly colorShore: THREE.Color;
  private readonly colorValleyLow: THREE.Color;
  private readonly colorValleyDry: THREE.Color;
  private readonly colorHill: THREE.Color;
  private readonly colorRock: THREE.Color;
  private readonly colorVolcano: THREE.Color;
  private readonly colorCaldera: THREE.Color;

  constructor(seed: string, quality: QualityPresetConfig, era?: EraConfig) {
    this.seed = seed;
    this.group.name = era ? `Terrain_${era.id}` : 'JurassicTerrain';

    const palette = era?.soilPalette;
    this.colorWaterbed = palette ? new THREE.Color(palette.waterbed) : COLOR_WATERBED_SILT;
    this.colorShore = palette ? new THREE.Color(palette.shore) : COLOR_RIVER_SILT;
    this.colorValleyLow = palette ? new THREE.Color(palette.valleyLow) : COLOR_MOSS_LOAM;
    this.colorValleyDry = palette ? new THREE.Color(palette.valleyDry) : COLOR_WOODLAND_EARTH;
    this.colorHill = palette ? new THREE.Color(palette.hill) : COLOR_HILL_DEFAULT;
    this.colorRock = palette ? new THREE.Color(palette.rock) : COLOR_CLIFF_ROCK;
    this.colorVolcano = palette ? new THREE.Color(palette.volcano) : COLOR_VOLCANIC_BASALT;
    this.colorCaldera = palette ? new THREE.Color(palette.caldera) : COLOR_CALDERA_WARM;

    const rng = new SeededRandom(seed);
    this.baseNoise = new Noise2D(rng.fork('base'));
    this.ridgeNoise = new Noise2D(rng.fork('ridge'));
    this.detailNoise = new Noise2D(rng.fork('detail'));
    this.moistureNoise = new Noise2D(rng.fork('moisture'));

    // 1. Seeded central lagoon placement and deep bathymetry parameters (diameter 120-152m, depth 14-18m).
    const lakeRng = rng.fork('lake');
    this.lakeX = lakeRng.range(-16, 16);
    this.lakeZ = lakeRng.range(-16, 16);
    this.lakeRadius = lakeRng.range(60, 76);
    this.lakeMaxDepth = lakeRng.range(14.0, 18.0);
    this.lakeLobePhase = lakeRng.range(0, Math.PI * 2);
    this.lakeLobePhase2 = lakeRng.range(0, Math.PI * 2);

    // 2. Seeded volcano in one outer quadrant (148-172m from center).
    const volcanoRng = rng.fork('volcano');
    const volcanoAngle = volcanoRng.range(0, Math.PI * 2);
    const volcanoDist = volcanoRng.range(148, 172);
    this.volcanoX = Math.cos(volcanoAngle) * volcanoDist;
    this.volcanoZ = Math.sin(volcanoAngle) * volcanoDist;
    this.volcanoBaseRadius = volcanoRng.range(92, 106);
    this.volcanoRimRadius = volcanoRng.range(13.5, 16.5);
    const targetSummitHeight = volcanoRng.range(85.5, 92.0);
    this.volcanoCalderaDepth = volcanoRng.range(20.0, 24.5);
    this.volcanoNotchAngle = volcanoRng.range(0, Math.PI * 2);
    const volcanoAxisAngle = volcanoRng.range(0, Math.PI * 2);
    this.volcanoAxisCos = Math.cos(volcanoAxisAngle);
    this.volcanoAxisSin = Math.sin(volcanoAxisAngle);
    this.volcanoButtressAngle = this.volcanoNotchAngle + volcanoRng.range(1.65, 2.75);
    this.volcanoCragPhase = volcanoRng.range(0, Math.PI * 2);

    // Build meandering river before calibrating volcano summit & spawn point.
    this.buildRiverPath(rng.fork('river'), volcanoAngle);

    // Calibrate stratovolcano cone amplitude iteratively so the highest jagged rim crag
    // consistently lands inside ~85-93m across seeds and eras.
    let calibratedAmp = 76;
    this.volcanoConeAmplitude = calibratedAmp;
    for (let iter = 0; iter < 4; iter += 1) {
      const peakRimY = this.measureVolcanoPeakRimY();
      const delta = targetSummitHeight - peakRimY;
      calibratedAmp = Math.max(46, calibratedAmp + delta / 0.9);
      this.volcanoConeAmplitude = calibratedAmp;
      if (Math.abs(delta) < 0.08) {
        break;
      }
    }

    // Compute exact summit/crater rim coordinate for sky plume and camera framing.
    this.volcanoSummitPos = this.computeVolcanoSummit();

    // Precompute guaranteed dry, gentle-slope scenic spawn point.
    this.spawnPoint = this.computeRecommendedSpawnPoint();

    // Create shared procedural surface detail texture and terrain material.
    this.detailTexture = createSurfaceTile(rng.fork('surface-detail'));
    this.material = groundMaterial(
      this.detailTexture,
      this.shoreline,
      this.forestLight,
      era?.atmosphere.humidity ?? 0.82,
    );
    this.applyQuality(quality);
  }

  /**
   * Pure deterministic terrain elevation at world (x, z) in meters.
   * Identical across all quality presets.
   */
  getHeightAt(x: number, z: number): number {
    let height = this.evaluateValleyAndHills(x, z);
    height += this.evaluateVolcanoOffset(x, z);

    // Carve lake basin smoothly around lake center.
    const lakeInfluence = this.evaluateLakeHeight(x, z, height);
    height = lakeInfluence;

    // Carve meandering river channel and natural banks into the valley.
    height = this.evaluateRiverHeight(x, z, height);

    return height;
  }

  /**
   * Analytical central-difference surface normal from `getHeightAt`.
   * Guarantees zero normal seams across chunk boundaries.
   */
  getNormalAt(x: number, z: number, target?: THREE.Vector3): THREE.Vector3 {
    const out = target ?? new THREE.Vector3();
    const hL = this.getHeightAt(x - NORMAL_SAMPLE_STEP, z);
    const hR = this.getHeightAt(x + NORMAL_SAMPLE_STEP, z);
    const hD = this.getHeightAt(x, z - NORMAL_SAMPLE_STEP);
    const hU = this.getHeightAt(x, z + NORMAL_SAMPLE_STEP);

    const dx = (hR - hL) / (2 * NORMAL_SAMPLE_STEP);
    const dz = (hU - hD) / (2 * NORMAL_SAMPLE_STEP);

    return out.set(-dx, 1, -dz).normalize();
  }

  /**
   * Sets the seasonal water level offset in meters relative to baseline `waterLevel`.
   */
  setWaterLevelOffset(offset: number): void {
    this.waterLevelOffset = Number.isFinite(offset) ? offset : 0;
    this.shoreline.value = this.getEffectiveWaterLevel();
  }

  /**
   * Returns the current effective water surface elevation in meters.
   */
  getEffectiveWaterLevel(): number {
    return this.waterLevel + this.waterLevelOffset;
  }

  /**
   * Returns submerged water depth in meters (>= 0; 0 on dry land).
   */
  getWaterDepthAt(x: number, z: number): number {
    const height = this.getHeightAt(x, z);
    return Math.max(0, this.getEffectiveWaterLevel() - height);
  }

  /**
   * Samples elevation, water depth, slope, moisture, and biome zone at (x, z).
   */
  sampleAt(x: number, z: number): TerrainSample {
    const height = this.getHeightAt(x, z);
    const normal = this.getNormalAt(x, z);
    const slope = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
    const effectiveWaterLevel = this.getEffectiveWaterLevel();
    const waterDepth = Math.max(0, effectiveWaterLevel - height);
    const moisture = this.evaluateMoisture(x, z, height, waterDepth, slope, effectiveWaterLevel);
    const biomeZone = this.classifyBiomeZone(x, z, height, waterDepth, effectiveWaterLevel);

    return {
      height,
      waterLevel: effectiveWaterLevel,
      waterDepth,
      slope,
      moisture,
      biomeZone,
    };
  }

  /**
   * Returns the world-space position of the volcano summit / crater mouth.
   */
  getVolcanoSummit(): THREE.Vector3 {
    return this.volcanoSummitPos.clone();
  }

  /**
   * Returns read-only geometric parameters of the volcano cone and caldera.
   */
  getVolcanoInfo(): VolcanoInfo {
    return {
      x: this.volcanoX,
      z: this.volcanoZ,
      baseRadius: this.volcanoBaseRadius,
      rimRadius: this.volcanoRimRadius,
      summitY: this.volcanoSummitPos.y,
      calderaFloorY: this.getHeightAt(this.volcanoX, this.volcanoZ),
      notchAngle: this.volcanoNotchAngle,
    };
  }

  /**
   * Returns the ordered highland-to-lake river centerline nodes.
   */
  getRiverPath(): readonly RiverPathNode[] {
    return this.riverNodes;
  }

  /**
   * Returns the resolved linear RGB terrain soil palette colors for this era.
   */
  getSoilPalette(): {
    waterbed: THREE.Color;
    shore: THREE.Color;
    valleyLow: THREE.Color;
    valleyDry: THREE.Color;
    hill: THREE.Color;
    rock: THREE.Color;
    volcano: THREE.Color;
    caldera: THREE.Color;
  } {
    return {
      waterbed: this.colorWaterbed,
      shore: this.colorShore,
      valleyLow: this.colorValleyLow,
      valleyDry: this.colorValleyDry,
      hill: this.colorHill,
      rock: this.colorRock,
      volcano: this.colorVolcano,
      caldera: this.colorCaldera,
    };
  }

  /**
   * Returns the central lake center and nominal radius in meters.
   */
  getLakeInfo(): { center: THREE.Vector2; radius: number } {
    return {
      center: new THREE.Vector2(this.lakeX, this.lakeZ),
      radius: this.lakeRadius,
    };
  }

  /**
   * Returns true if world coordinate (x, z) lies inside the carved river or
   * upper waterfall cascade channel (including highland headwater reaches above waterLevel).
   */
  isInRiverChannel(x: number, z: number, margin = 1.2): boolean {
    const river = this.projectOntoRiver(x, z);
    if (river === null || river.t < 0.03) {
      return false;
    }
    return river.distance <= river.halfWidth + margin;
  }

  /**
   * Returns slow natural water flow velocity in world XZ (m/s):
   * non-zero along the river channel toward the lake, gentle drift inside the lake.
   */
  getRiverFlowAt(x: number, z: number, target?: THREE.Vector2): THREE.Vector2 {
    const out = target ?? new THREE.Vector2();
    const height = this.getHeightAt(x, z);

    // Dry land above subtle shoreline margin has no water flow.
    if (height > this.getEffectiveWaterLevel() + 0.35) {
      return out.set(0, 0);
    }

    let riverX = 0;
    let riverZ = 0;
    let riverMask = 0;

    const river = this.projectOntoRiver(x, z);
    if (river !== null && river.t > 0.06 && river.t < 0.92) {
      const channelReach = river.halfWidth * 1.45;
      if (river.distance < channelReach) {
        const bankFade = 1 - smoothstep(river.halfWidth * 0.65, channelReach, river.distance);
        const mouthFade = 1 - smoothstep(0.76, 0.92, river.t);
        riverMask = bankFade * mouthFade;
        const speed = 1.15 * riverMask;
        riverX = river.tx * speed;
        riverZ = river.tz * speed;
      }
    }

    let lakeX = 0;
    let lakeZ = 0;
    const dx = x - this.lakeX;
    const dz = z - this.lakeZ;
    const dist = Math.hypot(dx, dz);
    if (dist < this.lakeRadius * 1.18) {
      const edgeFade = 1 - smoothstep(this.lakeRadius * 0.65, this.lakeRadius * 1.18, dist);
      // Gentle clockwise lake circulation plus slight outward diffusion.
      const inv = dist > 0.5 ? 1 / dist : 0;
      const swirlX = -dz * inv;
      const swirlZ = dx * inv;
      const speed = 0.16 * edgeFade;
      lakeX = swirlX * speed + 0.03 * edgeFade;
      lakeZ = swirlZ * speed + 0.02 * edgeFade;
    }

    const lakeBlend = 1 - riverMask;
    return out.set(riverX + lakeX * lakeBlend, riverZ + lakeZ * lakeBlend);
  }

  /**
   * Returns a guaranteed dry, gentle-slope scenic overlook facing the lake,
   * river valley, and volcano.
   */
  getRecommendedSpawnPoint(): THREE.Vector3 {
    return this.spawnPoint.clone();
  }

  /**
   * Updates terrain mesh vertex density when quality preset changes.
   * Cleanly disposes previous chunk geometries before rebuilding.
   */
  applyQuality(quality: QualityPresetConfig): void {
    const targetGridSize = QUALITY_GRID_SIZE[quality.level];
    if (targetGridSize === this.currentGridSize && this.chunkMeshes.length > 0) {
      return;
    }

    this.disposeChunkMeshes();
    this.currentGridSize = targetGridSize;
    this.buildChunkMeshes(targetGridSize);
    this.sampleSurface = surfaceSampler(this.chunkMeshes, targetGridSize, WORLD_SIZE);
    this.scree = createScree(
      this.seed,
      this.sampleSurface,
      WORLD_SIZE,
      this.waterLevel,
      this.colorRock,
      quality.level === 'high' ? 1600 : quality.level === 'medium' ? 950 : 400,
    );
    this.group.add(this.scree);
  }

  /**
   * Releases all chunk geometries, material, and procedural detail texture.
   */
  dispose(): void {
    this.disposeChunkMeshes();
    this.material.dispose();
    this.detailTexture.dispose();
    this.forestLight.contact.dispose();
  }

  private buildRiverPath(rng: SeededRandom, volcanoAngle: number): void {
    // Place river headwaters in the highlands opposite/beside the volcano.
    const riverAngle = volcanoAngle + rng.range(1.75, 2.95);
    const sourceDist = rng.range(212, 232);
    const startX = Math.cos(riverAngle) * sourceDist;
    const startZ = Math.sin(riverAngle) * sourceDist;
    const endX = this.lakeX;
    const endZ = this.lakeZ;

    const dirX = endX - startX;
    const dirZ = endZ - startZ;
    const totalLen = Math.hypot(dirX, dirZ) || 1;
    const perpX = -dirZ / totalLen;
    const perpZ = dirX / totalLen;

    const phase1 = rng.range(0, Math.PI * 2);
    const phase2 = rng.range(0, Math.PI * 2);
    const amp1 = rng.range(11, 17);
    const amp2 = rng.range(2.0, 3.8);
    const baseHalfWidth = rng.range(26.0, 38.0);
    const baseDepth = rng.range(8.2, 11.8);

    const rawPoints: Array<{ x: number; z: number; t: number }> = [];
    for (let i = 0; i <= RIVER_SEGMENTS; i += 1) {
      const t = i / RIVER_SEGMENTS;
      const envelope = Math.sin(t * Math.PI);
      const meander =
        (Math.sin(t * Math.PI * 2.2 + phase1) * amp1 + Math.sin(t * Math.PI * 3.8 + phase2) * amp2) *
        envelope;

      const px = startX + dirX * t + perpX * meander;
      const pz = startZ + dirZ * t + perpZ * meander;
      rawPoints.push({ x: px, z: pz, t });
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    // Precompute signed meander curvature along the river so outer bends carve steep
    // cut-banks while inner bends form gentle gravelly/sandy point bars.
    const nodeCount = rawPoints.length;
    const rawCurvatures = new Float32Array(nodeCount);
    const tangentsX = new Float32Array(nodeCount);
    const tangentsZ = new Float32Array(nodeCount);

    for (let i = 0; i < nodeCount; i += 1) {
      const curr = rawPoints[i];
      const prev = rawPoints[Math.max(0, i - 1)];
      const next = rawPoints[Math.min(nodeCount - 1, i + 1)];

      const txRaw = next.x - prev.x;
      const tzRaw = next.z - prev.z;
      const tLen = Math.hypot(txRaw, tzRaw) || 1;
      const tx = txRaw / tLen;
      const tz = tzRaw / tLen;
      tangentsX[i] = tx;
      tangentsZ[i] = tz;

      if (i > 0 && i < nodeCount - 1) {
        const inX = curr.x - prev.x;
        const inZ = curr.z - prev.z;
        const outX = next.x - curr.x;
        const outZ = next.z - curr.z;
        const inLen = Math.hypot(inX, inZ);
        const outLen = Math.hypot(outX, outZ);
        if (inLen > 1e-4 && outLen > 1e-4) {
          const dTx = outX / outLen - inX / inLen;
          const dTz = outZ / outLen - inZ / inLen;
          const ds = 0.5 * (inLen + outLen);
          // Positive when turning toward left normal N = (-tz, tx) => +N side is inner point bar.
          rawCurvatures[i] = (dTx * -tz + dTz * tx) / Math.max(1.0, ds);
        }
      }
    }

    // Two binomial smoothing passes keep bank asymmetry C1-continuous along the meander.
    let curvA = rawCurvatures;
    let curvB = new Float32Array(nodeCount);
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < nodeCount; i += 1) {
        const iM2 = Math.max(0, i - 2);
        const iM1 = Math.max(0, i - 1);
        const iP1 = Math.min(nodeCount - 1, i + 1);
        const iP2 = Math.min(nodeCount - 1, i + 2);
        curvB[i] =
          (curvA[iM2] + 4 * curvA[iM1] + 6 * curvA[i] + 4 * curvA[iP1] + curvA[iP2]) / 16;
      }
      const tmp = curvA;
      curvA = curvB;
      curvB = tmp;
    }

    this.riverNodes.length = 0;
    let maxHalfWidth = baseHalfWidth;
    for (let i = 0; i < nodeCount; i += 1) {
      const curr = rawPoints[i];
      // Narrower highland headwater gorge (t < 0.22) widening smoothly into a 52-76m valley channel
      // and flaring cleanly into the central lagoon mouth.
      const widthScale =
        0.48 + 0.48 * smoothstep(0.08, 0.34, curr.t) + 0.14 * smoothstep(0.72, 0.98, curr.t);
      const halfWidth = baseHalfWidth * widthScale;
      const bedDepth = baseDepth * (0.94 + 0.08 * smoothstep(0.18, 0.86, curr.t));
      const normalizedCurvature = Math.tanh(curvA[i] * 24.0);

      if (halfWidth > maxHalfWidth) {
        maxHalfWidth = halfWidth;
      }

      this.riverNodes.push({
        x: curr.x,
        z: curr.z,
        tx: tangentsX[i],
        tz: tangentsZ[i],
        halfWidth,
        bedDepth,
        curvature: normalizedCurvature,
        t: curr.t,
      });

      if (curr.x < minX) minX = curr.x;
      if (curr.x > maxX) maxX = curr.x;
      if (curr.z < minZ) minZ = curr.z;
      if (curr.z > maxZ) maxZ = curr.z;
    }

    const pad = Math.ceil(maxHalfWidth * 2.75 + 28);
    this.riverMinX = minX - pad;
    this.riverMaxX = maxX + pad;
    this.riverMinZ = minZ - pad;
    this.riverMaxZ = maxZ + pad;

    // Partition river segments into 8 exact AABB sub-chains for fast exact projection queries.
    this.riverChunks.length = 0;
    const segCount = nodeCount - 1;
    const chunkCount = 8;
    const segsPerChunk = Math.ceil(segCount / chunkCount);
    for (let c = 0; c < chunkCount; c += 1) {
      const start = c * segsPerChunk;
      if (start >= segCount) break;
      const end = Math.min(segCount, start + segsPerChunk);
      let cMinX = Infinity;
      let cMaxX = -Infinity;
      let cMinZ = Infinity;
      let cMaxZ = -Infinity;
      for (let i = start; i <= end; i += 1) {
        const n = this.riverNodes[i];
        if (n.x < cMinX) cMinX = n.x;
        if (n.x > cMaxX) cMaxX = n.x;
        if (n.z < cMinZ) cMinZ = n.z;
        if (n.z > cMaxZ) cMaxZ = n.z;
      }
      this.riverChunks.push({
        start,
        end,
        minX: cMinX,
        maxX: cMaxX,
        minZ: cMinZ,
        maxZ: cMaxZ,
      });
    }
  }

  private sampleDrainageGully(x: number, z: number, warpX: number, warpZ: number): number {
    const lx = x - this.lakeX;
    const lz = z - this.lakeZ;
    const lakeDist = Math.hypot(lx, lz);
    const basinDrainMask = smoothstep(this.lakeRadius * 0.88, this.lakeRadius * 1.38, lakeDist);
    if (basinDrainMask <= 0.001) {
      return 0;
    }

    // Dendritic valley wash network carved along inverted-ridge zero contours.
    const gx = x * 0.021 + warpX * 0.042;
    const gz = z * 0.021 + warpZ * 0.042;
    const washDist = Math.abs(this.ridgeNoise.sample(gx + 5.7, gz - 3.9));
    const dendriticGully = Math.pow(1 - smoothstep(0.0, 0.21, washDist), 1.65);

    // Radial tributary rills converging from foothills toward the lake basin (seam-free).
    const invL = 1 / Math.max(1, lakeDist);
    const lux = lx * invL;
    const luz = lz * invL;
    const rillDist = Math.abs(
      this.detailNoise.sample(lux * 5.2 + warpX * 0.032, luz * 5.2 + warpZ * 0.032),
    );
    const radialGully = Math.pow(1 - smoothstep(0.0, 0.22, rillDist), 1.8);

    return Math.min(1, dendriticGully * 0.78 + radialGully * 0.58) * basinDrainMask;
  }

  private evaluateValleyAndHills(x: number, z: number): number {
    // Low-frequency domain warp keeps rim ridges organic rather than circular.
    const warpX = this.baseNoise.fbm(x * 0.0065 + 11.3, z * 0.0065 - 4.7, 2) * 18;
    const warpZ = this.baseNoise.fbm(x * 0.0065 - 7.1, z * 0.0065 + 15.9, 2) * 18;

    const rx = (x + warpX) * 0.97;
    const rz = (z + warpZ) * 1.03;
    const radialDist = Math.hypot(rx, rz);

    // Multi-scale valley floor relief: broad swells, medium undulations, and ground hummocks.
    const valleyRolls = this.baseNoise.fbm(x * 0.011, z * 0.011, 4) * 4.1;
    const valleyDetail = this.detailNoise.fbm(x * 0.036, z * 0.036, 3) * 1.05;
    const hummocks = this.detailNoise.fbm(x * 0.074 + 19.4, z * 0.074 - 13.7, 2) * 0.44;
    const rawValley = 10.6 + valleyRolls;

    // Surrounding hills rising smoothly around the outer valley rim (28-55m).
    const rimMask = smoothstep(126, 232, radialDist);
    const outerFloorBoost = smoothstep(208, 250, radialDist) * 7.0;
    const ridgeSignal = this.ridgeNoise.ridged(x * 0.0085 + 3.2, z * 0.0085 - 2.1, 4);
    const hillMass = 13.5 + ridgeSignal * 22.5 + Math.max(0, valleyRolls) * 0.9;

    // Subtle Morrison Formation alluvial terraces (smooth C-infinity stepped benches).
    const valleyAboveWater = Math.max(0, rawValley - (this.waterLevel + 0.9));
    const terracePhaseWarp = this.baseNoise.sample(x * 0.014 + 4.1, z * 0.014 - 8.3) * 0.34;
    const terraceStep = 3.25;
    const terraceU = valleyAboveWater / terraceStep + terracePhaseWarp;
    const terraceMask =
      (1 - rimMask * 0.72) *
      smoothstep(0.6, 2.5, valleyAboveWater) *
      (1 - smoothstep(10.5, 16.0, valleyAboveWater));
    const terraceWave =
      -(
        (0.64 * Math.sin(terraceU * Math.PI * 2)) / (Math.PI * 2) +
        (0.13 * Math.sin(terraceU * Math.PI * 4)) / (Math.PI * 4)
      ) *
      terraceStep *
      terraceMask;

    // Subtle sedimentary sandstone benches across the surrounding upland foothills.
    const hillStrataU = (rimMask * hillMass) / 6.2 + terracePhaseWarp * 0.6;
    const hillBenches =
      -((0.44 * Math.sin(hillStrataU * Math.PI * 2)) / (Math.PI * 2)) *
      6.2 *
      smoothstep(0.18, 0.72, rimMask);

    let height =
      rawValley +
      terraceWave +
      valleyDetail * (1 - rimMask * 0.25) +
      hummocks * (1 - rimMask * 0.35) +
      rimMask * hillMass +
      hillBenches +
      outerFloorBoost;

    // Eroded drainage gullies draining down-slope toward the central basin/river.
    const gully = this.sampleDrainageGully(x, z, warpX, warpZ);
    if (gully > 0.001) {
      const rawGullyDepth = gully * (0.95 + rimMask * 1.45);
      // Keep inland drainage washes strictly above dry valley floor margin.
      const dryMargin = Math.max(0, height - (this.waterLevel + 0.85));
      height -= Math.min(rawGullyDepth, dryMargin * 0.62);
    }

    return height;
  }

  private evaluateVolcanoOffset(x: number, z: number): number {
    return this.evaluateVolcanoInternal(x, z, false);
  }

  private evaluateVolcanoInternal(x: number, z: number, recordMetrics: boolean): number {
    const dx = x - this.volcanoX;
    const dz = z - this.volcanoZ;
    const r = Math.hypot(dx, dz);
    const maxInfluence = this.volcanoBaseRadius * 1.42;
    if (r >= maxInfluence) {
      if (recordMetrics) {
        this.volcanoMetrics.active = false;
      }
      return 0;
    }

    const rSafe = Math.max(1e-4, r);
    const ux = dx / rSafe;
    const uz = dz / rSafe;
    const angle = Math.atan2(dz, dx);

    // Keep the caldera interior anchored on (volcanoX, volcanoZ) while domain-warping
    // and buttressing the outer stratovolcano edifice into a craggy asymmetric silhouette.
    const warpBlend = smoothstep(this.volcanoRimRadius * 0.8, this.volcanoRimRadius * 2.2, r);
    const vwX = this.baseNoise.fbm(x * 0.016 + 31.4, z * 0.016 - 17.2, 2) * 9.5 * warpBlend;
    const vwZ = this.baseNoise.fbm(x * 0.016 - 22.8, z * 0.016 + 9.6, 2) * 9.5 * warpBlend;
    const wdx = dx + vwX;
    const wdz = dz + vwZ;

    // Primary tectonic elongation + secondary parasitic buttress shoulder.
    const uAxis = wdx * this.volcanoAxisCos + wdz * this.volcanoAxisSin;
    const vAxis = -wdx * this.volcanoAxisSin + wdz * this.volcanoAxisCos;
    const stretchU = lerp(1.0, 0.88, warpBlend);
    const stretchV = lerp(1.0, 1.11, warpBlend);
    const buttressAlign = Math.max(0, Math.cos(angle - this.volcanoButtressAngle));
    const buttressExpand = Math.pow(buttressAlign, 2.4) * 0.11 * warpBlend;

    const rEff = Math.hypot(uAxis * stretchU, vAxis * stretchV) * (1 - buttressExpand);
    const q = rEff / this.volcanoBaseRadius;
    if (q >= 1) {
      if (recordMetrics) {
        this.volcanoMetrics.active = false;
      }
      return 0;
    }

    const outerFade = 1 - smoothstep(this.volcanoBaseRadius * 1.24, maxInfluence, r);
    const coneProfile = Math.pow(1 - q, 2.35) * (1 + 2.35 * q);
    const coneHeight = this.volcanoConeAmplitude * coneProfile;

    // Gentle organic lava-flow undulations along mid-flanks (avoiding harsh horizontal stair-stepping).
    const flowPhaseOffset = this.baseNoise.fbm(ux * 2.6 + 5.2, uz * 2.6 - 3.8, 2) * 2.4;
    const benchStepH = 22.0;
    const benchU = coneHeight / benchStepH + flowPhaseOffset;
    const midFlankMask = smoothstep(0.22, 0.42, q) * (1 - smoothstep(0.64, 0.88, q));
    const lavaBenches =
      -((0.14 * Math.sin(benchU * Math.PI * 2)) / (Math.PI * 2)) * benchStepH * midFlankMask;

    // Deep radial erosion ravines (barrancos) and sharp basalt spine ridges (~8.5-11m relief).
    const twist = this.baseNoise.fbm(x * 0.017 + 7.4, z * 0.017 - 11.2, 2) * 0.38 * q;
    const cosT = Math.cos(twist);
    const sinT = Math.sin(twist);
    const rxDir = ux * cosT - uz * sinT;
    const rzDir = ux * sinT + uz * cosT;

    const spinePrimary = this.ridgeNoise.ridged(
      rxDir * 3.85 + q * 1.15 + 2.3,
      rzDir * 3.85 + q * 1.15 - 1.7,
      4,
    );
    const spineSecondary = this.ridgeNoise.ridged(
      rxDir * 7.2 - q * 1.5 - 4.1,
      rzDir * 7.2 + q * 1.5 + 3.4,
      3,
    );

    const barrancoSample = Math.abs(
      this.detailNoise.sample(rxDir * 4.7 + q * 0.85 + 1.1, rzDir * 4.7 - q * 0.85 - 2.6),
    );
    const barrancoSub = Math.abs(
      this.baseNoise.sample(rxDir * 8.4 - q * 1.1 - 3.3, rzDir * 8.4 + q * 1.1 + 1.9),
    );
    const barrancoCarve =
      Math.pow(1 - smoothstep(0.0, 0.34, barrancoSample), 2.15) * 0.85 +
      Math.pow(1 - smoothstep(0.0, 0.28, barrancoSub), 2.3) * 0.42;

    const coneSlopeNorm = clamp01(q * Math.pow(1 - q, 1.35) * 4.9);
    const flankMask =
      smoothstep(this.volcanoRimRadius * 0.88, this.volcanoRimRadius * 1.85, rEff) *
      (1 - smoothstep(0.75, 0.98, q)) *
      (0.3 + 0.7 * coneSlopeNorm);

    const ridgePush = (spinePrimary - 0.52) * 8.6 + (spineSecondary - 0.52) * 3.2;
    const ravineCut = barrancoCarve * 5.2;
    const microCrag = (this.detailNoise.ridged(x * 0.058, z * 0.058, 2) - 0.48) * 1.65;
    const flankRelief = (ridgePush - ravineCut + microCrag) * flankMask;

    // Rugged recessed caldera bowl at the summit.
    const sigma = this.volcanoRimRadius * 0.62;
    const rNorm = rEff / sigma;
    const calderaEnvelope = Math.exp(-0.5 * rNorm * rNorm);
    const floorCrag = this.detailNoise.fbm(x * 0.085, z * 0.085, 2) * 1.1;
    const caldera = this.volcanoCalderaDepth * calderaEnvelope - floorCrag * calderaEnvelope;

    // Deeper breached caldera notch & upper avalanche chute (masked off inner floor).
    const notchAlign = Math.max(0, Math.cos(angle - this.volcanoNotchAngle));
    const breachProfile = Math.pow(notchAlign, 3.0);
    const breachOuterMask = smoothstep(this.volcanoRimRadius * 0.76, this.volcanoRimRadius * 1.06, rEff);
    const breachRadial =
      Math.exp(-Math.pow((rEff - this.volcanoRimRadius * 1.12) / 6.8, 2)) * 0.88 +
      Math.exp(-Math.pow((rEff - this.volcanoRimRadius * 1.85) / 10.5, 2)) * 0.36;
    const rimBreach = breachProfile * breachOuterMask * breachRadial * 10.4;

    // Jagged multi-crag caldera rim (uneven crown with peaks & saddles; damped inside breach).
    const rimBand = Math.exp(-Math.pow((rEff - this.volcanoRimRadius) / 5.8, 2));
    const cragField =
      this.ridgeNoise.ridged(ux * 2.5 + 4.1, uz * 2.5 - 2.9, 3) * 0.62 +
      (Math.sin(angle * 3 + this.volcanoCragPhase) * 0.5 + 0.5) * 0.22 +
      (Math.sin(angle * 5 - this.volcanoCragPhase * 1.6) * 0.5 + 0.5) * 0.16;
    const rimCrags = (cragField - 0.46) * 11.2 * rimBand * (1 - breachProfile * 0.78);

    if (recordMetrics) {
      this.volcanoMetrics.active = true;
      this.volcanoMetrics.q = q;
      this.volcanoMetrics.rEff = rEff;
      this.volcanoMetrics.gully = clamp01(barrancoCarve * flankMask * 1.15);
      this.volcanoMetrics.ridge = clamp01(
        smoothstep(0.56, 0.9, spinePrimary * 0.72 + spineSecondary * 0.28) * flankMask,
      );
      this.volcanoMetrics.rimBand = rimBand;
      this.volcanoMetrics.breach = clamp01(breachProfile * breachRadial);
      this.volcanoMetrics.benchRiser = clamp01(-Math.cos(benchU * Math.PI * 2) * 0.5 + 0.5) * midFlankMask;
    }

    const total = (coneHeight + lavaBenches + flankRelief + rimCrags - caldera - rimBreach) * outerFade;
    return Math.max(0, total);
  }

  private evaluateLakeHeight(x: number, z: number, currentHeight: number): number {
    const dx = x - this.lakeX;
    const dz = z - this.lakeZ;
    const rawDist = Math.hypot(dx, dz);
    const influenceRadius = (this.lakeRadius + 10) * 1.46;
    if (rawDist >= influenceRadius) {
      return currentHeight;
    }

    const angle = Math.atan2(dz, dx);
    const shorePerturb =
      Math.sin(angle * 3 + this.lakeLobePhase) * 3.8 +
      Math.sin(angle * 5 + this.lakeLobePhase2) * 2.1 +
      this.detailNoise.sample(x * 0.035, z * 0.035) * 3.0;
    const effectiveRadius = Math.max(24, this.lakeRadius + shorePerturb);

    const outerRadius = effectiveRadius * 1.44;
    if (rawDist >= outerRadius) {
      return currentHeight;
    }

    const u = rawDist / effectiveRadius;
    const microBed = this.detailNoise.sample(x * 0.06, z * 0.06) * 0.18;

    // 3-tier lagoon bathymetry:
    // 1. Abyssal central lagoon bowl (14-18m deep, down to y = -12m) for aquatic megafauna
    // 2. Mid-depth rocky/kelp shelf (2.0-6.0m deep) across u = 0.46..0.78
    // 3. Gentle shallow littoral shelf (0-1.5m deep) along outer rim for reeds, lily pads,
    //    basking sandbars, shoreline drinking, and First-Person wading (MAX_WADE_DEPTH = 0.65m).
    const midShelfDepth = 4.2;
    const littoralDepth = 1.25;
    const abyssToMidT = smoothstep(0.24, 0.56, u);
    const midToShoreShelfT = smoothstep(0.58, 0.84, u);
    const abyssDepth = lerp(this.lakeMaxDepth, midShelfDepth, abyssToMidT);
    const bedDepth = lerp(abyssDepth, littoralDepth, midToShoreShelfT);
    const targetBedHeight = this.waterLevel - bedDepth + microBed * (1 - smoothstep(0.86, 1.15, u));

    const shoreRise = smoothstep(0.80, 1.14, u);
    const shapedLakeHeight = lerp(targetBedHeight, this.waterLevel + 0.45, shoreRise);

    const carveWeight = 1 - smoothstep(0.90, 1.42, u);
    if (carveWeight <= 0) {
      return currentHeight;
    }

    const blended = lerp(currentHeight, shapedLakeHeight, carveWeight);
    return Math.min(currentHeight, blended);
  }

  private evaluateRiverFordFactor(
    t: number,
    signedDist = 0,
    channelHalfWidth = 28,
    x = 0,
    z = 0,
  ): number {
    const crossFrac = Math.max(-1.35, Math.min(1.35, signedDist / Math.max(8, channelHalfWidth)));
    // Subtle single-curve meander bar skew across the channel around t ≈ 0.54.
    const baseT = t + crossFrac * 0.028 + crossFrac * crossFrac * 0.012;
    // Fast reject: max |noiseShift * noiseWeight| + |barWobble| < 0.056;
    // profile is identically 0 beyond d >= 0.055 from 0.54.
    if (Math.abs(baseT - 0.54) >= 0.115) {
      return 0;
    }

    const absCross = crossFrac < 0 ? -crossFrac : crossFrac;
    const noiseWeight = 0.08 + 0.92 * absCross;
    const noiseShift = this.baseNoise.sample(x * 0.026 + 3.1, z * 0.026 - 4.7) * 0.032;
    const barWobble =
      absCross > 0.02
        ? this.detailNoise.sample(x * 0.044 + 4.1, z * 0.044 - 7.3) * 0.012 * absCross
        : 0;

    const d = Math.abs(baseT + noiseShift * noiseWeight + barWobble - 0.54);
    if (d >= 0.055) {
      return 0;
    }
    return 1 - smoothstep(0.008, 0.055, d);
  }

  private projectOntoRiver(x: number, z: number): RiverProjection | null {
    if (x < this.riverMinX || x > this.riverMaxX || z < this.riverMinZ || z > this.riverMaxZ) {
      return null;
    }

    const chunkCount = this.riverChunks.length;
    let nearestChunk = 0;
    let nearestChunkDistSq = Infinity;
    for (let c = 0; c < chunkCount; c += 1) {
      const chunk = this.riverChunks[c];
      const bdx = x < chunk.minX ? chunk.minX - x : x > chunk.maxX ? x - chunk.maxX : 0;
      const bdz = z < chunk.minZ ? chunk.minZ - z : z > chunk.maxZ ? z - chunk.maxZ : 0;
      const dSq = bdx * bdx + bdz * bdz;
      this.riverChunkDistSq[c] = dSq;
      if (dSq < nearestChunkDistSq) {
        nearestChunkDistSq = dSq;
        nearestChunk = c;
      }
    }

    let bestDistSq = Infinity;
    let bestDx = 0;
    let bestDz = 0;
    let bestT = 0;
    let bestTx = 0;
    let bestTz = 0;
    let bestHalfWidth = 12;
    let bestBedDepth = 4.8;
    let bestCurvature = 0;

    // Scan the closest AABB sub-chain first to immediately tighten bestDistSq,
    // then prune any remaining sub-chain whose AABB is farther than bestDistSq.
    for (let pass = 0; pass < chunkCount; pass += 1) {
      const c = pass === 0 ? nearestChunk : pass <= nearestChunk ? pass - 1 : pass;
      if (pass > 0 && this.riverChunkDistSq[c] >= bestDistSq) {
        continue;
      }
      const chunk = this.riverChunks[c];
      for (let i = chunk.start; i < chunk.end; i += 1) {
        const a = this.riverNodes[i];
        const b = this.riverNodes[i + 1];

        const segX = b.x - a.x;
        const segZ = b.z - a.z;
        const segLenSq = segX * segX + segZ * segZ;
        const proj = segLenSq > 1e-6 ? clamp01(((x - a.x) * segX + (z - a.z) * segZ) / segLenSq) : 0;

        const cx = a.x + segX * proj;
        const cz = a.z + segZ * proj;
        const dx = x - cx;
        const dz = z - cz;
        const distSq = dx * dx + dz * dz;

        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestDx = dx;
          bestDz = dz;
          bestT = lerp(a.t, b.t, proj);
          const tx = lerp(a.tx, b.tx, proj);
          const tz = lerp(a.tz, b.tz, proj);
          const tLen = Math.hypot(tx, tz) || 1;
          bestTx = tx / tLen;
          bestTz = tz / tLen;
          bestHalfWidth = lerp(a.halfWidth, b.halfWidth, proj);
          bestBedDepth = lerp(a.bedDepth, b.bedDepth, proj);
          bestCurvature = lerp(a.curvature, b.curvature, proj);
        }
      }
    }

    const signedDist = bestDx * -bestTz + bestDz * bestTx;
    const out = this.riverProjScratch;
    out.distance = Math.sqrt(bestDistSq);
    out.signedDist = signedDist;
    out.t = bestT;
    out.tx = bestTx;
    out.tz = bestTz;
    out.halfWidth = bestHalfWidth;
    out.bedDepth = bestBedDepth;
    out.curvature = bestCurvature;
    return out;
  }

  private evaluateRiverHeight(x: number, z: number, currentHeight: number): number {
    const proj = this.projectOntoRiver(x, z);
    if (proj === null) {
      return currentHeight;
    }

    const mouthFade = 1 - smoothstep(0.84, 0.985, proj.t);
    if (mouthFade <= 0) {
      return currentHeight;
    }

    // Fast conservative reject before evaluating domain-warp noises:
    // max channelHalfWidth <= proj.halfWidth + 8.25, max bankOuterWidth <= 2.70 * maxHalfWidth,
    // max |lateralWarp| <= 4.4 => guaranteed outside river influence beyond this bound.
    if (proj.distance >= proj.halfWidth * 2.72 + 28.0) {
      return currentHeight;
    }

    // Organic domain-warped river width and lateral thalweg wobble so channel edges never
    // read as uniform parallel bands, faded in smoothly below the highland waterfall gorge.
    const gorgeFade = smoothstep(0.18, 0.32, proj.t);
    const widthWarp =
      gorgeFade > 0
        ? this.baseNoise.sample(x * 0.014 + 5.7, z * 0.014 - 8.3) * 6.8 * gorgeFade
        : 0;
    const bankNoise = this.detailNoise.sample(x * 0.068, z * 0.068) * 1.45;
    const channelHalfWidth = Math.max(6.0, proj.halfWidth + widthWarp + bankNoise);

    const lateralWarp =
      gorgeFade > 0
        ? this.baseNoise.sample(x * 0.018 - 11.4, z * 0.018 + 6.9) * 4.4 * gorgeFade
        : 0;
    const warpedSignedDist = proj.signedDist + lateralWarp;
    // Include longitudinal overhang beyond polyline endpoints so effective distance grows radially
    // past the river mouth instead of staying near zero along the lake-center tangent.
    const longitudinalOverhang = Math.sqrt(
      Math.max(0, proj.distance * proj.distance - proj.signedDist * proj.signedDist),
    );
    const effectiveDist =
      proj.t >= 0.995
        ? proj.distance
        : Math.hypot(warpedSignedDist, longitudinalOverhang);

    // Quick reject before ford/curvature work when clearly outside max possible bank outer width.
    if (effectiveDist >= channelHalfWidth * 2.71) {
      return currentHeight;
    }

    // Single natural shallow gravel crossing around t ≈ 0.54 (gentle single-curve meander bar)
    // so terrestrial herds can cross without fragmenting the river into geometric pools.
    const fordFactor = this.evaluateRiverFordFactor(
      proj.t,
      proj.signedDist,
      channelHalfWidth,
      x,
      z,
    );

    // Cut-bank (outer bend, innerFactor < 0) vs. point-bar (inner bend, innerFactor > 0).
    // Fades out cleanly in the steep upper waterfall gorge, across the ford, and at the lake mouth.
    const bendEnvelope = smoothstep(0.19, 0.34, proj.t) * (1 - smoothstep(0.84, 0.96, proj.t));
    const sideBlend = Math.tanh(warpedSignedDist / Math.max(3.2, channelHalfWidth * 0.36));
    const innerFactor = sideBlend * proj.curvature * bendEnvelope * (1 - fordFactor * 0.65);

    const bankOuterWidth = channelHalfWidth * (2.35 + innerFactor * 0.35);
    if (effectiveDist >= bankOuterWidth) {
      return currentHeight;
    }

    // Shift the deep central thalweg smoothly toward the outer cut-bank on meanders
    // while keeping the shoreline anchored cleanly at |s| = 1.
    const s = warpedSignedDist / channelHalfWidth;
    const longOver = longitudinalOverhang / channelHalfWidth;
    const bendOffset = -proj.curvature * bendEnvelope * 0.24 * (1 - fordFactor * 0.78);
    const shiftMask = 1 - smoothstep(0.0, 1.18, Math.abs(s));
    const rU = Math.hypot(s - bendOffset * shiftMask, longOver);

    // Upper highland headwaters (t < 0.22) cascade smoothly into a continuous unbroken plunge pool & channel.
    const plungeT = smoothstep(0.15, 0.23, proj.t);
    const highlandLift = (1 - smoothstep(0.0, 0.20, proj.t)) * 18.5;

    // 3-tier river bathymetry cross-section:
    // 1. Deep central thalweg (8.0-12.0m deep, riverbed down to y = -6.0m)
    // 2. Mid-depth rocky/kelp shelf (2.0-5.8m deep) with outer cut-bank / inner point-bar asymmetry
    // 3. Gentle shallow bank shelf (0-1.85m deep) along outer margins for drinking,
    //    basking sandbars, and First-Person wading (MAX_WADE_DEPTH = 0.65m)
    // 4. Single natural submerged gravel crossing (~0.95-1.25m at centerline) around t ≈ 0.54
    //    blended via smoothstep so the river reads as one continuous flowing channel.
    let thalwegDepth = proj.bedDepth;
    let fordDepth = 1.08;
    const fordBlend = fordFactor;
    if (fordBlend > 0) {
      const crossAbs = Math.min(1.25, Math.abs(proj.signedDist) / Math.max(8, channelHalfWidth));
      const barRipple = this.detailNoise.sample(x * 0.055 + 2.3, z * 0.055 - 5.1);
      fordDepth =
        1.08 + (0.24 + 0.14 * barRipple) * smoothstep(0.14, 0.82, crossAbs) + 0.06 * barRipple;
      thalwegDepth = lerp(proj.bedDepth, fordDepth, fordBlend);
    }
    const innerNorm = innerFactor * 0.5 + 0.5;
    const normalMidShelfDepth = Math.min(thalwegDepth, lerp(5.4, 2.5, innerNorm));
    const midShelfDepth =
      fordBlend > 0
        ? lerp(normalMidShelfDepth, Math.min(normalMidShelfDepth, fordDepth * 0.96), fordBlend)
        : normalMidShelfDepth;
    const normalBankShelfDepth = Math.min(midShelfDepth, lerp(1.85, 0.68, innerNorm));
    const bankShelfDepth =
      fordBlend > 0
        ? lerp(normalBankShelfDepth, Math.min(fordDepth * 0.88, 0.96), fordBlend)
        : normalBankShelfDepth;

    const thalwegToMidT = smoothstep(0.20, 0.62, rU);
    const midToBankT = smoothstep(0.48, 0.88, rU);
    const midBlendDepth = lerp(thalwegDepth, midShelfDepth, thalwegToMidT);
    const submergedDepth = lerp(midBlendDepth, bankShelfDepth, midToBankT);

    const shoreLipOffset = lerp(0.32, 0.10, clamp01(innerFactor));
    const bankRiseT = smoothstep(0.68, 1.38, rU);
    const microBed = this.detailNoise.sample(x * 0.08, z * 0.08) * lerp(0.12, 0.04, fordBlend);
    const channelRelY = lerp(-submergedDepth * plungeT, shoreLipOffset, bankRiseT);
    const channelTarget =
      this.waterLevel + highlandLift + channelRelY + microBed * (1 - bankRiseT * 0.85);

    const carveStart = channelHalfWidth * (1.04 + innerFactor * 0.14);
    const rawCarve = 1 - smoothstep(carveStart, bankOuterWidth, effectiveDist);
    const cutSharpness = clamp01(-innerFactor);
    const carveWeight = lerp(
      rawCarve,
      rawCarve * rawCarve * (3 - 2 * rawCarve),
      cutSharpness * 0.16,
    );

    const endFade = smoothstep(0.0, 0.06, proj.t);
    const weight = carveWeight * endFade * mouthFade;

    if (weight <= 0) {
      return currentHeight;
    }

    const carved = lerp(currentHeight, channelTarget, weight);
    const baseResult = Math.min(currentHeight, carved);

    // Where the gravel crossing shoal meets an outer lagoon lobe, smoothly deposit the cobble bar
    // so the crossing around t ≈ 0.54 always stays at natural wading/crossing depth.
    if (fordBlend > 0.001 && baseResult < channelTarget) {
      const fordDepositWeight = fordBlend * (1 - smoothstep(0.95, 1.35, rU)) * endFade * mouthFade;
      if (fordDepositWeight > 0) {
        return lerp(baseResult, channelTarget, fordDepositWeight);
      }
    }

    return baseResult;
  }

  private evaluateMoisture(
    x: number,
    z: number,
    height: number,
    waterDepth: number,
    slope: number,
    waterLevel = this.waterLevel,
  ): number {
    if (waterDepth > 0) {
      return 1;
    }

    const heightAboveWater = Math.max(0, height - waterLevel);
    const elevationDryness = smoothstep(0.5, 36.0, heightAboveWater) * 0.52;
    const slopeDryness = smoothstep(0.22, 0.72, slope) * 0.22;

    let riverHumidity = 0;
    const river = this.projectOntoRiver(x, z);
    if (river !== null && river.t > 0.14) {
      riverHumidity = (1 - smoothstep(river.halfWidth, river.halfWidth * 3.6, river.distance)) * 0.28;
    }

    const lakeDist = Math.hypot(x - this.lakeX, z - this.lakeZ);
    const lakeHumidity = (1 - smoothstep(this.lakeRadius, this.lakeRadius + 32, lakeDist)) * 0.28;

    const patch = this.moistureNoise.fbm(x * 0.018, z * 0.018, 3) * 0.12;
    return clamp01(0.76 - elevationDryness - slopeDryness + riverHumidity + lakeHumidity + patch);
  }

  private classifyBiomeZone(
    x: number,
    z: number,
    height: number,
    waterDepth: number,
    waterLevel = this.waterLevel,
  ): TerrainBiomeZone {
    if (waterDepth > 0.02) {
      return 'waterbed';
    }
    if (height < waterLevel + 1.65) {
      return 'shore';
    }

    const volcanoDist = Math.hypot(x - this.volcanoX, z - this.volcanoZ);
    if (volcanoDist < this.volcanoBaseRadius * 0.82 && height > 20) {
      return 'volcano';
    }
    if (height >= 22) {
      return 'hill';
    }
    return 'valley';
  }

  private measureVolcanoPeakRimY(): number {
    let highestRimY = this.getHeightAt(this.volcanoX, this.volcanoZ);
    const radialScales = [0.92, 1.04, 1.16];
    for (let k = 0; k < radialScales.length; k += 1) {
      const radius = this.volcanoRimRadius * radialScales[k];
      for (let i = 0; i < 24; i += 1) {
        const angle = (i / 24) * Math.PI * 2;
        const sx = this.volcanoX + Math.cos(angle) * radius;
        const sz = this.volcanoZ + Math.sin(angle) * radius;
        const sy = this.getHeightAt(sx, sz);
        if (sy > highestRimY) {
          highestRimY = sy;
        }
      }
    }
    return highestRimY;
  }

  private computeVolcanoSummit(): THREE.Vector3 {
    // Sample around the jagged crater rim to find the true highest rim crag,
    // and return the center caldera mouth at rim height so steam rises cleanly.
    return new THREE.Vector3(this.volcanoX, this.measureVolcanoPeakRimY(), this.volcanoZ);
  }

  private computeRecommendedSpawnPoint(): THREE.Vector3 {
    const toVolcanoAngle = Math.atan2(this.volcanoZ - this.lakeZ, this.volcanoX - this.lakeX);
    const overlookBaseAngle = toVolcanoAngle + Math.PI;

    let bestScore = -Infinity;
    let bestX = 0;
    let bestY = this.waterLevel + 4;
    let bestZ = 0;

    // Pass 1: strict scenic dry overlook search across an arc facing lake + volcano
    // (prefer gentle slopes < 0.19 first, relaxing only if needed).
    for (const maxSlope of [0.19, 0.28]) {
      for (let ring = 0; ring <= 10; ring += 1) {
        const dist = this.lakeRadius + 28 + ring * 6;
        for (let step = -10; step <= 10; step += 1) {
          const angle = overlookBaseAngle + step * 0.11;
          const cx = this.lakeX + Math.cos(angle) * dist;
          const cz = this.lakeZ + Math.sin(angle) * dist;

          if (Math.abs(cx) > 200 || Math.abs(cz) > 200) {
            continue;
          }

          const sample = this.sampleAt(cx, cz);
          if (sample.waterDepth > 0 || sample.height < this.waterLevel + 2.0 || sample.slope > maxSlope) {
            continue;
          }

          // Verify immediate surroundings (3.5m radius) are also dry and safe to walk.
          if (!this.isNeighborhoodDry(cx, cz, 3.5, this.waterLevel + 1.1)) {
            continue;
          }

          const elevationScore = 1 - Math.abs(sample.height - (this.waterLevel + 6.5)) / 18;
          const angleScore = 1 - Math.abs(step) / 11;
          const flatnessScore = 1 - sample.slope / maxSlope;
          const score = elevationScore * 1.4 + angleScore * 1.2 + flatnessScore * 0.9;

          if (score > bestScore) {
            bestScore = score;
            bestX = cx;
            bestY = sample.height;
            bestZ = cz;
          }
        }
      }
      if (bestScore > -Infinity) {
        return new THREE.Vector3(bestX, bestY, bestZ);
      }
    }

    // Fallback: broad radial sweep guaranteeing a dry, gentle walkable spot.
    for (const maxSlope of [0.19, 0.45]) {
      for (let r = this.lakeRadius + 18; r <= 190; r += 8) {
        for (let i = 0; i < 24; i += 1) {
          const angle = overlookBaseAngle + (i / 24) * Math.PI * 2;
          const cx = this.lakeX + Math.cos(angle) * r;
          const cz = this.lakeZ + Math.sin(angle) * r;
          if (Math.abs(cx) > 210 || Math.abs(cz) > 210) {
            continue;
          }
          const sample = this.sampleAt(cx, cz);
          if (sample.waterDepth === 0 && sample.height >= this.waterLevel + 1.1 && sample.slope <= maxSlope) {
            return new THREE.Vector3(cx, sample.height, cz);
          }
        }
      }
    }

    return new THREE.Vector3(0, Math.max(this.waterLevel + 2, this.getHeightAt(0, 0)), 0);
  }

  private isNeighborhoodDry(x: number, z: number, radius: number, minHeight: number): boolean {
    const offsets = [
      [radius, 0],
      [-radius, 0],
      [0, radius],
      [0, -radius],
    ];
    for (let i = 0; i < offsets.length; i += 1) {
      const h = this.getHeightAt(x + offsets[i][0], z + offsets[i][1]);
      if (h < minHeight) {
        return false;
      }
    }
    return true;
  }

  private buildChunkMeshes(totalGridSize: number): void {
    const cellsPerChunk = totalGridSize / CHUNK_GRID_COUNT;
    const vertsPerSide = cellsPerChunk + 1;
    const chunkWorldSize = WORLD_SIZE / CHUNK_GRID_COUNT;
    const cellWorldSize = WORLD_SIZE / totalGridSize;

    // Prebuild shared index buffer template since every chunk has identical topology.
    const indexCount = cellsPerChunk * cellsPerChunk * 6;
    const sharedIndices = new Uint32Array(indexCount);
    let ptr = 0;
    for (let gz = 0; gz < cellsPerChunk; gz += 1) {
      for (let gx = 0; gx < cellsPerChunk; gx += 1) {
        const a = gz * vertsPerSide + gx;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;

        sharedIndices[ptr++] = a;
        sharedIndices[ptr++] = c;
        sharedIndices[ptr++] = b;
        sharedIndices[ptr++] = b;
        sharedIndices[ptr++] = c;
        sharedIndices[ptr++] = d;
      }
    }
    const sharedIndexAttr = new THREE.BufferAttribute(sharedIndices, 1);

    const normalVec = new THREE.Vector3();

    for (let cz = 0; cz < CHUNK_GRID_COUNT; cz += 1) {
      for (let cx = 0; cx < CHUNK_GRID_COUNT; cx += 1) {
        const startX = -WORLD_HALF_SIZE + cx * chunkWorldSize;
        const startZ = -WORLD_HALF_SIZE + cz * chunkWorldSize;

        const vertexCount = vertsPerSide * vertsPerSide;
        const positions = new Float32Array(vertexCount * 3);
        const normals = new Float32Array(vertexCount * 3);
        const colors = new Float32Array(vertexCount * 3);
        const damp = new Float32Array(vertexCount);
        const uvs = new Float32Array(vertexCount * 2);

        let vIdx = 0;
        let uvIdx = 0;

        for (let gz = 0; gz < vertsPerSide; gz += 1) {
          const wz = startZ + gz * cellWorldSize;
          for (let gx = 0; gx < vertsPerSide; gx += 1) {
            const wx = startX + gx * cellWorldSize;
            const wy = this.getHeightAt(wx, wz);

            this.getNormalAt(wx, wz, normalVec);
            const slope = Math.sqrt(Math.max(0, 1 - normalVec.y * normalVec.y));
            const waterDepth = Math.max(0, this.waterLevel - wy);
            const moisture = this.evaluateMoisture(wx, wz, wy, waterDepth, slope);

            this.computeVertexColor(wx, wz, wy, slope, waterDepth, moisture, this.scratchColor);

            positions[vIdx] = wx;
            positions[vIdx + 1] = wy;
            positions[vIdx + 2] = wz;

            normals[vIdx] = normalVec.x;
            normals[vIdx + 1] = normalVec.y;
            normals[vIdx + 2] = normalVec.z;

            damp[vIdx / 3] = moisture;
            colors[vIdx] = this.scratchColor.r;
            colors[vIdx + 1] = this.scratchColor.g;
            colors[vIdx + 2] = this.scratchColor.b;

            uvs[uvIdx] = (wx + WORLD_HALF_SIZE) / WORLD_SIZE;
            uvs[uvIdx + 1] = (wz + WORLD_HALF_SIZE) / WORLD_SIZE;

            vIdx += 3;
            uvIdx += 2;
          }
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.setAttribute('aDamp', new THREE.BufferAttribute(damp, 1));
        geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geometry.setIndex(sharedIndexAttr);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        const mesh = new THREE.Mesh(geometry, this.material);
        mesh.name = `TerrainChunk_${cx}_${cz}`;
        mesh.frustumCulled = true;
        mesh.castShadow = false;
        mesh.receiveShadow = true;

        this.group.add(mesh);
        this.chunkMeshes.push(mesh);
      }
    }
  }

  private computeVertexColor(
    x: number,
    z: number,
    height: number,
    slope: number,
    waterDepth: number,
    moisture: number,
    out: THREE.Color,
  ): void {
    // Era-driven terrain color palette (no grass/flowers baked into terrain vertices:
    // silt, valley loam/red soil, upland hills, weathered rock, and volcanic basalt/caldera).
    const mottle = this.detailNoise.fbm(x * 0.045, z * 0.045, 2) * 0.08;

    // Base valley earth: blend between drier upland soil and moister lowland soil.
    const loamFactor = clamp01((moisture - 0.35) / 0.5 + mottle);
    let r = lerp(this.colorValleyDry.r, this.colorValleyLow.r, loamFactor);
    let g = lerp(this.colorValleyDry.g, this.colorValleyLow.g, loamFactor);
    let b = lerp(this.colorValleyDry.b, this.colorValleyLow.b, loamFactor);

    // Mid-to-upper valley hill tint (e.g., Triassic red sandstone uplands).
    const hillFactor = smoothstep(13.5, 29.0, height + mottle * 14.0) * 0.78;
    r = lerp(r, this.colorHill.r, hillFactor);
    g = lerp(g, this.colorHill.g, hillFactor);
    b = lerp(b, this.colorHill.b, hillFactor);

    // Shoreline & river silt/sand near water level, widened across gentle inner point bars
    // and shallow gravel crossing fords, tightened along steeper eroded outer cut banks.
    let pointBarBoost = 0;
    let cutBankExposure = 0;
    let fordGravelBoost = 0;
    const riverProj = this.projectOntoRiver(x, z);
    if (riverProj !== null && riverProj.t > 0.16 && riverProj.distance < riverProj.halfWidth * 2.75) {
      const fordFactor = this.evaluateRiverFordFactor(
        riverProj.t,
        riverProj.signedDist,
        riverProj.halfWidth,
        x,
        z,
      );
      if (fordFactor > 0.05) {
        const acrossFord = 1 - smoothstep(riverProj.halfWidth * 0.78, riverProj.halfWidth * 1.25, riverProj.distance);
        fordGravelBoost = fordFactor * acrossFord;
      }

      const bendEnv = smoothstep(0.19, 0.34, riverProj.t) * (1 - smoothstep(0.84, 0.96, riverProj.t));
      const sideBlend = Math.tanh(riverProj.signedDist / Math.max(2.6, riverProj.halfWidth * 0.38));
      const innerFactor = sideBlend * riverProj.curvature * bendEnv * (1 - fordFactor * 0.65);
      if (innerFactor > 0.08) {
        const barBand = 1 - smoothstep(riverProj.halfWidth * 0.7, riverProj.halfWidth * 2.65, riverProj.distance);
        pointBarBoost = clamp01(innerFactor * barBand * 1.15) * (1 - smoothstep(0.24, 0.48, slope));
      } else if (innerFactor < -0.1) {
        const cutBand = 1 - smoothstep(riverProj.halfWidth * 0.75, riverProj.halfWidth * 1.75, riverProj.distance);
        cutBankExposure = clamp01(-innerFactor * cutBand * 1.1);
      }
    }

    const shoreBand = 1 - smoothstep(0.15, 1.85, Math.abs(height - (this.waterLevel + 0.35)));
    const siltBlend = clamp01(
      Math.max(
        shoreBand * (1 - smoothstep(0.3, 0.56, slope)) * (1 - cutBankExposure * 0.65),
        pointBarBoost * smoothstep(this.waterLevel - 0.3, this.waterLevel + 0.35, height) *
          (1 - smoothstep(this.waterLevel + 1.1, this.waterLevel + 3.4, height)),
      ),
    );
    r = lerp(r, this.colorShore.r, siltBlend);
    g = lerp(g, this.colorShore.g, siltBlend);
    b = lerp(b, this.colorShore.b, siltBlend);

    // Subtle darker damp wash sediment inside eroded valley drainage gullies.
    if (waterDepth <= 0 && height < 32) {
      const warpX = this.baseNoise.fbm(x * 0.0065 + 11.3, z * 0.0065 - 4.7, 2) * 18;
      const warpZ = this.baseNoise.fbm(x * 0.0065 - 7.1, z * 0.0065 + 15.9, 2) * 18;
      const gullyDark = this.sampleDrainageGully(x, z, warpX, warpZ) * 0.24;
      if (gullyDark > 0.01) {
        r = lerp(r, this.colorWaterbed.r * 0.92 + this.colorValleyLow.r * 0.18, gullyDark);
        g = lerp(g, this.colorWaterbed.g * 0.92 + this.colorValleyLow.g * 0.18, gullyDark);
        b = lerp(b, this.colorWaterbed.b * 0.92 + this.colorValleyLow.b * 0.18, gullyDark);
      }
    }

    // Submerged waterbed sediment: mottled wet cobble/silt on shallow shelves & curved fords,
    // transitioning smoothly into darker benthic sediment across deep 4-12m channels & lake.
    if (waterDepth > 0) {
      const bedFactor = smoothstep(0.12, 2.6, waterDepth) * (1 - fordGravelBoost * 0.35);
      r = lerp(r, this.colorWaterbed.r, bedFactor);
      g = lerp(g, this.colorWaterbed.g, bedFactor);
      b = lerp(b, this.colorWaterbed.b, bedFactor);

      if (fordGravelBoost > 0.01) {
        const cobbleBaseR = lerp(this.colorShore.r, this.colorRock.r, 0.45);
        const cobbleBaseG = lerp(this.colorShore.g, this.colorRock.g, 0.45);
        const cobbleBaseB = lerp(this.colorShore.b, this.colorRock.b, 0.45);
        const wetCobbleR = lerp(this.colorWaterbed.r, cobbleBaseR, 0.56);
        const wetCobbleG = lerp(this.colorWaterbed.g, cobbleBaseG, 0.56);
        const wetCobbleB = lerp(this.colorWaterbed.b, cobbleBaseB, 0.56);
        const gravelPatch = clamp01(0.45 + mottle * 4.5);
        const gravelBlend = clamp01(fordGravelBoost * (0.28 + 0.32 * gravelPatch));
        r = lerp(r, wetCobbleR, gravelBlend);
        g = lerp(g, wetCobbleG, gravelBlend);
        b = lerp(b, wetCobbleB, gravelBlend);
      }
    }

    // Steep slope slate / sandstone / limestone cliff exposure (including steep river cut banks).
    const cliffFactor = smoothstep(0.3, 0.6, slope + mottle * 0.5 + cutBankExposure * 0.14);
    const highRockFactor = smoothstep(26, 44, height) * 0.38;
    const rockBlend = clamp01(Math.max(cliffFactor, highRockFactor));
    r = lerp(r, this.colorRock.r, rockBlend);
    g = lerp(g, this.colorRock.g, rockBlend);
    b = lerp(b, this.colorRock.b, rockBlend);

    // Rugged stratovolcano basalt, dark tephra gullies, weathered exposed ridges,
    // and subtle hydrothermal sulfur/ochre mineral staining near the caldera rim & fissures.
    const volcanoDist = Math.hypot(x - this.volcanoX, z - this.volcanoZ);
    if (volcanoDist < this.volcanoBaseRadius * 1.42) {
      this.evaluateVolcanoInternal(x, z, true);
      if (this.volcanoMetrics.active) {
        const vm = this.volcanoMetrics;
        const footNoise = this.baseNoise.fbm(x * 0.026 + 5.1, z * 0.026 - 9.4, 3) * 0.22;
        const radialMask = 1 - smoothstep(0.32, 1.04, vm.q + footNoise * 0.42);
        const foothillMask = clamp01(radialMask * smoothstep(10, 32, height + footNoise * 14.0));
        const heightMask = smoothstep(16, 44, height + footNoise * 16.0);
        const basaltBlend = clamp01(radialMask * heightMask);

        // Soft transitional volcanic-talus foothill apron so basalt blends gradually into valley loam.
        const apronR = lerp(this.colorHill.r, this.colorRock.r, 0.48);
        const apronG = lerp(this.colorHill.g, this.colorRock.g, 0.48);
        const apronB = lerp(this.colorHill.b, this.colorRock.b, 0.48);
        r = lerp(r, apronR, foothillMask * 0.52);
        g = lerp(g, apronG, foothillMask * 0.52);
        b = lerp(b, apronB, foothillMask * 0.52);

        r = lerp(r, this.colorVolcano.r, basaltBlend);
        g = lerp(g, this.colorVolcano.g, basaltBlend);
        b = lerp(b, this.colorVolcano.b, basaltBlend);

        // Lighter weathered rock along exposed basalt spine ridges.
        const ridgeWeather = clamp01(
          (vm.ridge * (0.62 + 0.38 * smoothstep(0.24, 0.58, slope)) + vm.benchRiser * 0.08) *
            basaltBlend *
            0.78,
        );
        const weatheredR = lerp(this.colorVolcano.r, this.colorRock.r, 0.62) * 1.12;
        const weatheredG = lerp(this.colorVolcano.g, this.colorRock.g, 0.62) * 1.12;
        const weatheredB = lerp(this.colorVolcano.b, this.colorRock.b, 0.62) * 1.12;
        r = lerp(r, weatheredR, ridgeWeather);
        g = lerp(g, weatheredG, ridgeWeather);
        b = lerp(b, weatheredB, ridgeWeather);

        // Dark tephra / basaltic ash chutes down deep radial barranco gullies.
        const tephraStreak = clamp01(vm.gully * basaltBlend * 0.92);
        const tephraR = lerp(this.colorVolcano.r * 0.54, COLOR_VOLCANIC_TEPHRA.r, 0.45);
        const tephraG = lerp(this.colorVolcano.g * 0.54, COLOR_VOLCANIC_TEPHRA.g, 0.45);
        const tephraB = lerp(this.colorVolcano.b * 0.54, COLOR_VOLCANIC_TEPHRA.b, 0.45);
        r = lerp(r, tephraR, tephraStreak);
        g = lerp(g, tephraG, tephraStreak);
        b = lerp(b, tephraB, tephraStreak);

        // Warm oxidized caldera wall/floor tint.
        const calderaMask =
          (1 - smoothstep(this.volcanoRimRadius * 0.45, this.volcanoRimRadius * 1.55, vm.rEff)) *
          smoothstep(54, 72, height);
        r = lerp(r, this.colorCaldera.r, calderaMask * 0.85);
        g = lerp(g, this.colorCaldera.g, calderaMask * 0.85);
        b = lerp(b, this.colorCaldera.b, calderaMask * 0.85);

        // Subtle sulfur/ochre hydrothermal mineral staining on caldera rim crags & upper fissures.
        const upperZone = smoothstep(50, 74, height) * (1 - smoothstep(0.18, 0.42, vm.q));
        if (upperZone > 0.01) {
          const stainNoise = this.detailNoise.fbm(x * 0.095 + 14.2, z * 0.095 - 8.7, 3) * 0.5 + 0.5;
          const fissureSignal = clamp01(vm.rimBand * 0.85 + vm.breach * 0.95 + vm.gully * 0.55);
          const ochreMask =
            smoothstep(0.36, 0.74, stainNoise + fissureSignal * 0.25) * upperZone * fissureSignal * 0.44;
          r = lerp(r, COLOR_VOLCANO_OCHRE.r, ochreMask);
          g = lerp(g, COLOR_VOLCANO_OCHRE.g, ochreMask);
          b = lerp(b, COLOR_VOLCANO_OCHRE.b, ochreMask);

          const sulfurNoise = this.detailNoise.fbm(x * 0.14 - 9.1, z * 0.14 + 6.4, 2) * 0.5 + 0.5;
          const sulfurMask =
            smoothstep(0.54, 0.84, sulfurNoise + vm.breach * 0.22) *
            upperZone *
            clamp01(vm.rimBand + vm.breach * 0.85) *
            0.34;
          r = lerp(r, COLOR_VOLCANO_SULFUR.r, sulfurMask);
          g = lerp(g, COLOR_VOLCANO_SULFUR.g, sulfurMask);
          b = lerp(b, COLOR_VOLCANO_SULFUR.b, sulfurMask);
        }
      }
    }

    // Apply subtle organic color variation.
    const brightness = 1 + mottle * 0.65;
    out.setRGB(clamp01(r * brightness), clamp01(g * brightness), clamp01(b * brightness));
  }

  private disposeChunkMeshes(): void {
    if (this.scree) {
      this.group.remove(this.scree);
      this.scree.geometry.dispose();
      this.scree.material.dispose();
      this.scree.dispose();
      this.scree = undefined;
    }
    for (let i = 0; i < this.chunkMeshes.length; i += 1) {
      const mesh = this.chunkMeshes[i];
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.chunkMeshes = [];
  }
}

// Default fallback Late Jurassic linear RGB terrain palette colors (Three.js Color working space).
const COLOR_WATERBED_SILT = new THREE.Color('#2d3326');
const COLOR_RIVER_SILT = new THREE.Color('#786c51');
const COLOR_MOSS_LOAM = new THREE.Color('#394b2a');
const COLOR_WOODLAND_EARTH = new THREE.Color('#4f4634');
const COLOR_HILL_DEFAULT = new THREE.Color('#524c3c');
const COLOR_CLIFF_ROCK = new THREE.Color('#65625a');
const COLOR_VOLCANIC_BASALT = new THREE.Color('#2e2b2b');
const COLOR_VOLCANIC_TEPHRA = new THREE.Color('#191719');
const COLOR_CALDERA_WARM = new THREE.Color('#5c392a');
const COLOR_VOLCANO_OCHRE = new THREE.Color('#8a4e26');
const COLOR_VOLCANO_SULFUR = new THREE.Color('#a68b38');

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
