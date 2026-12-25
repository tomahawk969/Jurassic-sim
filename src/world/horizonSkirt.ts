import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { EraConfig } from '../data/types';
import { TerrainSystem, WORLD_HALF_SIZE } from './terrain';

const SIDE_SEGMENTS = 40; // 160 perimeter vertices around the 500x500m playable square
const PERIMETER_COUNT = SIDE_SEGMENTS * 4;

// Radial distance steps measured outward from the playable square border (u = 0..1).
// Inner ring hugs exact ±250m border; outer ring reaches ~632m (< SKY_DOME_RADIUS = 680).
const RING_EXTENSIONS = [0, 16, 40, 74, 118, 168, 220, 268, 314, 348, 368] as const;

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
 * Single-draw-call paleogeographically asymmetric distant horizon seamlessly
 * stitched to the 500x500m playable terrain boundary (±250m) and extending
 * outward to ~632m (< SKY_DOME_RADIUS = 680).
 *
 * Anchors a ~150°–180° Highland / Volcanic Arc Sector behind the volcano and
 * upper river headwaters with layered distant mountain ranges, while opening
 * the opposite sector into vast, misty lowland floodplains and a distant
 * braided river delta fading softly into horizon haze.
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
    const waterY = terrain.waterLevel;
    const humidity = clamp01(era.atmosphere.humidity);

    // Anchor the Highland / Volcanic Arc Sector on both the volcano and upper river headwaters.
    const volcano = terrain.getVolcanoInfo();
    const volcanoAngle = Math.atan2(volcano.z, volcano.x);

    const riverPath = terrain.getRiverPath();
    const headwater = riverPath.length > 0 ? riverPath[0] : undefined;
    const hasHeadwater =
      headwater !== undefined && Math.hypot(headwater.x, headwater.z) > 1e-3;
    const headwaterAngle = hasHeadwater
      ? Math.atan2(headwater.z, headwater.x)
      : volcanoAngle;

    const anchorDelta = hasHeadwater
      ? wrapAngle(headwaterAngle - volcanoAngle)
      : 0;
    const anchorHalfSpan = Math.abs(anchorDelta) * 0.5;
    const highlandCenterAngle = hasHeadwater
      ? wrapAngle(volcanoAngle + anchorDelta * 0.5)
      : volcanoAngle;
    const basinCenterAngle = wrapAngle(highlandCenterAngle + Math.PI);
    const basinDirX = Math.cos(basinCenterAngle);
    const basinDirZ = Math.sin(basinCenterAngle);

    // Core highland half-angle spans both anchors cleanly while keeping a wide opposite basin.
    const coreHalf = hasHeadwater
      ? clamp(anchorHalfSpan, 0.96, 1.38)
      : 1.12;
    const arcInner = coreHalf * 0.80;
    const arcOuter = Math.min(Math.PI - 0.96, coreHalf + 0.56);

    const colorHill = palette.hill.clone();
    const colorRock = palette.rock.clone();
    const colorValleyDry = palette.valleyDry.clone();
    const colorValleyLow = palette.valleyLow.clone();
    const colorShore = palette.shore.clone();
    const colorWaterbed = palette.waterbed.clone();
    const colorVolcano = palette.volcano.clone();
    const colorCaldera = palette.caldera.clone();

    const colorFog = new THREE.Color(era.atmosphere.fogColor);
    const colorHorizonHaze = new THREE.Color(era.atmosphere.skyHorizonColor).lerp(
      colorFog,
      0.55,
    );
    const colorSummitMist = colorFog.clone().lerp(colorRock, 0.48);
    const colorFloodplain = colorValleyLow.clone().lerp(colorValleyDry, 0.36);
    const colorDeltaSilt = colorShore.clone().lerp(colorHorizonHaze, 0.30);
    const colorDeltaChannel = colorWaterbed
      .clone()
      .lerp(colorHorizonHaze, 0.48 + humidity * 0.16);

    const eraPeakScale =
      era.id === 'triassic' ? 1.12 : era.id === 'cretaceous' ? 0.94 : 1.04;

    const ringCount = RING_EXTENSIONS.length;
    const cols = PERIMETER_COUNT;
    const vertexCount = ringCount * cols;

    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const highlandColor = new THREE.Color();
    const basinColor = new THREE.Color();
    const scratch = new THREE.Color();

    // Precompute exact playable square perimeter samples + radial unit vectors.
    const edgeX = new Float32Array(cols);
    const edgeZ = new Float32Array(cols);
    const edgeY = new Float32Array(cols);
    const dirX = new Float32Array(cols);
    const dirZ = new Float32Array(cols);

    for (let k = 0; k < PERIMETER_COUNT; k += 1) {
      const side = Math.floor(k / SIDE_SEGMENTS);
      const frac = (k % SIDE_SEGMENTS) / SIDE_SEGMENTS;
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

      // Smoothly transition from square perimeter to circular outer horizon
      // while remaining strictly monotonic outward even at square corners (r = 353.55m).
      const circularBlend = smoothstep(0.08, 0.72, u);
      const targetRadius = 356 + ext * 0.75; // 632m at u = 1 (< SKY_DOME_RADIUS = 680)

      // Layered highland mountain envelopes: distinct foreground foothill range
      // separated by an intermontane trough from a taller distant volcanic cordillera.
      const innerRangeEnv =
        smoothstep(0.05, 0.28, u) * (1 - smoothstep(0.35, 0.56, u));
      const outerRangeEnv =
        smoothstep(0.42, 0.72, u) * (1 - smoothstep(0.82, 1.0, u) * 0.76);
      const farHighlandDip = smoothstep(0.86, 1.0, u) * 18;

      // Open floodplain / basin descent and gentle alluvial relief masks.
      const basinDescent = smoothstep(0.0, 0.34, u);
      const basinBase =
        lerp(waterY + 3.6, waterY + 0.4, smoothstep(0.15, 0.88, u)) -
        smoothstep(0.86, 1.0, u) * 1.4;
      const basinReliefMask =
        smoothstep(0.08, 0.36, u) * (1 - smoothstep(0.84, 1.0, u) * 0.65);

      for (let k = 0; k < cols; k += 1) {
        const squareX = edgeX[k] + dirX[k] * ext;
        const squareZ = edgeZ[k] + dirZ[k] * ext;

        const circleX = dirX[k] * targetRadius;
        const circleZ = dirZ[k] * targetRadius;

        const wx = lerp(squareX, circleX, circularBlend);
        const wz = lerp(squareZ, circleZ, circularBlend);

        // Paleogeographic azimuth masks (100% periodic around ±PI).
        const angle = Math.atan2(wz, wx);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const angleWarp =
          detailNoise.fbm(cosA * 1.9 + 3.1, sinA * 1.9 - 2.4, 2) * 0.14;

        const distCenter = angularDist(angle, highlandCenterAngle);
        const distVolcano = angularDist(angle, volcanoAngle);
        const distHeadwater = hasHeadwater
          ? angularDist(angle, headwaterAngle)
          : distVolcano;

        const arcMask = 1 - smoothstep(arcInner, arcOuter, distCenter + angleWarp);
        const volcanoFocus = 1 - smoothstep(0.16, 0.58, distVolcano);
        const headwaterFocus = hasHeadwater
          ? 1 - smoothstep(0.14, 0.54, distHeadwater)
          : 0;

        // Combined Highland / Volcanic Arc weight (0 = open floodplain/basin, 1 = full cordillera).
        const highlandWeight = clamp01(
          arcMask + volcanoFocus * 0.35 + headwaterFocus * 0.28,
        );
        const ridgeWeight = highlandWeight * (0.35 + 0.65 * highlandWeight);

        // Braided river delta & alluvial swell signals (aligned outward across the open basin).
        const basinAlong = wx * basinDirX + wz * basinDirZ;
        const basinAcross = -wx * basinDirZ + wz * basinDirX;
        const meanderWarp =
          detailNoise.fbm(wx * 0.0045 - 3.2, wz * 0.0045 + 4.8, 2) * 58;
        const braidA = ridgeNoise.ridged(
          basinAlong * 0.0042 + 1.7,
          (basinAcross + meanderWarp) * 0.0125 - 2.3,
          2,
        );
        const braidB = ridgeNoise.ridged(
          basinAlong * 0.0058 - 4.1,
          (basinAcross - meanderWarp * 0.7) * 0.0165 + 5.1,
          2,
        );
        const braidPeak = Math.max(braidA, braidB * 0.92);
        const braidChannel = smoothstep(0.66, 0.94, braidPeak);
        const braidBar = smoothstep(0.42, 0.68, braidPeak) * (1 - braidChannel);
        const alluvialSwell = detailNoise.fbm(
          wx * 0.0052 + 8.4,
          wz * 0.0052 - 6.1,
          3,
        );

        let wy: number;
        if (r === 0) {
          // Slight vertical tuck prevents z-fighting on lower-density terrain meshes.
          wy = edgeY[k] - 0.16;
        } else {
          // 1. Highland / Volcanic Arc profile: layered foothills + towering distant cordillera.
          let macroRidge = ridgeNoise.ridged(
            wx * 0.0034 + 4.1,
            wz * 0.0034 - 2.9,
            4,
          );
          if (era.id === 'triassic') {
            // Subtle stepped mesa plateau shaping for arid Triassic sandstone ranges.
            macroRidge =
              Math.min(macroRidge, 0.78) +
              smoothstep(0.78, 0.96, macroRidge) * 0.16;
          }
          const secondaryRidge = ridgeNoise.ridged(
            wx * 0.0086 - 7.3,
            wz * 0.0086 + 5.2,
            3,
          );
          const undulation = detailNoise.fbm(wx * 0.0062, wz * 0.0062, 2) * 12;
          const passMod =
            0.78 +
            0.22 *
              clamp01(
                0.5 +
                  0.5 *
                    detailNoise.fbm(
                      wx * 0.0028 - 1.5,
                      wz * 0.0028 + 3.7,
                      2,
                    ),
              );

          const volcanicProminence =
            1 + volcanoFocus * 0.20 + headwaterFocus * 0.10;
          const innerMass =
            (16 + macroRidge * 34 + secondaryRidge * 18 + undulation * 0.65) *
            eraPeakScale;
          const outerMass =
            (24 + macroRidge * 72 + secondaryRidge * 26 + undulation) *
            eraPeakScale *
            passMod *
            volcanicProminence;

          const baseHighland = lerp(edgeY[k], 24, smoothstep(0.0, 0.35, u));
          const highlandY =
            baseHighland +
            (innerMass * innerRangeEnv + outerMass * outerRangeEnv) *
              (0.36 + 0.64 * ridgeWeight) -
            farHighlandDip;

          // 2. Open Floodplain / Basin profile: smooth rim descent into vast misty delta flats.
          const basinTargetY =
            basinBase +
            (alluvialSwell * 3.0 - braidChannel * 1.45) * basinReliefMask;
          const basinY = lerp(edgeY[k], basinTargetY, basinDescent);

          wy = lerp(basinY, highlandY, highlandWeight);
        }

        positions[ptr] = wx;
        positions[ptr + 1] = wy;
        positions[ptr + 2] = wz;

        // Era-driven vertex coloring:
        // (a) Highland volcanic ranges: valley/hill -> craggy rock -> dark basalt -> summit mist.
        const mottle = detailNoise.fbm(wx * 0.015, wz * 0.015, 2) * 0.1;
        const volcanicSector =
          (1 - smoothstep(0.28, 0.92, distVolcano)) *
          smoothstep(0.08, 0.50, u) *
          highlandWeight;
        const heightRock = smoothstep(32, 78, wy);

        highlandColor
          .copy(colorValleyDry)
          .lerp(
            colorHill,
            clamp01(0.45 + smoothstep(14, 38, wy) * 0.55 + mottle),
          );
        highlandColor.lerp(colorRock, clamp01(heightRock * 0.72 + u * 0.16));
        if (volcanicSector > 0.01) {
          highlandColor.lerp(colorVolcano, volcanicSector * 0.48);
          const upperVolcanicWarmth =
            volcanicSector * smoothstep(72, 128, wy) * 0.16;
          if (upperVolcanicWarmth > 0.005) {
            highlandColor.lerp(colorCaldera, upperVolcanicWarmth);
          }
        }
        highlandColor.lerp(
          colorSummitMist,
          clamp01(
            smoothstep(0.32, 0.98, u) * 0.34 + smoothstep(72, 132, wy) * 0.22,
          ),
        );

        // (b) Open Floodplain / Basin: lush/alluvial flats -> sandy bars -> misty braided delta -> horizon haze.
        const swellTint = clamp01(0.5 + alluvialSwell * 0.65 + mottle);
        basinColor
          .copy(colorFloodplain)
          .lerp(colorValleyDry, swellTint * 0.38);
        basinColor.lerp(
          colorDeltaSilt,
          clamp01(braidBar * 0.52 * smoothstep(0.14, 0.42, u)),
        );
        const channelVis =
          braidChannel *
          smoothstep(0.18, 0.48, u) *
          (0.48 + humidity * 0.36);
        basinColor.lerp(colorDeltaChannel, clamp01(channelVis));
        basinColor.lerp(
          colorHorizonHaze,
          clamp01(0.14 + smoothstep(0.22, 1.0, u) * 0.42),
        );

        // Blend seamlessly from exact terrain edge colors at r = 0 into basin or highlands outward.
        const basinColorBlend =
          (1 - highlandWeight) * smoothstep(0.04, 0.34, u);
        scratch.copy(highlandColor).lerp(basinColor, basinColorBlend);

        colors[ptr] = clamp01(scratch.r);
        colors[ptr + 1] = clamp01(scratch.g);
        colors[ptr + 2] = clamp01(scratch.b);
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
        const kNext = (k + 1) % PERIMETER_COUNT;
        const a = rowA + k;
        const b = rowA + kNext;
        const c = rowB + k;
        const d = rowB + kNext;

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

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function angularDist(a: number, b: number): number {
  return Math.abs(wrapAngle(a - b));
}
