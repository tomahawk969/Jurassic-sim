import { build } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
const output = await build({
  configFile: false,
  build: {
    write: false,
    lib: { entry: 'tools/inline/allo.ts', formats: ['iife'], name: 'Allo' },
    minify: 'oxc',
  },
});
const script = output[0].output[0].code;
const html = readFileSync('src/v6/panel.html', 'utf8') + '<script>' + script + '</script>';
if (
  Buffer.byteLength(html) > 1e6 ||
  /<\/script|\bfetch\(|XMLHttpRequest|WebSocket|import\(/i.test(script)
)
  throw Error('Unexpected dependency or size');
writeFileSync(process.argv[2] ?? 'dist/allosaurus.html', html);
