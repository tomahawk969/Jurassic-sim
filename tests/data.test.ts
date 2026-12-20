import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', 'src', 'data');
const readJson = (path: string) =>
  JSON.parse(readFileSync(join(root, path), 'utf8'));

const ERAS = ['triassic', 'jurassic', 'cretaceous'] as const;
const FLOWERING_FLORA = ['magnolia', 'flowering-shrub', 'palm'];

const flora = new Map<string, { eras: string[] }>();
for (const file of readdirSync(join(root, 'species'))) {
  if (file.endsWith('.json')) {
    const data = readJson(`species/${file}`);
    flora.set(data.id, data);
  }
}
const fauna = new Map<string, { eras: string[] }>();
for (const file of readdirSync(join(root, 'species', 'fauna'))) {
  if (file.endsWith('.json')) {
    const data = readJson(`species/fauna/${file}`);
    fauna.set(data.id, data);
  }
}

describe.each(ERAS)('era data: %s', (eraId) => {
  const era = readJson(`eras/${eraId}.json`);

  it('lists only species that exist and belong to this era', () => {
    for (const id of era.floraSpeciesIds) {
      expect(flora.has(id), `flora ${id} missing`).toBe(true);
      expect(flora.get(id)!.eras, `flora ${id}`).toContain(eraId);
    }
    for (const id of era.faunaSpeciesIds) {
      expect(fauna.has(id), `fauna ${id} missing`).toBe(true);
      expect(fauna.get(id)!.eras, `fauna ${id}`).toContain(eraId);
    }
  });

  it('follows the flowering-plant rule', () => {
    if (!era.rules.allowFlowers) {
      for (const id of era.floraSpeciesIds) {
        expect(FLOWERING_FLORA, `${id} in ${eraId}`).not.toContain(id);
      }
    }
  });

  it('never allows open grasslands, and only allows meteors in the Cretaceous', () => {
    expect(era.rules.allowOpenGrasslands).toBe(false);
    expect(era.rules.allowMeteor).toBe(eraId === 'cretaceous');
  });
});

describe('species data', () => {
  it('every species is used by at least one era', () => {
    const usedFlora = new Set<string>();
    const usedFauna = new Set<string>();
    for (const eraId of ERAS) {
      const era = readJson(`eras/${eraId}.json`);
      era.floraSpeciesIds.forEach((id: string) => usedFlora.add(id));
      era.faunaSpeciesIds.forEach((id: string) => usedFauna.add(id));
    }
    for (const id of flora.keys()) expect(usedFlora.has(id), id).toBe(true);
    for (const id of fauna.keys()) expect(usedFauna.has(id), id).toBe(true);
  });
});
