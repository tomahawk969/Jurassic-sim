import { Group, SkinnedMesh, type MeshStandardMaterial } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { Motion, type Rig } from './motion';
import { activity, poseSpecies } from './locomotion';
import { dinosaur } from './species';
import { damp } from '../fauna/gait';
import { skinLighting, skinMaterial, skinned } from './material';

interface Instance {
  mesh: SkinnedMesh;
  rig: Rig;
  motion: Motion;
  pitch: number;
  serial: number;
  slot: number;
}

// Share geometry and maps across the herd, but never the skeleton. Keep a
// pool per species sized to the peak number seen at close range in this era.
export class Closeups {
  private wet?: MeshStandardMaterial;
  private material?: MeshStandardMaterial;
  private readonly templates = new Map<string, SkinnedMesh>();
  private readonly pool = new Map<string, Instance[]>();
  constructor(private readonly parent: Group) {}
  visibleMesh(slot: number) {
    for (const instances of this.pool.values())
      for (const item of instances) if (item.slot === slot && item.mesh.visible) return item.mesh;
    return undefined;
  }
  begin() {
    for (const instances of this.pool.values())
      for (const item of instances) item.mesh.visible = false;
  }
  private create(spec: FaunaSpeciesConfig) {
    let source = this.templates.get(spec.id);
    if (!source) {
      this.material ??= skinMaterial();
      const water = spec.locomotion === 'aquatic' || spec.locomotion === 'semiaquatic';
      if (water && !this.wet) {
        this.wet = this.material.clone();
        skinLighting(this.wet);
        this.wet.roughness = 0.72;
        this.wet.normalScale.setScalar(0.68);
      }
      source = skinned(dinosaur(spec), true, water ? this.wet : this.material);
      this.templates.set(spec.id, source);
    }
    const mesh = clone(source) as SkinnedMesh;
    mesh.name = 'detail-' + spec.id;
    const nodes = Object.fromEntries(mesh.skeleton.bones.map((b) => [b.name, b]));
    this.parent.add(mesh);
    return {
      mesh,
      rig: { nodes, rig: mesh.skeleton },
      motion: new Motion(),
      pitch: 0,
      serial: -1,
      slot: -1,
    };
  }
  draw(
    spec: FaunaSpeciesConfig,
    a: FaunaRecord,
    scale: number,
    dt: number,
    shadow: boolean,
    swim: number,
  ) {
    let instances = this.pool.get(spec.id);
    if (!instances) this.pool.set(spec.id, (instances = []));
    let item =
      instances.find((i) => i.slot === a.id && !i.mesh.visible) ??
      instances.find((i) => !i.mesh.visible);
    if (!item) instances.push((item = this.create(spec)));
    const action = activity(a, spec);
    if (item.serial !== a.mind.serial || item.slot !== a.id) {
      item.motion = new Motion(action);
      item.motion.time = a.animPhase;
      item.pitch = a.pitch;
      item.serial = a.mind.serial;
      item.slot = a.id;
    }
    const { mesh, rig, motion } = item;
    mesh.visible = true;
    mesh.castShadow = mesh.receiveShadow = shadow;
    mesh.position.set(a.x, a.y, a.z);
    item.pitch = damp(item.pitch, a.pitch, dt, 11);
    // Grounded animals lean through their ribcage and hips. Rolling the
    // whole skeleton here would tip a planted foot through the floor.
    const roll = spec.locomotion === 'flying' ? a.bank : a.bank * swim;
    mesh.rotation.set(item.pitch, a.heading, roll, 'YXZ');
    mesh.rotateY(-Math.PI / 2);
    mesh.scale.setScalar(scale);
    motion.step(dt, action, spec, a, swim);
    motion.stride = a.stridePhase;
    poseSpecies(spec, rig, motion, a, swim);
  }
  dispose() {
    for (const instances of this.pool.values())
      for (const item of instances) {
        this.parent.remove(item.mesh);
        item.mesh.skeleton.dispose();
      }
    for (const source of this.templates.values()) {
      source.skeleton.dispose();
      source.geometry.dispose();
    }
    this.material?.map?.dispose();
    this.material?.normalMap?.dispose();
    this.material?.roughnessMap?.dispose();
    this.material?.dispose();
    this.wet?.dispose();
    this.pool.clear();
    this.templates.clear();
  }
}
