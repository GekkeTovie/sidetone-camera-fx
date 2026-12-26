import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import {
  validateManifest,
  validateIndex,
  verifyPackage,
  summarizeVerification,
  safePackagePath,
  MANIFEST_FILE,
} from '../scripts/lib/package-verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestFile = path.join(ROOT, MANIFEST_FILE);
const baseManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const indexFile = path.join(ROOT, 'index.json');

function mutated(fn) {
  const copy = structuredClone(baseManifest);
  fn(copy);
  return copy;
}

function expectInvalid(manifest, fragment) {
  const result = validateManifest(manifest);
  assert.equal(result.ok, false, 'manifest should be invalid');
  assert.ok(
    result.errors.some((error) => error.includes(fragment)),
    `expected an error containing "${fragment}", got: ${result.errors.join(' | ')}`,
  );
}

function makeZip(dir, entries) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
  }
  const file = path.join(dir, 'fixture.zip');
  zip.writeZip(file);
  return file;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fixtureIndex(sha, version = baseManifest.version, overrides = {}) {
  return {
    schemaVersion: 1,
    extensions: [
      {
        id: baseManifest.id,
        name: baseManifest.name,
        description: baseManifest.description,
        repo: 'GekkeTovie/sidetone-camera-fx',
        releaseTag: `v${version}`,
        asset: `${baseManifest.id}-${version}.zip`,
        sha256: sha,
        ...overrides,
      },
    ],
  };
}

test('root manifest is valid and uses the agreed names', () => {
  const result = validateManifest(baseManifest);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(baseManifest.id, 'sidetone-camera-fx');
  assert.equal(baseManifest.entry, 'main.mjs');
  assert.equal(baseManifest.icon, 'icon.png');
  assert.equal(baseManifest.panel, 'panel.html', 'release manifest declares the sandboxed panel');
  assert.equal(baseManifest.name, 'Camera FX');
  assert.deepEqual(baseManifest.secrets.map((secret) => secret.name), ['obs-password']);
  assert.equal(baseManifest.secrets[0].title.length > 0, true);
  assert.deepEqual(baseManifest.triggers, ['sound.play']);
  assert.ok(baseManifest.soundSettings && baseManifest.soundSettings.type === 'object');
  assert.deepEqual(baseManifest.permissions.map((p) => p.name), ['obs', 'local-overlay']);
  assert.equal(baseManifest.sounds, 'any');
  assert.ok(fs.existsSync(path.join(ROOT, baseManifest.icon)), 'icon file exists');
  const panelFile = path.join(ROOT, 'panel.html');
  assert.ok(fs.existsSync(panelFile), 'panel file exists');
  const panelHtml = fs.readFileSync(panelFile, 'utf8');
  assert.ok(Buffer.byteLength(panelHtml) <= 512 * 1024, 'panel is at most 512 KB');
  assert.ok(!/<script\b[^>]*\bsrc=/i.test(panelHtml), 'panel has no external script');
  assert.ok(!/<link\b[^>]*\bhref=/i.test(panelHtml), 'panel has no external stylesheet');
  assert.ok(!/(?:src|href)=["']https?:/i.test(panelHtml), 'panel loads no remote URLs');
  assert.doesNotMatch(panelHtml, /above this panel/i, 'panel copy does not assume a detail-dialog placement');
  assert.doesNotMatch(panelHtml, /Test button above/i, 'panel copy points at the Extensions page, not a host button above');
  assert.match(panelHtml, /Extensions page/, 'panel copy tells the user where the SideTone controls live');
  // Bundled virtual camera and its source/licences must be in the repo.
  for (const rel of [
    'virtualcam/bin/obs-virtualcam-module64.dll',
    'virtualcam/bin/obs-virtualcam-module32.dll',
    'virtualcam/bin/camera-fx-vcam-writer.exe',
    'virtualcam/bin/camera-fx-vcam-setup.exe',
    'virtualcam/bin/placeholder.png',
    'virtualcam/README.md',
    'virtualcam/THIRD-PARTY-NOTICES.md',
    'virtualcam/install-vcam.cmd',
    'virtualcam/obs-studio/COPYING',
    'virtualcam/obs-studio/deps/libdshowcapture/src/COPYING',
    'scripts/build-virtualcam.ps1',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} exists`);
  }
  assert.equal(baseManifest.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
});

test('manifest rejects missing or invalid identity fields', () => {
  expectInvalid(mutated((m) => delete m.id), 'id');
  expectInvalid(mutated((m) => { m.id = 'Bad_ID'; }), 'id');
  expectInvalid(mutated((m) => delete m.name), 'name');
  expectInvalid(mutated((m) => { m.name = '  '; }), 'name');
  expectInvalid(mutated((m) => { m.version = '0.1'; }), 'version');
  expectInvalid(mutated((m) => delete m.description), 'description');
});

test('manifest rejects unsafe or missing entry, icon and unknown fields', () => {
  expectInvalid(mutated((m) => { m.entry = '../escape.mjs'; }), 'entry');
  expectInvalid(mutated((m) => { m.entry = 'C:/tmp/main.mjs'; }), 'entry');
  expectInvalid(mutated((m) => { m.entry = '/abs/main.mjs'; }), 'entry');
  expectInvalid(mutated((m) => delete m.icon), 'icon');
  expectInvalid(mutated((m) => { m.icon = 'assets\\icon.png'; }), 'icon');
  assert.equal(validateManifest(mutated((m) => { m.panel = 'panel.html'; })).ok, true);
  assert.equal(validateManifest(mutated((m) => { m.panel = '../escape.html'; })).ok, false);
  assert.equal(validateManifest(mutated((m) => { m.panel = 'C:/tmp/panel.html'; })).ok, false);
  assert.equal(validateManifest(mutated((m) => { m.panel = 'panel.txt'; })).ok, false);
  // The real branch validator rejects unknown fields.
  expectInvalid(mutated((m) => { m['x-perSound'] = {}; }), 'x-perSound is not allowed');
  assert.equal(safePackagePath('overlay/engine.js'), true);
  assert.equal(safePackagePath('a/../b'), false);
});

test('manifest rejects bad permissions, triggers, sounds and settings', () => {
  expectInvalid(mutated((m) => { m.permissions = 'obs'; }), 'permissions');
  expectInvalid(mutated((m) => { m.permissions = ['obs']; }), 'permissions[0]');
  expectInvalid(mutated((m) => { m.permissions[0].name = 'camera'; }), 'permissions[0].name');
  expectInvalid(mutated((m) => { m.permissions[0].reason = ''; }), 'reason');
  expectInvalid(mutated((m) => { m.permissions[0].reason = 'two\nlines'; }), 'one line');
  expectInvalid(mutated((m) => { m.permissions.push({ name: 'obs', reason: 'again' }); }), 'duplicates');
  expectInvalid(mutated((m) => { m.triggers = 'sound.play'; }), 'triggers');
  expectInvalid(mutated((m) => { m.triggers = ['sound.stop']; }), 'sound.stop');
  expectInvalid(mutated((m) => { m.triggers = ['sound.play', 'sound.play']; }), 'used more than once');
  expectInvalid(mutated((m) => { m.sounds = 3; }), 'sounds');
  expectInvalid(mutated((m) => { m.secrets = 'obsPassword'; }), 'secrets');
  expectInvalid(mutated((m) => { m.secrets = [{ name: 'Obs Password', title: 'x' }]; }), 'secrets[0].name');
  expectInvalid(mutated((m) => { m.secrets = [{ name: 'obsPassword', title: '' }]; }), 'secrets[0].title');
  expectInvalid(mutated((m) => { m.secrets.push({ name: 'obs-password', title: 'again' }); }), 'used more than once');
  expectInvalid(mutated((m) => { m.settings = null; }), 'settings');
  expectInvalid(mutated((m) => { m.settings = { type: 'string', properties: {} }; }), 'settings');
  expectInvalid(mutated((m) => { m.settings.properties.obsUrl = 'ws://127.0.0.1:4455'; }), 'properties.obsUrl');
  expectInvalid(mutated((m) => { m.soundSettings = { type: 'string' }; }), 'soundSettings');
  // The branch allows an empty permission list for extensions that need no access.
  assert.equal(validateManifest(mutated((m) => { m.permissions = []; })).ok, true);
});

test('settings schema describes every action and all flat settings fields', async () => {
  let actionIds = ['flashbang', 'element-of-surprise', 'naruto-disappear', 'wood-log', 'instant-transmission', 'emergency-meeting', 'za-warudo', 'you-died', 'fake-bsod', 'rage-quit', 'anime-power-up', 'buffering', 'censored', 'shock-punch-in', 'boss-intro', 'togi-sunflower'];
  const actionsFile = path.join(ROOT, 'dist', 'core', 'actions.js');
  if (fs.existsSync(actionsFile)) {
    const mod = await import(pathToFileURL(actionsFile).href);
    actionIds = mod.ACTION_IDS;
  }
  const schema = baseManifest.settings;
  assert.deepEqual(schema.properties.testAction.enum, actionIds);
  const soundSchema = baseManifest.soundSettings;
  assert.deepEqual(soundSchema.properties.action.enum, [...actionIds, 'custom'], 'all 16 built-in actions plus Custom Effect');
  assert.equal(soundSchema.properties.preset.type, 'string');
  assert.equal(soundSchema.properties.preset.maxLength, 40);
  assert.equal(soundSchema.properties.overlayOffsetMs.minimum, -500);
  assert.equal(soundSchema.properties.overlayOffsetMs.maximum, 500);
  assert.equal(soundSchema.properties.overlayOffsetMs.default, undefined, 'an empty timing field must not override preset timing');
  for (const [key, field] of Object.entries(soundSchema.properties)) {
    assert.ok(field.title && field.description, `${key} has a title and description`);
    assert.ok(['string', 'number', 'integer', 'boolean'].includes(field.type), `${key} has a supported type`);
  }
  for (const key of ['durationMs', 'flashOpacity', 'flashPulses', 'hideSeconds', 'bossName', 'censoredBox.x', 'censoredBox.y', 'censoredBox.w', 'censoredBox.h']) {
    assert.ok(soundSchema.properties[key], `soundSettings has ${key}`);
  }
  const expectedSettings = ['obsUrl', 'obsScene', 'cameraSource', 'overlayInputName', 'overlayWidth', 'overlayHeight', 'overlayPort', 'flashbangEnabled', 'flashMaxOpacity', 'flashPulses', 'flashCooldownMs', 'maxDurationMs', 'overlayOffsetMs', 'cleanPlateFile', 'autoStartVirtualCam', 'bossName', 'testAction'];
  assert.deepEqual(Object.keys(schema.properties).sort(), [...expectedSettings].sort());
  assert.equal(schema.properties.obsPasswordFile, undefined, 'the OBS password moved to the host secret store');
  const flash = schema.properties.flashMaxOpacity;
  assert.equal(flash.maximum, 0.65);
  assert.match(schema.properties.flashbangEnabled.description, /photosensitivity/i);
  assert.equal(schema.properties.flashbangEnabled.default, false);
  assert.equal(schema.properties.flashCooldownMs.minimum, 1200);
  assert.equal(schema.properties.flashPulses.maximum, 2);
});

test('index validation accepts the #22 shape and rejects bad entries', () => {
  const good = fixtureIndex('a'.repeat(64));
  assert.deepEqual(validateIndex(good).errors, []);
  assert.equal(validateIndex({ ...good, schemaVersion: 2 }).ok, false);
  assert.equal(validateIndex({ schemaVersion: 1, extensions: {} }).ok, false);
  assert.equal(validateIndex(fixtureIndex('not-a-hash')).ok, false);
  assert.equal(validateIndex(fixtureIndex('a'.repeat(64), '0.1.0', { releaseTag: '0.1.0' })).ok, false);
  assert.equal(validateIndex(fixtureIndex('a'.repeat(64), '0.1.0', { asset: 'other.zip' })).ok, false);
  assert.equal(validateIndex(fixtureIndex('a'.repeat(64), '0.1.0', { repo: 'not-a-repo' })).ok, false);
  assert.equal(validateIndex(fixtureIndex('a'.repeat(64), '0.1.0', { asset: '../evil.zip' })).ok, false);

  if (fs.existsSync(indexFile)) {
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    const entry = index.extensions?.[0];
    if (entry && /^[0-9a-f]{64}$/.test(entry.sha256)) {
      assert.deepEqual(validateIndex(index).errors, []);
    }
  }
});

test('verifyPackage accepts a matching zip and rejects bad hashes, versions and missing files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camera-fx-pkg-'));
  try {
    const entries = {
      [MANIFEST_FILE]: JSON.stringify(baseManifest),
      'main.mjs': 'export async function activate() { return {}; }\n',
      'icon.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      'panel.html': '<!doctype html><title>panel</title>',
      'overlay/overlay.html': '<!doctype html><title>overlay</title>',
    };
    const zip = makeZip(dir, entries);
    const hash = sha256(zip);
    const index = fixtureIndex(hash);
    const ok = verifyPackage(zip, { index, expectedVersion: baseManifest.version, expectedSha256: hash });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.ok, true);
    assert.equal(ok.manifest.id, 'sidetone-camera-fx');
    assert.equal(ok.sha256, hash);
    assert.match(summarizeVerification(ok), new RegExp(`^OK sidetone-camera-fx@${baseManifest.version.replace(/\./g, '\\.')} sha256=`));

    assert.equal(verifyPackage(zip, { index, expectedSha256: 'b'.repeat(64) }).ok, false);
    assert.equal(verifyPackage(zip, { index: fixtureIndex('b'.repeat(64)) }).ok, false);
    assert.equal(verifyPackage(zip, { expectedVersion: '9.9.9' }).ok, false);
    assert.equal(verifyPackage(zip, { index: { ...index, extensions: [] } }).ok, false);

    const noManifest = makeZip(dir, { 'main.mjs': entries['main.mjs'] });
    const noManifestResult = verifyPackage(noManifest, { expectedSha256: sha256(noManifest) });
    assert.equal(noManifestResult.ok, false);
    assert.ok(noManifestResult.errors.some((e) => e.includes('manifest')));

    const missingEntry = makeZip(dir, {
      [MANIFEST_FILE]: JSON.stringify(baseManifest),
      'icon.png': entries['icon.png'],
    });
    const missingResult = verifyPackage(missingEntry, { expectedSha256: sha256(missingEntry) });
    assert.equal(missingResult.ok, false);
    assert.ok(missingResult.errors.some((e) => e.includes('entry') && e.includes('missing')));

    const missingIcon = makeZip(dir, {
      [MANIFEST_FILE]: JSON.stringify(baseManifest),
      'main.mjs': entries['main.mjs'],
    });
    const missingIconResult = verifyPackage(missingIcon, { expectedSha256: sha256(missingIcon) });
    assert.equal(missingIconResult.ok, false);
    assert.ok(missingIconResult.errors.some((e) => e.includes('icon') && e.includes('missing')));

    const panelManifest = { ...baseManifest, panel: 'panel.html' };
    const missingPanel = makeZip(dir, {
      [MANIFEST_FILE]: JSON.stringify(panelManifest),
      'main.mjs': entries['main.mjs'],
      'icon.png': entries['icon.png'],
    });
    const missingPanelResult = verifyPackage(missingPanel);
    assert.equal(missingPanelResult.ok, false);
    assert.ok(missingPanelResult.errors.some((e) => e.includes('panel') && e.includes('missing')));
    const panelOk = makeZip(dir, {
      [MANIFEST_FILE]: JSON.stringify(panelManifest),
      'main.mjs': entries['main.mjs'],
      'icon.png': entries['icon.png'],
      'panel.html': '<!doctype html><title>panel</title>',
    });
    assert.equal(verifyPackage(panelOk).ok, true);

    const broken = path.join(dir, 'broken.zip');
    fs.writeFileSync(broken, 'not a zip');
    assert.equal(verifyPackage(broken).ok, false);
    assert.equal(verifyPackage(path.join(dir, 'nope.zip')).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('built release package verifies against the repo index when present', () => {
  const zip = path.join(ROOT, 'release', `${baseManifest.id}-${baseManifest.version}.zip`);
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const entry = index.extensions.find((candidate) => candidate.id === baseManifest.id);
  if (!fs.existsSync(zip)) {
    // The package is produced by `npm run package:release`; the fixture tests above cover the verifier.
    assert.ok(entry, 'index entry exists');
    return;
  }
  assert.ok(entry && /^[0-9a-f]{64}$/.test(entry.sha256), 'index has the real sha256 after packaging');
  const result = verifyPackage(zip, { index, expectedVersion: baseManifest.version });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(`${zip}.sha256`, 'utf8').trim(), `${result.sha256}  ${path.basename(zip)}`);
});
