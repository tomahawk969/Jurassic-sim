import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardMaterial,
  RepeatWrapping,
  SkinnedMesh,
} from 'three';
import { integument as maps } from './integument';
import { wrapLight } from './sheen';
import type { Model } from './portrait';

export { maps };

// A cloned material does not inherit onBeforeCompile in Three.js.
export function skinLighting(material: MeshStandardMaterial) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = wrapLight(shader.fragmentShader);
  };
  material.customProgramCacheKey = () => 'jurassic-skin-v13';
}

// Switching species can rebuild the renderer. Reuse the immutable CPU
// pixels while keeping GPU textures disposable per renderer.
let pixels: Omit<ReturnType<typeof maps>, 'shading'> | undefined;
function skinPixels() {
  if (!pixels) {
    const { albedo, normal, roughness, size } = maps();
    pixels = { albedo, normal, roughness, size };
  }
  return pixels;
}

export function skinMaterial(textured = true) {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.79 });
  if (textured) {
    const { albedo, normal, roughness, size } = skinPixels();
    const map = (data: Uint8Array) => {
      const tex = new DataTexture(data, size, size);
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
    material.roughnessMap = map(roughness);
    material.roughness = 1;
    skinLighting(material);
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
