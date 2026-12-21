import { build } from 'vite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const destination = resolve(process.argv[2] ?? 'dist/jurassic-valley.html');
const result = await build({
  configFile: false,
  build: {
    write: false,
    lib: { entry: 'tools/inline/field.ts', formats: ['iife'], name: 'JurassicField' },
    minify: 'oxc',
  },
});
const code = result[0].output[0].code;
if (/<\/script|\bfetch\(|XMLHttpRequest|WebSocket|import\(/i.test(code))
  throw Error('Unexpected dependency in the field viewer');
const template = readFileSync(new URL('./field.html', import.meta.url), 'utf8');
const html = template.replace('/* FIELD_BUNDLE */', () => code);
if (Buffer.byteLength(html) > 1e6) throw Error('Viewer exceeds inline size budget');
mkdirSync(dirname(destination), { recursive: true });
writeFileSync(destination, html);
console.log(destination, Buffer.byteLength(html));
