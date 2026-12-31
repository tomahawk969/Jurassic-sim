import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { NestKind, NestRecord, QualityPresetConfig } from '../data/types';

const MAX_EGGS_PER_NEST = 5;

interface EggLayoutSlot {
  x: number;
  z: number;
  yOffset: number;
  tiltX: number;
  tiltZ: number;
  yaw: number;
}

const EGG_LAYOUTS: Record<number, readonly EggLayoutSlot[]> = {
  2: [
    { x: -0.145, z: 0.04, yOffset: 0, tiltX: 0.14, tiltZ: 0.34, yaw: 0.4 },
    { x: 0.145, z: -0.04, yOffset: 0.005, tiltX: -0.16, tiltZ: -0.31, yaw: 2.6 },
  ],
  3: [
    { x: 0.0, z: -0.155, yOffset: 0, tiltX: -0.30, tiltZ: 0.08, yaw: 0.2 },
    { x: -0.145, z: 0.115, yOffset: 0.005, tiltX: 0.22, tiltZ: 0.28, yaw: 2.1 },
    { x: 0.15, z: 0.105, yOffset: 0.002, tiltX: 0.24, tiltZ: -0.26, yaw: 4.3 },
  ],
  4: [
    { x: -0.155, z: -0.125, yOffset: 0, tiltX: -0.22, tiltZ: 0.26, yaw: 0.6 },
    { x: 0.155, z: -0.115, yOffset: 0.004, tiltX: -0.24, tiltZ: -0.24, yaw: 1.9 },
    { x: -0.135, z: 0.14, yOffset: 0.002, tiltX: 0.24, tiltZ: 0.22, yaw: 3.4 },
    { x: 0.145, z: 0.135, yOffset: 0.006, tiltX: 0.20, tiltZ: -0.28, yaw: 5.1 },
  ],
  5: [
    { x: 0.0, z: 0.0, yOffset: 0.032, tiltX: 0.08, tiltZ: 0.16, yaw: 1.1 },
    { x: -0.19, z: -0.13, yOffset: -0.004, tiltX: -0.26, tiltZ: 0.30, yaw: 0.4 },
    { x: 0.19, z: -0.12, yOffset: 0.0, tiltX: -0.28, tiltZ: -0.28, yaw: 1.8 },
    { x: -0.17, z: 0.165, yOffset: -0.002, tiltX: 0.28, tiltZ: 0.26, yaw: 3.5 },
    { x: 0.18, z: 0.155, yOffset: 0.002, tiltX: 0.26, tiltZ: -0.30, yaw: 4.9 },
  ],
};

const CUP_EGG_BASE_Y: Record<NestKind, number> = {
  mound: 0.24,
  twig: 0.20,
  scrape: 0.125,
};

interface PooledNestSlot {
  root: THREE.Group;
  moundMesh: THREE.Mesh;
  twigMesh: THREE.Mesh;
  scrapeMesh: THREE.Mesh;
  eggs: THREE.Mesh[];
}

function sanitizeGeometry(
  source: THREE.BufferGeometry,
  recomputeNormals: boolean,
): THREE.BufferGeometry {
  const geo = source.index ? source.toNonIndexed() : source.clone();
  if (geo.getAttribute('uv')) {
    geo.deleteAttribute('uv');
  }
  if (recomputeNormals || !geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      pos.setXYZ(i, 0, 0, 0);
    }
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len < 1e-4) {
      norm.setXYZ(i, 0, 1, 0);
    } else {
      norm.setXYZ(i, nx / len, ny / len, nz / len);
    }
  }
  norm.needsUpdate = true;
  return geo;
}

function paintVertexColors(
  geo: THREE.BufferGeometry,
  colorAt: (x: number, y: number, z: number, index: number, out: THREE.Color) => void,
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i += 1) {
    colorAt(pos.getX(i), pos.getY(i), pos.getZ(i), i, c);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function mergeColoredParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) {
    parts[i].dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge nest geometry parts.');
  }
  const clean = sanitizeGeometry(merged, false);
  merged.dispose();
  return clean;
}

function buildOrganicLathe(
  profile: readonly THREE.Vector2[],
  radialSegments: number,
  radialJitter: number,
  heightJitter: number,
  colorAt: (x: number, y: number, z: number, index: number, out: THREE.Color) => void,
): THREE.BufferGeometry {
  const raw = new THREE.LatheGeometry(profile as THREE.Vector2[], radialSegments);
  const pos = raw.getAttribute('position');
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r > 0.08) {
      const ang = Math.atan2(z, x);
      const radialFactor = Math.min(1, (r - 0.08) / 0.45);
      const wave =
        Math.sin(ang * 3 + y * 5.2) * 0.55 +
        Math.cos(ang * 5 - y * 3.7) * 0.45;
      const dr = 1 + wave * radialJitter * radialFactor;
      const dy = y > -0.32 ? Math.sin(ang * 4 + r * 4.1) * heightJitter * radialFactor : 0;
      pos.setXYZ(i, x * dr, y + dy, z * dr);
    }
  }
  pos.needsUpdate = true;
  const clean = sanitizeGeometry(raw, true);
  raw.dispose();
  return paintVertexColors(clean, colorAt);
}

function buildCenterCap(
  radius: number,
  y: number,
  hexColor: number,
): THREE.BufferGeometry {
  const raw = new THREE.CircleGeometry(radius, 8);
  raw.rotateX(-Math.PI / 2);
  raw.translate(0, y, 0);
  const clean = sanitizeGeometry(raw, false);
  raw.dispose();
  const base = new THREE.Color(hexColor);
  return paintVertexColors(clean, (_x, _y, _z, _i, out) => {
    out.copy(base);
  });
}

function buildMoundGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const baseDark = new THREE.Color('#473524');
  const midLoam = new THREE.Color('#6a5036');
  const warmMulch = new THREE.Color('#584029');
  const cupShadow = new THREE.Color('#463220');

  const profile = [
    new THREE.Vector2(1.26, -0.55),
    new THREE.Vector2(1.16, -0.22),
    new THREE.Vector2(1.04, 0.04),
    new THREE.Vector2(0.92, 0.24),
    new THREE.Vector2(0.78, 0.39),
    new THREE.Vector2(0.65, 0.42),
    new THREE.Vector2(0.55, 0.33),
    new THREE.Vector2(0.45, 0.17),
    new THREE.Vector2(0.24, 0.11),
    new THREE.Vector2(0.03, 0.10),
  ];

  parts.push(
    buildOrganicLathe(profile, 24, 0.06, 0.025, (x, y, z, _i, out) => {
      const r = Math.hypot(x, z);
      const t = Math.min(1, Math.max(0, (y + 0.45) / 0.85));
      if (r < 0.56 && y < 0.34) {
        out.copy(cupShadow).lerp(warmMulch, Math.min(1, r / 0.56));
      } else {
        out.copy(baseDark).lerp(midLoam, t);
      }
      const grain = (Math.sin(x * 11 + z * 9) + Math.cos(z * 13 - x * 7)) * 0.025;
      out.offsetHSL(0, 0, grain);
    }),
  );
  parts.push(buildCenterCap(0.10, 0.105, 0x463220));

  // Mossy leaf-tuft collar around the volcano-cup shoulder
  const mossColors = [
    new THREE.Color('#4d6134'),
    new THREE.Color('#5d703b'),
    new THREE.Color('#6f5836'),
    new THREE.Color('#546838'),
  ];
  for (let i = 0; i < 12; i += 1) {
    const theta = (i / 12) * Math.PI * 2 + (i % 2 === 0 ? 0.12 : -0.09);
    const rawTuft = new THREE.IcosahedronGeometry(0.15, 0);
    const sx = 1.05 + (i % 3) * 0.22;
    const sy = 0.42 + (i % 2) * 0.16;
    const sz = 0.82 + ((i + 1) % 3) * 0.18;
    const rad = 0.72 + (i % 3) * 0.09;
    const yPos = 0.25 + (i % 2) * 0.11;
    rawTuft.scale(sx, sy, sz);
    rawTuft.rotateY(theta + 0.4);
    rawTuft.rotateZ(0.16 * Math.sin(i * 2.1));
    rawTuft.translate(Math.sin(theta) * rad, yPos, Math.cos(theta) * rad);
    const tuft = sanitizeGeometry(rawTuft, true);
    rawTuft.dispose();
    const tint = mossColors[i % mossColors.length];
    paintVertexColors(tuft, (x, y, z, _idx, out) => {
      out.copy(tint);
      out.offsetHSL(0, 0, Math.sin(x * 9 + y * 7 + z * 8) * 0.03);
    });
    parts.push(tuft);
  }

  return mergeColoredParts(parts);
}

function buildTwigGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const soilDark = new THREE.Color('#473423');
  const soilWarm = new THREE.Color('#644a32');
  const cupSoil = new THREE.Color('#4c3724');

  const profile = [
    new THREE.Vector2(1.20, -0.55),
    new THREE.Vector2(1.08, -0.18),
    new THREE.Vector2(0.96, 0.06),
    new THREE.Vector2(0.84, 0.22),
    new THREE.Vector2(0.70, 0.27),
    new THREE.Vector2(0.56, 0.20),
    new THREE.Vector2(0.42, 0.10),
    new THREE.Vector2(0.20, 0.08),
    new THREE.Vector2(0.03, 0.075),
  ];

  parts.push(
    buildOrganicLathe(profile, 22, 0.05, 0.02, (x, y, z, _i, out) => {
      const r = Math.hypot(x, z);
      const t = Math.min(1, Math.max(0, (y + 0.45) / 0.72));
      if (r < 0.54 && y < 0.22) {
        out.copy(cupSoil);
      } else {
        out.copy(soilDark).lerp(soilWarm, t);
      }
      out.offsetHSL(0, 0, Math.sin(x * 10 - z * 11) * 0.02);
    }),
  );
  parts.push(buildCenterCap(0.09, 0.08, 0x4c3724));

  // 16 interwoven weathered wooden twigs forming the rim basket
  const woodPalette = [
    new THREE.Color('#6e5238'),
    new THREE.Color('#5a422c'),
    new THREE.Color('#7c6348'),
    new THREE.Color('#654c35'),
  ];
  for (let i = 0; i < 16; i += 1) {
    const theta = (i / 16) * Math.PI * 2;
    const upper = i % 2 === 1;
    const rawTwig = new THREE.CylinderGeometry(0.026, 0.042, 0.78, 6, 1);
    rawTwig.rotateZ(Math.PI / 2);
    rawTwig.rotateX(upper ? 0.16 : -0.14);
    rawTwig.rotateZ(0.11 * Math.sin(i * 1.9));
    rawTwig.rotateY(theta + (upper ? 0.24 : -0.22));
    const rad = upper ? 0.73 : 0.82;
    const yPos = (upper ? 0.28 : 0.22) + 0.028 * Math.sin(i * 3.1);
    rawTwig.translate(Math.sin(theta) * rad, yPos, Math.cos(theta) * rad);
    const twig = sanitizeGeometry(rawTwig, true);
    rawTwig.dispose();
    const bark = woodPalette[i % woodPalette.length];
    paintVertexColors(twig, (x, y, z, _idx, out) => {
      out.copy(bark);
      out.offsetHSL(0, 0, Math.cos(x * 14 + y * 9 + z * 12) * 0.025);
    });
    parts.push(twig);
  }

  // 8 subtle fern-frond wisps tucked around the twig rim
  const frondPalette = [new THREE.Color('#4d6736'), new THREE.Color('#5f7841')];
  for (let i = 0; i < 8; i += 1) {
    const theta = (i / 8) * Math.PI * 2 + 0.35;
    const rawFrond = new THREE.CylinderGeometry(0.014, 0.085, 0.42, 4, 1);
    rawFrond.scale(1.0, 1.0, 0.26);
    rawFrond.rotateX(Math.PI * 0.36);
    rawFrond.rotateY(theta);
    rawFrond.translate(Math.sin(theta) * 0.84, 0.22, Math.cos(theta) * 0.84);
    const frond = sanitizeGeometry(rawFrond, true);
    rawFrond.dispose();
    const leaf = frondPalette[i % frondPalette.length];
    paintVertexColors(frond, (_x, y, _z, _idx, out) => {
      out.copy(leaf);
      out.offsetHSL(0, 0, (y - 0.22) * 0.08);
    });
    parts.push(frond);
  }

  return mergeColoredParts(parts);
}

function buildScrapeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const sandSkirt = new THREE.Color('#735f45');
  const sandRim = new THREE.Color('#9d8663');
  const sandCup = new THREE.Color('#7b664a');

  const profile = [
    new THREE.Vector2(1.18, -0.45),
    new THREE.Vector2(1.06, -0.12),
    new THREE.Vector2(0.95, 0.06),
    new THREE.Vector2(0.80, 0.16),
    new THREE.Vector2(0.64, 0.145),
    new THREE.Vector2(0.47, 0.055),
    new THREE.Vector2(0.24, 0.018),
    new THREE.Vector2(0.03, 0.012),
  ];

  parts.push(
    buildOrganicLathe(profile, 22, 0.05, 0.015, (x, y, z, _i, out) => {
      const r = Math.hypot(x, z);
      const t = Math.min(1, Math.max(0, (y + 0.35) / 0.52));
      if (r < 0.52 && y < 0.12) {
        out.copy(sandCup);
      } else {
        out.copy(sandSkirt).lerp(sandRim, t);
      }
      out.offsetHSL(0, 0, Math.sin(x * 13 + z * 11) * 0.02);
    }),
  );
  parts.push(buildCenterCap(0.09, 0.015, 0x7b664a));

  // 14 smooth river stones lining the shallow sandy scrape
  const stonePalette = [
    new THREE.Color('#8c8376'),
    new THREE.Color('#756e65'),
    new THREE.Color('#9e917c'),
    new THREE.Color('#827a6f'),
  ];
  for (let i = 0; i < 14; i += 1) {
    const theta = (i / 14) * Math.PI * 2 + (i % 2 === 0 ? 0.08 : -0.11);
    const rawStone = new THREE.DodecahedronGeometry(0.10, 0);
    const sx = 0.85 + (i % 3) * 0.25;
    const sy = 0.44 + (i % 2) * 0.16;
    const sz = 0.78 + ((i + 2) % 3) * 0.2;
    const rad = 0.72 + (i % 3) * 0.10;
    rawStone.scale(sx, sy, sz);
    rawStone.rotateY(theta * 1.4);
    rawStone.rotateX(0.12 * Math.cos(i * 2.3));
    rawStone.translate(Math.sin(theta) * rad, 0.105 + (i % 2) * 0.025, Math.cos(theta) * rad);
    const stone = sanitizeGeometry(rawStone, true);
    rawStone.dispose();
    const rock = stonePalette[i % stonePalette.length];
    paintVertexColors(stone, (x, y, z, _idx, out) => {
      out.copy(rock);
      out.offsetHSL(0, 0, Math.sin(x * 15 + y * 11 + z * 13) * 0.025);
    });
    parts.push(stone);
  }

  return mergeColoredParts(parts);
}

function buildEggGeometry(): THREE.BufferGeometry {
  const raw = new THREE.SphereGeometry(1, 12, 10);
  const pos = raw.getAttribute('position');
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Elongated natural ovoid silhouette (narrower apex, fuller base)
    const taper = y > 0 ? 1 - 0.18 * y : 1 + 0.06 * Math.abs(y);
    pos.setXYZ(i, x * 0.135 * taper, y * 0.195, z * 0.135 * taper);
  }
  pos.needsUpdate = true;
  const clean = sanitizeGeometry(raw, true);
  raw.dispose();

  const shellBase = new THREE.Color('#e8dec0');
  const shellShade = new THREE.Color('#d7caa5');
  const speckleLight = new THREE.Color('#b69c72');
  const speckleDark = new THREE.Color('#8e7450');

  return paintVertexColors(clean, (x, y, z, _i, out) => {
    const t = Math.min(1, Math.max(0, (y + 0.195) / 0.39));
    out.copy(shellShade).lerp(shellBase, t);
    // Deterministic organic speckles across the shell
    const s1 = Math.sin(x * 46 + y * 31) * Math.cos(z * 43 - y * 27);
    const s2 = Math.sin(z * 58 + x * 39 + y * 22);
    if (s1 > 0.56) {
      out.lerp(speckleDark, 0.72);
    } else if (s2 > 0.64) {
      out.lerp(speckleLight, 0.55);
    }
  });
}

/**
 * Pooled procedural 3D renderer for guarded Mesozoic egg nests (`mound`, `twig`, `scrape`)
 * with 2-5 speckled eggs per clutch and imminent-hatching egg wobble (`progress >= 0.85`).
 */
export class NestRenderer {
  readonly group = new THREE.Group();

  private readonly moundGeometry: THREE.BufferGeometry;
  private readonly twigGeometry: THREE.BufferGeometry;
  private readonly scrapeGeometry: THREE.BufferGeometry;
  private readonly eggGeometry: THREE.BufferGeometry;
  private readonly nestMaterial: THREE.MeshStandardMaterial;
  private readonly eggMaterial: THREE.MeshStandardMaterial;
  private readonly pool: PooledNestSlot[] = [];

  private shadowsEnabled: boolean;

  constructor(quality?: QualityPresetConfig) {
    this.group.name = 'GuardedNests';
    this.shadowsEnabled = quality?.shadowsEnabled ?? true;

    this.moundGeometry = buildMoundGeometry();
    this.twigGeometry = buildTwigGeometry();
    this.scrapeGeometry = buildScrapeGeometry();
    this.eggGeometry = buildEggGeometry();

    this.nestMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      flatShading: true,
    });
    this.eggMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.02,
    });
  }

  private createSlot(): PooledNestSlot {
    const root = new THREE.Group();
    root.name = 'NestInstance';

    const moundMesh = new THREE.Mesh(this.moundGeometry, this.nestMaterial);
    moundMesh.name = 'NestMound';
    moundMesh.castShadow = this.shadowsEnabled;
    moundMesh.receiveShadow = true;

    const twigMesh = new THREE.Mesh(this.twigGeometry, this.nestMaterial);
    twigMesh.name = 'NestTwig';
    twigMesh.castShadow = this.shadowsEnabled;
    twigMesh.receiveShadow = true;

    const scrapeMesh = new THREE.Mesh(this.scrapeGeometry, this.nestMaterial);
    scrapeMesh.name = 'NestScrape';
    scrapeMesh.castShadow = this.shadowsEnabled;
    scrapeMesh.receiveShadow = true;

    root.add(moundMesh, twigMesh, scrapeMesh);

    const eggs: THREE.Mesh[] = [];
    for (let i = 0; i < MAX_EGGS_PER_NEST; i += 1) {
      const egg = new THREE.Mesh(this.eggGeometry, this.eggMaterial);
      egg.name = `NestEgg${i}`;
      egg.castShadow = this.shadowsEnabled;
      egg.receiveShadow = true;
      root.add(egg);
      eggs.push(egg);
    }

    this.group.add(root);
    return { root, moundMesh, twigMesh, scrapeMesh, eggs };
  }

  /**
   * Synchronizes pooled 3D nest meshes and speckled eggs with active `NestRecord`s.
   */
  update(nests: readonly NestRecord[], elapsedSec = 0): void {
    for (let i = 0; i < this.pool.length; i += 1) {
      this.pool[i].root.visible = false;
    }

    const time = Number.isFinite(elapsedSec) ? elapsedSec : 0;

    for (let i = 0; i < nests.length; i += 1) {
      const nest = nests[i];
      let slot = this.pool[i];
      if (!slot) {
        slot = this.createSlot();
        this.pool[i] = slot;
      }

      slot.root.visible = true;
      slot.root.position.set(nest.x, nest.y, nest.z);
      const radiusScale = Math.max(0.65, Math.min(2.2, nest.radius));
      const heightScale = Math.max(0.82, Math.min(1.35, radiusScale * 0.88));
      slot.root.scale.set(radiusScale, heightScale, radiusScale);
      slot.root.rotation.y = (nest.id * 1.6180339 + nest.parentASerial * 0.43) % (Math.PI * 2);

      slot.moundMesh.visible = nest.kind === 'mound';
      slot.twigMesh.visible = nest.kind === 'twig';
      slot.scrapeMesh.visible = nest.kind === 'scrape';

      const eggCount = Math.max(2, Math.min(MAX_EGGS_PER_NEST, Math.round(nest.eggCount)));
      const layout = EGG_LAYOUTS[eggCount];
      const baseY = CUP_EGG_BASE_Y[nest.kind];
      const hatching = nest.progress >= 0.85;
      const wobbleAmp = hatching
        ? 0.11 + 0.13 * Math.min(1, (nest.progress - 0.85) / 0.15)
        : 0;

      for (let e = 0; e < MAX_EGGS_PER_NEST; e += 1) {
        const eggMesh = slot.eggs[e];
        if (e >= eggCount) {
          eggMesh.visible = false;
          continue;
        }
        eggMesh.visible = true;
        const spec = layout[e];
        eggMesh.position.set(spec.x, baseY + spec.yOffset, spec.z);
        const wobble = hatching ? Math.sin(time * 9 + e) * wobbleAmp : 0;
        const crossWobble = hatching ? Math.cos(time * 7.5 + e * 1.7) * wobbleAmp * 0.45 : 0;
        eggMesh.rotation.set(spec.tiltX + crossWobble, spec.yaw, spec.tiltZ + wobble);
      }
    }
  }

  /**
   * Applies shadow flags for the current graphics quality preset.
   */
  applyQuality(quality: QualityPresetConfig): void {
    this.shadowsEnabled = quality.shadowsEnabled;
    for (let i = 0; i < this.pool.length; i += 1) {
      const slot = this.pool[i];
      slot.moundMesh.castShadow = this.shadowsEnabled;
      slot.moundMesh.receiveShadow = true;
      slot.twigMesh.castShadow = this.shadowsEnabled;
      slot.twigMesh.receiveShadow = true;
      slot.scrapeMesh.castShadow = this.shadowsEnabled;
      slot.scrapeMesh.receiveShadow = true;
      for (let e = 0; e < slot.eggs.length; e += 1) {
        slot.eggs[e].castShadow = this.shadowsEnabled;
        slot.eggs[e].receiveShadow = true;
      }
    }
  }

  /**
   * Disposes all shared nest geometries, materials, and pooled scene children.
   */
  dispose(): void {
    for (let i = 0; i < this.pool.length; i += 1) {
      this.pool[i].root.removeFromParent();
    }
    this.pool.length = 0;
    this.group.clear();

    this.moundGeometry.dispose();
    this.twigGeometry.dispose();
    this.scrapeGeometry.dispose();
    this.eggGeometry.dispose();
    this.nestMaterial.dispose();
    this.eggMaterial.dispose();
  }
}
