#!/usr/bin/env node
/**
 * Build the installable SideTone extension package:
 *   release/sidetone-camera-fx-<version>.zip
 *   release/sidetone-camera-fx-<version>.zip.sha256
 *   index.json (root) gets the sha256
 *
 * Package layout at the zip root:
 *   sidetone-extension.json, main.mjs, panel.html, icon.png,
 *   overlay/{overlay.html,overlay.js,overlay.css,engine.js},
 *   README.md, LICENSE, package.json
 *
 * panel.html is the self-contained sandboxed panel declared in the manifest.
 * The old preview panel (src/panel/) stays in the repo for local preview only.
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
const PANEL_VARIANT = process.argv.includes('--panel');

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

function copyTree(staging, relSource) {
  const source = path.join(ROOT, relSource);
  if (!fs.existsSync(source)) fail(`missing ${relSource}`);
  for (const rel of walk(source)) {
    copyInto(staging, path.join(relSource, rel), path.join(relSource, rel));
  }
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

  // --panel builds the optional fork variant with the sandboxed panel field.
  // The default release zip omits `panel` so upstream extensions-infrastructure
  // (v1.2.0) accepts it. The repository manifest stays panel-free.
  const releaseDir = PANEL_VARIANT ? path.join(RELEASE_DIR, 'panel') : RELEASE_DIR;
  const staging = path.join(releaseDir, `staging-${manifest.version}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  copyInto(staging, MANIFEST_FILE);
  copyInto(staging, manifest.icon, manifest.icon);
  if (PANEL_VARIANT) {
    copyInto(staging, 'panel.html', 'panel.html');
    const stagedManifest = readJson(path.join(staging, MANIFEST_FILE));
    stagedManifest.panel = 'panel.html';
    const panelCheck = validateManifest(stagedManifest, { allowPanel: true });
    if (!panelCheck.ok) fail(`panel manifest is invalid:\n- ${panelCheck.errors.join('\n- ')}`);
    fs.writeFileSync(path.join(staging, MANIFEST_FILE), `${JSON.stringify(stagedManifest, null, 2)}\n`);
  }
  copyInto(staging, 'README.md');
  copyInto(staging, 'LICENSE');
  for (const name of ['overlay.html', 'overlay.js', 'overlay.css', 'engine.js']) {
    copyInto(staging, `src/overlay/${name}`, `overlay/${name}`);
  }
  // Bundled virtual camera: binaries, full upstream source, licences, helper
  // source, wrappers and build script. Object files (virtualcam/obj) stay out.
  copyTree(staging, 'virtualcam/obs-studio');
  copyTree(staging, 'virtualcam/bin');
  for (const rel of [
    'virtualcam/README.md',
    'virtualcam/THIRD-PARTY-NOTICES.md',
    'virtualcam/install-vcam.cmd',
    'virtualcam/uninstall-vcam.cmd',
    'virtualcam/status-vcam.cmd',
    'virtualcam/writer/vcam-writer.cpp',
    'virtualcam/setup/vcam-setup.cpp',
    'scripts/build-virtualcam.ps1',
    'docs/VIRTUALCAM.md',
  ]) {
    if (fs.existsSync(path.join(ROOT, rel))) copyInto(staging, rel);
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
  // host functions onEnable/onDisable/onSignal/onPanelMessage (plus activate for local runs).
  try {
    const mod = await import(`${pathToFileURL(path.join(staging, 'main.mjs')).href}?t=${Date.now()}`);
    for (const name of ['onEnable', 'onDisable', 'onSignal', 'onPanelMessage']) {
      if (typeof mod[name] !== 'function') throw new Error(`bundle does not export ${name}()`);
    }
    const activate = typeof mod.activate === 'function' ? mod.activate : mod.default && mod.default.activate;
    if (typeof activate !== 'function') throw new Error('bundle does not export activate()');
  } catch (error) {
    fail(`main.mjs bundle import check failed: ${error.message}`);
  }

  const zipName = `${manifest.id}-${manifest.version}.zip`;
  const zipPath = path.join(releaseDir, zipName);
  fs.rmSync(zipPath, { force: true });
  const zip = new AdmZip();
  const files = walk(staging);
  for (const rel of files) {
    zip.addLocalFile(path.join(staging, rel), path.dirname(rel) === '.' ? '' : path.dirname(rel), path.basename(rel));
  }
  zip.writeZip(zipPath);

  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  fs.writeFileSync(`${zipPath}.sha256`, `${sha256}  ${zipName}\n`);

  let index = null;
  if (!PANEL_VARIANT) {
    const indexPath = path.join(ROOT, 'index.json');
    index = fs.existsSync(indexPath)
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
  }

  const verify = verifyPackage(zipPath, {
    index: index ?? undefined,
    expectedVersion: manifest.version,
    allowPanel: PANEL_VARIANT,
  });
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
