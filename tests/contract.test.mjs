import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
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
  assert.equal(defaults.obsPasswordFile, '');
  const custom = normalizeExtensionSettings({ testAction: 'za-warudo', overlayPort: 9123, obsPasswordFile: 'sub/obs-pass.txt' });
  assert.equal(custom.testAction, 'za-warudo');
  assert.equal(custom.overlayPort, 9123);
  assert.equal(custom.obsPasswordFile, 'obs-pass.txt');
  assert.equal(normalizeExtensionSettings({ obsPasswordFile: '../secret.txt' }).obsPasswordFile, 'secret.txt');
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

function makeExtensionDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camera-fx-contract-'));
  fs.mkdirSync(path.join(dir, 'overlay'), { recursive: true });
  for (const name of ['overlay.html', 'overlay.js', 'overlay.css', 'engine.js']) {
    fs.copyFileSync(path.join(ROOT, 'src', 'overlay', name), path.join(dir, 'overlay', name));
  }
  return dir;
}

function contractContext(dir, overrides = {}) {
  const logs = [];
  const permissions = overrides.permissions ?? ['obs', 'local-overlay'];
  return {
    logs,
    context: {
      id: 'sidetone-camera-fx',
      version: '0.3.0',
      directory: dir,
      dataDirectory: path.join(dir, 'extension-data'),
      settings: overrides.settings ?? {},
      permissions: {
        list: Object.freeze([...permissions]),
        has: (name) => permissions.includes(name),
      },
      log: (message) => logs.push(String(message)),
    },
  };
}

test('contract host onEnable uses dataDirectory, permissions and log and returns needs_setup when a permission is missing', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  const dir = makeExtensionDir();
  try {
    const missing = contractContext(dir, { permissions: ['obs'] });
    const result = await mod.onEnable(missing.context);
    assert.deepEqual(result, { status: 'needs_setup' });
    assert.equal(await mod.onSignal({ type: 'sound.play', soundId: 'x' }, { choice: { action: 'flashbang' }, test: false }), false);

    const dead = await new Promise((resolve) => {
      const server = net.createServer();
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      });
    });
    const noObs = contractContext(dir, { settings: { obsUrl: `ws://127.0.0.1:${dead}` } });
    await assert.rejects(
      () => mod.onEnable(noObs.context),
      (error) => {
        assert.equal(error.code, 'OBS_NOT_CONNECTED');
        assert.equal(error.recoverable, true);
        assert.ok(!error.message.startsWith('OBS_NOT_CONNECTED'));
        return true;
      },
    );
    assert.ok(noObs.logs.some((line) => /OBS_NOT_CONNECTED|error/i.test(line)), 'enable failure is logged through context.log');
    await mod.onDisable();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contract host onEnable validates folder, assets, clean plate and OBS password file with known codes', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  const dir = makeExtensionDir();
  try {
    await assert.rejects(
      () => mod.onEnable({ ...contractContext(dir).context, directory: '' }),
      (error) => error.code === 'INVALID_CONFIG',
    );
    await assert.rejects(
      () => mod.onEnable({ ...contractContext(dir).context, directory: path.join(dir, 'nope') }),
      (error) => error.code === 'ASSET_MISSING',
    );
    await assert.rejects(
      () => mod.onEnable(contractContext(dir, { settings: { cleanPlateFile: 'missing-plate.jpg' } }).context),
      (error) => error.code === 'ASSET_MISSING',
    );
    await assert.rejects(
      () => mod.onEnable(contractContext(dir, { settings: { obsPasswordFile: 'missing-password.txt' } }).context),
      (error) => error.code === 'INVALID_CONFIG',
    );
    await mod.onDisable();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
