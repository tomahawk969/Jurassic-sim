import { build } from 'vite';
import { writeFileSync } from 'node:fs';
const bundle = await build({
  configFile: false,
  build: {
    write: false,
    lib: { entry: 'tools/inline/standalone.ts', formats: ['iife'], name: 'AlloStudio' },
    minify: 'oxc',
  },
});
const js = bundle[0].output.find((x) => x.type === 'chunk').code;
const css = bundle[0].output.find((x) => x.fileName.endsWith('.css')).source;
const file =
  '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Allosaurus · V6.1</title><style>body{margin:0}' +
  css +
  '</style><div id="app"></div><script>' +
  js.replace(/<\/script/gi, '<\\/script') +
  '</script></html>';
writeFileSync(process.argv[2] ?? 'dist/v6.html', file);
