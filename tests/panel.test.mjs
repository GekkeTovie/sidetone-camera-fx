import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const panel = require('../src/panel/panel.js');

test('panel falls back to the baked-in schema and keeps all 16 actions', () => {
  const schema = panel.normalizeSchema(null);
  assert.equal(schema.actionIds.length, 16);
  assert.ok(schema.actionIds.includes('togi-sunflower'));
  const keys = schema.settingsFields.map((field) => field.key);
  for (const key of ['obsUrl', 'flashbangEnabled', 'flashMaxOpacity', 'flashCooldownMs', 'cleanPlateFile', 'bossName']) {
    assert.ok(keys.includes(key), `missing setting ${key}`);
  }
  assert.equal(schema.settingsByKey.flashbangEnabled.type, 'boolean');
  assert.equal(schema.settingsByKey.flashMaxOpacity.control, 'slider');
});

test('panel derives fields and action options from a manifest-style schema', () => {
  const manifestSchema = {
    type: 'object',
    properties: {
      obsUrl: { type: 'string', title: 'OBS-adres', default: 'ws://127.0.0.1:4455' },
      flashMaxOpacity: { type: 'number', title: 'Flits', minimum: 0.05, maximum: 0.65, step: 0.05, default: 0.65 },
    },
    'x-perSound': { actionId: { type: 'string', enum: ['flashbang', 'boss-intro'] } },
    'x-actionOptions': {
      flashbang: [
        { key: 'flashOpacity', type: 'number', title: 'Sterkte', minimum: 0.05, maximum: 0.65, step: 0.05, default: 0.65, control: 'slider' },
        { key: 'flashPulses', type: 'integer', title: 'Pulsen', minimum: 1, maximum: 2, default: 2 },
      ],
      'boss-intro': [{ key: 'bossName', type: 'text', title: 'Naam', maxLength: 60, default: 'STREAM BOSS' }],
    },
  };
  const schema = panel.normalizeSchema(manifestSchema);
  assert.deepEqual(schema.actionIds, ['flashbang', 'boss-intro']);
  assert.equal(schema.settingsByKey.obsUrl.title, 'OBS-adres');
  // Safety-critical settings that the schema omitted are still present.
  assert.ok(schema.settingsByKey.flashbangEnabled);
  assert.ok(schema.settingsByKey.flashCooldownMs);
  const fields = panel.buildActionFields(schema, 'flashbang');
  assert.deepEqual(fields.map((field) => field.key), ['flashOpacity', 'flashPulses']);
  assert.deepEqual(panel.buildActionFields(schema, 'boss-intro').map((field) => field.key), ['bossName']);
  assert.deepEqual(panel.buildActionFields(schema, 'naruto-disappear'), []);
  assert.deepEqual(panel.buildActionFields(schema, 'not-an-action'), []);
  // Action ids outside the enum are filtered out.
  const filtered = panel.normalizeSchema({ ...manifestSchema, 'x-perSound': { actionId: { enum: ['flashbang', 'bogus'] } } });
  assert.deepEqual(filtered.actionIds, ['flashbang']);
});

test('clampFieldValue and clampSettingsValues enforce hard safety limits', () => {
  const schema = panel.normalizeSchema(null);
  const opacityField = schema.settingsByKey.flashMaxOpacity;
  assert.equal(panel.clampFieldValue(opacityField, 1), 0.65);
  assert.equal(panel.clampFieldValue(opacityField, -2), 0.05);
  assert.equal(panel.clampFieldValue(schema.settingsByKey.flashPulses, 9), 2);
  assert.equal(panel.clampFieldValue(schema.settingsByKey.flashPulses, 0), 1);
  assert.equal(panel.clampFieldValue(schema.settingsByKey.overlayWidth, 10), 320);
  assert.equal(panel.clampFieldValue(schema.settingsByKey.overlayWidth, 99999), 3840);

  const clamped = panel.clampSettingsValues(schema, {
    flashMaxOpacity: 0.99,
    flashPulses: 5,
    flashCooldownMs: 10,
    maxDurationMs: 99999,
    overlayOffsetMs: -900,
    bossName: '   ',
  });
  assert.equal(clamped.flashMaxOpacity, 0.65);
  assert.equal(clamped.flashPulses, 2);
  assert.equal(clamped.flashCooldownMs, 1200);
  assert.equal(clamped.maxDurationMs, 15000);
  assert.equal(clamped.overlayOffsetMs, -500);
  assert.equal(clamped.bossName, 'STREAM BOSS');

  // Even a schema without limits cannot push the flash over the hard bounds.
  const loose = panel.normalizeSchema({
    properties: { flashMaxOpacity: { type: 'number' }, flashPulses: { type: 'integer' }, flashCooldownMs: { type: 'integer' } },
  });
  const looseClamped = panel.clampSettingsValues(loose, { flashMaxOpacity: 4, flashPulses: 10, flashCooldownMs: 1 });
  assert.equal(looseClamped.flashMaxOpacity, 0.65);
  assert.equal(looseClamped.flashPulses, 2);
  assert.equal(looseClamped.flashCooldownMs, 1200);
});

test('action option clamping keeps flash, hide time and box inside bounds', () => {
  const schema = panel.normalizeSchema(null);
  const flash = schema.actionOptions.flashbang;
  const opacity = flash.find((field) => field.key === 'flashOpacity');
  const pulses = flash.find((field) => field.key === 'flashPulses');
  const duration = flash.find((field) => field.key === 'durationMs');
  assert.equal(panel.clampOptionValue(opacity, 3), 0.65);
  assert.equal(panel.clampOptionValue(opacity, 0.3), 0.3);
  assert.equal(panel.clampOptionValue(pulses, 7), 2);
  assert.equal(panel.clampOptionValue(pulses, 0), 1);
  assert.equal(panel.clampOptionValue(duration, 50), 200);
  assert.equal(panel.clampOptionValue(duration, 99999), 800);

  const hide = schema.actionOptions['instant-transmission'][0];
  assert.equal(panel.clampOptionValue(hide, 1), 2);
  assert.equal(panel.clampOptionValue(hide, 20), 8);

  const boxField = schema.actionOptions.censored[0];
  const box = panel.clampOptionValue(boxField, { x: 0.9, y: 0.9, w: 0.8, h: 0.8 });
  assert.ok(box.x >= 0 && box.x <= 1);
  assert.ok(box.y >= 0 && box.y <= 1);
  assert.ok(box.x + box.w <= 1.0001);
  assert.ok(box.y + box.h <= 1.0001);
  assert.ok(box.w >= 0.05 && box.h >= 0.05);
  // Garbage falls back to the default box.
  const fallbackBox = panel.clampOptionValue(boxField, 'nonsense');
  assert.deepEqual(fallbackBox, boxField.default);
});

test('buildChoice validates the action, clamps options and omits defaults', () => {
  const schema = panel.normalizeSchema(null);
  assert.equal(panel.buildChoice('bogus', {}, schema), null);
  assert.deepEqual(panel.buildChoice('boss-intro', { bossName: '  STREAM BOSS  ' }, schema), { actionId: 'boss-intro' });
  assert.deepEqual(panel.buildChoice('boss-intro', { bossName: '  DE BAAS  ' }, schema), {
    actionId: 'boss-intro',
    options: { bossName: 'DE BAAS' },
  });
  const flash = panel.buildChoice('flashbang', { flashOpacity: 0.4, flashPulses: 9, durationMs: 800, unknown: 1 }, schema);
  // flashPulses 9 clamps to 2 and durationMs 800 equals the default, so both are omitted.
  assert.deepEqual(flash, { actionId: 'flashbang', options: { flashOpacity: 0.4 } });
  assert.deepEqual(panel.buildChoice('flashbang', { flashPulses: 1 }, schema), {
    actionId: 'flashbang',
    options: { flashPulses: 1 },
  });
  // 0.99 clamps to the 0.65 default, so it is omitted and the global default applies.
  assert.deepEqual(panel.buildChoice('flashbang', { flashOpacity: 0.99 }, schema), { actionId: 'flashbang' });
  // Unknown fields are never stored.
  assert.deepEqual(panel.buildChoice('togi-sunflower', { flashOpacity: 0.2 }, schema), { actionId: 'togi-sunflower' });
});

test('normalizePerSoundMap drops invalid entries and keeps valid ones', () => {
  const map = panel.normalizePerSoundMap({
    a: { actionId: 'flashbang', options: { flashOpacity: 0.5 } },
    b: { actionId: 'nope' },
    c: null,
    d: { actionId: 'togi-sunflower' },
  });
  assert.deepEqual(Object.keys(map).sort(), ['a', 'd']);
  assert.equal(map.a.options.flashOpacity, 0.5);
  assert.deepEqual(map.d, { actionId: 'togi-sunflower' });
  assert.deepEqual(panel.normalizePerSoundMap(null), {});
});

test('search, labels and formatting helpers behave', () => {
  const sounds = [
    { id: 's1', name: 'Flashbang' },
    { id: 's2', name: 'Ninja poof' },
    { id: 'abc', name: '' },
  ];
  assert.equal(panel.filterSounds(sounds, '').length, 3);
  assert.deepEqual(panel.filterSounds(sounds, 'flash').map((s) => s.id), ['s1']);
  assert.deepEqual(panel.filterSounds(sounds, 'ABC').map((s) => s.id), ['abc']);
  assert.deepEqual(panel.filterSounds(null, 'x'), []);
  assert.equal(panel.statusLabel('ready'), 'Ready');
  assert.equal(panel.statusLabel('needs_setup'), 'Needs setup');
  // Legacy hyphenated status value is still shown correctly.
  assert.equal(panel.statusLabel('needs-setup'), 'Needs setup');
  assert.equal(panel.statusLabel('error'), 'Error');
  assert.equal(panel.statusLabel('off'), 'Off');
  assert.equal(panel.resultLabel('started'), 'Started');
  assert.equal(panel.formatLatency(42.4), '42 ms');
  assert.equal(panel.formatLatency(undefined), '—');
  assert.match(panel.formatTime(1766172000000), /\d{2}:\d{2}:\d{2}/);
  assert.equal(panel.formatPercent({ key: 'flashOpacity' }, 0.5), '50%');
  assert.equal(panel.formatPercent({ key: 'hideSeconds', unit: 's' }, 8), '8 s');
});
