// CameraHost: local server, OBS setup, overlay protocol, deck cues and safety.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startMockObs } from '../scripts/mock-obs.mjs';

const require = createRequire(import.meta.url);
const { CameraHost } = require('../dist/host/host.js');
const { ObsClient } = require('../dist/host/obs-client.js');

const overlayDir = path.resolve('src/overlay');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1500, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await wait(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class FakeSidetone extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.sent = [];
    this.started = false;
    this.stopped = false;
  }
  start() {
    this.started = true;
    this.connected = true;
  }
  stop() {
    this.stopped = true;
    this.connected = false;
  }
  send(message) {
    this.sent.push(message);
  }
  results() {
    return this.sent.filter((message) => message.type === 'cue-result');
  }
  lastResult(id) {
    return [...this.results()].reverse().find((message) => message.id === id);
  }
}

async function makeOverlayDir(files = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-overlay-'));
  const defaults = {
    'overlay.html': '<!doctype html><canvas id="fx"></canvas><script src="overlay.js"></script>',
    'overlay.js': '// test overlay',
    'overlay.css': 'html,body{background:transparent}',
    'engine.js': '// test engine',
  };
  for (const [name, content] of Object.entries({ ...defaults, ...files })) {
    await fsp.writeFile(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

async function connectOverlay(server, options = {}) {
  const url = `ws://127.0.0.1:${server.port}/ws?role=overlay&token=${encodeURIComponent(server.token)}`;
  const ws = new WebSocket(url);
  const messages = [];
  let autoPrepare = options.autoPrepare !== false;
  let autoDoneMs = options.autoDoneMs ?? 0;
  const timers = new Set();
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    messages.push(message);
    if (message.type === 'cue' && autoPrepare) {
      ws.send(JSON.stringify({ type: 'prepared', id: message.id }));
    }
    if (message.type === 'start' && autoDoneMs > 0) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'done', id: message.id }));
      }, autoDoneMs);
      timers.add(timer);
    }
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'hello', role: 'overlay', version: 1 }));
  ws.send(JSON.stringify({ type: 'ready' }));
  await waitFor(() => messages.some((entry) => entry.type === 'assets'), 1000, 'overlay assets message');
  return {
    ws,
    messages,
    setAutoPrepare(value) {
      autoPrepare = value === true;
    },
    setAutoDoneMs(value) {
      autoDoneMs = Number(value) || 0;
    },
    send(message) {
      ws.send(JSON.stringify(message));
    },
    starts() {
      return messages.filter((entry) => entry.type === 'start');
    },
    cues() {
      return messages.filter((entry) => entry.type === 'cue');
    },
    close() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    },
  };
}

async function setup(t, options = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-host-'));
  const homeDir = path.join(root, 'camera-fx');
  const sideDir = path.join(root, 'sidetone');
  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(sideDir, { recursive: true });
  const previousSide = process.env.SIDETONE_USER_DATA;
  process.env.SIDETONE_USER_DATA = sideDir;
  await fsp.writeFile(
    path.join(sideDir, 'library.json'),
    JSON.stringify({
      version: 1,
      sounds: [
        { id: 's-flash', name: 'Flashbang', emoji: '💥', color: '#ffcc00' },
        { id: 's-surprise', name: 'Surprise', emoji: '😱', color: '#7c5cff' },
        { id: 's-naruto', name: 'Disappear', emoji: '🌀', color: '#22b8cf' },
        { id: 's-warudo', name: 'Time Stop', emoji: '⏰', color: '#fab005' },
        { id: 's-boss', name: 'Boss', emoji: '👑', color: '#e64980' },
        { id: 's-rage', name: 'Rage', emoji: '🎮', color: '#fa5252' },
      ],
      scenes: [],
      settings: {},
    }),
    'utf8',
  );
  await fsp.writeFile(
    path.join(sideDir, 'deck.json'),
    JSON.stringify({
      version: 6,
      pages: [{ name: 'Main', keys: ['s-surprise', 's-naruto', 's-warudo', 's-boss', 's-flash', ''] }],
      folders: [],
      page: 0,
      side: ['', '', ''],
      encoders: ['', '', ''],
    }),
    'utf8',
  );

  const testOverlayDir = await makeOverlayDir(options.overlayFiles ?? {});
  const obsMock = await startMockObs({
    password: options.obsPassword ?? '',
    inputs: options.obsInputs ?? [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
    scenes: options.scenes ?? ['Main'],
  });
  const sidetone = new FakeSidetone();
  const host = new CameraHost({
    homeDir,
    overlayDir: testOverlayDir,
    obs: new ObsClient(),
    sidetone,
    port: 0,
    autoConnect: options.autoConnect ?? true,
    log: options.log,
  });
  if (options.obsPassword) host.setObsPassword(options.obsPassword);
  const server = await host.start();
  let overlay = null;
  let closed = false;

  async function enable(extra = {}) {
    return host.updateConfig({
      enabled: true,
      obs: { url: obsMock.url, ...(extra.obs ?? {}) },
      bindings: extra.bindings ?? [
        { soundId: 's-surprise', actionId: 'element-of-surprise' },
        { soundId: 's-naruto', actionId: 'naruto-disappear' },
        { soundId: 's-warudo', actionId: 'za-warudo' },
        { soundId: 's-boss', actionId: 'boss-intro' },
        { soundId: 's-flash', actionId: 'flashbang' },
        { soundId: 's-rage', actionId: 'rage-quit' },
      ],
      ...(extra.patch ?? {}),
    });
  }

  async function openOverlay(overlayOptions = {}) {
    overlay = await connectOverlay(server, overlayOptions);
    await waitFor(() => host.snapshot().overlay.ready, 1000, 'host overlay ready');
    return overlay;
  }

  async function cleanup() {
    if (closed) return;
    closed = true;
    overlay?.close();
    await host.stop();
    await obsMock.close();
    await fsp.rm(root, { recursive: true, force: true });
    await fsp.rm(testOverlayDir, { recursive: true, force: true });
    if (previousSide === undefined) delete process.env.SIDETONE_USER_DATA;
    else process.env.SIDETONE_USER_DATA = previousSide;
  }
  t.after(cleanup);

  return { root, homeDir, sideDir, testOverlayDir, obsMock, sidetone, host, server, enable, openOverlay, get overlay() { return overlay; } };
}

async function deckCue(env, id, soundId, control = 'key-0') {
  env.sidetone.emit('deck-cue', { type: 'deck-cue', id, soundId, control });
  return waitFor(() => env.sidetone.lastResult(id), 1500, `cue-result ${id}`);
}

async function startDeckAction(env, id, soundId) {
  const result = await deckCue(env, id, soundId);
  assert.equal(result.accepted, true, `cue ${id} accepted: ${JSON.stringify(result)}`);
  env.sidetone.emit('deck-go', { type: 'deck-go', id });
  await waitFor(() => env.host.snapshot().active?.actionId, 1000, 'active action');
  return env.host.snapshot().active;
}

const FORBIDDEN = [
  'SetCurrentProgramScene',
  'SetCurrentPreviewScene',
  'RemoveSceneItem',
  'SetSceneItemEnabled',
];

function assertSafeObsRequests(mock) {
  for (const request of mock.requests) {
    assert.ok(
      !FORBIDDEN.includes(request.requestType) && !/^Toggle/.test(request.requestType),
      `forbidden OBS request sent: ${request.requestType}`,
    );
  }
}

test('start serves the overlay with a token, writes host.json and rejects wrong tokens', async (t) => {
  const env = await setup(t);
  assert.ok(env.server.port > 0);
  assert.ok(env.server.token.length >= 24);
  assert.match(env.server.overlayUrl, /overlay\.html\?token=/);
  const hostFile = JSON.parse(fs.readFileSync(path.join(env.homeDir, 'host.json'), 'utf8'));
  assert.equal(hostFile.port, env.server.port);
  assert.equal(hostFile.token, env.server.token);
  assert.equal(hostFile.pid, process.pid);

  const wrongPage = await fetch(`http://127.0.0.1:${env.server.port}/overlay.html?token=wrong`);
  assert.equal(wrongPage.status, 403);
  const goodPage = await fetch(env.server.overlayUrl);
  assert.equal(goodPage.status, 200);
  assert.match(await goodPage.text(), /canvas/);
  const script = await fetch(`http://127.0.0.1:${env.server.port}/overlay.js`);
  assert.equal(script.status, 200);

  const wrongAsset = await fetch(`http://127.0.0.1:${env.server.port}/asset/clean-plate?token=wrong`);
  assert.equal(wrongAsset.status, 403);
  const missingAsset = await fetch(`http://127.0.0.1:${env.server.port}/asset/clean-plate?token=${env.server.token}`);
  assert.equal(missingAsset.status, 404);

  const rejected = new WebSocket(`ws://127.0.0.1:${env.server.port}/ws?role=overlay&token=wrong`);
  await new Promise((resolve) => {
    rejected.once('error', resolve);
    rejected.once('close', resolve);
  });
  assert.notEqual(rejected.readyState, WebSocket.OPEN);
  assert.equal(env.host.snapshot().overlay.ready, false);
});

test('enabling Camera FX connects OBS, creates the scene and Browser Source once, and never sends forbidden requests', async (t) => {
  const env = await setup(t);
  const snapshot = await env.enable();
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.obs.status, 'connected');
  assert.equal(snapshot.obs.sceneReady, true);
  assert.equal(snapshot.obs.overlayInputName, 'SideTone Camera FX Overlay');
  assert.equal(snapshot.config.obs.cameraSource, 'Webcam', 'the existing camera source is reused');
  assert.equal(snapshot.bridge.status, 'connected');
  assert.equal(snapshot.libraryLoaded, true);
  assert.equal(snapshot.sounds.length, 6);
  assert.ok(snapshot.deck);
  assert.equal(snapshot.deck.pages[0].name, 'Main');
  assert.equal(snapshot.actions.length, 16);
  assert.equal(snapshot.actions.find((action) => action.id === 'flashbang').enabled, false, 'flashbang stays opt-in');
  assert.equal(snapshot.actions.find((action) => action.id === 'element-of-surprise').enabled, true);
  assert.equal(snapshot.actions.find((action) => action.id === 'togi-sunflower').name, 'Togi Sunflower');

  const state = env.obsMock.getState();
  const scene = state.scenes.find((name) => name === 'SideTone Camera FX');
  assert.ok(scene, 'the FX scene exists');
  const items = state.sceneItems['SideTone Camera FX'];
  assert.deepEqual(items.map((item) => item.sourceName), ['Webcam', 'SideTone Camera FX Overlay']);
  assert.equal(items[0].sceneItemEnabled, true, 'the camera stays enabled');
  assert.equal(items[1].sceneItemEnabled, true, 'the overlay is enabled above the camera');
  const overlayInput = state.inputs.find((input) => input.inputName === 'SideTone Camera FX Overlay');
  assert.equal(overlayInput.inputKind, 'browser_source');
  assert.equal(overlayInput.inputSettings.fps, 60);
  assert.equal(overlayInput.inputSettings.fps_custom, true);
  assert.equal(overlayInput.inputSettings.shutdown, false);
  assert.equal(overlayInput.inputSettings.restart_when_active, false);
  assert.equal(overlayInput.inputSettings.url, env.server.overlayUrl);

  // A second ensure (through reset) must reuse the scene, camera and overlay input.
  const beforeCreateScene = env.obsMock.requests.filter((request) => request.requestType === 'CreateScene').length;
  const beforeCreateOverlay = env.obsMock.requests.filter(
    (request) => request.requestType === 'CreateInput' && request.requestData?.inputName === 'SideTone Camera FX Overlay',
  ).length;
  await env.host.reset();
  assert.equal(env.obsMock.requests.filter((request) => request.requestType === 'CreateScene').length, beforeCreateScene);
  assert.equal(
    env.obsMock.requests.filter(
      (request) => request.requestType === 'CreateInput' && request.requestData?.inputName === 'SideTone Camera FX Overlay',
    ).length,
    beforeCreateOverlay,
  );
  assertSafeObsRequests(env.obsMock);
});

test('a bad OBS password gives a clear error and deck cues fall back to normal sound', async (t) => {
  const env = await setup(t, { obsPassword: 'right-password' });
  env.host.setObsPassword('wrong-password');
  const snapshot = await env.enable();
  assert.equal(snapshot.obs.status, 'error');
  assert.equal(snapshot.obs.sceneReady, false);
  const result = await deckCue(env, 'cue-no-obs', 's-surprise');
  assert.equal(result.accepted, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(env.host.snapshot().active, null);
});

test('unbound sound returns unbound and never reaches the overlay', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const result = await deckCue(env, 'cue-unbound', 'not-bound');
  assert.deepEqual(result, { type: 'cue-result', id: 'cue-unbound', accepted: false, reason: 'unbound' });
  assert.equal(overlay.cues().length, 0);
});

test('deck cue prepares, accepts, waits for go and then starts the overlay action', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const result = await deckCue(env, 'cue-surprise', 's-surprise');
  assert.deepEqual(result, { type: 'cue-result', id: 'cue-surprise', accepted: true });
  assert.equal(env.host.snapshot().active, null, 'nothing runs before go');
  await waitFor(() => overlay.cues().length === 1, 1000, 'overlay cue');
  assert.equal(overlay.starts().length, 0);

  env.sidetone.emit('deck-go', { type: 'deck-go', id: 'cue-surprise' });
  const active = await waitFor(() => env.host.snapshot().active, 1000, 'active after go');
  assert.equal(active.actionId, 'element-of-surprise');
  assert.equal(active.fallback, false);
  await waitFor(() => overlay.starts().length === 1, 1000, 'overlay start');
  const start = overlay.starts()[0];
  assert.equal(start.id, overlay.cues()[0].id);
  assert.equal(start.startAt >= Date.now() - 50, true);
  assert.equal(env.sidetone.sent.some((message) => message.type === 'play-sound'), false, 'deck sound is played by SideTone');

  overlay.send({ type: 'done', id: start.id });
  await waitFor(() => env.host.snapshot().active === null, 1000, 'active cleared on done');
});

test('a deck cue cancelled before go never starts', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const result = await deckCue(env, 'cue-cancel', 's-surprise');
  assert.equal(result.accepted, true);
  env.sidetone.emit('deck-cancel', { type: 'deck-cancel', id: 'cue-cancel' });
  await waitFor(() => overlay.messages.some((message) => message.type === 'stop'), 1000, 'overlay stop');
  env.sidetone.emit('deck-go', { type: 'deck-go', id: 'cue-cancel' });
  await wait(40);
  assert.equal(env.host.snapshot().active, null);
  assert.equal(overlay.starts().length, 0);
});

test('a long action ignores a second trigger, and emergency stop clears it', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay({ autoDoneMs: 0 });
  await startDeckAction(env, 'cue-boss', 's-boss');
  assert.equal(env.host.snapshot().active.actionId, 'boss-intro');

  const blocked = await deckCue(env, 'cue-while-boss', 's-surprise');
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.reason, 'blocked');
  await waitFor(() => overlay.cues().length === 1, 1000, 'first overlay cue');
  assert.equal(overlay.cues().length, 1, 'no second overlay cue');

  await env.host.panic();
  assert.equal(env.host.snapshot().active, null);
  await waitFor(() => overlay.messages.some((message) => message.type === 'panic'), 1000, 'overlay panic');
});

test('a short overlay restarts when another short trigger arrives', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  await startDeckAction(env, 'cue-first', 's-surprise');
  assert.equal(env.host.snapshot().active.actionId, 'element-of-surprise');

  const second = await deckCue(env, 'cue-second', 's-rage');
  assert.equal(second.accepted, true);
  await waitFor(() => overlay.messages.some((message) => message.type === 'stop'), 1000, 'old overlay stop');
  env.sidetone.emit('deck-go', { type: 'deck-go', id: 'cue-second' });
  const active = await waitFor(
    () => (env.host.snapshot().active?.actionId === 'rage-quit' ? env.host.snapshot().active : null),
    1000,
    'rage-quit active',
  );
  assert.equal(active.actionId, 'rage-quit');
  await waitFor(() => overlay.starts().length === 2, 1000, 'second overlay start');
});

test('flashbang is blocked until opted in, then has a cooldown', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const off = await deckCue(env, 'cue-flash-off', 's-flash');
  assert.equal(off.accepted, false);
  assert.equal(off.reason, 'blocked');
  assert.equal(overlay.cues().length, 0);

  await env.host.updateConfig({ actionSettings: { flashbang: { enabled: true } } });
  await startDeckAction(env, 'cue-flash-on', 's-flash');
  assert.equal(env.host.snapshot().active.actionId, 'flashbang');
  await env.host.panic();
  const rapid = await deckCue(env, 'cue-flash-again', 's-flash');
  assert.equal(rapid.accepted, false);
  assert.equal(rapid.reason, 'blocked');
  assert.match(env.host.snapshot().lastResult.message, /cooling down/i);
  const cue = overlay.cues().at(-1);
  assert.equal(cue.params.flash.maxOpacity, 0.65);
  assert.equal(cue.params.flash.pulses, 2);
});

test('without a clean plate, Naruto Disappear falls back to safe smoke and never hides the camera', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const active = await startDeckAction(env, 'cue-naruto-fallback', 's-naruto');
  assert.equal(active.actionId, 'naruto-disappear');
  assert.equal(active.fallback, true);
  const cue = overlay.cues().at(-1);
  assert.equal(cue.hasCleanPlate, false);
  assert.equal(cue.params.fallback, true);
  assert.equal(cue.freezeDataUrl, undefined, 'no screenshot is needed for the smoke fallback');
  assert.equal(env.host.snapshot().hasCleanPlate, false);
  assertSafeObsRequests(env.obsMock);
});

test('a freeze action gets one camera screenshot in the cue', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const active = await startDeckAction(env, 'cue-warudo', 's-warudo');
  assert.equal(active.actionId, 'za-warudo');
  const cue = overlay.cues().at(-1);
  assert.ok(cue.freezeDataUrl.startsWith('data:image/jpeg;base64,'), 'freeze frame travels in the cue');
  const shots = env.obsMock.requests.filter((request) => request.requestType === 'GetSourceScreenshot');
  assert.equal(shots.length, 1);
  assert.equal(shots[0].requestData.sourceName, 'Webcam');
  assert.equal(shots[0].requestData.imageFormat, 'jpeg');
  const allowed = env.obsMock.requests.filter((request) => request.requestType === 'SetSceneItemEnabled');
  assert.equal(allowed.length, 0);
});

test('capturing the clean plate saves the image and enables the real disappear action', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const snapshot = await env.host.captureCleanPlate();
  assert.equal(snapshot.hasCleanPlate, true);
  assert.equal(snapshot.config.cleanPlateFile, 'clean-plate.jpg');
  const file = path.join(env.homeDir, 'assets', 'clean-plate.jpg');
  assert.ok(fs.statSync(file).size > 10);
  await waitFor(
    () => overlay.messages.some((message) => message.type === 'assets' && message.hasCleanPlate === true),
    1000,
    'overlay assets update',
  );

  const asset = await fetch(`http://127.0.0.1:${env.server.port}/asset/clean-plate?token=${env.server.token}`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('content-type'), 'image/jpeg');
  assert.ok((await asset.arrayBuffer()).byteLength > 10);

  const active = await startDeckAction(env, 'cue-naruto-real', 's-naruto');
  assert.equal(active.fallback, false);
  const cue = overlay.cues().at(-1);
  assert.equal(cue.hasCleanPlate, true);
  assert.ok(cue.freezeDataUrl.startsWith('data:image/'), 'the live freeze is included');
  assert.match(cue.cleanPlateUrl, /\/asset\/clean-plate\?token=/);
});

test('overlay disconnect clears the active action; the camera is never hidden in OBS', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  await startDeckAction(env, 'cue-overlay-gone', 's-surprise');
  assert.ok(env.host.snapshot().active);
  env.overlay.close();
  await waitFor(() => env.host.snapshot().active === null, 1000, 'active cleared after overlay close');
  assert.equal(env.host.snapshot().overlay.ready, false);
  assertSafeObsRequests(env.obsMock);
});

test('UI playAction starts a test effect, sends test sound only when asked and blocks when disabled', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  const off = await env.host.playAction('element-of-surprise');
  assert.equal(off.accepted, true);
  assert.equal(env.sidetone.sent.some((message) => message.type === 'play-sound'), false);
  await env.host.panic();

  const result = await env.host.playAction('togi-sunflower', { withSound: true });
  assert.equal(result.accepted, true);
  assert.equal(result.actionId, 'togi-sunflower');
  assert.equal(overlay.cues().at(-1).actionId, 'togi-sunflower');
  assert.equal(overlay.cues().at(-1).number, 16);
  // No binding for togi-sunflower exists in this fixture, so no play-sound is sent.
  assert.equal(env.sidetone.sent.some((message) => message.type === 'play-sound'), false);

  await env.host.panic();
  await env.host.updateConfig({ actionSettings: { 'togi-sunflower': { enabled: false } } });
  const disabled = await env.host.playAction('togi-sunflower');
  assert.equal(disabled.accepted, false);
  assert.equal(disabled.reason, 'disabled');

  await env.host.updateConfig({ enabled: false });
  const offNow = await env.host.playAction('element-of-surprise');
  assert.equal(offNow.accepted, false);
  assert.equal(offNow.reason, 'disabled');
});

test('testSound asks SideTone to play through its audio engine', async (t) => {
  const env = await setup(t);
  await env.enable();
  await env.host.testSound('s-surprise');
  assert.deepEqual(env.sidetone.sent.at(-1), { type: 'play-sound', soundId: 's-surprise' });
});

test('a slow screenshot times out and the action still starts without hiding the camera', async (t) => {
  const env = await setup(t);
  await env.enable();
  const overlay = await env.openOverlay();
  env.obsMock.setScreenshotDelay(800);
  const result = await env.host.playAction('za-warudo');
  assert.equal(result.accepted, true);
  const cue = overlay.cues().at(-1);
  assert.equal(cue.freezeDataUrl, undefined);
  assert.equal(cue.params.screenshotFailed, true);
  assert.equal(cue.params.fallback, false, 'freeze actions stay overlay-only, not opaque smoke fallback');
  assert.equal(env.obsMock.getState().sceneItems['SideTone Camera FX'][0].sceneItemEnabled, true);
  assertSafeObsRequests(env.obsMock);
});
