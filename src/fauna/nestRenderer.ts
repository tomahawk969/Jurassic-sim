import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Group, Mesh, MeshStandardMaterial, SphereGeometry, TorusGeometry } from 'three';
import type { Nest } from './nests';

// Pool shared geometry and materials across breeding seasons.
export class NestRenderer {
  private readonly twig = this.buildRim();
  private buildRim() {
    const parts: import('three').BufferGeometry[] = [
      new TorusGeometry(0.72, 0.25, 7, 22).rotateX(Math.PI / 2).translate(0, 0.12, 0),
    ];
    for (let i = 0; i < 14; i++) {
      const theta = (i * Math.PI) / 7;
      const twig = new SphereGeometry(1, 8, 5)
        .scale(0.43, 0.041, 0.064)
        .rotateZ(0.13 * Math.sin(i * 2))
        .rotateY(theta + 0.28 * Math.sin(i * 4))
        .translate(0.73 * Math.sin(theta), 0.33 + 0.036 * Math.sin(i * 8), 0.73 * Math.cos(theta));
      parts.push(twig);
    }
    const geometry = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    return geometry;
  }
  private readonly oval = new SphereGeometry(1, 14, 10);
  private readonly wood = new MeshStandardMaterial({ color: 0x80502d, roughness: 1 });
  private readonly shell = new MeshStandardMaterial({ color: 0xe5d9b0, roughness: 0.72 });
  private readonly pool: Group[] = [];
  constructor(private readonly group: Group) {}
  private create() {
    const root = new Group();
    root.name = 'nest';
    const rim = new Mesh(this.twig, this.wood);
    const bed = new Mesh(this.oval, this.wood);
    bed.scale.set(0.92, 0.17, 0.92);
    const egg = new Mesh(this.oval, this.shell);
    egg.position.y = 0.41;
    egg.scale.set(0.238, 0.329, 0.238);
    egg.rotation.z = 0.38;
    root.add(rim, bed, egg);
    root.children.forEach((c) => (c.receiveShadow = true));
    this.group.add(root);
    return root;
  }
  update(nests: readonly Nest[]) {
    this.pool.forEach((item) => (item.visible = false));
    nests.forEach((n, i) => {
      const mesh = (this.pool[i] ??= this.create());
      mesh.visible = true;
      mesh.position.set(n.x, n.y + 0.025, n.z);
      mesh.scale.setScalar(n.radius);
      mesh.rotation.y = n.first;
    });
  }
  dispose() {
    for (const item of this.pool) item.removeFromParent();
    this.pool.length = 0;
    for (const resource of [this.twig, this.oval, this.wood, this.shell]) resource.dispose();
  }
}
