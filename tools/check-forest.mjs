import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { getAllFloraSpecies } = await server.ssrLoadModule('/src/flora/speciesRegistry.ts');
  const { createSpeciesGeometries } = await server.ssrLoadModule('/src/flora/plantGeometries.ts');
  const { getEraConfig } = await server.ssrLoadModule('/src/data/eras/eraRegistry.ts');
  const { QUALITY_PRESETS } = await server.ssrLoadModule('/src/core/quality.ts');
  const { TerrainSystem } = await server.ssrLoadModule('/src/world/terrain.ts');
  const { createSurfaceTile } = await server.ssrLoadModule('/src/world/surface.ts');
  const { SeededRandom } = await server.ssrLoadModule('/src/core/seededRandom.ts');

  const plants = getAllFloraSpecies();
  assert.equal(plants.length, 10);
  for (const plant of plants) {
    const { near, far } = createSpeciesGeometries(plant);
    assert(near.index.count > far.index.count, plant.id);
    for (const mesh of [near, far]) {
      const size = mesh.attributes.position.count;
      assert(mesh.index.array.every(i => i < size));
      assert.equal(mesh.index.count % 3, 0);
      for (const key of ['position', 'normal', 'color', 'uv', 'aWindWeight', 'aFoliageMask']) {
        const attribute = mesh.getAttribute(key);
        assert.equal(attribute.count, size, plant.id + ' ' + key);
        assert(attribute.array.every(Number.isFinite));
      }
      assert(mesh.attributes.uv.array.every(v => v >= 0 && v <= 1));
      assert.equal(mesh.boundingBox.min.y, 0);
      assert.equal(mesh.boundingBox.max.y, 1);
      mesh.dispose();
    }
  }
  console.log('Verified 10 plant species at both levels of detail.');

  const tile = seed => {
    const texture = createSurfaceTile(new SeededRandom(seed));
    const data = texture.image.data;
    texture.dispose();
    return data;
  };
  assert.deepEqual(tile('forest'), tile('forest'));
  assert.notDeepEqual(tile('forest'), tile('silt'));

  for (const id of ['triassic', 'jurassic', 'cretaceous']) {
    const world = new TerrainSystem('test', QUALITY_PRESETS.low, getEraConfig(id));
    const heights = () => [-165, -22, 0, 42, 198].map(x => world.getHeightAt(x, x * .57));
    const baseline = heights();
    world.setWaterLevelOffset(.36);
    assert.equal(world.getEffectiveWaterLevel(), world.waterLevel + .36);
    for (const quality of ['low', 'medium', 'high', 'low']) {
      world.applyQuality(QUALITY_PRESETS[quality]);
      assert.deepEqual(heights(), baseline);
      const stones = world.group.getObjectByName('Scree');
      assert(stones.count > 0 && stones.instanceMatrix.array.every(Number.isFinite));
      const chunks = world.group.children.filter(child => child.name.startsWith('TerrainChunk_'));
      assert.equal(chunks.length, 16);
      // Sample both world edges and a shared chunk boundary at every resolution.
      for (const corner of [-250, 0, 250]) {
        const site = world.sampleSurface(corner, corner);
        assert(Number.isFinite(site.h));
        assert(site.moisture >= 0 && site.moisture <= 1);
        assert(Math.abs(site.h - world.getHeightAt(corner, corner)) < 1e-4);
      }
      assert.equal(world.group.children.length, 17);
      for (const chunk of chunks) {
        const { aDamp, position } = chunk.geometry.attributes;
        assert.equal(aDamp.count, position.count);
        assert(aDamp.array.every(v => v >= 0 && v <= 1));
      }
    }
    world.dispose();
    assert.equal(world.group.children.length, 0);
    console.log(id, 'terrain, water offset, quality changes and cleanup passed.');
  }
} finally {
  await server.close();
}
