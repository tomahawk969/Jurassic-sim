import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { EraConfig } from '../data/types';
import { TerrainSystem, WORLD_HALF_SIZE } from './terrain';

const SIDE_SEGMENTS = 32; // 128 perimeter vertices around the 500x500m playable square
const PERIMETER_COUNT = SIDE_SEGMENTS * 4;

// Radial distance steps measured outward from the playable square border (t = 0..1).
// Inner ring hugs exact ±250m border; outer ring reaches ~620m (< SKY_DOME_RADIUS = 680).
const RING_EXTENSIONS = [0, 18, 46, 86, 138, 198, 268, 330, 368] as const;

class SkirtNoise {
  private readonly perm = new Uint8Array(512);
  private static readonly GX = [1, -1, 1, -1, 1, -1, 0, 0];
  private static readonly GY = [1, 1, -1, -1, 0, 0, 1, -1];

  constructor(rng: SeededRandom) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) p[i] = i;
    for (let i = 255; i > 0; i -= 1) {
      const j = rng.int(0, i);
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    for (let i = 0; i < 512; i += 1) this.perm[i] = p[i & 255];
  }

  sample(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

    const aa = this.perm[this.perm[X] + Y] & 7;
    const ab = this.perm[this.perm[X] + Y + 1] & 7;
    const ba = this.perm[this.perm[X + 1] + Y] & 7;
    const bb = this.perm[this.perm[X + 1] + Y + 1] & 7;

    const x1 = lerp(
      SkirtNoise.GX[aa] * xf + SkirtNoise.GY[aa] * yf,
      SkirtNoise.GX[ba] * (xf - 1) + SkirtNoise.GY[ba] * yf,
      u,
    );
    const x2 = lerp(
      SkirtNoise.GX[ab] * xf + SkirtNoise.GY[ab] * (yf - 1),
      SkirtNoise.GX[bb] * (xf - 1) + SkirtNoise.GY[bb] * (yf - 1),
      u,
    );
    return lerp(x1, x2, v);
  }

  ridged(x: number, y: number, octaves: number): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i += 1) {
      const n = 1 - Math.abs(this.sample(x * freq, y * freq));
      sum += n * n * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.08;
    }
    return norm > 0 ? sum / norm : 0;
  }

  fbm(x: number, y: number, octaves: number): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i += 1) {
      sum += this.sample(x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return norm > 0 ? sum / norm : 0;
  }
}

/**
 * Single-draw-call distant mountain range ring seamlessly stitched to the
 * 500x500m playable terrain boundary (±250m) and extending outward to ~620m,
 * eliminating visible map cut-offs from elevated drone viewpoints.
 */
export class HorizonSkirt {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshStandardMaterial;

  constructor(terrain: TerrainSystem, era: EraConfig, seed: string) {
    const rng = new SeededRandom(`${seed}::horizon-skirt::${era.id}`);
    const ridgeNoise = new SkirtNoise(rng.fork('ridge'));
    const detailNoise = new SkirtNoise(rng.fork('detail'));

    const palette = terrain.getSoilPalette();
    const volcano = terrain.getVolcanoInfo();
    const volcanoAngle = Math.atan2(volcano.z, volcano.x);

    const colorHill = palette.hill.clone();
    const colorRock = palette.rock.clone();
    const colorValley = palette.valleyDry.clone();
    const colorVolcano = palette.volcano.clone();
    const colorSummitMist = new THREE.Color(era.atmosphere.fogColor).lerp(
      colorRock,
      0.55,
    );

    const ringCount = RING_EXTENSIONS.length;
    const cols = PERIMETER_COUNT + 1;
    const vertexCount = ringCount * cols;

    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const scratch = new THREE.Color();

    // Precompute exact playable square perimeter samples + radial normals.
    const edgeX = new Float32Array(cols);
    const edgeZ = new Float32Array(cols);
    const edgeY = new Float32Array(cols);
    const dirX = new Float32Array(cols);
    const dirZ = new Float32Array(cols);

    for (let k = 0; k <= PERIMETER_COUNT; k += 1) {
      const idx = k % PERIMETER_COUNT;
      const side = Math.floor(idx / SIDE_SEGMENTS);
      const frac = (idx % SIDE_SEGMENTS) / SIDE_SEGMENTS;
      const s = -WORLD_HALF_SIZE + frac * (WORLD_HALF_SIZE * 2);

      let px = 0;
      let pz = 0;
      if (side === 0) {
        // North edge: (-250,-250) -> (+250,-250)
        px = s;
        pz = -WORLD_HALF_SIZE;
      } else if (side === 1) {
        // East edge: (+250,-250) -> (+250,+250)
        px = WORLD_HALF_SIZE;
        pz = s;
      } else if (side === 2) {
        // South edge: (+250,+250) -> (-250,+250)
        px = -s;
        pz = WORLD_HALF_SIZE;
      } else {
        // West edge: (-250,+250) -> (-250,-250)
        px = -WORLD_HALF_SIZE;
        pz = -s;
      }

      edgeX[k] = px;
      edgeZ[k] = pz;
      edgeY[k] = terrain.getHeightAt(px, pz);

      const len = Math.hypot(px, pz) || 1;
      dirX[k] = px / len;
      dirZ[k] = pz / len;
    }

    const maxExt = RING_EXTENSIONS[ringCount - 1];
    let ptr = 0;

    for (let r = 0; r < ringCount; r += 1) {
      const ext = RING_EXTENSIONS[r];
      const u = ext / maxExt; // 0 at playable border, 1 at outer horizon edge

      // Smoothly transition from square perimeter to circular outer mountain range
      const circularBlend = smoothstep(0.08, 0.72, u);
      // Mountain envelope: zero at border, majestic peaks in mid-distance, soft dip at far edge
      const mountainRise = smoothstep(0.04, 0.42, u);
      const farDrop = 1 - smoothstep(0.76, 1.0, u);
      const envelope = mountainRise * (0.28 + 0.72 * farDrop);

      for (let k = 0; k < cols; k += 1) {
        const squareX = edgeX[k] + dirX[k] * ext;
        const squareZ = edgeZ[k] + dirZ[k] * ext;

        const targetRadius = 285 + ext * 0.92;
        const circleX = dirX[k] * targetRadius;
        const circleZ = dirZ[k] * targetRadius;

        const wx = lerp(squareX, circleX, circularBlend);
        const wz = lerp(squareZ, circleZ, circularBlend);

        let wy: number;
        if (r === 0) {
          // Slight vertical tuck prevents z-fighting on lower-density terrain meshes.
          wy = edgeY[k] - 0.16;
        } else {
          const macroRidge = ridgeNoise.ridged(wx * 0.0038 + 4.1, wz * 0.0038 - 2.9, 4);
          const secondaryRidge = ridgeNoise.ridged(wx * 0.0092 - 7.3, wz * 0.0092 + 5.2, 3);
          const undulation = detailNoise.fbm(wx * 0.0065, wz * 0.0065, 2) * 14;

          // Broad distant peak height modulated by era humidity (drier Triassic = craggier mesas)
          const eraPeakScale =
            era.id === 'triassic' ? 1.12 : era.id === 'cretaceous' ? 0.94 : 1.04;
          const peakMass =
            (22 + macroRidge * 88 + secondaryRidge * 28 + undulation) * eraPeakScale;

          const baseHeight = lerp(edgeY[k], 26, smoothstep(0.0, 0.35, u));
          wy = baseHeight + peakMass * envelope - smoothstep(0.84, 1.0, u) * 26;
        }

        positions[ptr] = wx;
        positions[ptr + 1] = wy;
        positions[ptr + 2] = wz;

        // Era-driven vertex coloring: valley/hill transition -> craggy rock -> distant mist
        const angle = Math.atan2(wz, wx);
        const volAngleDiff = Math.abs(Math.atan2(Math.sin(angle - volcanoAngle), Math.cos(angle - volcanoAngle)));
        const volcanicSector = (1 - smoothstep(0.35, 1.15, volAngleDiff)) * smoothstep(0.08, 0.55, u);

        const heightRock = smoothstep(32, 78, wy);
        const mottle = detailNoise.fbm(wx * 0.015, wz * 0.015, 2) * 0.1;

        scratch.copy(colorValley).lerp(colorHill, clamp01(0.45 + smoothstep(14, 38, wy) * 0.55 + mottle));
        scratch.lerp(colorRock, clamp01(heightRock * 0.72 + u * 0.18));
        if (volcanicSector > 0.01) {
          scratch.lerp(colorVolcano, volcanicSector * 0.42);
        }
        // Subtle atmospheric elevation lighten on upper distant peaks
        scratch.lerp(colorSummitMist, smoothstep(0.35, 0.98, u) * 0.32 + smoothstep(75, 130, wy) * 0.18);

        colors[ptr] = scratch.r;
        colors[ptr + 1] = scratch.g;
        colors[ptr + 2] = scratch.b;
        ptr += 3;
      }
    }

    const quadCount = (ringCount - 1) * PERIMETER_COUNT;
    const indices = new Uint32Array(quadCount * 6);
    let iPtr = 0;
    for (let r = 0; r < ringCount - 1; r += 1) {
      const rowA = r * cols;
      const rowB = (r + 1) * cols;
      for (let k = 0; k < PERIMETER_COUNT; k += 1) {
        const a = rowA + k;
        const b = rowA + k + 1;
        const c = rowB + k;
        const d = rowB + k + 1;

        // Winding oriented upward (+Y) when traversing perimeter clockwise in XZ
        indices[iPtr++] = a;
        indices[iPtr++] = b;
        indices[iPtr++] = c;
        indices[iPtr++] = b;
        indices[iPtr++] = d;
        indices[iPtr++] = c;
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      fog: true,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'HorizonSkirt';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
