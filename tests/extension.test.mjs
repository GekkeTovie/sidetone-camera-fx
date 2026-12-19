// Extension runtime tests: the real shared CameraEngine + mock OBS + overlay
// WebSocket client, driven by the mock SideTone shell (sound.play, storage,
// permissions, status). Covers the extension contract in issues #19-#23.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startMockObs } from '../scripts/mock-obs.mjs';

const require = createRequire(import.meta.url);
const { createCameraFxExtension, activateCameraFxExtension } = require('../dist/extension/runtime.js');
const { adaptShellContext } = require('../dist/extension/shell-adapter.js');
const { createMockShell } = require('../dist/extension/mock-shell.js');
const { FileExtensionStorage, MemoryExtensionStorage } = require('../dist/extension/storage.js');
const { normalizeExtensionSettings, normalizePerSoundChoice, DEFAULT_EXTENSION_SETTINGS } = require('../dist/extension/settings.js');

const overlayDir = path.resolve('src/overlay');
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

async function connectOverlay(overlayUrl) {
  const url = new URL(overlayUrl);
  const wsUrl = `ws://127.0.0.1:${url.port}/ws?role=overlay&token=${encodeURIComponent(url.searchParams.get('token') ?? '')}`;
  const ws = new WebSocket(wsUrl);
  const messages = [];
  let autoPrepare = true;
  const send = (message) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    messages.push(message);
    if (message.type === 'cue' && autoPrepare) send({ type: 'prepared', id: message.id });
    if (message.type === 'start') send({ type: 'started', id: message.id });
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  send({ type: 'hello', role: 'overlay', version: 1 });
  send({ type: 'ready' });
  await waitFor(() => messages.some((entry) => entry.type === 'assets'), 1500, 'overlay assets');
  return {
    ws,
    messages,
    cues: () => messages.filter((entry) => entry.type === 'cue'),
    starts: () => messages.filter((entry) => entry.type === 'start'),
    send,
    close: () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
}

async function createEnv(t, options = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-ext-'));
  const dataDir = options.dataDir ?? path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const obsMock = await startMockObs({
    inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
    scenes: ['Main'],
    ...(options.obsOptions ?? {}),
  });
  const shell = await createMockShell({
    dir: path.resolve('.'),
    dataDir,
    permissions: options.permissions,
    settings: {
      obsUrl: options.obsUrl ?? obsMock.url,
      ...(options.settings ?? {}),
    },
    perSound: options.perSound ?? {},
    secrets: options.secrets ?? {},
  });
  if (options.storage) shell.context.storage = options.storage;
  const runtime = createCameraFxExtension(shell.context, { overlayDir });
  await runtime.activate();
  let overlay = null;
  let stopped = false;
  t.after(async () => {
    if (stopped) return;
    stopped = true;
    overlay?.close();
    try {
      await runtime.deactivate();
    } catch {
      /* ignore */
    }
    try {
      await obsMock.close();
    } catch {
      /* ignore */
    }
    await fsp.rm(root, { recursive: true, force: true });
  });
  return {
    root,
    dataDir,
    obsMock,
    shell,
    runtime,
    async openOverlay() {
      overlay = await connectOverlay(runtime.getOverlayUrl());
      await waitFor(() => runtime.getStatus().detail?.overlay?.ready === true, 2000, 'runtime sees overlay ready');
      return overlay;
    },
    get overlay() {
      return overlay;
    },
    async cleanup() {
      if (stopped) return;
      stopped = true;
      overlay?.close();
      await runtime.deactivate();
      await obsMock.close();
      await fsp.rm(root, { recursive: true, force: true });
    },
  };
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.setTimeout(400, () => req.destroy(new Error('timeout')));
  });
}

test('manifest/normalization: settings and per-sound options are clamped', () => {
  assert.equal(DEFAULT_EXTENSION_SETTINGS.flashbangEnabled, false, 'flashbang is opt-in');
  const settings = normalizeExtensionSettings({
    flashMaxOpacity: 0.99,
    flashPulses: 7,
    flashCooldownMs: 10,
    hideSeconds: 99,
    maxDurationMs: 999999,
    overlayOffsetMs: -9000,
    bossName: '  Stream Baas  ',
  });
  assert.equal(settings.flashMaxOpacity, 0.65);
  assert.equal(settings.flashPulses, 2);
  assert.equal(settings.flashCooldownMs, 1200);
  assert.equal(settings.maxDurationMs, 15000);
  assert.equal(settings.overlayOffsetMs, -500);
  assert.equal(settings.bossName, 'Stream Baas');

  const flash = normalizePerSoundChoice({
    actionId: 'flashbang',
    options: { flashOpacity: 0.99, flashPulses: 9, hideSeconds: 8, durationMs: 50 },
  });
  assert.equal(flash.actionId, 'flashbang');
  assert.equal(flash.options.flashOpacity, 0.65);
  assert.equal(flash.options.flashPulses, 2);
  assert.equal(flash.options.hideSeconds, undefined, 'hideSeconds is not valid for flashbang');
  assert.equal(flash.options.durationMs, 100);

  const hide = normalizePerSoundChoice({ actionId: 'instant-transmission', options: { hideSeconds: 20 } });
  assert.equal(hide.options.hideSeconds, 8);

  // Panel schema fields use flat censoredBox.x/y/w/h keys; storage uses a nested box.
  const flatBox = normalizePerSoundChoice({
    actionId: 'censored',
    options: { 'censoredBox.x': 0.1, 'censoredBox.y': 0.2, 'censoredBox.w': 0.3, 'censoredBox.h': 0.4 },
  });
  assert.deepEqual(flatBox.options.censoredBox, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  const nestedBox = normalizePerSoundChoice({ actionId: 'censored', options: { censoredBox: { x: 2, y: -1, w: 0, h: 0.5 } } });
  assert.equal(nestedBox.options, undefined, 'an invalid box is dropped');
  assert.equal(normalizePerSoundChoice({ actionId: 'does-not-exist' }), null);
  assert.equal(normalizePerSoundChoice(null), null);
});

test('activate connects OBS and starts the overlay server; sound.play plays the mapped action and reports latency', async (t) => {
  const env = await createEnv(t, {
    perSound: {
      's-surprise': { actionId: 'element-of-surprise' },
      's-flash': { actionId: 'flashbang', options: { flashOpacity: 0.95, flashPulses: 9 } },
    },
    settings: { flashbangEnabled: true },
  });
  const { runtime, shell, obsMock } = env;
  const status = runtime.getStatus();
  assert.equal(status.state, 'ready', `expected ready, got ${JSON.stringify(status)}`);
  assert.equal(status.code, 'OK');
  assert.match(runtime.getOverlayUrl(), /^http:\/\/127\.0\.0\.1:\d+\/overlay\.html\?token=/);
  assert.equal(status.detail.obs.status, 'connected');
  assert.ok(shell.statuses.some((entry) => entry.state === 'ready'), 'the shell received a ready status');

  const overlay = await env.openOverlay();

  // An unmapped sound does nothing: no cue, only an ignored log line.
  shell.emitSoundPlay({ soundId: 's-unbound', name: 'No effect', source: 'deck', timestamp: Date.now() });
  await waitFor(() => runtime.getLog().some((entry) => entry.soundId === 's-unbound' && entry.result === 'ignored'), 1000, 'ignored log');
  await wait(60);
  assert.equal(overlay.cues().length, 0, 'an unmapped sound never cues the overlay');

  // Mapped sound: overlay cue + start, latency log and status detail.
  shell.emitSoundPlay({ soundId: 's-surprise', name: 'Surprise', source: 'deck', timestamp: Date.now() });
  const cue = await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'element-of-surprise'), 2000, 'surprise cue');
  assert.equal(cue.number, 2);
  await waitFor(() => overlay.starts().some((entry) => entry.id === cue.id), 1500, 'surprise start');
  const startedLog = await waitFor(
    () => runtime.getLog().find((entry) => entry.soundId === 's-surprise' && entry.result === 'started' && typeof entry.latencyMs === 'number'),
    2000,
    'latency in the started log entry',
  );
  assert.ok(startedLog.latencyMs >= 0 && startedLog.latencyMs < 2000, `latency looks sane: ${startedLog.latencyMs}`);
  assert.equal(startedLog.source, 'deck');
  assert.ok(shell.logs.some((entry) => entry.soundId === 's-surprise' && typeof entry.latencyMs === 'number'), 'latency is reported to the shell log');
  await waitFor(() => typeof runtime.getStatus().detail?.latencyMs === 'number', 1500, 'latency in status detail');
  assert.ok(shell.statuses.some((entry) => typeof entry.detail?.latencyMs === 'number'), 'shell got latency status');

  // Per-sound flashbang overrides are clamped before they reach the overlay.
  overlay.send({ type: 'done', id: cue.id });
  await waitFor(() => runtime.getStatus().detail?.overlay?.ready === true, 1000, 'overlay still ready');
  shell.emitSoundPlay({ soundId: 's-flash', name: 'Flash', source: 'hotkey', timestamp: Date.now() });
  const flashCue = await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'flashbang'), 2000, 'flashbang cue');
  assert.ok(flashCue.params.flashMaxOpacity <= 0.65, `flash opacity clamped, got ${flashCue.params.flashMaxOpacity}`);
  assert.ok(flashCue.params.flash.opacity === undefined || flashCue.params.flash.maxOpacity <= 0.65);
  assert.ok(flashCue.params.flashPulses <= 2, `flash pulses clamped, got ${flashCue.params.flashPulses}`);

  // No forbidden OBS requests were sent.
  for (const request of obsMock.requests) {
    assert.ok(!/^(SetCurrentProgramScene|RemoveSceneItem|SetSceneItemEnabled|Toggle)/.test(request.requestType), `forbidden request ${request.requestType}`);
  }
});

test('test trigger goes through the same path; flashbang stays blocked until enabled', async (t) => {
  const env = await createEnv(t, {
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  const { runtime, shell } = env;
  const overlay = await env.openOverlay();

  const blocked = await runtime.testTrigger({ soundId: 's-unbound', actionId: 'flashbang' });
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.reason, 'disabled');
  await wait(40);
  assert.equal(overlay.cues().length, 0, 'a disabled flashbang never cues the overlay');

  await runtime.handlePanelMessage({ type: 'sidetone:setSettings', settings: { flashbangEnabled: true } });
  const flash = await runtime.testTrigger({ soundId: 's-unbound', actionId: 'flashbang' });
  assert.equal(flash.accepted, true, `flash test accepted: ${JSON.stringify(flash)}`);
  const flashCue = await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'flashbang'), 1500, 'flash test cue');
  assert.equal(flashCue.number, 1);
  overlay.send({ type: 'done', id: flashCue.id });

  const bySound = await runtime.testTrigger({ soundId: 's-surprise' });
  assert.equal(bySound.accepted, true);
  await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'element-of-surprise'), 1500, 'test by sound cue');
  const testLogs = runtime.getLog().filter((entry) => entry.result === 'test');
  assert.ok(testLogs.some((entry) => entry.actionId === 'flashbang'), 'test trigger is logged');
  assert.ok(shell.logs.some((entry) => entry.result === 'test' && entry.actionId === 'element-of-surprise'));
  assert.ok(testLogs.every((entry) => entry.source === 'ui'), 'test trigger uses a confirmed sound.play source');
});

test('permissions: refusing obs or local-overlay opens no OBS connection and no port', async (t) => {
  const refusedObs = await createEnv(t, {
    permissions: { obs: false, 'local-overlay': true },
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  const statusObs = refusedObs.runtime.getStatus();
  assert.equal(statusObs.state, 'needs_setup');
  assert.equal(statusObs.code, 'PERMISSION_DENIED');
  assert.equal(refusedObs.runtime.getOverlayUrl(), '');
  assert.equal(refusedObs.obsMock.requests.length, 0, 'no OBS request without the obs permission');
  refusedObs.shell.emitSoundPlay({ soundId: 's-surprise', source: 'deck', timestamp: Date.now() });
  await wait(80);
  assert.equal(refusedObs.obsMock.requests.length, 0, 'still no OBS traffic while permission is refused');
  assert.equal(refusedObs.runtime.getLog().length, 0, 'no trigger is processed without permission');
  await refusedObs.cleanup();

  const refusedOverlay = await createEnv(t, {
    permissions: { obs: true, 'local-overlay': false },
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  const statusOverlay = refusedOverlay.runtime.getStatus();
  assert.equal(statusOverlay.state, 'needs_setup');
  assert.equal(statusOverlay.code, 'PERMISSION_DENIED');
  assert.equal(refusedOverlay.runtime.getOverlayUrl(), '', 'no overlay URL: no port was opened');
  assert.equal(refusedOverlay.obsMock.requests.length, 0, 'no OBS connection when local-overlay is refused');
  await refusedOverlay.cleanup();

  // Missing permissions object means denied, never silent grant.
  const shell = await createMockShell({ dir: path.resolve('.'), dataDir: await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-perm-')) });
  delete shell.context.permissions;
  const adapted = adaptShellContext(shell.context);
  assert.deepEqual(await adapted.permissions(), { obs: false, 'local-overlay': false });
  assert.throws(() => adaptShellContext({}), /extension\.id/);
});

test('OBS errors: wrong password is OBS_AUTH_FAILED, closed OBS is OBS_NOT_CONNECTED, both recoverable', async (t) => {
  const wrong = await createEnv(t, {
    obsOptions: { password: 'geheim' },
    secrets: {},
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  await waitFor(() => wrong.runtime.getStatus().state === 'error', 2500, 'auth error status');
  const authStatus = wrong.runtime.getStatus();
  assert.equal(authStatus.code, 'OBS_AUTH_FAILED', `auth status: ${JSON.stringify(authStatus)}`);
  assert.equal(authStatus.recoverable, true);
  assert.ok(wrong.shell.statuses.some((entry) => entry.code === 'OBS_AUTH_FAILED'));
  await wrong.cleanup();

  // OBS closed: point at a port that was just closed.
  const closed = await startMockObs({});
  const deadUrl = closed.url;
  await closed.close();
  const env = await createEnv(t, {
    obsUrl: deadUrl,
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  await waitFor(() => env.runtime.getStatus().state === 'error', 3500, 'closed OBS error status');
  const closedStatus = env.runtime.getStatus();
  assert.equal(closedStatus.code, 'OBS_NOT_CONNECTED', `closed status: ${JSON.stringify(closedStatus)}`);
  assert.equal(closedStatus.recoverable, true);
  // A test trigger while OBS is down returns a clean error, no crash.
  const result = await env.runtime.testTrigger({ soundId: 's-surprise' });
  assert.equal(result.accepted, false);
  assert.equal(result.reason, 'unavailable');
  assert.ok(env.runtime.getLog().some((entry) => entry.result === 'error'));
});

test('OBS closed while active: status turns to error and a sound trigger does nothing', async (t) => {
  const env = await createEnv(t, {
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  const overlay = await env.openOverlay();
  assert.equal(env.runtime.getStatus().state, 'ready');
  await env.obsMock.close();
  await waitFor(() => env.runtime.getStatus().state === 'error', 2500, 'error after OBS closed');
  assert.equal(env.runtime.getStatus().code, 'OBS_NOT_CONNECTED');
  const result = await env.runtime.testTrigger({ soundId: 's-surprise' });
  assert.equal(result.accepted, false);
  await wait(80);
  assert.equal(overlay.cues().length, 0, 'no cue after OBS vanished');
  env.obsMock.close = async () => {};
});

test('deactivate mid-overlay closes the overlay server, overlay socket and OBS, and ignores later events', async (t) => {
  const env = await createEnv(t, {
    perSound: { 's-warudo': { actionId: 'za-warudo' } },
  });
  const { runtime, shell, obsMock } = env;
  const overlay = await env.openOverlay();
  const closed = new Promise((resolve) => overlay.ws.once('close', () => resolve(true)));

  shell.emitSoundPlay({ soundId: 's-warudo', name: 'Time Stop', source: 'deck', timestamp: Date.now() });
  const cue = await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'za-warudo'), 2000, 'za warudo cue');
  await waitFor(() => overlay.starts().some((entry) => entry.id === cue.id), 1500, 'za warudo start');

  const overlayUrl = runtime.getOverlayUrl();
  const port = new URL(overlayUrl).port;
  const overlayPath = new URL(overlayUrl).pathname + new URL(overlayUrl).search;
  assert.equal(await httpGet(`http://127.0.0.1:${port}${overlayPath}`), 200, 'overlay page served before deactivate');

  await runtime.deactivate();
  assert.equal(runtime.getStatus().state, 'off');
  assert.ok(shell.statuses.at(-1).state === 'off', 'shell received off status');
  await Promise.race([closed, wait(1500).then(() => { throw new Error('overlay socket did not close on deactivate'); })]);
  await assert.rejects(() => httpGet(`http://127.0.0.1:${port}${overlayPath}`), 'overlay server port is closed after deactivate');

  const requestsBefore = obsMock.requests.length;
  shell.emitSoundPlay({ soundId: 's-warudo', source: 'deck', timestamp: Date.now() });
  await wait(120);
  assert.equal(obsMock.requests.length, requestsBefore, 'no OBS requests after deactivate');
  assert.ok(!runtime.getLog().some((entry) => entry.soundId === 's-warudo' && entry.source === 'deck' && entry.result === 'started' && entry.at > Date.now() - 80), 'events after deactivate are ignored');

  // Disable via shell lifecycle also deactivates.
  const env2 = await createEnv(t, { perSound: { 's-surprise': { actionId: 'element-of-surprise' } } });
  assert.equal(env2.runtime.getStatus().state, 'ready');
  env2.shell.disable();
  await waitFor(() => env2.runtime.getStatus().state === 'off', 2000, 'lifecycle disable');
  await env2.cleanup();
});

test('per-sound choices survive a restart through extensions.json and never touch library.json', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-persist-'));
  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const obsMock = await startMockObs({ inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }] });
  t.after(() => obsMock.close());

  const storage = new FileExtensionStorage({ dataDir });
  assert.equal(await storage.getSettings(), null);
  assert.deepEqual(await storage.getPerSound(), {});
  await storage.setSettings({ obsUrl: obsMock.url, flashbangEnabled: false });
  await storage.setPerSound('s-surprise', { actionId: 'element-of-surprise' });
  await storage.setPerSound('s-flash', { actionId: 'flashbang', options: { flashOpacity: 0.9, flashPulses: 5 } });
  await storage.setSecret('obsPassword', 'lokaal');
  assert.equal(await storage.getSecret('obsPassword'), 'lokaal');

  const doc = JSON.parse(fs.readFileSync(path.join(dataDir, 'extensions.json'), 'utf8'));
  assert.equal(doc.schemaVersion, 1);
  assert.ok(doc.extensions['sidetone-camera-fx'].perSound['s-surprise']);
  assert.equal(doc.extensions['sidetone-camera-fx'].perSound['s-flash'].options.flashOpacity, 0.65, 'stored values are clamped');
  assert.equal(fs.existsSync(path.join(dataDir, 'library.json')), false, 'library.json is untouched');
  assert.ok(!fs.readFileSync(path.join(dataDir, 'extensions.json'), 'utf8').includes('library'));

  // New runtime with a fresh storage instance reads the same choices and triggers.
  const shell = await createMockShell({ dir: path.resolve('.'), dataDir });
  shell.context.storage = new FileExtensionStorage({ dataDir });
  const runtime = createCameraFxExtension(shell.context, { overlayDir });
  await runtime.activate();
  assert.equal(runtime.getStatus().state, 'ready');
  const overlay = await connectOverlay(runtime.getOverlayUrl());
  shell.emitSoundPlay({ soundId: 's-surprise', source: 'deck', timestamp: Date.now() });
  const cue = await waitFor(() => overlay.cues().find((entry) => entry.actionId === 'element-of-surprise'), 2000, 'cue after restart');
  assert.ok(cue);
  overlay.close();
  await runtime.deactivate();
  assert.equal(runtime.getStatus().state, 'off');
  assert.equal(runtime.getStatus().message, 'Camera FX is off.');

  // Panel edits go through the same storage and update the runtime.
  const shell2 = await createMockShell({ dir: path.resolve('.'), dataDir });
  shell2.context.storage = new FileExtensionStorage({ dataDir });
  const runtime2 = createCameraFxExtension(shell2.context, { overlayDir });
  await runtime2.activate();
  let overlay2 = null;
  try {
    assert.equal(runtime2.getStatus().state, 'ready', `runtime2 ready: ${JSON.stringify(runtime2.getStatus())}`);
    overlay2 = await connectOverlay(runtime2.getOverlayUrl());
    await waitFor(() => runtime2.getStatus().detail?.overlay?.ready === true, 2000, 'runtime2 overlay ready');
    await runtime2.handlePanelMessage({ type: 'sidetone:setPerSound', soundId: 's-boss', choice: { actionId: 'boss-intro', options: { bossName: 'Baas' } } });
    shell2.emitSoundPlay({ soundId: 's-boss', source: 'ui', timestamp: Date.now() });
    const bossCue = await waitFor(() => overlay2.cues().find((entry) => entry.actionId === 'boss-intro'), 2000, 'panel choice cue');
    assert.equal(bossCue.bossName, 'Baas');
    const persisted = await new FileExtensionStorage({ dataDir }).getPerSound();
    assert.equal(persisted['s-boss'].actionId, 'boss-intro');
    assert.equal(persisted['s-boss'].options.bossName, 'Baas');
  } finally {
    overlay2?.close();
    await runtime2.deactivate();
  }
});

test('entry activate() returns the ExtensionActivation shape', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-entry-'));
  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const obsMock = await startMockObs({ inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }] });
  t.after(async () => {
    await obsMock.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  const shell = await createMockShell({
    dir: path.resolve('.'),
    dataDir,
    settings: { obsUrl: obsMock.url },
    perSound: { 's-surprise': { actionId: 'element-of-surprise' } },
  });
  // activateCameraFxExtension with default overlayDir uses <extension.dir>/overlay,
  // so pass a package-like dir for this test.
  const pkgDir = path.join(root, 'pkg');
  await fsp.mkdir(pkgDir, { recursive: true });
  await fsp.symlink(overlayDir, path.join(pkgDir, 'overlay'), 'junction').catch(async () => {
    await fsp.cp(overlayDir, path.join(pkgDir, 'overlay'), { recursive: true });
  });
  const context = { ...shell.context, extension: { ...shell.context.extension, dir: pkgDir } };
  const activation = await activateCameraFxExtension(context);
  try {
    assert.equal(typeof activation.deactivate, 'function');
    assert.equal(typeof activation.getStatus, 'function');
    assert.equal(typeof activation.getLog, 'function');
    assert.equal(typeof activation.testTrigger, 'function');
    await waitFor(() => activation.getStatus().state === 'ready', 2500, 'entry ready');
    assert.ok(Array.isArray(activation.getLog()));
    await activation.deactivate();
    assert.equal(activation.getStatus().state, 'off');
  } finally {
    await activation.deactivate();
  }
});
