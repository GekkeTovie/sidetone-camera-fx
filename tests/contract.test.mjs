import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { startMockObs } from '../scripts/mock-obs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 2500, label = 'condition') {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(10);
  }
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

async function connectContractOverlay(overlayUrl) {
  const url = new URL(overlayUrl);
  const ws = new WebSocket(
    `ws://127.0.0.1:${url.port}/ws?role=overlay&token=${encodeURIComponent(url.searchParams.get('token') ?? '')}`,
  );
  const cues = [];
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message.type === 'cue' && typeof message.id === 'string') {
      cues.push(message);
      ws.send(JSON.stringify({ type: 'prepared', id: message.id }));
    } else if (message.type === 'start' && typeof message.id === 'string') {
      ws.send(JSON.stringify({ type: 'started', id: message.id }));
      setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'done', id: message.id }));
      }, 20);
    }
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'hello', role: 'overlay', version: 1 }));
  ws.send(JSON.stringify({ type: 'ready' }));
  await waitFor(() => cues.length >= 0, 200, 'overlay socket');
  await wait(60);
  return { ws, cues, close: () => { try { ws.close(); } catch { /* closed */ } } };
}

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
  assert.equal('obsPasswordFile' in defaults, false, 'no plain password file setting');
  const custom = normalizeExtensionSettings({ testAction: 'za-warudo', overlayPort: 9123, obsPasswordFile: 'sub/obs-pass.txt' });
  assert.equal(custom.testAction, 'za-warudo');
  assert.equal(custom.overlayPort, 9123);
  assert.equal('obsPasswordFile' in custom, false, 'old password file setting is ignored');
  const clamped = normalizeExtensionSettings({ testAction: 'bogus', overlayPort: 99999 });
  assert.equal(clamped.testAction, 'element-of-surprise');
  assert.equal(clamped.overlayPort, 65535);
});

test('main entry exports the real SideTone host functions onEnable, onDisable, onSignal and onPanelMessage', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  for (const name of ['onEnable', 'onDisable', 'onSignal', 'onPanelMessage']) {
    assert.equal(typeof mod[name], 'function', `entry exports ${name}`);
    assert.equal(typeof mod.default?.[name], 'function', `default export has ${name}`);
  }
  // Switching off without an enabled instance is a safe no-op.
  await mod.onDisable();
  assert.equal(await mod.onSignal({ type: 'sound.play', soundId: 'x' }, { choice: null }), false);
  assert.equal(await mod.onPanelMessage({ type: 'ready' }, {}), false);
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
  const secrets = new Map(Object.entries(overrides.secrets ?? {}));
  return {
    logs,
    secrets,
    context: {
      id: 'sidetone-camera-fx',
      version: '0.5.0',
      directory: dir,
      dataDirectory: path.join(dir, 'extension-data'),
      settings: overrides.settings ?? {},
      permissions: {
        list: Object.freeze([...permissions]),
        has: (name) => permissions.includes(name),
      },
      log: (message) => logs.push(String(message)),
      getSecret: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      setSecret: async (key, value) => { secrets.set(key, value); },
      deleteSecret: async (key) => { secrets.delete(key); },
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

test('contract host onEnable validates folder, assets and clean plate with known codes', async () => {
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
    await mod.onDisable();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contract host reads the OBS password from the host secret store and handles panel messages', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  const dir = makeExtensionDir();
  const obs = await startMockObs({ scenes: ['Main'], password: 'host-secret' });
  try {
    const ctx = contractContext(dir, {
      settings: { obsUrl: `ws://127.0.0.1:${obs.port}` },
      secrets: { 'obs-password': 'host-secret' },
    });
    await mod.onEnable(ctx.context);

    const posted = [];
    const panelContext = { ...ctx.context, post: (message) => { posted.push(message); return true; } };
    await mod.onPanelMessage({ type: 'ready' }, panelContext);
    const readyState = posted.at(-1);
    assert.equal(readyState.type, 'state');
    assert.equal(readyState.payload.hasPassword, true);
    assert.equal(readyState.payload.version, '0.5.0');
    assert.match(readyState.payload.overlayUrl, /^http:\/\/127\.0\.0\.1:\d+\/overlay\.html\?token=/);
    assert.equal(readyState.payload.status.state, 'ready');

    assert.equal(await mod.onPanelMessage({ type: 'setObsPassword', payload: { password: 'new-secret' } }, panelContext), true);
    assert.equal(ctx.secrets.get('obs-password'), 'new-secret');
    assert.ok(posted.some((message) => message.type === 'notice' && message.payload?.kind === 'ok' && /stored/i.test(message.payload?.message)));
    assert.equal(posted.at(-1).payload.hasPassword, true);

    await assert.rejects(
      () => mod.onPanelMessage({ type: 'setObsPassword', payload: { password: '' } }, panelContext),
      (error) => error.code === 'INVALID_CONFIG',
    );
    assert.equal(await mod.onPanelMessage({ type: 'clearObsPassword' }, panelContext), true);
    assert.equal(ctx.secrets.has('obs-password'), false);
    assert.equal(posted.at(-1).payload.hasPassword, false);
    assert.equal(await mod.onPanelMessage({ type: 'unknown' }, panelContext), false);
    await mod.onDisable();
  } finally {
    await obs.close();
    await mod.onDisable();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contract host runs a chosen test sound choice and the panel test action', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'dist', 'extension', 'entry.js')).href);
  const dir = makeExtensionDir();
  const obs = await startMockObs({ scenes: ['Main'] });
  let overlay = null;
  try {
    const ctx = contractContext(dir, { settings: { obsUrl: `ws://127.0.0.1:${obs.port}`, testAction: 'za-warudo' } });
    await mod.onEnable(ctx.context);
    const posted = [];
    const panelContext = { ...ctx.context, post: (message) => { posted.push(message); return true; } };
    await mod.onPanelMessage({ type: 'ready' }, panelContext);
    const overlayUrl = posted.at(-1).payload.overlayUrl;
    overlay = await connectContractOverlay(overlayUrl);
    await wait(80);

    const testSignal = { type: 'sound.play', soundId: 'test', name: 'Test', tags: [], volume: 0.8, source: 'ui', timestamp: Date.now() };
    const chosen = await mod.onSignal(testSignal, {
      ...ctx.context,
      choice: { action: 'you-died', durationMs: 1500 },
      test: true,
    });
    assert.equal(chosen, true, 'test signal with a chosen sound choice runs that choice');
    const chosenCue = await waitFor(() => overlay.cues.find((cue) => cue.actionId === 'you-died'), 2500, 'chosen test cue');
    assert.ok(chosenCue.durationMs >= 100 && chosenCue.durationMs <= 15000);
    await wait(80);

    const fallback = await mod.onSignal(testSignal, { ...ctx.context, choice: null, test: true });
    assert.equal(fallback, true, 'test signal without choice falls back to testAction');
    await waitFor(() => overlay.cues.find((cue) => cue.actionId === 'za-warudo'), 2500, 'fallback test cue');
    await wait(80);

    const before = overlay.cues.length;
    await mod.onPanelMessage({ type: 'test', payload: {} }, panelContext);
    await waitFor(() => overlay.cues.length > before && overlay.cues.at(-1).actionId === 'za-warudo', 2500, 'panel test cue');
    assert.ok(posted.some((message) => message.type === 'notice' && message.payload?.kind === 'ok'));
    await mod.onDisable();
  } finally {
    overlay?.close();
    await obs.close();
    await mod.onDisable();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release manifest matches upstream extensions-infrastructure 1.2.0: no panel field, secrets and soundSettings schema', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidetone-extension.json'), 'utf8'));
  const allowed = ['id', 'name', 'version', 'description', 'icon', 'entry', 'permissions', 'triggers', 'sounds', 'settings', 'soundSettings', 'secrets'];
  assert.deepEqual(Object.keys(manifest).filter((key) => !allowed.includes(key)), []);
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  assert.equal('panel' in manifest, false, 'panel is a fork-only field; upstream 1.2.0 rejects it');
  assert.ok(Array.isArray(manifest.secrets) && manifest.secrets.some((secret) => secret.name === 'obs-password'));
  assert.equal(manifest.settings.properties.obsPasswordFile, undefined);
  assert.equal(manifest.soundSettings.type, 'object');
  assert.equal(manifest.soundSettings.additionalProperties, false);
  assert.ok(Array.isArray(manifest.soundSettings.properties.action.enum));
  for (const name of ['obs', 'local-overlay']) {
    assert.ok(manifest.permissions.some((perm) => perm.name === name && typeof perm.reason === 'string'));
  }
});
