import * as THREE from 'three';
import type { FloraArchetype, FloraSpeciesConfig } from '../data/types';

/**
 * Pair of near/far LOD BufferGeometries for a single flora species.
 * Every geometry is normalized to height 1.0m (base at y = 0.0, top at y = 1.0)
 * and carries position, normal, color, uv, aWindWeight, and aFoliageMask attributes.
 */
export interface SpeciesLodGeometries {
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
}

const TEMP_COLOR = new THREE.Color();
const TEMP_VEC_A = new THREE.Vector3();
const TEMP_VEC_B = new THREE.Vector3();
const TEMP_RIGHT = new THREE.Vector3();
const TEMP_UP = new THREE.Vector3();

/**
 * Accumulates indexed vertex attributes for procedural plant meshes.
 */
class PlantGeometryBuilder {
  private readonly uv: number[] = [];
  constructor(
    private readonly kind: FloraArchetype,
    private readonly near: boolean,
  ) {}

  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly windWeights: number[] = [];
  private readonly foliageMasks: number[] = [];
  private readonly indices: number[] = [];

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    windWeight: number,
    foliageMask: number,
  ): number {
    const index = this.positions.length / 3;
    this.positions.push(x, y, z);
    this.uv.push(0.5, 0.0625);

    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      this.normals.push(nx / len, ny / len, nz / len);
    } else {
      this.normals.push(0, 1, 0);
    }

    this.colors.push(r, g, b);
    this.windWeights.push(windWeight);
    this.foliageMasks.push(foliageMask);
    return index;
  }

  addTriangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /**
   * Appends a multi-ring tapered tube along a 3D spine for trunks and limbs.
   */
  addSpineTube(
    rings: ReadonlyArray<{
      x: number;
      y: number;
      z: number;
      radius: number;
      shade: number;
      windWeight: number;
    }>,
    radialSegments: number,
    barkColor: THREE.Color,
    foliageMask = 0.0,
    capTop = false,
  ): void {
    if (rings.length < 2) {
      return;
    }

    const trunk = this.near && rings[0].y === 0 && rings[0].radius > 0.022;
    if (trunk) {
      radialSegments = Math.max(10, radialSegments);
      const a = rings[0],
        b = rings[1];
      rings = [
        { ...a, radius: a.radius * 1.45 },
        { ...a, y: b.y * 0.17, radius: a.radius * 1.08 },
        ...rings.slice(1),
      ];
    }
    const ringStartIndices: number[] = [];

    for (let r = 0; r < rings.length; r += 1) {
      const curr = rings[r];
      const prev = rings[Math.max(0, r - 1)];
      const next = rings[Math.min(rings.length - 1, r + 1)];

      TEMP_VEC_A.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (TEMP_VEC_A.lengthSq() < 1e-8) {
        TEMP_VEC_A.set(0, 1, 0);
      } else {
        TEMP_VEC_A.normalize();
      }

      // Choose a stable reference vector not parallel to tangent.
      if (Math.abs(TEMP_VEC_A.y) < 0.92) {
        TEMP_VEC_B.set(0, 1, 0);
      } else {
        TEMP_VEC_B.set(1, 0, 0);
      }

      TEMP_RIGHT.crossVectors(TEMP_VEC_B, TEMP_VEC_A).normalize();
      TEMP_UP.crossVectors(TEMP_VEC_A, TEMP_RIGHT).normalize();

      const startIdx = this.positions.length / 3;
      ringStartIndices.push(startIdx);

      const shadeR = barkColor.r * curr.shade;
      const shadeG = barkColor.g * curr.shade;
      const shadeB = barkColor.b * curr.shade;

      for (let s = 0; s < radialSegments; s += 1) {
        const angle = (s / radialSegments) * Math.PI * 2;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);

        const nx = TEMP_RIGHT.x * cosA + TEMP_UP.x * sinA;
        const ny = TEMP_RIGHT.y * cosA + TEMP_UP.y * sinA;
        const nz = TEMP_RIGHT.z * cosA + TEMP_UP.z * sinA;

        const furrow = trunk ? 0.5 + 0.5 * Math.sin(angle * 5.7 + 0.6 * curr.y) : 0.5;
        const radius = curr.radius * (1 + (furrow - 0.5) * (r === 0 ? 0.31 : 0.095));
        const ridge = 0.82 + 0.36 * furrow;
        this.addVertex(
          curr.x + nx * radius,
          curr.y + ny * radius,
          curr.z + nz * radius,
          nx,
          ny,
          nz,
          shadeR * ridge,
          shadeG * ridge,
          shadeB * ridge,
          curr.windWeight,
          foliageMask,
        );
      }
    }

    for (let r = 0; r < rings.length - 1; r += 1) {
      const a0 = ringStartIndices[r];
      const b0 = ringStartIndices[r + 1];
      for (let s = 0; s < radialSegments; s += 1) {
        const nextS = (s + 1) % radialSegments;
        const v00 = a0 + s;
        const v01 = a0 + nextS;
        const v10 = b0 + s;
        const v11 = b0 + nextS;
        this.addTriangle(v00, v01, v11);
        this.addTriangle(v00, v11, v10);
      }
    }

    if (capTop) {
      const top = rings[rings.length - 1];
      const topRingStart = ringStartIndices[rings.length - 1];
      const centerIdx = this.addVertex(
        top.x,
        top.y + top.radius * 0.35,
        top.z,
        0,
        1,
        0,
        barkColor.r * top.shade,
        barkColor.g * top.shade,
        barkColor.b * top.shade,
        top.windWeight,
        foliageMask,
      );
      for (let s = 0; s < radialSegments; s += 1) {
        const nextS = (s + 1) % radialSegments;
        this.addTriangle(topRingStart + s, topRingStart + nextS, centerIdx);
      }
    }
  }

  // A folded ribbon follows the branch centerline. UVs cover the entire
  // botanical silhouette so wind, light and cutout shadows agree along the arc.
  private spray(
    x: number,
    y: number,
    z: number,
    angle: number,
    length: number,
    width: number,
    rise: number,
    droop: number,
    roll: number,
    steps: number,
    baseWind: number,
    tipWind: number,
    baseShade: number,
    tipShade: number,
  ) {
    const dx = Math.cos(angle),
      dz = Math.sin(angle);
    const fold = this.near && this.kind !== 'horsetail';
    const stride = fold ? 3 : 2;
    const curl = 0.043 * Math.sin(6.8 * angle + 13 * y);
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      const arch = Math.sin(t * 2.14) * rise - droop * t * t;
      const slope = (2.14 * rise * Math.cos(t * 2.14) - 2 * droop * t) / length;
      const wind = baseWind + (tipWind - baseWind) * t;
      for (let k = 0; k < stride; k++) {
        const u = k / (stride - 1),
          side = u * 2 - 1;
        const lateral = side * width * 0.5;
        const bank = roll + 0.22 * Math.sin(angle + 3 * t);
        const off = lateral * Math.cos(bank) + length * curl * t * t;
        const lift = lateral * Math.sin(bank) - Math.abs(lateral) * (fold ? 0.18 : 0);
        const brightness =
          (baseShade + (tipShade - baseShade) * t) *
          (1.06 + 0.14 * Math.cos(angle * 7 + y * 16) - 0.11 * Math.abs(side));
        const across = Math.sin(bank) - side * 0.25;
        const v = this.addVertex(
          x + dx * length * t - dz * off,
          y + arch + lift,
          z + dz * length * t + dx * off,
          -dx * slope + dz * across,
          1,
          -dz * slope - dx * across,
          brightness * 1.13,
          brightness * 1.18,
          brightness * 0.99,
          wind,
          1,
        );
        this.uv[2 * v] = 0.001 + t * 0.998;
        this.uv[2 * v + 1] = 0.994 - u * 0.842;
        if (j && k) {
          this.addTriangle(v - stride - 1, v - stride, v);
          this.addTriangle(v - stride - 1, v, v - 1);
        }
      }
    }
  }

  addCanopyWhorl(options: {
    cx: number;
    cy: number;
    cz: number;
    radius: number;
    apexLift: number;
    phaseOffset: number;
    tiltX?: number;
    tiltZ?: number;
    windInner: number;
    windOuter: number;
    innerShade: number;
    outerShade: number;
  }): void {
    const { cx, cy, cz, radius, phaseOffset, windInner, windOuter, innerShade, outerShade } = options;
    const pine =
      this.kind === 'araucaria' ||
      this.kind === 'early-conifer' ||
      this.kind === 'wollemia' ||
      this.kind === 'metasequoia';
    const reed = this.kind === 'horsetail';
    const count = reed
      ? this.near
        ? 9
        : 4
      : this.kind === 'wollemia'
        ? this.near
          ? 9
          : 5
        : this.kind === 'metasequoia'
          ? this.near
            ? 10
            : 6
          : pine
            ? this.near
              ? 12
              : 7
            : this.near
              ? 13
              : 6;
    for (let k = 0; k < count; k++) {
      const a = phaseOffset + k * 2.399963;
      const variation = Math.sin(a * 49 + cy * 27);
      const level = (k + 0.35) / count;
      const len = radius * (0.93 + variation * 0.105) * (pine || reed ? 1 : 1 - 0.39 * level * level);
      const lean = radius * ((options.tiltX ?? 0) * Math.cos(a) + (options.tiltZ ?? 0) * Math.sin(a));
      const rise = reed
        ? radius * 0.32
        : this.kind === 'araucaria'
          ? options.apexLift * (0.14 + level * 0.85) + radius * (0.02 + 0.08 * variation)
          : this.kind === 'wollemia'
            ? options.apexLift * (0.2 + level * 0.65) + radius * (0.1 + 0.08 * variation)
            : this.kind === 'metasequoia'
              ? options.apexLift * (0.16 + level * 0.78) + radius * (0.03 + 0.09 * variation)
              : pine
                ? options.apexLift * (0.14 + level * 0.85) + radius * (0.04 + 0.14 * variation)
                : options.apexLift * (level * 1.68 - 0.26) + radius * 0.25 + lean;
      const droop = reed
        ? 0
        : this.kind === 'araucaria'
          ? -radius * (0.05 + 0.09 * level)
          : this.kind === 'wollemia'
            ? radius * (0.2 + 0.18 * level)
            : this.kind === 'metasequoia'
              ? radius * (0.04 + 0.08 * level)
              : pine
                ? radius * (0.08 + 0.14 * level)
                : radius * (0.39 - 0.18 * level);
      const width =
        radius *
        (reed
          ? 0.29
          : this.kind === 'wollemia'
            ? this.near
              ? 0.8
              : 1.08
            : this.kind === 'metasequoia'
              ? this.near
                ? 0.68
                : 0.96
              : pine
                ? this.near
                  ? 0.72
                  : 1.02
                : this.near
                  ? 0.96
                  : 1.32);
      this.spray(
        cx,
        cy,
        cz,
        a,
        len,
        width,
        rise,
        droop,
        variation * (this.kind === 'araucaria' ? 0.22 : pine ? 0.45 : 0.83),
        this.near ? (reed ? 1 : this.kind === 'wollemia' ? 2 : 3) : 1,
        windInner,
        windOuter,
        innerShade,
        outerShade,
      );
    }
  }

  addFrondBlade(options: {
    originX: number;
    originY: number;
    originZ: number;
    azimuth: number;
    length: number;
    maxWidth: number;
    riseHeight: number;
    tipDroop: number;
    segments: number;
    windBase: number;
    windTip: number;
    baseShade: number;
    tipShade: number;
  }): void {
    const o = options;
    const tilt = 0.24 * Math.cos(4 * o.azimuth);
    this.spray(
      o.originX,
      o.originY,
      o.originZ,
      o.azimuth,
      o.length,
      o.maxWidth * (this.kind === 'palm' ? 1.63 : 1.47) * (this.near ? 1 : 1.18),
      o.riseHeight * (1 + 0.08 * Math.sin(7 * o.azimuth)),
      o.tipDroop,
      tilt,
      this.near ? o.segments + 2 : 2,
      o.windBase,
      o.windTip,
      o.baseShade,
      o.tipShade,
    );
  }

  /**
   * Appends a small cupped early-angiosperm blossom with vivid petals and a warm center.
   * Uses a low `aFoliageMask` (0.25) so instance foliage tinting never muddies blossom hues.
   */
  addBlossom(options: {
    cx: number;
    cy: number;
    cz: number;
    radius: number;
    petals: number;
    tiltX?: number;
    tiltZ?: number;
    petalOuterColor: THREE.Color;
    petalInnerColor: THREE.Color;
    centerColor: THREE.Color;
    windWeight: number;
    phaseOffset?: number;
  }): void {
    const {
      cx,
      cy,
      cz,
      radius,
      petals,
      tiltX = 0,
      tiltZ = 0,
      petalOuterColor,
      petalInnerColor,
      centerColor,
      windWeight,
      phaseOffset = 0,
    } = options;

    const vertex = (x: number, y: number, z: number, c: THREE.Color) => {
      const lift = tiltX * x + tiltZ * z;
      return this.addVertex(
        cx + radius * x,
        cy + radius * (y + lift),
        cz + radius * z,
        -0.52 * x,
        1,
        -0.52 * z,
        c.r,
        c.g,
        c.b,
        windWeight,
        0.08,
      );
    };
    const core = vertex(0, 0.36, 0, centerColor);
    const ring: number[] = [];
    for (let i = 0; i < petals; i++) {
      const a = phaseOffset + (i * Math.PI * 2) / petals,
        dx = Math.cos(a),
        dz = Math.sin(a);
      const petal = (t: number, w: number, y: number, c: THREE.Color) =>
        vertex(dx * t - dz * w, y, dz * t + dx * w, c);
      const root = petal(0.11, 0, 0, petalInnerColor);
      const l = petal(0.57, -0.36, 0.23, petalInnerColor),
        r = petal(0.57, 0.36, 0.23, petalInnerColor);
      const end = petal(1, 0, 0.53 + 0.12 * Math.sin(7 * a), petalOuterColor);
      this.addTriangle(root, r, l);
      if (this.near) {
        const p = petal(0.91, -0.26, 0.47, petalOuterColor),
          q = petal(0.91, 0.26, 0.47, petalOuterColor);
        this.addTriangle(l, r, p);
        this.addTriangle(p, r, q);
        this.addTriangle(p, q, end);
      } else this.addTriangle(l, r, end);
      ring.push(petal(0.28, 0, 0.12, centerColor));
    }
    for (let i = 0; i < petals; i++) this.addTriangle(core, ring[(i + 1) % petals], ring[i]);
  }

  /**
   * Finalizes the accumulated vertices into a normalized [0..1] height BufferGeometry.
   */
  build(): THREE.BufferGeometry {
    // Normalize exact vertical span so base sits at y = 0.0 and top reaches y = 1.0.
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 1; i < this.positions.length; i += 3) {
      const y = this.positions[i];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const spanY = maxY - minY;
    if (Number.isFinite(minY) && spanY > 1e-5) {
      const invSpan = 1 / spanY;
      for (let i = 1; i < this.positions.length; i += 3) {
        this.positions[i] = (this.positions[i] - minY) * invSpan;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(this.windWeights, 1));
    geometry.setAttribute('aFoliageMask', new THREE.Float32BufferAttribute(this.foliageMasks, 1));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

function buildAraucaria(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('araucaria', near);

  if (near) {
    // Tall, clear columnar trunk rising unobstructed to y = 0.68 before flaring into an umbrella crown.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.036, shade: 0.76, windWeight: 0.0 },
        { x: 0.002, y: 0.24, z: 0.001, radius: 0.028, shade: 0.88, windWeight: 0.0 },
        { x: -0.002, y: 0.48, z: 0.002, radius: 0.023, shade: 0.95, windWeight: 0.04 },
        { x: 0.001, y: 0.68, z: 0.001, radius: 0.019, shade: 0.98, windWeight: 0.08 },
        { x: 0, y: 0.84, z: 0, radius: 0.014, shade: 1.0, windWeight: 0.13 },
        { x: 0, y: 0.93, z: 0, radius: 0.009, shade: 1.02, windWeight: 0.18 },
      ],
      6,
      barkColor,
      0.0,
      true,
    );

    // Visible curved candelabra boughs (3 rings each) supporting all three umbrella crown tiers.
    const boughTiers = [
      { baseY: 0.67, midY: 0.682, tipY: 0.728, reach: 0.225, count: 6, phase: 0.18, r0: 0.011, r1: 0.008, r2: 0.005, w0: 0.08, w1: 0.22, w2: 0.42 },
      { baseY: 0.79, midY: 0.805, tipY: 0.848, reach: 0.25, count: 6, phase: 0.7, r0: 0.01, r1: 0.007, r2: 0.0045, w0: 0.12, w1: 0.28, w2: 0.52 },
      { baseY: 0.9, midY: 0.916, tipY: 0.946, reach: 0.18, count: 5, phase: 0.4, r0: 0.008, r1: 0.006, r2: 0.004, w0: 0.16, w1: 0.34, w2: 0.6 },
    ];
    for (const tier of boughTiers) {
      for (let i = 0; i < tier.count; i += 1) {
        const az = tier.phase + (i / tier.count) * Math.PI * 2;
        const cosA = Math.cos(az);
        const sinA = Math.sin(az);
        b.addSpineTube(
          [
            { x: 0, y: tier.baseY, z: 0, radius: tier.r0, shade: 0.9, windWeight: tier.w0 },
            { x: cosA * tier.reach * 0.55, y: tier.midY, z: sinA * tier.reach * 0.55, radius: tier.r1, shade: 0.96, windWeight: tier.w1 },
            { x: cosA * tier.reach, y: tier.tipY, z: sinA * tier.reach, radius: tier.r2, shade: 1.02, windWeight: tier.w2 },
          ],
          4,
          barkColor,
          0.0,
          false,
        );
      }
    }

    // Wide, flat-topped / slightly upturned umbrella crown tiers.
    const whorls = [
      { y: 0.72, r: 0.28, apex: 0.024, windIn: 0.1, windOut: 0.68, shadeIn: 0.78, shadeOut: 0.93 },
      { y: 0.84, r: 0.31, apex: 0.026, windIn: 0.14, windOut: 0.86, shadeIn: 0.85, shadeOut: 0.98 },
      { y: 0.94, r: 0.24, apex: 0.022, windIn: 0.18, windOut: 1.0, shadeIn: 0.92, shadeOut: 1.03 },
    ];

    for (let i = 0; i < whorls.length; i += 1) {
      const w = whorls[i];
      b.addCanopyWhorl({
        cx: 0,
        cy: w.y,
        cz: 0,
        radius: w.r,
        apexLift: w.apex,
        phaseOffset: i * 0.52,
        windInner: w.windIn,
        windOuter: w.windOut,
        innerShade: w.shadeIn,
        outerShade: w.shadeOut,
      });
    }
  } else {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.038, shade: 0.78, windWeight: 0.0 },
        { x: 0, y: 0.68, z: 0, radius: 0.02, shade: 0.96, windWeight: 0.08 },
        { x: 0, y: 0.93, z: 0, radius: 0.01, shade: 1.0, windWeight: 0.16 },
      ],
      5,
      barkColor,
      0.0,
      false,
    );

    for (let i = 0; i < 4; i += 1) {
      const az = (i / 4) * Math.PI * 2 + 0.35;
      const cosA = Math.cos(az);
      const sinA = Math.sin(az);
      b.addSpineTube(
        [
          { x: 0, y: 0.78, z: 0, radius: 0.011, shade: 0.9, windWeight: 0.1 },
          { x: cosA * 0.13, y: 0.8, z: sinA * 0.13, radius: 0.008, shade: 0.96, windWeight: 0.25 },
          { x: cosA * 0.24, y: 0.845, z: sinA * 0.24, radius: 0.005, shade: 1.0, windWeight: 0.48 },
        ],
        3,
        barkColor,
        0.0,
        false,
      );
    }

    const farWhorls = [
      { y: 0.72, r: 0.28, apex: 0.024, windOut: 0.68, shade: 0.92 },
      { y: 0.84, r: 0.31, apex: 0.026, windOut: 0.86, shade: 0.97 },
      { y: 0.94, r: 0.24, apex: 0.022, windOut: 1.0, shade: 1.02 },
    ];

    for (let i = 0; i < farWhorls.length; i += 1) {
      const w = farWhorls[i];
      b.addCanopyWhorl({
        cx: 0,
        cy: w.y,
        cz: 0,
        radius: w.r,
        apexLift: w.apex,
        phaseOffset: i * 0.55,
        windInner: 0.12,
        windOuter: w.windOut,
        innerShade: w.shade * 0.86,
        outerShade: w.shade,
      });
    }
  }

  return b.build();
}

function buildGinkgo(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('ginkgo', near);

  if (near) {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.038, shade: 0.78, windWeight: 0.0 },
        { x: 0.008, y: 0.24, z: -0.005, radius: 0.029, shade: 0.92, windWeight: 0.0 },
        { x: 0.01, y: 0.46, z: 0, radius: 0.023, shade: 1.0, windWeight: 0.08 },
      ],
      5,
      barkColor,
      0.0,
      false,
    );

    const limbs = [
      { az: 0.2, reach: 0.16, topY: 0.74, r: 0.16, apex: 0.08, tilt: 0.02 },
      { az: 1.85, reach: 0.18, topY: 0.79, r: 0.17, apex: 0.09, tilt: -0.02 },
      { az: 3.4, reach: 0.15, topY: 0.72, r: 0.15, apex: 0.08, tilt: 0.02 },
      { az: 4.95, reach: 0.17, topY: 0.82, r: 0.16, apex: 0.09, tilt: -0.015 },
    ];

    for (let i = 0; i < limbs.length; i += 1) {
      const l = limbs[i];
      const lx = Math.cos(l.az) * l.reach;
      const lz = Math.sin(l.az) * l.reach;

      b.addSpineTube(
        [
          { x: 0.01, y: 0.44, z: 0, radius: 0.016, shade: 0.94, windWeight: 0.08 },
          { x: lx, y: l.topY, z: lz, radius: 0.009, shade: 1.0, windWeight: 0.26 },
        ],
        4,
        barkColor,
        0.0,
        false,
      );

      b.addCanopyWhorl({
        cx: lx,
        cy: l.topY,
        cz: lz,
        radius: l.r,
        apexLift: l.apex,
        phaseOffset: l.az,
        tiltX: Math.cos(l.az) * l.tilt,
        tiltZ: Math.sin(l.az) * l.tilt,
        windInner: 0.26,
        windOuter: 0.82,
        innerShade: 0.84,
        outerShade: 0.98,
      });
    }

    b.addCanopyWhorl({
      cx: 0.005,
      cy: 0.89,
      cz: 0.0,
      radius: 0.17,
      apexLift: 0.11,
      phaseOffset: 0.65,
      windInner: 0.3,
      windOuter: 1.0,
      innerShade: 0.9,
      outerShade: 1.02,
    });
  } else {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.04, shade: 0.8, windWeight: 0.0 },
        { x: 0.008, y: 0.72, z: 0, radius: 0.015, shade: 1.0, windWeight: 0.14 },
      ],
      5,
      barkColor,
      0.0,
      false,
    );

    const farPads = [
      { x: 0.13, y: 0.74, z: 0.05, r: 0.17, apex: 0.08, wind: 0.75, shade: 0.92 },
      { x: -0.13, y: 0.77, z: 0.06, r: 0.17, apex: 0.09, wind: 0.8, shade: 0.95 },
      { x: 0.0, y: 0.73, z: -0.14, r: 0.16, apex: 0.08, wind: 0.75, shade: 0.93 },
      { x: 0.0, y: 0.89, z: 0.01, r: 0.18, apex: 0.11, wind: 1.0, shade: 1.0 },
    ];

    for (let i = 0; i < farPads.length; i += 1) {
      const p = farPads[i];
      b.addSpineTube(
        [
          { x: 0, y: 0.5, z: 0, radius: 0.016, shade: 0.86, windWeight: 0.1 },
          { x: p.x, y: p.y, z: p.z, radius: 0.008, shade: 1, windWeight: 0.2 },
        ],
        3,
        barkColor,
      );
      b.addCanopyWhorl({
        cx: p.x,
        cy: p.y,
        cz: p.z,
        radius: p.r,
        apexLift: p.apex,
        phaseOffset: i * 0.6,
        windInner: 0.2,
        windOuter: p.wind,
        innerShade: p.shade * 0.88,
        outerShade: p.shade,
      });
    }
  }

  return b.build();
}

function buildTreeFern(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('tree-fern', near);

  if (near) {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.052, shade: 0.75, windWeight: 0.0 },
        { x: 0.012, y: 0.28, z: 0.005, radius: 0.043, shade: 0.88, windWeight: 0.0 },
        { x: 0.016, y: 0.56, z: -0.004, radius: 0.036, shade: 0.96, windWeight: 0.06 },
        { x: 0.008, y: 0.77, z: 0, radius: 0.032, shade: 1.0, windWeight: 0.14 },
      ],
      5,
      barkColor,
      0.0,
      true,
    );

    const outerCount = 9;
    for (let i = 0; i < outerCount; i += 1) {
      const az = (i / outerCount) * Math.PI * 2 + 0.15;
      b.addFrondBlade({
        originX: 0.008,
        originY: 0.76,
        originZ: 0,
        azimuth: az,
        length: 0.43,
        maxWidth: 0.14,
        riseHeight: 0.19,
        tipDroop: 0.27,
        segments: 4,
        windBase: 0.14,
        windTip: 0.95,
        baseShade: 0.82,
        tipShade: 0.98,
      });
    }

    const innerCount = 7;
    for (let i = 0; i < innerCount; i += 1) {
      const az = (i / innerCount) * Math.PI * 2 + 0.52;
      b.addFrondBlade({
        originX: 0.008,
        originY: 0.78,
        originZ: 0,
        azimuth: az,
        length: 0.33,
        maxWidth: 0.12,
        riseHeight: 0.24,
        tipDroop: 0.15,
        segments: 4,
        windBase: 0.14,
        windTip: 1.0,
        baseShade: 0.88,
        tipShade: 1.02,
      });
    }
  } else {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.052, shade: 0.78, windWeight: 0.0 },
        { x: 0.006, y: 0.76, z: 0, radius: 0.032, shade: 0.98, windWeight: 0.12 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farCount = 9;
    for (let i = 0; i < farCount; i += 1) {
      const az = (i / farCount) * Math.PI * 2;
      const isInner = i % 2 === 1;
      b.addFrondBlade({
        originX: 0.006,
        originY: 0.76,
        originZ: 0,
        azimuth: az,
        length: isInner ? 0.34 : 0.42,
        maxWidth: 0.15,
        riseHeight: isInner ? 0.26 : 0.2,
        tipDroop: isInner ? 0.14 : 0.25,
        segments: 2,
        windBase: 0.12,
        windTip: 1.0,
        baseShade: 0.85,
        tipShade: 1.0,
      });
    }
  }

  return b.build();
}

function buildCycad(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('cycad', near);

  if (near) {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.095, shade: 0.75, windWeight: 0.0 },
        { x: 0, y: 0.25, z: 0, radius: 0.115, shade: 0.92, windWeight: 0.0 },
        { x: 0, y: 0.48, z: 0, radius: 0.085, shade: 1.0, windWeight: 0.04 },
      ],
      6,
      barkColor,
      0.0,
      true,
    );

    const ringCount = 9;
    for (let i = 0; i < ringCount; i += 1) {
      const az = (i / ringCount) * Math.PI * 2;
      b.addFrondBlade({
        originX: 0,
        originY: 0.47,
        originZ: 0,
        azimuth: az,
        length: 0.56,
        maxWidth: 0.11,
        riseHeight: 0.34,
        tipDroop: 0.11,
        segments: 3,
        windBase: 0.04,
        windTip: 0.82,
        baseShade: 0.82,
        tipShade: 0.98,
      });

      b.addFrondBlade({
        originX: 0,
        originY: 0.49,
        originZ: 0,
        azimuth: az + Math.PI / ringCount,
        length: 0.42,
        maxWidth: 0.095,
        riseHeight: 0.56,
        tipDroop: 0.04,
        segments: 3,
        windBase: 0.04,
        windTip: 1.0,
        baseShade: 0.88,
        tipShade: 1.02,
      });
    }
  } else {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.1, shade: 0.78, windWeight: 0.0 },
        { x: 0, y: 0.48, z: 0, radius: 0.088, shade: 0.98, windWeight: 0.04 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farCount = 8;
    for (let i = 0; i < farCount; i += 1) {
      const az = (i / farCount) * Math.PI * 2;
      const inner = i % 2 === 1;
      b.addFrondBlade({
        originX: 0,
        originY: 0.48,
        originZ: 0,
        azimuth: az,
        length: inner ? 0.42 : 0.54,
        maxWidth: 0.13,
        riseHeight: inner ? 0.57 : 0.36,
        tipDroop: inner ? 0.04 : 0.1,
        segments: 2,
        windBase: 0.04,
        windTip: 0.95,
        baseShade: 0.85,
        tipShade: 1.0,
      });
    }
  }

  return b.build();
}

function buildGroundFern(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('ground-fern', near);

  if (near) {
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.085, shade: 0.72, windWeight: 0.0 },
        { x: 0, y: 0.09, z: 0, radius: 0.045, shade: 0.86, windWeight: 0.0 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const outerCount = 8;
    for (let i = 0; i < outerCount; i += 1) {
      const az = (i / outerCount) * Math.PI * 2;
      b.addFrondBlade({
        originX: 0,
        originY: 0.06,
        originZ: 0,
        azimuth: az,
        length: 0.82,
        maxWidth: 0.28,
        riseHeight: 0.72,
        tipDroop: 0.34,
        segments: 3,
        windBase: 0.0,
        windTip: 0.92,
        baseShade: 0.78,
        tipShade: 0.98,
      });
    }

    const innerCount = 5;
    for (let i = 0; i < innerCount; i += 1) {
      const az = (i / innerCount) * Math.PI * 2 + 0.55;
      b.addFrondBlade({
        originX: 0,
        originY: 0.08,
        originZ: 0,
        azimuth: az,
        length: 0.62,
        maxWidth: 0.24,
        riseHeight: 1.0,
        tipDroop: 0.2,
        segments: 3,
        windBase: 0.0,
        windTip: 1.0,
        baseShade: 0.86,
        tipShade: 1.02,
      });
    }
  } else {
    const farCount = 8;
    for (let i = 0; i < farCount; i += 1) {
      const az = (i / farCount) * Math.PI * 2;
      const inner = i % 2 === 1;
      b.addFrondBlade({
        originX: 0,
        originY: 0.0,
        originZ: 0,
        azimuth: az,
        length: inner ? 0.64 : 0.8,
        maxWidth: 0.29,
        riseHeight: inner ? 1.02 : 0.78,
        tipDroop: inner ? 0.22 : 0.32,
        segments: 2,
        windBase: 0.0,
        windTip: 1.0,
        baseShade: 0.82,
        tipShade: 1.0,
      });
    }
  }

  return b.build();
}

function buildEarlyConifer(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('early-conifer', near);

  if (near) {
    // Slender arid Triassic conifer trunk with gentle wind-swept lean (no flowers).
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.032, shade: 0.76, windWeight: 0.0 },
        { x: 0.008, y: 0.26, z: -0.004, radius: 0.025, shade: 0.88, windWeight: 0.0 },
        { x: -0.005, y: 0.54, z: 0.006, radius: 0.018, shade: 0.96, windWeight: 0.06 },
        { x: 0.004, y: 0.8, z: 0.002, radius: 0.011, shade: 1.0, windWeight: 0.14 },
        { x: 0, y: 0.98, z: 0, radius: 0.005, shade: 1.02, windWeight: 0.22 },
      ],
      5,
      barkColor,
      0.0,
      true,
    );

    // Spaced slender needle tiers sloping slightly downward to shed arid heat/rain.
    const tiers = [
      { y: 0.34, r: 0.18, apex: 0.055, windIn: 0.04, windOut: 0.45, shadeIn: 0.74, shadeOut: 0.88 },
      { y: 0.48, r: 0.165, apex: 0.055, windIn: 0.06, windOut: 0.58, shadeIn: 0.78, shadeOut: 0.91 },
      { y: 0.61, r: 0.145, apex: 0.052, windIn: 0.09, windOut: 0.7, shadeIn: 0.82, shadeOut: 0.94 },
      { y: 0.73, r: 0.125, apex: 0.05, windIn: 0.12, windOut: 0.82, shadeIn: 0.86, shadeOut: 0.97 },
      { y: 0.84, r: 0.098, apex: 0.052, windIn: 0.16, windOut: 0.92, shadeIn: 0.9, shadeOut: 0.99 },
      { y: 0.94, r: 0.065, apex: 0.06, windIn: 0.2, windOut: 1.0, shadeIn: 0.94, shadeOut: 1.02 },
    ];

    for (let i = 0; i < tiers.length; i += 1) {
      const t = tiers[i];
      b.addCanopyWhorl({
        cx: i % 2 === 0 ? 0.004 : -0.004,
        cy: t.y,
        cz: i % 3 === 0 ? 0.004 : -0.003,
        radius: t.r,
        apexLift: t.apex,
        phaseOffset: i * 0.62,
        windInner: t.windIn,
        windOuter: t.windOut,
        innerShade: t.shadeIn,
        outerShade: t.shadeOut,
      });
    }
  } else {
    // Far LOD: slender 4-sided trunk + 4 spaced needle tiers.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.034, shade: 0.8, windWeight: 0.0 },
        { x: 0, y: 0.96, z: 0, radius: 0.008, shade: 1.0, windWeight: 0.18 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farTiers = [
      { y: 0.38, r: 0.185, apex: 0.055, windOut: 0.52, shade: 0.88 },
      { y: 0.58, r: 0.15, apex: 0.055, windOut: 0.68, shade: 0.92 },
      { y: 0.77, r: 0.115, apex: 0.055, windOut: 0.84, shade: 0.96 },
      { y: 0.93, r: 0.072, apex: 0.068, windOut: 1.0, shade: 1.0 },
    ];

    for (let i = 0; i < farTiers.length; i += 1) {
      const t = farTiers[i];
      b.addCanopyWhorl({
        cx: 0,
        cy: t.y,
        cz: 0,
        radius: t.r,
        apexLift: t.apex,
        phaseOffset: i * 0.55,
        windInner: 0.08,
        windOuter: t.windOut,
        innerShade: t.shade * 0.86,
        outerShade: t.shade,
      });
    }
  }

  return b.build();
}

function buildHorsetail(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('horsetail', near);
  const stemColor = new THREE.Color(1, 1, 1);

  if (near) {
    // Cluster of 5 tall segmented reed stalks with nodal rings & whorled micro-branches (no flowers).
    const stalks = [
      { x: 0.0, z: 0.0, h: 1.0, r: 0.023, leanX: 0.01, leanZ: -0.008 },
      { x: 0.056, z: 0.032, h: 0.88, r: 0.019, leanX: 0.038, leanZ: 0.022 },
      { x: -0.052, z: 0.04, h: 0.82, r: 0.018, leanX: -0.035, leanZ: 0.028 },
      { x: 0.038, z: -0.056, h: 0.78, r: 0.017, leanX: 0.026, leanZ: -0.036 },
      { x: -0.044, z: -0.048, h: 0.92, r: 0.02, leanX: -0.028, leanZ: -0.032 },
    ];

    for (let i = 0; i < stalks.length; i += 1) {
      const s = stalks[i];
      const rings = [];
      const segments = 3;
      for (let k = 0; k <= segments; k += 1) {
        const t = k / segments;
        const bend = t * t;
        rings.push({
          x: s.x + s.leanX * bend,
          y: t * s.h,
          z: s.z + s.leanZ * bend,
          radius: s.r * (1.0 - t * 0.42),
          shade: k % 2 === 1 ? 0.84 : 1.0,
          windWeight: bend * 0.96,
        });
      }
      b.addSpineTube(rings, 4, stemColor, 1.0, false);

      // Dark jointed node rings & radiating bristle whorls on two upper nodes.
      for (let k = 1; k <= 2; k += 1) {
        const t = k === 1 ? 0.42 : 0.74;
        const bend = t * t;
        const nx = s.x + s.leanX * bend;
        const ny = t * s.h;
        const nz = s.z + s.leanZ * bend;
        const nr = s.r * (1.0 - t * 0.35);

        b.addSpineTube(
          [
            { x: nx, y: ny - 0.014, z: nz, radius: nr * 1.28, shade: 0.62, windWeight: bend * 0.96 },
            { x: nx, y: ny + 0.014, z: nz, radius: nr * 1.28, shade: 0.62, windWeight: bend * 0.96 },
          ],
          4,
          barkColor,
          0.0,
          false,
        );

        b.addCanopyWhorl({
          cx: nx,
          cy: ny,
          cz: nz,
          radius: k === 1 ? 0.072 : 0.056,
          apexLift: 0.008,
          phaseOffset: i * 0.7 + k * 0.5,
          windInner: bend * 0.9,
          windOuter: Math.min(1.0, bend * 0.95 + 0.08),
          innerShade: 0.84,
          outerShade: 0.98,
        });
      }
    }
  } else {
    // Far LOD: 4 slender jointed reed stalks with upper bristle rings.
    const farStalks = [
      { x: 0.0, z: 0.0, h: 1.0, r: 0.025, leanX: 0.012, leanZ: -0.008 },
      { x: 0.056, z: 0.032, h: 0.86, r: 0.02, leanX: 0.038, leanZ: 0.022 },
      { x: -0.052, z: 0.036, h: 0.82, r: 0.019, leanX: -0.036, leanZ: 0.028 },
      { x: -0.015, z: -0.058, h: 0.9, r: 0.021, leanX: -0.012, leanZ: -0.036 },
    ];
    for (let i = 0; i < farStalks.length; i += 1) {
      const s = farStalks[i];
      b.addSpineTube(
        [
          { x: s.x, y: 0.0, z: s.z, radius: s.r, shade: 0.82, windWeight: 0.0 },
          {
            x: s.x + s.leanX * 0.35,
            y: s.h * 0.55,
            z: s.z + s.leanZ * 0.35,
            radius: s.r * 0.82,
            shade: 0.94,
            windWeight: 0.34,
          },
          {
            x: s.x + s.leanX,
            y: s.h,
            z: s.z + s.leanZ,
            radius: s.r * 0.56,
            shade: 1.0,
            windWeight: 1.0,
          },
        ],
        4,
        stemColor,
        1.0,
        false,
      );
      b.addCanopyWhorl({
        cx: s.x + s.leanX * 0.5,
        cy: s.h * 0.68,
        cz: s.z + s.leanZ * 0.5,
        radius: 0.072,
        apexLift: 0.01,
        phaseOffset: i * 0.8,
        windInner: 0.5,
        windOuter: 0.85,
        innerShade: 0.84,
        outerShade: 0.96,
      });
    }
  }

  return b.build();
}

function buildMagnolia(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('magnolia', near);
  const petalOuter = new THREE.Color('#fff4ea');
  const petalInner = new THREE.Color('#f7d8d6');
  const blossomCenter = new THREE.Color('#e8b84a');

  if (near) {
    // Broad hardwood trunk dividing into 5 spreading primary limbs.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.044, shade: 0.76, windWeight: 0.0 },
        { x: -0.008, y: 0.22, z: 0.006, radius: 0.035, shade: 0.9, windWeight: 0.0 },
        { x: 0.005, y: 0.43, z: -0.004, radius: 0.028, shade: 1.0, windWeight: 0.07 },
      ],
      6,
      barkColor,
      0.0,
      false,
    );

    const limbs = [
      { az: 0.15, reach: 0.21, topY: 0.7, r: 0.19, apex: 0.095, tilt: 0.022 },
      { az: 1.4, reach: 0.19, topY: 0.76, r: 0.18, apex: 0.09, tilt: -0.02 },
      { az: 2.65, reach: 0.22, topY: 0.72, r: 0.2, apex: 0.095, tilt: 0.024 },
      { az: 3.9, reach: 0.18, topY: 0.74, r: 0.18, apex: 0.088, tilt: -0.018 },
      { az: 5.15, reach: 0.2, topY: 0.78, r: 0.185, apex: 0.095, tilt: 0.02 },
    ];

    for (let i = 0; i < limbs.length; i += 1) {
      const l = limbs[i];
      const lx = Math.cos(l.az) * l.reach;
      const lz = Math.sin(l.az) * l.reach;

      b.addSpineTube(
        [
          { x: 0.004, y: 0.41, z: -0.002, radius: 0.019, shade: 0.94, windWeight: 0.07 },
          { x: lx, y: l.topY, z: lz, radius: 0.011, shade: 1.0, windWeight: 0.24 },
        ],
        4,
        barkColor,
        0.0,
        false,
      );

      // Broad glossy green hardwood foliage mound.
      b.addCanopyWhorl({
        cx: lx,
        cy: l.topY,
        cz: lz,
        radius: l.r,
        apexLift: l.apex,
        phaseOffset: l.az,
        tiltX: Math.cos(l.az) * l.tilt,
        tiltZ: Math.sin(l.az) * l.tilt,
        windInner: 0.24,
        windOuter: 0.84,
        innerShade: 0.84,
        outerShade: 0.99,
      });

      // Cupped creamy-white/pale-pink early magnolia blossoms along outer crown.
      const bx = lx + Math.cos(l.az + 0.32) * l.r * 0.62;
      const bz = lz + Math.sin(l.az + 0.32) * l.r * 0.62;
      b.addBlossom({
        cx: bx,
        cy: l.topY + l.apex * 0.58,
        cz: bz,
        radius: 0.056,
        petals: 6,
        tiltX: Math.cos(l.az) * 0.28,
        tiltZ: Math.sin(l.az) * 0.28,
        petalOuterColor: petalOuter,
        petalInnerColor: petalInner,
        centerColor: blossomCenter,
        windWeight: 0.72,
        phaseOffset: i * 0.5,
      });
    }

    // Lush central crown dome reaching y = 1.00 + upper blossoms.
    b.addCanopyWhorl({
      cx: 0,
      cy: 0.86,
      cz: 0,
      radius: 0.21,
      apexLift: 0.135,
      phaseOffset: 0.4,
      windInner: 0.28,
      windOuter: 1.0,
      innerShade: 0.88,
      outerShade: 1.02,
    });

    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      b.addBlossom({
        cx: Math.cos(a) * 0.11,
        cy: 0.945,
        cz: Math.sin(a) * 0.11,
        radius: 0.052,
        petals: 6,
        tiltX: Math.cos(a) * 0.22,
        tiltZ: Math.sin(a) * 0.22,
        petalOuterColor: petalOuter,
        petalInnerColor: petalInner,
        centerColor: blossomCenter,
        windWeight: 0.92,
        phaseOffset: a,
      });
    }
  } else {
    // Far LOD: sturdy trunk + 4 broad green lobes + 4 creamy-pink blossom highlights.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.044, shade: 0.8, windWeight: 0.0 },
        { x: 0, y: 0.68, z: 0, radius: 0.018, shade: 1.0, windWeight: 0.16 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farPads = [
      { x: 0.16, y: 0.72, z: 0.06, r: 0.19, apex: 0.09, wind: 0.78, shade: 0.92 },
      { x: -0.15, y: 0.75, z: 0.08, r: 0.19, apex: 0.095, wind: 0.82, shade: 0.95 },
      { x: 0.0, y: 0.73, z: -0.17, r: 0.185, apex: 0.09, wind: 0.78, shade: 0.93 },
      { x: 0.0, y: 0.87, z: 0.01, r: 0.21, apex: 0.13, wind: 1.0, shade: 1.0 },
    ];
    for (let i = 0; i < farPads.length; i += 1) {
      const p = farPads[i];
      b.addSpineTube(
        [
          { x: 0, y: 0.5, z: 0, radius: 0.016, shade: 0.86, windWeight: 0.1 },
          { x: p.x, y: p.y, z: p.z, radius: 0.008, shade: 1, windWeight: 0.2 },
        ],
        3,
        barkColor,
      );
      b.addCanopyWhorl({
        cx: p.x,
        cy: p.y,
        cz: p.z,
        radius: p.r,
        apexLift: p.apex,
        phaseOffset: i * 0.6,
        windInner: 0.22,
        windOuter: p.wind,
        innerShade: p.shade * 0.88,
        outerShade: p.shade,
      });
      b.addBlossom({
        cx: p.x * 1.08,
        cy: p.y + p.apex * 0.72,
        cz: p.z * 1.08,
        radius: 0.064,
        petals: 5,
        petalOuterColor: petalOuter,
        petalInnerColor: petalInner,
        centerColor: blossomCenter,
        windWeight: p.wind,
        phaseOffset: i * 0.7,
      });
    }
  }

  return b.build();
}

function buildPalm(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('palm', near);

  if (near) {
    // Gracefully curved ringed trunk with subtle leaf-scar shade banding.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.044, shade: 0.72, windWeight: 0.0 },
        { x: 0.016, y: 0.18, z: 0.008, radius: 0.036, shade: 0.94, windWeight: 0.0 },
        { x: 0.042, y: 0.36, z: 0.018, radius: 0.032, shade: 0.8, windWeight: 0.04 },
        { x: 0.066, y: 0.54, z: 0.012, radius: 0.029, shade: 0.96, windWeight: 0.09 },
        { x: 0.072, y: 0.72, z: 0.0, radius: 0.026, shade: 0.84, windWeight: 0.14 },
        { x: 0.058, y: 0.84, z: -0.006, radius: 0.03, shade: 1.0, windWeight: 0.19 },
      ],
      6,
      barkColor,
      0.0,
      true,
    );

    // 6 wide sweeping lower palm fronds.
    const outerCount = 9;
    for (let i = 0; i < outerCount; i += 1) {
      const az = (i / outerCount) * Math.PI * 2 + 0.18;
      b.addFrondBlade({
        originX: 0.058,
        originY: 0.84,
        originZ: -0.006,
        azimuth: az,
        length: 0.44,
        maxWidth: 0.13,
        riseHeight: 0.19,
        tipDroop: 0.31,
        segments: 4,
        windBase: 0.19,
        windTip: 0.96,
        baseShade: 0.82,
        tipShade: 0.98,
      });
    }

    // 4 taller arching upper crown fronds.
    const innerCount = 6;
    for (let i = 0; i < innerCount; i += 1) {
      const az = (i / innerCount) * Math.PI * 2 + 0.65;
      b.addFrondBlade({
        originX: 0.058,
        originY: 0.855,
        originZ: -0.006,
        azimuth: az,
        length: 0.35,
        maxWidth: 0.115,
        riseHeight: 0.25,
        tipDroop: 0.14,
        segments: 4,
        windBase: 0.19,
        windTip: 1.0,
        baseShade: 0.88,
        tipShade: 1.02,
      });
    }
  } else {
    // Far LOD: curved 4-sided trunk + 6 arching 2-seg palm fronds.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.044, shade: 0.78, windWeight: 0.0 },
        { x: 0.048, y: 0.42, z: 0.012, radius: 0.032, shade: 0.92, windWeight: 0.07 },
        { x: 0.056, y: 0.84, z: -0.006, radius: 0.028, shade: 1.0, windWeight: 0.18 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farCount = 8;
    for (let i = 0; i < farCount; i += 1) {
      const az = (i / farCount) * Math.PI * 2;
      const inner = i % 2 === 1;
      b.addFrondBlade({
        originX: 0.056,
        originY: 0.84,
        originZ: -0.006,
        azimuth: az,
        length: inner ? 0.35 : 0.43,
        maxWidth: 0.14,
        riseHeight: inner ? 0.25 : 0.19,
        tipDroop: inner ? 0.14 : 0.29,
        segments: 2,
        windBase: 0.18,
        windTip: 1.0,
        baseShade: 0.85,
        tipShade: 1.0,
      });
    }
  }

  return b.build();
}

function buildFloweringShrub(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('flowering-shrub', near);
  const petalOuter = new THREE.Color('#ffbe88');
  const petalInner = new THREE.Color('#fff2d2');
  const blossomCenter = new THREE.Color('#d97d2c');

  if (near) {
    // Low branching woody shrub stems.
    const stems = [
      { x: 0.0, z: 0.0, tx: 0.02, ty: 0.56, tz: 0.01 },
      { x: 0.02, z: 0.01, tx: 0.24, ty: 0.44, tz: 0.14 },
      { x: -0.02, z: 0.02, tx: -0.22, ty: 0.46, tz: 0.18 },
      { x: 0.01, z: -0.02, tx: 0.18, ty: 0.42, tz: -0.22 },
      { x: -0.02, z: -0.01, tx: -0.24, ty: 0.45, tz: -0.14 },
    ];
    for (const s of stems) {
      b.addSpineTube(
        [
          { x: s.x, y: 0.0, z: s.z, radius: 0.036, shade: 0.74, windWeight: 0.0 },
          { x: s.tx, y: s.ty, z: s.tz, radius: 0.018, shade: 0.96, windWeight: 0.22 },
        ],
        4,
        barkColor,
        0.0,
        false,
      );
    }

    // Compact rounded leafy lobes forming a lush understory cushion.
    const lobes = [
      { x: 0.02, y: 0.62, z: 0.01, r: 0.34, apex: 0.31, wind: 0.95 },
      { x: 0.28, y: 0.44, z: 0.14, r: 0.26, apex: 0.22, wind: 0.8 },
      { x: -0.26, y: 0.46, z: 0.18, r: 0.27, apex: 0.23, wind: 0.82 },
      { x: 0.2, y: 0.42, z: -0.24, r: 0.25, apex: 0.21, wind: 0.78 },
      { x: -0.26, y: 0.45, z: -0.16, r: 0.26, apex: 0.22, wind: 0.82 },
    ];
    for (let i = 0; i < lobes.length; i += 1) {
      const l = lobes[i];
      b.addCanopyWhorl({
        cx: l.x,
        cy: l.y,
        cz: l.z,
        radius: l.r,
        apexLift: l.apex,
        phaseOffset: i * 0.52,
        windInner: 0.24,
        windOuter: l.wind,
        innerShade: 0.82,
        outerShade: 0.98,
      });
    }

    // Warm early-angiosperm blossoms dotted across the leafy dome.
    const blooms = [
      { x: 0.08, y: 0.91, z: 0.14, r: 0.085, tx: 0.18, tz: 0.24 },
      { x: -0.12, y: 0.88, z: -0.1, r: 0.08, tx: -0.22, tz: -0.16 },
      { x: 0.34, y: 0.65, z: 0.2, r: 0.078, tx: 0.32, tz: 0.2 },
      { x: -0.32, y: 0.67, z: 0.24, r: 0.082, tx: -0.28, tz: 0.26 },
      { x: 0.26, y: 0.62, z: -0.28, r: 0.075, tx: 0.24, tz: -0.3 },
      { x: -0.3, y: 0.66, z: -0.2, r: 0.078, tx: -0.3, tz: -0.22 },
      { x: 0.02, y: 0.72, z: 0.32, r: 0.072, tx: 0.04, tz: 0.38 },
      { x: -0.04, y: 0.7, z: -0.32, r: 0.072, tx: -0.06, tz: -0.36 },
    ];
    for (let i = 0; i < blooms.length; i += 1) {
      const bl = blooms[i];
      b.addBlossom({
        cx: bl.x,
        cy: bl.y,
        cz: bl.z,
        radius: bl.r,
        petals: 5,
        tiltX: bl.tx,
        tiltZ: bl.tz,
        petalOuterColor: petalOuter,
        petalInnerColor: petalInner,
        centerColor: blossomCenter,
        windWeight: 0.85,
        phaseOffset: i * 0.65,
      });
    }
  } else {
    // Far LOD: compact woody stem + 3 leafy lobes + 4 warm blossom pops.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.055, shade: 0.76, windWeight: 0.0 },
        { x: 0, y: 0.42, z: 0, radius: 0.032, shade: 0.96, windWeight: 0.14 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    const farLobes = [
      { x: 0.0, y: 0.64, z: 0.0, r: 0.36, apex: 0.32, wind: 0.95 },
      { x: 0.24, y: 0.46, z: 0.14, r: 0.28, apex: 0.24, wind: 0.8 },
      { x: -0.24, y: 0.46, z: -0.14, r: 0.28, apex: 0.24, wind: 0.8 },
    ];
    for (let i = 0; i < farLobes.length; i += 1) {
      const l = farLobes[i];
      b.addSpineTube(
        [
          { x: 0, y: 0.14, z: 0, radius: 0.016, shade: 0.86, windWeight: 0.1 },
          { x: l.x, y: l.y, z: l.z, radius: 0.008, shade: 1, windWeight: 0.2 },
        ],
        3,
        barkColor,
      );
      b.addCanopyWhorl({
        cx: l.x,
        cy: l.y,
        cz: l.z,
        radius: l.r,
        apexLift: l.apex,
        phaseOffset: i * 0.6,
        windInner: 0.2,
        windOuter: l.wind,
        innerShade: 0.84,
        outerShade: 0.98,
      });
    }

    const farBlooms = [
      { x: 0.1, y: 0.9, z: 0.12 },
      { x: -0.14, y: 0.86, z: -0.1 },
      { x: 0.28, y: 0.68, z: 0.16 },
      { x: -0.28, y: 0.68, z: -0.16 },
    ];
    for (let i = 0; i < farBlooms.length; i += 1) {
      const bl = farBlooms[i];
      b.addBlossom({
        cx: bl.x,
        cy: bl.y,
        cz: bl.z,
        radius: 0.09,
        petals: 5,
        petalOuterColor: petalOuter,
        petalInnerColor: petalInner,
        centerColor: blossomCenter,
        windWeight: 0.85,
        phaseOffset: i * 0.7,
      });
    }
  }

  return b.build();
}

function buildWilliamsonia(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('williamsonia', near);
  // Warm golden-ochre / rusty-red Bennettitalean reproductive strobili (not true angiosperm flowers).
  const coneOuter = new THREE.Color('#c85a24');
  const coneInner = new THREE.Color('#e29a2e');
  const coneCenter = new THREE.Color('#6b2d14');

  const primaries = [
    { az: 0.24, reach: 0.132, topY: 0.57 },
    { az: 2.34, reach: 0.128, topY: 0.585 },
    { az: 4.44, reach: 0.136, topY: 0.56 },
  ];

  if (near) {
    // Short stout textured lower trunk splitting into dichotomous Y-branching limbs.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.068, shade: 0.74, windWeight: 0.0 },
        { x: 0.004, y: 0.17, z: -0.003, radius: 0.054, shade: 0.88, windWeight: 0.0 },
        { x: 0.0, y: 0.34, z: 0.0, radius: 0.048, shade: 0.96, windWeight: 0.05 },
      ],
      6,
      barkColor,
      0.0,
      true,
    );

    const innerForks: Array<{ x: number; y: number; z: number; az: number }> = [];

    for (let i = 0; i < primaries.length; i += 1) {
      const p = primaries[i];
      const cosP = Math.cos(p.az);
      const sinP = Math.sin(p.az);
      const px = cosP * p.reach;
      const pz = sinP * p.reach;

      // Generation 1: 3 primary curved limbs (3 rings).
      b.addSpineTube(
        [
          { x: 0, y: 0.32, z: 0, radius: 0.036, shade: 0.9, windWeight: 0.05 },
          { x: cosP * p.reach * 0.52, y: 0.445, z: sinP * p.reach * 0.52, radius: 0.029, shade: 0.96, windWeight: 0.12 },
          { x: px, y: p.topY, z: pz, radius: 0.024, shade: 1.0, windWeight: 0.18 },
        ],
        5,
        barkColor,
        0.0,
        true,
      );

      // Reproductive cone nestled in each primary Y-fork.
      b.addBlossom({
        cx: px * 0.96,
        cy: p.topY + 0.015,
        cz: pz * 0.96,
        radius: 0.044,
        petals: 7,
        tiltX: cosP * 0.22,
        tiltZ: sinP * 0.22,
        petalOuterColor: coneOuter,
        petalInnerColor: coneInner,
        centerColor: coneCenter,
        windWeight: 0.24,
        phaseOffset: p.az,
      });

      // Generation 2: 3 secondary dichotomous curved limbs per primary (9 total) fanning into flat umbrella crown.
      const children = [
        { az: p.az - 0.52, targetR: 0.225, targetY: 0.775, inner: false },
        { az: p.az + 0.52, targetR: 0.22, targetY: 0.785, inner: false },
        { az: p.az + 0.06, targetR: 0.092, targetY: 0.815, inner: true },
      ];

      for (let c = 0; c < children.length; c += 1) {
        const ch = children[c];
        const tx = Math.cos(ch.az) * ch.targetR;
        const tz = Math.sin(ch.az) * ch.targetR;
        const mid1X = px + (tx - px) * 0.36;
        const mid1Z = pz + (tz - pz) * 0.36;
        const mid2X = px + (tx - px) * 0.74;
        const mid2Z = pz + (tz - pz) * 0.74;

        b.addSpineTube(
          [
            { x: px, y: p.topY - 0.01, z: pz, radius: 0.02, shade: 0.94, windWeight: 0.18 },
            { x: mid1X, y: p.topY + (ch.targetY - p.topY) * 0.34, z: mid1Z, radius: 0.017, shade: 0.97, windWeight: 0.23 },
            { x: mid2X, y: p.topY + (ch.targetY - p.topY) * 0.72, z: mid2Z, radius: 0.0145, shade: 1.0, windWeight: 0.28 },
            { x: tx, y: ch.targetY, z: tz, radius: 0.0125, shade: 1.02, windWeight: 0.32 },
          ],
          4,
          barkColor,
          0.0,
          true,
        );

        if (ch.inner) {
          innerForks.push({ x: tx, y: ch.targetY, z: tz, az: ch.az });
        }

        // Tight rosette of spiky pinnate cycad-like fronds at each secondary branch tip.
        const frondCount = 7;
        for (let f = 0; f < frondCount; f += 1) {
          const faz = ch.az + (f / frondCount) * Math.PI * 2 + c * 0.35;
          b.addFrondBlade({
            originX: tx,
            originY: ch.targetY - 0.005,
            originZ: tz,
            azimuth: faz,
            length: ch.inner ? 0.142 : 0.132,
            maxWidth: 0.042,
            riseHeight: ch.inner ? 0.182 : 0.162,
            tipDroop: ch.inner ? 0.026 : 0.036,
            segments: 1,
            windBase: 0.3,
            windTip: ch.inner ? 0.98 : 0.88,
            baseShade: 0.8,
            tipShade: 1.0,
          });
        }
      }
    }

    // Two additional amber-rust reproductive cones nestled in the upper inner crown forks.
    for (let i = 0; i < 2; i += 1) {
      const f = innerForks[i];
      b.addBlossom({
        cx: f.x,
        cy: f.y + 0.02,
        cz: f.z,
        radius: 0.046,
        petals: 7,
        tiltX: Math.cos(f.az) * 0.14,
        tiltZ: Math.sin(f.az) * 0.14,
        petalOuterColor: coneOuter,
        petalInnerColor: coneInner,
        centerColor: coneCenter,
        windWeight: 0.42,
        phaseOffset: f.az + 0.6,
      });
    }
  } else {
    // Far LOD: lower trunk + 3 primary + 6 outer secondary limbs + simplified umbrella rosettes + 3 cones.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.068, shade: 0.76, windWeight: 0.0 },
        { x: 0, y: 0.34, z: 0, radius: 0.048, shade: 0.96, windWeight: 0.05 },
      ],
      4,
      barkColor,
      0.0,
      false,
    );

    for (let i = 0; i < primaries.length; i += 1) {
      const p = primaries[i];
      const cosP = Math.cos(p.az);
      const sinP = Math.sin(p.az);
      const px = cosP * p.reach;
      const pz = sinP * p.reach;

      b.addSpineTube(
        [
          { x: 0, y: 0.32, z: 0, radius: 0.036, shade: 0.9, windWeight: 0.05 },
          { x: px * 0.55, y: 0.45, z: pz * 0.55, radius: 0.029, shade: 0.96, windWeight: 0.12 },
          { x: px, y: p.topY, z: pz, radius: 0.024, shade: 1.0, windWeight: 0.18 },
        ],
        3,
        barkColor,
        0.0,
        false,
      );

      b.addBlossom({
        cx: px * 0.96,
        cy: p.topY + 0.015,
        cz: pz * 0.96,
        radius: 0.05,
        petals: 5,
        petalOuterColor: coneOuter,
        petalInnerColor: coneInner,
        centerColor: coneCenter,
        windWeight: 0.24,
        phaseOffset: p.az,
      });

      for (const offset of [-0.52, 0.52]) {
        const caz = p.az + offset;
        const tx = Math.cos(caz) * 0.225;
        const tz = Math.sin(caz) * 0.225;
        b.addSpineTube(
          [
            { x: px, y: p.topY - 0.01, z: pz, radius: 0.019, shade: 0.94, windWeight: 0.18 },
            { x: (px + tx) * 0.5, y: 0.68, z: (pz + tz) * 0.5, radius: 0.015, shade: 0.98, windWeight: 0.25 },
            { x: tx, y: 0.78, z: tz, radius: 0.012, shade: 1.0, windWeight: 0.32 },
          ],
          3,
          barkColor,
          0.0,
          false,
        );

        for (let f = 0; f < 4; f += 1) {
          const faz = caz + (f / 4) * Math.PI * 2;
          b.addFrondBlade({
            originX: tx,
            originY: 0.775,
            originZ: tz,
            azimuth: faz,
            length: 0.135,
            maxWidth: 0.048,
            riseHeight: 0.165,
            tipDroop: 0.035,
            segments: 2,
            windBase: 0.3,
            windTip: 0.9,
            baseShade: 0.82,
            tipShade: 1.0,
          });
        }
      }
    }

    // Central umbrella rosette for far LOD silhouette continuity.
    for (let f = 0; f < 5; f += 1) {
      const faz = (f / 5) * Math.PI * 2 + 0.3;
      b.addFrondBlade({
        originX: 0,
        originY: 0.81,
        originZ: 0,
        azimuth: faz,
        length: 0.155,
        maxWidth: 0.052,
        riseHeight: 0.185,
        tipDroop: 0.028,
        segments: 2,
        windBase: 0.32,
        windTip: 0.98,
        baseShade: 0.86,
        tipShade: 1.02,
      });
    }
  }

  return b.build();
}

function buildWollemia(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('wollemia', near);

  // Coppicing cluster of 3 slender dark-chocolate trunks rising from a shared root base.
  const stems = [
    {
      rings: [
        { x: 0.012, y: 0.0, z: 0.006, radius: 0.032, shade: 0.72, windWeight: 0.0 },
        { x: 0.022, y: 0.3, z: 0.012, radius: 0.024, shade: 0.86, windWeight: 0.02 },
        { x: 0.026, y: 0.62, z: 0.01, radius: 0.016, shade: 0.95, windWeight: 0.1 },
        { x: 0.018, y: 0.96, z: 0.006, radius: 0.007, shade: 1.02, windWeight: 0.22 },
      ],
      whorlsNear: [
        { y: 0.42, x: 0.024, z: 0.011, r: 0.165, apex: 0.04, windIn: 0.06, windOut: 0.56, sIn: 0.74, sOut: 0.9 },
        { y: 0.55, x: 0.025, z: 0.011, r: 0.175, apex: 0.042, windIn: 0.09, windOut: 0.7, sIn: 0.78, sOut: 0.94 },
        { y: 0.68, x: 0.025, z: 0.009, r: 0.16, apex: 0.044, windIn: 0.13, windOut: 0.82, sIn: 0.82, sOut: 0.97 },
        { y: 0.81, x: 0.022, z: 0.008, r: 0.135, apex: 0.048, windIn: 0.17, windOut: 0.92, sIn: 0.87, sOut: 1.0 },
        { y: 0.94, x: 0.019, z: 0.006, r: 0.085, apex: 0.056, windIn: 0.22, windOut: 1.0, sIn: 0.92, sOut: 1.03 },
      ],
      whorlsFar: [
        { y: 0.44, x: 0.024, z: 0.011, r: 0.175, apex: 0.042, windOut: 0.6, shade: 0.9 },
        { y: 0.69, x: 0.025, z: 0.009, r: 0.165, apex: 0.046, windOut: 0.82, shade: 0.96 },
        { y: 0.93, x: 0.019, z: 0.006, r: 0.095, apex: 0.058, windOut: 1.0, shade: 1.02 },
      ],
    },
    {
      rings: [
        { x: -0.024, y: 0.0, z: 0.018, radius: 0.027, shade: 0.72, windWeight: 0.0 },
        { x: -0.052, y: 0.28, z: 0.036, radius: 0.02, shade: 0.86, windWeight: 0.02 },
        { x: -0.068, y: 0.58, z: 0.044, radius: 0.014, shade: 0.95, windWeight: 0.11 },
        { x: -0.062, y: 0.88, z: 0.038, radius: 0.006, shade: 1.0, windWeight: 0.22 },
      ],
      whorlsNear: [
        { y: 0.39, x: -0.058, z: 0.039, r: 0.145, apex: 0.038, windIn: 0.06, windOut: 0.54, sIn: 0.72, sOut: 0.88 },
        { y: 0.54, x: -0.066, z: 0.043, r: 0.15, apex: 0.04, windIn: 0.1, windOut: 0.68, sIn: 0.78, sOut: 0.93 },
        { y: 0.7, x: -0.066, z: 0.042, r: 0.13, apex: 0.044, windIn: 0.15, windOut: 0.82, sIn: 0.84, sOut: 0.97 },
        { y: 0.86, x: -0.062, z: 0.038, r: 0.085, apex: 0.052, windIn: 0.2, windOut: 0.96, sIn: 0.9, sOut: 1.01 },
      ],
      whorlsFar: [
        { y: 0.44, x: -0.06, z: 0.04, r: 0.155, apex: 0.04, windOut: 0.6, shade: 0.9 },
        { y: 0.76, x: -0.065, z: 0.041, r: 0.125, apex: 0.048, windOut: 0.88, shade: 0.98 },
      ],
    },
    {
      rings: [
        { x: 0.004, y: 0.0, z: -0.026, radius: 0.024, shade: 0.72, windWeight: 0.0 },
        { x: 0.018, y: 0.26, z: -0.058, radius: 0.017, shade: 0.86, windWeight: 0.02 },
        { x: 0.026, y: 0.54, z: -0.076, radius: 0.012, shade: 0.95, windWeight: 0.1 },
        { x: 0.024, y: 0.78, z: -0.068, radius: 0.005, shade: 1.0, windWeight: 0.2 },
      ],
      whorlsNear: [
        { y: 0.4, x: 0.022, z: -0.067, r: 0.13, apex: 0.036, windIn: 0.06, windOut: 0.52, sIn: 0.72, sOut: 0.88 },
        { y: 0.53, x: 0.026, z: -0.076, r: 0.135, apex: 0.038, windIn: 0.1, windOut: 0.66, sIn: 0.77, sOut: 0.92 },
        { y: 0.66, x: 0.025, z: -0.072, r: 0.115, apex: 0.042, windIn: 0.14, windOut: 0.8, sIn: 0.83, sOut: 0.96 },
        { y: 0.77, x: 0.024, z: -0.068, r: 0.08, apex: 0.048, windIn: 0.19, windOut: 0.92, sIn: 0.88, sOut: 1.0 },
      ],
      whorlsFar: [
        { y: 0.44, x: 0.024, z: -0.07, r: 0.14, apex: 0.038, windOut: 0.58, shade: 0.88 },
        { y: 0.7, x: 0.025, z: -0.071, r: 0.11, apex: 0.045, windOut: 0.84, shade: 0.96 },
      ],
    },
  ];

  if (near) {
    for (let s = 0; s < stems.length; s += 1) {
      const stem = stems[s];
      b.addSpineTube(stem.rings, 5, barkColor, 0.0, true);

      // Gently arching/weeping dark-chocolate side branches off each stem.
      for (let k = 0; k < 2; k += 1) {
        const az = s * 2.1 + k * 3.14 + 0.4;
        const baseY = 0.42 + k * 0.16;
        const ox = stem.rings[2].x;
        const oz = stem.rings[2].z;
        const cosA = Math.cos(az);
        const sinA = Math.sin(az);
        b.addSpineTube(
          [
            { x: ox, y: baseY, z: oz, radius: 0.008, shade: 0.86, windWeight: 0.08 },
            { x: ox + cosA * 0.07, y: baseY + 0.015, z: oz + sinA * 0.07, radius: 0.0055, shade: 0.94, windWeight: 0.24 },
            { x: ox + cosA * 0.135, y: baseY - 0.018, z: oz + sinA * 0.135, radius: 0.0035, shade: 1.0, windWeight: 0.45 },
          ],
          4,
          barkColor,
          0.0,
          false,
        );
      }

      for (let wIdx = 0; wIdx < stem.whorlsNear.length; wIdx += 1) {
        const w = stem.whorlsNear[wIdx];
        b.addCanopyWhorl({
          cx: w.x,
          cy: w.y,
          cz: w.z,
          radius: w.r,
          apexLift: w.apex,
          phaseOffset: s * 1.15 + wIdx * 0.62,
          windInner: w.windIn,
          windOuter: w.windOut,
          innerShade: w.sIn,
          outerShade: w.sOut,
        });
      }
    }
  } else {
    for (let s = 0; s < stems.length; s += 1) {
      const stem = stems[s];
      b.addSpineTube(
        [stem.rings[0], stem.rings[2], stem.rings[3]],
        4,
        barkColor,
        0.0,
        false,
      );
      for (let wIdx = 0; wIdx < stem.whorlsFar.length; wIdx += 1) {
        const w = stem.whorlsFar[wIdx];
        b.addCanopyWhorl({
          cx: w.x,
          cy: w.y,
          cz: w.z,
          radius: w.r,
          apexLift: w.apex,
          phaseOffset: s * 1.2 + wIdx * 0.7,
          windInner: 0.1,
          windOuter: w.windOut,
          innerShade: w.shade * 0.84,
          outerShade: w.shade,
        });
      }
    }
  }

  return b.build();
}

function buildMetasequoia(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('metasequoia', near);

  if (near) {
    // Monumental fluted buttressed reddish-brown trunk (radius 0.056 tapering to 0.012).
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.056, shade: 0.72, windWeight: 0.0 },
        { x: 0.002, y: 0.18, z: -0.001, radius: 0.039, shade: 0.84, windWeight: 0.0 },
        { x: -0.001, y: 0.42, z: 0.002, radius: 0.028, shade: 0.93, windWeight: 0.04 },
        { x: 0.001, y: 0.68, z: -0.001, radius: 0.02, shade: 0.98, windWeight: 0.1 },
        { x: 0, y: 0.95, z: 0, radius: 0.012, shade: 1.02, windWeight: 0.18 },
      ],
      10,
      barkColor,
      0.0,
      true,
    );

    // Sculpted fluted buttress root ribs flaring around the lower trunk.
    for (let i = 0; i < 5; i += 1) {
      const az = (i / 5) * Math.PI * 2 + 0.28;
      const cosA = Math.cos(az);
      const sinA = Math.sin(az);
      b.addSpineTube(
        [
          { x: cosA * 0.068, y: 0.0, z: sinA * 0.068, radius: 0.025, shade: 0.68, windWeight: 0.0 },
          { x: cosA * 0.042, y: 0.095, z: sinA * 0.042, radius: 0.017, shade: 0.8, windWeight: 0.0 },
          { x: cosA * 0.022, y: 0.22, z: sinA * 0.022, radius: 0.008, shade: 0.9, windWeight: 0.0 },
        ],
        4,
        barkColor,
        0.0,
        false,
      );
    }

    // Airy ascending lower & mid lateral boughs supporting the dawn redwood crown.
    const boughLevels = [
      { y: 0.34, reach: 0.18, phase: 0.3, w: 0.35 },
      { y: 0.54, reach: 0.19, phase: 1.08, w: 0.52 },
    ];
    for (const lvl of boughLevels) {
      for (let i = 0; i < 4; i += 1) {
        const az = lvl.phase + (i / 4) * Math.PI * 2;
        const cosA = Math.cos(az);
        const sinA = Math.sin(az);
        b.addSpineTube(
          [
            { x: 0, y: lvl.y, z: 0, radius: 0.011, shade: 0.88, windWeight: 0.06 },
            { x: cosA * lvl.reach * 0.55, y: lvl.y + 0.024, z: sinA * lvl.reach * 0.55, radius: 0.0075, shade: 0.95, windWeight: lvl.w * 0.55 },
            { x: cosA * lvl.reach, y: lvl.y + 0.042, z: sinA * lvl.reach, radius: 0.0045, shade: 1.0, windWeight: lvl.w },
          ],
          4,
          barkColor,
          0.0,
          false,
        );
      }
    }

    // Tall airy pyramidal-to-rounded crown with layered feathery foliage sprays.
    const tiers = [
      { y: 0.34, r: 0.22, apex: 0.032, windIn: 0.04, windOut: 0.48, shadeIn: 0.78, shadeOut: 0.92 },
      { y: 0.45, r: 0.25, apex: 0.038, windIn: 0.06, windOut: 0.6, shadeIn: 0.81, shadeOut: 0.95 },
      { y: 0.56, r: 0.235, apex: 0.04, windIn: 0.09, windOut: 0.72, shadeIn: 0.84, shadeOut: 0.97 },
      { y: 0.67, r: 0.21, apex: 0.042, windIn: 0.12, windOut: 0.82, shadeIn: 0.87, shadeOut: 0.99 },
      { y: 0.77, r: 0.175, apex: 0.046, windIn: 0.15, windOut: 0.9, shadeIn: 0.9, shadeOut: 1.01 },
      { y: 0.86, r: 0.138, apex: 0.052, windIn: 0.18, windOut: 0.96, shadeIn: 0.93, shadeOut: 1.02 },
      { y: 0.94, r: 0.095, apex: 0.058, windIn: 0.2, windOut: 1.0, shadeIn: 0.96, shadeOut: 1.04 },
    ];

    for (let i = 0; i < tiers.length; i += 1) {
      const t = tiers[i];
      b.addCanopyWhorl({
        cx: 0,
        cy: t.y,
        cz: 0,
        radius: t.r,
        apexLift: t.apex,
        phaseOffset: i * 0.58,
        windInner: t.windIn,
        windOuter: t.windOut,
        innerShade: t.shadeIn,
        outerShade: t.shadeOut,
      });
    }
  } else {
    // Far LOD: wide buttressed trunk + 5 airy pyramidal-to-rounded crown layers.
    b.addSpineTube(
      [
        { x: 0, y: 0.0, z: 0, radius: 0.062, shade: 0.74, windWeight: 0.0 },
        { x: 0, y: 0.22, z: 0, radius: 0.038, shade: 0.88, windWeight: 0.02 },
        { x: 0, y: 0.95, z: 0, radius: 0.012, shade: 1.0, windWeight: 0.18 },
      ],
      5,
      barkColor,
      0.0,
      false,
    );

    const farTiers = [
      { y: 0.36, r: 0.23, apex: 0.036, windOut: 0.52, shade: 0.92 },
      { y: 0.51, r: 0.25, apex: 0.04, windOut: 0.66, shade: 0.95 },
      { y: 0.66, r: 0.215, apex: 0.044, windOut: 0.8, shade: 0.98 },
      { y: 0.81, r: 0.16, apex: 0.05, windOut: 0.92, shade: 1.01 },
      { y: 0.94, r: 0.1, apex: 0.06, windOut: 1.0, shade: 1.03 },
    ];

    for (let i = 0; i < farTiers.length; i += 1) {
      const t = farTiers[i];
      b.addCanopyWhorl({
        cx: 0,
        cy: t.y,
        cz: 0,
        radius: t.r,
        apexLift: t.apex,
        phaseOffset: i * 0.64,
        windInner: 0.08,
        windOuter: t.windOut,
        innerShade: t.shade * 0.86,
        outerShade: t.shade,
      });
    }
  }

  return b.build();
}

function buildTempskya(barkColor: THREE.Color, near: boolean): THREE.BufferGeometry {
  const b = new PlantGeometryBuilder('tempskya', near);

  const spineAt = (t: number) => ({
    x: Math.sin(t * Math.PI * 0.85) * 0.036,
    y: t * 0.94,
    z: Math.sin(t * Math.PI * 1.1) * 0.018 - t * 0.01,
    r: 0.085 + (0.045 - 0.085) * Math.pow(t, 0.85),
  });

  if (near) {
    // Thick slightly curved tapering fibrous false-trunk column (radius 0.085 -> 0.045, y = 0..0.94).
    const trunkRings = [];
    const ringSteps = 5;
    for (let i = 0; i <= ringSteps; i += 1) {
      const t = i / ringSteps;
      const p = spineAt(t);
      trunkRings.push({
        x: p.x,
        y: p.y,
        z: p.z,
        radius: p.r,
        shade: 0.72 + t * 0.28,
        windWeight: t * t * 0.16,
      });
    }
    b.addSpineTube(trunkRings, 8, barkColor, 0.0, true);

    // Dozens of small-to-medium arching fern fronds bursting directly out along upper 70% (y = 0.28..0.94).
    const frondCount = 42;
    for (let i = 0; i < frondCount; i += 1) {
      const u = i / (frondCount - 1);
      const y = 0.28 + u * 0.655;
      const t = y / 0.94;
      const p = spineAt(t);
      const az = i * 2.399963 + 0.3;
      const len = (0.165 + 0.065 * Math.sin(u * Math.PI * 0.85)) * (0.9 + 0.14 * Math.sin(i * 7.3));

      b.addFrondBlade({
        originX: p.x + Math.cos(az) * p.r * 0.82,
        originY: y,
        originZ: p.z + Math.sin(az) * p.r * 0.82,
        azimuth: az,
        length: len,
        maxWidth: len * 0.38,
        riseHeight: 0.055 + u * 0.055,
        tipDroop: 0.125 - u * 0.065,
        segments: 1,
        windBase: 0.04 + u * 0.14,
        windTip: 0.45 + u * 0.55,
        baseShade: 0.76 + u * 0.14,
        tipShade: 0.92 + u * 0.1,
      });
    }

    // Upright shaggy crown tuft topping the botanical club (y -> 0.98..1.00).
    const top = spineAt(1.0);
    for (let i = 0; i < 6; i += 1) {
      const az = (i / 6) * Math.PI * 2 + 0.4;
      b.addFrondBlade({
        originX: top.x + Math.cos(az) * top.r * 0.45,
        originY: 0.93,
        originZ: top.z + Math.sin(az) * top.r * 0.45,
        azimuth: az,
        length: 0.15,
        maxWidth: 0.06,
        riseHeight: 0.11,
        tipDroop: 0.04,
        segments: 1,
        windBase: 0.16,
        windTip: 1.0,
        baseShade: 0.88,
        tipShade: 1.02,
      });
    }
  } else {
    // Far LOD: curved tapering false-trunk column + 18 lateral shaggy fronds + 4 crown fronds.
    const p0 = spineAt(0.0);
    const p1 = spineAt(0.5);
    const p2 = spineAt(1.0);
    b.addSpineTube(
      [
        { x: p0.x, y: p0.y, z: p0.z, radius: p0.r, shade: 0.74, windWeight: 0.0 },
        { x: p1.x, y: p1.y, z: p1.z, radius: p1.r, shade: 0.88, windWeight: 0.05 },
        { x: p2.x, y: p2.y, z: p2.z, radius: p2.r, shade: 0.98, windWeight: 0.14 },
      ],
      5,
      barkColor,
      0.0,
      true,
    );

    const farCount = 18;
    for (let i = 0; i < farCount; i += 1) {
      const u = i / (farCount - 1);
      const y = 0.28 + u * 0.65;
      const p = spineAt(y / 0.94);
      const az = i * 2.399963 + 0.3;
      const len = 0.175 + 0.06 * Math.sin(u * Math.PI * 0.85);
      b.addFrondBlade({
        originX: p.x + Math.cos(az) * p.r * 0.8,
        originY: y,
        originZ: p.z + Math.sin(az) * p.r * 0.8,
        azimuth: az,
        length: len,
        maxWidth: len * 0.44,
        riseHeight: 0.055 + u * 0.055,
        tipDroop: 0.12 - u * 0.06,
        segments: 2,
        windBase: 0.04 + u * 0.14,
        windTip: 0.48 + u * 0.52,
        baseShade: 0.78 + u * 0.14,
        tipShade: 0.94 + u * 0.08,
      });
    }

    for (let i = 0; i < 4; i += 1) {
      const az = (i / 4) * Math.PI * 2 + 0.5;
      b.addFrondBlade({
        originX: p2.x + Math.cos(az) * p2.r * 0.4,
        originY: 0.93,
        originZ: p2.z + Math.sin(az) * p2.r * 0.4,
        azimuth: az,
        length: 0.155,
        maxWidth: 0.068,
        riseHeight: 0.11,
        tipDroop: 0.04,
        segments: 2,
        windBase: 0.15,
        windTip: 1.0,
        baseShade: 0.88,
        tipShade: 1.02,
      });
    }
  }

  return b.build();
}

function buildForArchetype(
  archetype: FloraArchetype,
  barkColor: THREE.Color,
  near: boolean,
): THREE.BufferGeometry {
  switch (archetype) {
    case 'araucaria':
      return buildAraucaria(barkColor, near);
    case 'ginkgo':
      return buildGinkgo(barkColor, near);
    case 'tree-fern':
      return buildTreeFern(barkColor, near);
    case 'cycad':
      return buildCycad(barkColor, near);
    case 'ground-fern':
      return buildGroundFern(barkColor, near);
    case 'early-conifer':
      return buildEarlyConifer(barkColor, near);
    case 'horsetail':
      return buildHorsetail(barkColor, near);
    case 'magnolia':
      return buildMagnolia(barkColor, near);
    case 'palm':
      return buildPalm(barkColor, near);
    case 'flowering-shrub':
      return buildFloweringShrub(barkColor, near);
    case 'williamsonia':
      return buildWilliamsonia(barkColor, near);
    case 'wollemia':
      return buildWollemia(barkColor, near);
    case 'metasequoia':
      return buildMetasequoia(barkColor, near);
    case 'tempskya':
      return buildTempskya(barkColor, near);
  }
}

/**
 * Generates normalized near and far LOD geometries for a given flora species.
 */
export function createSpeciesGeometries(species: FloraSpeciesConfig): SpeciesLodGeometries {
  TEMP_COLOR.set(species.colors.trunk);
  const barkColor = TEMP_COLOR.clone();

  return {
    near: buildForArchetype(species.archetype, barkColor, true),
    far: buildForArchetype(species.archetype, barkColor, false),
  };
}
