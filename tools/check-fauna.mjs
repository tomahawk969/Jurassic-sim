import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { AnimationMixer, Box3, Mesh, MeshBasicMaterial, Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Use Vite's TypeScript and JSON loaders so these checks exercise the app's actual generators.
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { getAllFaunaSpecies } = await server.ssrLoadModule('/src/fauna/faunaRegistry.ts');
  const { createProceduralDinoParts } = await server.ssrLoadModule('/src/fauna/proceduralDinos.ts');
  const { clearance, reach, contactFraction } = await server.ssrLoadModule('/src/fauna/gait.ts');
  for (const biped of [true, false]) {
    for (const running of [true, false]) {
      const duty = contactFraction(biped, running);
      for (let i = 0; i < 120; i++) {
        const phase = i / 120;
        const lift = clearance(phase, duty);
        if (phase < duty) {
          assert.equal(lift, 0);
          assert(Math.abs(phase + reach(phase, duty) - duty / 2) < 1e-6);
        }
        assert(lift === 0 || clearance((phase + 0.5) % 1, duty) === 0);
      }
      assert(Math.abs(reach(1, duty) - reach(0, duty)) < 1e-6);
    }
  }
  const manifest = JSON.parse(readFileSync('public/assets/models/manifest.json', 'utf8'));
  const material = new MeshBasicMaterial();
  for (const species of getAllFaunaSpecies()) {
    const rig = createProceduralDinoParts(species);
    const group = new Group();
    for (const key of ['body', 'neckHead', 'tail', 'limbsA', 'limbsB']) {
      const geometry = rig[key];
      const mesh = new Mesh(geometry, material);
      if (key !== 'body') mesh.position.fromArray(rig.pivots[key]);
      group.add(mesh);
      for (const attr of ['position', 'normal', 'color']) {
        const a = geometry.attributes[attr];
        assert(a.count && a.array.every(Number.isFinite), species.id + ' ' + key + ' ' + attr);
      }
      assert(geometry.index.array.every((i) => i < geometry.attributes.position.count));
    }
    if (species.locomotion !== 'flying') {
      const min = new Box3().setFromObject(group, true).min.y;
      assert(Math.abs(min) < 0.01, species.id + ' foot height ' + min);
    }
    const entry = manifest[species.id];
    // Continue checking the three optional legacy exports, even when the
    // native V6 skins are selected in the factory manifest.
    const bundled = ['allosaurus', 'stegosaurus', 'brachiosaurus'].includes(species.id);
    if (entry.enabled || bundled) {
      const data = Uint8Array.from(readFileSync('public/' + entry.path));
      const { scene, animations } = await new GLTFLoader().parseAsync(data.buffer, '');
      const mixer = new AnimationMixer(scene);
      for (const name of Object.values(entry.animations)) {
        const clip = animations.find((a) => a.name === name);
        assert(clip && clip.validate(), species.id + ' ' + name);
        if (name === 'Walk' || name === 'Run') {
          const moving = clip.tracks.filter((t) => t.name.endsWith('Skin.morphTargetInfluences'));
          assert.equal(moving.length, species.locomotion === 'biped' ? 2 : 4);
          for (const t of moving) {
            assert(t.values.some((v, i) => i % 2 === 1 && v > 0.85));
            assert(Math.abs(t.values[0] - t.values[t.values.length - 2]) < 1e-5);
          }
        }
        const action = mixer.clipAction(clip);
        action.reset().play();
        for (let i = 0; i < 24; i++) {
          mixer.update(clip.duration / 24);
          const bounds = new Box3().setFromObject(scene, true);
          assert(
            Number.isFinite(bounds.max.y) && bounds.min.y > -0.01 && bounds.min.y < 0.03,
            species.id + ' ' + name + ' ' + bounds.min.y,
          );
        }
        action.stop();
      }
    }
    console.log(species.id, entry.enabled || bundled ? 'rig + GLB OK' : 'rig OK');
  }
} finally {
  await server.close();
}
