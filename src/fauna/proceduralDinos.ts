import * as THREE from 'three';
import type { FaunaSpeciesConfig } from '../data/types';

/**
 * Five-part articulated geometry rig and pivot offsets (in local meters)
 * for a single fauna species. Feet rest at local `y = 0` and head faces `+Z`.
 *
 * Joint conventions:
 * - Quadrupeds (`brachiosaurus`, `diplodocus`, `stegosaurus`, `plateosaurus`,
 *   `postosuchus`, `triceratops`, `edmontosaurus`, `ankylosaurus`, `parasaurolophus`):
 *   `limbsA` = front leg pair, `limbsB` = rear leg pair.
 * - Bipeds (`allosaurus`, `compsognathus`, `coelophysis`, `herrerasaurus`, `tyrannosaurus`):
 *   `limbsA` = left leg, `limbsB` = right leg.
 * - Flyers (`pterosaur`):
 *   `limbsA` = left wing, `limbsB` = right wing.
 */
export interface ProceduralRigParts {
  body: THREE.BufferGeometry;
  neckHead: THREE.BufferGeometry;
  tail: THREE.BufferGeometry;
  limbsA: THREE.BufferGeometry;
  limbsB: THREE.BufferGeometry;
  pivots: {
    neckHead: [number, number, number];
    tail: [number, number, number];
    limbsA: [number, number, number];
    limbsB: [number, number, number];
  };
}

interface TubeRing {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  colorTop?: THREE.Color;
  colorBottom?: THREE.Color;
  colorMid?: THREE.Color;
  shade?: number;
}

const TEMP_COLOR = new THREE.Color();
const TEMP_CLAW = new THREE.Color('#3a332a');
const TEMP_HORN = new THREE.Color('#e5dac0');
const IRIS = new THREE.Color('#ba803e');
const TEMP_EYE = new THREE.Color('#181816');
const TEMP_A = new THREE.Vector3();
const TEMP_B = new THREE.Vector3();
const TEMP_C = new THREE.Vector3();
const TEMP_TANGENT = new THREE.Vector3();
const TEMP_RIGHT = new THREE.Vector3();
const TEMP_UP = new THREE.Vector3();
const TEMP_WORLD_UP = new THREE.Vector3(0, 1, 0);
const TEMP_FALLBACK_UP = new THREE.Vector3(0, 0, 1);

// Shape-preserving Hermite tangents flatten at local extrema. A thin
// tail stays positive and a shoulder rounds over without a visible ridge.
function radiusAt(rings: readonly TubeRing[], key: 'rx' | 'ry', i: number, t: number) {
  const a = rings[i][key], b = rings[i + 1][key];
  const delta = b - a;
  const slope = (d: number) => d * delta > 0 ? (2 * d * delta) / (d + delta) : 0;
  const start = i > 0 ? slope(a - rings[i - 1][key]) : delta;
  const end = i + 2 < rings.length ? slope(rings[i + 2][key] - b) : delta;
  return a + t * t * (3 - 2 * t) * delta + t * (1 - t) * ((1 - t) * start - t * end);
}

// Interpolate centers separately from the radii to avoid negative widths
// along thin tails. Only runs once when building a species mesh.
function refineProfile(source: readonly TubeRing[], steps: number): TubeRing[] {
  const path = new THREE.CatmullRomCurve3(source.map(p => new THREE.Vector3(p.x, p.y, p.z)));
  const output: TubeRing[] = [];
  for (let i = 0; i < source.length - 1; i++) {
    const a = source[i], b = source[i + 1];
    output.push(a);
    for (let j = 1; j < steps; j++) {
      const t = j / steps;
      const { x, y, z } = path.getPoint((i + t) / (source.length - 1));
      output.push({
        ...(t < .5 ? a : b), x, y, z,
        rx: radiusAt(source, 'rx', i, t),
        ry: radiusAt(source, 'ry', i, t),
      });
    }
  }
  output.push(source[source.length - 1]);
  return output;
}

/**
 * Lightweight indexed vertex-color BufferGeometry builder supporting smooth
 * elliptical loft tubes, flat-shaded plates/spikes, and sculpted wing sheets.
 */
class PartGeometryBuilder {
  private hasMuzzle = false;
  constructor(private readonly head = false) {}
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  private addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
  ): number {
    const idx = this.positions.length / 3;
    this.positions.push(x, y, z);

    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      this.normals.push(nx / len, ny / len, nz / len);
    } else {
      this.normals.push(0, 1, 0);
    }

    this.colors.push(r, g, b);
    return idx;
  }

  private addTri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /**
   * Adds a flat-shaded triangle whose normal is derived from its winding order.
   */
  addFlatTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    color: THREE.Color,
    shade = 1.0,
  ): void {
    TEMP_A.set(bx - ax, by - ay, bz - az);
    TEMP_B.set(cx - ax, cy - ay, cz - az);
    TEMP_C.crossVectors(TEMP_A, TEMP_B);
    const len = TEMP_C.length();
    if (len < 1e-6) {
      return;
    }
    const nx = TEMP_C.x / len;
    const ny = TEMP_C.y / len;
    const nz = TEMP_C.z / len;
    const r = Math.min(1, color.r * shade);
    const g = Math.min(1, color.g * shade);
    const b = Math.min(1, color.b * shade);

    const i0 = this.addVertex(ax, ay, az, nx, ny, nz, r, g, b);
    const i1 = this.addVertex(bx, by, bz, nx, ny, nz, r, g, b);
    const i2 = this.addVertex(cx, cy, cz, nx, ny, nz, r, g, b);
    this.addTri(i0, i1, i2);
  }

  /**
   * Adds a double-sided flat quad split into two triangles (used for thin plates
   * and pterosaur wing membranes so single-sided FrontSide materials render cleanly).
   */
  addTwoSidedQuad(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    topColor: THREE.Color,
    bottomColor: THREE.Color,
    shade = 1.0,
  ): void {
    this.addFlatTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, topColor, shade);
    this.addFlatTriangle(ax, ay, az, cx, cy, cz, dx, dy, dz, topColor, shade);
    this.addFlatTriangle(ax, ay, az, cx, cy, cz, bx, by, bz, bottomColor, shade * 0.9);
    this.addFlatTriangle(ax, ay, az, dx, dy, dz, cx, cy, cz, bottomColor, shade * 0.9);
  }

  addLeg(rings: readonly TubeRing[], segments: number, top: THREE.Color, bottom: THREE.Color): void {
    this.addLoftTube(rings, segments, top, bottom, true, true, true);
  }

  /**
   * Appends a smooth lofted elliptical tube with countershading support
   * (top primary color blending into lighter bottom secondary color).
   */
  addLoftTube(
    rings: readonly TubeRing[],
    radialSegments: number,
    defaultTop: THREE.Color,
    defaultBottom: THREE.Color,
    capStart = true,
    capEnd = true,
    leg = false,
  ): void {
    if (rings.length < 2) {
      return;
    }

    const first = rings[0], last = rings[rings.length - 1];
    const legStart = this.positions.length;
    const axial = !leg && rings.length >= 3 && first.x === 0 && last.x === 0 && Math.abs(last.z - first.z) > first.rx;

    const foot = leg && last.z - rings[rings.length - 2].z > last.rx;
    if (leg) {
      // Thigh, knee and ankle, with a rounded cap over the shoulder/hip pivot.
      const cap = { ...first, y: first.y + first.ry * .58, rx: first.rx * .36, ry: first.ry * .37 };
      const mid = { ...first, y: first.y + first.ry * .36, rx: first.rx * .82, ry: first.ry * .84 };
      const muscle = { ...first, y: first.y * .56 + rings[1].y * .44,
        z: first.z * .56 + rings[1].z * .44, rx: first.rx * 1.06, ry: first.ry * 1.13 };
      rings = [cap, mid, first, muscle, ...rings.slice(1)];
      if (foot) {
        // The last authored point marks the toes. Terminate the shank at the heel.
        rings = rings.slice(0, -1);
      } else {
        const ankle = rings[rings.length - 2];
        rings = [...rings.slice(0,-1), { ...last, y: last.y + last.ry * .82,
          rx: ankle.rx * .9, ry: ankle.ry * .9, colorTop: defaultTop, colorBottom: defaultBottom }, last];
      }
    }
    if (rings.length >= 3) rings = refineProfile(rings, axial ? 4 : 2);
    // Taper the exposed end of the muzzle or tail instead of cutting it flat.
    if (axial) {
      const dir = Math.sign(last.z - first.z);
      rings = [...rings, { ...last, z: last.z + dir * last.ry * .28,
        rx: last.rx * .74, ry: last.ry * .76 },
        { ...last, z: last.z + dir * last.ry * .4, rx: last.rx * .4, ry: last.ry * .44 }];
    }
    radialSegments = axial ? 16 : Math.max(leg ? 10 : 6, radialSegments);
    const ringStarts: number[] = [];

    for (let r = 0; r < rings.length; r += 1) {
      const curr = rings[r];
      const prev = rings[Math.max(0, r - 1)];
      const next = rings[Math.min(rings.length - 1, r + 1)];

      TEMP_TANGENT.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (TEMP_TANGENT.lengthSq() < 1e-8) {
        TEMP_TANGENT.set(0, 0, 1);
      } else {
        TEMP_TANGENT.normalize();
      }

      // Transport the cross-section through bends without flipping at steep angles.
      if (r === 0) {
        const up = Math.abs(TEMP_TANGENT.y) > .92 ? TEMP_FALLBACK_UP : TEMP_WORLD_UP;
        TEMP_RIGHT.crossVectors(TEMP_TANGENT, up).normalize();
      } else {
        TEMP_RIGHT.addScaledVector(TEMP_TANGENT, -TEMP_RIGHT.dot(TEMP_TANGENT)).normalize();
      }
      TEMP_UP.crossVectors(TEMP_RIGHT, TEMP_TANGENT).normalize();

      const cTop = curr.colorTop ?? defaultTop;
      const cBot = curr.colorBottom ?? defaultBottom;
      const cMid = curr.colorMid ?? null;
      const shade = curr.shade ?? 1.0;

      const startIdx = this.positions.length / 3;
      ringStarts.push(startIdx);

      for (let s = 0; s < radialSegments; s += 1) {
        const angle = (s / radialSegments) * Math.PI * 2;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);

        const ox = TEMP_RIGHT.x * cosA * curr.rx + TEMP_UP.x * sinA * curr.ry;
        const oy = TEMP_RIGHT.y * cosA * curr.rx + TEMP_UP.y * sinA * curr.ry;
        const oz = TEMP_RIGHT.z * cosA * curr.rx + TEMP_UP.z * sinA * curr.ry;

        const nx = TEMP_RIGHT.x * cosA + TEMP_UP.x * sinA;
        const ny = TEMP_RIGHT.y * cosA + TEMP_UP.y * sinA;
        const nz = TEMP_RIGHT.z * cosA + TEMP_UP.z * sinA;

        // Smooth dorsal-to-ventral countershading based on vertical normal component.
        const upFactor = Math.max(0, Math.min(1, ny * 0.5 + 0.5));
        if (cMid && upFactor > 0.35 && upFactor < 0.72) {
          TEMP_COLOR.copy(cMid);
        } else {
          TEMP_COLOR.copy(cBot).lerp(cTop, Math.pow(upFactor, 0.85));
        }
        const ambientLift = 0.84 + upFactor * 0.18;
        // Broken dark bands across the back and a warm, light underside.
        let mult = shade * ambientLift;
        if (axial) {
          const phase = r * 1.42 + Math.sin(3 * sinA + r * .38) + .32 * Math.cos(5 * cosA + r);
          const dorsal = THREE.MathUtils.smoothstep(ny, -.48, .55);
          const band = THREE.MathUtils.smoothstep(Math.sin(phase), .08, .92);
          mult *= 1 - dorsal * (.09 + .32 * band);
          TEMP_COLOR.lerp(TEMP_HORN, .21 * THREE.MathUtils.smoothstep(-ny, .32, .95));
        }

        this.addVertex(
          curr.x + ox,
          curr.y + oy,
          curr.z + oz,
          nx,
          ny,
          nz,
          Math.min(1, TEMP_COLOR.r * mult),
          Math.min(1, TEMP_COLOR.g * mult),
          Math.min(1, TEMP_COLOR.b * mult),
        );
      }
    }

    // Connect adjacent rings with outward-facing CCW winding.
    for (let r = 0; r < rings.length - 1; r += 1) {
      const a0 = ringStarts[r];
      const b0 = ringStarts[r + 1];
      for (let s = 0; s < radialSegments; s += 1) {
        const sn = (s + 1) % radialSegments;
        this.addTri(a0 + s, b0 + s, b0 + sn);
        this.addTri(a0 + s, b0 + sn, a0 + sn);
      }
    }

    if (capStart) {
      const first = rings[0];
      const second = rings[1];
      TEMP_TANGENT.set(
        first.x - second.x,
        first.y - second.y,
        first.z - second.z,
      ).normalize();
      const c = first.colorTop ?? defaultTop;
      const centerIdx = this.addVertex(
        first.x,
        first.y,
        first.z,
        TEMP_TANGENT.x,
        TEMP_TANGENT.y,
        TEMP_TANGENT.z,
        c.r * 0.88,
        c.g * 0.88,
        c.b * 0.88,
      );
      const start = ringStarts[0];
      for (let s = 0; s < radialSegments; s += 1) {
        const sn = (s + 1) % radialSegments;
        this.addTri(centerIdx, start + s, start + sn);
      }
    }

    if (capEnd) {
      const last = rings[rings.length - 1];
      const prev = rings[rings.length - 2];
      TEMP_TANGENT.set(
        last.x - prev.x,
        last.y - prev.y,
        last.z - prev.z,
      ).normalize();
      const c = last.colorTop ?? defaultTop;
      const centerIdx = this.addVertex(
        last.x,
        last.y,
        last.z,
        TEMP_TANGENT.x,
        TEMP_TANGENT.y,
        TEMP_TANGENT.z,
        c.r * 0.92,
        c.g * 0.92,
        c.b * 0.92,
      );
      const end = ringStarts[rings.length - 1];
      for (let s = 0; s < radialSegments; s += 1) {
        const sn = (s + 1) % radialSegments;
        this.addTri(centerIdx, end + sn, end + s);
      }
    }
    if (axial && last.z > first.z && first.z <= 0 && this.head && !this.hasMuzzle) {
      this.hasMuzzle = true;
      const nz = last.z - last.ry * .54, ny = last.y + last.ry * .32;
      const nx = this.skullWidth(ny, nz, 0);
      if (nx > 0) {
        for (const side of [-1, 1]) {
          this.addLoftTube([
            { x: side * nx * .76, y: ny, z: nz, rx: last.rx * .23, ry: last.ry * .14 },
            { x: side * nx * 1.05, y: ny, z: nz, rx: last.rx * .19, ry: last.ry * .1 },
          ], 6, TEMP_EYE, TEMP_EYE);
        }
      }
    }
    if (leg) {
      const heel = rings[rings.length - 1];
      const rz = foot ? last.z - heel.z : last.ry;
      const y = foot ? last.y : last.y + last.ry * .29;
      for (const toe of [-1, 0, 1]) {
        const x = last.x + toe * last.rx * .59;
        const tip = heel.z + rz * (toe === 0 ? 1.13 : .93);
        this.addLoftTube([
          { x: heel.x + toe * last.rx * .26, y, z: heel.z - rz * .2, rx: last.rx * .32, ry: last.ry * .72 },
          { x, y, z: tip - rz * .15, rx: last.rx * .28, ry: last.ry * .59 },
        ], 6, defaultBottom, TEMP_CLAW);
        this.addCone(x, y, tip - rz * .23, x + toe * last.rx * .10, y - last.ry * .24,
          tip + rz * .12, last.rx * .21, 6, TEMP_CLAW);
      }
      // The authored foot center is on the ground for pillar legs.
      let floor = Infinity;
      for (let i = legStart + 1; i < this.positions.length; i += 3) floor = Math.min(floor, this.positions[i]);
      const correction = last.y - floor;
      for (let i = legStart + 1; i < this.positions.length; i += 3) {
        this.positions[i] += correction * THREE.MathUtils.smoothstep(-this.positions[i], -last.y * .6, -last.y);
      }
    }
  }

  /**
   * Adds a tapered flat-shaded spike or horn from `base` to `tip`.
   */
  addCone(
    bx: number,
    by: number,
    bz: number,
    tx: number,
    ty: number,
    tz: number,
    radius: number,
    segments: number,
    color: THREE.Color,
  ): void {
    TEMP_TANGENT.set(tx - bx, ty - by, tz - bz);
    if (TEMP_TANGENT.lengthSq() < 1e-8) {
      return;
    }
    TEMP_TANGENT.normalize();
    const refUp =
      Math.abs(TEMP_TANGENT.dot(TEMP_WORLD_UP)) > 0.92
        ? TEMP_FALLBACK_UP
        : TEMP_WORLD_UP;
    TEMP_RIGHT.crossVectors(TEMP_TANGENT, refUp).normalize();
    TEMP_UP.crossVectors(TEMP_RIGHT, TEMP_TANGENT).normalize();

    for (let s = 0; s < segments; s += 1) {
      const a0 = (s / segments) * Math.PI * 2;
      const a1 = ((s + 1) / segments) * Math.PI * 2;
      const p0x = bx + (TEMP_RIGHT.x * Math.cos(a0) + TEMP_UP.x * Math.sin(a0)) * radius;
      const p0y = by + (TEMP_RIGHT.y * Math.cos(a0) + TEMP_UP.y * Math.sin(a0)) * radius;
      const p0z = bz + (TEMP_RIGHT.z * Math.cos(a0) + TEMP_UP.z * Math.sin(a0)) * radius;
      const p1x = bx + (TEMP_RIGHT.x * Math.cos(a1) + TEMP_UP.x * Math.sin(a1)) * radius;
      const p1y = by + (TEMP_RIGHT.y * Math.cos(a1) + TEMP_UP.y * Math.sin(a1)) * radius;
      const p1z = bz + (TEMP_RIGHT.z * Math.cos(a1) + TEMP_UP.z * Math.sin(a1)) * radius;

      this.addFlatTriangle(p1x, p1y, p1z, p0x, p0y, p0z, tx, ty, tz, color, 1.0);
    }
  }

  /**
   * Adds a low-poly dorsal diamond/pentagon plate (used for Stegosaurus).
   */
  addDorsalPlate(
    cx: number,
    baseY: number,
    cz: number,
    widthZ: number,
    height: number,
    thickness: number,
    tiltX: number,
    color: THREE.Color,
    baseColor: THREE.Color,
  ): void {
    const halfW = widthZ * 0.5;
    const midY = baseY + height * 0.52;
    const topY = baseY + height;
    const baseFrontZ = cz + halfW * 0.55;
    const baseBackZ = cz - halfW * 0.55;
    const midFrontZ = cz + halfW * 1.02;
    const midBackZ = cz - halfW * 0.95;
    const tipZ = cz - halfW * 0.1;
    const tipX = cx + Math.sin(tiltX) * height * 0.35;
    const midX = cx + Math.sin(tiltX) * height * 0.18;

    const hl = thickness * 0.5;
    // Left face
    this.addFlatTriangle(cx - hl, baseY, baseFrontZ, cx - hl, baseY, baseBackZ, midX - hl * 0.6, midY, midBackZ, baseColor, 0.95);
    this.addFlatTriangle(cx - hl, baseY, baseFrontZ, midX - hl * 0.6, midY, midBackZ, midX - hl * 0.6, midY, midFrontZ, color, 1.0);
    this.addFlatTriangle(midX - hl * 0.6, midY, midFrontZ, midX - hl * 0.6, midY, midBackZ, tipX, topY, tipZ, color, 1.06);
    // Right face
    this.addFlatTriangle(cx + hl, baseY, baseBackZ, cx + hl, baseY, baseFrontZ, midX + hl * 0.6, midY, midFrontZ, baseColor, 0.95);
    this.addFlatTriangle(cx + hl, baseY, baseBackZ, midX + hl * 0.6, midY, midFrontZ, midX + hl * 0.6, midY, midBackZ, color, 1.0);
    this.addFlatTriangle(midX + hl * 0.6, midY, midBackZ, midX + hl * 0.6, midY, midFrontZ, tipX, topY, tipZ, color, 1.06);
  }

  // Sample the existing skull surface so eyes and nostrils sit on the mesh.
  private skullWidth(y: number, z: number, fallback: number): number {
    const ray = new THREE.Ray(new THREE.Vector3(0, y, z), new THREE.Vector3(1, 0, 0));
    const hit = new THREE.Vector3();
    let width = 0;
    for (let i = 0; i < this.indices.length; i += 3) {
      TEMP_A.fromArray(this.positions, this.indices[i] * 3);
      TEMP_B.fromArray(this.positions, this.indices[i + 1] * 3);
      TEMP_C.fromArray(this.positions, this.indices[i + 2] * 3);
      if (ray.intersectTriangle(TEMP_A, TEMP_B, TEMP_C, false, hit)) width = Math.max(width, hit.x);
    }
    return width || fallback;
  }

  // Recessed socket, amber iris and dark pupil share the head draw call.
  addEyePair(halfSpan: number, y: number, z: number, radius: number): void {
    halfSpan = this.skullWidth(y, z, halfSpan);
    for (const side of [-1, 1]) {
      const rim = (offset: number, size: number, color: THREE.Color): TubeRing => ({
        x: side * (halfSpan + offset * radius), y, z,
        rx: size * radius * 1.18, ry: size * radius, colorTop: color, colorBottom: color,
      });
      this.addLoftTube([
        rim(-1.3, 1.18, TEMP_EYE), rim(.18, 1.1, TEMP_EYE),
        rim(.37, .81, IRIS), rim(.49, .52, IRIS), rim(.55, .38, TEMP_EYE),
      ], 8, TEMP_EYE, TEMP_EYE);
    }
  }

  build(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geom.setIndex(this.indices);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();
    return geom;
  }
}

interface Palette {
  primary: THREE.Color;
  secondary: THREE.Color;
  accent: THREE.Color;
  darkPrimary: THREE.Color;
}

function makePalette(species: FaunaSpeciesConfig): Palette {
  const primary = new THREE.Color(species.colors.primary);
  const secondary = new THREE.Color(species.colors.secondary);
  const accent = new THREE.Color(species.colors.accent);
  const darkPrimary = primary.clone().multiplyScalar(0.76);
  return { primary, secondary, accent, darkPrimary };
}

function addTheropodArms(
  body: PartGeometryBuilder, pal: Palette, x: number, y: number, z: number,
  length: number, digits = 3,
): void {
  for (const side of [-1, 1]) {
    const arm = (dx: number, dy: number, dz: number, size: number): TubeRing => ({
      x: side * (x + dx * length), y: y + dy * length, z: z + dz * length,
      rx: size * length, ry: size * length,
    });
    body.addLoftTube([
      arm(-.08, .12, 0, .13), arm(.03, -.12, -.04, .17), arm(.09, -.53, -.15, .115),
      arm(.07, -.68, .05, .12), arm(.03, -.77, .36, .075), arm(.01, -.91, .47, .08),
    ], 8, pal.primary, pal.darkPrimary);
    for (let i = 0; i < digits; i++) {
      const offset = i - (digits - 1) / 2;
      const a = arm(.01, -.89, .48 + offset * .05, .04);
      const b = arm(-.06, -1.08, .54 + offset * .13, 0);
      body.addCone(a.x, a.y, a.z, b.x, b.y, b.z, a.rx, 6, TEMP_CLAW);
    }
  }
}

function buildBrachiosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Sloping sauropod torso: high broad chest sloping down to hips.
  body.addLoftTube(
    [
      { x: 0, y: 3.1, z: -3.2, rx: 0.95, ry: 0.95 },
      { x: 0, y: 3.65, z: -1.7, rx: 1.55, ry: 1.48 },
      { x: 0, y: 4.35, z: 0.2, rx: 1.75, ry: 1.72 },
      { x: 0, y: 5.05, z: 2.0, rx: 1.68, ry: 1.76 },
      { x: 0, y: 5.35, z: 3.1, rx: 1.15, ry: 1.18 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Pivot-local long upright neck + rounded skull with iconic nasal crest.
  const neckPivot: [number, number, number] = [0, 5.25, 2.75];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.1, z: -0.2, rx: 0.95, ry: 1.0 },
      { x: 0, y: 1.9, z: 0.95, rx: 0.72, ry: 0.78 },
      { x: 0, y: 4.1, z: 2.15, rx: 0.56, ry: 0.62 },
      { x: 0, y: 5.85, z: 3.0, rx: 0.45, ry: 0.48 },
      { x: 0, y: 6.35, z: 3.45, rx: 0.48, ry: 0.52, colorTop: pal.primary },
      { x: 0, y: 6.22, z: 4.25, rx: 0.36, ry: 0.32, colorTop: pal.accent },
      { x: 0, y: 6.1, z: 4.7, rx: 0.22, ry: 0.2, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Iconic high Brachiosaurus nasal dome.
  neckHead.addCone(0, 6.45, 3.6, 0, 6.95, 3.8, 0.32, 4, pal.accent);
  neckHead.addEyePair(0.36, 6.35, 3.9, 0.09);

  // Sloping tail relative to rear pelvis pivot.
  const tailPivot: [number, number, number] = [0, 3.25, -2.95];
  tail.addLoftTube(
    [
      { x: 0, y: 0.05, z: 0.2, rx: 0.92, ry: 0.9 },
      { x: 0, y: -0.45, z: -1.8, rx: 0.68, ry: 0.65 },
      { x: 0, y: -1.05, z: -4.0, rx: 0.46, ry: 0.44 },
      { x: 0, y: -1.65, z: -6.2, rx: 0.26, ry: 0.25 },
      { x: 0, y: -2.0, z: -7.9, rx: 0.1, ry: 0.1 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Tall columnar front legs (pivot at shoulder).
  const frontPivot: [number, number, number] = [0, 4.3, 1.95];
  for (const side of [-1, 1] as const) {
    const lx = side * 1.18;
    limbsA.addLeg(
      [
        { x: lx, y: 0.2, z: 0, rx: 0.56, ry: 0.6 },
        { x: lx, y: -1.7, z: 0.06, rx: 0.46, ry: 0.46 },
        { x: lx, y: -3.7, z: 0.02, rx: 0.42, ry: 0.42 },
        { x: lx, y: -4.3, z: 0.1, rx: 0.5, ry: 0.48, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Slightly shorter columnar rear legs (pivot at hip).
  const rearPivot: [number, number, number] = [0, 3.25, -1.75];
  for (const side of [-1, 1] as const) {
    const lx = side * 1.12;
    limbsB.addLeg(
      [
        { x: lx, y: 0.2, z: 0, rx: 0.62, ry: 0.66 },
        { x: lx, y: -1.4, z: -0.08, rx: 0.48, ry: 0.48 },
        { x: lx, y: -2.75, z: -0.02, rx: 0.42, ry: 0.42 },
        { x: lx, y: -3.25, z: 0.08, rx: 0.5, ry: 0.48, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: frontPivot,
      limbsB: rearPivot,
    },
  };
}

function buildDiplodocus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Horizontal suspension-bridge sauropod torso, hips slightly higher than shoulders.
  body.addLoftTube(
    [
      { x: 0, y: 2.95, z: -3.3, rx: 0.85, ry: 0.82 },
      { x: 0, y: 3.35, z: -1.6, rx: 1.48, ry: 1.38 },
      { x: 0, y: 3.45, z: 0.3, rx: 1.56, ry: 1.46 },
      { x: 0, y: 3.05, z: 2.2, rx: 1.34, ry: 1.28 },
      { x: 0, y: 2.75, z: 3.5, rx: 0.82, ry: 0.78 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Very long horizontal sweeping neck + compact flat-snouted head.
  const neckPivot: [number, number, number] = [0, 2.75, 3.25];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.2, rx: 0.72, ry: 0.68 },
      { x: 0, y: 0.6, z: 2.0, rx: 0.56, ry: 0.56 },
      { x: 0, y: 1.35, z: 4.4, rx: 0.44, ry: 0.46 },
      { x: 0, y: 2.05, z: 6.5, rx: 0.35, ry: 0.36 },
      { x: 0, y: 2.45, z: 7.7, rx: 0.36, ry: 0.36, colorTop: pal.accent },
      { x: 0, y: 2.32, z: 8.55, rx: 0.24, ry: 0.2 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.28, 2.5, 7.9, 0.07);

  // Ultra-long whip-like tail stretching well past the hips.
  const tailPivot: [number, number, number] = [0, 2.95, -3.15];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.2, rx: 0.78, ry: 0.74 },
      { x: 0, y: -0.25, z: -2.4, rx: 0.58, ry: 0.54 },
      { x: 0, y: -0.6, z: -5.4, rx: 0.38, ry: 0.36 },
      { x: 0, y: -0.92, z: -8.3, rx: 0.2, ry: 0.19, colorTop: pal.accent },
      { x: 0, y: -1.15, z: -10.8, rx: 0.08, ry: 0.08, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  const frontPivot: [number, number, number] = [0, 2.65, 2.15];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.98;
    limbsA.addLeg(
      [
        { x: lx, y: 0.15, z: 0, rx: 0.44, ry: 0.46 },
        { x: lx, y: -1.35, z: 0.04, rx: 0.35, ry: 0.35 },
        { x: lx, y: -2.65, z: 0.06, rx: 0.4, ry: 0.38, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  const rearPivot: [number, number, number] = [0, 3.05, -1.65];
  for (const side of [-1, 1] as const) {
    const lx = side * 1.05;
    limbsB.addLeg(
      [
        { x: lx, y: 0.18, z: 0, rx: 0.54, ry: 0.56 },
        { x: lx, y: -1.5, z: -0.06, rx: 0.4, ry: 0.4 },
        { x: lx, y: -3.05, z: 0.06, rx: 0.44, ry: 0.42, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: frontPivot,
      limbsB: rearPivot,
    },
  };
}

function buildStegosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Arched barrel torso.
  body.addLoftTube(
    [
      { x: 0, y: 1.55, z: -2.05, rx: 0.68, ry: 0.68 },
      { x: 0, y: 2.05, z: -0.9, rx: 1.02, ry: 1.1 },
      { x: 0, y: 2.25, z: 0.15, rx: 1.06, ry: 1.16 },
      { x: 0, y: 1.75, z: 1.3, rx: 0.88, ry: 0.9 },
      { x: 0, y: 1.25, z: 2.1, rx: 0.54, ry: 0.52 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Two alternating rows of iconic diamond dorsal plates along the spine.
  const plateSpecs = [
    { z: -1.65, baseY: 2.22, w: 0.62, h: 0.95, x: -0.22, tilt: -0.18 },
    { z: -1.08, baseY: 2.86, w: 0.78, h: 1.18, x: 0.24, tilt: 0.18 },
    { z: -0.45, baseY: 3.12, w: 0.88, h: 1.32, x: -0.25, tilt: -0.16 },
    { z: 0.22, baseY: 3.16, w: 0.9, h: 1.34, x: 0.25, tilt: 0.16 },
    { z: 0.85, baseY: 2.75, w: 0.74, h: 1.08, x: -0.22, tilt: -0.15 },
    { z: 1.4, baseY: 2.22, w: 0.6, h: 0.84, x: 0.18, tilt: 0.14 },
  ];
  for (const p of plateSpecs) {
    body.addDorsalPlate(
      p.x,
      p.baseY,
      p.z,
      p.w,
      p.h,
      0.11,
      p.tilt,
      pal.accent,
      pal.primary,
    );
  }

  // Low-slung neck & small tapered beak-like head.
  const neckPivot: [number, number, number] = [0, 1.22, 1.9];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.15, rx: 0.5, ry: 0.48 },
      { x: 0, y: 0.08, z: 0.7, rx: 0.36, ry: 0.34 },
      { x: 0, y: 0.14, z: 1.38, rx: 0.28, ry: 0.26 },
      { x: 0, y: 0.04, z: 2.02, rx: 0.15, ry: 0.14, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addDorsalPlate(-0.1, 0.38, 0.35, 0.38, 0.46, 0.08, -0.1, pal.accent, pal.primary);
  neckHead.addDorsalPlate(0.08, 0.38, 0.78, 0.3, 0.34, 0.07, 0.1, pal.accent, pal.primary);
  neckHead.addEyePair(0.22, 0.18, 1.56, 0.055);

  // Muscular tail with trailing smaller plates and 4 angled thagomizer spikes!
  const tailPivot: [number, number, number] = [0, 1.55, -1.95];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.2, rx: 0.6, ry: 0.58 },
      { x: 0, y: -0.12, z: -1.15, rx: 0.42, ry: 0.4 },
      { x: 0, y: -0.22, z: -2.4, rx: 0.25, ry: 0.24 },
      { x: 0, y: -0.2, z: -3.25, rx: 0.11, ry: 0.11 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  tail.addDorsalPlate(0.14, 0.28, -0.65, 0.44, 0.62, 0.08, 0.12, pal.accent, pal.primary);
  tail.addDorsalPlate(-0.12, 0.15, -1.35, 0.36, 0.46, 0.07, -0.12, pal.accent, pal.primary);

  // Iconic 4 thagomizer defense spikes angled outward & backward.
  for (const side of [-1, 1] as const) {
    tail.addCone(side * 0.16, -0.16, -2.55, side * 0.92, 0.38, -2.95, 0.08, 4, TEMP_CLAW);
    tail.addCone(side * 0.11, -0.16, -2.95, side * 0.72, 0.26, -3.55, 0.07, 4, TEMP_CLAW);
  }

  // Short sturdy front legs.
  const frontPivot: [number, number, number] = [0, 1.38, 1.15];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.72;
    limbsA.addLeg(
      [
        { x: lx, y: 0.15, z: 0, rx: 0.34, ry: 0.36 },
        { x: lx, y: -0.75, z: 0.04, rx: 0.26, ry: 0.26 },
        { x: lx, y: -1.38, z: 0.06, rx: 0.31, ry: 0.28, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Longer powerful rear legs supporting arched rump.
  const rearPivot: [number, number, number] = [0, 1.85, -0.95];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.78;
    limbsB.addLeg(
      [
        { x: lx, y: 0.16, z: 0, rx: 0.42, ry: 0.44 },
        { x: lx, y: -0.95, z: -0.08, rx: 0.3, ry: 0.32 },
        { x: lx, y: -1.85, z: 0.05, rx: 0.33, ry: 0.3, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: frontPivot,
      limbsB: rearPivot,
    },
  };
}

function buildAllosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Horizontal athletic theropod torso.
  body.addLoftTube(
    [
      { x: 0, y: 2.25, z: -1.55, rx: 0.56, ry: 0.6 },
      { x: 0, y: 2.4, z: -0.3, rx: 0.74, ry: 0.82 },
      { x: 0, y: 2.35, z: 0.85, rx: 0.64, ry: 0.76 },
      { x: 0, y: 2.28, z: 1.75, rx: 0.46, ry: 0.52 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Subtle dorsal ridge stripe along back.
  body.addCone(0, 2.96, -0.3, 0, 3.08, 0.65, 0.14, 4, pal.accent);

  addTheropodArms(body, pal, .51, 2.23, 1.37, .91);

  // Muscular S-curved neck + deep skull with distinctive Allosaurus brow crests.
  const neckPivot: [number, number, number] = [0, 2.3, 1.6];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.05, z: -0.1, rx: 0.42, ry: 0.48 },
      { x: 0, y: 0.36, z: 0.55, rx: 0.36, ry: 0.42 },
      { x: 0, y: 0.68, z: 1.05, rx: 0.38, ry: 0.45 },
      { x: 0, y: 0.66, z: 1.68, rx: 0.34, ry: 0.38 },
      { x: 0, y: 0.58, z: 2.32, rx: 0.2, ry: 0.24, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Lower jaw silhouette.
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.36, z: 1.05, rx: 0.28, ry: 0.15 },
      { x: 0, y: 0.3, z: 1.8, rx: 0.18, ry: 0.1 },
      { x: 0, y: 0.32, z: 2.24, rx: 0.11, ry: 0.07 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Iconic lacrimal crests above the eyes.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(
      side * 0.22,
      0.94,
      1.32,
      side * 0.26,
      1.18,
      1.66,
      0.1,
      4,
      pal.accent,
    );
  }
  neckHead.addEyePair(0.29, 0.8, 1.48, 0.065);

  // Heavy counterbalancing theropod tail.
  const tailPivot: [number, number, number] = [0, 2.25, -1.45];
  tail.addLoftTube(
    [
      { x: 0, y: 0.02, z: 0.2, rx: 0.5, ry: 0.54 },
      { x: 0, y: 0.04, z: -1.4, rx: 0.36, ry: 0.38 },
      { x: 0, y: -0.02, z: -3.0, rx: 0.22, ry: 0.23 },
      { x: 0, y: -0.08, z: -4.45, rx: 0.09, ry: 0.09 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Left and right muscular bipedal hind legs with forward knee, backward ankle, and foot.
  const buildLeg = (target: PartGeometryBuilder, sideSign: number): void => {
    target.addLeg(
      [
        { x: sideSign * 0.05, y: 0.14, z: 0.0, rx: 0.36, ry: 0.44 },
        { x: sideSign * 0.08, y: -0.78, z: 0.26, rx: 0.28, ry: 0.3 },
        { x: sideSign * 0.08, y: -1.55, z: -0.18, rx: 0.18, ry: 0.19 },
        { x: sideSign * 0.08, y: -2.14, z: 0.1, rx: 0.14, ry: 0.14 },
        { x: sideSign * 0.08, y: -2.16, z: 0.58, rx: 0.22, ry: 0.1, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  };

  buildLeg(limbsA, -1);
  buildLeg(limbsB, 1);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.48, 2.16, -0.18],
      limbsB: [0.48, 2.16, -0.18],
    },
  };
}

function buildCompsognathus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Nimble petite horizontal torso (total ~1.2m long, ~0.55m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.33, z: -0.18, rx: 0.075, ry: 0.08 },
      { x: 0, y: 0.34, z: 0.0, rx: 0.095, ry: 0.105 },
      { x: 0, y: 0.33, z: 0.17, rx: 0.07, ry: 0.08 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  addTheropodArms(body, pal, .065, .31, .125, .12);

  // Graceful S-curved slender neck + pointed head.
  const neckPivot: [number, number, number] = [0, 0.34, 0.15];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.01, z: -0.02, rx: 0.055, ry: 0.06 },
      { x: 0, y: 0.09, z: 0.09, rx: 0.042, ry: 0.045 },
      { x: 0, y: 0.18, z: 0.16, rx: 0.05, ry: 0.048, colorTop: pal.accent },
      { x: 0, y: 0.17, z: 0.3, rx: 0.024, ry: 0.022, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.042, 0.19, 0.19, 0.012);

  // Long slender stabilizing tail.
  const tailPivot: [number, number, number] = [0, 0.33, -0.16];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.02, rx: 0.06, ry: 0.062 },
      { x: 0, y: 0.02, z: -0.22, rx: 0.04, ry: 0.04 },
      { x: 0, y: 0.03, z: -0.46, rx: 0.022, ry: 0.022, colorTop: pal.accent },
      { x: 0, y: 0.02, z: -0.68, rx: 0.008, ry: 0.008, colorTop: pal.accent },
    ],
    4,
    pal.primary,
    pal.secondary,
  );

  const buildLeg = (target: PartGeometryBuilder): void => {
    target.addLeg(
      [
        { x: 0, y: 0.02, z: 0, rx: 0.048, ry: 0.06 },
        { x: 0, y: -0.13, z: 0.045, rx: 0.032, ry: 0.035 },
        { x: 0, y: -0.24, z: -0.025, rx: 0.022, ry: 0.022 },
        { x: 0, y: -0.33, z: 0.02, rx: 0.018, ry: 0.018 },
        { x: 0, y: -0.335, z: 0.095, rx: 0.032, ry: 0.014, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      4,
      pal.primary,
      pal.darkPrimary,
    );
  };

  buildLeg(limbsA);
  buildLeg(limbsB);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.072, 0.335, -0.02],
      limbsB: [0.072, 0.335, -0.02],
    },
  };
}

function buildPterosaur(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const leftWing = new PartGeometryBuilder();
  const rightWing = new PartGeometryBuilder();

  // Streamlined flying reptile body centered around y = 0.
  body.addLoftTube(
    [
      { x: 0, y: -0.04, z: -0.62, rx: 0.14, ry: 0.14 },
      { x: 0, y: 0.0, z: -0.15, rx: 0.24, ry: 0.22 },
      { x: 0, y: 0.04, z: 0.32, rx: 0.26, ry: 0.24 },
      { x: 0, y: 0.04, z: 0.58, rx: 0.16, ry: 0.16 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Tucked hind legs trailing beneath the pelvis.
  for (const side of [-1, 1] as const) {
    body.addLoftTube(
      [
        { x: side * 0.11, y: -0.06, z: -0.46, rx: 0.055, ry: 0.055 },
        { x: side * 0.12, y: -0.12, z: -0.84, rx: 0.032, ry: 0.03 },
      ],
      4,
      pal.darkPrimary,
      pal.darkPrimary,
    );
  }

  // Swept cranial crest + long sharp fish-catching beak.
  const neckPivot: [number, number, number] = [0, 0.04, 0.52];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.05, rx: 0.15, ry: 0.14 },
      { x: 0, y: 0.06, z: 0.32, rx: 0.13, ry: 0.14 },
      { x: 0, y: 0.08, z: 0.58, rx: 0.13, ry: 0.15, colorTop: pal.primary },
      { x: 0, y: 0.04, z: 1.32, rx: 0.045, ry: 0.055, colorTop: pal.accent, colorBottom: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Swept-back head crest.
  neckHead.addDorsalPlate(0, 0.16, 0.32, 0.45, 0.44, 0.05, 0.0, pal.accent, pal.primary);
  neckHead.addEyePair(0.11, 0.11, 0.62, 0.03);

  // Short pointed stabilizer tail.
  const tailPivot: [number, number, number] = [0, -0.04, -0.56];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.04, rx: 0.12, ry: 0.1 },
      { x: 0, y: -0.02, z: -0.36, rx: 0.06, ry: 0.05 },
      { x: 0, y: -0.02, z: -0.68, rx: 0.02, ry: 0.02 },
    ],
    4,
    pal.primary,
    pal.secondary,
  );

  // Sculpted wing helper (side = -1 for left wing extending along -X, +1 for right wing along +X).
  const buildWing = (target: PartGeometryBuilder, side: number): void => {
    const sparColor = pal.darkPrimary;
    const memTop = pal.primary;
    const memBot = pal.secondary;

    // Leading-edge wing arm & elongated 4th finger spar.
    target.addLoftTube(
      [
        { x: 0, y: 0, z: 0.08, rx: 0.08, ry: 0.065 },
        { x: side * 0.85, y: 0.12, z: 0.24, rx: 0.065, ry: 0.055 },
        { x: side * 1.65, y: 0.16, z: 0.04, rx: 0.045, ry: 0.038 },
        { x: side * 2.45, y: 0.02, z: -0.36, rx: 0.02, ry: 0.02 },
      ],
      4,
      sparColor,
      sparColor,
    );

    // Give both membranes a convex upper surface and a swept trailing edge.
    // Span station, leading height and depth, trailing height and depth.
    const sections = [
      [0, 0, .06, -.06, -.86],
      [.44, .07, .18, -.04, -.72],
      [.85, .12, .22, -.02, -.59],
      [1.27, .16, .15, .01, -.51],
      [1.65, .16, .03, .04, -.47],
      [2.09, .1, -.17, .055, -.43],
      [2.45, .02, -.36, .02, -.38],
    ];
    const point = (i: number, t: number): [number, number, number] => {
      const [x, y0, z0, y1, z1] = sections[i];
      return [x * side, THREE.MathUtils.lerp(y0, y1, t) + Math.sin(Math.PI * t) * (z0 - z1) * .095,
        THREE.MathUtils.lerp(z0, z1, t)];
    };
    for (let i = 0; i + 1 < sections.length; i++) {
      const dorsal = memTop.clone().lerp(pal.accent, i * .07);
      for (let j = 0; j < 4; j++) {
        const first = side === 1 ? i : i + 1;
        const second = side === 1 ? i + 1 : i;
        target.addTwoSidedQuad(
          ...point(first, j / 4), ...point(second, j / 4),
          ...point(second, (j + 1) / 4), ...point(first, (j + 1) / 4),
          dorsal, memBot, .88 + j * .05,
        );
      }
    }
  };

  buildWing(leftWing, -1);
  buildWing(rightWing, 1);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: leftWing.build(),
    limbsB: rightWing.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.2, 0.04, 0.16],
      limbsB: [0.2, 0.04, 0.16],
    },
  };
}

function buildPlateosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Barrel prosauropod torso, slightly arched over hips (~8.0m total length, ~3.4m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.48, z: -1.75, rx: 0.56, ry: 0.58 },
      { x: 0, y: 1.72, z: -0.65, rx: 0.82, ry: 0.88 },
      { x: 0, y: 1.82, z: 0.55, rx: 0.84, ry: 0.9 },
      { x: 0, y: 1.7, z: 1.65, rx: 0.58, ry: 0.62 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Sweeping prosauropod neck + small narrow triangular skull.
  const neckPivot: [number, number, number] = [0, 1.72, 1.5];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.1, rx: 0.44, ry: 0.46 },
      { x: 0, y: 0.52, z: 0.85, rx: 0.34, ry: 0.36 },
      { x: 0, y: 1.12, z: 1.78, rx: 0.27, ry: 0.29 },
      { x: 0, y: 1.46, z: 2.38, rx: 0.24, ry: 0.24, colorTop: pal.accent },
      { x: 0, y: 1.38, z: 2.95, rx: 0.14, ry: 0.13, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.2, 1.52, 2.52, 0.055);

  // Long heavy tapering tail.
  const tailPivot: [number, number, number] = [0, 1.5, -1.65];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.15, rx: 0.48, ry: 0.5 },
      { x: 0, y: -0.14, z: -1.35, rx: 0.34, ry: 0.35 },
      { x: 0, y: -0.32, z: -2.95, rx: 0.2, ry: 0.21 },
      { x: 0, y: -0.46, z: -4.2, rx: 0.08, ry: 0.08, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Shorter sturdy forelegs with clawed thumbs.
  const frontPivot: [number, number, number] = [0, 1.32, 1.18];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.58;
    limbsA.addLeg(
      [
        { x: lx, y: 0.12, z: 0, rx: 0.28, ry: 0.3 },
        { x: lx, y: -0.68, z: 0.06, rx: 0.22, ry: 0.22 },
        { x: lx, y: -1.32, z: 0.1, rx: 0.26, ry: 0.24, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Strong longer hind legs.
  const rearPivot: [number, number, number] = [0, 1.62, -0.78];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.64;
    limbsB.addLeg(
      [
        { x: lx, y: 0.14, z: 0, rx: 0.36, ry: 0.4 },
        { x: lx, y: -0.72, z: -0.12, rx: 0.26, ry: 0.28 },
        { x: lx, y: -1.62, z: 0.08, rx: 0.3, ry: 0.26, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

function buildCoelophysis(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Ultra-sleek slender Triassic theropod torso (~3.0m long, ~1.1m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.72, z: -0.45, rx: 0.16, ry: 0.17 },
      { x: 0, y: 0.74, z: 0.02, rx: 0.2, ry: 0.22 },
      { x: 0, y: 0.71, z: 0.48, rx: 0.15, ry: 0.17 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  addTheropodArms(body, pal, .14, .68, .35, .26);

  // Long graceful S-curved neck + narrow pointed skull.
  const neckPivot: [number, number, number] = [0, 0.71, 0.44];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.04, rx: 0.12, ry: 0.13 },
      { x: 0, y: 0.22, z: 0.28, rx: 0.09, ry: 0.1 },
      { x: 0, y: 0.36, z: 0.58, rx: 0.095, ry: 0.1, colorTop: pal.accent },
      { x: 0, y: 0.33, z: 1.0, rx: 0.045, ry: 0.048, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.085, 0.39, 0.64, 0.024);

  // Long whippy stabilizing tail.
  const tailPivot: [number, number, number] = [0, 0.72, -0.42];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.04, rx: 0.13, ry: 0.13 },
      { x: 0, y: 0.02, z: -0.55, rx: 0.085, ry: 0.085 },
      { x: 0, y: 0.01, z: -1.18, rx: 0.048, ry: 0.048, colorTop: pal.accent },
      { x: 0, y: -0.02, z: -1.68, rx: 0.018, ry: 0.018, colorTop: pal.accent },
    ],
    4,
    pal.primary,
    pal.secondary,
  );

  // Wiry agile bipedal hind legs resting at y = 0.
  const buildLeg = (target: PartGeometryBuilder): void => {
    target.addLeg(
      [
        { x: 0, y: 0.04, z: 0, rx: 0.11, ry: 0.14 },
        { x: 0, y: -0.26, z: 0.11, rx: 0.075, ry: 0.082 },
        { x: 0, y: -0.5, z: -0.07, rx: 0.048, ry: 0.05 },
        { x: 0, y: -0.69, z: 0.05, rx: 0.038, ry: 0.038 },
        { x: 0, y: -0.7, z: 0.22, rx: 0.068, ry: 0.028, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      4,
      pal.primary,
      pal.darkPrimary,
    );
  };
  buildLeg(limbsA);
  buildLeg(limbsB);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.15, 0.7, -0.06],
      limbsB: [0.15, 0.7, -0.06],
    },
  };
}

function buildHerrerasaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Athletic early theropod torso (~5.5m long, ~2.1m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.38, z: -0.95, rx: 0.34, ry: 0.36 },
      { x: 0, y: 1.46, z: -0.1, rx: 0.44, ry: 0.5 },
      { x: 0, y: 1.44, z: 0.72, rx: 0.38, ry: 0.44 },
      { x: 0, y: 1.38, z: 1.18, rx: 0.28, ry: 0.32 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );


  addTheropodArms(body, pal, .325, 1.35, .89, .55);

  // Muscular neck + deep predatory narrow skull.
  const neckPivot: [number, number, number] = [0, 1.4, 1.06];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.02, z: -0.06, rx: 0.26, ry: 0.29 },
      { x: 0, y: 0.24, z: 0.38, rx: 0.22, ry: 0.25 },
      { x: 0, y: 0.44, z: 0.72, rx: 0.24, ry: 0.28, colorTop: pal.accent },
      { x: 0, y: 0.38, z: 1.42, rx: 0.13, ry: 0.15, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.24, z: 0.68, rx: 0.18, ry: 0.1 },
      { x: 0, y: 0.22, z: 1.36, rx: 0.08, ry: 0.055 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  neckHead.addEyePair(0.18, 0.52, 0.9, 0.042);

  // Stiff horizontal counterbalancing tail.
  const tailPivot: [number, number, number] = [0, 1.38, -0.88];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.1, rx: 0.3, ry: 0.32 },
      { x: 0, y: 0.02, z: -0.95, rx: 0.21, ry: 0.22 },
      { x: 0, y: -0.02, z: -2.05, rx: 0.12, ry: 0.13 },
      { x: 0, y: -0.06, z: -3.0, rx: 0.045, ry: 0.048, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Muscular bipedal legs grounded at y = 0.
  const buildLeg = (target: PartGeometryBuilder, sideSign: number): void => {
    target.addLeg(
      [
        { x: sideSign * 0.03, y: 0.08, z: 0.0, rx: 0.22, ry: 0.27 },
        { x: sideSign * 0.05, y: -0.5, z: 0.18, rx: 0.17, ry: 0.18 },
        { x: sideSign * 0.05, y: -0.96, z: -0.12, rx: 0.11, ry: 0.12 },
        { x: sideSign * 0.05, y: -1.32, z: 0.07, rx: 0.085, ry: 0.085 },
        { x: sideSign * 0.05, y: -1.34, z: 0.36, rx: 0.14, ry: 0.06, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  };
  buildLeg(limbsA, -1);
  buildLeg(limbsB, 1);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.3, 1.34, -0.1],
      limbsB: [0.3, 1.34, -0.1],
    },
  };
}

function buildPostosuchus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Heavy crocodile-like rauisuchian archosaur torso (~5.0m long, ~1.7m tall; NOT a dinosaur).
  body.addLoftTube(
    [
      { x: 0, y: 1.02, z: -1.15, rx: 0.42, ry: 0.4 },
      { x: 0, y: 1.08, z: -0.2, rx: 0.56, ry: 0.5 },
      { x: 0, y: 1.12, z: 0.78, rx: 0.52, ry: 0.48 },
      { x: 0, y: 1.08, z: 1.48, rx: 0.38, ry: 0.38 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Iconic ridged double row of armored dorsal osteoderms along the spine.
  for (let i = 0; i < 6; i += 1) {
    const oz = -0.92 + i * 0.42;
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.16, 1.34, oz, side * 0.18, 1.72, oz - 0.12, 0.09, 4, pal.accent);
    }
  }

  // Thick short archosaur neck + deep narrow crocodile-like skull & heavy jaw.
  const neckPivot: [number, number, number] = [0, 1.1, 1.36];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.06, rx: 0.34, ry: 0.34 },
      { x: 0, y: 0.08, z: 0.42, rx: 0.34, ry: 0.36 },
      { x: 0, y: 0.12, z: 0.92, rx: 0.24, ry: 0.3, colorTop: pal.darkPrimary },
      { x: 0, y: 0.08, z: 1.46, rx: 0.16, ry: 0.22, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Deep underslung lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.1, z: 0.36, rx: 0.26, ry: 0.14 },
      { x: 0, y: -0.12, z: 1.38, rx: 0.12, ry: 0.09 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Raised crocodile-like brow ridges.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.2, 0.36, 0.56, side * 0.22, 0.48, 0.72, 0.075, 4, pal.accent);
  }
  neckHead.addEyePair(0.24, 0.26, 0.74, 0.048);

  // Heavy muscular crocodilian tail with dorsal scute ridge.
  const tailPivot: [number, number, number] = [0, 1.0, -1.08];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.12, rx: 0.38, ry: 0.36 },
      { x: 0, y: -0.06, z: -0.95, rx: 0.28, ry: 0.26 },
      { x: 0, y: -0.14, z: -2.0, rx: 0.17, ry: 0.16 },
      { x: 0, y: -0.22, z: -2.85, rx: 0.07, ry: 0.07 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  for (let i = 0; i < 4; i += 1) {
    const oz = -0.35 - i * 0.56;
    const oy = 0.18 - i * 0.098;
    tail.addCone(0, oy, oz, 0, oy + 0.18, oz - 0.12, 0.075, 4, pal.accent);
  }

  // Erect-pillar quadruped front legs (slightly shorter than hind legs).
  const frontPivot: [number, number, number] = [0, 0.96, 0.88];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.5;
    limbsA.addLeg(
      [
        { x: lx, y: 0.08, z: 0, rx: 0.21, ry: 0.22 },
        { x: lx, y: -0.48, z: 0.06, rx: 0.16, ry: 0.16 },
        { x: lx, y: -0.96, z: 0.12, rx: 0.2, ry: 0.16, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Powerful hind legs.
  const rearPivot: [number, number, number] = [0, 1.02, -0.78];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.52;
    limbsB.addLeg(
      [
        { x: lx, y: 0.1, z: 0, rx: 0.26, ry: 0.28 },
        { x: lx, y: -0.52, z: -0.06, rx: 0.18, ry: 0.19 },
        { x: lx, y: -1.02, z: 0.1, rx: 0.22, ry: 0.17, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

function buildTyrannosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Deep powerful apex tyrannosaur torso (~12.5m long, ~4.5m tall).
  body.addLoftTube(
    [
      { x: 0, y: 2.9, z: -2.05, rx: 0.78, ry: 0.85 },
      { x: 0, y: 3.12, z: -0.45, rx: 1.06, ry: 1.18 },
      { x: 0, y: 3.06, z: 1.15, rx: 0.96, ry: 1.12 },
      { x: 0, y: 2.98, z: 2.25, rx: 0.7, ry: 0.78 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  addTheropodArms(body, pal, .78, 2.73, 1.72, .91, 2);

  // Thick muscular neck + huge deep boxy skull with broad jaws.
  const neckPivot: [number, number, number] = [0, 3.02, 2.02];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.05, z: -0.15, rx: 0.64, ry: 0.7 },
      { x: 0, y: 0.34, z: 0.68, rx: 0.6, ry: 0.68 },
      { x: 0, y: 0.64, z: 1.32, rx: 0.66, ry: 0.76, colorTop: pal.primary },
      { x: 0, y: 0.56, z: 2.15, rx: 0.48, ry: 0.58, colorTop: pal.accent },
      { x: 0, y: 0.48, z: 2.9, rx: 0.34, ry: 0.4, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Heavy bone-crushing lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.08, z: 1.15, rx: 0.48, ry: 0.25 },
      { x: 0, y: 0.05, z: 2.08, rx: 0.34, ry: 0.18 },
      { x: 0, y: 0.1, z: 2.8, rx: 0.2, ry: 0.12 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Subtle cream maxillary tooth-line ridge (zero blood/gore).
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.34, 0.22, 2.15, side * 0.32, 0.06, 2.18, 0.055, 4, TEMP_HORN);
    neckHead.addCone(side * 0.28, 0.2, 2.48, side * 0.26, 0.06, 2.5, 0.048, 4, TEMP_HORN);
  }
  neckHead.addEyePair(0.5, 0.88, 1.72, 0.095);

  // Broad muscular counterbalancing tail.
  const tailPivot: [number, number, number] = [0, 2.9, -1.9];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.25, rx: 0.72, ry: 0.78 },
      { x: 0, y: 0.04, z: -1.75, rx: 0.5, ry: 0.54 },
      { x: 0, y: -0.02, z: -3.85, rx: 0.3, ry: 0.32 },
      { x: 0, y: -0.1, z: -5.65, rx: 0.12, ry: 0.12, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Massive muscular thighs & thick ankles resting firmly at y = 0.
  const buildLeg = (target: PartGeometryBuilder, sideSign: number): void => {
    target.addLeg(
      [
        { x: sideSign * 0.08, y: 0.2, z: 0.0, rx: 0.56, ry: 0.66 },
        { x: sideSign * 0.12, y: -1.0, z: 0.34, rx: 0.42, ry: 0.46 },
        { x: sideSign * 0.12, y: -1.98, z: -0.22, rx: 0.26, ry: 0.28 },
        { x: sideSign * 0.12, y: -2.68, z: 0.14, rx: 0.22, ry: 0.22 },
        { x: sideSign * 0.12, y: -2.78, z: 0.78, rx: 0.34, ry: 0.14, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  };
  buildLeg(limbsA, -1);
  buildLeg(limbsB, 1);

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: {
      neckHead: neckPivot,
      tail: tailPivot,
      limbsA: [-0.7, 2.78, -0.28],
      limbsB: [0.7, 2.78, -0.28],
    },
  };
}

function buildTriceratops(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Heavy low-slung ceratopsian barrel body (~9.0m long, ~3.2m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.56, z: -2.0, rx: 0.8, ry: 0.82 },
      { x: 0, y: 1.88, z: -0.75, rx: 1.18, ry: 1.16 },
      { x: 0, y: 1.94, z: 0.58, rx: 1.24, ry: 1.2 },
      { x: 0, y: 1.72, z: 1.85, rx: 0.94, ry: 0.92 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Iconic broad bony neck frill + 3 forward-sweeping horns + hooked beak.
  const neckPivot: [number, number, number] = [0, 1.65, 1.72];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.15, rx: 0.72, ry: 0.68 },
      { x: 0, y: 0.02, z: 0.65, rx: 0.68, ry: 0.62 },
      { x: 0, y: -0.16, z: 1.55, rx: 0.44, ry: 0.44, colorTop: pal.darkPrimary },
      { x: 0, y: -0.34, z: 2.25, rx: 0.24, ry: 0.28, colorTop: TEMP_CLAW },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Broad fan-shaped bony frill shield rising up behind the skull.
  neckHead.addTwoSidedQuad(
    -1.08, 1.16, 0.06,
    1.08, 1.16, 0.06,
    0.72, 0.14, 0.52,
    -0.72, 0.14, 0.52,
    pal.accent,
    pal.darkPrimary,
  );
  // Central upper crest arch of frill.
  neckHead.addTwoSidedQuad(
    -0.78, 1.52, -0.06,
    0.78, 1.52, -0.06,
    1.08, 1.16, 0.06,
    -1.08, 1.16, 0.06,
    pal.accent,
    pal.darkPrimary,
  );
  // Decorative frill edge horns (epoccipitals).
  for (const fx of [-0.72, -0.26, 0.26, 0.72]) {
    neckHead.addCone(fx, 1.48, -0.04, fx * 1.12, 1.72, -0.14, 0.09, 4, TEMP_HORN);
  }
  // Two long forward-curved brow horns.
  for (const side of [-1, 1] as const) {
    neckHead.addLoftTube([
      { x: side * .39, y: .38, z: .83, rx: .19, ry: .18 },
      { x: side * .48, y: .66, z: 1.27, rx: .13, ry: .128 },
      { x: side * .54, y: .76, z: 1.92, rx: .069, ry: .065 },
      { x: side * .56, y: .87, z: 2.39, rx: .005, ry: .005 },
    ], 8, TEMP_HORN, pal.secondary);
  }
  // Shorter prominent nasal horn.
  neckHead.addCone(0, 0.16, 1.68, 0, 0.66, 2.02, 0.11, 4, TEMP_HORN);
  neckHead.addEyePair(0.56, 0.18, 1.05, 0.07);

  // Short sturdy tail.
  const tailPivot: [number, number, number] = [0, 1.52, -1.85];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.2, rx: 0.62, ry: 0.6 },
      { x: 0, y: -0.22, z: -1.15, rx: 0.4, ry: 0.38 },
      { x: 0, y: -0.42, z: -2.28, rx: 0.2, ry: 0.19 },
      { x: 0, y: -0.52, z: -3.05, rx: 0.09, ry: 0.09 },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Heavy columnar front legs.
  const frontPivot: [number, number, number] = [0, 1.42, 1.25];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.88;
    limbsA.addLeg(
      [
        { x: lx, y: 0.14, z: 0, rx: 0.36, ry: 0.38 },
        { x: lx, y: -0.78, z: 0.04, rx: 0.28, ry: 0.28 },
        { x: lx, y: -1.42, z: 0.08, rx: 0.34, ry: 0.3, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Sturdy hind legs.
  const rearPivot: [number, number, number] = [0, 1.62, -1.02];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.88;
    limbsB.addLeg(
      [
        { x: lx, y: 0.16, z: 0, rx: 0.44, ry: 0.46 },
        { x: lx, y: -0.84, z: -0.06, rx: 0.31, ry: 0.32 },
        { x: lx, y: -1.62, z: 0.08, rx: 0.36, ry: 0.3, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

function buildEdmontosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Tall muscular duck-billed hadrosaur body (~11.0m long, ~4.0m tall).
  body.addLoftTube(
    [
      { x: 0, y: 2.15, z: -2.2, rx: 0.72, ry: 0.84 },
      { x: 0, y: 2.48, z: -0.75, rx: 1.05, ry: 1.18 },
      { x: 0, y: 2.54, z: 0.65, rx: 1.02, ry: 1.14 },
      { x: 0, y: 2.25, z: 1.95, rx: 0.72, ry: 0.78 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Subtle fleshy back ridge stripe.
  body.addCone(0, 3.55, -0.75, 0, 3.65, 0.7, 0.14, 4, pal.accent);

  // Curved neck + signature broad flattened crestless duck-bill skull.
  const neckPivot: [number, number, number] = [0, 2.2, 1.8];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.1, rx: 0.56, ry: 0.6 },
      { x: 0, y: 0.55, z: 0.78, rx: 0.42, ry: 0.46 },
      { x: 0, y: 1.12, z: 1.55, rx: 0.36, ry: 0.42, colorTop: pal.primary },
      { x: 0, y: 1.06, z: 2.28, rx: 0.34, ry: 0.28, colorTop: pal.accent },
      // Broad flattened duck-bill tip.
      { x: 0, y: 0.96, z: 2.95, rx: 0.36, ry: 0.14, colorTop: pal.darkPrimary, colorBottom: pal.secondary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.32, 1.24, 1.78, 0.068);

  // Deep laterally-flattened tapering hadrosaur tail.
  const tailPivot: [number, number, number] = [0, 2.15, -2.05];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.2, rx: 0.6, ry: 0.74 },
      { x: 0, y: -0.06, z: -1.65, rx: 0.4, ry: 0.58 },
      { x: 0, y: -0.16, z: -3.55, rx: 0.24, ry: 0.36 },
      { x: 0, y: -0.24, z: -5.1, rx: 0.1, ry: 0.14, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Slender yet sturdy front legs.
  const frontPivot: [number, number, number] = [0, 1.85, 1.35];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.76;
    limbsA.addLeg(
      [
        { x: lx, y: 0.12, z: 0, rx: 0.28, ry: 0.3 },
        { x: lx, y: -0.92, z: 0.06, rx: 0.2, ry: 0.2 },
        { x: lx, y: -1.85, z: 0.1, rx: 0.24, ry: 0.22, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Heavy muscular hind legs.
  const rearPivot: [number, number, number] = [0, 2.18, -0.82];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.82;
    limbsB.addLeg(
      [
        { x: lx, y: 0.16, z: 0, rx: 0.44, ry: 0.48 },
        { x: lx, y: -1.08, z: -0.1, rx: 0.3, ry: 0.32 },
        { x: lx, y: -2.18, z: 0.08, rx: 0.34, ry: 0.28, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

function buildAnkylosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Wide low-slung armored carapace tank (~7.5m long, ~2.2m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.05, z: -1.9, rx: 0.95, ry: 0.56 },
      { x: 0, y: 1.18, z: -0.7, rx: 1.48, ry: 0.78 },
      { x: 0, y: 1.22, z: 0.55, rx: 1.54, ry: 0.82 },
      { x: 0, y: 1.08, z: 1.65, rx: 1.02, ry: 0.6 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Rows of bony osteoderm armor scutes across the wide carapace.
  const armorZ = [-1.2, -0.45, 0.3, 1.05];
  for (const z of armorZ) {
    body.addCone(0, 1.67, z, 0, 2.12, z - 0.1, 0.16, 4, pal.accent);
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.68, 1.49, z, side * 0.78, 1.98, z - 0.08, 0.14, 4, pal.accent);
      // Prominent sharp lateral armor spikes jutting out from flanks.
      body.addCone(side * 1.05, 1.12, z, side * 1.95, 1.22, z - 0.22, 0.14, 4, TEMP_HORN);
    }
  }

  // Short thick armored neck + wide triangular horned skull.
  const neckPivot: [number, number, number] = [0, 1.02, 1.52];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.1, rx: 0.62, ry: 0.42 },
      { x: 0, y: 0.04, z: 0.46, rx: 0.68, ry: 0.4 },
      { x: 0, y: -0.02, z: 1.05, rx: 0.48, ry: 0.32, colorTop: pal.accent },
      { x: 0, y: -0.08, z: 1.48, rx: 0.26, ry: 0.22, colorTop: TEMP_CLAW },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Rear corner protective skull horns.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.56, 0.18, 0.48, side * 0.94, 0.3, 0.2, 0.13, 4, TEMP_HORN);
  }
  neckHead.addEyePair(0.42, 0.14, 0.88, 0.055);

  // Stiff armored tail ending in the iconic massive bulbous bony tail club!
  const tailPivot: [number, number, number] = [0, 1.02, -1.75];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.2, rx: 0.62, ry: 0.4 },
      { x: 0, y: -0.06, z: -1.15, rx: 0.34, ry: 0.26 },
      { x: 0, y: -0.08, z: -2.55, rx: 0.18, ry: 0.16 },
      // Massive bulbous fused-bone tail club.
      { x: 0, y: -0.06, z: -2.95, rx: 0.58, ry: 0.42, colorTop: pal.accent, colorBottom: pal.darkPrimary },
      { x: 0, y: -0.06, z: -3.55, rx: 0.52, ry: 0.36, colorTop: TEMP_HORN, colorBottom: pal.accent },
      { x: 0, y: -0.06, z: -3.88, rx: 0.2, ry: 0.16, colorTop: TEMP_HORN },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Short thick pillar legs grounded at y = 0.
  const frontPivot: [number, number, number] = [0, 0.82, 1.05];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.98;
    limbsA.addLeg(
      [
        { x: lx, y: 0.12, z: 0, rx: 0.34, ry: 0.34 },
        { x: lx, y: -0.82, z: 0.06, rx: 0.36, ry: 0.3, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }
  const rearPivot: [number, number, number] = [0, 0.88, -1.05];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.98;
    limbsB.addLeg(
      [
        { x: lx, y: 0.12, z: 0, rx: 0.36, ry: 0.36 },
        { x: lx, y: -0.88, z: 0.06, rx: 0.36, ry: 0.3, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

function buildParasaurolophus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder(true);
  const tail = new PartGeometryBuilder();
  const limbsA = new PartGeometryBuilder();
  const limbsB = new PartGeometryBuilder();

  // Graceful deep-bodied crested hadrosaur torso (~9.5m long, ~3.6m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.98, z: -1.9, rx: 0.64, ry: 0.74 },
      { x: 0, y: 2.28, z: -0.65, rx: 0.96, ry: 1.06 },
      { x: 0, y: 2.3, z: 0.6, rx: 0.9, ry: 1.0 },
      { x: 0, y: 2.02, z: 1.72, rx: 0.62, ry: 0.68 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Arching neck + duck-bill + iconic long backward-sweeping tubular cranial crest!
  const neckPivot: [number, number, number] = [0, 2.0, 1.56];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.1, rx: 0.48, ry: 0.52 },
      { x: 0, y: 0.56, z: 0.66, rx: 0.36, ry: 0.4 },
      { x: 0, y: 1.18, z: 1.25, rx: 0.32, ry: 0.36, colorTop: pal.primary },
      { x: 0, y: 1.06, z: 1.96, rx: 0.28, ry: 0.22, colorTop: pal.darkPrimary },
      { x: 0, y: 0.96, z: 2.48, rx: 0.28, ry: 0.12, colorTop: pal.secondary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Iconic sweeping hollow tubular crest curving back behind the skull.
  neckHead.addLoftTube(
    [
      { x: 0, y: 1.28, z: 1.38, rx: 0.14, ry: 0.22, colorTop: pal.accent, colorBottom: pal.primary },
      { x: 0, y: 1.68, z: 0.72, rx: 0.11, ry: 0.2, colorTop: pal.accent, colorBottom: pal.primary },
      { x: 0, y: 1.94, z: -0.05, rx: 0.085, ry: 0.16, colorTop: pal.accent, colorBottom: pal.darkPrimary },
      { x: 0, y: 1.96, z: -0.68, rx: 0.055, ry: 0.09, colorTop: pal.accent, colorBottom: pal.darkPrimary },
    ],
    5,
    pal.accent,
    pal.primary,
  );
  neckHead.addEyePair(0.28, 1.26, 1.46, 0.06);

  // Deep laterally-flattened tapering tail.
  const tailPivot: [number, number, number] = [0, 1.96, -1.78];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.18, rx: 0.54, ry: 0.66 },
      { x: 0, y: -0.06, z: -1.45, rx: 0.36, ry: 0.52 },
      { x: 0, y: -0.14, z: -3.1, rx: 0.22, ry: 0.32 },
      { x: 0, y: -0.22, z: -4.45, rx: 0.09, ry: 0.12, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Slender front legs.
  const frontPivot: [number, number, number] = [0, 1.68, 1.18];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.68;
    limbsA.addLeg(
      [
        { x: lx, y: 0.1, z: 0, rx: 0.25, ry: 0.27 },
        { x: lx, y: -0.84, z: 0.06, rx: 0.18, ry: 0.18 },
        { x: lx, y: -1.68, z: 0.1, rx: 0.22, ry: 0.2, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Strong hind legs.
  const rearPivot: [number, number, number] = [0, 1.98, -0.74];
  for (const side of [-1, 1] as const) {
    const lx = side * 0.74;
    limbsB.addLeg(
      [
        { x: lx, y: 0.14, z: 0, rx: 0.38, ry: 0.42 },
        { x: lx, y: -0.98, z: -0.08, rx: 0.26, ry: 0.28 },
        { x: lx, y: -1.98, z: 0.08, rx: 0.3, ry: 0.26, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  return {
    body: body.build(),
    neckHead: neckHead.build(),
    tail: tail.build(),
    limbsA: limbsA.build(),
    limbsB: limbsB.build(),
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: frontPivot, limbsB: rearPivot },
  };
}

/**
 * Generates recognizable, low-poly vertex-colored 5-part articulated geometries
 * for all 15 Triassic, Jurassic, and Cretaceous fauna species.
 */
export function createProceduralDinoParts(
  species: FaunaSpeciesConfig,
): ProceduralRigParts {
  const pal = makePalette(species);
  switch (species.archetype) {
    // Late Triassic
    case 'plateosaurus':
      return buildPlateosaurus(pal);
    case 'coelophysis':
      return buildCoelophysis(pal);
    case 'herrerasaurus':
      return buildHerrerasaurus(pal);
    case 'postosuchus':
      return buildPostosuchus(pal);
    // Late Jurassic
    case 'brachiosaurus':
      return buildBrachiosaurus(pal);
    case 'diplodocus':
      return buildDiplodocus(pal);
    case 'stegosaurus':
      return buildStegosaurus(pal);
    case 'allosaurus':
      return buildAllosaurus(pal);
    case 'compsognathus':
      return buildCompsognathus(pal);
    case 'pterosaur':
      return buildPterosaur(pal);
    // Late Cretaceous
    case 'tyrannosaurus':
      return buildTyrannosaurus(pal);
    case 'triceratops':
      return buildTriceratops(pal);
    case 'edmontosaurus':
      return buildEdmontosaurus(pal);
    case 'ankylosaurus':
      return buildAnkylosaurus(pal);
    case 'parasaurolophus':
      return buildParasaurolophus(pal);
  }
}
