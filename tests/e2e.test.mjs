// End-to-end tests: real CameraHost, real OBS WebSocket client/manager against
// the mock OBS server, real overlay protocol client, and the real SideTone dock
// bridge + companion SidetoneClient when the sibling SideTone build is present.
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
const { SidetoneClient } = require('../dist/host/sidetone-client.js');

const overlayDir = path.resolve('src/overlay');
const sideToneBridgePath = path.resolve('../sidetone-deck/dist/electron/deck-bridge.js');
let createDeckBridge = null;
if (fs.existsSync(sideToneBridgePath)) {
  ({ createDeckBridge } = require(sideToneBridgePath));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 2000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await wait(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const SOUNDS = [
  { id: 's-flash', name: 'Flashbang', emoji: '💥', color: '#ffcc00' },
  { id: 's-surprise', name: 'Surprise', emoji: '😱', color: '#7c5cff' },
  { id: 's-naruto', name: 'Disappear', emoji: '🌀', color: '#22b8cf' },
  { id: 's-warudo', name: 'Time Stop', emoji: '⏰', color: '#fab005' },
  { id: 's-boss', name: 'Boss', emoji: '👑', color: '#e64980' },
  { id: 's-togi', name: 'Sunflower', emoji: '🌻', color: '#f59f00' },
  { id: 's-meeting', name: 'Meeting', emoji: '🚨', color: '#e03131' },
  { id: 's-unbound', name: 'No effect', emoji: '🔊', color: '#868e96' },
];

const DEFAULT_BINDINGS = [
  { soundId: 's-flash', actionId: 'flashbang' },
  { soundId: 's-surprise', actionId: 'element-of-surprise' },
  { soundId: 's-naruto', actionId: 'naruto-disappear' },
  { soundId: 's-warudo', actionId: 'za-warudo' },
  { soundId: 's-boss', actionId: 'boss-intro' },
  { soundId: 's-togi', actionId: 'togi-sunflower' },
  { soundId: 's-meeting', actionId: 'emergency-meeting' },
];

const FORBIDDEN_REQUESTS = new Set([
  'SetCurrentProgramScene',
  'SetCurrentPreviewScene',
  'RemoveSceneItem',
  'SetSceneItemEnabled',
]);

class FakeSidetone extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.sent = [];
  }
  start() {
    this.connected = true;
  }
  stop() {
    this.connected = false;
  }
  send(message) {
    this.sent.push(message);
  }
}

async function createEnv(t, options = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-e2e-'));
  const homeDir = path.join(root, 'camera-fx');
  const sideDir = path.join(root, 'sidetone');
  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(sideDir, { recursive: true });
  const previousSide = process.env.SIDETONE_USER_DATA;
  process.env.SIDETONE_USER_DATA = sideDir;
  await fsp.writeFile(
    path.join(sideDir, 'library.json'),
    JSON.stringify({ version: 1, sounds: SOUNDS, scenes: [], settings: {} }),
    'utf8',
  );
  await fsp.writeFile(
    path.join(sideDir, 'deck.json'),
    JSON.stringify({
      version: 6,
      pages: [{ name: 'Main', keys: ['s-surprise', 's-naruto', 's-flash', 's-boss', 's-togi', 's-meeting'] }],
      folders: [],
      page: 0,
      side: ['', '', ''],
      encoders: ['', '', ''],
    }),
    'utf8',
  );

  const obsMock = await startMockObs({
    inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
    scenes: ['Main'],
  });
  const logs = [];
  const bridgeLogs = [];
  const bridgePlays = [];
  let bridge = null;
  if (options.useBridge) {
    bridge = createDeckBridge({
      userData: sideDir,
      cueTimeoutMs: options.cueTimeoutMs ?? 220,
      log: (line) => bridgeLogs.push(line),
      onPlaySound: (soundId) => bridgePlays.push(soundId),
    });
    await bridge.start();
  }
  const sidetone = options.useBridge
    ? new SidetoneClient({ homeDir: sideDir, reconnectMs: 30 })
    : new FakeSidetone();
  const host = new CameraHost({
    homeDir,
    overlayDir,
    obs: new ObsClient(),
    sidetone,
    port: 0,
    autoConnect: true,
    log: (line) => logs.push(line),
  });
  const server = await host.start();
  let overlay = null;
  let closed = false;

  async function enable(extra = {}) {
    return host.updateConfig({
      enabled: true,
      obs: { url: obsMock.url, ...(extra.obs ?? {}) },
      bindings: extra.bindings ?? DEFAULT_BINDINGS,
      ...(extra.patch ?? {}),
    });
  }

  async function openOverlay(overlayOptions = {}) {
    overlay = await connectOverlay(server, overlayOptions);
    await waitFor(() => host.snapshot().overlay.ready, 1500, 'host overlay ready');
    return overlay;
  }

  async function cleanup() {
    if (closed) return;
    closed = true;
    overlay?.close();
    try {
      await host.stop();
    } finally {
      if (bridge) {
        try {
          bridge.close();
        } catch {
          /* ignore */
        }
      }
      await obsMock.close();
      await fsp.rm(root, { recursive: true, force: true });
      if (previousSide === undefined) delete process.env.SIDETONE_USER_DATA;
      else process.env.SIDETONE_USER_DATA = previousSide;
    }
  }
  t.after(cleanup);

  return {
    root,
    homeDir,
    sideDir,
    obsMock,
    logs,
    bridgeLogs,
    bridgePlays,
    bridge,
    sidetone,
    host,
    server,
    enable,
    openOverlay,
    get overlay() {
      return overlay;
    },
  };
}

async function connectOverlay(server, options = {}) {
  const url = `ws://127.0.0.1:${server.port}/ws?role=overlay&token=${encodeURIComponent(server.token)}`;
  const ws = new WebSocket(url);
  const messages = [];
  const timers = new Set();
  let autoPrepare = options.autoPrepare !== false;
  let autoDoneMs = Number(options.autoDoneMs) || 0;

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
    if (message.type === 'cue' && autoPrepare) {
      send({ type: 'prepared', id: message.id });
    }
    if (message.type === 'start') {
      send({ type: 'started', id: message.id });
      if (autoDoneMs > 0) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          send({ type: 'done', id: message.id });
        }, autoDoneMs);
        timers.add(timer);
      }
    }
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
    setAutoPrepare(value) {
      autoPrepare = value === true;
    },
    setAutoDoneMs(value) {
      autoDoneMs = Number(value) || 0;
    },
    send,
    cues() {
      return messages.filter((entry) => entry.type === 'cue');
    },
    starts() {
      return messages.filter((entry) => entry.type === 'start');
    },
    stops() {
      return messages.filter((entry) => entry.type === 'stop');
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

test('all 16 actions run end-to-end through the real host, mock OBS and overlay client', async (t) => {
  const env = await createEnv(t);
  await env.enable();
  await waitFor(
    () => env.host.snapshot().obs.status === 'connected' && env.host.snapshot().obs.sceneReady,
    2000,
    'OBS connected and scene ready',
  );
  const overlay = await env.openOverlay({ autoPrepare: true, autoDone: false });

  // Flashbang is opt-in: it must refuse to play and never reach the overlay.
  const blockedFlash = await env.host.playAction('flashbang', { withSound: false });
  assert.equal(blockedFlash.accepted, false);
  assert.equal(blockedFlash.reason, 'disabled');
  assert.equal(overlay.cues().length, 0, 'a disabled flashbang never cues the overlay');

  // Keep the run fast and deterministic: every action is capped at 1 second,
  // and the overlay client sends done right after we verify the active state.
  await env.host.updateConfig({
    maxDurationMs: 1000,
    actionSettings: { flashbang: { enabled: true } },
  });

  const actions = env.host.snapshot().actions;
  assert.equal(actions.length, 16, 'the UI/action list has all 16 actions');
  const seen = new Set();

  for (const action of actions) {
    const cuesBefore = overlay.cues().length;
    const startsBefore = overlay.starts().length;
    const result = await env.host.playAction(action.id, { withSound: false });
    assert.equal(result.accepted, true, `${action.id} accepted: ${JSON.stringify(result)}`);

    const cue = await waitFor(
      () => overlay.cues().slice(cuesBefore).find((entry) => entry.actionId === action.id),
      1500,
      `cue for ${action.id}`,
    );
    assert.equal(cue.number, action.number, `${action.id} keeps plan number ${action.number}`);
    assert.equal(cue.durationMs, Math.min(1000, action.durationMs), `${action.id} duration is capped`);

    const expectedFallback = action.needsCleanPlate;
    assert.equal(cue.params.fallback, expectedFallback, `${action.id} fallback flag`);
    assert.equal(cue.hasCleanPlate, false, 'there is no clean plate yet');
    if (action.needsCleanPlate) {
      assert.equal(cue.params.fallback, true, `${action.id} uses the safe smoke fallback`);
    }
    if (action.needsScreenshot && !expectedFallback) {
      assert.ok(
        typeof cue.freezeDataUrl === 'string' && cue.freezeDataUrl.startsWith('data:image/'),
        `${action.id} gets a real camera screenshot for the freeze`,
      );
    }
    if (action.id === 'flashbang') {
      assert.ok(cue.params.flash.maxOpacity <= 0.65, 'flashbang stays at or below 65% white');
      assert.ok(cue.params.flash.pulses <= 2, 'flashbang uses at most two pulses');
    }
    if (action.id === 'boss-intro') {
      assert.equal(cue.bossName, env.host.snapshot().config.bossName);
    }
    if (action.id === 'togi-sunflower') {
      assert.equal(cue.number, 16);
      assert.equal(action.name, 'Togi Sunflower');
      assert.equal(action.busyPolicy, 'restart');
    }

    await waitFor(
      () => overlay.starts().slice(startsBefore).some((entry) => entry.id === cue.id),
      1000,
      `start for ${action.id}`,
    );
    const active = env.host.snapshot().active;
    assert.ok(active, `${action.id} is active after start`);
    assert.equal(active.actionId, action.id);
    assert.equal(active.fallback, expectedFallback);

    overlay.send({ type: 'done', id: cue.id });
    await waitFor(() => env.host.snapshot().active === null, 1000, `${action.id} clears after done`);
    seen.add(action.id);
  }

  assert.equal(seen.size, 16, 'every action ran end-to-end');
  assert.ok(seen.has('togi-sunflower'));
});

test('safety: no forbidden OBS requests and overlay disconnect clears active while camera stays enabled', async (t) => {
  const env = await createEnv(t);
  await env.enable();
  const overlay = await env.openOverlay();

  const cuesBefore = overlay.cues().length;
  const result = await env.host.playAction('element-of-surprise', { withSound: false });
  assert.equal(result.accepted, true);
  const cue = await waitFor(
    () => overlay.cues().slice(cuesBefore).find((entry) => entry.actionId === 'element-of-surprise'),
    1500,
    'cue before disconnect',
  );
  await waitFor(() => env.host.snapshot().active?.actionId === 'element-of-surprise', 1000, 'active before disconnect');

  overlay.close();
  await waitFor(() => env.host.snapshot().overlay.ready === false, 1000, 'overlay marked disconnected');
  await waitFor(() => env.host.snapshot().active === null, 1000, 'active cleared after overlay disconnect');
  assert.ok(cue.id);

  // The overlay is gone; the next action is unavailable, not a hidden camera.
  const after = await env.host.playAction('element-of-surprise', { withSound: false });
  assert.equal(after.accepted, false);
  assert.equal(after.reason, 'unavailable');
  assert.equal(env.host.snapshot().active, null);

  for (const request of env.obsMock.requests) {
    assert.ok(
      !FORBIDDEN_REQUESTS.has(request.requestType) && !/^Toggle/.test(request.requestType),
      `forbidden OBS request sent: ${request.requestType}`,
    );
    if (request.requestType === 'SetSceneItemEnabled') {
      assert.notEqual(request.requestData?.sceneItemEnabled, false, 'camera/overlay must never be disabled');
    }
  }

  const state = env.obsMock.getState();
  const items = state.sceneItems['SideTone Camera FX'];
  assert.ok(Array.isArray(items), 'the FX scene exists');
  const cameraItem = items.find((item) => item.sourceName === 'Webcam');
  const overlayItem = items.find((item) => item.sourceName === 'SideTone Camera FX Overlay');
  assert.ok(cameraItem, 'camera source is still in the FX scene');
  assert.equal(cameraItem.sceneItemEnabled, true, 'camera item stays enabled');
  assert.ok(overlayItem, 'overlay source is still in the FX scene');
  assert.equal(overlayItem.sceneItemEnabled, true, 'overlay item stays enabled');
  assert.ok(items.indexOf(overlayItem) > items.indexOf(cameraItem), 'overlay stays above the camera');
});

test(
  'real SideTone dock bridge + SidetoneClient + CameraHost: deck presses, blocking, cancellation, timeout and clean plate',
  { skip: createDeckBridge ? false : `SideTone bridge build not found at ${sideToneBridgePath}` },
  async (t) => {
    const env = await createEnv(t, { useBridge: true, cueTimeoutMs: 220 });
    assert.ok(env.bridge);
    await waitFor(
      () => env.host.snapshot().bridge.status === 'connected' && env.bridge.connectedClients() >= 1,
      2500,
      'real SidetoneClient connected to the real dock bridge',
    );
    const snapEnabled = await env.enable();
    assert.equal(snapEnabled.bridge.status, 'connected');
    assert.equal(snapEnabled.obs.status, 'connected');
    assert.equal(snapEnabled.libraryLoaded, true);
    const overlay = await env.openOverlay({ autoPrepare: true, autoDone: false });

    const forwarded = [];
    const press = (soundId, control) =>
      env.bridge.handleDeckAction({ type: 'press', control, soundId }, () =>
        forwarded.push(`press:${control}:${soundId}`),
      );
    const release = (soundId, control) =>
      env.bridge.handleDeckAction({ type: 'release', control, soundId }, () =>
        forwarded.push(`release:${control}:${soundId}`),
      );

    // 1. Unbound sound: the press is briefly gated, then forwarded normally; no effect.
    press('s-unbound', 'key-0');
    assert.equal(forwarded.length, 0, 'the bridge asks the companion before forwarding');
    await waitFor(
      () => forwarded.includes('press:key-0:s-unbound'),
      1500,
      'unbound press forwarded to SideTone',
    );
    assert.equal(env.host.snapshot().active, null);
    assert.equal(overlay.starts().length, 0, 'an unbound sound never starts an overlay');
    release('s-unbound', 'key-0');
    await waitFor(
      () => forwarded.includes('release:key-0:s-unbound'),
      1500,
      'unbound release forwarded to SideTone',
    );

    // 2. Accepted MVP action: press waits for cue-result, forwards once, gets deck-go, starts overlay.
    const surpriseCuesBefore = overlay.cues().length;
    const pressesBeforeSurprise = forwarded.filter((entry) => entry.startsWith('press:')).length;
    press('s-surprise', 'key-1');
    assert.equal(
      forwarded.filter((entry) => entry.startsWith('press:')).length,
      pressesBeforeSurprise,
      'an accepted press is not forwarded before cue-result',
    );
    const surpriseCue = await waitFor(
      () => overlay.cues().slice(surpriseCuesBefore).find((entry) => entry.actionId === 'element-of-surprise'),
      1500,
      'ELEMENT OF SURPRISE cue at the overlay',
    );
    await waitFor(
      () => forwarded.includes('press:key-1:s-surprise'),
      1500,
      'accepted press forwarded to SideTone',
    );
    assert.equal(
      forwarded.filter((entry) => entry === 'press:key-1:s-surprise').length,
      1,
      'the accepted press is forwarded exactly once',
    );
    await waitFor(
      () => overlay.starts().some((entry) => entry.id === surpriseCue.id),
      1500,
      'deck-go starts the overlay',
    );
    await waitFor(
      () => env.host.snapshot().active?.actionId === 'element-of-surprise',
      1500,
      'active ELEMENT OF SURPRISE',
    );
    overlay.send({ type: 'done', id: surpriseCue.id });
    await waitFor(() => env.host.snapshot().active === null, 1500, 'surprise done');
    release('s-surprise', 'key-1');
    await waitFor(
      () => forwarded.includes('release:key-1:s-surprise'),
      1500,
      'release after the action is forwarded normally',
    );

    // 3. Flashbang is blocked by default: press and its release are both dropped.
    const forwardCountBeforeBlocked = forwarded.length;
    const startsBeforeBlocked = overlay.starts().length;
    const cuesBeforeBlocked = overlay.cues().length;
    press('s-flash', 'key-2');
    await waitFor(
      () => env.bridgeLogs.some((line) => line.includes('cue blocked for s-flash')),
      1500,
      'bridge saw the blocked flashbang',
    );
    await wait(40);
    assert.equal(
      forwarded.slice(forwardCountBeforeBlocked).filter((entry) => entry.startsWith('press:key-2')).length,
      0,
      'a blocked press is not forwarded',
    );
    release('s-flash', 'key-2');
    await wait(80);
    assert.equal(
      forwarded.slice(forwardCountBeforeBlocked).filter((entry) => entry.startsWith('release:key-2')).length,
      0,
      'the release of a blocked press is dropped too',
    );
    assert.equal(overlay.starts().length, startsBeforeBlocked, 'blocked flashbang never starts an overlay');
    assert.equal(overlay.cues().length, cuesBeforeBlocked, 'blocked flashbang never cues the overlay');

    // 4. Naruto Disappear without a clean plate: safe smoke-only fallback.
    const narutoFallbackBefore = overlay.cues().length;
    press('s-naruto', 'key-3');
    const fallbackCue = await waitFor(
      () => overlay.cues().slice(narutoFallbackBefore).find((entry) => entry.actionId === 'naruto-disappear'),
      1500,
      'Naruto fallback cue',
    );
    assert.equal(fallbackCue.hasCleanPlate, false);
    assert.equal(fallbackCue.params.fallback, true, 'fallback flag reaches the overlay');
    assert.equal(fallbackCue.freezeDataUrl, undefined, 'no freeze is needed for the smoke fallback');
    await waitFor(
      () => overlay.starts().some((entry) => entry.id === fallbackCue.id),
      1500,
      'fallback start',
    );
    await waitFor(
      () => env.host.snapshot().active?.actionId === 'naruto-disappear',
      1500,
      'active Naruto fallback',
    );
    assert.equal(env.host.snapshot().active.fallback, true, 'the host reports the safe fallback');
    await waitFor(
      () => forwarded.includes('press:key-3:s-naruto'),
      1500,
      'Naruto fallback press forwarded to SideTone',
    );
    overlay.send({ type: 'done', id: fallbackCue.id });
    await waitFor(() => env.host.snapshot().active === null, 1500, 'fallback done');
    release('s-naruto', 'key-3');
    await waitFor(
      () => forwarded.includes('release:key-3:s-naruto'),
      1500,
      'Naruto fallback release forwarded',
    );

    // 5. Capture a clean plate, then Naruto Disappear plays the real disappear visual.
    const cleanSnap = await env.host.captureCleanPlate();
    assert.equal(cleanSnap.hasCleanPlate, true);
    const narutoRealBefore = overlay.cues().length;
    press('s-naruto', 'key-3');
    const realCue = await waitFor(
      () => overlay.cues().slice(narutoRealBefore).find((entry) => entry.actionId === 'naruto-disappear'),
      1500,
      'Naruto real cue',
    );
    assert.equal(realCue.hasCleanPlate, true, 'the clean plate is available now');
    assert.equal(realCue.params.fallback, false, 'the real disappear effect is used');
    assert.ok(
      typeof realCue.freezeDataUrl === 'string' && realCue.freezeDataUrl.startsWith('data:image/'),
      'the freeze screenshot is in the cue',
    );
    await waitFor(() => overlay.starts().some((entry) => entry.id === realCue.id), 1500, 'real start');
    await waitFor(
      () => env.host.snapshot().active?.actionId === 'naruto-disappear',
      1500,
      'active real Naruto',
    );
    assert.equal(env.host.snapshot().active.fallback, false);
    overlay.send({ type: 'done', id: realCue.id });
    await waitFor(() => env.host.snapshot().active === null, 1500, 'real Naruto done');
    const narutoReleasesBefore = forwarded.filter((entry) => entry === 'release:key-3:s-naruto').length;
    release('s-naruto', 'key-3');
    await waitFor(
      () => forwarded.filter((entry) => entry === 'release:key-3:s-naruto').length === narutoReleasesBefore + 1,
      1500,
      'release after real Naruto forwarded',
    );

    // 6. Release while the cue is still pending cancels both press and release.
    overlay.setAutoPrepare(false);
    const forwardCountBeforeCancel = forwarded.length;
    const startsBeforeCancel = overlay.starts().length;
    press('s-surprise', 'key-4');
    assert.equal(forwarded.length, forwardCountBeforeCancel, 'press pending');
    release('s-surprise', 'key-4');
    assert.equal(forwarded.length, forwardCountBeforeCancel, 'cancelled release not forwarded');
    await wait(300);
    assert.equal(forwarded.length, forwardCountBeforeCancel, 'cancelled press never forwarded later');
    assert.equal(overlay.starts().length, startsBeforeCancel, 'cancelled cue never starts an overlay');
    assert.equal(env.host.snapshot().active, null);
    overlay.setAutoPrepare(true);

    // 7. No answer within the bridge timeout: SideTone forwards and plays the sound normally.
    env.obsMock.setScreenshotDelay(300);
    const forwardCountBeforeTimeout = forwarded.length;
    const startsBeforeTimeout = overlay.starts().length;
    const pressedAt = Date.now();
    press('s-meeting', 'key-5');
    assert.equal(forwarded.length, forwardCountBeforeTimeout, 'press waits for cue-result');
    await waitFor(
      () => forwarded.includes('press:key-5:s-meeting'),
      1500,
      'timed-out press forwarded to SideTone',
    );
    assert.ok(Date.now() - pressedAt >= 150, 'the bridge waited for the companion before timing out');
    await wait(250);
    assert.equal(overlay.starts().length, startsBeforeTimeout, 'a timed-out cue never starts an overlay');
    assert.equal(env.host.snapshot().active, null, 'no action stays active after a timeout');
    await env.host.panic();
    env.obsMock.setScreenshotDelay(0);
    release('s-meeting', 'key-5');
    await waitFor(
      () => forwarded.includes('release:key-5:s-meeting'),
      1500,
      'release after timeout forwarded',
    );

    // 8. The companion can ask SideTone to play a sound through its real audio engine.
    await env.host.testSound('s-meeting');
    await waitFor(() => env.bridgePlays.includes('s-meeting'), 1500, 'play-sound reached SideTone');
  },
);
