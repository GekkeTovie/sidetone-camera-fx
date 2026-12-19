import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  ACTIONS,
  ACTION_IDS,
  actionById,
  actionEnabled,
  bindingForSound,
  isActionId,
} = require('../dist/core/actions.js');
const {
  DEFAULT_CONFIG,
  FLASH_MAX_OPACITY,
  configPath,
  loadConfig,
  normalizeConfig,
  saveConfig,
} = require('../dist/core/config.js');
const { CueGate, actionDurationMs, hideSecondsFor } = require('../dist/core/state.js');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'camera-fx-core-'));

const config = (patch = {}) => normalizeConfig({ ...DEFAULT_CONFIG, enabled: true, ...patch });

const ready = { hasCleanPlate: true, hasObs: true, hasOverlay: true };

test('there are 16 actions in plan order, numbered 1..16', () => {
  assert.equal(ACTIONS.length, 16);
  assert.equal(ACTION_IDS.length, 16);
  assert.deepEqual(ACTION_IDS, [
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
  ]);
  assert.deepEqual(ACTIONS.map((action) => action.number), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.equal(new Set(ACTION_IDS).size, 16, 'ids are unique');
  for (const action of ACTIONS) {
    assert.ok(action.name && action.short && action.description && action.soundHint, `${action.id} has text`);
    assert.ok(action.durationMs > 0);
  }
});

test('Togi Sunflower is action 16 and is an original placeholder', () => {
  const togi = actionById('togi-sunflower');
  assert.equal(togi.number, 16);
  assert.equal(togi.name, 'Togi Sunflower');
  assert.equal(togi.actionClass, 'overlay');
  assert.equal(togi.durationMs, 3000);
  assert.equal(togi.needsCleanPlate, false);
  assert.equal(togi.needsScreenshot, false);
  assert.match(togi.description, /original/i);
  assert.match(togi.soundHint, /own|free/i);
});

test('flashbang is opt-in and off by default; other actions are on', () => {
  const flash = actionById('flashbang');
  assert.equal(flash.optIn, true);
  assert.equal(flash.defaultEnabled, false);
  assert.equal(flash.flashMaxOpacity, 0.65);
  assert.equal(flash.flashPulses, 2);
  assert.equal(flash.cooldownMs, 1200);
  assert.equal(actionEnabled(DEFAULT_CONFIG, flash), false);
  assert.equal(actionEnabled(config({ actionSettings: { flashbang: { enabled: true } } }), flash), true);
  assert.equal(actionEnabled(DEFAULT_CONFIG, actionById('element-of-surprise')), true);
  assert.equal(
    actionEnabled(config({ actionSettings: { 'element-of-surprise': { enabled: false } } }), actionById('element-of-surprise')),
    false,
  );
});

test('short overlays restart and long actions ignore; Togi is the explicit restart exception', () => {
  const restart = ['flashbang', 'element-of-surprise', 'naruto-disappear', 'rage-quit', 'censored', 'shock-punch-in', 'togi-sunflower'];
  const ignore = ['wood-log', 'instant-transmission', 'emergency-meeting', 'za-warudo', 'you-died', 'fake-bsod', 'anime-power-up', 'buffering', 'boss-intro'];
  for (const id of restart) assert.equal(actionById(id).busyPolicy, 'restart', id);
  for (const id of ignore) assert.equal(actionById(id).busyPolicy, 'ignore', id);
});

test('action lookup and id guard reject unknown values', () => {
  assert.equal(actionById('nope'), undefined);
  assert.equal(actionById(''), undefined);
  assert.equal(isActionId('flashbang'), true);
  assert.equal(isActionId('nope'), false);
  assert.equal(isActionId(null), false);
  assert.equal(isActionId(42), false);
});

test('bindingForSound returns the first binding and ignores empty ids', () => {
  const cfg = config({
    bindings: [
      { soundId: 's1', actionId: 'flashbang' },
      { soundId: 's1', actionId: 'you-died' },
      { soundId: 's2', actionId: 'togi-sunflower' },
    ],
  });
  assert.deepEqual(bindingForSound(cfg, 's1'), { soundId: 's1', actionId: 'flashbang' });
  assert.deepEqual(bindingForSound(cfg, 's2'), { soundId: 's2', actionId: 'togi-sunflower' });
  assert.equal(bindingForSound(cfg, 'missing'), null);
  assert.equal(bindingForSound(cfg, ''), null);
});

test('default config matches the plan', () => {
  assert.equal(DEFAULT_CONFIG.version, 1);
  assert.equal(DEFAULT_CONFIG.enabled, false);
  assert.equal(DEFAULT_CONFIG.obs.url, 'ws://127.0.0.1:4455');
  assert.equal(DEFAULT_CONFIG.obs.scene, 'SideTone Camera FX');
  assert.equal(DEFAULT_CONFIG.obs.overlayInputName, 'SideTone Camera FX Overlay');
  assert.equal(DEFAULT_CONFIG.obs.overlayWidth, 1280);
  assert.equal(DEFAULT_CONFIG.obs.overlayHeight, 720);
  assert.equal(DEFAULT_CONFIG.flash.maxOpacity, 0.65);
  assert.equal(DEFAULT_CONFIG.flash.pulses, 2);
  assert.equal(DEFAULT_CONFIG.flash.cooldownMs, 1200);
  assert.equal(DEFAULT_CONFIG.maxDurationMs, 15000);
  assert.equal(DEFAULT_CONFIG.overlayOffsetMs, 0);
  assert.equal(DEFAULT_CONFIG.cleanPlateFile, '');
  assert.equal(DEFAULT_CONFIG.autoStartVirtualCam, false);
  assert.equal(DEFAULT_CONFIG.bossName, 'STREAM BOSS');
  assert.deepEqual(DEFAULT_CONFIG.bindings, []);
  assert.deepEqual(DEFAULT_CONFIG.actionSettings, {});
});

test('normalizeConfig fills defaults from junk input', () => {
  assert.deepEqual(normalizeConfig(undefined), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig('nope'), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig([]), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);
});

test('normalizeConfig clamps flash safety limits', () => {
  const high = normalizeConfig({ flash: { maxOpacity: 0.99, pulses: 9, cooldownMs: 50 } });
  assert.equal(high.flash.maxOpacity, FLASH_MAX_OPACITY);
  assert.equal(high.flash.maxOpacity, 0.65);
  assert.equal(high.flash.pulses, 2);
  assert.equal(high.flash.cooldownMs, 1200);

  const low = normalizeConfig({ flash: { maxOpacity: -2, pulses: 0, cooldownMs: -10 } });
  assert.equal(low.flash.maxOpacity, 0);
  assert.equal(low.flash.pulses, 1);
  assert.equal(low.flash.cooldownMs, 1200);

  const custom = normalizeConfig({ flash: { maxOpacity: 0.4, pulses: 1, cooldownMs: 2500 } });
  assert.deepEqual(custom.flash, { maxOpacity: 0.4, pulses: 1, cooldownMs: 2500 });
});

test('normalizeConfig clamps durations, hide seconds and overlay offset', () => {
  const low = normalizeConfig({ maxDurationMs: 10, overlayOffsetMs: -9999 });
  assert.equal(low.maxDurationMs, 1000);
  assert.equal(low.overlayOffsetMs, -500);
  const high = normalizeConfig({ maxDurationMs: 999999, overlayOffsetMs: 9999 });
  assert.equal(high.maxDurationMs, 15000);
  assert.equal(high.overlayOffsetMs, 500);
  const hideLow = normalizeConfig({ actionSettings: { 'instant-transmission': { hideSeconds: 0.2 } } });
  assert.equal(hideLow.actionSettings['instant-transmission'].hideSeconds, 2);
  const hideHigh = normalizeConfig({ actionSettings: { 'instant-transmission': { hideSeconds: 99 } } });
  assert.equal(hideHigh.actionSettings['instant-transmission'].hideSeconds, 8);
});

test('normalizeConfig drops unknown actions and bad bindings, keeps valid ones once', () => {
  const cfg = normalizeConfig({
    bindings: [
      { soundId: '  s1  ', actionId: 'flashbang' },
      { soundId: 's1', actionId: 'you-died' },
      { soundId: 's2', actionId: 'not-an-action' },
      { soundId: '', actionId: 'you-died' },
      { soundId: 42, actionId: 'you-died' },
      null,
      { soundId: 's3', actionId: 'togi-sunflower' },
    ],
    actionSettings: {
      flashbang: { enabled: true },
      'not-an-action': { enabled: true },
      'instant-transmission': { hideSeconds: 5 },
      'boss-intro': { bossName: '  Big Boss  ' },
      censored: { censoredBox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } },
    },
  });
  assert.deepEqual(cfg.bindings, [
    { soundId: 's1', actionId: 'flashbang' },
    { soundId: 's3', actionId: 'togi-sunflower' },
  ]);
  assert.equal(cfg.actionSettings.flashbang.enabled, true);
  assert.equal(cfg.actionSettings['not-an-action'], undefined);
  assert.equal(cfg.actionSettings['instant-transmission'].hideSeconds, 5);
  assert.equal(cfg.actionSettings['boss-intro'].bossName, 'Big Boss');
  assert.deepEqual(cfg.actionSettings.censored.censoredBox, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
});

test('normalizeConfig sanitizes asset names and text fields', () => {
  assert.equal(normalizeConfig({ cleanPlateFile: '../../secret.jpg' }).cleanPlateFile, 'secret.jpg');
  assert.equal(normalizeConfig({ cleanPlateFile: 'C:\\temp\\clean plate.jpg' }).cleanPlateFile, 'clean plate.jpg');
  assert.equal(normalizeConfig({ cleanPlateFile: '..' }).cleanPlateFile, '');
  assert.equal(normalizeConfig({ cleanPlateFile: 42 }).cleanPlateFile, '');
  assert.equal(normalizeConfig({ bossName: '   ' }).bossName, 'STREAM BOSS');
  assert.equal(normalizeConfig({ obs: { scene: '  ', overlayWidth: 10, overlayHeight: 99999 } }).obs.scene, 'SideTone Camera FX');
  assert.equal(normalizeConfig({ obs: { overlayWidth: 10, overlayHeight: 99999 } }).obs.overlayWidth, 320);
  assert.equal(normalizeConfig({ obs: { overlayWidth: 10, overlayHeight: 99999 } }).obs.overlayHeight, 2160);
});

test('saveConfig writes normalized JSON atomically and loadConfig reads it back', () => {
  const dir = tempDir();
  try {
    const cfg = normalizeConfig({
      enabled: true,
      bindings: [{ soundId: 's1', actionId: 'flashbang' }],
      flash: { maxOpacity: 0.99, pulses: 9, cooldownMs: 1 },
    });
    saveConfig(dir, cfg);
    const file = configPath(dir);
    assert.equal(file, path.join(dir, 'camera-effects.json'));
    assert.ok(fs.existsSync(file));
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'no temp file is left behind');
    const loaded = loadConfig(dir);
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.flash.maxOpacity, 0.65);
    assert.equal(loaded.flash.pulses, 2);
    assert.equal(loaded.flash.cooldownMs, 1200);
    assert.deepEqual(loaded.bindings, [{ soundId: 's1', actionId: 'flashbang' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadConfig falls back to defaults for a missing or broken file', () => {
  const dir = tempDir();
  try {
    assert.deepEqual(loadConfig(dir), DEFAULT_CONFIG);
    fs.writeFileSync(configPath(dir), '{broken json', 'utf8');
    assert.deepEqual(loadConfig(dir), DEFAULT_CONFIG);
    fs.writeFileSync(configPath(dir), JSON.stringify({ enabled: true, flash: { maxOpacity: 1 } }), 'utf8');
    const loaded = loadConfig(dir);
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.flash.maxOpacity, 0.65);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CueGate rejects unknown actions and disabled opt-in actions', () => {
  const gate = new CueGate(config());
  const unknown = gate.canPlay('nope', ready);
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.reason, 'unknown');

  const off = gate.canPlay('flashbang', ready);
  assert.equal(off.allowed, false);
  assert.equal(off.reason, 'disabled');
  assert.equal(off.action.id, 'flashbang');

  const on = new CueGate(config({ actionSettings: { flashbang: { enabled: true } } }));
  const allowed = on.canPlay('flashbang', ready);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.action.id, 'flashbang');
  assert.equal(allowed.fallback, false);
  assert.equal(allowed.durationMs, 800);
});

test('CueGate reports unavailable when OBS or the overlay is missing', () => {
  const gate = new CueGate(config());
  const noObs = gate.canPlay('element-of-surprise', { ...ready, hasObs: false });
  assert.equal(noObs.allowed, false);
  assert.equal(noObs.reason, 'unavailable');
  const noOverlay = gate.canPlay('element-of-surprise', { ...ready, hasOverlay: false });
  assert.equal(noOverlay.allowed, false);
  assert.equal(noOverlay.reason, 'unavailable');
  assert.equal(gate.canPlay('element-of-surprise', ready).allowed, true);
});

test('CueGate allows a clean-plate action without a clean plate as a smoke-only fallback', () => {
  const gate = new CueGate(config());
  for (const id of ['naruto-disappear', 'wood-log', 'instant-transmission']) {
    const fallback = gate.canPlay(id, { ...ready, hasCleanPlate: false });
    assert.equal(fallback.allowed, true, id);
    assert.equal(fallback.fallback, true, id);
    assert.equal(fallback.action.id, id);
  }
  const full = gate.canPlay('naruto-disappear', ready);
  assert.equal(full.allowed, true);
  assert.equal(full.fallback, false);
  assert.equal(full.durationMs, 2000);
  assert.equal(gate.canPlay('element-of-surprise', { ...ready, hasCleanPlate: false }).fallback, false);
});

test('CueGate enforces the flashbang cooldown and never restarts inside it', () => {
  const gate = new CueGate(config({ actionSettings: { flashbang: { enabled: true } } }));
  const first = gate.start('flashbang', { now: 1000 });
  assert.equal(first.endsAt, 1800);
  gate.finish('flashbang', first.generation);

  const early = gate.canPlay('flashbang', { ...ready, now: 1500 });
  assert.equal(early.allowed, false);
  assert.equal(early.reason, 'cooldown');

  const atEdge = gate.canPlay('flashbang', { ...ready, now: 2199 });
  assert.equal(atEdge.allowed, false);
  assert.equal(atEdge.reason, 'cooldown');

  const later = gate.canPlay('flashbang', { ...ready, now: 2200 });
  assert.equal(later.allowed, true);

  // While the flash is still running, the cooldown wins over the restart policy.
  gate.start('flashbang', { now: 3000 });
  const during = gate.canPlay('flashbang', { ...ready, now: 3300 });
  assert.equal(during.allowed, false);
  assert.equal(during.reason, 'cooldown');
});

test('CueGate uses a larger configured flash cooldown', () => {
  const gate = new CueGate(
    config({ actionSettings: { flashbang: { enabled: true } }, flash: { cooldownMs: 5000 } }),
  );
  gate.start('flashbang', { now: 0 });
  gate.finish();
  assert.equal(gate.canPlay('flashbang', { ...ready, now: 4999 }).reason, 'cooldown');
  assert.equal(gate.canPlay('flashbang', { ...ready, now: 5000 }).allowed, true);
});

test('CueGate blocks new triggers while a long action runs, and allows restarting a short one', () => {
  const gate = new CueGate(config());
  const long = gate.start('instant-transmission', { now: 0 });
  assert.equal(long.endsAt, 10000);

  const blocked = gate.canPlay('element-of-surprise', { ...ready, now: 1000 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'busy');
  assert.match(blocked.message, /Instant Transmission/);

  const same = gate.canPlay('instant-transmission', { ...ready, now: 1000 });
  assert.equal(same.allowed, false);
  assert.equal(same.reason, 'busy');

  gate.finish('instant-transmission', long.generation);
  assert.equal(gate.canPlay('element-of-surprise', { ...ready, now: 1000 }).allowed, true);

  const short = gate.start('element-of-surprise', { now: 2000 });
  const restart = gate.canPlay('rage-quit', { ...ready, now: 2500 });
  assert.equal(restart.allowed, true, 'a short active overlay may be restarted');
  assert.equal(gate.active(2500).generation, short.generation);
});

test('CueGate expires an action whose end time passed even without finish', () => {
  const gate = new CueGate(config());
  gate.start('element-of-surprise', { now: 0 });
  assert.equal(gate.remainingMs(400), 1100);
  assert.equal(gate.active(1499).actionId, 'element-of-surprise');
  assert.equal(gate.remainingMs(1500), 0);
  assert.equal(gate.active(1500), null);
  assert.equal(gate.canPlay('rage-quit', { ...ready, now: 1500 }).allowed, true);
});

test('CueGate generation guard ignores stale finish calls', () => {
  const gate = new CueGate(config());
  const first = gate.start('element-of-surprise', { now: 0 });
  const second = gate.start('rage-quit', { now: 100 });
  assert.equal(second.generation, first.generation + 1);

  gate.finish('element-of-surprise', first.generation);
  assert.equal(gate.active(200).actionId, 'rage-quit', 'old action cannot clear the new one');
  gate.finish('rage-quit', first.generation);
  assert.equal(gate.active(200).actionId, 'rage-quit', 'old generation cannot clear the new one');
  gate.finish('element-of-surprise', second.generation);
  assert.equal(gate.active(200).actionId, 'rage-quit', 'wrong action id cannot clear it');
  gate.finish('rage-quit', second.generation);
  assert.equal(gate.active(200), null);
});

test('CueGate finish without arguments clears the active action and panic clears at once', () => {
  const gate = new CueGate(config());
  gate.start('za-warudo', { now: 0 });
  gate.finish();
  assert.equal(gate.active(100), null);

  gate.start('za-warudo', { now: 1000 });
  assert.ok(gate.active(1100));
  gate.panic();
  assert.equal(gate.active(1100), null);
  assert.equal(gate.remainingMs(1100), 0);
});

test('CueGate start records fallback and duration, including Instant Transmission hide time', () => {
  const gate = new CueGate(config());
  const fallback = gate.start('naruto-disappear', { hasCleanPlate: false, now: 0 });
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.endsAt, 2000);

  const full = gate.start('naruto-disappear', { hasCleanPlate: true, now: 3000 });
  assert.equal(full.fallback, false);
  assert.equal(full.endsAt, 5000);

  const instant = gate.start('instant-transmission', { now: 6000 });
  assert.equal(instant.endsAt, 16000);
  assert.equal(instant.fallback, false, 'no explicit fallback flag means full action');
});

test('Instant Transmission hide seconds clamp to 2..8 and the global cap applies', () => {
  const spec = actionById('instant-transmission');
  const defaultCfg = config();
  assert.equal(hideSecondsFor(defaultCfg, spec), 8);
  assert.equal(actionDurationMs(defaultCfg, spec), 10000);

  const short = config({ actionSettings: { 'instant-transmission': { hideSeconds: 2 } } });
  assert.equal(hideSecondsFor(short, spec), 2);
  assert.equal(actionDurationMs(short, spec), 4000);

  const tooLong = config({ actionSettings: { 'instant-transmission': { hideSeconds: 99 } } });
  assert.equal(hideSecondsFor(tooLong, spec), 8);

  const capped = config({ maxDurationMs: 5000 });
  assert.equal(actionDurationMs(capped, spec), 5000);
  const gate = new CueGate(capped);
  const running = gate.start('instant-transmission', { now: 0 });
  assert.equal(running.endsAt, 5000);
});

test('CueGate configure applies new limits and opt-ins', () => {
  const gate = new CueGate(config());
  assert.equal(gate.canPlay('flashbang', ready).reason, 'disabled');
  gate.configure(config({ actionSettings: { flashbang: { enabled: true } }, maxDurationMs: 1000 }));
  assert.equal(gate.canPlay('flashbang', ready).allowed, true);
  const decision = gate.canPlay('za-warudo', ready);
  assert.equal(decision.allowed, true);
  assert.equal(decision.durationMs, 1000);
});

test('CueGate accepts an injected clock', () => {
  let now = 5000;
  const gate = new CueGate(config(), { now: () => now });
  gate.start('element-of-surprise');
  assert.equal(gate.remainingMs(), 1500);
  now += 1000;
  assert.equal(gate.remainingMs(), 500);
  now += 600;
  assert.equal(gate.active(), null);
});
