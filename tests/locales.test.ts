import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const load = (code: string): Record<string, string> =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', 'src', 'data', 'locales', `${code}.json`),
      'utf8',
    ),
  );

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

const en = load('en');

describe.each(['th', 'lo'])('locale %s', (code) => {
  const other = load(code);

  it('has exactly the same keys as English', () => {
    expect(Object.keys(other).sort()).toEqual(Object.keys(en).sort());
  });

  it('has no empty text', () => {
    for (const [key, value] of Object.entries(other)) {
      expect(value.trim().length, key).toBeGreaterThan(0);
    }
  });

  it('uses the same {placeholders} as English', () => {
    for (const key of Object.keys(en)) {
      expect(placeholders(other[key] ?? ''), key).toEqual(
        placeholders(en[key]),
      );
    }
  });
});
