import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';

// Interpolate the rendered triangles so the stones sit on the visible surface.
export function surfaceSampler(chunks: THREE.Mesh[], grid: number, size: number) {
  const cells = grid / Math.sqrt(chunks.length);
  return (x: number, z: number) => {
    const u = THREE.MathUtils.clamp((x / size + 0.5) * grid, 0, grid - 1e-6),
      v = THREE.MathUtils.clamp((z / size + 0.5) * grid, 0, grid - 1e-6);
    const i = Math.floor(u),
      j = Math.floor(v);
    const mesh = chunks[Math.floor(j / cells) * Math.sqrt(chunks.length) + Math.floor(i / cells)];
    const pos = mesh.geometry.getAttribute('position');
    const a = (j % cells) * (cells + 1) + (i % cells);
    const fx = u - i,
      fz = v - j;
    const b = pos.getY(a + 1),
      c = pos.getY(a + cells + 1);
    const h =
      fx + fz <= 1
        ? pos.getY(a) * (1 - fx - fz) + b * fx + c * fz
        : pos.getY(a + cells + 2) * (fx + fz - 1) + b * (1 - fz) + c * (1 - fx);
    const normal = mesh.geometry.getAttribute('normal');
    return {
      h,
      steep: normal.getY(a) < 0.953,
      moisture: mesh.geometry.getAttribute('aDamp').getX(a),
      nx: normal.getX(a),
      nz: normal.getZ(a),
    };
  };
}

// Keep a separate random stream and retain the first clusters on lower settings.
export function createScree(
  seed: string,
  sample: ReturnType<typeof surfaceSampler>,
  size: number,
  water: number,
  tint: THREE.Color,
  attempts: number,
) {
  const random = new SeededRandom(seed + '::scree');
  const stone = new THREE.IcosahedronGeometry(1, 0);
  const attr = stone.getAttribute('position');
  const colors = [];
  for (let i = 0; i < attr.count; i++) {
    const x = attr.getX(i),
      y = attr.getY(i),
      z = attr.getZ(i);
    attr.setXYZ(i, x + y * 0.18, y * (1 + 0.26 * z), z - 0.18 * x);
    const light = THREE.MathUtils.clamp(0.51 + 0.81 * y, 0.19, 1.16);
    colors.push(light, light, light);
  }
  stone.computeVertexNormals();
  stone.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mesh = new THREE.InstancedMesh(
    stone,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }),
    attempts * 5,
  );
  mesh.name = 'Scree';
  mesh.receiveShadow = true;
  const limit = size / 2 - 2,
    pose = new THREE.Object3D(),
    color = new THREE.Color();
  let count = 0;
  for (let k = 0; k < attempts; k++) {
    const x = random.range(-limit, limit),
      z = random.range(-limit, limit);
    const { h, steep } = sample(x, z);
    const shore = h < water + 2;
    if (h < water - 0.35 || (!shore && !steep && !random.chance(0.24))) continue;
    const radius = random.range(0.11, steep ? 0.62 : shore ? 0.41 : 0.27);
    const n = random.int(2, 5);
    for (let i = 0; i < n; i++) {
      const px = x + random.range(-1.32, 1.32),
        pz = z + random.range(-1.32, 1.32);
      const r = i === 0 ? radius : radius * random.range(0.2, 0.71);
      pose.rotation.y = random.range(0, Math.PI * 2);
      pose.position.set(px, sample(px, pz).h - r * 0.06, pz);
      pose.scale.set(r, r * random.range(0.39, 0.82), r * random.range(0.64, 1.46));
      pose.updateMatrix();
      mesh.setMatrixAt(count, pose.matrix);
      mesh.setColorAt(count++, color.copy(tint).multiplyScalar(random.range(0.71, 1.49)));
    }
  }
  mesh.count = count;
  return mesh;
}
