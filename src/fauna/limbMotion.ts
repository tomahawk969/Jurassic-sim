import * as THREE from 'three';
import { reach, clearance, contactFraction } from './gait';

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
  running: boolean,
) {
  const map = mesh.morphTexture!;
  const data = map.image.data as Float32Array;
  const duty = contactFraction(biped, running);
  let k = slot * map.image.width;
  data[k++] = 1;
  for (let side = 0; side < (biped ? 1 : 2); side++) {
    const offset = biped
      ? front
        ? 0.5
        : 0
      : (1 - side) * 0.5 + (front ? (running ? 0.52 : 0.76) : 0);
    const t = (phase + offset) % 1;
    data[k++] = stride * reach(t, duty);
    data[k++] = stride > 0 ? clearance(t, duty) * (running ? 1.25 : 1) : 0;
  }
}
