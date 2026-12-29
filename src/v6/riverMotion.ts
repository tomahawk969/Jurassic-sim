import {
  BufferAttribute,
  Matrix4,
  Mesh,
  Ray,
  Sphere,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
} from 'three';

// A travelling wave, decomposed into two static shapes in quadrature.
// Use the local tail pivot as the node, so the root stays inside the pelvis.
export function prepareScull(geometry: BufferGeometry, amplitude: number) {
  const positions = geometry.getAttribute('position');
  const sine = new BufferAttribute(new Float32Array(positions.count * 3), 3);
  const cosine = new BufferAttribute(new Float32Array(positions.count * 3), 3);
  geometry.computeBoundingBox();
  const length = Math.max(0.001, -geometry.boundingBox!.min.z);
  for (let i = 0; i < positions.count; i++) {
    const t = Math.max(0, -positions.getZ(i) / length);
    const offset = amplitude * length * t * t;
    sine.setX(i, -offset * Math.cos(t * 2.45));
    cosine.setX(i, offset * Math.sin(t * 2.45));
  }
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [sine, cosine];
  geometry.boundingBox = null;
  geometry.boundingSphere = null;
}

export function poseScull(mesh: InstancedMesh, slot: number, phase: number, power: number) {
  const map = mesh.morphTexture!;
  const weights = map.image.data as Float32Array;
  const base = slot * map.image.width;
  weights[base] = 1;
  weights[base + 1] = power * Math.sin(phase);
  weights[base + 2] = power * Math.cos(phase);
}

// Pick the five posed parts, including the current flipper and tail morphs.
// InstancedMesh.raycast alone does not apply per-instance morph weights.
export class RiverPicker {
  private readonly proxies = new WeakMap<InstancedMesh, Mesh>();
  private readonly local = new Ray();
  private readonly sphere = new Sphere();
  private readonly transform = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly hit = new Vector3();

  distanceSquared(ray: Ray, slot: number, parts: InstancedMesh[]) {
    let best = Infinity;
    for (const part of parts) {
      if (slot >= part.count) continue;
      const g = part.geometry;
      let proxy = this.proxies.get(part);
      if (!proxy) {
        proxy = new Mesh(g, part.material);
        this.proxies.set(part, proxy);
        // Morph weights may be negative. Enclose either sign around the bind pose.
        const p = g.attributes.position;
        const targets = g.morphAttributes.position ?? [];
        g.computeBoundingSphere();
        const bounds = g.boundingSphere!;
        for (let i = 0; i < p.count; i++) {
          let r = this.a.fromBufferAttribute(p, i).distanceTo(bounds.center);
          for (const attr of targets) r += this.b.fromBufferAttribute(attr, i).length();
          bounds.radius = Math.max(bounds.radius, r);
        }
      }
      part.getMatrixAt(slot, this.transform);
      this.transform.premultiply(part.matrixWorld);
      this.sphere.copy(g.boundingSphere!).applyMatrix4(this.transform);
      if (!ray.intersectsSphere(this.sphere)) continue;
      if (part.morphTexture) part.getMorphAt(slot, proxy);
      this.local.copy(ray).applyMatrix4(this.inverse.copy(this.transform).invert());
      const index = g.index;
      const count = index?.count ?? g.attributes.position.count;
      for (let i = 0; i < count; i += 3) {
        proxy.getVertexPosition(index ? index.getX(i) : i, this.a);
        proxy.getVertexPosition(index ? index.getX(i + 1) : i + 1, this.b);
        proxy.getVertexPosition(index ? index.getX(i + 2) : i + 2, this.c);
        if (this.local.intersectTriangle(this.a, this.b, this.c, false, this.hit)) {
          best = Math.min(
            best,
            this.hit.applyMatrix4(this.transform).distanceToSquared(ray.origin),
          );
        }
      }
    }
    return best;
  }
}

// Two offset arcs travel down the neck. All skull vertices share the
// displacement at the nape so the jaw, eyes and muzzle stay rigid.
export function prepareNeck(geometry: BufferGeometry) {
  const p = geometry.getAttribute('position');
  const arc = new BufferAttribute(new Float32Array(3 * p.count), 3);
  const counter = new BufferAttribute(new Float32Array(3 * p.count), 3);
  for (let i = 0; i < p.count; i++) {
    const t = Math.min(1, Math.max(0, p.getZ(i) / 0.805));
    const u = t * t * (3 - 2 * t);
    arc.setX(i, 0.064 * Math.sin(2 * Math.PI * u));
    counter.setX(i, 0.082 * Math.sin(Math.PI * u));
    counter.setY(i, 0.033 * u);
  }
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [arc, counter];
  geometry.boundingBox = null;
  geometry.boundingSphere = null;
}
export function poseNeck(mesh: InstancedMesh, slot: number, front: number, rear: number) {
  const map = mesh.morphTexture!;
  const data = map.image.data as Float32Array;
  const k = map.image.width * slot;
  data[k] = 1;
  data[k + 1] = front;
  data[k + 2] = rear;
}
