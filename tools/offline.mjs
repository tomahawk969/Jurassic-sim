import { readFileSync, writeFileSync } from 'node:fs';
const read = (name) => readFileSync('dist/' + name, 'utf8');
const data = (name, type) =>
  'data:' + type + ';base64,' + readFileSync('dist/' + name).toString('base64');
const models = JSON.parse(read('assets/models/manifest.json'));
for (const item of Object.values(models))
  if (item.enabled) item.path = data(item.path, 'model/gltf-binary');
const html = read('index.html')
  .replace(
    /<script type="module" crossorigin src="([^"]+)"><\/script>/,
    (_, path) =>
      '<script type="application/json" id="embedded-models">' +
      JSON.stringify(models) +
      '</script>\n' +
      '<script type="module">' +
      read(path).replace(/<\/script/gi, '<\\/script') +
      '</script>',
  )
  .replace(
    /<link rel="stylesheet" crossorigin href="([^"]+)">/,
    (_, path) =>
      '<style>' +
      read(path).replace(
        /url\(\.\/([^)]+\.(woff2?))\)/g,
        (_, name, ext) => 'url(' + data('assets/' + name, 'font/' + ext) + ')',
      ) +
      '</style>',
  );
if (!html.includes('embedded-models') || html.includes('crossorigin src='))
  throw Error('Unexpected Vite HTML layout');
writeFileSync('Jurassic-Sim.html', html);
