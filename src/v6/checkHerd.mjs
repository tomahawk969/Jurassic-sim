// Run from the project root with node src/v6/checkHerd.mjs.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { PerspectiveCamera } from 'three';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { FaunaRenderer } = await server.ssrLoadModule('/src/fauna/faunaRenderer.ts');
  const { createEmptyRecord } = await server.ssrLoadModule('/src/fauna/faunaSimulation.ts');
  const { getEraConfig } = await server.ssrLoadModule('/src/data/eras/eraRegistry.ts');
  const { QUALITY_PRESETS } = await server.ssrLoadModule('/src/core/quality.ts');
  const pool = Array.from({ length: 20 }, (_, i) =>
    Object.assign(createEmptyRecord(i), {
      speciesId: 'triceratops',
      active: true,
      vz: 1,
      z: -i * 0.31,
      stridePhase: i / 20,
    }),
  );
  const renderer = new FaunaRenderer(
    { getPool: () => pool, getPoolCapacity: () => pool.length },
    getEraConfig('cretaceous'),
    QUALITY_PRESETS.low,
  );
  const cam = new PerspectiveCamera(45, 1, 0.1, 500);
  cam.position.set(0, 2, 12);
  let frame = 0;
  for (const [quality, expected] of [
    ['low', 2],
    ['low', 3],
    ['medium', 7],
    ['high', 16],
    ['low', 3],
  ]) {
    renderer.applyQuality(QUALITY_PRESETS[quality]);
    renderer.update(frame++ / 60, 1 / 60, cam, 19);
    const scene = renderer.group.children;
    const detailed = scene.filter((o) => o.isSkinnedMesh && o.visible);
    const batches = scene.filter((o) => o.isInstancedMesh && o.visible && o.count > 0);
    assert.equal(detailed.length, expected);
    assert.equal(batches.length, 5);
    assert(batches.every((o) => o.count === pool.length - expected));
    assert(detailed.some((o) => Math.abs(o.position.z - pool[19].z) < 1e-5));
    const m = detailed[0].material;
    assert(detailed.every((o) => o.material === m && o.geometry === detailed[0].geometry));
    const rough = m.roughnessMap.image;
    assert.equal(rough.width, m.normalMap.image.width);
    assert.equal(rough.width, m.map.image.width);
    const values = new Set();
    for (let i = 1; i < rough.data.length; i += 4) values.add(rough.data[i]);
    assert(values.has(143) && values.has(224));
    console.log(quality, expected, 'skinned + 5 instanced parts, shared maps', rough.width);
  }
  renderer.dispose();
} finally {
  await server.close();
}
