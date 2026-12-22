import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const require = createRequire(import.meta.url);
const engine = require('../src/overlay/engine.js');
const overlay = require('../src/overlay/overlay.js');

const ALL_ACTIONS = [
  'flashbang',
  'element-of-surprise',
  'naruto-disappear',
  'wood-log',
  'instant-transmission',
  'emergency-meeting',
  'za-warudo',
  'you-died',
  'fake-bsod',
  'rage-quit',
  'anime-power-up',
  'buffering',
  'censored',
  'shock-punch-in',
  'boss-intro',
  'togi-sunflower',
];

const CLEAN_PLATE_ACTIONS = ['naruto-disappear', 'wood-log', 'instant-transmission'];

function makeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  const frames = new Map();

  function setTimer(fn, ms) {
    const id = nextId++;
    timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) });
    return id;
  }
  function clearTimer(id) {
    timers.delete(id);
  }
  function scheduleFrame(cb) {
    const id = nextId++;
    frames.set(id, { cb, at: now + 16 });
    return id;
  }
  function cancelFrame(id) {
    frames.delete(id);
  }
  function advance(ms) {
    const target = now + Math.max(0, ms);
    let guard = 0;
    while (guard++ < 200000) {
      let next = null;
      for (const [id, timer] of timers) {
        if (timer.at <= target && (!next || timer.at < next.at)) next = { kind: 'timer', id, at: timer.at };
      }
      for (const [id, frame] of frames) {
        if (frame.at <= target && (!next || frame.at < next.at)) next = { kind: 'frame', id, at: frame.at };
      }
      if (!next) break;
      now = next.at;
      if (next.kind === 'timer') {
        const timer = timers.get(next.id);
        if (!timer) continue;
        timers.delete(next.id);
        timer.fn();
      } else {
        const frame = frames.get(next.id);
        if (!frame) continue;
        frames.delete(next.id);
        frame.cb();
      }
    }
    now = target;
  }
  return {
    now: () => now,
    setTimer,
    clearTimer,
    frame: { schedule: scheduleFrame, cancel: cancelFrame },
    advance,
    pendingTimers: () => timers.size,
    pendingFrames: () => frames.size,
  };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

const CLEAN_URL = '/asset/clean-plate?token=t';
const FREEZE_URL = 'data:image/jpeg;base64,FREEZE';
const IMAGES = {
  [CLEAN_URL]: { width: 1920, height: 1080, label: 'clean-plate' },
  [FREEZE_URL]: { width: 1280, height: 720, label: 'freeze-frame' },
};

function harness(options = {}) {
  const clock = makeClock();
  const sent = [];
  const frames = [];
  const loaded = [];
  let dropDone = Boolean(options.dropDone);
  let dropped = false;
  const durationForDrop = options.dropDoneDelay;
  const controller = engine.createController({
    now: clock.now,
    setTimer(fn, ms) {
      if (dropDone && (durationForDrop === undefined || ms === durationForDrop) && !dropped) {
        dropped = true;
        return 999999;
      }
      return clock.setTimer(fn, ms);
    },
    clearTimer: clock.clearTimer,
    frame: options.noFrames ? { schedule: () => 1, cancel: () => {} } : clock.frame,
    send: (message) => sent.push(message),
    draw: (frame) => frames.push(frame),
    loadImage: async (url) => {
      loaded.push(url);
      const image = IMAGES[url];
      if (!image) throw new Error('missing test image ' + url);
      return image;
    },
    cleanPlateUrl: CLEAN_URL,
    maxDurationMs: 15000,
    deadManGraceMs: 150,
  });
  return { clock, sent, frames, loaded, controller };
}

async function cue(controller, id, actionId, options = {}) {
  await controller.handleMessage({
    type: 'cue',
    id,
    actionId,
    number: options.number ?? 1,
    durationMs: options.durationMs ?? engine.DURATION_HINTS[actionId] ?? 1000,
    params: options.params ?? {},
    hasCleanPlate: options.hasCleanPlate ?? true,
    cleanPlateUrl: CLEAN_URL,
    freezeDataUrl: options.freezeDataUrl,
    bossName: options.bossName,
  });
}

function start(controller, id, startAt) {
  return controller.handleMessage({ type: 'start', id, startAt });
}

test('handshake sends hello and ready and routes socket messages to the controller', async () => {
  class FakeWebSocket {
    constructor(url) {
      FakeWebSocket.lastUrl = url;
      FakeWebSocket.last = this;
      this.sent = [];
      this.closed = false;
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
    }
  }
  const { controller, sent } = harness();
  const ws = engine.connectOverlaySocket({
    url: 'ws://127.0.0.1:4321/ws?role=overlay&token=abc',
    WebSocketImpl: FakeWebSocket,
    controller,
  });
  assert.equal(FakeWebSocket.lastUrl, 'ws://127.0.0.1:4321/ws?role=overlay&token=abc');
  ws.onopen();
  assert.deepEqual(FakeWebSocket.last.sent, [
    { type: 'hello', role: 'overlay', version: 1 },
    { type: 'ready' },
  ]);

  ws.onmessage({
    data: JSON.stringify({
      type: 'cue',
      id: 'cue-1',
      actionId: 'element-of-surprise',
      number: 2,
      durationMs: 1500,
      params: {},
      hasCleanPlate: true,
      cleanPlateUrl: CLEAN_URL,
    }),
  });
  await flush();
  assert.deepEqual(sent.at(-1), { type: 'prepared', id: 'cue-1' });
  assert.equal(controller.state.phase, 'prepared');

  ws.onclose();
  assert.equal(controller.state.phase, 'idle');
  assert.equal(controller.active, null);
});

test('a freeze cue decodes the screenshot and answers prepared', async () => {
  const { controller, sent, loaded } = harness();
  await cue(controller, 'punch', 'shock-punch-in', { freezeDataUrl: FREEZE_URL });
  assert.deepEqual(sent.at(-1), { type: 'prepared', id: 'punch' });
  assert.equal(controller.prepared.actionId, 'shock-punch-in');
  assert.equal(controller.prepared.freeze.label, 'freeze-frame');
  assert.ok(loaded.includes(FREEZE_URL));
  assert.equal(controller.prepared.fallback, false);
});

test('start draws until the duration, then sends done and clears to transparent', async () => {
  const { controller, sent, frames, clock } = harness();
  await cue(controller, 'punch', 'shock-punch-in', { freezeDataUrl: FREEZE_URL });
  await start(controller, 'punch', clock.now());
  assert.deepEqual(sent.at(-1), { type: 'started', id: 'punch' });
  assert.equal(controller.state.phase, 'running');
  const first = frames.at(-1);
  assert.equal(first.actionId, 'shock-punch-in');
  assert.equal(first.elapsedMs, 0);
  assert.equal(first.durationMs, 1200);

  clock.advance(600);
  const mid = frames.at(-1);
  assert.equal(mid.actionId, 'shock-punch-in');
  assert.ok(mid.elapsedMs >= 580 && mid.elapsedMs <= 640, 'frame clock advanced');
  assert.ok(!sent.some((m) => m.type === 'done'), 'not done halfway');

  clock.advance(700);
  assert.ok(sent.some((m) => m.type === 'done' && m.id === 'punch'));
  assert.equal(frames.at(-1), null, 'canvas is cleared after the action');
  assert.equal(controller.state.phase, 'idle');
  const count = frames.length;
  clock.advance(500);
  assert.equal(frames.length, count, 'no frames or clears after finish');
});

test('startAt in the future delays started and the first frame', async () => {
  const { controller, sent, frames, clock } = harness();
  await cue(controller, 'eos', 'element-of-surprise');
  await start(controller, 'eos', clock.now() + 120);
  assert.equal(sent.filter((m) => m.type === 'started').length, 0, 'no started before startAt');
  assert.equal(frames.filter(Boolean).length, 0, 'no action frame before startAt');
  clock.advance(60);
  assert.equal(sent.filter((m) => m.type === 'started').length, 0);
  clock.advance(70);
  assert.deepEqual(sent.at(-1), { type: 'started', id: 'eos' });
  assert.equal(frames.at(-1).actionId, 'element-of-surprise');
});

test('dead-man timer clears the overlay even when the normal end timer is lost', async () => {
  const { controller, sent, frames, clock } = harness({ dropDone: true, dropDoneDelay: 800, noFrames: true });
  await cue(controller, 'flash', 'flashbang', { params: { flashMaxOpacity: 0.65 } });
  await start(controller, 'flash', clock.now());
  clock.advance(850);
  assert.equal(controller.state.phase, 'running', 'normal timer was dropped for this test');
  clock.advance(160);
  assert.equal(controller.state.phase, 'idle');
  assert.equal(frames.at(-1), null);
  assert.ok(sent.some((m) => m.type === 'done' && m.id === 'flash'));
  assert.equal(clock.pendingFrames(), 0, 'no frame loop survives the dead-man');
});

test('stop, panic and socket close all clear immediately and cancel timers', async () => {
  const { controller, sent, frames, clock } = harness();

  await cue(controller, 'a', 'element-of-surprise');
  await start(controller, 'a', clock.now());
  clock.advance(100);
  await controller.handleMessage({ type: 'stop', id: 'a' });
  assert.equal(controller.state.phase, 'idle');
  assert.equal(frames.at(-1), null);
  assert.equal(clock.pendingFrames(), 0);

  await cue(controller, 'b', 'element-of-surprise');
  await start(controller, 'b', clock.now());
  clock.advance(100);
  const beforePanic = sent.length;
  await controller.handleMessage({ type: 'panic' });
  assert.equal(controller.state.phase, 'idle');
  assert.equal(frames.at(-1), null);
  assert.equal(sent.length, beforePanic, 'panic does not send done');

  await cue(controller, 'c', 'element-of-surprise');
  await start(controller, 'c', clock.now());
  clock.advance(100);
  const beforeClose = sent.length;
  controller.handleSocketClose();
  assert.equal(controller.state.phase, 'idle');
  assert.equal(frames.at(-1), null);
  assert.equal(sent.length, beforeClose, 'closed socket gets no messages');
  assert.equal(clock.pendingTimers(), 0, 'all timers are cancelled');
  assert.equal(clock.pendingFrames(), 0, 'all frames are cancelled');
});

test('stop also cancels a prepared cue that has not started', async () => {
  const { controller, sent, clock } = harness();
  await cue(controller, 'later', 'flashbang', { params: { flashMaxOpacity: 0.65 } });
  assert.equal(controller.state.phase, 'prepared');
  await start(controller, 'later', clock.now() + 500);
  await controller.handleMessage({ type: 'stop', id: 'later' });
  clock.advance(600);
  assert.equal(sent.some((m) => m.type === 'started'), false);
  assert.equal(controller.state.phase, 'idle');
});

test('a new action invalidates old timers and frames (stale generation ignored)', async () => {
  const { controller, sent, frames, clock } = harness();
  await cue(controller, 'long', 'za-warudo', { freezeDataUrl: FREEZE_URL });
  await start(controller, 'long', clock.now());
  clock.advance(1000);
  assert.equal(frames.at(-1).actionId, 'za-warudo');

  await cue(controller, 'short', 'element-of-surprise');
  await start(controller, 'short', clock.now());
  assert.equal(controller.state.phase, 'running');
  assert.equal(controller.state.actionId, 'element-of-surprise');
  assert.equal(sent.some((m) => m.type === 'done' && m.id === 'long'), false, 'old action is replaced silently');

  clock.advance(500);
  assert.equal(frames.at(-1).actionId, 'element-of-surprise');
  assert.equal(controller.state.actionId, 'element-of-surprise', 'old timer cannot clear the new action');

  clock.advance(1200);
  const done = sent.filter((m) => m.type === 'done').map((m) => m.id);
  assert.deepEqual(done, ['short']);
  assert.equal(controller.state.phase, 'idle');
});

test('missing clean plate prepares a limited fallback and never demands the image', async () => {
  const { controller, sent, frames, loaded, clock } = harness();
  await cue(controller, 'naruto', 'naruto-disappear', {
    hasCleanPlate: false,
    freezeDataUrl: FREEZE_URL,
  });
  assert.deepEqual(sent.at(-1), { type: 'prepared', id: 'naruto' });
  assert.equal(controller.prepared.fallback, true);
  assert.equal(controller.prepared.hasCleanPlate, false);
  assert.equal(loaded.length, 0, 'neither clean plate nor freeze is loaded for fallback');

  await start(controller, 'naruto', clock.now());
  clock.advance(300);
  const frame = frames.at(-1);
  assert.equal(frame.actionId, 'naruto-disappear');
  assert.equal(frame.fallback, true);
  assert.equal(frame.assets.cleanPlate, null);
  assert.equal(frame.assets.freeze, null);
});

test('flashbang never exceeds 65% white and uses at most two pulses', () => {
  const expectedKeys = [...ALL_ACTIONS].sort();
  assert.deepEqual(Object.keys(overlay.HANDLERS).sort(), expectedKeys, 'all 16 action drawers exist');

  for (const id of ALL_ACTIONS) {
    const ctx = fakeCtx();
    overlay.drawAction(ctx, 1280, 720, {
      actionId: id,
      number: 1,
      elapsedMs: 300,
      durationMs: engine.DURATION_HINTS[id],
      params: { hideSeconds: 8 },
      hasCleanPlate: true,
      assets: {
        cleanPlate: { width: 1920, height: 1080, label: 'clean-plate' },
        freeze: { width: 1280, height: 720, label: 'freeze-frame' },
        hasCleanPlate: true,
      },
    });
    assert.ok(ctx.calls.length > 0, id + ' draws something');
  }

  // Flash safety over every 20 ms of the clip with hostile params.
  const ctx = fakeCtx();
  let previousWhite = false;
  let runs = 0;
  let maxAlpha = 0;
  for (let elapsed = 0; elapsed <= 800; elapsed += 20) {
    ctx.calls.length = 0;
    overlay.drawAction(ctx, 1280, 720, {
      actionId: 'flashbang',
      elapsedMs: elapsed,
      durationMs: 800,
      params: { flashMaxOpacity: 9, flashPulses: 99 },
      assets: {},
    });
    const whites = ctx.calls.filter(
      (call) =>
        call.op === 'fillRect' &&
        String(call.fillStyle).toLowerCase() === '#ffffff' &&
        call.args[2] >= 1280 &&
        call.args[3] >= 720,
    );
    const whiteNow = whites.length > 0;
    if (whiteNow && !previousWhite) runs += 1;
    previousWhite = whiteNow;
    for (const call of whites) maxAlpha = Math.max(maxAlpha, call.globalAlpha);
  }
  assert.ok(maxAlpha <= 0.6500001, 'white flash alpha is clamped to 65%: ' + maxAlpha);
  assert.ok(runs <= 2, 'at most two white pulses: ' + runs);
  assert.ok(maxAlpha > 0.2, 'the flash is still visible');
  assert.equal(overlay.HANDLERS.togi_sunflower, undefined);
});

test('clean-plate actions draw the clean plate full-frame; fallback stays limited and keeps camera visible', () => {
  // Without fallback, Naruto/Wood/Instant paint the clean plate (opaque full frame).
  for (const id of CLEAN_PLATE_ACTIONS) {
    const ctx = fakeCtx();
    overlay.drawAction(ctx, 1280, 720, {
      actionId: id,
      elapsedMs: 1500,
      durationMs: engine.DURATION_HINTS[id],
      params: { hideSeconds: 8 },
      fallback: false,
      assets: {
        cleanPlate: { width: 1920, height: 1080, label: 'clean-plate' },
        freeze: { width: 1280, height: 720, label: 'freeze-frame' },
        hasCleanPlate: true,
      },
    });
    const images = ctx.calls.filter((call) => call.op === 'drawImage');
    assert.ok(images.length > 0, id + ' draws an image');
    const drewClean = images.some((call) => call.args[0] && call.args[0].label === 'clean-plate');
    const drewFreeze = images.some((call) => call.args[0] && call.args[0].label === 'freeze-frame');
    assert.ok(drewClean || (id === 'naruto-disappear' && drewFreeze), id + ' uses its clean plate');
    if (id !== 'naruto-disappear') assert.ok(drewClean, id + ' shows the clean plate');
  }

  // Fallback frames never draw clean plate/freeze and never fill the whole frame opaque.
  for (const id of CLEAN_PLATE_ACTIONS) {
    const ctx = fakeCtx();
    for (let elapsed = 0; elapsed <= engine.DURATION_HINTS[id]; elapsed += 150) {
      ctx.calls.length = 0;
      overlay.drawAction(ctx, 1280, 720, {
        actionId: id,
        elapsedMs: elapsed,
        durationMs: engine.DURATION_HINTS[id],
        params: { hideSeconds: 8 },
        fallback: true,
        assets: {
          cleanPlate: { width: 1920, height: 1080, label: 'clean-plate' },
          freeze: { width: 1280, height: 720, label: 'freeze-frame' },
          hasCleanPlate: false,
        },
      });
      assert.equal(
        ctx.calls.filter((call) => call.op === 'drawImage').length,
        0,
        id + ' fallback draws no full-frame image',
      );
      const opaqueFull = ctx.calls.filter(
        (call) =>
          call.op === 'fillRect' &&
          call.args[0] <= 0 &&
          call.args[1] <= 0 &&
          call.args[2] >= 1280 &&
          call.args[3] >= 720 &&
          call.globalAlpha >= 0.9,
      );
      assert.equal(opaqueFull.length, 0, id + ' fallback never covers the whole frame opaquely');
      assert.ok(ctx.calls.length > 0, id + ' fallback still draws a limited smoke cue');
    }
  }
});

test('freeze actions paint their screenshot; missing image uses an opaque card, not a transparent hole', () => {
  for (const id of ['emergency-meeting', 'za-warudo', 'you-died', 'buffering', 'shock-punch-in']) {
    const ctx = fakeCtx();
    overlay.drawAction(ctx, 1280, 720, {
      actionId: id,
      elapsedMs: 500,
      durationMs: engine.DURATION_HINTS[id],
      params: {},
      fallback: false,
      assets: {
        cleanPlate: null,
        freeze: { width: 1280, height: 720, label: 'freeze-frame' },
        hasCleanPlate: false,
      },
    });
    const images = ctx.calls.filter((call) => call.op === 'drawImage');
    assert.ok(
      images.some((call) => call.args[0] && call.args[0].label === 'freeze-frame'),
      id + ' draws the freeze screenshot',
    );
  }
});

test('Togi Sunflower is an original placeholder with two figures fading into a sunflower', () => {
  const ctx = fakeCtx();
  const base = {
    actionId: 'togi-sunflower',
    durationMs: 3000,
    params: {},
    assets: {},
  };
  overlay.drawAction(ctx, 1280, 720, { ...base, elapsedMs: 400 });
  const earlyText = ctx.calls.filter((call) => call.op === 'fillText').map((call) => String(call.args[0]));
  assert.ok(earlyText.some((text) => text.includes('TOGI')), 'early frame labels the placeholder');

  ctx.calls.length = 0;
  overlay.drawAction(ctx, 1280, 720, { ...base, elapsedMs: 2300 });
  const lateText = ctx.calls.filter((call) => call.op === 'fillText').map((call) => String(call.args[0]));
  assert.ok(lateText.some((text) => text.includes('TOGI SUNFLOWER')), 'late frame names the sunflower');
  assert.ok(
    ctx.calls.some((call) => call.op === 'ellipse'),
    'sunflower petals are drawn procedurally',
  );

  const html = readFileSync(new URL('../src/overlay/overlay.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/overlay/overlay.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../src/overlay/overlay.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /https?:\/\//, 'no external URLs in the overlay page');
  const backgrounds = [...css.matchAll(/background:\s*([^;]+);/g)].map((match) => match[1].trim());
  assert.ok(backgrounds.length >= 2, 'CSS sets the page background explicitly');
  assert.ok(backgrounds.every((value) => value === 'transparent'), 'the page stays transparent');
  assert.doesNotMatch(js, /<audio|new Audio|AudioContext/, 'the overlay never plays audio');
});

function fakeCtx() {
  const target = {
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    filter: 'none',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
  };
  const calls = [];
  const gradient = { addColorStop() {} };
  const record = (op) => (...args) => {
    if (op === 'createLinearGradient' || op === 'createRadialGradient') {
      calls.push({ op, args, globalAlpha: target.globalAlpha, fillStyle: target.fillStyle });
      return gradient;
    }
    if (op === 'measureText') return { width: String(args[0] || '').length * 8 };
    calls.push({ op, args, globalAlpha: target.globalAlpha, fillStyle: target.fillStyle });
    return undefined;
  };
  const ctx = new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      return record(String(prop));
    },
    set(obj, prop, value) {
      obj[prop] = value;
      return true;
    },
  });
  ctx.calls = calls;
  return ctx;
}

test('negative advance starts the effect partway and ends early; positive startAt delays it', async () => {
  const { controller, sent, frames, clock } = harness();
  await cue(controller, 'early', 'custom', {
    durationMs: 2000,
    params: { custom: { id: 'early', name: 'Early', text: 'HI', style: 'banner', background: 'dark', durationMs: 2000, found: true } },
  });
  await controller.handleMessage({ type: 'start', id: 'early', startAt: clock.now() - 1000, advanceMs: 500 });
  assert.deepEqual(sent.at(-1), { type: 'started', id: 'early' });
  const first = frames.at(-1);
  assert.ok(first && first.elapsedMs === 500, 'first frame already starts 500 ms into the preset');
  clock.advance(1400);
  assert.equal(controller.state.phase, 'running', 'still visible just before the shortened end');
  clock.advance(120);
  assert.equal(controller.state.phase, 'idle', 'ends 500 ms early');
  assert.ok(sent.some((m) => m.type === 'done' && m.id === 'early'));

  await cue(controller, 'late', 'element-of-surprise', { durationMs: 1500 });
  await start(controller, 'late', clock.now() + 200);
  assert.equal(sent.filter((m) => m.type === 'started' && m.id === 'late').length, 0);
  clock.advance(210);
  assert.ok(sent.some((m) => m.type === 'started' && m.id === 'late'));
});
