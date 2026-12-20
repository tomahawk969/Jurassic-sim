import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeletonObject } from 'three/examples/jsm/utils/SkeletonUtils.js';

/**
 * Mapping from logical fauna animation roles to clip names inside a GLB file.
 */
export interface ModelAnimationMap {
  idle: string;
  walk: string;
  run: string;
  eat: string;
  drink: string;
  attack: string;
  sleep: string;
  die: string;
}

/**
 * Manifest entry controlling optional external GLTF/GLB replacement for a species.
 * When `enabled` is false, no network fetch is attempted and procedural rigs are used.
 */
export interface ModelManifestEntry {
  enabled: boolean;
  path: string;
  realWorldHeightM: number;
  yOffset: number;
  rotationYOffset: number;
  animations: ModelAnimationMap;
}

/**
 * Map of fauna species IDs to their optional external model configurations.
 */
export type ModelManifest = Record<string, ModelManifestEntry>;

/**
 * Loaded and normalized GLTF asset metadata ready for per-instance cloning.
 */
export interface LoadedSpeciesModel {
  speciesId: string;
  entry: ModelManifestEntry;
  gltf: GLTF;
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  baseScale: number;
  baseYOffset: number;
  disposed: boolean;
}

const DEFAULT_ANIMATIONS: ModelAnimationMap = {
  idle: 'Idle',
  walk: 'Walk',
  run: 'Run',
  eat: 'Eat',
  drink: 'Drink',
  attack: 'Attack',
  sleep: 'Sleep',
  die: 'Die',
};

function createDefaultEntry(id: string, realWorldHeightM: number): ModelManifestEntry {
  return {
    enabled: false,
    path: `./assets/models/${id}.glb`,
    realWorldHeightM,
    yOffset: 0,
    rotationYOffset: 0,
    animations: { ...DEFAULT_ANIMATIONS },
  };
}

/**
 * Safe fallback used when the app cannot load `public/assets/models/manifest.json`.
 * Keeps all external models disabled so procedural placeholders run with zero 404s.
 */
export const DEFAULT_MODEL_MANIFEST: ModelManifest = {
  // Late Triassic
  plateosaurus: createDefaultEntry('plateosaurus', 3.4),
  coelophysis: createDefaultEntry('coelophysis', 1.1),
  herrerasaurus: createDefaultEntry('herrerasaurus', 2.1),
  postosuchus: createDefaultEntry('postosuchus', 1.7),
  // Late Jurassic
  brachiosaurus: createDefaultEntry('brachiosaurus', 12.0),
  diplodocus: createDefaultEntry('diplodocus', 6.2),
  stegosaurus: createDefaultEntry('stegosaurus', 4.2),
  allosaurus: createDefaultEntry('allosaurus', 3.4),
  compsognathus: createDefaultEntry('compsognathus', 0.55),
  pterosaur: createDefaultEntry('pterosaur', 1.2),
  // Late Cretaceous
  tyrannosaurus: createDefaultEntry('tyrannosaurus', 4.5),
  triceratops: createDefaultEntry('triceratops', 3.2),
  edmontosaurus: createDefaultEntry('edmontosaurus', 4.0),
  ankylosaurus: createDefaultEntry('ankylosaurus', 2.2),
  parasaurolophus: createDefaultEntry('parasaurolophus', 3.6),
};

function cloneManifest(source: ModelManifest): ModelManifest {
  const result: ModelManifest = {};
  for (const [key, entry] of Object.entries(source)) {
    result[key] = {
      ...entry,
      animations: { ...entry.animations },
    };
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeAnimations(
  raw: unknown,
  fallback: ModelAnimationMap,
): ModelAnimationMap {
  if (!isRecord(raw)) {
    return { ...fallback };
  }
  return {
    idle: typeof raw.idle === 'string' && raw.idle ? raw.idle : fallback.idle,
    walk: typeof raw.walk === 'string' && raw.walk ? raw.walk : fallback.walk,
    run: typeof raw.run === 'string' && raw.run ? raw.run : fallback.run,
    eat: typeof raw.eat === 'string' && raw.eat ? raw.eat : fallback.eat,
    drink: typeof raw.drink === 'string' && raw.drink ? raw.drink : fallback.drink,
    attack: typeof raw.attack === 'string' && raw.attack ? raw.attack : fallback.attack,
    sleep: typeof raw.sleep === 'string' && raw.sleep ? raw.sleep : fallback.sleep,
    die: typeof raw.die === 'string' && raw.die ? raw.die : fallback.die,
  };
}

function sanitizeEntry(
  raw: unknown,
  fallback: ModelManifestEntry,
): ModelManifestEntry {
  if (!isRecord(raw)) {
    return {
      ...fallback,
      animations: { ...fallback.animations },
    };
  }

  return {
    enabled: raw.enabled === true,
    path: typeof raw.path === 'string' && raw.path.length > 0 ? raw.path : fallback.path,
    realWorldHeightM:
      typeof raw.realWorldHeightM === 'number' &&
      Number.isFinite(raw.realWorldHeightM) &&
      raw.realWorldHeightM > 0
        ? raw.realWorldHeightM
        : fallback.realWorldHeightM,
    yOffset:
      typeof raw.yOffset === 'number' && Number.isFinite(raw.yOffset)
        ? raw.yOffset
        : fallback.yOffset,
    rotationYOffset:
      typeof raw.rotationYOffset === 'number' && Number.isFinite(raw.rotationYOffset)
        ? raw.rotationYOffset
        : fallback.rotationYOffset,
    animations: sanitizeAnimations(raw.animations, fallback.animations),
  };
}

/**
 * Loads the external fauna model manifest JSON, falling back cleanly to
 * `DEFAULT_MODEL_MANIFEST` if the file is unavailable or invalid.
 */
export async function loadModelManifest(
  url = './assets/models/manifest.json',
): Promise<ModelManifest> {
  const manifest = cloneManifest(DEFAULT_MODEL_MANIFEST);

  try {
    const local = typeof document !== 'undefined' && document.getElementById('embedded-models');
    if (local && local.textContent) return JSON.parse(local.textContent) as ModelManifest;
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) {
      return manifest;
    }

    const parsed: unknown = await response.json();
    if (!isRecord(parsed)) {
      return manifest;
    }

    for (const [speciesId, rawEntry] of Object.entries(parsed)) {
      const base =
        manifest[speciesId] ?? createDefaultEntry(speciesId, 2.0);
      manifest[speciesId] = sanitizeEntry(rawEntry, base);
    }
  } catch {
    return manifest;
  }

  return manifest;
}

const sharedLoader = new GLTFLoader();

/**
 * Loads an optional `.glb`/`.gltf` model for a single species ONLY when
 * `entry.enabled === true`. Returns `null` immediately when disabled or if
 * loading fails so procedural rigs remain active without console 404 noise.
 */
export async function loadSpeciesModel(
  speciesId: string,
  entry: ModelManifestEntry | undefined,
): Promise<LoadedSpeciesModel | null> {
  if (!entry || !entry.enabled || !entry.path) {
    return null;
  }

  try {
    const gltf = await sharedLoader.loadAsync(entry.path);
    const bounds = new THREE.Box3().setFromObject(gltf.scene, true);
    const rawHeight = Math.max(0.001, bounds.max.y - bounds.min.y);
    const baseScale = entry.realWorldHeightM / rawHeight;
    const baseYOffset = -bounds.min.y * baseScale + entry.yOffset;

    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    return {
      speciesId,
      entry,
      gltf,
      scene: gltf.scene,
      animations: gltf.animations,
      baseScale,
      baseYOffset,
      disposed: false,
    };
  } catch (error) {
    console.warn(
      `[fauna] Optional model "${entry.path}" for "${speciesId}" failed to load; keeping procedural rig.`,
      error,
    );
    return null;
  }
}

/**
 * Creates an independent clone of a loaded GLTF species model suitable for
 * driving with its own `THREE.AnimationMixer` (supports SkinnedMesh rigs).
 */
export function cloneLoadedSpeciesScene(model: LoadedSpeciesModel): THREE.Object3D {
  return cloneSkeletonObject(model.scene);
}

/**
 * Finds an animation clip matching the requested clip name (case-insensitive)
 * with substring fallback for common authoring naming variants.
 */
export function findAnimationClip(
  clips: readonly THREE.AnimationClip[],
  preferredName: string,
): THREE.AnimationClip | null {
  if (clips.length === 0) {
    return null;
  }
  const target = preferredName.trim().toLowerCase();
  if (!target) {
    return clips[0];
  }

  for (const clip of clips) {
    if (clip.name.toLowerCase() === target) {
      return clip;
    }
  }
  for (const clip of clips) {
    if (clip.name.toLowerCase().includes(target)) {
      return clip;
    }
  }
  return null;
}

/**
 * Releases geometries, materials, and textures owned by a loaded GLTF model.
 */
export function disposeLoadedSpeciesModel(model: LoadedSpeciesModel): void {
  if (model.disposed) {
    return;
  }
  model.disposed = true;

  const disposedMaterials = new Set<THREE.Material>();
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedTextures = new Set<THREE.Texture>();

  model.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }
    if (obj.geometry && !disposedGeometries.has(obj.geometry)) {
      disposedGeometries.add(obj.geometry);
      obj.geometry.dispose();
    }

    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of materials) {
      if (!mat || disposedMaterials.has(mat)) {
        continue;
      }
      disposedMaterials.add(mat);
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
          disposedTextures.add(value);
          value.dispose();
        }
      }
      mat.dispose();
    }
  });
}
