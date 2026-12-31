// Run with node src/v6/checkFaces.mjs. Check the visible model, including swimmers and flyer.
import assert from 'node:assert/strict';
import { SkinnedMesh, Vector3 } from 'three';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { getAllFaunaSpecies } = await server.ssrLoadModule('/src/fauna/faunaRegistry.ts');
  const { dinosaur } = await server.ssrLoadModule('/src/v6/species.ts');
  const { Motion, activities } = await server.ssrLoadModule('/src/v6/motion.ts');
  const { poseSpecies } = await server.ssrLoadModule('/src/v6/locomotion.ts');
  const pos = new Vector3();
  for (const spec of getAllFaunaSpecies()) {
    const model = dinosaur(spec);
    const mesh = new SkinnedMesh(model.geometry);
    mesh.add(model.nodes.hips);
    mesh.bind(model.rig);
    const { position, skinIndex, skinWeight } = model.geometry.attributes;
    const names = model.rig.bones.map((bone) => bone.name);
    const cheeks = [];
    const eyes = new Set();
    // UV boundaries use duplicate vertices. Each edge of the cheek must
    // match a rigid vertex on the skull or jaw with exactly the same bind.
    const key = (i, bone) => [bone, position.getX(i), position.getY(i), position.getZ(i)].join('/');
    const rigid = new Set();
    const edges = [];
    for (let i = 0; i < position.count; i++) {
      const a = names[skinIndex.getX(i)];
      const b = names[skinIndex.getY(i)];
      const w = skinWeight.getY(i);
      assert(a && b && w >= 0 && w <= 1 && Math.abs(skinWeight.getX(i) + w - 1) < 1e-5, spec.id);
      if (a === 'eye1' || a === 'eye-1') eyes.add(a);
      if (a === b && (a === 'head' || a === 'jaw')) rigid.add(key(i, a));
      if (a === 'head' && b === 'jaw') {
        if (w === 0 || w === 1) edges.push(key(i, w === 1 ? b : a));
        else cheeks.push(i);
      }
    }
    assert.equal(eyes.size, 2, spec.id);
    if (spec.id !== 'pterosaur') {
      assert(cheeks.length && edges.length, spec.id);
      assert(
        edges.every((k) => rigid.has(k)),
        spec.id + ' cheek seam',
      );
    }
    for (const action of activities) {
      const motion = new Motion(action);
      for (const phase of [0.1, 0.55, 0.9]) {
        motion.stride = phase;
        motion.time = phase * 4;
        poseSpecies(spec, model, motion);
        mesh.updateMatrixWorld(true);
        assert(model.rig.boneMatrices.every(Number.isFinite), spec.id + ' ' + action);
        for (const i of cheeks) {
          mesh.getVertexPosition(i, pos);
          assert(Number.isFinite(pos.lengthSq()), spec.id + ' ' + action);
        }
      }
    }
    console.log(spec.id, cheeks.length, 'blended cheek vertices, eyes and poses OK');
    model.geometry.dispose();
    model.rig.dispose();
    mesh.material.dispose();
  }
} finally {
  await server.close();
}
