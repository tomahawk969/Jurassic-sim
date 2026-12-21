import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { SkinnedMesh, Vector3 } from 'three';
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { sculpt } = await server.ssrLoadModule('/src/v6/sculpt.ts');
  const { Motion, activities, slope, flat } = await server.ssrLoadModule('/src/v6/motion.ts');
  const model = sculpt(),
    g = model.geometry;
  const mesh = new SkinnedMesh(g);
  mesh.add(model.nodes.hips);
  mesh.bind(model.rig);
  console.log(g.index.count / 3, 'triangles', model.rig.bones.length, 'bones');
  const p = new Vector3();
  const attr = g.attributes;
  for (const a of Object.values(attr)) assert(a.array.every(Number.isFinite));
  for (let i = 0; i < attr.position.count; i++) {
    const normalLength = p.fromBufferAttribute(attr.normal, i).length();
    assert(
      Math.abs(normalLength - 1) < 1e-5,
      'invalid normal at vertex ' + i + ' length ' + normalLength,
    );
    assert(attr.skinIndex.getX(i) < model.rig.bones.length);
    assert(attr.skinIndex.getY(i) < model.rig.bones.length);
    assert(Math.abs(attr.skinWeight.getX(i) + attr.skinWeight.getY(i) - 1) < 1e-5);
  }
  for (const a of activities) {
    const state = new Motion(a);
    let bottom = 99,
      lowBone = '',
      maxError = 0,
      head = 99,
      tail = 99;
    for (const ground of [flat, slope]) {
      for (let j = 0; j < 40; j++) {
        state.stride = j / 40;
        state.time = j * 0.127;
        state.pose(model, ground);
        mesh.updateMatrixWorld(true);
        for (const [k, s] of [-1, 1].entries()) {
          const foot = model.nodes['foot' + s];
          maxError = Math.max(maxError, foot.getWorldPosition(p).distanceTo(state.contacts[k]));
        }
        if (ground !== flat) continue;
        for (let i = 0; i < attr.position.count; i++) {
          mesh.getVertexPosition(i, p);
          assert(Number.isFinite(p.y));
          if (p.y < bottom) {
            bottom = p.y;
            lowBone = model.rig.bones[attr.skinIndex.getX(i)].name;
          }
          if (p.x > 1.85) head = Math.min(head, p.y);
          if (p.x < -1.25) tail = Math.min(tail, p.y);
        }
      }
    }
    assert(maxError < 1e-5, a + ' foot target missed');
    assert(
      bottom >= -0.005 && bottom < 0.01,
      a + ' floor contact failed at ' + lowBone + ' y=' + bottom,
    );
    console.log(
      a,
      'min',
      bottom.toFixed(3),
      lowBone,
      'head',
      head.toFixed(3),
      'tail',
      tail.toFixed(3),
      'IK error',
      maxError.toFixed(5),
    );
  }
} finally {
  await server.close();
}
