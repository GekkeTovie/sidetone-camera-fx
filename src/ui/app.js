/*
 * SideTone Camera FX companion UI.
 *
 * Plain browser JavaScript: no frameworks, no external URLs, no inline event
 * handlers (the Electron shell sends a strict CSP). Every value from the host
 * or from SideTone is written with textContent / DOM properties, never with
 * innerHTML.
 */
(() => {
  'use strict';

  const api = window.cameraFx;
  const TABS = {
    overview: 'Overview',
    actions: 'Actions',
    bindings: 'Bindings',
    settings: 'Settings',
  };
  const ACTION_CLASS_LABELS = {
    overlay: 'Overlay',
    flash: 'Flash',
    freeze: 'Freeze',
    cleanplate: 'Clean plate',
  };
  const MAX_LOG_LINES = 200;
  const PRESET_TEMPLATES = [
    { id: 'green-screen-pop', name: 'Green screen pop', text: 'GREEN SCREEN', subtext: '', style: 'green', background: 'green', color: '#ffffff', accent: '#07130d', durationMs: 2000, offsetMs: 0 },
    { id: 'stream-banner', name: 'Stream banner', text: 'NOW PLAYING', subtext: 'A new moment starts', style: 'banner', background: 'dark', color: '#fff3d6', accent: '#f2a43a', durationMs: 2200, offsetMs: 0 },
    { id: 'gold-lower-third', name: 'Gold lower third', text: 'HELLO CHAT', subtext: 'Thanks for watching', style: 'badge', background: 'transparent', color: '#fff7e6', accent: '#ffb347', durationMs: 2600, offsetMs: 0 },
  ];

  const state = {
    snapshot: null,
    info: null,
    hasPassword: false,
    vcam: null,
    log: [],
    tab: 'overview',
    renderPending: false,
    flashPrompt: null,
    presetId: '',
  };

  let els = {};
  let tallyTimer = null;

  // ------------------------------------------------------------------ helpers

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') el.className = String(value);
        else if (key === 'text') el.textContent = String(value);
        else if (key === 'dataset') {
          for (const [dk, dv] of Object.entries(value)) {
            if (dv !== null && dv !== undefined) el.dataset[dk] = String(dv);
          }
        } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'value') {
          el[key] = value;
        } else if (key.startsWith('on') && typeof value === 'function') {
          el.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (value === true) {
          el.setAttribute(key, '');
        } else {
          el.setAttribute(key, String(value));
        }
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, kind) {
    const host = document.getElementById('toasts');
    if (!host) return;
    const text = typeof message === 'string' && message.trim() ? message : 'Something went wrong.';
    const item = h('div', { class: `toast${kind ? ` is-${kind}` : ''}`, role: 'status', text });
    host.append(item);
    window.setTimeout(() => item.remove(), 4200);
  }

  async function run(task, okMessage) {
    try {
      const result = await task();
      if (okMessage) toast(okMessage, 'ok');
      return result;
    } catch (error) {
      toast(error && error.message ? error.message : String(error), 'error');
      return undefined;
    }
  }

  async function runVcam(task, okMessage) {
    try {
      state.vcam = await task();
      if (okMessage) toast(okMessage, 'ok');
    } catch (error) {
      toast(error && error.message ? error.message : String(error), 'error');
      try {
        state.vcam = await api.getVcamState();
      } catch (_err) {
        /* keep the previous state */
      }
    }
    renderAll(true);
  }

  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function fmtSeconds(ms) {
    const seconds = Math.max(0, Number(ms) || 0) / 1000;
    return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  }

  function fmtTime(at) {
    try {
      return new Date(at).toLocaleTimeString('en-GB', { hour12: false });
    } catch {
      return '';
    }
  }

  function actionById(id) {
    if (!state.snapshot) return null;
    return state.snapshot.actions.find((action) => action.id === id) || null;
  }

  function actionName(id) {
    const action = actionById(id);
    return action ? action.name : id;
  }

  function actionSettingsWith(id, patch) {
    const current = state.snapshot?.config?.actionSettings || {};
    const base = { ...(current[id] || {}) };
    const merged = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === null) delete base[key];
      else base[key] = value;
    }
    if (Object.keys(base).length) merged[id] = base;
    return { ...current, ...merged };
  }

  function bindingsWithout(soundId) {
    const bindings = state.snapshot?.config?.bindings || [];
    return bindings.filter((entry) => entry.soundId !== soundId);
  }

  function slugifyPreset(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'my-effect';
  }

  function uniquePresetId(desired, presets, exceptId = '') {
    const base = slugifyPreset(desired);
    const taken = new Set((presets || []).filter((entry) => entry.id !== exceptId).map((entry) => entry.id));
    if (!taken.has(base)) return base;
    for (let n = 2; n < 1000; n += 1) if (!taken.has(`${base.slice(0, 36)}-${n}`)) return `${base.slice(0, 36)}-${n}`;
    return `${base.slice(0, 32)}-${Date.now().toString(36)}`;
  }

  function normalizePresetDraft(raw) {
    const cleanText = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    const style = raw.style === 'badge' || raw.style === 'green' ? raw.style : 'banner';
    const background = style === 'green' ? 'green' : raw.background === 'green' || raw.background === 'transparent' ? raw.background : 'dark';
    const name = cleanText(raw.name, 40) || 'My effect';
    const hex = (value, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? String(value).toLowerCase() : fallback);
    return {
      id: slugifyPreset(raw.id || name),
      name,
      text: cleanText(raw.text, 48),
      subtext: cleanText(raw.subtext, 80),
      style,
      background,
      color: hex(raw.color, '#fff3d6'),
      accent: hex(raw.accent, '#f2a43a'),
      durationMs: Math.round(clamp(raw.durationMs, 300, 15000, 2200)),
      offsetMs: Math.round(clamp(raw.offsetMs, -500, 500, 0)),
    };
  }

  // ------------------------------------------------------------------ chrome

  function statusPills(snap) {
    const obsOk = snap.obs.status === 'connected';
    const obsClass = obsOk ? 'top-ok' : snap.obs.status === 'connecting' ? 'top-warn' : 'top-bad';
    const obsText = obsOk ? 'OBS connected' : snap.obs.status === 'connecting' ? 'OBS connecting…' : 'OBS not connected';
    const bridgeOk = snap.bridge.status === 'connected';
    const overlayOk = snap.overlay.ready && snap.overlay.clients > 0;
    const parts = [
      h('span', { class: obsClass, text: obsText }),
      h('span', { class: bridgeOk ? 'top-ok' : 'top-warn', text: bridgeOk ? 'SideTone connected' : 'SideTone not connected' }),
      h('span', { class: overlayOk ? 'top-ok' : 'top-warn', text: overlayOk ? 'Overlay ready' : 'Overlay waiting' }),
      h('span', { class: snap.enabled ? 'top-ok' : 'top-warn', text: snap.enabled ? 'Camera FX on' : 'Camera FX off' }),
    ];
    if (snap.active) parts.push(h('span', { class: 'top-bad', text: `Active: ${snap.active.name}` }));
    return parts;
  }

  function renderChrome() {
    const snap = state.snapshot;
    if (!els.view) return;
    document.querySelectorAll('.nav-button').forEach((button) => {
      if (button.dataset.tab === state.tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    els.pageTitle.textContent = TABS[state.tab] || 'Overview';
    if (!snap) {
      els.railState.textContent = 'Connecting to the host…';
      return;
    }
    clear(els.topStatus);
    els.topStatus.append(...statusPills(snap));
    if (snap.active) {
      els.railState.textContent = `Action running: ${snap.active.name}`;
    } else if (!snap.enabled) {
      els.railState.textContent = 'Camera FX is off. The camera stays visible.';
    } else if (snap.obs.status === 'connected' && snap.overlay.ready) {
      els.railState.textContent = 'Ready. The camera always stays live.';
    } else {
      els.railState.textContent = 'Waiting for OBS or the overlay.';
    }
  }

  function activeViewIsEditing() {
    const active = document.activeElement;
    if (!active || !els.view.contains(active)) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  }

  function renderView(force) {
    const snap = state.snapshot;
    if (!snap || !els.view) return;
    if (!force && activeViewIsEditing()) {
      state.renderPending = true;
      return;
    }
    state.renderPending = false;
    clear(els.view);
    let view;
    if (state.tab === 'actions') view = renderActions(snap);
    else if (state.tab === 'bindings') view = renderBindings(snap);
    else if (state.tab === 'settings') view = renderSettings(snap);
    else view = renderOverview(snap);
    els.view.append(view);
    updateTally();
  }

  function renderAll(force) {
    renderChrome();
    renderView(force);
  }

  // ---------------------------------------------------------------- overview

  function stat(label, value, detail, valueClass) {
    return h(
      'div',
      { class: 'stat' },
      h('p', { class: 'stat-label', text: label }),
      h('p', { class: `stat-value${valueClass ? ` ${valueClass}` : ''}`, text: value }),
      detail ? h('p', { class: 'stat-detail', text: detail }) : null,
    );
  }

  function renderVcamSection() {
    const vcam = state.vcam;
    const status = vcam?.status;
    let stateText = 'Unknown';
    let stateClass = 'state-warn';
    let detail = 'Checking the bundled virtual camera filter...';
    if (vcam && status) {
      if (!status.supported) {
        stateText = 'Unavailable';
        stateClass = 'state-bad';
        detail = status.error || 'The virtual camera filter is only supported on Windows.';
      } else if (status.installed && status.complete) {
        stateText = 'Installed';
        stateClass = 'state-ok';
        detail = 'OBS Virtual Camera is registered in DirectShow. No OBS Studio needed for direct mode.';
      } else if (status.installed) {
        stateText = 'Incomplete';
        stateClass = 'state-warn';
        detail = 'The filter is partially installed. Choose Install / repair to register it again.';
      } else {
        stateText = 'Not installed';
        stateClass = 'state-warn';
        detail = 'Install the bundled DirectShow filter once. Windows asks for Administrator rights (UAC).';
      }
    }
    const active = Boolean(vcam?.active);
    const installed = Boolean(status?.installed);
    const error = vcam?.error;
    const liveText = active
      ? `Writing ${vcam.frames} frame${vcam.frames === 1 ? '' : 's'} at ${vcam.width}x${vcam.height}, ${vcam.fps} fps straight into OBSVirtualCamVideo.`
      : 'The direct camera is stopped. Choose Start direct camera to write frames without OBS Studio.';

    return h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', null,
          h('h2', { class: 'section-title', text: 'Virtual camera' }),
          h('p', { class: 'section-lede', text: 'The bundled OBS Virtual Camera filter works with OBS Studio or with this app as the frame writer. Installing registers a COM filter and needs Administrator rights; Windows shows a UAC prompt.' }),
        ),
      ),
      h(
        'div',
        { class: 'stat-grid' },
        stat('Filter', stateText, detail, stateClass),
        stat(
          'Direct output',
          active ? 'Running' : 'Stopped',
          liveText,
          active ? 'state-ok' : 'state-warn',
        ),
      ),
      error ? h('p', { class: 'quick-note', text: `Last virtual camera error: ${error}` }) : null,
      status?.target
        ? h('p', { class: 'quick-note', text: `Install folder: ${status.target}${status.admin ? ' · running as Administrator' : ''}` })
        : null,
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => void runVcam(() => api.refreshVcamStatus()) }, 'Refresh status'),
        h('button', {
          class: 'btn btn-primary',
          type: 'button',
          disabled: !status?.supported,
          onclick: () => void runVcam(() => api.installVcam(), 'Virtual camera installed and registered.'),
        }, status?.installed ? 'Install / repair' : 'Install virtual camera'),
        h('button', {
          class: 'btn btn-quiet-danger',
          type: 'button',
          disabled: !installed,
          onclick: () => void runVcam(() => api.uninstallVcam(), 'Virtual camera removed.'),
        }, 'Uninstall'),
        h('button', {
          class: 'btn btn-primary',
          type: 'button',
          disabled: !installed || active,
          title: installed ? 'Write camera frames and Camera FX overlays without OBS Studio.' : 'Install the filter first.',
          onclick: () => void runVcam(() => api.startVirtualCam(), 'Direct virtual camera is writing frames.'),
        }, 'Start direct camera'),
        h('button', {
          class: 'btn',
          type: 'button',
          disabled: !active,
          onclick: () => void runVcam(() => api.stopVirtualCam(), 'Direct virtual camera stopped.'),
        }, 'Stop direct camera'),
      ),
    );
  }

  function renderOverview(snap) {
    const active = snap.active;
    const enabled = snap.enabled;
    const obs = snap.obs;
    const bridge = snap.bridge;
    const overlay = snap.overlay;

    const toggle = h('input', {
      type: 'checkbox',
      checked: enabled,
      'aria-label': 'Turn Camera FX on or off',
      onchange: (event) => {
        const next = event.target.checked;
        if (next && !snap.config.cleanPlateFile) {
          toast('Tip: capture a clean plate first for the disappear actions.', 'ok');
        }
        void run(() => api.updateConfig({ enabled: next }), next ? 'Camera FX is on.' : 'Camera FX is off.');
      },
    });

    const hero = h(
      'section',
      { class: `hero${enabled ? ' is-on' : ''}${active ? ' is-active' : ''}`, 'aria-label': 'Main status' },
      h(
        'div',
        { class: 'hero-main' },
        h('h2', { class: 'hero-title', text: enabled ? 'Camera FX is on.' : 'Camera FX is off.' }),
        h('p', {
          class: 'hero-copy',
          text: 'The camera source always stays live. Effects draw on top of the camera image in the SideTone Camera FX scene. SideTone plays the sound; this app only plays the visuals.',
        }),
        h(
          'div',
          { class: 'hero-actions' },
          h('label', { class: 'switch' }, toggle, h('span', { class: 'switch-track' }), h('span', { text: enabled ? 'Turn off' : 'Turn on' })),
        ),
      ),
      h(
        'div',
        { class: `tally${active ? ' is-active' : ''}` },
        h('div', null,
          h('p', { class: 'tally-label', text: 'Live on the overlay' }),
          h('p', { class: 'tally-active', id: 'tally-active', text: active ? active.name : 'No active action' }),
          active && active.fallback ? h('p', { class: 'tally-fallback', text: 'Safe smoke fallback: no clean plate available.' }) : null,
          h('p', { class: 'tally-time', id: 'tally-time', text: active ? '0.0 s' : '0.0 s' }),
          h('progress', { class: 'tally-progress', id: 'tally-progress', max: '100', value: '0' }),
        ),
        snap.lastResult
          ? h(
              'p',
              { class: 'tally-result' },
              h('strong', { text: snap.lastResult.accepted ? 'Last result: started' : 'Last result: blocked' }),
              `${snap.lastResult.message}${snap.lastResult.at ? ` (${fmtTime(snap.lastResult.at)})` : ''}`,
            )
          : h('p', { class: 'tally-result', text: 'No action has run yet in this session.' }),
      ),
    );

    const obsClass = obs.status === 'connected' ? 'state-ok' : obs.status === 'connecting' ? 'state-warn' : 'state-bad';
    const obsValue = obs.status === 'connected' ? 'Connected' : obs.status === 'connecting' ? 'Connecting…' : obs.status === 'error' ? 'Error' : 'Not connected';
    const obsDetail = [
      obs.message,
      obs.status === 'connected' ? (obs.sceneReady ? 'Scene ready' : 'Scene not ready yet') : null,
      obs.status === 'connected' ? `Virtual camera: ${obs.virtualCam ? 'on' : 'off'}` : null,
      obs.obsVersion ? `OBS ${obs.obsVersion}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const stats = h(
      'div',
      { class: 'stat-grid' },
      stat('OBS', obsValue, obsDetail, obsClass),
      stat(
        'SideTone bridge',
        bridge.status === 'connected' ? 'Connected' : 'Not connected',
        bridge.message,
        bridge.status === 'connected' ? 'state-ok' : 'state-warn',
      ),
      stat(
        'Overlay',
        overlay.ready ? 'Ready' : 'Waiting',
        overlay.ready ? `${overlay.clients} overlay connection(s)` : 'Open the SideTone Camera FX scene in OBS.',
        overlay.ready ? 'state-ok' : 'state-warn',
      ),
      stat(
        'Clean plate',
        snap.hasCleanPlate ? 'Present' : 'Missing',
        snap.hasCleanPlate ? 'Disappear actions use the empty room.' : 'Disappear actions safely fall back to smoke.',
        snap.hasCleanPlate ? 'state-ok' : 'state-warn',
      ),
    );

    const obsReady = obs.status === 'connected' && obs.sceneReady;
    const controls = h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', null,
          h('h2', { class: 'section-title', text: 'Controls' }),
          h('p', { class: 'section-lede', text: 'Test an action, capture a clean plate or restore the camera view. The emergency stop at the top right always clears the overlay immediately.' }),
        ),
      ),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => void run(async () => {
          await api.connectObs();
          toast('OBS connection updated.', 'ok');
        }) }, 'Connect OBS'),
        h('button', { class: 'btn', type: 'button', disabled: !enabled, onclick: () => void run(async () => { await api.reset(); toast('Camera view restored.', 'ok'); }) }, 'Reset camera'),
        h('button', {
          class: 'btn',
          type: 'button',
          disabled: !obsReady,
          onclick: () => void run(async () => { await api.captureCleanPlate(); toast('Clean plate saved.', 'ok'); }),
        }, 'Capture clean plate'),
        h('button', { class: 'btn', type: 'button', onclick: () => void run(() => api.openOverlayPreview()) }, 'Overlay preview'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => void run(async () => { await api.refreshSidetone(); toast('SideTone library refreshed.', 'ok'); }) }, 'Refresh SideTone'),
      ),
      !obsReady
        ? h('p', { class: 'quick-note', text: 'You can capture a clean plate once OBS is connected and the scene is ready. Without a clean plate, disappear actions safely fall back to smoke.' })
        : null,
    );

    const obsForm = h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', null,
          h('h2', { class: 'section-title', text: 'OBS connection' }),
          h('p', { class: 'section-lede', text: 'The app uses the OBS WebSocket server (protocol 5.x). The password is never logged and never shown again.' }),
        ),
      ),
      h(
        'form',
        {
          class: 'form-grid',
          onsubmit: (event) => {
            event.preventDefault();
            const url = event.target.elements.obsUrl.value.trim();
            const password = event.target.elements.obsPassword.value;
            void run(async () => {
              if (url && url !== snap.config.obs.url) {
                await api.updateConfig({ obs: { ...snap.config.obs, url } });
              }
              if (password) await api.saveObsPassword(password);
              await api.connectObs(password || undefined);
              event.target.elements.obsPassword.value = '';
              toast('OBS connection updated.', 'ok');
            });
          },
        },
        h('div', { class: 'field field-wide' },
          h('label', { for: 'obs-url', text: 'WebSocket address' }),
          h('input', { id: 'obs-url', name: 'obsUrl', type: 'text', value: obs.url || snap.config.obs.url, placeholder: 'ws://127.0.0.1:4455', spellcheck: 'false', autocomplete: 'off' }),
          h('p', { class: 'field-hint', text: 'Default ws://127.0.0.1:4455. The WebSocket server must be enabled in OBS.' }),
        ),
        h('div', { class: 'field field-wide' },
          h('label', { for: 'obs-password', text: 'OBS password' }),
          h('input', {
            id: 'obs-password',
            name: 'obsPassword',
            type: 'password',
            autocomplete: 'off',
            placeholder: state.hasPassword ? 'Saved password (leave empty to reuse)' : 'Enter the password from OBS',
          }),
          h('p', {
            class: 'field-hint',
            text: state.hasPassword
              ? `Password is saved (${state.info?.obsPasswordStorage === 'safeStorage' ? 'encrypted via Electron safeStorage' : 'in memory for this session only'}).`
              : 'No password has been saved yet.',
          }),
        ),
        h('div', { class: 'btn-row field-wide' },
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Connect'),
          h('button', {
            class: 'btn',
            type: 'button',
            onclick: (event) => {
              const input = event.target.closest('form').elements.obsPassword;
              const password = input.value;
              if (!password) {
                toast('Enter a password first.', 'error');
                return;
              }
              void run(async () => {
                const saved = await api.saveObsPassword(password);
                state.hasPassword = true;
                input.value = '';
                toast(saved.storage === 'safeStorage' ? 'Password saved encrypted.' : 'Password saved for this session only.', 'ok');
                renderAll(true);
              });
            },
          }, 'Save password'),
          h('button', {
            class: 'btn btn-quiet-danger',
            type: 'button',
            disabled: !state.hasPassword,
            onclick: () => void run(async () => {
              await api.clearObsPassword();
              state.hasPassword = false;
              toast('Saved OBS password cleared.', 'ok');
              renderAll(true);
            }),
          }, 'Clear password'),
        ),
      ),
    );

    const logSection = h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', null,
          h('h2', { class: 'section-title', text: 'Log' }),
          h('p', { class: 'section-lede', text: 'The latest lines from the host, OBS, overlay and bridge. Passwords never appear here.' }),
        ),
      ),
      h('pre', { class: 'log-tail', id: 'log-tail', text: state.log.length ? state.log.slice(-14).join('\n') : 'No log lines yet.' }),
    );

    return h('div', null, hero, stats, controls, renderVcamSection(), obsForm, logSection);
  }

  // ----------------------------------------------------------------- actions

  function extraFieldsFor(action, snap) {
    const override = snap.config.actionSettings[action.id] || {};
    const fields = [];
    const saveButton = (id, collect) =>
      h('button', {
        class: 'btn btn-small',
        type: 'button',
        dataset: { action: 'save-action-settings', id },
        onclick: (event) => {
          const row = event.target.closest('.action-row');
          const patch = collect(row);
          void run(async () => {
            await api.updateConfig({ actionSettings: actionSettingsWith(action.id, patch) });
            toast(`Settings for ${action.name} saved.`, 'ok');
          });
        },
      }, 'Save');

    if (action.id === 'instant-transmission') {
      fields.push(
        h('label', { class: 'inline-field' }, 'Hidden (seconds)',
          h('input', { type: 'number', min: '2', max: '8', step: '1', value: String(override.hideSeconds ?? 8), dataset: { field: 'hideSeconds' } }),
        ),
        saveButton(action.id, (row) => ({
          hideSeconds: clamp(row.querySelector('[data-field="hideSeconds"]').value, 2, 8, 8),
        })),
      );
    } else if (action.id === 'boss-intro') {
      fields.push(
        h('label', { class: 'inline-field' }, 'Name card',
          h('input', { type: 'text', maxlength: '60', value: String(override.bossName ?? snap.config.bossName ?? 'STREAM BOSS'), dataset: { field: 'bossName' } }),
        ),
        saveButton(action.id, (row) => ({
          bossName: row.querySelector('[data-field="bossName"]').value.trim().slice(0, 60) || snap.config.bossName,
        })),
      );
    } else if (action.id === 'censored') {
      const box = override.censoredBox || { x: 0.3, y: 0.2, w: 0.4, h: 0.4 };
      const boxInput = (key, label, value) =>
        h('label', { class: 'inline-field' }, label,
          h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: String(value), dataset: { field: `box-${key}` } }),
        );
      fields.push(
        h('div', { class: 'box-fields' },
          boxInput('x', 'X', box.x), boxInput('y', 'Y', box.y), boxInput('w', 'Width', box.w), boxInput('h', 'Height', box.h),
        ),
        saveButton(action.id, (row) => {
          const read = (key) => clamp(row.querySelector(`[data-field="box-${key}"]`).value, 0, 1, 0);
          const w = Math.max(0.05, read('w'));
          const hgt = Math.max(0.05, read('h'));
          const x = Math.min(1 - w, read('x'));
          const y = Math.min(1 - hgt, read('y'));
          return { censoredBox: { x, y, w, h: hgt } };
        }),
      );
    }
    if (!fields.length) return null;
    return h('div', { class: 'action-extra' }, fields);
  }

  function renderActions(snap) {
    const rows = snap.actions
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((action) => {
        const enabled = action.enabled;
        const badges = [
          h('span', { class: 'badge', text: ACTION_CLASS_LABELS[action.actionClass] || action.actionClass }),
          action.needsCleanPlate ? h('span', { class: 'badge badge-warn', text: 'Needs clean plate' }) : null,
          action.needsScreenshot ? h('span', { class: 'badge', text: 'Screenshot' }) : null,
          action.optIn ? h('span', { class: 'badge badge-warn', text: 'Opt-in' }) : null,
          !enabled ? h('span', { class: 'badge badge-off', text: 'Off' }) : null,
        ];
        const toggle = h('input', {
          type: 'checkbox',
          checked: enabled,
          'aria-label': `${action.name} on or off`,
          onchange: (event) => {
            const next = event.target.checked;
            if (action.id === 'flashbang') {
              if (next) {
                event.target.checked = false;
                openFlashDialog();
              } else {
                void run(() => api.updateConfig({ actionSettings: actionSettingsWith('flashbang', { enabled: false }) }), 'Flashbang is off.');
              }
              return;
            }
            void run(
              () => api.updateConfig({ actionSettings: actionSettingsWith(action.id, { enabled: next }) }),
              `${action.name} is ${next ? 'on' : 'off'}.`,
            );
          },
        });
        const testDisabled = !snap.enabled || !enabled;
        const row = h(
          'div',
          { class: `action-row${enabled ? '' : ' is-off'}` },
          h('div', { class: 'action-num', text: String(action.number).padStart(2, '0') }),
          h(
            'div',
            { class: 'action-body' },
            h('div', { class: 'action-top' },
              h('h3', { class: 'action-name', text: action.name }),
              h('span', { class: 'action-duration', text: fmtSeconds(action.durationMs) }),
            ),
            h('p', { class: 'action-copy', text: action.description }),
            h('div', { class: 'action-badges' }, badges),
            action.optIn
              ? h('p', { class: 'action-warning', text: 'Flashing images: at most 65% white, at most 2 pulses and at least 1.2 s cooldown. Do not enable with photosensitivity, migraine or epilepsy.' })
              : null,
            action.id === 'togi-sunflower'
              ? h('p', { class: 'action-warning', text: 'Original placeholder visual. Use your own or a free sound.' })
              : null,
            extraFieldsFor(action, snap),
          ),
          h(
            'div',
            { class: 'action-controls' },
            h('label', { class: 'action-toggle' }, toggle, h('span', { text: enabled ? 'On' : 'Off' })),
            h('button', {
              class: 'btn btn-small',
              type: 'button',
              disabled: testDisabled,
              title: testDisabled ? 'Turn Camera FX and this action on first.' : 'Play this action once on the overlay.',
              dataset: { action: 'test-action', id: action.id },
              onclick: () => void run(async () => {
                const result = await api.playAction(action.id, { withSound: false });
                if (result && !result.accepted) toast(result.message || 'Action blocked.', 'error');
                else if (result) toast(result.message || 'Action started.', 'ok');
              }),
            }, 'Test'),
          ),
        );
        return row;
      });

    return h(
      'div',
      null,
      h('section', { class: 'section' },
        h('div', { class: 'section-head' },
          h('div', null,
            h('h2', { class: 'section-title', text: 'Camera actions (16)' }),
            h('p', { class: 'section-lede', text: 'Every action is an original procedural visual. Short overlays restart on a second trigger; long actions ignore it. Test buttons work only when Camera FX is on and the action is enabled.' }),
          ),
        ),
        h('div', { class: 'action-list' }, rows),
      ),
    );
  }

  // ---------------------------------------------------------------- bindings

  function saveBinding(soundId, actionId, preset) {
    const next = bindingsWithout(soundId);
    if (actionId) {
      const cleanPreset = actionId === 'custom' && typeof preset === 'string' && preset ? slugifyPreset(preset) : '';
      next.push({ soundId, actionId, ...(cleanPreset ? { preset: cleanPreset } : {}) });
    }
    void run(async () => {
      await api.updateConfig({ bindings: next });
      toast(actionId ? `Linked to ${actionId === 'custom' ? `Custom Effect (${preset || 'no preset'})` : actionName(actionId)}.` : 'Binding removed.', 'ok');
    });
  }

  function actionSelect(soundId, currentActionId, currentPreset) {
    const presets = state.snapshot?.config?.presets || [];
    const select = h('select', {
      'aria-label': `Action for sound ${soundId}`,
      dataset: { action: 'bind-sound', soundId },
      onchange: (event) => {
        const value = event.target.value;
        const firstPreset = presets[0]?.id || '';
        saveBinding(soundId, value, value === 'custom' ? firstPreset : '');
      },
    });
    select.append(h('option', { value: '', selected: !currentActionId }, 'No action (sound only)'));
    for (const action of state.snapshot.actions.slice().sort((a, b) => a.number - b.number)) {
      select.append(h('option', { value: action.id, selected: currentActionId === action.id }, `${String(action.number).padStart(2, '0')} · ${action.name}`));
    }
    select.append(h('option', { value: 'custom', selected: currentActionId === 'custom' }, presets.length ? 'Custom Effect (your preset)' : 'Custom Effect (add a preset in Settings first)'));
    void currentPreset;
    return select;
  }

  function presetSelect(soundId, currentPreset) {
    const presets = state.snapshot?.config?.presets || [];
    const select = h('select', {
      'aria-label': `Custom preset for sound ${soundId}`,
      dataset: { action: 'bind-preset', soundId },
      onchange: (event) => saveBinding(soundId, 'custom', event.target.value),
    });
    if (!presets.length) select.append(h('option', { value: '' }, 'No presets yet'));
    for (const preset of presets) {
      select.append(h('option', { value: preset.id, selected: currentPreset === preset.id }, `${preset.name} (${preset.id})`));
    }
    return select;
  }

  function renderBindings(snap) {
    const bindings = snap.config.bindings || [];
    const boundBySound = new Map(bindings.map((entry) => [entry.soundId, entry]));
    const sounds = snap.sounds || [];
    const known = new Set(sounds.map((sound) => sound.id));
    const deck = snap.deck;
    const usedDeckIds = new Set();
    if (deck) {
      for (const list of [deck.side || [], deck.encoders || []]) {
        for (const id of list) if (typeof id === 'string' && id) usedDeckIds.add(id);
      }
      for (const page of deck.pages || []) for (const id of page.keys || []) if (typeof id === 'string' && id) usedDeckIds.add(id);
      for (const folder of deck.folders || []) for (const id of folder.sounds || []) if (typeof id === 'string' && id) usedDeckIds.add(id);
    }
    const extraIds = [...new Set([...usedDeckIds, ...boundBySound.keys()])].filter((id) => !known.has(id));

    const boundRows = sounds.map((sound) => {
      const binding = boundBySound.get(sound.id) || null;
      const actionId = binding?.actionId || '';
      const presetId = binding?.preset || '';
      return h(
        'div',
        { class: 'binding-row' },
        h('div', { class: 'sound-name' },
          h('strong', { text: `${sound.emoji ? `${sound.emoji} ` : ''}${sound.name || 'Untitled sound'}` }),
          h('span', { class: 'sound-id', text: sound.id }),
        ),
        h('span', { class: 'binding-arrow', text: '→' }),
        actionSelect(sound.id, actionId, presetId),
        actionId === 'custom' ? presetSelect(sound.id, presetId) : null,
        h('div', { class: 'btn-row' },
          actionId
            ? h('button', {
                class: 'btn btn-small',
                type: 'button',
                disabled: snap.bridge.status !== 'connected',
                title: snap.bridge.status === 'connected' ? 'Let SideTone play this sound.' : 'Start SideTone with the dock bridge to test sound.',
                onclick: () => void run(() => api.testSound(sound.id), 'Sound played through SideTone.'),
              }, 'Test sound')
            : null,
          actionId
            ? h('button', {
                class: 'btn btn-small',
                type: 'button',
                disabled: !snap.enabled,
                title: 'Play only the camera action.',
                onclick: () => void run(async () => {
                  const result = await api.playAction(actionId, { withSound: false });
                  if (result && !result.accepted) toast(result.message || 'Action blocked.', 'error');
                }),
              }, 'Test action')
            : null,
        ),
      );
    });

    const extraRows = extraIds.map((id) => {
      const binding = boundBySound.get(id) || null;
      const actionId = binding?.actionId || '';
      const presetId = binding?.preset || '';
      return h(
        'div',
        { class: 'unbound-row' },
        h('div', { class: 'sound-name' },
          h('strong', { text: known.has(id) ? `Sound ${id}` : 'Not in library' }),
          h('span', { class: 'sound-id', text: id }),
        ),
        actionSelect(id, actionId, presetId),
        actionId === 'custom' ? presetSelect(id, presetId) : null,
        actionId
          ? h('button', {
              class: 'btn btn-small',
              type: 'button',
              disabled: snap.bridge.status !== 'connected',
              onclick: () => void run(() => api.testSound(id), 'Sound played through SideTone.'),
            }, 'Test sound')
          : h('span', { class: 'sound-id', text: '' }),
      );
    });

    const boundCount = bindings.length;
    return h(
      'div',
      null,
      h('section', { class: 'section' },
        h('div', { class: 'section-head' },
          h('div', null,
            h('h2', { class: 'section-title', text: 'Bindings' }),
            h('p', { class: 'section-lede', text: 'Link a SideTone sound to one camera action. A sound has one action; without a binding the deck key behaves as before: sound only. Bindings and custom presets live in camera-effects.json, not in library.json or deck.json.' }),
          ),
          h('div', { class: 'section-actions' },
            h('button', {
              class: 'btn btn-small btn-ghost',
              type: 'button',
              onclick: () => void run(async () => { await api.refreshSidetone(); toast('SideTone library refreshed.', 'ok'); }),
            }, 'Refresh library'),
          ),
        ),
        h('p', { class: 'panel-note', text: `${boundCount} binding${boundCount === 1 ? '' : 's'} active · ${sounds.length} sound${sounds.length === 1 ? '' : 's'} in the library${snap.libraryLoaded ? '' : ' (library not loaded)'}.` }),
        sounds.length
          ? h('div', { class: 'binding-list' }, boundRows)
          : h('p', { class: 'empty-note', text: snap.libraryLoaded ? 'The SideTone library is empty. Add sounds in SideTone first, then refresh.' : 'No SideTone library found. Start SideTone (with the dock bridge) and click Refresh library.' }),
      ),
      extraIds.length
        ? h('section', { class: 'section' },
            h('div', { class: 'section-head' },
              h('div', null,
                h('h2', { class: 'section-title', text: 'Other sound IDs' }),
                h('p', { class: 'section-lede', text: 'These IDs are in your deck, side keys, encoders or an existing binding, but not (or no longer) in the library. A binding keeps working as long as the ID exists.' }),
              ),
            ),
            h('div', { class: 'unbound-list' }, extraRows),
          )
        : null,
    );
  }

  // ---------------------------------------------------------------- presets

  function renderPresetSection(snap) {
    const presets = snap.config.presets || [];
    if (!presets.some((preset) => preset.id === state.presetId)) state.presetId = presets[0]?.id || '';
    const selected = presets.find((preset) => preset.id === state.presetId) || null;

    async function savePresets(next, nextId, message) {
      state.presetId = nextId || '';
      await api.updateConfig({ presets: next });
      toast(message, 'ok');
    }

    function addTemplate(template) {
      const id = uniquePresetId(template.id, presets);
      const draft = normalizePresetDraft({ ...template, id });
      void run(() => savePresets([...presets, draft], id, `Preset "${draft.name}" added.`));
    }

    const listControl = presets.length
      ? h('div', { class: 'field field-wide' },
          h('label', { for: 'cp-preset-select', text: 'Choose a preset to edit' }),
          (() => {
            const select = h('select', {
              id: 'cp-preset-select',
              onchange: (event) => {
                state.presetId = event.target.value;
                renderAll(true);
              },
            });
            for (const preset of presets) {
              select.append(h('option', { value: preset.id, selected: preset.id === state.presetId }, `${preset.name} (${preset.id}) · ${preset.style} · ${fmtSeconds(preset.durationMs)}`));
            }
            return select;
          })(),
        )
      : h('p', { class: 'empty-note', text: 'No presets yet in camera-effects.json. Add an example below, or use the SideTone panel (My effects) for a live visual editor.' });

    let editor = null;
    if (selected) {
      editor = h('form', {
        onsubmit: (event) => {
          event.preventDefault();
          const f = event.target.elements;
          const draft = normalizePresetDraft({
            id: selected.id,
            name: f.cpName.value,
            text: f.cpText.value,
            subtext: f.cpSubtext.value,
            style: f.cpStyle.value,
            background: f.cpBackground.value,
            color: f.cpColor.value,
            accent: f.cpAccent.value,
            durationMs: f.cpDuration.value,
            offsetMs: f.cpOffset.value,
          });
          const next = presets.map((entry) => (entry.id === selected.id ? draft : entry));
          void run(() => savePresets(next, draft.id, 'Preset saved in camera-effects.json.'));
        },
        onchange: (event) => {
          if (event.target && event.target.name === 'cpStyle') {
            const bg = event.target.form.elements.cpBackground;
            if (bg) bg.disabled = event.target.value === 'green';
          }
        },
      },
        h('fieldset', null,
          h('legend', { text: 'Custom effect preset' }),
          h('p', { class: 'fieldset-note', text: 'Stored in camera-effects.json and drawn by the same overlay engine as the SideTone panel. Text is plain text; colours are #rrggbb; values are clamped. Pick this preset in Bindings with Custom Effect.' }),
          h('div', { class: 'form-grid' },
            field('Name', h('input', { id: 'cp-name', name: 'cpName', type: 'text', maxlength: '40', value: selected.name }), 'Up to 40 characters.'),
            field('Headline text', h('input', { id: 'cp-text', name: 'cpText', type: 'text', maxlength: '48', value: selected.text || '' }), 'Plain text only.'),
            field('Small second line', h('input', { id: 'cp-subtext', name: 'cpSubtext', type: 'text', maxlength: '80', value: selected.subtext || '' }), 'Optional.'),
            field('Layout', h('select', { id: 'cp-style', name: 'cpStyle' },
              h('option', { value: 'banner', selected: selected.style === 'banner' }, 'Banner'),
              h('option', { value: 'badge', selected: selected.style === 'badge' }, 'Lower third badge'),
              h('option', { value: 'green', selected: selected.style === 'green' }, 'Green screen'),
            ), 'Green screen uses the exact chroma key #00b140.'),
            field('Background', h('select', { id: 'cp-background', name: 'cpBackground', disabled: selected.style === 'green' },
              h('option', { value: 'dark', selected: selected.background === 'dark' }, 'Dark stage'),
              h('option', { value: 'green', selected: selected.background === 'green' }, 'Chroma green'),
              h('option', { value: 'transparent', selected: selected.background === 'transparent' }, 'Transparent over camera'),
            ), 'The Green screen layout always uses chroma green.'),
            field('Text colour', h('input', { id: 'cp-color', name: 'cpColor', type: 'color', value: selected.color || '#fff3d6' }), 'Hex colour.'),
            field('Accent colour', h('input', { id: 'cp-accent', name: 'cpAccent', type: 'color', value: selected.accent || '#f2a43a' }), 'Hex colour.'),
            field('Duration (ms)', h('input', { id: 'cp-duration', name: 'cpDuration', type: 'number', min: '300', max: '15000', step: '50', value: String(selected.durationMs) }), '300 to 15000 ms.'),
            field('Timing offset (ms)', h('input', { id: 'cp-offset', name: 'cpOffset', type: 'number', min: '-500', max: '500', step: '10', value: String(selected.offsetMs) }), 'Negative hits sooner, positive starts later.'),
          ),
        ),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save preset'),
          h('button', {
            class: 'btn btn-ghost',
            type: 'button',
            onclick: () => {
              const id = uniquePresetId(`${selected.id}-copy`, presets);
              const draft = normalizePresetDraft({ ...selected, id, name: `${selected.name} copy`.slice(0, 40) });
              void run(() => savePresets([...presets, draft], id, 'Preset duplicated.'));
            },
          }, 'Duplicate'),
          h('button', {
            class: 'btn btn-danger',
            type: 'button',
            onclick: () => {
              const next = presets.filter((entry) => entry.id !== selected.id);
              void run(() => savePresets(next, next[0]?.id || '', 'Preset deleted.'));
            },
          }, 'Delete preset'),
        ),
      );
    }

    return h('section', { class: 'section' },
      h('div', { class: 'section-head' },
        h('div', null,
          h('h2', { class: 'section-title', text: 'Custom effects' }),
          h('p', { class: 'section-lede', text: 'Your own effects, stored as presets in camera-effects.json next to your bindings. The shared overlay engine draws them; the SideTone panel has the same presets with a live preview and the full guided route.' }),
        ),
        h('div', { class: 'section-actions' },
          h('button', { class: 'btn btn-small', type: 'button', onclick: () => addTemplate(PRESET_TEMPLATES[0]) }, 'Add green screen example'),
          h('button', { class: 'btn btn-small', type: 'button', onclick: () => addTemplate(PRESET_TEMPLATES[1]) }, 'Add banner example'),
        ),
      ),
      h('p', { class: 'panel-note', text: 'For the green screen layout, add a Chroma Key filter to the OBS Browser Source with key colour #00b140. The overlay fills the frame with that exact solid green for the whole effect; the filter step stays in OBS.' }),
      listControl,
      editor,
    );
  }

  // ---------------------------------------------------------------- settings

  function field(label, control, hint, wide) {
    return h('div', { class: `field${wide ? ' field-wide' : ''}` },
      h('label', { for: control.id, text: label }),
      control,
      hint ? h('p', { class: 'field-hint', text: hint }) : null,
    );
  }

  function renderSettings(snap) {
    const cfg = snap.config;
    const info = state.info;
    const pct = Math.round((cfg.flash.maxOpacity || 0) * 100);
    const rangeOut = h('span', { class: 'range-output', text: `${pct}%` });
    const range = h('input', {
      id: 'set-flash-opacity',
      type: 'range',
      min: '0',
      max: '0.65',
      step: '0.05',
      value: String(cfg.flash.maxOpacity),
      oninput: (event) => {
        rangeOut.textContent = `${Math.round(Number(event.target.value) * 100)}%`;
      },
    });

    const form = h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          const f = event.target.elements;
          const obs = {
            ...cfg.obs,
            url: f.obsUrl.value.trim() || cfg.obs.url,
            scene: f.obsScene.value.trim() || cfg.obs.scene,
            cameraSource: f.cameraSource.value.trim(),
            overlayInputName: f.overlayInputName.value.trim() || cfg.obs.overlayInputName,
            overlayWidth: Math.round(clamp(f.overlayWidth.value, 320, 3840, cfg.obs.overlayWidth)),
            overlayHeight: Math.round(clamp(f.overlayHeight.value, 240, 2160, cfg.obs.overlayHeight)),
          };
          const flash = {
            maxOpacity: clamp(f.flashMaxOpacity.value, 0, 0.65, 0.65),
            pulses: Math.round(clamp(f.flashPulses.value, 1, 2, 2)),
            cooldownMs: Math.round(clamp(f.flashCooldownMs.value, 1200, 60000, 1200)),
          };
          const patch = {
            obs,
            flash,
            maxDurationMs: Math.round(clamp(f.maxDurationMs.value, 1000, 15000, 15000)),
            overlayOffsetMs: Math.round(clamp(f.overlayOffsetMs.value, -500, 500, 0)),
            autoStartVirtualCam: Boolean(f.autoStartVirtualCam.checked),
            bossName: f.bossName.value.trim().slice(0, 60) || cfg.bossName || 'STREAM BOSS',
          };
          void run(async () => {
            await api.updateConfig(patch);
            toast('Settings saved.', 'ok');
          });
        },
      },
      h(
        'fieldset',
        null,
        h('legend', { text: 'OBS and overlay' }),
        h('p', { class: 'fieldset-note', text: 'The dedicated scene and Browser Source are created or reused. The camera source is never hidden and the user\'s program scene is not changed.' }),
        h('div', { class: 'form-grid' },
          field('WebSocket URL', h('input', { id: 'set-obs-url', name: 'obsUrl', type: 'text', value: cfg.obs.url, spellcheck: 'false' }), 'Default ws://127.0.0.1:4455'),
          field('Scene', h('input', { id: 'set-obs-scene', name: 'obsScene', type: 'text', value: cfg.obs.scene, maxlength: '80' }), 'Dedicated scene with the camera at the bottom and the overlay above it.'),
          field('Camera source', h('input', { id: 'set-camera-source', name: 'cameraSource', type: 'text', value: cfg.obs.cameraSource, maxlength: '120', placeholder: 'Choose automatically' }), 'Leave empty: the app picks the first camera source or creates SideTone Camera.'),
          field('Browser Source', h('input', { id: 'set-overlay-input', name: 'overlayInputName', type: 'text', value: cfg.obs.overlayInputName, maxlength: '120' }), 'Name of the warmed-up overlay source in OBS.'),
          field('Overlay width', h('input', { id: 'set-overlay-w', name: 'overlayWidth', type: 'number', min: '320', max: '3840', step: '1', value: String(cfg.obs.overlayWidth) }), '320–3840 pixels.'),
          field('Overlay height', h('input', { id: 'set-overlay-h', name: 'overlayHeight', type: 'number', min: '240', max: '2160', step: '1', value: String(cfg.obs.overlayHeight) }), '240–2160 pixels.'),
        ),
      ),
      h(
        'fieldset',
        null,
        h('legend', { text: 'Flash safety (Flashbang)' }),
        h('p', { class: 'fieldset-note', text: 'These limits always apply, even with a manually edited configuration file: at most 65% white, at most 2 pulses and at least 1.2 seconds between two flashes. Flashbang stays opt-in and off by default.' }),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field field-wide' },
            h('label', { for: 'set-flash-opacity', text: 'Maximum white strength' }),
            h('div', { class: 'range-row' }, range, rangeOut),
            h('p', { class: 'field-hint', text: '0–65% white. Default 65%.' }),
          ),
          field('Pulses', h('select', { id: 'set-flash-pulses', name: 'flashPulses' },
            h('option', { value: '1', selected: cfg.flash.pulses === 1 }, '1 pulse'),
            h('option', { value: '2', selected: cfg.flash.pulses !== 1 }, '2 pulses'),
          ), 'At most 2.'),
          field('Cooldown (ms)', h('input', { id: 'set-flash-cooldown', name: 'flashCooldownMs', type: 'number', min: '1200', max: '60000', step: '100', value: String(cfg.flash.cooldownMs) }), 'At least 1200 ms between two flashes.'),
        ),
      ),
      h(
        'fieldset',
        null,
        h('legend', { text: 'Actions and timing' }),
        h('div', { class: 'form-grid' },
          field('Maximum action duration (ms)', h('input', { id: 'set-max-duration', name: 'maxDurationMs', type: 'number', min: '1000', max: '15000', step: '500', value: String(cfg.maxDurationMs) }), '1000–15000 ms. Hard upper limit for every action.'),
          field('Overlay offset (ms)', h('input', { id: 'set-offset', name: 'overlayOffsetMs', type: 'number', min: '-500', max: '500', step: '10', value: String(cfg.overlayOffsetMs) }), 'Positive starts the visual later; −500 to 500 ms.'),
          field('Boss name', h('input', { id: 'set-boss', name: 'bossName', type: 'text', maxlength: '60', value: cfg.bossName }), 'Default name card for Boss Intro.'),
          h('div', { class: 'field' },
            h('label', { for: 'set-autovcam', text: 'Start virtual camera automatically' }),
            h('label', { class: 'check-line' },
              h('input', { id: 'set-autovcam', name: 'autoStartVirtualCam', type: 'checkbox', checked: cfg.autoStartVirtualCam }),
              'Start the virtual camera when it is off',
            ),
            h('p', { class: 'field-hint', text: 'Choose the virtual camera output/scene once manually in OBS: SideTone Camera FX.' }),
          ),
        ),
        h('div', { class: 'form-actions' },
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save settings'),
        ),
      ),
    );

    const infoList = h(
      'dl',
      { class: 'info-list' },
      h('dt', { text: 'Version' }), h('dd', { text: info?.version || '0.6.0' }),
      h('dt', { text: 'Data folder' }), h('dd', { text: info?.homeDir || '–' }),
      h('dt', { text: 'Overlay URL' }), h('dd', { text: info?.overlayUrl || '–' }),
      h('dt', { text: 'SideTone data folder' }), h('dd', { text: info?.sidetoneDataDir || '–' }),
      h('dt', { text: 'Password storage' }), h('dd', { text: info?.obsPasswordStorage || '–' }),
      h('dt', { text: 'Platform' }), h('dd', { text: info?.platform || '–' }),
    );

    return h(
      'div',
      null,
      h('section', { class: 'section' },
        h('div', { class: 'section-head' },
          h('div', null,
            h('h2', { class: 'section-title', text: 'Settings' }),
            h('p', { class: 'section-lede', text: 'All values are normalized and clamped on save. An invalid value falls back to the safe default.' }),
          ),
        ),
        form,
      ),
      renderPresetSection(snap),
      h('section', { class: 'section' },
        h('div', { class: 'section-head' },
          h('div', null,
            h('h2', { class: 'section-title', text: 'About the app' }),
            h('p', { class: 'section-lede', text: 'Read-only information about this installation. The overlay URL contains the session token and changes on every start.' }),
          ),
          h('div', { class: 'section-actions' },
            h('button', {
              class: 'btn btn-small btn-ghost',
              type: 'button',
              disabled: !info?.overlayUrl,
              onclick: () => {
                if (!info?.overlayUrl) return;
                void run(async () => {
                  if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(info.overlayUrl);
                    toast('Overlay URL copied.', 'ok');
                  } else {
                    toast('Copying is not available in this window.', 'error');
                  }
                });
              },
            }, 'Copy overlay URL'),
          ),
        ),
        infoList,
      ),
    );
  }

  // ------------------------------------------------------------- flash dialog

  function openFlashDialog() {
    const dialog = document.getElementById('flash-dialog');
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeFlashDialog() {
    const dialog = document.getElementById('flash-dialog');
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function wireFlashDialog() {
    const dialog = document.getElementById('flash-dialog');
    const cancel = document.getElementById('flash-cancel');
    const confirm = document.getElementById('flash-confirm');
    if (!dialog || !cancel || !confirm) return;
    cancel.addEventListener('click', () => {
      closeFlashDialog();
      renderAll(true);
    });
    confirm.addEventListener('click', () => {
      closeFlashDialog();
      void run(async () => {
        await api.updateConfig({ actionSettings: actionSettingsWith('flashbang', { enabled: true }) });
        toast('Flashbang is on. The safety limits remain active.', 'ok');
      });
    });
  }

  // ---------------------------------------------------------------- tally tick

  function updateTally() {
    const snap = state.snapshot;
    const activeEl = document.getElementById('tally-active');
    const timeEl = document.getElementById('tally-time');
    const progressEl = document.getElementById('tally-progress');
    if (!activeEl || !timeEl || !progressEl) return;
    const active = snap?.active;
    if (!active) {
      timeEl.textContent = '0.0 s';
      progressEl.value = 0;
      return;
    }
    const now = Date.now();
    const total = Math.max(1, active.endsAt - active.startedAt);
    const remaining = Math.max(0, active.endsAt - now);
    timeEl.textContent = `${(remaining / 1000).toFixed(1)} s`;
    progressEl.value = Math.min(100, Math.max(0, ((total - remaining) / total) * 100));
  }

  function startTallyTicker() {
    if (tallyTimer) window.clearInterval(tallyTimer);
    tallyTimer = window.setInterval(() => {
      if (state.tab === 'overview') updateTally();
    }, 100);
  }

  // --------------------------------------------------------------------- wire

  function wireEvents() {
    document.querySelectorAll('.nav-button').forEach((button) => {
      button.addEventListener('click', () => {
        const tab = button.dataset.tab;
        if (!TABS[tab] || tab === state.tab) return;
        state.tab = tab;
        renderAll(true);
      });
    });
    const panic = document.getElementById('panic-button');
    if (panic) {
      panic.addEventListener('click', () => {
        void run(async () => {
          await api.panic();
          toast('Emergency stop: overlay cleared immediately. The camera is visible.', 'ok');
        });
      });
    }
    if (els.view) {
      // When the user leaves a field, apply a render that was deferred while typing.
      els.view.addEventListener('focusout', () => {
        window.setTimeout(() => {
          if (state.renderPending && !activeViewIsEditing()) renderAll(true);
        }, 0);
      });
    }
  }

  function renderApiMissing() {
    if (!els.view) return;
    clear(els.view);
    els.view.append(
      h('div', { class: 'api-missing' },
        h('h2', { text: 'The host API is not available.' }),
        h('p', { text: 'Open this page through the SideTone Camera FX app (Electron). In a regular browser window.cameraFx is missing, so the app cannot control OBS or the overlay.' }),
      ),
    );
    if (els.railState) els.railState.textContent = 'No connection to the host.';
  }

  async function boot() {
    els = {
      view: document.getElementById('view'),
      pageTitle: document.getElementById('page-title'),
      topStatus: document.getElementById('top-status'),
      railState: document.getElementById('rail-state'),
    };
    if (!api) {
      renderApiMissing();
      return;
    }
    wireEvents();
    wireFlashDialog();
    startTallyTicker();

    api.onSnapshot((snapshot) => {
      if (!snapshot || typeof snapshot !== 'object') return;
      state.snapshot = snapshot;
      renderAll(false);
    });
    api.onLog((line) => {
      if (typeof line !== 'string') return;
      state.log.push(line);
      if (state.log.length > MAX_LOG_LINES) state.log.splice(0, state.log.length - MAX_LOG_LINES);
      const tail = document.getElementById('log-tail');
      if (tail) tail.textContent = state.log.slice(-14).join('\n');
    });

    const [snapshot, info, hasPassword, vcam] = await Promise.all([
      api.getSnapshot().catch((error) => {
        toast(error && error.message ? error.message : String(error), 'error');
        return null;
      }),
      api.getAppInfo().catch(() => null),
      api.hasObsPassword().catch(() => false),
      api.getVcamState().catch(() => null),
    ]);
    state.info = info;
    state.hasPassword = Boolean(hasPassword);
    state.vcam = vcam;
    if (snapshot) {
      state.snapshot = snapshot;
      renderAll(true);
    } else {
      clear(els.view);
      els.view.append(h('p', { class: 'loading-note', text: 'The host is not responding yet. Try again from the app.' }));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void boot());
  } else {
    void boot();
  }
})();
