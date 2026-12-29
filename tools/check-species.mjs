import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Vector3, SkinnedMesh } from 'three';
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { getAllFaunaSpecies } = await server.ssrLoadModule('/src/fauna/faunaRegistry.ts');
  const { dinosaur } = await server.ssrLoadModule('/src/v6/species.ts');
  const { Motion, activities } = await server.ssrLoadModule('/src/v6/motion.ts');
  const { poseSpecies } = await server.ssrLoadModule('/src/v6/locomotion.ts');
  const v = new Vector3();
  for (const spec of getAllFaunaSpecies().filter(
    (s) => s.isDinosaur && s.locomotion !== 'semiaquatic' && s.locomotion !== 'aquatic',
  )) {
    const model = dinosaur(spec);
    const g = model.geometry,
      attr = g.attributes;
    const mesh = new SkinnedMesh(g);
    mesh.add(model.nodes.hips);
    mesh.bind(model.rig);
    assert(g.index.array.every((i) => i < attr.position.count));
    for (const a of Object.values(attr)) assert(a.array.every(Number.isFinite));
    for (let i = 0; i < attr.position.count; i++) {
      assert(
        attr.skinIndex.getX(i) < model.rig.bones.length &&
          attr.skinIndex.getY(i) < model.rig.bones.length,
      );
      assert(Math.abs(attr.skinWeight.getX(i) + attr.skinWeight.getY(i) - 1) < 1e-5);
    }
    const report = [];
    for (const action of activities) {
      const motion = new Motion(action);
      let min = Infinity,
        lowest = '',
        high = -Infinity,
        face = Infinity;
      const jaw = model.rig.bones.indexOf(model.nodes.jaw);
      for (let j = 0; j < 16; j++) {
        motion.time = j * 0.371;
        motion.stride = j / 16;
        poseSpecies(spec, model, motion);
        mesh.updateMatrixWorld(true);
        let bottom = Infinity;
        for (let i = 0; i < attr.position.count; i++) {
          mesh.getVertexPosition(i, v);
          bottom = Math.min(bottom, v.y);
          if (v.y < min) {
            min = v.y;
            lowest = model.rig.bones[attr.skinIndex.getX(i)].name;
          }
          if (attr.skinIndex.getX(i) === jaw) face = Math.min(face, v.y);
        }
        high = Math.max(high, bottom);
      }
      assert(
        min >= -0.004 && high < 0.01,
        spec.id + ' ' + action + ' floor ' + min + ' at ' + lowest,
      );
      assert(Number.isFinite(face) && face > 0, spec.id + ' ' + action + ' jaw ' + face);
      if (action === 'drink')
        assert(face < 0.092 * spec.bodyHeightM, spec.id + ' cannot reach water');
      report.push(action);
    }
    console.log(spec.id, g.index.count / 3, 'triangles, ground contact OK for', report.join(', '));
  }
} finally {
  await server.close();
}
