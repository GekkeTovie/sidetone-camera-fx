import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadSettings() {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'settings.js')).href);
  return mod;
}

test('real-contract choice shape { action, ...flat options } normalizes to the engine choice', async () => {
  const { normalizeContractChoice } = await loadSettings();
  const mapped = normalizeContractChoice({
    action: 'you-died',
    durationMs: 3000,
    flashOpacity: 0.3,
    unknown: 'drop me',
  });
  assert.deepEqual(mapped, { actionId: 'you-died', options: { durationMs: 3000 } });

  const flash = normalizeContractChoice({ action: 'flashbang', flashOpacity: 0.4, flashPulses: 9 });
  assert.deepEqual(flash, { actionId: 'flashbang', options: { flashOpacity: 0.4, flashPulses: 2 } });

  const boss = normalizeContractChoice({ action: 'boss-intro', bossName: '  THE BOSS  ' });
  assert.deepEqual(boss, { actionId: 'boss-intro', options: { bossName: 'THE BOSS' } });

  const censored = normalizeContractChoice({
    action: 'censored',
    'censoredBox.x': 0.1,
    'censoredBox.y': 0.2,
    'censoredBox.w': 0.3,
    'censoredBox.h': 0.4,
  });
  assert.deepEqual(censored, { actionId: 'censored', options: { censoredBox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } } });

  assert.equal(normalizeContractChoice({ action: 'not-an-action' }), null);
  assert.equal(normalizeContractChoice(null), null);
});

test('legacy { actionId, options } and { actionId } choices still normalize', async () => {
  const { normalizeContractChoice } = await loadSettings();
  assert.deepEqual(normalizeContractChoice({ actionId: 'fake-bsod' }), { actionId: 'fake-bsod' });
  assert.deepEqual(normalizeContractChoice({ actionId: 'element-of-surprise', options: { durationMs: 1500 } }), {
    actionId: 'element-of-surprise',
    options: { durationMs: 1500 },
  });
  assert.equal(normalizeContractChoice({ actionId: 'bogus' }), null);
});

test('settings carry the Test button action and the optional overlay port', async () => {
  const { normalizeExtensionSettings } = await loadSettings();
  const defaults = normalizeExtensionSettings({});
  assert.equal(defaults.testAction, 'element-of-surprise');
  assert.equal(defaults.overlayPort, 0);
  const custom = normalizeExtensionSettings({ testAction: 'za-warudo', overlayPort: 9123 });
  assert.equal(custom.testAction, 'za-warudo');
  assert.equal(custom.overlayPort, 9123);
  const clamped = normalizeExtensionSettings({ testAction: 'bogus', overlayPort: 99999 });
  assert.equal(clamped.testAction, 'element-of-surprise');
  assert.equal(clamped.overlayPort, 65535);
});

test('main entry exports the real SideTone host functions onEnable, onDisable and onSignal', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  for (const name of ['onEnable', 'onDisable', 'onSignal']) {
    assert.equal(typeof mod[name], 'function', `entry exports ${name}`);
    assert.equal(typeof mod.default?.[name], 'function', `default export has ${name}`);
  }
  // Switching off without an enabled instance is a safe no-op.
  await mod.onDisable();
  assert.equal(await mod.onSignal({ type: 'sound.play', soundId: 'x' }, { choice: null }), false);
});

test('release manifest matches the branch contract: no unknown fields and soundSettings schema', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidetone-extension.json'), 'utf8'));
  const allowed = ['id', 'name', 'version', 'description', 'icon', 'entry', 'permissions', 'triggers', 'sounds', 'settings', 'soundSettings'];
  assert.deepEqual(Object.keys(manifest).filter((key) => !allowed.includes(key)), []);
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  assert.equal(manifest.soundSettings.type, 'object');
  assert.equal(manifest.soundSettings.additionalProperties, false);
  assert.ok(Array.isArray(manifest.soundSettings.properties.action.enum));
  for (const name of ['obs', 'local-overlay']) {
    assert.ok(manifest.permissions.some((perm) => perm.name === name && typeof perm.reason === 'string'));
  }
});
