import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardMaterial,
  RepeatWrapping,
  SkinnedMesh,
} from 'three';
import { makeHide } from '../fauna/hide';
import type { Model } from './portrait';

// Derive albedo and tangent-space normals from the same seeded relief.
// Wrap around both seams before differencing the scute height field.
export function maps() {
  const hide = makeHide();
  const data = hide.image.data as Uint8Array;
  const size = hide.image.width;
  const albedo = new Uint8Array(data.length),
    normal = new Uint8Array(data.length);
  const relief = (x: number, y: number) =>
    data[4 * (((y + size) % size) * size + ((x + size) % size))];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = 4 * (y * size + x);
      const l = Math.min(
        255,
        Math.max(0, 83 + 0.24 * data[i] + 0.39 * data[i + 1] + 0.33 * data[i + 2]),
      );
      albedo[i] = albedo[i + 1] = albedo[i + 2] = l;
      const dx = (relief(x - 1, y) - relief(x + 1, y)) * 0.004;
      const dy = (relief(x, y - 1) - relief(x, y + 1)) * 0.004;
      const a = 127 / Math.hypot(dx, dy, 1);
      normal[i] = 128 + a * dx;
      normal[i + 1] = 128 + a * dy;
      normal[i + 2] = 128 + a;
      albedo[i + 3] = normal[i + 3] = 255;
    }
  hide.dispose();
  return { albedo, normal, size };
}

export function skinned(model: Model, textured = true) {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.79 });
  if (textured) {
    const { albedo, normal, size } = maps();
    const map = (pixels: Uint8Array) => {
      const tex = new DataTexture(pixels, size, size);
      tex.wrapS = tex.wrapT = RepeatWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = LinearMipmapLinearFilter;
      tex.magFilter = LinearFilter;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      return tex;
    };
    material.map = map(albedo);
    material.normalMap = map(normal);
  }
  const mesh = new SkinnedMesh(model.geometry, material);
  mesh.name = 'Allosaurus';
  mesh.add(model.nodes.hips);
  mesh.bind(model.rig);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
