#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BYTES_PER_MB = 1024 * 1024;
const SINGLE_WARN_MB = 1.5;
const TOTAL_WARN_MB = 10;
const SINGLE_WARN_BYTES = SINGLE_WARN_MB * BYTES_PER_MB;
const TOTAL_WARN_BYTES = TOTAL_WARN_MB * BYTES_PER_MB;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const MODELS_DIR = path.join(PUBLIC_DIR, 'assets', 'models');
const MANIFEST_PATH = path.join(MODELS_DIR, 'manifest.json');
const OUT_DIR = path.join(REPO_ROOT, 'tools', '.model-out');

function printHelp() {
  console.log(`Usage: node tools/optimize-models.mjs [options]

Inspect GLB models in public/assets/models/ against manifest.json and
optionally compress them with @gltf-transform/cli.

Options:
  --compress   Run gltf-transform optimize (meshopt + webp 1024) on each .glb
               and write outputs to tools/.model-out/. Prints before/after sizes.
  --write      With --compress, overwrite originals in public/assets/models/.
               Has no effect without --compress.
  --help, -h   Show this help message and exit.

Thresholds (warnings only, exit code remains 0):
  Single .glb: > ${SINGLE_WARN_MB} MB
  Total .glb:  > ${TOTAL_WARN_MB} MB

Examples:
  node tools/optimize-models.mjs
  node tools/optimize-models.mjs --compress
  node tools/optimize-models.mjs --compress --write`);
}

function parseArgs(argv) {
  let compress = false;
  let write = false;
  let help = false;
  const unknown = [];

  for (const arg of argv) {
    if (arg === '--compress') {
      compress = true;
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      unknown.push(arg);
    }
  }

  return { compress, write, help, unknown };
}

function formatMb(bytes) {
  return (bytes / BYTES_PER_MB).toFixed(2);
}

function quoteWinArg(value) {
  return `"${String(value).replaceAll('"', '\\"')}"`;
}

function readManifest(manifestPath) {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }
  const raw = readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Manifest must be a JSON object: ${manifestPath}`);
  }
  return parsed;
}

function resolveManifestModelPath(entryPath) {
  if (typeof entryPath !== 'string' || entryPath.length === 0) {
    return null;
  }
  const normalized = entryPath.replaceAll('\\', '/').replace(/^\.\//, '');
  return path.resolve(PUBLIC_DIR, normalized);
}

function collectInventory() {
  if (!existsSync(MODELS_DIR)) {
    throw new Error(`Models directory not found: ${MODELS_DIR}`);
  }

  const manifest = readManifest(MANIFEST_PATH);
  const diskFiles = readdirSync(MODELS_DIR, { withFileTypes: true })
    .filter((dirent) => dirent.isFile() && dirent.name.toLowerCase().endsWith('.glb'))
    .map((dirent) => dirent.name)
    .sort((a, b) => a.localeCompare(b));

  const diskByResolved = new Map();
  for (const fileName of diskFiles) {
    const absPath = path.join(MODELS_DIR, fileName);
    const sizeBytes = statSync(absPath).size;
    diskByResolved.set(path.resolve(absPath), { fileName, absPath, sizeBytes });
  }

  const rows = [];
  const referencedPaths = new Set();

  for (const [id, entry] of Object.entries(manifest)) {
    const resolved = resolveManifestModelPath(entry?.path);
    const enabled = Boolean(entry?.enabled);
    const diskEntry = resolved ? diskByResolved.get(resolved) : undefined;
    const displayName = resolved ? path.basename(resolved) : `${id} (invalid path)`;

    if (resolved) {
      referencedPaths.add(resolved);
    }

    if (diskEntry) {
      const status = diskEntry.sizeBytes > SINGLE_WARN_BYTES ? 'warn (>1.5MB)' : 'ok';
      rows.push({
        file: diskEntry.fileName,
        absPath: diskEntry.absPath,
        sizeBytes: diskEntry.sizeBytes,
        enabled: enabled ? 'yes' : 'no',
        status,
        missing: false,
        orphan: false,
        manifestEnabled: enabled,
      });
    } else {
      rows.push({
        file: displayName,
        absPath: resolved,
        sizeBytes: null,
        enabled: enabled ? 'yes' : 'no',
        status: enabled ? 'MISSING (enabled)' : 'missing',
        missing: true,
        orphan: false,
        manifestEnabled: enabled,
      });
    }
  }

  for (const [resolved, diskEntry] of diskByResolved.entries()) {
    if (referencedPaths.has(resolved)) continue;
    const overLimit = diskEntry.sizeBytes > SINGLE_WARN_BYTES;
    rows.push({
      file: diskEntry.fileName,
      absPath: diskEntry.absPath,
      sizeBytes: diskEntry.sizeBytes,
      enabled: 'n/a',
      status: overLimit ? 'orphan, >1.5MB' : 'orphan',
      missing: false,
      orphan: true,
      manifestEnabled: false,
    });
  }

  // Sort present files first (alphabetical), then missing entries (alphabetical).
  rows.sort((a, b) => {
    if (a.missing !== b.missing) return a.missing ? 1 : -1;
    return a.file.localeCompare(b.file);
  });

  const glbList = diskFiles.map((fileName) => {
    const absPath = path.join(MODELS_DIR, fileName);
    return diskByResolved.get(path.resolve(absPath));
  });

  return { rows, glbList };
}

function printTable(rows) {
  const headers = ['File', 'Size (MB)', 'Enabled', 'Status'];
  const formatted = rows.map((row) => [
    row.file,
    row.sizeBytes === null ? '-' : formatMb(row.sizeBytes),
    row.enabled,
    row.status,
  ]);

  const widths = headers.map((header, idx) =>
    Math.max(header.length, ...formatted.map((cells) => cells[idx].length)),
  );

  const formatRow = (cells) =>
    cells
      .map((cell, idx) => (idx === 1 ? cell.padStart(widths[idx]) : cell.padEnd(widths[idx])))
      .join('  ');

  const divider = widths.map((w) => '-'.repeat(w)).join('  ');

  console.log(formatRow(headers));
  console.log(divider);
  for (const cells of formatted) {
    console.log(formatRow(cells));
  }
}

function printReport(rows, glbList) {
  console.log(`Model report (${path.relative(REPO_ROOT, MODELS_DIR).replaceAll('\\', '/')})`);
  console.log('');
  printTable(rows);
  console.log('');

  const totalBytes = glbList.reduce((sum, item) => sum + item.sizeBytes, 0);
  const missingEnabled = rows.filter((r) => r.missing && r.manifestEnabled);
  const missingDisabled = rows.filter((r) => r.missing && !r.manifestEnabled);
  const orphans = rows.filter((r) => r.orphan);
  const oversized = glbList.filter((item) => item.sizeBytes > SINGLE_WARN_BYTES);

  console.log(
    `Summary: ${glbList.length} .glb file(s) on disk, ${formatMb(totalBytes)} MB total | ` +
      `missing: ${missingEnabled.length} enabled, ${missingDisabled.length} disabled | ` +
      `orphans: ${orphans.length}`,
  );

  const warnings = [];
  for (const item of oversized) {
    warnings.push(
      `${item.file} is ${formatMb(item.sizeBytes)} MB (exceeds ${SINGLE_WARN_MB} MB limit).`,
    );
  }
  if (totalBytes > TOTAL_WARN_BYTES) {
    warnings.push(
      `Total model size is ${formatMb(totalBytes)} MB (exceeds ${TOTAL_WARN_MB} MB limit).`,
    );
  }
  for (const row of missingEnabled) {
    warnings.push(`Enabled manifest model is missing on disk: ${row.file}`);
  }
  for (const row of orphans) {
    warnings.push(`Orphan .glb file not referenced in manifest.json: ${row.file}`);
  }

  if (warnings.length > 0) {
    console.log('');
    for (const warning of warnings) {
      console.warn(`WARNING: ${warning}`);
    }
  }
}

function compressModels(glbList, writeOriginals) {
  if (glbList.length === 0) {
    console.log('No .glb files found to compress.');
    return 0;
  }

  mkdirSync(OUT_DIR, { recursive: true });

  if (writeOriginals) {
    console.warn('');
    console.warn('========================================================================');
    console.warn('WARNING: --write IS ENABLED!');
    console.warn('Original .glb files in public/assets/models/ WILL BE OVERWRITTEN.');
    console.warn('========================================================================');
  }

  console.log('');
  console.log(
    `Compressing ${glbList.length} .glb file(s) -> ${path.relative(REPO_ROOT, OUT_DIR).replaceAll('\\', '/')}/`,
  );

  const results = [];
  let hadFailure = false;

  for (const item of glbList) {
    const outPath = path.join(OUT_DIR, item.fileName);
    const cliArgs = [
      '--yes',
      '@gltf-transform/cli',
      'optimize',
      item.absPath,
      outPath,
      '--compress',
      'meshopt',
      '--texture-compress',
      'webp',
      '--texture-size',
      '1024',
    ];

    console.log('');
    console.log(`-> Optimizing ${item.fileName}...`);

    const isWindows = process.platform === 'win32';
    const res = isWindows
      ? spawnSync(
          `npx ${cliArgs.map((arg, idx) => (idx === 3 || idx === 4 ? quoteWinArg(arg) : arg)).join(' ')}`,
          { shell: true, stdio: 'inherit', cwd: REPO_ROOT },
        )
      : spawnSync('npx', cliArgs, { shell: false, stdio: 'inherit', cwd: REPO_ROOT });

    if (res.error) {
      console.error(`ERROR: Failed to launch gltf-transform for ${item.fileName}: ${res.error.message}`);
      hadFailure = true;
      continue;
    }
    if (res.status !== 0) {
      console.error(`ERROR: gltf-transform exited with code ${res.status} for ${item.fileName}`);
      hadFailure = true;
      continue;
    }
    if (!existsSync(outPath)) {
      console.error(`ERROR: Expected output not found: ${outPath}`);
      hadFailure = true;
      continue;
    }

    const afterBytes = statSync(outPath).size;
    if (afterBytes === 0) {
      console.error(`ERROR: Output file is empty: ${outPath}`);
      hadFailure = true;
      continue;
    }

    if (writeOriginals) {
      copyFileSync(outPath, item.absPath);
    }

    results.push({
      fileName: item.fileName,
      beforeBytes: item.sizeBytes,
      afterBytes,
    });
  }

  if (results.length > 0) {
    console.log('');
    console.log('Compression results:');
    const headers = ['File', 'Before (MB)', 'After (MB)', 'Saved'];
    const body = results.map((r) => {
      const pct = r.beforeBytes > 0 ? ((1 - r.afterBytes / r.beforeBytes) * 100).toFixed(1) : '0.0';
      return [r.fileName, formatMb(r.beforeBytes), formatMb(r.afterBytes), `${pct}%`];
    });
    const totalBefore = results.reduce((sum, r) => sum + r.beforeBytes, 0);
    const totalAfter = results.reduce((sum, r) => sum + r.afterBytes, 0);
    const totalPct = totalBefore > 0 ? ((1 - totalAfter / totalBefore) * 100).toFixed(1) : '0.0';
    body.push(['TOTAL', formatMb(totalBefore), formatMb(totalAfter), `${totalPct}%`]);

    const widths = headers.map((header, idx) =>
      Math.max(header.length, ...body.map((cells) => cells[idx].length)),
    );
    const fmt = (cells) =>
      cells
        .map((cell, idx) => (idx === 0 ? cell.padEnd(widths[idx]) : cell.padStart(widths[idx])))
        .join('  ');
    console.log(fmt(headers));
    console.log(widths.map((w) => '-'.repeat(w)).join('  '));
    for (const cells of body) {
      console.log(fmt(cells));
    }

    if (writeOriginals) {
      console.warn('');
      console.warn(`Overwrote ${results.length} original file(s) in public/assets/models/.`);
    }
  }

  return hadFailure ? 1 : 0;
}

function main() {
  const { compress, write, help, unknown } = parseArgs(process.argv.slice(2));

  if (help) {
    printHelp();
    return 0;
  }

  if (unknown.length > 0) {
    console.error(`Unknown option(s): ${unknown.join(', ')}`);
    console.error('');
    printHelp();
    return 1;
  }

  const { rows, glbList } = collectInventory();
  printReport(rows, glbList);

  if (write && !compress) {
    console.warn('');
    console.warn('WARNING: --write ignored because --compress was not passed.');
  }

  if (compress) {
    return compressModels(glbList, write);
  }

  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
