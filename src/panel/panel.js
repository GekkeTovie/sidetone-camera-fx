/**
 * SideTone Camera FX · extension panel for the SideTone extension detail page.
 *
 * Pure helpers are exported for Node tests (module.exports / globalThis.CameraFxPanel).
 * In a browser/Electron webview the panel talks to the SideTone shell over
 * postMessage using the PanelHostMessage / PanelClientMessage types in
 * src/contracts.ts. Fields, limits and per-action options come from the
 * manifest settings schema; the baked-in defaults are only a fallback.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CameraFxPanel = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => api.mount());
    } else {
      api.mount();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------------------------------------------------------------- constants

  const ACTION_IDS = [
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

  const ACTION_NAMES = {
    flashbang: 'Flashbang',
    'element-of-surprise': 'ELEMENT OF SURPRISE',
    'naruto-disappear': 'Naruto Disappear',
    'wood-log': 'Wood Log Substitution Jutsu',
    'instant-transmission': 'Dragon Ball Instant Transmission',
    'emergency-meeting': 'Emergency Meeting',
    'za-warudo': 'ZA WARUDO (Time Stop)',
    'you-died': 'YOU DIED',
    'fake-bsod': 'Fake Blue Screen (BSOD)',
    'rage-quit': 'Rage Quit / Table Flip',
    'anime-power-up': 'Anime Power-Up (Speed Lines)',
    buffering: 'Buffering / Lag Spike',
    censored: 'Censored!',
    'shock-punch-in': 'Shock Punch-In',
    'boss-intro': 'Boss Intro',
    'togi-sunflower': 'Togi Sunflower',
  };

  const DEFAULT_SETTINGS = {
    obsUrl: 'ws://127.0.0.1:4455',
    obsScene: 'SideTone Camera FX',
    cameraSource: '',
    overlayInputName: 'SideTone Camera FX Overlay',
    overlayWidth: 1280,
    overlayHeight: 720,
    flashbangEnabled: false,
    flashMaxOpacity: 0.65,
    flashPulses: 2,
    flashCooldownMs: 1200,
    maxDurationMs: 15000,
    overlayOffsetMs: 0,
    cleanPlateFile: '',
    autoStartVirtualCam: false,
    bossName: 'STREAM BOSS',
  };

  const DEFAULT_SETTINGS_PROPERTIES = {
    obsUrl: {
      type: 'string',
      title: 'OBS WebSocket address',
      description: 'Default ws://127.0.0.1:4455. The extension only connects to localhost.',
      default: 'ws://127.0.0.1:4455',
      format: 'uri',
    },
    obsScene: {
      type: 'string',
      title: 'OBS scene',
      description: 'The dedicated Camera FX scene. The camera source sits at the bottom, the Browser Source above it.',
      default: 'SideTone Camera FX',
      maxLength: 80,
    },
    cameraSource: {
      type: 'string',
      title: 'Camera source',
      description: 'May stay empty: the extension picks the first camera source or creates "SideTone Camera".',
      default: '',
      maxLength: 120,
    },
    overlayInputName: {
      type: 'string',
      title: 'Browser Source name',
      description: 'The warmed-up Browser Source above the camera.',
      default: 'SideTone Camera FX Overlay',
      maxLength: 120,
    },
    overlayWidth: {
      type: 'integer',
      title: 'Overlay width',
      description: 'Width of the Browser Source in pixels.',
      default: 1280,
      minimum: 320,
      maximum: 3840,
      step: 20,
      unit: 'px',
    },
    overlayHeight: {
      type: 'integer',
      title: 'Overlay height',
      description: 'Height of the Browser Source in pixels.',
      default: 720,
      minimum: 240,
      maximum: 2160,
      step: 20,
      unit: 'px',
    },
    flashbangEnabled: {
      type: 'boolean',
      title: 'Enable Flashbang (opt-in)',
      description: 'Off by default. Enable only after confirming the flash warning.',
      default: false,
      'x-warning':
        'Warning: bright white flashes can cause discomfort for people with photosensitivity, migraine or epilepsy.',
    },
    flashMaxOpacity: {
      type: 'number',
      title: 'Maximum flash opacity',
      description: 'At most 65% white. The upper limit is hard and cannot be raised.',
      default: 0.65,
      minimum: 0.05,
      maximum: 0.65,
      step: 0.05,
      'x-control': 'slider',
    },
    flashPulses: {
      type: 'integer',
      title: 'Flash pulse count',
      description: 'At most 2 pulses per Flashbang.',
      default: 2,
      minimum: 1,
      maximum: 2,
      step: 1,
    },
    flashCooldownMs: {
      type: 'integer',
      title: 'Cooldown between flashes',
      description: 'At least 1200 ms between two Flashbangs.',
      default: 1200,
      minimum: 1200,
      maximum: 10000,
      step: 100,
      unit: 'ms',
    },
    maxDurationMs: {
      type: 'integer',
      title: 'Maximum action duration',
      description: 'Hard cap for every camera action (1000–15000 ms).',
      default: 15000,
      minimum: 1000,
      maximum: 15000,
      step: 500,
      unit: 'ms',
    },
    overlayOffsetMs: {
      type: 'integer',
      title: 'Overlay timing offset',
      description: 'A positive value starts the image later. Useful to line up image and sound.',
      default: 0,
      minimum: -500,
      maximum: 500,
      step: 10,
      unit: 'ms',
    },
    cleanPlateFile: {
      type: 'string',
      title: 'Clean plate',
      description: 'Filled in automatically after capturing an empty-room frame. Leave empty to capture again.',
      default: '',
      maxLength: 120,
      readOnly: true,
    },
    autoStartVirtualCam: {
      type: 'boolean',
      title: 'Start virtual camera automatically',
      description: 'Starts the OBS virtual camera when it is off. Pick the output once manually in OBS.',
      default: false,
    },
    bossName: {
      type: 'string',
      title: 'Default boss name',
      description: 'Fallback for the Boss Intro name card when a sound has no name of its own.',
      default: 'STREAM BOSS',
      maxLength: 60,
    },
  };

  const DEFAULT_ACTION_OPTIONS = {
    flashbang: [
      {
        key: 'flashOpacity',
        type: 'number',
        title: 'Flash opacity',
        description: 'For this sound only. At most 65% white.',
        minimum: 0.05,
        maximum: 0.65,
        step: 0.05,
        default: 0.65,
        control: 'slider',
      },
      {
        key: 'flashPulses',
        type: 'integer',
        title: 'Pulses',
        description: '1 or 2 short white pulses.',
        minimum: 1,
        maximum: 2,
        step: 1,
        default: 2,
      },
      {
        key: 'durationMs',
        type: 'integer',
        title: 'Duration',
        description: 'Total duration of the flash (200–800 ms).',
        minimum: 200,
        maximum: 800,
        step: 50,
        default: 800,
        unit: 'ms',
      },
    ],
    'instant-transmission': [
      {
        key: 'hideSeconds',
        type: 'integer',
        title: 'Seconds hidden',
        description: 'How long the person stays out of frame (2–8 seconds).',
        minimum: 2,
        maximum: 8,
        step: 1,
        default: 8,
        unit: 's',
      },
    ],
    'boss-intro': [
      {
        key: 'bossName',
        type: 'text',
        title: 'Name on the card',
        description: 'Custom boss name for this sound (max. 60 characters).',
        maxLength: 60,
        default: 'STREAM BOSS',
      },
    ],
    censored: [
      {
        key: 'censoredBox',
        type: 'box',
        title: 'Censored box',
        description: 'Position and size as a percentage of the camera image (0–100%).',
        default: { x: 0.32, y: 0.22, w: 0.36, h: 0.36 },
      },
    ],
  };

  const DEFAULT_SCHEMA = {
    type: 'object',
    properties: DEFAULT_SETTINGS_PROPERTIES,
    'x-perSound': {
      actionId: {
        type: 'string',
        title: 'Camera action',
        enum: ACTION_IDS,
      },
    },
    'x-actionOptions': DEFAULT_ACTION_OPTIONS,
    'x-actionNames': ACTION_NAMES,
  };

  const STATUS_LABELS = {
    ready: 'Ready',
    needs_setup: 'Needs setup',
    error: 'Error',
    off: 'Off',
  };

  const RESULT_LABELS = {
    started: 'Started',
    blocked: 'Blocked',
    ignored: 'Ignored',
    error: 'Error',
    test: 'Test',
    info: 'Info',
  };

  const ERROR_HINTS = {
    OBS_NOT_CONNECTED: 'Start OBS and the WebSocket server (port 4455), then try again.',
    OBS_AUTH_FAILED: 'Check the OBS WebSocket password and the WebSocket settings in OBS.',
    OVERLAY_PORT_IN_USE: 'Pick a free port or close the other program that is using the port.',
    INVALID_CONFIG: 'Check the settings above and save them again.',
    ASSET_MISSING: 'Capture a clean plate or put the right file in the extension folder.',
    PERMISSION_DENIED: 'Grant the extension permission for OBS and the local overlay in SideTone.',
    SHELL_ERROR: 'Restart the extension in SideTone. The camera in OBS stays visible.',
  };

  // ------------------------------------------------------------ pure helpers

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function numberOr(value, fallback) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.replace(',', '.'));
      if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
  }

  function firstNumber() {
    for (let i = 0; i < arguments.length; i += 1) {
      const value = arguments[i];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return undefined;
  }

  function clampNumber(value, min, max, fallback) {
    let n = numberOr(value, fallback);
    if (typeof min === 'number' && Number.isFinite(min)) n = Math.max(min, n);
    if (typeof max === 'number' && Number.isFinite(max)) n = Math.min(max, n);
    return n;
  }

  function settingFieldFromProp(key, prop) {
    if (!isObject(prop)) return null;
    let type = typeof prop.type === 'string' ? prop.type : 'string';
    if (Array.isArray(prop.enum)) type = 'enum';
    if (!['string', 'number', 'integer', 'boolean', 'enum'].includes(type)) type = 'string';
    const minimum = firstNumber(prop.minimum, prop.min);
    const maximum = firstNumber(prop.maximum, prop.max);
    let control = '';
    if (prop['x-control'] === 'slider' || prop.control === 'slider' || key === 'flashMaxOpacity') {
      control = 'slider';
    }
    const title = typeof prop.title === 'string' && prop.title.trim() ? prop.title.trim() : key;
    return {
      key,
      type,
      title,
      description: typeof prop.description === 'string' ? prop.description : '',
      default: prop.default,
      min: minimum,
      max: maximum,
      step: firstNumber(prop.step, prop['x-step']),
      unit: typeof prop['x-unit'] === 'string' ? prop['x-unit'] : typeof prop.unit === 'string' ? prop.unit : '',
      enum: Array.isArray(prop.enum) ? prop.enum.map((v) => String(v)) : null,
      maxLength: firstNumber(prop.maxLength, prop['x-maxLength']),
      control,
      placeholder: typeof prop.placeholder === 'string' ? prop.placeholder : '',
      readOnly: prop.readOnly === true || prop.readonly === true,
      wide: prop.wide === true || key === 'flashbangEnabled',
      warning: typeof prop['x-warning'] === 'string' ? prop['x-warning'] : '',
      format: typeof prop.format === 'string' ? prop.format : '',
    };
  }

  function actionFieldFromProp(raw, index) {
    if (!isObject(raw) || typeof raw.key !== 'string' || !raw.key.trim()) return null;
    let type = typeof raw.type === 'string' ? raw.type : 'number';
    const aliases = { string: 'text', number: 'number', integer: 'integer', int: 'integer', text: 'text', boolean: 'boolean', box: 'box', enum: 'enum' };
    type = aliases[type] || 'text';
    const minimum = firstNumber(raw.minimum, raw.min);
    const maximum = firstNumber(raw.maximum, raw.max);
    let control = '';
    if (raw['x-control'] === 'slider' || raw.control === 'slider' || raw.key === 'flashOpacity' || raw.key === 'flashMaxOpacity') {
      control = 'slider';
    }
    return {
      key: raw.key.trim(),
      id: `${raw.key.trim()}-${index}`,
      type,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : raw.key,
      description: typeof raw.description === 'string' ? raw.description : '',
      default: raw.default,
      min: minimum,
      max: maximum,
      step: firstNumber(raw.step, raw['x-step']),
      unit: typeof raw['x-unit'] === 'string' ? raw['x-unit'] : typeof raw.unit === 'string' ? raw.unit : '',
      maxLength: firstNumber(raw.maxLength, raw['x-maxLength']),
      control,
      enum: Array.isArray(raw.enum) ? raw.enum.map((v) => String(v)) : null,
      rows: firstNumber(raw.rows),
    };
  }

  /**
   * Accepts either manifest.settings (the JSON Schema with x-perSound /
   * x-actionOptions), a full manifest, or a panel context schema. Unknown or
   * missing pieces fall back to the baked-in schema so the panel stays usable.
   */
  function normalizeSchema(input) {
    let src = isObject(input) ? input : {};
    if (isObject(src.settings)) src = src.settings;
    if (!isObject(src.properties) && isObject(src.schema)) src = src.schema;

    const rawProps = isObject(src.properties) ? src.properties : null;
    const settingsFields = [];
    const seen = new Set();
    if (rawProps) {
      for (const key of Object.keys(rawProps)) {
        const field = settingFieldFromProp(key, rawProps[key]);
        if (!field) continue;
        settingsFields.push(field);
        seen.add(key);
      }
    }
    // Safety-critical fields never disappear from the panel, even when the
    // manifest schema is partial.
    if (!seen.size) seen.clear();
    for (const key of Object.keys(DEFAULT_SETTINGS_PROPERTIES)) {
      if (seen.has(key)) continue;
      const field = settingFieldFromProp(key, DEFAULT_SETTINGS_PROPERTIES[key]);
      if (field) settingsFields.push(field);
      seen.add(key);
    }

    const rawPer = isObject(src['x-perSound'])
      ? src['x-perSound']
      : isObject(src.perSound)
        ? src.perSound
        : null;
    let actionEnum = ACTION_IDS.slice();
    if (rawPer && isObject(rawPer.actionId) && Array.isArray(rawPer.actionId.enum)) {
      const filtered = rawPer.actionId.enum.filter((id) => typeof id === 'string' && ACTION_IDS.includes(id));
      if (filtered.length) actionEnum = filtered;
    } else if (rawPer && Array.isArray(rawPer.enum)) {
      const filtered = rawPer.enum.filter((id) => typeof id === 'string' && ACTION_IDS.includes(id));
      if (filtered.length) actionEnum = filtered;
    }

    const actionNames = Object.assign({}, ACTION_NAMES);
    const rawNames = (rawPer && isObject(rawPer.actionNames) && rawPer.actionNames) || src['x-actionNames'];
    if (isObject(rawNames)) {
      for (const id of ACTION_IDS) {
        if (typeof rawNames[id] === 'string' && rawNames[id].trim()) actionNames[id] = rawNames[id].trim();
      }
    }

    const rawOptions = isObject(src['x-actionOptions'])
      ? src['x-actionOptions']
      : isObject(src.actionOptions)
        ? src.actionOptions
        : null;
    const actionOptions = {};
    for (const id of ACTION_IDS) {
      let list;
      if (rawOptions) {
        list = Array.isArray(rawOptions[id]) ? rawOptions[id] : [];
      } else {
        list = DEFAULT_ACTION_OPTIONS[id] || [];
      }
      const fields = [];
      const keys = new Set();
      list.forEach((entry, index) => {
        const field = actionFieldFromProp(entry, index);
        if (!field || keys.has(field.key)) return;
        keys.add(field.key);
        fields.push(field);
      });
      actionOptions[id] = fields;
    }

    const warning =
      (rawProps && isObject(rawProps.flashbangEnabled) && typeof rawProps.flashbangEnabled['x-warning'] === 'string'
        ? rawProps.flashbangEnabled['x-warning']
        : '') ||
      DEFAULT_SETTINGS_PROPERTIES.flashbangEnabled['x-warning'];

    return {
      settingsFields,
      settingsByKey: Object.fromEntries(settingsFields.map((f) => [f.key, f])),
      actionIds: actionEnum,
      actionNames,
      actionOptions,
      flashWarning: warning,
      raw: src,
    };
  }

  function ensureSchema(schemaLike) {
    if (schemaLike && typeof schemaLike === 'object' && Array.isArray(schemaLike.settingsFields) && schemaLike.actionOptions) {
      return schemaLike;
    }
    return normalizeSchema(schemaLike);
  }

  function buildSettingsFields(schemaLike) {
    return ensureSchema(schemaLike).settingsFields.map((field) => Object.assign({}, field));
  }

  function buildActionFields(schemaLike, actionId) {
    const schema = ensureSchema(schemaLike);
    if (!ACTION_IDS.includes(actionId)) return [];
    return (schema.actionOptions[actionId] || []).map((field) => Object.assign({}, field));
  }

  function clampFieldValue(field, value) {
    if (!isObject(field)) return value;
    const fallback = field.default !== undefined ? field.default : undefined;
    switch (field.type) {
      case 'boolean':
        return value === true || value === 'true' || value === 'on' || value === 1 || value === '1';
      case 'number':
      case 'integer': {
        let n = numberOr(value, numberOr(fallback, 0));
        if (field.type === 'integer') n = Math.round(n);
        if (typeof field.min === 'number') n = Math.max(field.min, n);
        if (typeof field.max === 'number') n = Math.min(field.max, n);
        if (field.key === 'flashMaxOpacity' || field.key === 'flashOpacity') {
          n = Math.min(0.65, Math.max(0, Math.round(n * 100) / 100));
        }
        return n;
      }
      case 'enum': {
        const list = Array.isArray(field.enum) ? field.enum : [];
        const text = String(value === undefined || value === null ? '' : value);
        if (!list.length) return text;
        if (list.includes(text)) return text;
        if (fallback !== undefined && list.includes(String(fallback))) return String(fallback);
        if (field.key === 'flashPulses') {
          const n = clampNumber(value, 1, 2, 2);
          return list.includes(String(n)) ? String(n) : list[0];
        }
        return list[0];
      }
      default: {
        const max = typeof field.maxLength === 'number' && field.maxLength > 0 ? field.maxLength : 300;
        return String(value === undefined || value === null ? '' : value).slice(0, max);
      }
    }
  }

  function clampOptionValue(field, value) {
    if (!isObject(field)) return value;
    const fallback = field.default !== undefined ? field.default : undefined;
    switch (field.type) {
      case 'box': {
        const base = isObject(fallback) ? fallback : { x: 0.25, y: 0.2, w: 0.5, h: 0.4 };
        const src = isObject(value) ? value : {};
        let x = clampNumber(src.x, 0, 1, base.x);
        let y = clampNumber(src.y, 0, 1, base.y);
        let w = clampNumber(src.w, 0.05, 1, base.w);
        let h = clampNumber(src.h, 0.05, 1, base.h);
        if (x + w > 1) w = Math.max(0.05, 1 - x);
        if (x + w > 1) x = Math.max(0, 1 - w);
        if (y + h > 1) h = Math.max(0.05, 1 - y);
        if (y + h > 1) y = Math.max(0, 1 - h);
        const round = (n) => Math.round(n * 1000) / 1000;
        return { x: round(Math.min(1, x)), y: round(Math.min(1, y)), w: round(w), h: round(h) };
      }
      case 'boolean':
        return value === true || value === 'true';
      case 'enum': {
        const list = Array.isArray(field.enum) ? field.enum : [];
        const text = String(value === undefined || value === null ? '' : value);
        if (list.length && list.includes(text)) return text;
        if (list.length) return String(fallback !== undefined && list.includes(String(fallback)) ? fallback : list[0]);
        return text;
      }
      case 'number':
      case 'integer': {
        let n = numberOr(value, numberOr(fallback, 0));
        if (field.type === 'integer') n = Math.round(n);
        if (typeof field.min === 'number') n = Math.max(field.min, n);
        if (typeof field.max === 'number') n = Math.min(field.max, n);
        // Hard safety limits that apply even to a sloppy schema.
        if (field.key === 'flashOpacity' || field.key === 'flashMaxOpacity') {
          n = Math.min(0.65, Math.max(0.05, n));
          n = Math.round(n * 100) / 100;
        }
        if (field.key === 'flashPulses') n = Math.min(2, Math.max(1, Math.round(n)));
        if (field.key === 'hideSeconds') n = Math.min(8, Math.max(2, Math.round(n)));
        if (field.key === 'flashCooldownMs') n = Math.max(1200, n);
        if (field.key === 'durationMs') n = Math.min(15000, Math.max(100, Math.round(n)));
        return n;
      }
      default: {
        const max = typeof field.maxLength === 'number' && field.maxLength > 0 ? field.maxLength : 120;
        const text = String(value === undefined || value === null ? '' : value).slice(0, max);
        return field.key === 'bossName' ? text.trim().slice(0, 60) : text;
      }
    }
  }

  /** Clamps the known extension settings, including hard safety bounds. */
  function clampSettingsValues(schemaLike, values) {
    const schema = ensureSchema(schemaLike);
    const input = isObject(values) ? values : {};
    const out = {};
    for (const field of schema.settingsFields) {
      if (!(field.key in input)) continue;
      out[field.key] = clampFieldValue(field, input[field.key]);
    }
    // Hard limits even when a custom schema leaves them out.
    if ('flashMaxOpacity' in out) {
      out.flashMaxOpacity = Math.min(0.65, Math.max(0, numberOr(out.flashMaxOpacity, 0.65)));
      out.flashMaxOpacity = Math.round(out.flashMaxOpacity * 100) / 100;
    }
    if ('flashPulses' in out) out.flashPulses = Math.min(2, Math.max(1, Math.round(numberOr(out.flashPulses, 2))));
    if ('flashCooldownMs' in out) out.flashCooldownMs = Math.max(1200, Math.round(numberOr(out.flashCooldownMs, 1200)));
    if ('maxDurationMs' in out) out.maxDurationMs = Math.min(15000, Math.max(1000, Math.round(numberOr(out.maxDurationMs, 15000))));
    if ('overlayOffsetMs' in out) out.overlayOffsetMs = Math.min(500, Math.max(-500, Math.round(numberOr(out.overlayOffsetMs, 0))));
    if ('overlayWidth' in out) out.overlayWidth = Math.min(3840, Math.max(320, Math.round(numberOr(out.overlayWidth, 1280))));
    if ('overlayHeight' in out) out.overlayHeight = Math.min(2160, Math.max(240, Math.round(numberOr(out.overlayHeight, 720))));
    if ('bossName' in out) out.bossName = String(out.bossName || '').trim().slice(0, 60) || 'STREAM BOSS';
    return out;
  }

  function buildChoice(actionId, rawOptions, schemaLike) {
    if (!ACTION_IDS.includes(actionId)) return null;
    const schema = ensureSchema(schemaLike);
    const fields = schema.actionOptions[actionId] || [];
    const input = isObject(rawOptions) ? rawOptions : {};
    const options = {};
    for (const field of fields) {
      if (!(field.key in input)) continue;
      const raw = input[field.key];
      if (raw === undefined || raw === null || raw === '') continue;
      const clamped = clampOptionValue(field, raw);
      if (field.default !== undefined && JSON.stringify(clamped) === JSON.stringify(field.default)) continue;
      options[field.key] = clamped;
    }
    return Object.keys(options).length ? { actionId, options } : { actionId };
  }

  function normalizePerSoundMap(value) {
    const out = {};
    if (!isObject(value)) return out;
    for (const [soundId, choice] of Object.entries(value)) {
      if (!soundId || !isObject(choice) || !ACTION_IDS.includes(choice.actionId)) continue;
      out[soundId] = {
        actionId: choice.actionId,
        ...(isObject(choice.options) ? { options: Object.assign({}, choice.options) } : {}),
      };
    }
    return out;
  }

  function filterSounds(sounds, query) {
    const list = Array.isArray(sounds) ? sounds : [];
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list.slice();
    return list.filter((sound) => {
      const name = sound && typeof sound.name === 'string' ? sound.name.toLowerCase() : '';
      const id = sound && typeof sound.id === 'string' ? sound.id.toLowerCase() : '';
      return name.includes(q) || id.includes(q);
    });
  }

  function statusLabel(state) {
    const key = state === 'needs-setup' ? 'needs_setup' : state;
    return STATUS_LABELS[key] || String(state || 'Off');
  }

  function resultLabel(result) {
    return RESULT_LABELS[result] || String(result || '—');
  }

  function formatTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    try {
      return new Date(n).toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (_error) {
      return new Date(n).toISOString().slice(11, 19);
    }
  }

  function formatLatency(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '—';
    return `${Math.round(n)} ms`;
  }

  function formatPercent(field, value) {
    if (field && (field.key === 'flashMaxOpacity' || field.key === 'flashOpacity')) {
      return `${Math.round(Number(value) * 100)}%`;
    }
    const unit = field && field.unit ? ` ${field.unit}` : '';
    return `${value}${unit}`;
  }

  // -------------------------------------------------------------- DOM helpers

  const state = {
    context: null,
    schema: normalizeSchema(null),
    settings: Object.assign({}, DEFAULT_SETTINGS),
    perSound: {},
    sounds: [],
    overlayUrl: '',
    status: { state: 'off', message: 'Connecting to the SideTone extension shell…' },
    log: [],
    drafts: { settings: {}, perSound: new Map() },
    savedSoundId: null,
    savedTimer: null,
    search: '',
    demo: false,
    demoLog: [],
    lastSettingsKey: '',
    contextTimer: null,
    toastTimer: null,
    mounted: false,
    pendingFlashConfirm: false,
    uid: 0,
    els: {},
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'value') node.value = value;
        else if (key === 'checked') node.checked = Boolean(value);
        else if (key === 'disabled') node.disabled = Boolean(value);
        else if (key === 'selected') node.selected = Boolean(value);
        else if (key === 'hidden') node.hidden = Boolean(value);
        else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
    if (children !== undefined && children !== null) {
      const list = Array.isArray(children) ? children : [children];
      for (const child of list) {
        if (child === undefined || child === null || child === false) continue;
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    }
    return node;
  }

  function nextId(prefix) {
    state.uid += 1;
    return `${prefix}-${state.uid}`;
  }

  function toast(message, kind) {
    const node = state.els.toast;
    if (!node) return;
    node.textContent = message;
    node.dataset.kind = kind || 'info';
    node.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      node.hidden = true;
    }, 3400);
  }

  function post(message) {
    if (state.demo) {
      handleDemoClientMessage(message);
      return;
    }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(message, '*');
      } else {
        window.dispatchEvent(new CustomEvent('sidetone:client-message', { detail: message }));
      }
    } catch (_error) {
      toast('Could not send a message to the SideTone shell.', 'error');
    }
  }

  // ------------------------------------------------------------ data applying

  function normalizeStatus(input) {
    if (!isObject(input)) return { state: 'off', message: 'No status received.' };
    const rawState = input.state === 'needs-setup' ? 'needs_setup' : input.state;
    const st = ['off', 'ready', 'needs_setup', 'error'].includes(rawState) ? rawState : 'error';
    return Object.assign({}, input, {
      state: st,
      message: typeof input.message === 'string' ? input.message : '',
    });
  }

  function applyContext(context) {
    const ctx = isObject(context) ? context : {};
    state.context = ctx;
    state.schema = normalizeSchema(ctx.schema);
    state.sounds = Array.isArray(ctx.sounds) ? ctx.sounds.slice() : [];
    state.settings = Object.assign({}, DEFAULT_SETTINGS, isObject(ctx.settings) ? ctx.settings : {});
    state.perSound = normalizePerSoundMap(ctx.perSound);
    state.overlayUrl = typeof ctx.overlayUrl === 'string' ? ctx.overlayUrl : '';
    state.drafts.settings = {};
    state.drafts.perSound.clear();
    state.lastSettingsKey = JSON.stringify(state.settings);
    if (typeof ctx.version === 'string' && ctx.version) {
      state.els.version.textContent = `v${ctx.version}`;
    }
    renderAll();
  }

  function applyData(partial) {
    const data = isObject(partial) ? partial : {};
    let soundsChanged = false;
    let settingsChanged = false;
    if (Array.isArray(data.sounds)) {
      state.sounds = data.sounds.slice();
      soundsChanged = true;
    }
    if (isObject(data.perSound)) {
      state.perSound = normalizePerSoundMap(data.perSound);
      soundsChanged = true;
    }
    if (data.schema) {
      state.schema = normalizeSchema(data.schema);
      state.drafts.settings = {};
      renderSettings();
      soundsChanged = true;
    }
    if (isObject(data.settings)) {
      const merged = Object.assign({}, DEFAULT_SETTINGS, data.settings);
      const key = JSON.stringify(merged);
      if (key !== state.lastSettingsKey) {
        state.settings = merged;
        state.lastSettingsKey = key;
        settingsChanged = true;
      }
    }
    if (typeof data.overlayUrl === 'string') {
      state.overlayUrl = data.overlayUrl;
      renderStatus();
    }
    if (typeof data.version === 'string' && data.version) {
      state.els.version.textContent = `v${data.version}`;
    }
    if (settingsChanged) renderSettings();
    if (soundsChanged) renderSounds();
  }

  // -------------------------------------------------------------- render: head & status

  function renderStatus() {
    const status = state.status;
    const els = state.els;
    const stateName = status.state;
    els.pill.textContent = statusLabel(stateName);
    els.pill.dataset.state = stateName;
    els.dot.dataset.state = stateName;
    els.statusMessage.textContent = status.message || (stateName === 'off' ? 'Extension is off.' : '');

    const detail = isObject(status.detail) ? status.detail : {};
    const code = typeof status.code === 'string' ? status.code : '';
    const isError = stateName === 'error';
    els.errorBox.hidden = !isError;
    if (isError) {
      els.errorCode.textContent = code || 'ERROR';
      els.errorMessage.textContent = status.message || 'The extension could not start.';
      const hint = status.recoverable === false
        ? 'Not recoverable automatically: fix the problem and enable the extension again.'
        : ERROR_HINTS[code] || 'This error is recoverable: try again with the test button or on the next sound.';
      els.errorHint.textContent = hint;
    }

    // OBS
    const obs = isObject(detail.obs) ? detail.obs : null;
    let obsText = 'Unknown';
    let obsClass = '';
    if (obs && typeof obs.status === 'string') {
      if (obs.status === 'connected') {
        obsText = obs.obsVersion ? `Connected (OBS ${obs.obsVersion})` : 'Connected';
        obsClass = 'is-ok';
      } else if (obs.status === 'connecting') {
        obsText = 'Connecting…';
        obsClass = 'is-warn';
      } else if (obs.status === 'error') {
        obsText = code === 'OBS_AUTH_FAILED' || /auth|password|wachtwoord/i.test(obs.message || '')
          ? 'Wrong password'
          : 'Connection error';
        obsClass = 'is-bad';
      } else {
        obsText = 'Not connected';
        obsClass = 'is-warn';
      }
    } else if (code === 'OBS_AUTH_FAILED') {
      obsText = 'Wrong password';
      obsClass = 'is-bad';
    } else if (code === 'OBS_NOT_CONNECTED') {
      obsText = 'Not connected';
      obsClass = 'is-warn';
    }
    els.obsStatus.textContent = obsText;
    els.obsStatus.className = obsClass;

    // Overlay
    const overlay = isObject(detail.overlay) ? detail.overlay : null;
    const overlayUrl = state.overlayUrl || (overlay && overlay.url) || '';
    els.overlayUrl.value = overlayUrl;
    els.copyUrl.disabled = !overlayUrl;
    let overlayText = 'Unknown';
    let overlayClass = '';
    if (overlay) {
      if (overlay.ready) {
        const clients = Number(overlay.clients) || 1;
        overlayText = `Active (${clients} ${clients === 1 ? 'client' : 'clients'})`;
        overlayClass = 'is-ok';
      } else {
        overlayText = 'No Browser Source connected';
        overlayClass = 'is-warn';
      }
    } else if (overlayUrl) {
      overlayText = 'URL known, status unknown';
      overlayClass = 'is-warn';
    }
    els.overlayStatus.textContent = overlayText;
    els.overlayStatus.className = overlayClass;

    // Latency
    let latency = detail.latencyMs;
    if (typeof latency !== 'number' || !Number.isFinite(latency)) latency = null;
    if (latency === null) {
      const withLatency = state.log.find((entry) => entry && typeof entry.latencyMs === 'number');
      if (withLatency) latency = withLatency.latencyMs;
    }
    els.latencyStatus.textContent = latency === null ? '—' : formatLatency(latency);
    els.latencyStatus.className = latency === null ? '' : 'is-ok';

    // Permissions
    const perms = isObject(detail.permissions) ? detail.permissions : null;
    if (perms) {
      const obsOk = perms.obs === true;
      const overlayOk = perms['local-overlay'] === true;
      els.permissionsStatus.textContent = `OBS ${obsOk ? 'yes' : 'no'} · Overlay ${overlayOk ? 'yes' : 'no'}`;
      els.permissionsStatus.className = obsOk && overlayOk ? 'is-ok' : 'is-warn';
    } else {
      els.permissionsStatus.textContent = '—';
      els.permissionsStatus.className = '';
    }
  }

  // -------------------------------------------------------------- render: log

  function renderLog() {
    const body = state.els.logBody;
    const empty = state.els.logEmpty;
    body.textContent = '';
    const entries = (Array.isArray(state.log) ? state.log : [])
      .filter((entry) => isObject(entry))
      .slice()
      .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      .slice(0, 20);
    empty.hidden = entries.length > 0;
    for (const entry of entries) {
      const actionName = entry.actionId
        ? state.schema.actionNames[entry.actionId] || entry.actionId
        : '—';
      const soundName = entry.soundName || entry.soundId || '—';
      const tr = el('tr', null, [
        el('td', { class: 'mono', text: formatTime(entry.at) }),
        el('td', { text: soundName, title: entry.soundId || '' }),
        el('td', { text: actionName }),
        el('td', null, [
          el('span', {
            class: 'log-result',
            'data-result': entry.result || 'info',
            text: resultLabel(entry.result),
            title: entry.message || '',
          }),
        ]),
        el('td', { class: 'mono', text: formatLatency(entry.latencyMs) }),
      ]);
      body.append(tr);
    }
  }

  // -------------------------------------------------------- render: settings

  function settingValue(field) {
    if (Object.prototype.hasOwnProperty.call(state.drafts.settings, field.key)) {
      return state.drafts.settings[field.key];
    }
    if (Object.prototype.hasOwnProperty.call(state.settings, field.key)) return state.settings[field.key];
    return field.default;
  }

  function markSettingsDirty() {
    const count = Object.keys(state.drafts.settings).length;
    const note = state.els.settingsNote;
    note.classList.remove('is-saved');
    if (count > 0) {
      note.textContent = `${count} unsaved ${count === 1 ? 'change' : 'changes'}`;
      note.classList.add('is-dirty');
    } else {
      note.textContent = '';
      note.classList.remove('is-dirty');
    }
  }

  function setSettingDraft(key, value) {
    state.drafts.settings[key] = value;
    markSettingsDirty();
  }

  function openFlashDialog() {
    const dialog = state.els.flashDialog;
    state.pendingFlashConfirm = true;
    if (dialog && typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else if (dialog) {
      dialog.setAttribute('open', '');
    }
  }

  function closeFlashDialog() {
    const dialog = state.els.flashDialog;
    state.pendingFlashConfirm = false;
    if (dialog && typeof dialog.close === 'function') {
      if (dialog.open) dialog.close();
    } else if (dialog) {
      dialog.removeAttribute('open');
    }
  }

  function confirmFlash() {
    closeFlashDialog();
    state.drafts.settings.flashbangEnabled = true;
    renderSettings();
    markSettingsDirty();
    toast('Flashbang is checked. Click "Save changes" to apply it.', 'ok');
  }

  function renderSettingField(field) {
    const inputId = `set-${field.key}`;
    const value = settingValue(field);
    const wrapper = el('div', {
      class: `field${field.wide || field.type === 'boolean' ? ' field-wide' : ''}`,
    });

    if (field.type === 'boolean') {
      const checkbox = el('input', {
        type: 'checkbox',
        id: inputId,
        checked: value === true,
      });
      checkbox.addEventListener('change', () => {
        if (field.key === 'flashbangEnabled') {
          if (checkbox.checked) {
            // Never enable the flashbang without explicit confirmation.
            checkbox.checked = false;
            openFlashDialog();
          } else {
            setSettingDraft(field.key, false);
          }
          return;
        }
        setSettingDraft(field.key, checkbox.checked);
      });
      const descId = field.description ? `${inputId}-desc` : '';
      const label = el('label', { class: 'check-field', for: inputId }, [
        checkbox,
        el('span', { class: 'check-copy' }, [
          el('strong', { text: field.title }),
          field.description ? el('span', { id: descId, text: field.description }) : null,
        ]),
      ]);
      wrapper.append(label);
      if (field.key === 'flashbangEnabled') {
        wrapper.append(
          el('p', {
            class: 'warning-note',
            text: field.warning || state.schema.flashWarning,
          }),
        );
      }
      return wrapper;
    }

    const label = el('label', { for: inputId, text: field.title });
    wrapper.append(label);

    if (field.type === 'enum') {
      const select = el('select', { id: inputId });
      for (const option of field.enum || []) {
        select.append(new Option(option, option, false, String(value) === option));
      }
      if (!field.enum || !field.enum.length) {
        select.append(new Option(String(value), String(value)));
      }
      select.addEventListener('change', () => setSettingDraft(field.key, select.value));
      wrapper.append(select);
    } else if (field.type === 'number' || field.type === 'integer') {
      if (field.control === 'slider') {
        const min = typeof field.min === 'number' ? field.min : 0;
        const max = typeof field.max === 'number' ? field.max : 1;
        const step = typeof field.step === 'number' ? field.step : 0.05;
        const current = clampFieldValue(field, value === undefined ? field.default : value);
        const range = el('input', {
          type: 'range',
          id: inputId,
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(current),
        });
        const output = el('output', { class: 'slider-output', for: inputId, text: formatPercent(field, current) });
        range.addEventListener('input', () => {
          const clamped = clampFieldValue(field, Number(range.value));
          output.textContent = formatPercent(field, clamped);
          setSettingDraft(field.key, clamped);
        });
        wrapper.append(el('div', { class: 'slider-row' }, [range, output]));
      } else {
        const current = clampFieldValue(field, value === undefined ? field.default : value);
        const input = el('input', {
          type: 'number',
          id: inputId,
          min: typeof field.min === 'number' ? String(field.min) : null,
          max: typeof field.max === 'number' ? String(field.max) : null,
          step: typeof field.step === 'number' ? String(field.step) : '1',
          value: String(current),
        });
        input.addEventListener('input', () => {
          if (input.value === '' || input.value === '-') return;
          const parsed = Number(input.value);
          if (!Number.isFinite(parsed)) return;
          setSettingDraft(field.key, clampFieldValue(field, parsed));
        });
        input.addEventListener('change', () => {
          const clamped = clampFieldValue(field, input.value);
          input.value = String(clamped);
          setSettingDraft(field.key, clamped);
        });
        if (field.unit) {
          wrapper.append(el('div', { class: 'unit-input' }, [input, el('span', { class: 'unit', text: field.unit })]));
        } else {
          wrapper.append(input);
        }
      }
    } else {
      const input = el('input', {
        type: field.format === 'uri' ? 'url' : 'text',
        id: inputId,
        value: value === undefined || value === null ? '' : String(value),
        placeholder: field.placeholder || '',
        maxlength: field.maxLength ? String(field.maxLength) : null,
        readonly: field.readOnly ? '' : null,
        spellcheck: 'false',
        autocomplete: 'off',
      });
      if (field.readOnly) input.readOnly = true;
      input.addEventListener('input', () => {
        let next = input.value;
        if (field.maxLength) next = next.slice(0, field.maxLength);
        setSettingDraft(field.key, next);
      });
      input.addEventListener('change', () => {
        if (field.key === 'bossName') {
          input.value = input.value.trim().slice(0, 60);
          setSettingDraft(field.key, input.value);
        }
      });
      wrapper.append(input);
    }

    if (field.description) {
      wrapper.append(el('p', { class: 'field-hint', text: field.description }));
    }
    return wrapper;
  }

  function renderSettings() {
    const container = state.els.settingsFields;
    if (!container) return;
    container.textContent = '';
    for (const field of state.schema.settingsFields) {
      container.append(renderSettingField(field));
    }
    markSettingsDirty();
  }

  function saveSettings() {
    const draft = state.drafts.settings;
    if (!Object.keys(draft).length) {
      toast('Nothing to save.');
      return;
    }
    const clamped = clampSettingsValues(state.schema, draft);
    state.settings = Object.assign({}, state.settings, clamped);
    state.drafts.settings = {};
    state.lastSettingsKey = JSON.stringify(state.settings);
    post({ type: 'sidetone:setSettings', settings: clamped });
    renderSettings();
    const note = state.els.settingsNote;
    note.textContent = 'Saved';
    note.classList.remove('is-dirty');
    note.classList.add('is-saved');
    toast('Settings saved.', 'ok');
  }

  // -------------------------------------------------------- render: per sound

  function allSoundRows() {
    const rows = [];
    const seen = new Set();
    for (const sound of state.sounds) {
      if (!isObject(sound) || typeof sound.id !== 'string' || !sound.id) continue;
      if (seen.has(sound.id)) continue;
      seen.add(sound.id);
      rows.push({ id: sound.id, name: typeof sound.name === 'string' && sound.name.trim() ? sound.name : sound.id });
    }
    const extra = new Set([...Object.keys(state.perSound), ...state.drafts.perSound.keys()]);
    for (const id of extra) {
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, name: `${id} (not in library)` });
    }
    return rows;
  }

  function choiceFor(soundId) {
    if (state.drafts.perSound.has(soundId)) return state.drafts.perSound.get(soundId);
    return state.perSound[soundId] || null;
  }

  function draftFor(soundId, actionId) {
    if (state.drafts.perSound.has(soundId)) {
      const existing = state.drafts.perSound.get(soundId);
      if (existing && existing.actionId === actionId) return existing;
      if (existing === null && !actionId) return null;
    }
    const base = state.perSound[soundId];
    const options = base && base.actionId === actionId && isObject(base.options) ? Object.assign({}, base.options) : {};
    const draft = actionId ? { actionId, options } : null;
    state.drafts.perSound.set(soundId, draft);
    return draft;
  }

  function optionValue(choice, field) {
    if (choice && isObject(choice.options) && Object.prototype.hasOwnProperty.call(choice.options, field.key)) {
      return clampOptionValue(field, choice.options[field.key]);
    }
    // Stored extensions.json uses { censoredBox: { x, y, w, h } }; the schema field key is censoredBox.x.
    if (field.key.startsWith('censoredBox.') && choice && isObject(choice.options) && isObject(choice.options.censoredBox)) {
      const part = field.key.slice('censoredBox.'.length);
      if (Object.prototype.hasOwnProperty.call(choice.options.censoredBox, part)) {
        return clampOptionValue(field, choice.options.censoredBox[part]);
      }
    }
    if (field.default !== undefined) return field.type === 'box' ? Object.assign({}, field.default) : field.default;
    if (field.type === 'box') return { x: 0.32, y: 0.22, w: 0.36, h: 0.36 };
    if (field.type === 'number' || field.type === 'integer') return numberOr(field.min, 0);
    if (field.type === 'boolean') return false;
    return '';
  }

  function applyOptionChange(soundId, actionId, field, value) {
    const draft = draftFor(soundId, actionId);
    if (!draft) return;
    const clamped = clampOptionValue(field, value);
    if (field.default !== undefined && JSON.stringify(clamped) === JSON.stringify(field.default)) {
      delete draft.options[field.key];
    } else {
      draft.options[field.key] = clamped;
    }
    markSoundDirty(soundId);
  }

  function buildOptionField(soundId, actionId, field, choice) {
    const value = optionValue(choice, field);
    const id = nextId(`opt-${field.key}`);
    const wrapper = el('div', { class: `option-field${field.type === 'box' ? ' option-field-wide' : ''}` });

    if (field.type === 'box') {
      const box = isObject(value) ? value : { x: 0.32, y: 0.22, w: 0.36, h: 0.36 };
      wrapper.append(el('span', { class: 'option-label', text: field.title }));
      const grid = el('div', { class: 'box-grid' });
      const parts = [
        ['x', 'X', box.x],
        ['y', 'Y', box.y],
        ['w', 'Width', box.w],
        ['h', 'Height', box.h],
      ];
      const currentBox = Object.assign({}, box);
      for (const [part, partLabel, partValue] of parts) {
        const partId = nextId(`box-${part}`);
        const input = el('input', {
          type: 'number',
          id: partId,
          min: '0',
          max: '100',
          step: '1',
          value: String(Math.round(Number(partValue) * 100)),
          'aria-label': `${field.title} ${partLabel} (%)`,
        });
        input.addEventListener('input', () => {
          const n = Number(input.value);
          if (!Number.isFinite(n)) return;
          currentBox[part] = Math.max(0, Math.min(100, n)) / 100;
          applyOptionChange(soundId, actionId, field, Object.assign({}, currentBox));
        });
        grid.append(el('label', { for: partId }, [partLabel, input]));
      }
      wrapper.append(grid);
      if (field.description) wrapper.append(el('p', { class: 'field-hint', text: field.description }));
      return wrapper;
    }

    const label = el('label', { for: id, text: field.title });
    wrapper.append(label);

    if (field.type === 'enum') {
      const select = el('select', { id });
      for (const option of field.enum || []) {
        select.append(new Option(option, option, false, String(value) === String(option)));
      }
      select.addEventListener('change', () => applyOptionChange(soundId, actionId, field, select.value));
      wrapper.append(select);
    } else if (field.type === 'number' || field.type === 'integer') {
      if (field.control === 'slider') {
        const min = typeof field.min === 'number' ? field.min : 0;
        const max = typeof field.max === 'number' ? field.max : 1;
        const step = typeof field.step === 'number' ? field.step : 0.05;
        const current = clampOptionValue(field, value);
        const range = el('input', {
          type: 'range',
          id,
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(current),
        });
        const output = el('output', { class: 'slider-output', for: id, text: formatPercent(field, current) });
        range.addEventListener('input', () => {
          const clamped = clampOptionValue(field, Number(range.value));
          output.textContent = formatPercent(field, clamped);
          applyOptionChange(soundId, actionId, field, clamped);
        });
        wrapper.append(el('div', { class: 'slider-row' }, [range, output]));
      } else {
        const current = clampOptionValue(field, value);
        const input = el('input', {
          type: 'number',
          id,
          min: typeof field.min === 'number' ? String(field.min) : null,
          max: typeof field.max === 'number' ? String(field.max) : null,
          step: typeof field.step === 'number' ? String(field.step) : '1',
          value: String(current),
        });
        input.addEventListener('input', () => {
          if (input.value === '' || input.value === '-') return;
          const parsed = Number(input.value);
          if (!Number.isFinite(parsed)) return;
          applyOptionChange(soundId, actionId, field, parsed);
        });
        input.addEventListener('change', () => {
          const clamped = clampOptionValue(field, input.value);
          input.value = String(clamped);
          applyOptionChange(soundId, actionId, field, clamped);
        });
        if (field.unit) {
          wrapper.append(el('div', { class: 'unit-input' }, [input, el('span', { class: 'unit', text: field.unit })]));
        } else {
          wrapper.append(input);
        }
      }
    } else if (field.type === 'boolean') {
      const checkbox = el('input', { type: 'checkbox', id, checked: value === true });
      checkbox.addEventListener('change', () => applyOptionChange(soundId, actionId, field, checkbox.checked));
      wrapper.append(checkbox);
    } else {
      const input = el('input', {
        type: 'text',
        id,
        value: value === undefined || value === null ? '' : String(value),
        maxlength: field.maxLength ? String(field.maxLength) : null,
        spellcheck: 'false',
        autocomplete: 'off',
      });
      input.addEventListener('input', () => {
        const next = field.maxLength ? input.value.slice(0, field.maxLength) : input.value;
        applyOptionChange(soundId, actionId, field, next);
      });
      wrapper.append(input);
    }

    if (field.description) {
      wrapper.append(el('p', { class: 'field-hint', text: field.description }));
    }
    return wrapper;
  }

  function markSoundDirty(soundId) {
    const row = Array.from(state.els.soundList.children).find((child) => child.dataset && child.dataset.soundId === soundId);
    if (!row) return;
    const note = row.querySelector('.save-note');
    const saveButton = row.querySelector('[data-action="save"]');
    if (note) {
      note.textContent = 'Unsaved changes';
      note.classList.remove('is-saved');
      note.classList.add('is-dirty');
    }
    if (saveButton) saveButton.disabled = false;
  }

  function saveSoundChoice(soundId, options) {
    const opts = options || {};
    const draft = state.drafts.perSound.has(soundId) ? state.drafts.perSound.get(soundId) : undefined;
    if (draft === undefined) {
      if (!opts.silent) toast('Nothing to save.');
      return false;
    }
    let choice = null;
    if (draft && typeof draft.actionId === 'string' && draft.actionId) {
      choice = buildChoice(draft.actionId, draft.options, state.schema);
    }
    if (choice === null) {
      delete state.perSound[soundId];
    } else {
      state.perSound[soundId] = choice;
    }
    state.drafts.perSound.delete(soundId);
    state.savedSoundId = soundId;
    post({ type: 'sidetone:setPerSound', soundId, choice });
    if (!opts.silent) {
      const sound = allSoundRows().find((row) => row.id === soundId);
      toast(choice ? `Choice for "${sound ? sound.name : soundId}" saved.` : 'Choice cleared.', 'ok');
    }
    if (!opts.keepSavedFlag) {
      if (state.savedTimer) clearTimeout(state.savedTimer);
      state.savedTimer = setTimeout(() => {
        state.savedSoundId = null;
        renderSounds();
      }, 1800);
    }
    return true;
  }

  function renderSounds() {
    const list = state.els.soundList;
    if (!list) return;
    list.textContent = '';
    const rows = filterSounds(allSoundRows(), state.search);
    const total = allSoundRows().length;
    state.els.soundCount.textContent = total ? `${rows.length} of ${total}` : '';

    if (!rows.length) {
      const empty = state.els.soundsEmpty;
      empty.hidden = false;
      empty.textContent = total
        ? 'No sound matches this search.'
        : 'No sounds found. Open SideTone to load your library or click Refresh library.';
      return;
    }
    state.els.soundsEmpty.hidden = true;

    for (const sound of rows) {
      const soundId = sound.id;
      const choice = choiceFor(soundId);
      const actionId = choice && ACTION_IDS.includes(choice.actionId) ? choice.actionId : '';
      const isDirty = state.drafts.perSound.has(soundId);
      const row = el('div', { class: `sound-row${actionId ? ' is-bound' : ''}`, 'data-sound-id': soundId });

      const head = el('div', { class: 'sound-head' }, [
        el('div', { class: 'sound-id' }, [
          el('strong', { text: sound.name }),
          el('span', { class: 'id', text: soundId }),
        ]),
      ]);

      const selectId = nextId('sound-action');
      const select = el('select', { id: selectId, 'aria-label': `Camera action for ${sound.name}` });
      select.append(new Option('No action', '', false, !actionId));
      state.schema.actionIds.forEach((id, index) => {
        const name = state.schema.actionNames[id] || id;
        select.append(new Option(`${index + 1}. ${name}`, id, false, actionId === id));
      });
      select.addEventListener('change', () => {
        const nextAction = select.value;
        if (!nextAction) {
          state.drafts.perSound.set(soundId, null);
        } else {
          const base = state.perSound[soundId];
          const reuse = base && base.actionId === nextAction && isObject(base.options) ? Object.assign({}, base.options) : {};
          state.drafts.perSound.set(soundId, { actionId: nextAction, options: reuse });
        }
        renderSounds();
      });

      const testButton = el('button', {
        type: 'button',
        class: 'btn btn-small',
        text: 'Test',
        title: 'Test this trigger through the same path as sound.play',
        disabled: !actionId,
      });
      testButton.addEventListener('click', () => {
        if (state.drafts.perSound.has(soundId)) saveSoundChoice(soundId, { silent: true, keepSavedFlag: true });
        post({ type: 'sidetone:test', soundId });
      });

      head.append(el('div', { class: 'sound-controls' }, [select, testButton]));
      row.append(head);

      if (actionId) {
        const fields = state.schema.actionOptions[actionId] || [];
        if (fields.length) {
          const optionsBox = el('div', { class: 'sound-options' });
          optionsBox.append(
            el('p', {
              class: 'sound-options-title',
              text: `Extra settings for ${state.schema.actionNames[actionId] || actionId}`,
            }),
          );
          const grid = el('div', { class: 'option-grid' });
          for (const field of fields) grid.append(buildOptionField(soundId, actionId, field, choice));
          optionsBox.append(grid);
          row.append(optionsBox);
        }
      }

      const saveButton = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-small',
        text: 'Save choice',
        'data-action': 'save',
        disabled: !isDirty,
      });
      saveButton.addEventListener('click', () => {
        saveSoundChoice(soundId);
        renderSounds();
      });

      const note = el('span', {
        class: `save-note${isDirty ? ' is-dirty' : ''}${!isDirty && state.savedSoundId === soundId ? ' is-saved' : ''}`,
        text: isDirty ? 'Unsaved changes' : state.savedSoundId === soundId ? 'Saved' : '',
      });
      row.append(el('div', { class: 'sound-actions' }, [saveButton, note]));
      list.append(row);
    }
  }

  // -------------------------------------------------------------- result/dialog

  function onResult(result) {
    if (!isObject(result)) return;
    const kind = result.accepted ? 'ok' : 'error';
    toast(result.message || (result.accepted ? 'Action started.' : 'Action rejected.'), kind);
  }

  // -------------------------------------------------------------------- demo

  const DEMO_SOUNDS = [
    { id: 'demo-flash', name: 'Flashbang demo' },
    { id: 'demo-naruto', name: 'Ninja poof' },
    { id: 'demo-togi', name: 'Togi clip' },
    { id: 'demo-boss', name: 'Boss intro demo' },
  ];

  async function loadManifestForDemo() {
    const candidates = ['./sidetone-extension.json', '../sidetone-extension.json', '../../sidetone-extension.json', '/sidetone-extension.json'];
    if (typeof fetch !== 'function') return null;
    for (const url of candidates) {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (response.ok) return await response.json();
      } catch (_error) {
        /* try the next path */
      }
    }
    return null;
  }

  function demoLog(entry) {
    state.log = [Object.assign({ at: Date.now(), source: 'test' }, entry)].concat(state.log).slice(0, 20);
    renderLog();
  }

  async function enterDemo() {
    if (state.demo || state.context) return;
    state.demo = true;
    if (state.els.panel) state.els.panel.dataset.demo = 'true';
    if (state.els.demoBanner) state.els.demoBanner.hidden = false;
    let manifest = null;
    try {
      manifest = await loadManifestForDemo();
    } catch (_error) {
      manifest = null;
    }
    const schemaSource = manifest && isObject(manifest.settings) ? manifest.settings : DEFAULT_SCHEMA;
    const overlayUrl = 'http://127.0.0.1:0/overlay.html?token=example';
    state.schema = normalizeSchema(schemaSource);
    state.sounds = DEMO_SOUNDS.slice();
    state.settings = Object.assign({}, DEFAULT_SETTINGS);
    state.perSound = {
      'demo-flash': { actionId: 'flashbang', options: { flashOpacity: 0.5 } },
      'demo-naruto': { actionId: 'naruto-disappear' },
      'demo-boss': { actionId: 'boss-intro', options: { bossName: 'DEMO BOSS' } },
    };
    state.overlayUrl = overlayUrl;
    state.lastSettingsKey = JSON.stringify(state.settings);
    state.status = {
      state: 'ready',
      code: 'OK',
      message: 'Preview mode: no SideTone shell found. The extension is active in this window without a real OBS connection.',
      recoverable: true,
      detail: {
        obs: { status: 'connected', message: 'Demo OBS', obsVersion: '30.x (demo)' },
        overlay: { url: overlayUrl, ready: true, clients: 1 },
        permissions: { obs: true, 'local-overlay': true },
        latencyMs: 42,
      },
    };
    state.log = [
      {
        at: Date.now() - 4200,
        source: 'deck',
        soundId: 'demo-flash',
        soundName: 'Flashbang demo',
        actionId: 'flashbang',
        result: 'started',
        message: 'Flashbang started (preview).',
        latencyMs: 46,
      },
      {
        at: Date.now() - 9000,
        source: 'hotkey',
        soundId: 'demo-naruto',
        soundName: 'Ninja poof',
        actionId: 'naruto-disappear',
        result: 'started',
        message: 'Naruto Disappear started with the clean plate (preview).',
        latencyMs: 51,
      },
    ];
    if (manifest && typeof manifest.version === 'string') {
      state.els.version.textContent = `v${manifest.version} (preview)`;
    }
    renderAll();
  }

  function handleDemoClientMessage(message) {
    if (!isObject(message)) return;
    if (message.type === 'sidetone:setPerSound') {
      const soundId = message.soundId;
      if (!soundId) return;
      if (message.choice === null || message.choice === undefined) {
        delete state.perSound[soundId];
      } else if (isObject(message.choice) && ACTION_IDS.includes(message.choice.actionId)) {
        const choice = buildChoice(message.choice.actionId, message.choice.options, state.schema);
        if (choice) state.perSound[soundId] = choice;
      }
      toast('Choice saved (preview).', 'ok');
      renderSounds();
      return;
    }
    if (message.type === 'sidetone:setSettings') {
      const clamped = clampSettingsValues(state.schema, message.settings);
      state.settings = Object.assign({}, state.settings, clamped);
      state.lastSettingsKey = JSON.stringify(state.settings);
      toast('Settings saved (preview).', 'ok');
      renderSettings();
      return;
    }
    if (message.type === 'sidetone:test') {
      const choice = message.soundId ? state.perSound[message.soundId] : null;
      const actionId = message.actionId || (choice && choice.actionId);
      if (message.actionId && !ACTION_IDS.includes(message.actionId)) {
        toast('Unknown action.', 'error');
        return;
      }
      if (!actionId) {
        toast('This sound has no camera action yet. Choose an action first.', 'error');
        demoLog({ soundId: message.soundId, result: 'ignored', message: 'No action chosen (preview).' });
        return;
      }
      const sound = state.sounds.find((s) => s.id === message.soundId);
      const latencyMs = 38 + Math.round(Math.random() * 14);
      state.status = Object.assign({}, state.status, {
        state: 'ready',
        message: `Test trigger for ${state.schema.actionNames[actionId] || actionId} started (preview).`,
        detail: Object.assign({}, state.status.detail, { latencyMs }),
      });
      demoLog({
        source: 'test',
        soundId: message.soundId,
        soundName: sound ? sound.name : undefined,
        actionId,
        result: 'test',
        message: 'Test trigger through the same path as sound.play (preview).',
        latencyMs,
        triggerAt: Date.now(),
      });
      renderStatus();
      toast(`Test trigger started (preview, ${formatLatency(latencyMs)}).`, 'ok');
      return;
    }
    if (message.type === 'sidetone:captureCleanPlate') {
      state.settings = Object.assign({}, state.settings, { cleanPlateFile: 'clean-plate.jpg' });
      state.lastSettingsKey = JSON.stringify(state.settings);
      toast('Clean plate captured (preview).', 'ok');
      demoLog({ result: 'info', message: 'Clean plate saved as assets/clean-plate.jpg (preview).' });
      renderSettings();
      return;
    }
    if (message.type === 'sidetone:refreshSidetone') {
      toast('Library is already loaded (preview).', 'ok');
    }
  }

  // --------------------------------------------------------------- messaging

  function onHostMessage(event) {
    const data = event && event.data;
    if (!isObject(data) || typeof data.type !== 'string' || !data.type.startsWith('sidetone:')) return;
    switch (data.type) {
      case 'sidetone:context':
        if (state.contextTimer) clearTimeout(state.contextTimer);
        state.contextTimer = null;
        if (state.els.demoBanner) state.els.demoBanner.hidden = true;
        applyContext(data.context);
        break;
      case 'sidetone:data':
        applyData(data.data);
        break;
      case 'sidetone:status':
        state.status = normalizeStatus(data.status);
        if (Array.isArray(data.log)) state.log = data.log.filter((entry) => isObject(entry));
        renderStatus();
        renderLog();
        break;
      case 'sidetone:result':
        onResult(data.result);
        break;
      default:
        break;
    }
  }

  async function copyOverlayUrl() {
    const value = state.els.overlayUrl.value;
    if (!value) {
      toast('No overlay URL available yet.');
      return;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        toast('Overlay URL copied.', 'ok');
        return;
      }
    } catch (_error) {
      /* fall back to execCommand below */
    }
    try {
      state.els.overlayUrl.focus();
      state.els.overlayUrl.select();
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      toast(ok ? 'Overlay URL copied.' : 'Copy failed. Select the URL and copy it manually.', ok ? 'ok' : 'error');
    } catch (_error) {
      toast('Copy failed. Select the URL and copy it manually.', 'error');
    }
  }

  function renderAll() {
    renderStatus();
    renderSettings();
    renderSounds();
    renderLog();
  }

  function mount() {
    if (state.mounted || typeof document === 'undefined') return;
    state.mounted = true;

    const ids = [
      'panel', 'panel-version', 'status-pill', 'status-dot', 'status-message', 'error-box', 'error-code',
      'error-message', 'error-hint', 'obs-status', 'overlay-status', 'latency-status', 'permissions-status',
      'overlay-url', 'btn-copy-url', 'test-action', 'btn-test-action', 'btn-refresh-sounds', 'btn-clean-plate',
      'sound-search', 'sound-count', 'sound-list', 'sounds-empty', 'settings-form', 'settings-fields',
      'btn-save-settings', 'btn-reset-settings', 'settings-note', 'log-body', 'log-empty', 'flash-dialog',
      'flash-cancel', 'flash-confirm', 'toast', 'demo-banner',
    ];
    const els = {};
    for (const id of ids) els[id] = document.getElementById(id);
    els.version = els['panel-version'];
    els.pill = els['status-pill'];
    els.dot = els['status-dot'];
    els.statusMessage = els['status-message'];
    els.errorBox = els['error-box'];
    els.errorCode = els['error-code'];
    els.errorMessage = els['error-message'];
    els.errorHint = els['error-hint'];
    els.obsStatus = els['obs-status'];
    els.overlayStatus = els['overlay-status'];
    els.latencyStatus = els['latency-status'];
    els.permissionsStatus = els['permissions-status'];
    els.overlayUrl = els['overlay-url'];
    els.copyUrl = els['btn-copy-url'];
    els.testAction = els['test-action'];
    els.testActionBtn = els['btn-test-action'];
    els.refreshSounds = els['btn-refresh-sounds'];
    els.cleanPlate = els['btn-clean-plate'];
    els.soundSearch = els['sound-search'];
    els.soundCount = els['sound-count'];
    els.soundList = els['sound-list'];
    els.soundsEmpty = els['sounds-empty'];
    els.settingsForm = els['settings-form'];
    els.settingsFields = els['settings-fields'];
    els.saveSettings = els['btn-save-settings'];
    els.resetSettings = els['btn-reset-settings'];
    els.settingsNote = els['settings-note'];
    els.logBody = els['log-body'];
    els.logEmpty = els['log-empty'];
    els.flashDialog = els['flash-dialog'];
    els.flashCancel = els['flash-cancel'];
    els.flashConfirm = els['flash-confirm'];
    els.toast = els.toast;
    els.demoBanner = els['demo-banner'];
    state.els = els;

    // Action test select.
    els.testAction.textContent = '';
    els.testAction.append(new Option('Choose an action…', ''));
    state.schema.actionIds.forEach((id, index) => {
      els.testAction.append(new Option(`${index + 1}. ${state.schema.actionNames[id] || id}`, id));
    });
    els.testAction.addEventListener('change', () => {
      els.testActionBtn.disabled = !els.testAction.value;
    });
    els.testActionBtn.disabled = true;
    els.testActionBtn.addEventListener('click', () => {
      const actionId = els.testAction.value;
      if (!actionId) {
        toast('Choose an action to test first.');
        return;
      }
      post({ type: 'sidetone:test', actionId });
    });

    els.copyUrl.addEventListener('click', () => {
      void copyOverlayUrl();
    });
    els.refreshSounds.addEventListener('click', () => post({ type: 'sidetone:refreshSidetone' }));
    els.cleanPlate.addEventListener('click', () => post({ type: 'sidetone:captureCleanPlate' }));

    els.soundSearch.addEventListener('input', () => {
      state.search = els.soundSearch.value;
      renderSounds();
    });

    els.saveSettings.addEventListener('click', () => saveSettings());
    els.resetSettings.addEventListener('click', () => {
      state.drafts.settings = {};
      renderSettings();
      toast('Unsaved changes restored.');
    });

    els.flashCancel.addEventListener('click', () => closeFlashDialog());
    els.flashConfirm.addEventListener('click', () => confirmFlash());
    if (els.flashDialog) {
      els.flashDialog.addEventListener('cancel', () => {
        state.pendingFlashConfirm = false;
      });
    }

    window.addEventListener('message', onHostMessage);

    // Announce readiness to the shell.
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'sidetone:ready' }, '*');
      }
    } catch (_error) {
      /* ignore: standalone preview */
    }

    // Standalone preview when no shell answers.
    state.contextTimer = setTimeout(() => {
      if (!state.context && !state.demo) void enterDemo();
    }, 450);

    renderStatus();
  }

  return {
    mount,
    // pure helpers (tested in Node)
    ACTION_IDS,
    ACTION_NAMES,
    DEFAULT_SETTINGS,
    DEFAULT_SCHEMA,
    normalizeSchema,
    buildSettingsFields,
    buildActionFields,
    clampFieldValue,
    clampOptionValue,
    clampSettingsValues,
    buildChoice,
    normalizePerSoundMap,
    filterSounds,
    statusLabel,
    resultLabel,
    formatTime,
    formatLatency,
    formatPercent,
  };
});
