import { createServer } from 'vite';
// Run from the repository root with node src/v6/checkRiver.mjs.
import { Box3, Vector3, Matrix4, Mesh, PerspectiveCamera } from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('public/assets/models/manifest.json', 'utf8'));
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { getAllFaunaSpecies } = await server.ssrLoadModule('/src/fauna/faunaRegistry.ts');
  const { createProceduralDinoParts } = await server.ssrLoadModule('/src/fauna/proceduralDinos.ts');
  const { FaunaRenderer } = await server.ssrLoadModule('/src/fauna/faunaRenderer.ts');
  const { createEmptyRecord } = await server.ssrLoadModule('/src/fauna/faunaSimulation.ts');
  const { getEraConfig } = await server.ssrLoadModule('/src/data/eras/eraRegistry.ts');
  const { QUALITY_PRESETS } = await server.ssrLoadModule('/src/core/quality.ts');

  for (const s of getAllFaunaSpecies().filter((s) => s.locomotion.includes('aquatic'))) {
    const p = createProceduralDinoParts(s),
      box = new Box3();
    for (const key of ['body', 'neckHead', 'tail', 'limbsA', 'limbsB']) {
      const g = p[key];
      g.computeBoundingBox();
      const posed = g.boundingBox.clone().translate(new Vector3(...(p.pivots[key] ?? [0, 0, 0])));
      box.union(posed);
      assert(g.attributes.position.array.every(Number.isFinite));
      assert(g.attributes.normal.array.every(Number.isFinite));
      if (key.startsWith('limbs')) assert(Math.abs(posed.min.y) < 0.002, s.id + ' foot contact');
      g.dispose();
    }
    assert(Math.abs(box.max.z - box.min.z - s.bodyLengthM) < 0.001, s.id + ' length');
    assert.equal(manifest[s.id].realWorldHeightM, s.bodyHeightM);
    assert.equal(manifest[s.id].enabled, false);
    const rec = Object.assign(createEmptyRecord(0), {
      active: true,
      speciesId: s.id,
      y: 0,
      state: 'wander',
      pitch: -0.1,
      heading: 0.31,
      vz: 1.8,
      scale: 0.93,
    });
    const render = new FaunaRenderer(
      { getPool: () => [rec], getPoolCapacity: () => 1 },
      getEraConfig(s.eras[0]),
      QUALITY_PRESETS.high,
    );
    const cam = new PerspectiveCamera(45, 1.5, 0.1, 120);
    cam.position.set(s.bodyLengthM * 1.42, s.bodyHeightM * 1.3, 0);
    cam.lookAt(0, s.bodyHeightM * 0.45, 0);
    cam.updateMatrixWorld();
    let hits = 0;
    // Walk down the bank and back. Test the distal triangle of each part,
    // including the animated tail and flippers, at four depths.
    for (let j = 0; j < 120; j++) {
      const dt = 1 / 30;
      rec.y = -s.bodyHeightM * Math.min(1, Math.max(0, 1.7 - Math.abs(j - 60) / 30));
      rec.stridePhase = (j / 30) % 1;
      rec.animPhase = j * 0.054;
      cam.position.y = rec.y + s.bodyHeightM * 1.3;
      cam.lookAt(0, rec.y + s.bodyHeightM * 0.45, 0);
      cam.updateMatrixWorld();
      render.update(j * dt, dt, cam, null, 0);
      if (j % 30) continue;
      render.group.updateMatrixWorld(true);
      for (const key of ['body', 'neck', 'tail', 'limbsA', 'limbsB']) {
        const part = render.group.getObjectByName('fauna-' + s.id + '-' + key);
        assert.equal(part.count, 1);
        const m = new Matrix4();
        part.getMatrixAt(0, m);
        assert(m.elements.every(Number.isFinite));
        const proxy = new Mesh(part.geometry, part.material);
        if (part.morphTexture) part.getMorphAt(0, proxy);
        const g = part.geometry,
          idx = g.index;
        let end = -Infinity,
          target;
        for (let i = 0; i < (idx?.count ?? g.attributes.position.count); i += 3) {
          const v = new Vector3();
          for (let k = i; k < i + 3; k++)
            v.add(proxy.getVertexPosition(idx ? idx.getX(k) : k, new Vector3()));
          v.divideScalar(3);
          const dist = key === 'neck' ? v.z : key === 'tail' ? -v.z : Math.abs(v.x);
          if (dist > end) {
            end = dist;
            target = v;
          }
        }
        const p = target.applyMatrix4(m).project(cam);
        const got = render.pickAnimalAtNdc(p.x, p.y, cam);
        assert.equal(got, 0, s.id + ' ' + key + ' ' + j);
        hits++;
      }
      assert.equal(render.pickAnimalAtNdc(0.95, 0.95, cam), null);
    }
    // Exercise the interpolated path used by the live scene as well as the
    // five-part snapshots. Project extremities of the actual deformed skin.
    for (const depth of [0, 1, 0.4, 0]) {
      render.captureStep();
      rec.y = -s.bodyHeightM * depth;
      render.prepareFrame(1);
      render.update(4 + hits * 0.06, 0.3, cam, 0, 0);
      render.group.updateMatrixWorld(true);
      const mesh = render.group.getObjectByName('detail-' + s.id);
      assert(mesh?.visible);
      assert.equal(render.group.getObjectByName('fauna-' + s.id + '-body').count, 0);
      const vertex = new Vector3(),
        index = mesh.geometry.index;
      const points = [];
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++)
        points.push(mesh.getVertexPosition(i, vertex).clone());
      const ends = [-Infinity, -Infinity, -Infinity, -Infinity];
      const targets = [];
      for (let i = 0; i < index.count; i += 3) {
        vertex
          .copy(points[index.getX(i)])
          .add(points[index.getX(i + 1)])
          .add(points[index.getX(i + 2)])
          .divideScalar(3);
        assert(Number.isFinite(vertex.lengthSq()));
        [vertex.x, -vertex.x, vertex.z, -vertex.z].forEach((extent, j) => {
          if (extent > ends[j]) {
            ends[j] = extent;
            targets[j] = vertex.clone();
          }
        });
      }
      for (const target of targets) {
        target.applyMatrix4(mesh.matrixWorld).project(cam);
        assert.equal(render.pickAnimalAtNdc(target.x, target.y, cam), 0, s.id + ' skin ' + depth);
        hits++;
      }
      assert.equal(render.pickAnimalAtNdc(0.95, 0.95, cam), null);
    }
    cam.position.set(0, 2, 110);
    cam.lookAt(0, 0, 0);
    render.update(8, 0.1, cam, null, 0);
    assert(!render.group.getObjectByName('detail-' + s.id).visible);
    assert.equal(render.group.getObjectByName('fauna-' + s.id + '-body').count, 1);
    console.log(s.id, hits, 'pick checks OK');
    render.dispose();
  }
} finally {
  await server.close();
}
