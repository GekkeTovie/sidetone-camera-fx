// Custom Effect presets: safe normalization, storage, resolution and canvas drawing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const overlay = require('../src/overlay/overlay.js');

async function loadPresets() {
  return import(pathToFileURL(path.join(ROOT, 'dist', 'core', 'presets.js')).href);
}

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
    calls.push({ op, args, globalAlpha: target.globalAlpha, fillStyle: target.fillStyle, strokeStyle: target.strokeStyle });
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

test('preset normalization strips markup/control text, clamps values and forces exact chroma green', async () => {
  const { normalizeCustomPreset, CHROMA_GREEN } = await loadPresets();
  assert.equal(CHROMA_GREEN, '#00b140');
  assert.equal(normalizeCustomPreset(null), null);
  assert.equal(normalizeCustomPreset('nope'), null);

  const clean = normalizeCustomPreset({
    id: 'My-Bad-ID',
    name: '  <b>My</b>\u0000 effect  ',
    text: '<img src=x onerror=alert(1)>' + 'A'.repeat(90),
    subtext: '\u0007line   one\nline two',
    style: 'green',
    background: 'transparent',
    color: '#FFF',
    accent: 'red',
    durationMs: 999999,
    offsetMs: -9999,
  });
  assert.ok(clean);
  assert.equal(clean.id, 'my-bad-id');
  assert.equal(clean.name, '<b>My</b> effect');
  assert.equal(clean.text.length, 48, 'text is capped at 48 characters');
  assert.ok(clean.text.startsWith('<img src=x onerror=alert(1)>'), 'markup stays literal text, not parsed');
  assert.equal(/[\u0000-\u001f\u007f]/.test(clean.text + clean.subtext), false);
  assert.equal(clean.style, 'green');
  assert.equal(clean.background, 'green', 'green layout always uses the chroma background');
  assert.equal(clean.color, '#ffffff');
  assert.equal(clean.accent, '#f2a43a');
  assert.equal(clean.durationMs, 15000);
  assert.equal(clean.offsetMs, -500);

  const low = normalizeCustomPreset({ durationMs: 1, offsetMs: 9999, color: '#12abef', style: 'weird', background: 'weird' });
  assert.equal(low.durationMs, 300);
  assert.equal(low.offsetMs, 500);
  assert.equal(low.color, '#12abef');
  assert.equal(low.style, 'banner');
  assert.equal(low.background, 'dark');
});

test('preset templates are valid and lists dedupe, cap and save/load atomically', async () => {
  const mod = await loadPresets();
  assert.equal(mod.PRESET_TEMPLATES.length, 3);
  for (const template of mod.PRESET_TEMPLATES) {
    assert.deepEqual(mod.normalizeCustomPreset(template), template);
  }
  assert.ok(mod.PRESET_TEMPLATES.some((preset) => preset.style === 'green' && preset.background === 'green'));

  const list = mod.normalizePresetList([
    { id: 'one', name: 'One' },
    { id: 'one', name: 'Duplicate' },
    { id: 'two', name: 'Two', durationMs: 50 },
    null,
  ]);
  assert.deepEqual(list.map((preset) => preset.id), ['one', 'two']);
  assert.equal(list[1].durationMs, 300);

  const many = Array.from({ length: 50 }, (_, index) => ({ id: `p-${index}`, name: `P ${index}` }));
  assert.equal(mod.normalizePresetList(many).length, mod.MAX_PRESETS);
  assert.equal(mod.uniquePresetId('one', list), 'one-2');
  assert.equal(mod.uniquePresetId('three', list), 'three');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camera-fx-presets-'));
  try {
    assert.deepEqual(mod.loadPresets(dir), [], 'missing file is an empty list');
    const saved = mod.savePresets(dir, mod.PRESET_TEMPLATES);
    assert.equal(saved.length, 3);
    assert.ok(fs.existsSync(path.join(dir, 'camera-fx-presets.json')));
    assert.deepEqual(mod.loadPresets(dir), saved);
    fs.writeFileSync(path.join(dir, 'camera-fx-presets.json'), '{broken json');
    assert.deepEqual(mod.loadPresets(dir), [], 'broken file falls back safely');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveCustomPreset picks inline drafts, saved presets and a safe missing card', async () => {
  const mod = await loadPresets();
  const saved = mod.normalizePresetList([{ id: 'saved-one', name: 'Saved', text: 'HELLO', style: 'banner', durationMs: 1700, offsetMs: 120 }]);

  const inline = mod.resolveCustomPreset({ customPreset: { id: 'draft', name: 'Draft', text: 'DRAFT', style: 'badge' } }, saved);
  assert.equal(inline.preset.id, 'draft');
  assert.equal(inline.params.text, 'DRAFT');
  assert.equal(inline.params.found, true);

  const named = mod.resolveCustomPreset({ preset: 'SAVED-ONE' }, saved);
  assert.equal(named.preset.id, 'saved-one');
  assert.equal(named.params.durationMs, 1700);
  assert.equal(named.params.offsetMs, 120);

  const first = mod.resolveCustomPreset({}, saved);
  assert.equal(first.preset.id, 'saved-one', 'without a code the first saved preset is used');

  const missing = mod.resolveCustomPreset({ preset: 'nope' }, saved);
  assert.equal(missing.preset, null);
  assert.equal(missing.params.found, false);
  assert.match(String(missing.params.text), /nope/);
});

test('Custom Effect draws an exact full-frame #00b140 green, keeps text as text and ends clean', () => {
  const green = {
    id: 'green-screen-pop',
    name: 'Green screen pop',
    text: '<b>GREEN</b>',
    subtext: '',
    style: 'green',
    background: 'green',
    color: '#ffffff',
    accent: '#07130d',
    durationMs: 2000,
    offsetMs: 0,
    found: true,
  };
  for (const elapsed of [0, 250, 1000, 1950]) {
    const ctx = fakeCtx();
    overlay.drawAction(ctx, 1280, 720, {
      actionId: 'custom',
      elapsedMs: elapsed,
      durationMs: 2000,
      params: { custom: green },
    });
    const fullGreen = ctx.calls.filter(
      (call) =>
        call.op === 'fillRect' &&
        String(call.fillStyle).toLowerCase() === '#00b140' &&
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === 1280 &&
        call.args[3] === 720,
    );
    assert.equal(fullGreen.length, 1, `one solid full-frame green fill at ${elapsed} ms`);
    assert.equal(fullGreen[0].globalAlpha, 1, 'the green never fades');
  }

  const ctx = fakeCtx();
  overlay.drawAction(ctx, 1280, 720, {
    actionId: 'custom',
    elapsedMs: 500,
    durationMs: 2000,
    params: { custom: green },
  });
  const texts = [...ctx.calls.filter((call) => call.op === 'fillText'), ...ctx.calls.filter((call) => call.op === 'strokeText')];
  assert.ok(texts.length > 0, 'headline text is drawn');
  assert.ok(texts.every((call) => call.args[0] === '<b>GREEN</b>'), 'markup is drawn literally, never parsed');
  assert.equal(ctx.calls.some((call) => call.op === 'fill' && call.args && typeof call.args[0] === 'string' && call.args[0].includes('<')), false, 'no HTML path from preset text');

  const dark = fakeCtx();
  overlay.drawAction(dark, 1280, 720, {
    actionId: 'custom',
    elapsedMs: 400,
    durationMs: 2000,
    params: {
      custom: {
        id: 'banner',
        name: 'Banner',
        text: 'NOW PLAYING',
        subtext: 'A new moment',
        style: 'banner',
        background: 'dark',
        color: '#fff3d6',
        accent: '#f2a43a',
        durationMs: 2000,
        offsetMs: 0,
        found: true,
      },
    },
  });
  assert.ok(dark.calls.some((call) => call.op === 'fillText' && call.args[0] === 'NOW PLAYING'));
  assert.ok(dark.calls.some((call) => call.op === 'fillText' && call.args[0] === 'A new moment'));

  const badge = fakeCtx();
  overlay.drawAction(badge, 1280, 720, {
    actionId: 'custom',
    elapsedMs: 400,
    durationMs: 2000,
    params: {
      custom: {
        id: 'badge',
        name: 'Badge',
        text: 'HELLO CHAT',
        subtext: '',
        style: 'badge',
        background: 'transparent',
        color: '#fff7e6',
        accent: '#ffb347',
        durationMs: 2000,
        offsetMs: 0,
        found: true,
      },
    },
  });
  assert.equal(
    badge.calls.some((call) => call.op === 'fillRect' && call.args[2] === 1280 && call.args[3] === 720),
    false,
    'transparent badge does not paint a full-frame background',
  );
  assert.ok(badge.calls.some((call) => call.op === 'fillText' && call.args[0] === 'HELLO CHAT'));

  const missing = fakeCtx();
  overlay.drawAction(missing, 1280, 720, {
    actionId: 'custom',
    elapsedMs: 400,
    durationMs: 2200,
    params: {
      custom: {
        id: 'nope',
        name: 'Preset missing',
        text: 'Preset "nope" was not found',
        subtext: 'Pick Custom Effect and enter a preset code.',
        style: 'banner',
        background: 'dark',
        color: '#fff3d6',
        accent: '#e24b50',
        durationMs: 2200,
        offsetMs: 0,
        found: false,
      },
    },
  });
  assert.ok(missing.calls.some((call) => call.op === 'fillText' && String(call.args[0]).includes('nope')));
});

test('companion config keeps Binding.preset for Custom Effect and normalizes it safely', async () => {
  const { normalizeConfig } = await import(pathToFileURL(path.join(ROOT, 'dist', 'core', 'config.js')).href);
  const cfg = normalizeConfig({
    bindings: [
      { soundId: 's1', actionId: 'custom', preset: 'My-Green' },
      { soundId: 's2', actionId: 'custom', preset: 'My Green!!<script>' },
      { soundId: 's3', actionId: 'element-of-surprise', preset: 'ignored' },
    ],
    presets: [{ id: 'my-green', name: 'My green', style: 'green', offsetMs: 120, durationMs: 1800 }],
  });
  assert.equal(cfg.bindings[0].preset, 'my-green', 'preset code is slugged for the companion');
  assert.equal(cfg.bindings[1].preset, undefined, 'invalid preset code is dropped');
  assert.equal(cfg.presets.length, 1);
  assert.equal(cfg.presets[0].offsetMs, 120);
});
