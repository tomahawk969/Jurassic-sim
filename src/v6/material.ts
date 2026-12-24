import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardMaterial,
  RepeatWrapping,
  SkinnedMesh,
} from 'three';
import { integument as maps } from './integument';
import type { Model } from './portrait';

export { maps };

export function skinMaterial(textured = true) {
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
  return material;
}

export function skinned(model: Model, textured = true, material = skinMaterial(textured)) {
  const mesh = new SkinnedMesh(model.geometry, material);
  mesh.name = 'Allosaurus';
  mesh.add(model.nodes.hips);
  mesh.bind(model.rig);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
