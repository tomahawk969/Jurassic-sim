import * as THREE from 'three';
import type { FaunaSpeciesConfig } from '../data/types';

/**
 * Five-part articulated geometry rig and pivot offsets (in local meters)
 * for a single fauna species. Feet (or lowest hydrofoil/ventral contact for
 * aquatic rigs) rest at local `y = 0` and head faces `+Z`.
 *
 * Joint conventions:
 * - Quadrupeds (`brachiosaurus`, `diplodocus`, `stegosaurus`,
 *   `postosuchus`, `triceratops`, `edmontosaurus`, `ankylosaurus`, `parasaurolophus`,
 *   `phytosaur`, `proganochelys`, `goniopholis`, `deinosuchus`):
 *   `limbsA` = front leg pair, `limbsB` = rear leg pair.
 * - Bipeds (`plateosaurus`, `allosaurus`, `compsognathus`, `coelophysis`,
 *   `herrerasaurus`, `tyrannosaurus`, `spinosaurus`):
 *   `limbsA` = left leg, `limbsB` = right leg.
 * - Flyers (`pterosaur`):
 *   `limbsA` = left wing, `limbsB` = right wing.
 * - Aquatic flipper swimmers (`leptocleidus`):
 *   `limbsA` = front flipper pair, `limbsB` = rear flipper pair.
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
 * elliptical loft tubes, rounded plates/spikes, and sculpted wing sheets.
 */
class PartGeometryBuilder {
  private hasMuzzle = false;
  constructor(private readonly part: 'body' | 'head' | 'tail' | 'limb' | 'beak' = 'body') {}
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
      const cap = { ...first, y: first.y + first.ry * .86, rx: first.rx * .22, ry: first.ry * .24 };
      const mid = { ...first, y: first.y + first.ry * .48, rx: first.rx * .84, ry: first.ry * .86 };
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
    const limb = this.part === 'limb' && rings.length >= 3;
    const socket = !leg && capStart && (limb || (legStart === 0 && this.part !== 'body'));
    if (rings.length >= 3) rings = refineProfile(rings, axial ? 5 : 2);
    // Place a rounded root inside the torso using the local tangent. Only
    // the primary shaft gets this overlap, never toes, nostrils or teeth.
    if (socket) {
      const next = rings[1];
      const dir = new THREE.Vector3(first.x-next.x, first.y-next.y, first.z-next.z).normalize();
      const reach = Math.sqrt(first.rx * first.ry) * .91;
      const cap = (angle: number): TubeRing => ({
        ...first,
        x: first.x + dir.x * reach * Math.sin(angle),
        y: first.y + dir.y * reach * Math.sin(angle),
        z: first.z + dir.z * reach * Math.sin(angle),
        rx: first.rx * Math.cos(angle), ry: first.ry * Math.cos(angle),
      });
      rings = [cap(1.42), cap(1.04), cap(.68), cap(.34), ...rings];
    }
    // Taper the exposed end of the muzzle or tail instead of cutting it flat.
    if (axial) {
      const dir = Math.sign(last.z - first.z);
      rings = [...rings, { ...last, z: last.z + dir * last.ry * .28,
        rx: last.rx * .74, ry: last.ry * .76 },
        { ...last, z: last.z + dir * last.ry * .4, rx: last.rx * .4, ry: last.ry * .44 }];
    }
    radialSegments = Math.max(axial ? 20 : leg || limb ? 14 : 10, radialSegments);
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
          const t = Math.max(0, r - (socket ? 4 : 0)) * .8;
          const phase = t * 1.42 + Math.sin(3 * sinA + t * .38) + .32 * Math.cos(5 * cosA + t);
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

    this.joinRings(ringStarts, radialSegments);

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
    if (axial && last.z > first.z && first.z <= 0 && this.part === 'head' && !this.hasMuzzle) {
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

  // The wrap reuses vertex zero so computeVertexNormals averages both sides.
  private joinRings(starts: number[], n: number) {
    for (let r = 1; r < starts.length; r++) {
      const a = starts[r-1], b = starts[r];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.addTri(a+i, b+i, b+j);
        this.addTri(a+i, b+j, a+j);
      }
    }
  }

  private capRing(start: number, n: number, reverse = false) {
    for (let i = 1; i < n - 1; i++)
      this.addTri(start, start+i+Number(reverse), start+i+Number(!reverse));
  }

  // Rounded keratin base and a single sharp apex.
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

    const n = Math.max(10, segments);
    const starts: number[] = [];
    for (const [t, width] of [[0,.79],[.06,.98],[.19,.91],[.55,.49],[.86,.135]]) {
      starts.push(this.positions.length/3);
      for (let i = 0; i < n; i++) {
        const angle = 2*Math.PI*i/n;
        const x = Math.cos(angle)*radius*width, y = Math.sin(angle)*radius*width;
        const shade = .78 + .22 * Math.sqrt(t);
        this.addVertex(
          bx + t*(tx-bx) + TEMP_RIGHT.x*x + TEMP_UP.x*y,
          by + t*(ty-by) + TEMP_RIGHT.y*x + TEMP_UP.y*y,
          bz + t*(tz-bz) + TEMP_RIGHT.z*x + TEMP_UP.z*y,
          0,1,0,color.r*shade,color.g*shade,color.b*shade,
        );
      }
    }
    this.joinRings(starts,n);
    this.capRing(starts[0],n);
    const tip = this.addVertex(tx,ty,tz,0,1,0,color.r,color.g,color.b);
    const last = starts[starts.length-1];
    for (let i=0;i<n;i++) this.addTri(last+i,tip,last+(i+1)%n);
  }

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
    // A flattened cross-section leaves broad faces with a soft bevel.
    const starts: number[] = [], n = 16;
    for (const [t,w,d] of [[0,.55,1],[.31,.89,.87],[.51,1,.69],[.59,.98,.65],
                           [.76,.68,.47],[.95,.21,.29],[1,.039,.085]]) {
      starts.push(this.positions.length/3);
      TEMP_COLOR.copy(baseColor).lerp(color,Math.sqrt(t));
      for (let i=0;i<n;i++) {
        const a = 2*Math.PI*i/n, c = Math.cos(a);
        this.addVertex(
          cx + Math.sin(tiltX)*height*.35*t + thickness*.5*d*Math.sign(c)*Math.sqrt(Math.abs(c)),
          baseY + height*t, cz + widthZ*.5*(w*Math.sin(a)-.1*t*t),
          0,1,0,TEMP_COLOR.r,TEMP_COLOR.g,TEMP_COLOR.b,
        );
      }
    }
    this.joinRings(starts,n);
    this.capRing(starts[0],n);
    this.capRing(starts[starts.length-1],n,true);
  }

  addSail(stations: readonly [number,number,number,number][], base: THREE.Color,
          crest: THREE.Color, rim: THREE.Color) {
    // Traversed from front to back. The last few vertices roll over the rim.
    const section = [[0,0],[1,0],[.78,.53],[.39,.927],[.28,.984],[0,1],
                     [-.28,.984],[-.39,.927],[-.78,.53],[-1,0]];
    const path = refineProfile(stations.map(([z,y,top,w]) =>
      ({x:0,y,z,rx:w,ry:top-y})),4);
    const starts: number[] = [];
    for (const row of path) {
      starts.push(this.positions.length/3);
      for (const [dx,t] of section) {
        TEMP_COLOR.copy(base).lerp(crest,t).lerp(rim,THREE.MathUtils.smoothstep(t,.91,1));
        this.addVertex(row.rx*dx,row.y+row.ry*t,row.z,0,1,0,TEMP_COLOR.r,TEMP_COLOR.g,TEMP_COLOR.b);
      }
    }
    this.joinRings(starts,section.length);
    this.capRing(starts[0],section.length);
    this.capRing(starts[starts.length-1],section.length,true);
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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const leftWing = new PartGeometryBuilder('limb');
  const rightWing = new PartGeometryBuilder('limb');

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

  // Low skull and long, sharp fish-catching beak.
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

  // A low swept crown, kept below the profile of a tall display crest.
  neckHead.addCone(0, 0.176, 0.51, 0, 0.255, 0.17, 0.072, 7, pal.accent);
  neckHead.addEyePair(0.11, 0.11, 0.62, 0.03);

  // A long stiff tail and vertical terminal vane, visible even at distance.
  const tailPivot: [number, number, number] = [0, -0.04, -0.56];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.04, rx: 0.12, ry: 0.1 },
      { x: 0, y: -0.02, z: -0.36, rx: 0.06, ry: 0.05 },
      { x: 0, y: -0.02, z: -.94, rx: 0.019, ry: 0.019 },
      { x: 0, y: -0.02, z: -1.161, rx: 0.013, ry: 0.136, colorTop:pal.accent },
      { x: 0, y: -0.02, z: -1.403, rx: 0.004, ry: 0.004 },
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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Barrel prosauropod torso, slightly arched over hips (~8.0m total length, ~3.4m tall).
  body.addLoftTube(
    [
      { x: 0, y: 1.83, z: -1.12, rx: 0.38, ry: 0.43 },
      { x: 0, y: 1.87, z: -0.25, rx: 0.54, ry: 0.67 },
      { x: 0, y: 1.82, z: 0.55, rx: 0.57, ry: 0.71 },
      { x: 0, y: 1.92, z: 1.52, rx: 0.39, ry: 0.49 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Sweeping prosauropod neck + small narrow triangular skull.
  const neckPivot: [number, number, number] = [0, 1.92, 1.47];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.1, rx: 0.44, ry: 0.46 },
      { x: 0, y: 0.47, z: 0.56, rx: 0.34, ry: 0.36 },
      { x: 0, y: 1.07, z: 1.12, rx: 0.27, ry: 0.29 },
      { x: 0, y: 1.21, z: 1.68, rx: 0.15, ry: 0.17, colorTop: pal.accent },
      { x: 0, y: 1.1, z: 2.09, rx: 0.14, ry: 0.13, colorTop: pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addEyePair(0.14, 1.25, 1.72, 0.029);

  // Long heavy tapering tail.
  const tailPivot: [number, number, number] = [0, 1.83, -1.03];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.15, rx: 0.48, ry: 0.5 },
      { x: 0, y: -0.10, z: -0.95, rx: 0.34, ry: 0.35 },
      { x: 0, y: -0.26, z: -1.86, rx: 0.2, ry: 0.21 },
      { x: 0, y: -0.38, z: -3.04, rx: 0.02, ry: 0.02, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );

  // Keep the grasping forelimbs above the ground at both detail levels.
  addTheropodArms(body, pal, 0.4, 1.82, 1.39, 1.2, 5);
  for (const leg of [limbsA, limbsB]) {
    leg.addLeg(
      [
        { x: 0, y: 0.1, z: 0, rx: 0.34, ry: 0.39 },
        { x: 0, y: -0.76, z: 0.41, rx: 0.22, ry: 0.25 },
        { x: 0, y: -1.39, z: -0.22, rx: 0.1, ry: 0.13 },
        { x: 0, y: -1.78, z: 0, rx: 0.1, ry: 0.12 },
        { x: 0, y: -1.87, z: 0.39, rx: 0.18, ry: 0.08 },
      ],
      8,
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
    pivots: { neckHead: neckPivot, tail: tailPivot, limbsA: [-0.387, 1.87, 0], limbsB: [0.387, 1.87, 0] },
  };
}

function buildCoelophysis(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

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

function buildPhytosaur(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('beak');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Low-slung armored Late Triassic phytosaur torso (~5.5m long, ~1.1m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.54, z: -1.04, rx: 0.34, ry: 0.26 },
      { x: 0, y: 0.58, z: -0.32, rx: 0.45, ry: 0.3 },
      { x: 0, y: 0.58, z: 0.42, rx: 0.43, ry: 0.29 },
      { x: 0, y: 0.56, z: 1.04, rx: 0.3, ry: 0.24 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Twin dorsal osteoderm rows plus flank armor scutes along the back.
  for (let i = 0; i < 7; i += 1) {
    const oz = -0.88 + i * 0.29;
    const baseY = 0.79 - Math.abs(oz) * 0.04;
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.14, baseY, oz, side * 0.15, baseY + 0.18, oz - 0.08, 0.065, 4, pal.accent);
      body.addCone(side * 0.31, baseY - 0.11, oz, side * 0.38, baseY - 0.02, oz - 0.07, 0.048, 4, pal.darkPrimary);
    }
  }

  // Long slender fish-catching phytosaur snout with raised nostrils set back near the eyes.
  const neckPivot: [number, number, number] = [0, 0.56, 0.96];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.06, rx: 0.28, ry: 0.22 },
      { x: 0, y: 0.03, z: 0.26, rx: 0.25, ry: 0.2 },
      { x: 0, y: 0.05, z: 0.52, rx: 0.24, ry: 0.19, colorTop: pal.primary },
      { x: 0, y: 0.03, z: 0.84, rx: 0.11, ry: 0.11, colorTop: pal.darkPrimary },
      { x: 0, y: 0.02, z: 1.28, rx: 0.075, ry: 0.085, colorTop: pal.darkPrimary },
      { x: 0, y: 0.015, z: 1.58, rx: 0.085, ry: 0.075, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Slender matching lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.06, z: 0.26, rx: 0.2, ry: 0.09 },
      { x: 0, y: -0.055, z: 0.84, rx: 0.095, ry: 0.06 },
      { x: 0, y: -0.045, z: 1.54, rx: 0.062, ry: 0.045 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Signature phytosaur raised nostril volcano boss right ahead of the orbits.
  neckHead.addLoftTube([
    {x:0,y:0.16,z:0.47,rx:0.126,ry:0.079},
    {x:0,y:0.229,z:0.6,rx:0.103,ry:0.117},
    {x:0,y:0.213,z:0.669,rx:0.086,ry:0.112},
    {x:0,y:0.121,z:0.772,rx:0.078,ry:0.059},
  ],8,pal.accent,pal.primary);
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.042, 0.329, 0.614, side * 0.049, 0.347, 0.617, 0.032, 8, TEMP_EYE);
    // Low raised brow ridge over eye.
    neckHead.addCone(side * 0.15, 0.19, 0.42, side * 0.17, 0.27, 0.48, 0.05, 4, pal.accent);
    // Interlocking slender fish-catching conical teeth.
    for (const tz of [0.88, 1.06, 1.24, 1.4, 1.54]) {
      const tx = tz > 1.3 ? 0.065 : 0.078;
      neckHead.addCone(side * tx, -0.01, tz, side * (tx * 0.94), -0.075, tz, 0.014, 4, TEMP_HORN);
    }
  }
  neckHead.addEyePair(0.19, 0.14, 0.46, 0.036);

  // Long laterally-flattened muscular swimming tail with dorsal fin-like scute crest.
  const tailPivot: [number, number, number] = [0, 0.52, -0.96];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.1, rx: 0.3, ry: 0.26 },
      { x: 0, y: -0.03, z: -0.58, rx: 0.2, ry: 0.25 },
      { x: 0, y: -0.06, z: -1.26, rx: 0.11, ry: 0.22 },
      { x: 0, y: -0.08, z: -1.8, rx: 0.055, ry: 0.16, colorTop: pal.accent },
      { x: 0, y: -0.08, z: -2.06, rx: 0.022, ry: 0.07, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Twin proximal scutes converging into a single tall vertical swimming crest.
  for (let i = 0; i < 3; i += 1) {
    const oz = -0.18 - i * 0.24;
    const spread = 0.09 - i * 0.025;
    for (const side of [-1, 1] as const) {
      tail.addCone(side * spread, 0.21 - i * 0.01, oz, side * spread, 0.36 - i * 0.01, oz - 0.07, 0.045, 4, pal.accent);
    }
  }
  for (let i = 0; i < 5; i += 1) {
    const oz = -0.88 - i * 0.23;
    const h = 0.22 - i * 0.026;
    const baseY = 0.15 - i * 0.025;
    tail.addCone(0, baseY, oz, 0, baseY + h, oz - 0.09, 0.042, 4, pal.accent);
  }

  // Splayed armored forelimbs resting cleanly at y = 0.
  const frontPivot: [number, number, number] = [0, 0.48, 0.64];
  for (const side of [-1, 1] as const) {
    limbsA.addLeg(
      [
        { x: side * 0.36, y: 0.04, z: 0.0, rx: 0.14, ry: 0.14 },
        { x: side * 0.56, y: -0.24, z: 0.04, rx: 0.11, ry: 0.11 },
        { x: side * 0.58, y: -0.48, z: 0.12, rx: 0.13, ry: 0.095, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Splayed muscular hindlimbs resting cleanly at y = 0.
  const rearPivot: [number, number, number] = [0, 0.52, -0.62];
  for (const side of [-1, 1] as const) {
    limbsB.addLeg(
      [
        { x: side * 0.38, y: 0.04, z: 0.0, rx: 0.17, ry: 0.17 },
        { x: side * 0.6, y: -0.26, z: -0.04, rx: 0.12, ry: 0.13 },
        { x: side * 0.62, y: -0.52, z: 0.1, rx: 0.15, ry: 0.1, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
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

function buildProganochelys(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Broad domed spiky Late Triassic turtle carapace (~1.2m long, ~0.45m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.21, z: -0.42, rx: 0.24, ry: 0.09 },
      { x: 0, y: 0.25, z: -0.22, rx: 0.4, ry: 0.145 },
      { x: 0, y: 0.26, z: 0.02, rx: 0.43, ry: 0.16 },
      { x: 0, y: 0.245, z: 0.24, rx: 0.37, ry: 0.135 },
      { x: 0, y: 0.21, z: 0.4, rx: 0.22, ry: 0.085 },
    ],
    8,
    pal.primary,
    pal.secondary,
  );
  // Flat lighter sandy plastron plate beneath the carapace (stays cleanly above y = 0).
  body.addLoftTube(
    [
      { x: 0, y: 0.12, z: -0.34, rx: 0.21, ry: 0.032 },
      { x: 0, y: 0.115, z: 0.0, rx: 0.32, ry: 0.035 },
      { x: 0, y: 0.12, z: 0.32, rx: 0.2, ry: 0.032 },
    ],
    6,
    pal.secondary,
    pal.secondary,
  );
  // Central vertebral keel scutes & paired pleural dome bosses on the carapace.
  const keelZ = [-0.26, -0.09, 0.09, 0.25];
  for (let i = 0; i < keelZ.length; i += 1) {
    const kz = keelZ[i];
    const peakY = i === 1 || i === 2 ? 0.445 : 0.415;
    body.addCone(0, 0.34, kz, 0, peakY, kz - 0.02, 0.095, 5, pal.accent);
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.21, 0.3, kz, side * 0.23, peakY - 0.055, kz - 0.02, 0.085, 5, pal.darkPrimary);
    }
  }
  // Signature spiky marginal scute rim flaring outward around the shell perimeter.
  const marginSpecs = [
    { z: -0.34, rx: 0.29, sx: 0.37, sz: -0.41 },
    { z: -0.18, rx: 0.39, sx: 0.49, sz: -0.22 },
    { z: 0.0, rx: 0.41, sx: 0.51, sz: -0.02 },
    { z: 0.18, rx: 0.37, sx: 0.46, sz: 0.18 },
    { z: 0.32, rx: 0.27, sx: 0.35, sz: 0.37 },
  ];
  for (const m of marginSpecs) {
    for (const side of [-1, 1] as const) {
      body.addCone(side * m.rx, 0.2, m.z, side * m.sx, 0.21, m.sz, 0.044, 4, TEMP_HORN);
    }
  }

  // Non-retractable armored neck with protective spikes + rounded beaked turtle head.
  const neckPivot: [number, number, number] = [0, 0.2, 0.35];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.04, rx: 0.085, ry: 0.075 },
      { x: 0, y: 0.02, z: 0.12, rx: 0.075, ry: 0.068 },
      { x: 0, y: 0.035, z: 0.23, rx: 0.082, ry: 0.072, colorTop: pal.accent },
      { x: 0, y: 0.015, z: 0.33, rx: 0.045, ry: 0.042, colorTop: TEMP_CLAW },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  neckHead.addCone(0, 0.024, 0.299, 0, -0.038, 0.351, 0.048, 7, TEMP_HORN);
  // Iconic Proganochelys protective neck osteoderm spikes.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.055, 0.055, 0.06, side * 0.105, 0.115, 0.04, 0.026, 4, TEMP_HORN);
    neckHead.addCone(side * 0.05, 0.065, 0.15, side * 0.095, 0.12, 0.13, 0.024, 4, TEMP_HORN);
  }
  neckHead.addEyePair(0.068, 0.052, 0.23, 0.018);

  // Short armored Triassic turtle tail with dorsal spikes and small terminal tail club.
  const tailPivot: [number, number, number] = [0, 0.16, -0.38];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.04, rx: 0.075, ry: 0.062 },
      { x: 0, y: -0.02, z: -0.11, rx: 0.052, ry: 0.046 },
      { x: 0, y: -0.035, z: -0.203, rx: 0.083, ry: 0.066, colorTop: pal.accent },
      { x: 0, y: -0.038, z: -0.273, rx: 0.051, ry: 0.044, colorTop: TEMP_HORN },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  for (const tz of [-0.08, -0.17]) {
    for (const side of [-1, 1] as const) {
      tail.addCone(side * 0.038, 0.01, tz, side * 0.078, 0.035, tz - 0.03, 0.022, 4, TEMP_HORN);
    }
  }

  // Sturdy splayed paddle-like clawed forelimbs grounded at y = 0.
  const frontPivot: [number, number, number] = [0, 0.17, 0.22];
  for (const side of [-1, 1] as const) {
    limbsA.addLeg(
      [
        { x: side * 0.25, y: 0.01, z: 0.0, rx: 0.075, ry: 0.062 },
        { x: side * 0.39, y: -0.08, z: 0.04, rx: 0.072, ry: 0.052 },
        { x: side * 0.42, y: -0.17, z: 0.09, rx: 0.088, ry: 0.048, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Sturdy splayed paddle-like hindlimbs grounded at y = 0.
  const rearPivot: [number, number, number] = [0, 0.17, -0.22];
  for (const side of [-1, 1] as const) {
    limbsB.addLeg(
      [
        { x: side * 0.24, y: 0.01, z: 0.0, rx: 0.078, ry: 0.064 },
        { x: side * 0.38, y: -0.08, z: -0.03, rx: 0.072, ry: 0.054 },
        { x: side * 0.4, y: -0.17, z: 0.05, rx: 0.088, ry: 0.048, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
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

function buildGoniopholis(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Sleek armored Late Jurassic freshwater crocodyliform torso (~4.0m long, ~0.85m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.41, z: -0.76, rx: 0.28, ry: 0.2 },
      { x: 0, y: 0.44, z: -0.22, rx: 0.37, ry: 0.23 },
      { x: 0, y: 0.44, z: 0.32, rx: 0.35, ry: 0.23 },
      { x: 0, y: 0.42, z: 0.78, rx: 0.25, ry: 0.19 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Neat rectangular double dorsal osteoderm scute rows along the back.
  for (let i = 0; i < 6; i += 1) {
    const oz = -0.62 + i * 0.25;
    const baseY = 0.61 - Math.abs(oz) * 0.04;
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.12, baseY, oz, side * 0.13, baseY + 0.14, oz - 0.06, 0.055, 4, pal.accent);
      body.addCone(side * 0.25, baseY - 0.08, oz, side * 0.3, baseY - 0.01, oz - 0.05, 0.04, 4, pal.darkPrimary);
    }
  }

  // Medium-broad crocodilian snout with elevated eyes and raised terminal nostril bosses.
  const neckPivot: [number, number, number] = [0, 0.42, 0.72];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.05, rx: 0.23, ry: 0.17 },
      { x: 0, y: 0.02, z: 0.22, rx: 0.22, ry: 0.16 },
      { x: 0, y: 0.03, z: 0.42, rx: 0.21, ry: 0.15, colorTop: pal.primary },
      { x: 0, y: 0.015, z: 0.72, rx: 0.148, ry: 0.084, colorTop: pal.darkPrimary },
      { x: 0, y: 0.01, z: 0.943, rx: 0.132, ry: 0.071, colorTop: pal.primary },
      { x:0, y:0.004,z:1.02,rx:0.089,ry:0.048,colorTop:pal.darkPrimary },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Lower jaw silhouette.
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.05, z: 0.22, rx: 0.18, ry: 0.075 },
      { x: 0, y: -0.045, z: 0.68, rx: 0.12, ry: 0.055 },
      { x: 0, y: -0.035, z: 0.98, rx: 0.082, ry: 0.04 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Periscopic brow bumps, raised terminal nostril bosses, and subtle crocodile teeth.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.13, 0.14, 0.36, side * 0.15, 0.22, 0.4, 0.046, 4, pal.accent);
    neckHead.addCone(side * 0.045, 0.06, 0.96, side * 0.048, 0.11, 0.97, 0.028, 4, pal.accent);
    neckHead.addCone(side*0.048,0.094,0.967,side*0.048,0.113,0.97,0.015,6,TEMP_EYE);
    for (const tz of [0.6, 0.75, 0.9]) {
      const tx = tz > 0.8 ? 0.092 : 0.122;
      neckHead.addCone(side * tx, -0.015, tz, side * (tx * 0.94), -0.065, tz, 0.014, 4, TEMP_HORN);
    }
  }
  neckHead.addEyePair(0.16, 0.13, 0.39, 0.032);

  // Laterally-flattened Jurassic crocodile swimming tail with converging twin-to-single crest.
  const tailPivot: [number, number, number] = [0, 0.39, -0.7];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.08, rx: 0.24, ry: 0.2 },
      { x: 0, y: -0.02, z: -0.44, rx: 0.16, ry: 0.19 },
      { x: 0, y: -0.045, z: -0.96, rx: 0.09, ry: 0.17 },
      { x: 0, y: -0.06, z: -1.36, rx: 0.045, ry: 0.125, colorTop: pal.accent },
      { x: 0, y: -0.06, z: -1.54, rx: 0.02, ry: 0.055, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  for (let i = 0; i < 2; i += 1) {
    const oz = -0.15 - i * 0.22;
    const spread = 0.075 - i * 0.022;
    for (const side of [-1, 1] as const) {
      tail.addCone(side * spread, 0.16, oz, side * spread, 0.28, oz - 0.06, 0.036, 4, pal.accent);
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const oz = -0.64 - i * 0.21;
    const baseY = 0.12 - i * 0.022;
    tail.addCone(0, baseY, oz, 0, baseY + 0.17 - i * 0.022, oz - 0.07, 0.034, 4, pal.accent);
  }

  // Splayed forelimbs grounded at y = 0.
  const frontPivot: [number, number, number] = [0, 0.36, 0.48];
  for (const side of [-1, 1] as const) {
    limbsA.addLeg(
      [
        { x: side * 0.29, y: 0.03, z: 0.0, rx: 0.115, ry: 0.115 },
        { x: side * 0.45, y: -0.18, z: 0.04, rx: 0.088, ry: 0.09 },
        { x: side * 0.47, y: -0.36, z: 0.1, rx: 0.105, ry: 0.076, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Splayed hindlimbs grounded at y = 0.
  const rearPivot: [number, number, number] = [0, 0.4, -0.46];
  for (const side of [-1, 1] as const) {
    limbsB.addLeg(
      [
        { x: side * 0.31, y: 0.035, z: 0.0, rx: 0.14, ry: 0.14 },
        { x: side * 0.48, y: -0.2, z: -0.04, rx: 0.1, ry: 0.105 },
        { x: side * 0.5, y: -0.4, z: 0.08, rx: 0.12, ry: 0.082, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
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

function buildDeinosuchus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Massive broad Late Cretaceous giant alligatoroid torso (~9.5m long, ~1.45m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.72, z: -1.78, rx: 0.64, ry: 0.4 },
      { x: 0, y: 0.77, z: -0.56, rx: 0.88, ry: 0.48 },
      { x: 0, y: 0.78, z: 0.68, rx: 0.85, ry: 0.47 },
      { x: 0, y: 0.75, z: 1.8, rx: 0.62, ry: 0.39 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Heavy 4-row armored osteoderm scute carapace along the broad back.
  for (let i = 0; i < 8; i += 1) {
    const oz = -1.48 + i * 0.43;
    const baseY = 1.16 - Math.abs(oz) * 0.045;
    for (const side of [-1, 1] as const) {
      body.addCone(side * 0.24, baseY, oz, side * 0.26, baseY + 0.26, oz - 0.12, 0.12, 4, pal.accent);
      body.addCone(side * 0.54, baseY - 0.14, oz, side * 0.62, baseY + 0.04, oz - 0.1, 0.1, 4, pal.darkPrimary);
    }
  }

  // Enormous wide crushing alligatoroid skull, bulbous snout tip, and heavy toothed jaws.
  const neckPivot: [number, number, number] = [0, 0.76, 1.66];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.12, rx: 0.56, ry: 0.35 },
      { x: 0, y: 0.04, z: 0.46, rx: 0.56, ry: 0.35 },
      { x: 0, y: 0.07, z: 0.92, rx: 0.55, ry: 0.34, colorTop: pal.primary },
      { x: 0, y: 0.04, z: 1.56, rx: 0.46, ry: 0.24, colorTop: pal.darkPrimary },
      { x: 0, y: 0.03, z: 2.1, rx: 0.475, ry: 0.212, colorTop: pal.darkPrimary },
      { x: 0, y: 0.025, z: 2.32, rx: 0.414, ry: 0.204, colorTop: pal.primary },
      { x: 0, y: 0.01, z: 2.424, rx: 0.243, ry: 0.121, colorTop: pal.accent },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Massive bone-crushing lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.13, z: 0.5, rx: 0.46, ry: 0.17 },
      { x: 0, y: -0.12, z: 1.52, rx: 0.445, ry: 0.152 },
      { x: 0, y: -0.09, z: 2.278, rx: 0.39, ry: 0.136 },
    ],
    5,
    pal.secondary,
    pal.secondary,
  );
  // Heavy brow armor domes, bulbous terminal nostril boss, and heavy conical predator teeth.
  for (const side of [-1, 1] as const) {
    neckHead.addCone(side * 0.34, 0.32, 0.86, side * 0.38, 0.5, 0.94, 0.11, 4, pal.accent);
    neckHead.addCone(side * 0.12, 0.16, 2.24, side * 0.13, 0.298, 2.26, 0.093, 7, pal.accent);
    neckHead.addCone(side*0.13,0.26,2.255,side*0.13,0.303,2.26,0.046,7,TEMP_EYE);
    for (const tz of [1.26, 1.54, 1.82, 2.08, 2.28]) {
      const tx = tz > 2.2 ? 0.413 : tz > 1.9 ? 0.46 : 0.448;
      neckHead.addCone(side * tx, -0.03, tz, side * (tx * 0.94), -0.15, tz, 0.034, 4, TEMP_HORN);
    }
  }
  neckHead.addEyePair(0.42, 0.31, 0.92, 0.068);

  // Massive deep laterally-flattened swimming rudder tail with twin-to-single dorsal crests.
  const tailPivot: [number, number, number] = [0, 0.72, -1.64];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.18, rx: 0.56, ry: 0.39 },
      { x: 0, y: -0.04, z: -1.05, rx: 0.38, ry: 0.38 },
      { x: 0, y: -0.09, z: -2.28, rx: 0.22, ry: 0.34 },
      { x: 0, y: -0.13, z: -3.25, rx: 0.11, ry: 0.25, colorTop: pal.accent },
      { x: 0, y: -0.14, z: -3.76, rx: 0.045, ry: 0.11, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  for (let i = 0; i < 3; i += 1) {
    const oz = -0.32 - i * 0.44;
    const spread = 0.2 - i * 0.05;
    for (const side of [-1, 1] as const) {
      tail.addCone(side * spread, 0.3, oz, side * spread, 0.56 - i * 0.03, oz - 0.14, 0.088, 4, pal.accent);
    }
  }
  for (let i = 0; i < 5; i += 1) {
    const oz = -1.62 - i * 0.42;
    const baseY = 0.22 - i * 0.042;
    tail.addCone(0, baseY, oz, 0, baseY + 0.38 - i * 0.052, oz - 0.16, 0.075, 4, pal.accent);
  }

  // Heavy splayed armored forelimbs grounded at y = 0.
  const frontPivot: [number, number, number] = [0, 0.66, 1.1];
  for (const side of [-1, 1] as const) {
    limbsA.addLeg(
      [
        { x: side * 0.64, y: 0.05, z: 0.0, rx: 0.24, ry: 0.24 },
        { x: side * 1.02, y: -0.34, z: 0.08, rx: 0.19, ry: 0.19 },
        { x: side * 1.06, y: -0.66, z: 0.2, rx: 0.23, ry: 0.16, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
      ],
      5,
      pal.primary,
      pal.darkPrimary,
    );
  }

  // Massive splayed hindlimbs grounded at y = 0.
  const rearPivot: [number, number, number] = [0, 0.72, -1.04];
  for (const side of [-1, 1] as const) {
    limbsB.addLeg(
      [
        { x: side * 0.68, y: 0.06, z: 0.0, rx: 0.28, ry: 0.29 },
        { x: side * 1.1, y: -0.36, z: -0.08, rx: 0.22, ry: 0.23 },
        { x: side * 1.14, y: -0.72, z: 0.16, rx: 0.26, ry: 0.17, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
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

function buildSpinosaurus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Long muscular semiaquatic theropod torso (~14.0m long, ~4.8m tall including dorsal sail).
  body.addLoftTube(
    [
      { x: 0, y: 2.28, z: -2.25, rx: 0.68, ry: 0.74 },
      { x: 0, y: 2.44, z: -0.82, rx: 0.88, ry: 0.96 },
      { x: 0, y: 2.46, z: 0.72, rx: 0.84, ry: 0.94 },
      { x: 0, y: 2.38, z: 2.1, rx: 0.6, ry: 0.68 },
    ],
    6,
    pal.primary,
    pal.secondary,
  );

  // Iconic tall neural-spine dorsal sail (saddle-notched profile peaking at 4.80m).
  const sailStations: readonly [number, number, number, number][] = [
    // [z, baseY, topY, halfThickness]
    [1.72, 2.86, 3.52, 0.1],
    [1.3, 3.04, 4.26, 0.11],
    [0.84, 3.16, 4.66, 0.115],
    [0.34, 3.18, 4.54, 0.115],
    [-0.18, 3.16, 4.8, 0.12],
    [-0.7, 3.1, 4.72, 0.115],
    [-1.22, 2.98, 4.44, 0.105],
    [-1.68, 2.82, 3.9, 0.095],
    [-2.08, 2.6, 3.22, 0.08],
  ];
  const sailMidColor = pal.primary.clone().lerp(pal.accent, 0.58);
  const sailRimColor = pal.accent.clone().lerp(pal.darkPrimary, 0.35);
  body.addSail(sailStations, sailMidColor, pal.accent, sailRimColor);

  // Sculpted vertical neural-spine relief ribs embedded along the sail.
  for (let i = 1; i < sailStations.length - 1; i += 1) {
    const [zs, bs, ts, ws] = sailStations[i];
    const ribColor = i % 2 === 0 ? pal.darkPrimary : pal.secondary;
    body.addCone(0, bs + 0.05, zs, 0, ts - 0.04, zs - 0.04, ws * 0.95, 5, ribColor);
  }

  // Strong 3-clawed fishing forelimbs attached cleanly to the chest.
  addTheropodArms(body, pal, 0.72, 2.18, 1.56, 1.38, 3);

  // Muscular S-curved neck + elongated crocodile-like piscivore snout + midline nasal crest.
  const neckPivot: [number, number, number] = [0, 2.38, 1.98];
  neckHead.addLoftTube(
    [
      { x: 0, y: -0.04, z: -0.14, rx: 0.5, ry: 0.56 },
      { x: 0, y: 0.34, z: 0.68, rx: 0.4, ry: 0.46 },
      { x: 0, y: 0.68, z: 1.44, rx: 0.4, ry: 0.44, colorTop: pal.primary },
      { x: 0, y: 0.64, z: 2.15, rx: 0.24, ry: 0.28, colorTop: pal.darkPrimary },
      { x: 0, y: 0.58, z: 2.86, rx: 0.16, ry: 0.2, colorTop: pal.darkPrimary },
      { x: 0, y: 0.54, z: 3.34, rx: 0.2, ry: 0.17, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Slender elongated lower jaw.
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.32, z: 1.36, rx: 0.3, ry: 0.14 },
      { x: 0, y: 0.33, z: 2.28, rx: 0.16, ry: 0.095 },
      { x: 0, y: 0.36, z: 3.24, rx: 0.13, ry: 0.075 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  // Iconic midline nasal crest in front of the orbits.
  neckHead.addDorsalPlate(0, 0.855, 1.94, 0.39, 0.314, 0.065, 0.0, pal.accent, pal.primary);
  // Interlocking conical piscivore fishing teeth along the long snout.
  for (const side of [-1, 1] as const) {
    for (const tz of [2.18, 2.52, 2.86, 3.16, 3.34]) {
      const tx = tz > 3.0 ? 0.14 : tz > 2.6 ? 0.15 : 0.2;
      neckHead.addCone(side * tx, 0.46, tz, side * (tx * 0.94), 0.32, tz, 0.028, 4, TEMP_HORN);
    }
  }
  neckHead.addEyePair(0.34, 0.8, 1.66, 0.072);

  // Vertically deep paddle-like swimming tail (modern Spinosaurus tail silhouette).
  const tailPivot: [number, number, number] = [0, 2.28, -2.05];
  tail.addLoftTube(
    [
      { x: 0, y: 0.0, z: 0.24, rx: 0.62, ry: 0.64 },
      { x: 0, y: -0.02, z: -1.6, rx: 0.36, ry: 0.46 },
      { x: 0, y: -0.05, z: -3.55, rx: 0.18, ry: 0.34 },
      { x: 0, y: -0.08, z: -5.35, rx: 0.085, ry: 0.24, colorTop: pal.accent },
      { x: 0, y: -0.08, z: -6.5, rx: 0.035, ry: 0.1, colorTop: pal.accent },
    ],
    5,
    pal.primary,
    pal.secondary,
  );
  // Tall dorsal and ventral vertical swimming paddle fin spanning the tail.
  const paddleStations: readonly [number, number, number, number][] = [
    // [z, centerY, dorsalTopY, ventralBotY]
    [-0.5, 0.0, 0.62, -0.4],
    [-1.6, -0.02, 0.84, -0.44],
    [-2.8, -0.04, 0.92, -0.46],
    [-4.1, -0.06, 0.82, -0.44],
    [-5.3, -0.08, 0.71, -0.427],
    [-6.25, -0.08, 0.28, -0.22],
    [-6.62, -0.08, 0.04, -0.14],
  ];
  for (let i = 0; i < paddleStations.length - 1; i += 1) {
    const [z0, c0, u0, d0] = paddleStations[i];
    const [z1, c1, u1, d1] = paddleStations[i + 1];
    tail.addTwoSidedQuad(0, u0, z0, 0, u1, z1, 0, c1, z1, 0, c0, z0, pal.accent, pal.accent, 0.98);
    tail.addTwoSidedQuad(0, c0, z0, 0, c1, z1, 0, d1, z1, 0, d0, z0, pal.primary, pal.secondary, 0.94);
  }

  // Muscular bipedal hind legs grounded firmly at y = 0 (`limbsA` = left, `limbsB` = right).
  const buildLeg = (target: PartGeometryBuilder, sideSign: number): void => {
    target.addLeg(
      [
        { x: sideSign * 0.06, y: 0.16, z: 0.0, rx: 0.48, ry: 0.56 },
        { x: sideSign * 0.09, y: -0.78, z: 0.28, rx: 0.36, ry: 0.38 },
        { x: sideSign * 0.09, y: -1.52, z: -0.18, rx: 0.23, ry: 0.24 },
        { x: sideSign * 0.09, y: -2.06, z: 0.12, rx: 0.2, ry: 0.19 },
        { x: sideSign * 0.09, y: -2.15, z: 0.68, rx: 0.32, ry: 0.13, colorTop: TEMP_CLAW, colorBottom: TEMP_CLAW },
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
      limbsA: [-0.62, 2.15, -0.32],
      limbsB: [0.62, 2.15, -0.32],
    },
  };
}

function buildLeptocleidus(pal: Palette): ProceduralRigParts {
  const body = new PartGeometryBuilder();
  const neckHead = new PartGeometryBuilder('head');
  const tail = new PartGeometryBuilder('tail');
  const limbsA = new PartGeometryBuilder('limb');
  const limbsB = new PartGeometryBuilder('limb');

  // Compact streamlined teardrop freshwater plesiosaur torso (~3.2m long, ~0.9m tall).
  body.addLoftTube(
    [
      { x: 0, y: 0.42, z: -0.76, rx: 0.2, ry: 0.16 },
      { x: 0, y: 0.44, z: -0.32, rx: 0.41, ry: 0.26 },
      { x: 0, y: 0.45, z: 0.16, rx: 0.44, ry: 0.27 },
      { x: 0, y: 0.46, z: 0.66, rx: 0.22, ry: 0.18 },
    ],
    8,
    pal.primary,
    pal.secondary,
  );

  // Graceful slender plesiosaur neck + small sleek toothed head with eyes.
  const neckPivot: [number, number, number] = [0, 0.46, 0.58];
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.0, z: -0.06, rx: 0.16, ry: 0.14 },
      { x: 0, y: 0.08, z: 0.24, rx: 0.11, ry: 0.105 },
      { x: 0, y: 0.19, z: 0.54, rx: 0.09, ry: 0.088 },
      { x: 0, y: 0.26, z: 0.78, rx: 0.085, ry: 0.08 },
      { x: 0, y: 0.27, z: 0.94, rx: 0.105, ry: 0.082, colorTop: pal.primary },
      { x: 0, y: 0.24, z: 1.16, rx: 0.052, ry: 0.044, colorTop: pal.accent },
    ],
    6,
    pal.primary,
    pal.secondary,
  );
  // Slender lower jaw + fine interlocking aquatic fish teeth.
  neckHead.addLoftTube(
    [
      { x: 0, y: 0.21, z: 0.88, rx: 0.08, ry: 0.036 },
      { x: 0, y: 0.205, z: 1.13, rx: 0.04, ry: 0.022 },
    ],
    4,
    pal.secondary,
    pal.secondary,
  );
  for (const side of [-1, 1] as const) {
    for (const tz of [0.99, 1.07, 1.14]) {
      const tx = tz > 1.1 ? 0.04 : 0.06;
      neckHead.addCone(side * tx, 0.23, tz, side * (tx * 0.95), 0.195, tz, 0.009, 4, TEMP_HORN);
    }
  }
  neckHead.addEyePair(0.084, 0.29, 0.93, 0.024);

  // A short taper. Steering comes from all four flippers.
  const tailPivot: [number, number, number] = [0, 0.42, -0.7];
  tail.addLoftTube([
      { x: 0, y: 0.0, z: 0.08, rx: 0.18, ry: 0.15 },
      { x: 0, y: -0.015, z: -0.18, rx: 0.127, ry: 0.107 },
      { x: 0, y: -0.025, z: -0.45, rx: 0.057, ry: 0.049 },
      { x: 0, y: -0.03, z: -0.65, rx: 0.012, ry: 0.012 },
  ], 8, pal.primary, pal.secondary);

  const buildFlipperPair = (
    target: PartGeometryBuilder,
    rootX: number,
    spanX: number,
    dropY: number,
    chord: number,
  ): void => {
    for (const side of [-1, 1] as const) {
      target.addLoftTube(
        [
          { x: side * rootX, y: 0.0, z: 0.04, rx: chord * 0.72, ry: 0.06 },
          { x: side * (rootX + spanX * 0.36), y: -dropY * 0.38, z: -0.02, rx: chord, ry: 0.042 },
          { x: side * (rootX + spanX * 0.71), y: -dropY * 0.66, z: -0.129, rx: chord * 0.865, ry: 0.026, colorTop: pal.accent },
          { x: side * (rootX + spanX), y: -dropY, z: -0.34, rx: chord * 0.105, ry: 0.014, colorTop: pal.accent },
        ],
        8,
        pal.primary,
        pal.secondary,
      );
    }
  };

  // Front hydrofoil flipper pair (`limbsA`) and rear hydrofoil flipper pair (`limbsB`).
  const frontPivot: [number, number, number] = [0, 0.36, 0.38];
  buildFlipperPair(limbsA, 0.26, 0.887, 0.346, 0.204);

  const rearPivot: [number, number, number] = [0, 0.34, -0.4];
  buildFlipperPair(limbsB, 0.24, 0.753, 0.326, 0.186);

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
 * for all 21 Triassic, Jurassic, and Cretaceous terrestrial and freshwater fauna species.
 */
// Fit longitudinal stations and their hinge positions together. Do not scale
// vertically: the planted feet and flipper pivots are authored in metres.
function fitRiverRig(parts: ProceduralRigParts, length: number) {
  const keys = ['neckHead', 'tail', 'limbsA', 'limbsB'] as const;
  let min = Infinity, max = -Infinity;
  for (const key of keys) {
    parts[key].computeBoundingBox();
    const box=parts[key].boundingBox!;
    const anchor=parts.pivots[key][2];
    min=Math.min(min,anchor+box.min.z);
    max=Math.max(max,anchor+box.max.z);
  }
  const stretch=length/(max-min);
  parts.body.scale(1,1,stretch);
  for(const key of keys) {
    parts[key].scale(1,1,stretch);
    parts.pivots[key][2] *= stretch;
  }
  return parts;
}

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
    case 'phytosaur':
      return fitRiverRig(buildPhytosaur(pal), species.bodyLengthM);
    case 'proganochelys':
      return fitRiverRig(buildProganochelys(pal), species.bodyLengthM);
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
    case 'goniopholis':
      return fitRiverRig(buildGoniopholis(pal), species.bodyLengthM);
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
    case 'deinosuchus':
      return fitRiverRig(buildDeinosuchus(pal), species.bodyLengthM);
    case 'spinosaurus':
      return fitRiverRig(buildSpinosaurus(pal), species.bodyLengthM);
    case 'leptocleidus':
      return fitRiverRig(buildLeptocleidus(pal), species.bodyLengthM);
    default:
      throw new Error(`Unknown fauna archetype: ${String(species.archetype)}`);
  }
}
