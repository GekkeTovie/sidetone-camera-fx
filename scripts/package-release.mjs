#!/usr/bin/env node
/**
 * Build the installable SideTone extension package:
 *   release/sidetone-camera-fx-<version>.zip
 *   release/sidetone-camera-fx-<version>.zip.sha256
 *   index.json (root) gets the sha256
 *
 * Package layout at the zip root:
 *   sidetone-extension.json, main.mjs, icon.png,
 *   overlay/{overlay.html,overlay.js,overlay.css,engine.js},
 *   panel/{panel.html,panel.js,panel.css}, README.md, LICENSE, package.json
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { build } from 'esbuild';
import {
  MANIFEST_FILE,
  validateManifest,
  validateIndex,
  verifyPackage,
  summarizeVerification,
} from './lib/package-verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_DIR = path.join(ROOT, 'release');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fail(message) {
  console.error(`[package] ${message}`);
  process.exit(1);
}

function copyInto(staging, relSource, relTarget = relSource) {
  const source = path.join(ROOT, relSource);
  if (!fs.existsSync(source)) fail(`missing ${relSource}`);
  const target = path.join(staging, relTarget);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function walk(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

async function bundleEntry(staging) {
  const entrySource = path.join(ROOT, 'src', 'extension', 'entry.ts');
  if (!fs.existsSync(entrySource)) fail('src/extension/entry.ts is missing; cannot build main.mjs');
  await build({
    entryPoints: [entrySource],
    outfile: path.join(staging, 'main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    minify: false,
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __sidetoneCreateRequire } from 'node:module';\nconst require = __sidetoneCreateRequire(import.meta.url);",
    },
  });
}

async function main() {
  const manifestFile = path.join(ROOT, MANIFEST_FILE);
  if (!fs.existsSync(manifestFile)) fail(`${MANIFEST_FILE} is missing`);
  const manifest = readJson(manifestFile);
  const check = validateManifest(manifest);
  if (!check.ok) fail(`manifest is invalid:\n- ${check.errors.join('\n- ')}`);

  const pkg = readJson(path.join(ROOT, 'package.json'));
  if (pkg.version !== manifest.version) {
    fail(`package.json version ${pkg.version} does not match manifest version ${manifest.version}`);
  }

  if (!fs.existsSync(path.join(ROOT, 'src', 'panel', 'panel.html'))) {
    fail('src/panel/panel.html is missing; the panel UI must exist before packaging');
  }

  const staging = path.join(RELEASE_DIR, `staging-${manifest.version}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  copyInto(staging, MANIFEST_FILE);
  copyInto(staging, manifest.icon, manifest.icon);
  copyInto(staging, 'README.md');
  copyInto(staging, 'LICENSE');
  for (const name of ['overlay.html', 'overlay.js', 'overlay.css', 'engine.js']) {
    copyInto(staging, `src/overlay/${name}`, `overlay/${name}`);
  }
  for (const name of ['panel.html', 'panel.js', 'panel.css']) {
    copyInto(staging, `src/panel/${name}`, `panel/${name}`);
  }
  const runtimePkg = {
    name: manifest.id,
    version: manifest.version,
    private: true,
    type: 'module',
    description: manifest.description,
    license: pkg.license ?? 'GPL-3.0-only',
    author: pkg.author ?? 'GekkeTovie',
  };
  fs.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`);
  await bundleEntry(staging);

  // Smoke-check that the bundle imports in plain Node and exposes the SideTone
  // host functions onEnable/onDisable/onSignal (plus activate for local runs).
  try {
    const mod = await import(`${pathToFileURL(path.join(staging, 'main.mjs')).href}?t=${Date.now()}`);
    for (const name of ['onEnable', 'onDisable', 'onSignal']) {
      if (typeof mod[name] !== 'function') throw new Error(`bundle does not export ${name}()`);
    }
    const activate = typeof mod.activate === 'function' ? mod.activate : mod.default && mod.default.activate;
    if (typeof activate !== 'function') throw new Error('bundle does not export activate()');
  } catch (error) {
    fail(`main.mjs bundle import check failed: ${error.message}`);
  }

  const zipName = `${manifest.id}-${manifest.version}.zip`;
  const zipPath = path.join(RELEASE_DIR, zipName);
  fs.rmSync(zipPath, { force: true });
  const zip = new AdmZip();
  const files = walk(staging);
  for (const rel of files) {
    zip.addLocalFile(path.join(staging, rel), path.dirname(rel) === '.' ? '' : path.dirname(rel), path.basename(rel));
  }
  zip.writeZip(zipPath);

  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  fs.writeFileSync(`${zipPath}.sha256`, `${sha256}  ${zipName}\n`);

  const indexPath = path.join(ROOT, 'index.json');
  let index = fs.existsSync(indexPath)
    ? readJson(indexPath)
    : { schemaVersion: 1, extensions: [] };
  let entry = Array.isArray(index.extensions)
    ? index.extensions.find((candidate) => candidate.id === manifest.id)
    : null;
  if (!entry) {
    entry = {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      repo: 'GekkeTovie/sidetone-camera-fx',
      releaseTag: `v${manifest.version}`,
      asset: zipName,
      sha256,
    };
    index = { schemaVersion: 1, extensions: [entry] };
  } else {
    entry.name = manifest.name;
    entry.description = manifest.description;
    entry.releaseTag = `v${manifest.version}`;
    entry.asset = zipName;
    entry.sha256 = sha256;
  }
  const indexCheck = validateIndex(index);
  if (!indexCheck.ok) fail(`index.json is invalid:\n- ${indexCheck.errors.join('\n- ')}`);
  fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`);

  const verify = verifyPackage(zipPath, { index, expectedVersion: manifest.version });
  if (!verify.ok) fail(`package verification failed:\n- ${verify.errors.join('\n- ')}`);

  console.log(`[package] files: ${files.length}`);
  console.log(`[package] zip: ${zipPath} (${fs.statSync(zipPath).size} bytes)`);
  console.log(`[package] sha256: ${sha256}`);
  console.log(`[package] ${summarizeVerification(verify)}`);
}

main().catch((error) => {
  console.error('[package] failed:', error && error.stack ? error.stack : error);
  process.exit(1);
});
