import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { FieldStudy } = await server.ssrLoadModule('/src/world/fieldStudy.ts');
  for (const era of ['jurassic', 'triassic', 'cretaceous']) {
    const study = new FieldStudy(era);
    const { fauna, flora } = study;
    const living = () => fauna.getPool().filter((r) => r.active && r.state !== 'die');
    const initial = living().length;
    for (const mode of ['dry', 'rain', 'auto', 'auto']) {
      study.setClimate(mode);
      for (let i = 0; i < 2400; i++) {
        study.tick();
        if (i % 40 === 0) {
          const stats = fauna.getStats();
          assert.equal(living().length, initial + stats.births + stats.migrations - stats.deaths);
          for (const a of living()) {
            assert([a.x, a.y, a.z].every(Number.isFinite));
            assert(
              [a.health, a.energy, a.hunger, a.thirst, a.mind.stress].every(
                (n) => n >= 0 && n <= 1,
              ),
            );
          }
        }
      }
      if (mode !== 'auto') assert.equal(study.offset, mode === 'dry' ? -0.52 : 0.55);
      const s = fauna.getStats();
      assert.equal(
        Object.values(fauna.mortality).reduce((a, b) => a + b, 0),
        s.deaths,
      );
      console.log(
        era,
        mode,
        study.time,
        flora.getLivingCount(),
        JSON.stringify({ ...s, causes: fauna.mortality }),
      );
    }
    const stats = fauna.getStats();
    assert(stats.drinksCompleted > 0 && stats.grazesCompleted > 0 && flora.getLivingCount() > 0);
    assert(fauna.events.length <= 32);
    study.dispose();
  }
} finally {
  await server.close();
}
