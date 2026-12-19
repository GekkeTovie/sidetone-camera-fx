#!/usr/bin/env node
/**
 * Build the local test extension package, the invalid fixture and
 * dev/index.local.json (test extension + camera-fx entry from root index.json).
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'dev', 'test-extension');

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function writeZip(zipPath, files) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
  }
  const buffer = zip.toBuffer();
  fs.writeFileSync(zipPath, buffer);
  const hash = sha256(buffer);
  fs.writeFileSync(`${zipPath}.sha256`, `${hash}  ${path.basename(zipPath)}\n`);
  return hash;
}

export function buildTestExtension() {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'sidetone-extension.json'), 'utf8'));
  const files = {
    'sidetone-extension.json': fs.readFileSync(path.join(DIR, 'sidetone-extension.json')),
    'main.mjs': fs.readFileSync(path.join(DIR, 'main.mjs')),
    'icon.png': fs.readFileSync(path.join(DIR, 'icon.png')),
  };
  const zipPath = path.join(DIR, `${manifest.id}-${manifest.version}.zip`);
  const hash = writeZip(zipPath, files);

  // Deliberately broken package: manifest points at files that are not in the zip.
  const invalidManifest = {
    ...manifest,
    id: 'sidetone-test-invalid',
    name: 'SideTone Test Invalid',
    description: 'Invalid test fixture with a missing entry and icon',
  };
  const invalidZip = path.join(DIR, `${invalidManifest.id}-${invalidManifest.version}.zip`);
  const invalidHash = writeZip(invalidZip, {
    'sidetone-extension.json': JSON.stringify(invalidManifest, null, 2),
  });

  let cameraEntry;
  try {
    const rootIndex = JSON.parse(fs.readFileSync(path.join(ROOT, 'index.json'), 'utf8'));
    cameraEntry = rootIndex.extensions.find((entry) => entry.id === 'sidetone-camera-fx');
  } catch {
    cameraEntry = null;
  }
  const index = {
    schemaVersion: 1,
    extensions: [
      {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        repo: 'GekkeTovie/sidetone-test-echo',
        releaseTag: `v${manifest.version}`,
        asset: `${manifest.id}-${manifest.version}.zip`,
        sha256: hash,
      },
      {
        id: invalidManifest.id,
        name: invalidManifest.name,
        description: invalidManifest.description,
        repo: 'GekkeTovie/sidetone-test-invalid',
        releaseTag: `v${invalidManifest.version}`,
        asset: `${invalidManifest.id}-${invalidManifest.version}.zip`,
        sha256: invalidHash,
      },
    ],
  };
  if (cameraEntry) index.extensions.push(cameraEntry);
  fs.writeFileSync(path.join(ROOT, 'dev', 'index.local.json'), `${JSON.stringify(index, null, 2)}\n`);
  return { index, testHash: hash, invalidHash, cameraEntry };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = buildTestExtension();
  console.log(`test extension sha256:    ${result.testHash}`);
  console.log(`invalid fixture sha256:   ${result.invalidHash}`);
  console.log(`camera-fx entry in index: ${result.cameraEntry ? result.cameraEntry.sha256 : 'MISSING'}`);
}
