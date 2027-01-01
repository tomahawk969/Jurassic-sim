import * as THREE from 'three';
import { reach, type GaitBlend } from './gait';

// Each instanced pair has independent left/right weights, including shadows.
export function prepareLegs(geo: THREE.BufferGeometry, hip: number, pair: boolean, fore: boolean) {
  const p = geo.getAttribute('position');
  const targets: THREE.BufferAttribute[] = [];
  for (let side = 0; side < (pair ? 2 : 1); side++) {
    const travel = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
    const lift = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
    for (let i = 0; i < p.count; i++) {
      if (pair && p.getX(i) > 0 !== Boolean(side)) continue;
      const f = -p.getY(i) / hip;
      travel.setZ(i, THREE.MathUtils.smoothstep(f, 0.02, 0.84));
      lift.setY(i, hip * 0.12 * THREE.MathUtils.smoothstep(f, 0.1, 0.79));
      const flex =
        Math.exp(-(((f - 0.41) / 0.18) ** 2)) - 0.52 * Math.exp(-(((f - 0.69) / 0.12) ** 2));
      lift.setZ(i, hip * 0.09 * flex * (fore ? -1 : 1));
    }
    targets.push(travel, lift);
  }
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = targets;
}

export function poseLegs(
  mesh: THREE.InstancedMesh,
  slot: number,
  phase: number,
  stride: number,
  biped: boolean,
  front: boolean,
  gait: GaitBlend,
  turnTravel = 0,
) {
  const map = mesh.morphTexture!;
  const data = map.image.data as Float32Array;
  const duty = gait.duty(biped);
  let k = slot * map.image.width;
  data[k++] = 1;
  for (let side = 0; side < (biped ? 1 : 2); side++) {
    const t = gait.phase(phase, biped, front, side);
    // The instanced rigs face +Z. Negative X is the outside of a
    // positive turn, so the two feet can even step in opposite directions.
    const outside = biped ? (front ? 1 : -1) : (side === 0 ? 1 : -1);
    data[k++] = (stride + outside * turnTravel) * gait.weight * reach(t, duty);
    data[k++] = gait.lift(t, duty);
  }
}

/**
 * Adds a symmetric stroke and span correction for paired
 * aquatic flippers (`limbsA` = front pair, `limbsB` = rear pair) without
 * applying terrestrial foot-plant deformation.
 */
export function prepareFlippers(geo: THREE.BufferGeometry): void {
  const p = geo.getAttribute('position');
  const fold = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
  const flap = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
  for (let i = 0; i < p.count; i += 1) {
    const absX = Math.abs(p.getX(i));
    const span = Math.max(0, absX - 0.16);
    // Project the span onto the lateral axis during a power stroke.
    // A fixed shoulder and inward-travelling tip keep the blade from stretching.
    const reach = Math.max(0, absX - 0.26);
    fold.setX(i, -Math.sign(p.getX(i)) * reach * 0.164);
    flap.setY(i, reach * 0.568);
    flap.setZ(i, -span * 0.12);
  }
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = [flap, fold];
}

/**
 * Writes the symmetric hydrofoil stroke weight for an aquatic flipper pair slot.
 */
export function poseFlippers(mesh: THREE.InstancedMesh, slot: number, strokeWeight: number): void {
  const map = mesh.morphTexture;
  if (!map) {
    return;
  }
  const data = map.image.data as Float32Array;
  const k = slot * map.image.width;
  data[k] = 1;
  data[k + 1] = strokeWeight;
  data[k + 2] = strokeWeight * strokeWeight;
}
