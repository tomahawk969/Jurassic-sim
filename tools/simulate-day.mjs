import { createServer } from 'vite';

/**
 * Headless 24-Hour Dinosaur Day-in-the-Life Simulator.
 * Runs a full 24-hour simulated day (00:00 -> 24:00, 600 sim seconds)
 * with realistic dawn/day/dusk/night lighting + an afternoon tropical rainstorm,
 * then prints:
 *  1) Ecosystem-wide 24h purposeful vs idle activity ratios & totals
 *  2) Hour-by-hour activity breakdown (00:00 .. 23:00)
 *  3) Concrete timestamped daily diaries for tracked individual dinosaurs
 */

const eraArg = process.argv.find((a) => a.startsWith('--era='))?.split('=')[1] ?? 'jurassic';
const dryMode = process.argv.includes('--dry');
const seed = process.argv.find((a) => a.startsWith('--seed='))?.split('=')[1] ?? 'jurassic-valley-001';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});

function formatHour(hourFloat) {
  const totalMin = Math.floor(hourFloat * 60) % (24 * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

try {
  const { QUALITY_PRESETS } = await server.ssrLoadModule('/src/core/quality.ts');
  const { SimulationClock } = await server.ssrLoadModule('/src/core/time.ts');
  const { getEraConfig } = await server.ssrLoadModule('/src/data/eras/eraRegistry.ts');
  const { TerrainSystem } = await server.ssrLoadModule('/src/world/terrain.ts');
  const { FloraSimulation } = await server.ssrLoadModule('/src/flora/floraSimulation.ts');
  const { FaunaSimulation } = await server.ssrLoadModule('/src/fauna/faunaSimulation.ts');
  const { activityKey } = await server.ssrLoadModule('/src/fauna/ecology.ts');

  const era = getEraConfig(eraArg);
  const quality = QUALITY_PRESETS.medium;
  const terrain = new TerrainSystem(seed, quality, era);
  if (dryMode) {
    terrain.setWaterLevelOffset(-0.42);
  }
  const flora = new FloraSimulation(terrain, era, seed, quality);
  const fauna = new FaunaSimulation(terrain, flora, era, seed, quality);

  // Pick 4 representative focal individuals to log a full 24-hour personal diary.
  const focalSpecies =
    eraArg === 'triassic'
      ? ['plateosaurus', 'coelophysis', 'herrerasaurus', 'postosuchus']
      : eraArg === 'cretaceous'
        ? ['triceratops', 'edmontosaurus', 'tyrannosaurus', 'ankylosaurus']
        : ['brachiosaurus', 'stegosaurus', 'allosaurus', 'pterosaur'];

  const focalAnimals = [];
  for (const sp of focalSpecies) {
    const rec = fauna.getPool().find((r) => r.active && r.speciesId === sp && r.ageStage === 'adult')
      ?? fauna.getPool().find((r) => r.active && r.speciesId === sp);
    if (rec) {
      focalAnimals.push({
        id: rec.id,
        gen: rec.generation,
        speciesId: rec.speciesId,
        herdId: rec.herdId,
        lastKey: '',
        log: [],
        distanceM: 0,
        prevX: rec.x,
        prevZ: rec.z,
      });
    }
  }

  const daySeconds = SimulationClock.DAY_DURATION_SECONDS; // 600s = 24h
  const dt = 0.5;
  const steps = Math.round(daySeconds / dt);
  const waterLevel = terrain.getEffectiveWaterLevel();

  const hourlyCounts = Array.from({ length: 24 }, () => ({}));
  let totalSamples = 0;
  let purposefulSamples = 0;

  for (let step = 0; step < steps; step += 1) {
    const progress = step / steps;
    const hour = progress * 24;
    const hourBucket = Math.min(23, Math.floor(hour));

    const dayPhase =
      hour < 5.2 || hour >= 19.2
        ? 'night'
        : hour < 7.5
          ? 'dawn'
          : hour < 17.0
            ? 'day'
            : 'dusk';

    const sunlightLevel =
      dayPhase === 'night'
        ? 0.06
        : Math.max(0.18, Math.sin(((hour - 5.2) / 14.0) * Math.PI));

    // Realistic afternoon tropical rainstorm between 14:00 and 15:30 (unless dry mode)
    const rainIntensity = !dryMode && hour >= 14.0 && hour <= 15.5 ? 0.78 : 0.0;
    const shadeSeekingBias = hour >= 11.2 && hour <= 13.8 ? (dryMode ? 0.85 : 0.62) : 0.2;
    const thirstRateMultiplier = dryMode ? 1.38 : 1.0;

    flora.step(dt, {
      seasonMoistureMultiplier: dryMode ? 0.65 : 1.15,
      seasonGrowthMultiplier: dryMode ? 0.78 : 1.1,
      seasonFoliageDryness: dryMode ? 0.75 : 0.12,
      rainIntensity,
      sunlightLevel,
      windDirectionX: 0.8,
      windDirectionZ: 0.6,
      windStrength: rainIntensity > 0.4 ? 1.3 : 0.45,
      waterLevel,
    });

    fauna.step(dt, {
      dayPhase,
      sunlightLevel,
      fogMultiplier: rainIntensity > 0.4 ? 1.45 : 1.0,
      rainIntensity,
      thirstRateMultiplier,
      shadeSeekingBias,
      waterLevel,
    });

    // Track individual focal dinosaurs
    for (const f of focalAnimals) {
      const rec = fauna.getAnimalById(f.id, f.gen);
      if (!rec) continue;
      f.distanceM += Math.hypot(rec.x - f.prevX, rec.z - f.prevZ);
      f.prevX = rec.x;
      f.prevZ = rec.z;

      const key = activityKey(rec);
      if (key !== f.lastKey) {
        f.lastKey = key;
        f.log.push({
          time: formatHour(hour),
          phase: dayPhase,
          rain: rainIntensity > 0.4,
          key,
          hunger: Math.round(rec.hunger * 100),
          thirst: Math.round(rec.thirst * 100),
          energy: Math.round(rec.energy * 100),
        });
      }
    }

    // Sample ecosystem state every 5 sim seconds (12 sim minutes)
    if (step % 10 === 0) {
      const bucket = hourlyCounts[hourBucket];
      for (const rec of fauna.getPool()) {
        if (!rec.active || rec.state === 'die') continue;
        const key = activityKey(rec);
        bucket[key] = (bucket[key] ?? 0) + 1;
        totalSamples += 1;
        if (key !== 'faunaState.wander') {
          purposefulSamples += 1;
        }
      }
    }
  }

  const stats = fauna.getStats();
  const metrics = fauna.getBehaviorMetrics();

  console.log(`\n=== 24-HOUR DINOSAUR ECOSYSTEM SIMULATION (${era.id.toUpperCase()} | ${dryMode ? 'DRY SEASON' : 'WET + AFTERNOON STORM'} | seed=${seed}) ===`);
  console.log(`Active Living Animals at 24:00: ${Object.values(stats.bySpecies).reduce((a, b) => a + b, 0)}`);
  console.log(`Purposeful Activity Rate: ${((purposefulSamples / Math.max(1, totalSamples)) * 100).toFixed(1)}% (Aimless Wander: ${(((totalSamples - purposefulSamples) / Math.max(1, totalSamples)) * 100).toFixed(1)}%)`);
  console.log(`Meals (Grazes/Fish): ${stats.grazesCompleted} | Drinks Total: ${stats.drinksCompleted} (Lake: ${metrics.drinksBySource.lake}, River: ${metrics.drinksBySource.river}, Waterfall: ${metrics.drinksBySource.waterfall})`);
  console.log(`Hunts Completed: ${stats.huntsCompleted} | Coordinated Pack Hunts: ${metrics.packHuntsCoordinated} | Herd Migrations: ${metrics.herdMigrationsStarted} | Storm Shelters: ${metrics.stormSheltersTaken}`);
  console.log(`Births: ${stats.births} | Deaths: ${stats.deaths} (${JSON.stringify(fauna.mortality)})`);

  console.log('\n--- HOUR-BY-HOUR TOP ACTIVITIES (00:00 -> 23:00) ---');
  for (let h = 0; h < 24; h += 1) {
    const entries = Object.entries(hourlyCounts[h]).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((sum, [, c]) => sum + c, 0) || 1;
    const top3 = entries
      .slice(0, 3)
      .map(([k, c]) => `${k.replace(/^fauna(State|Intent)\.|^study\./, '')} ${Math.round((c / total) * 100)}%`)
      .join(', ');
    const weatherTag = !dryMode && h >= 14 && h <= 15 ? ' [STORM]' : h < 5 || h >= 19 ? ' [NIGHT]' : h < 8 ? ' [DAWN]' : h >= 17 ? ' [DUSK]' : ' [DAY]';
    console.log(`${String(h).padStart(2, '0')}:00${weatherTag.padEnd(8)} -> ${top3}`);
  }

  console.log('\n--- INDIVIDUAL 24-HOUR DIARIES ---');
  for (const f of focalAnimals) {
    console.log(`\n[${f.speciesId.toUpperCase()} #${f.id} | Herd ${f.herdId} | Traveled ${Math.round(f.distanceM)}m | ${f.log.length} transitions]`);
    // Condense rapid repeated transitions cleanly for readability (show up to 16 key milestones spaced across the day)
    const condensed = [];
    for (const entry of f.log) {
      if (condensed.length === 0 || condensed[condensed.length - 1].key !== entry.key) {
        condensed.push(entry);
      }
    }
    const stride = Math.max(1, Math.floor(condensed.length / 16));
    for (let i = 0; i < condensed.length; i += stride) {
      const e = condensed[i];
      console.log(
        `  ${e.time} (${e.phase}${e.rain ? '/storm' : ''}) -> ${e.key}  [H:${e.hunger}% T:${e.thirst}% E:${e.energy}%]`,
      );
    }
  }

  fauna.dispose();
  flora.dispose();
  terrain.dispose();
} finally {
  await server.close();
}
