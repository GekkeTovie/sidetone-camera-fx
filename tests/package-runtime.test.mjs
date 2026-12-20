// Packaged release proof: loads the ACTUAL release zip, extracts it to a temp
// directory, imports its bundled main.mjs as ESM in plain Node (no dist/, no
// node_modules next to the package) and drives it like a SideTone shell would:
// mock shell context + mock OBS + real overlay WebSocket client.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { WebSocket } from 'ws';
import { startMockObs } from '../scripts/mock-obs.mjs';

const packageManifest = JSON.parse(fs.readFileSync('sidetone-extension.json', 'utf8'));
const ZIP_PATH = path.resolve('release', `${packageManifest.id}-${packageManifest.version}.zip`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 4000, label = 'condition', intervalMs = 15) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('request timeout')));
  });
}

function createMockShell({ dir, dataDir, settings, perSound, secrets = {}, permissions = {} }) {
  let settingsValue = { ...settings };
  let perSoundValue = { ...perSound };
  const secretsValue = { ...secrets };
  const soundHandlers = new Set();
  const perSoundListeners = new Set();
  const disableHandlers = new Set();
  const statuses = [];
  const logs = [];
  let granted = { obs: permissions.obs !== false, 'local-overlay': permissions['local-overlay'] !== false };

  const storage = {
    dataDir,
    async getSettings() {
      return { ...settingsValue };
    },
    async setSettings(next) {
      settingsValue = { ...(next ?? {}) };
    },
    async getPerSound() {
      return structuredClone(perSoundValue);
    },
    async setPerSound(soundId, choice) {
      const next = { ...perSoundValue };
      if (choice) next[soundId] = structuredClone(choice);
      else delete next[soundId];
      perSoundValue = next;
      for (const listener of perSoundListeners) listener(structuredClone(perSoundValue));
    },
    onPerSoundChanged(listener) {
      perSoundListeners.add(listener);
      return () => perSoundListeners.delete(listener);
    },
    getSecret(key) {
      return secretsValue[key] ?? null;
    },
    setSecret(key, value) {
      if (value) secretsValue[key] = value;
      else delete secretsValue[key];
    },
  };

  const context = {
    extension: { id: 'sidetone-camera-fx', version: packageManifest.version, dir, dataDir },
    shell: { version: 'package-runtime-test', platform: process.platform, userDataDir: dataDir },
    events: {
      on(event, handler) {
        if (event !== 'sound.play') return () => {};
        soundHandlers.add(handler);
        return () => soundHandlers.delete(handler);
      },
    },
    storage,
    permissions: {
      has(name) {
        return granted[name] === true;
      },
    },
    reportStatus(status) {
      statuses.push(structuredClone(status));
    },
    log(entry) {
      logs.push(structuredClone(entry));
    },
    lifecycle: {
      onDisable(handler) {
        disableHandlers.add(handler);
        return () => disableHandlers.delete(handler);
      },
    },
  };

  return {
    context,
    storage,
    statuses,
    logs,
    emitSoundPlay(payload) {
      const event = {
        type: 'sound.play',
        soundId: payload.soundId,
        name: payload.name ?? 'Test sound',
        tags: payload.tags ?? [],
        volume: payload.volume ?? 0.8,
        source: payload.source ?? 'deck',
        timestamp: payload.timestamp ?? Date.now(),
      };
      for (const handler of [...soundHandlers]) handler(event);
    },
    setPermission(name, value) {
      granted = { ...granted, [name]: value === true };
    },
    soundHandlerCount() {
      return soundHandlers.size;
    },
    perSoundListeners() {
      return perSoundListeners.size;
    },
  };
}

async function connectOverlay(overlayUrl) {
  const url = new URL(overlayUrl);
  const wsUrl = `ws://127.0.0.1:${url.port}/ws?role=overlay&token=${encodeURIComponent(url.searchParams.get('token') ?? '')}`;
  const ws = new WebSocket(wsUrl);
  const messages = [];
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
    if (message.type === 'cue') send({ type: 'prepared', id: message.id });
    if (message.type === 'start') send({ type: 'started', id: message.id });
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  send({ type: 'hello', role: 'overlay', version: 1 });
  send({ type: 'ready' });
  await waitFor(() => messages.some((entry) => entry.type === 'assets'), 2000, 'overlay assets');
  return {
    ws,
    messages,
    cues: () => messages.filter((entry) => entry.type === 'cue'),
    close: () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
}

const zipExists = fs.existsSync(ZIP_PATH);

test(
  'packaged release: install from zip, sound.play, test trigger, errors and toggle off',
  { skip: zipExists ? false : `package zip not found at ${ZIP_PATH}; run npm run package:release first` },
  async (t) => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-pkg-'));
    const extractDir = path.join(root, 'sidetone-camera-fx');
    const dataDir = path.join(root, 'data');
    const refusedDataDir = path.join(root, 'data-refused');
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(refusedDataDir, { recursive: true });
    fs.mkdirSync(extractDir, { recursive: true });
    new AdmZip(ZIP_PATH).extractAllTo(extractDir, true);

    // The package has its own overlay folder and manifest at the zip root.
    assert.equal(fs.existsSync(path.join(extractDir, 'sidetone-extension.json')), true, 'manifest at zip root');
    assert.equal(fs.existsSync(path.join(extractDir, 'main.mjs')), true, 'main.mjs at zip root');
    assert.equal(fs.existsSync(path.join(extractDir, 'icon.png')), true, 'icon.png at zip root');
    assert.equal(fs.existsSync(path.join(extractDir, 'overlay', 'overlay.html')), true, 'overlay assets in package');

    const mod = await import(`${pathToFileURL(path.join(extractDir, 'main.mjs')).href}?t=${Date.now()}`);
    assert.equal(typeof mod.activate, 'function', 'main.mjs exports activate()');
    assert.equal(typeof mod.default?.activate, 'function', 'main.mjs default export exposes activate()');

    const mock = await startMockObs({
      password: 'package-test-password',
      inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
      scenes: ['Main'],
    });
    let overlay = null;
    let activation = null;
    let refusedActivation = null;
    t.after(async () => {
      try {
        overlay?.close();
      } catch {
        /* ignore */
      }
      try {
        if (activation) await activation.deactivate();
      } catch {
        /* ignore */
      }
      try {
        if (refusedActivation) await refusedActivation.deactivate();
      } catch {
        /* ignore */
      }
      try {
        await mock.close();
      } catch {
        /* ignore */
      }
      await fsp.rm(root, { recursive: true, force: true });
    });

    const shell = createMockShell({
      dir: extractDir,
      dataDir,
      permissions: { obs: true, 'local-overlay': true },
      settings: { obsUrl: mock.url, flashbangEnabled: true },
      secrets: { obsPassword: 'package-test-password' },
      perSound: {
        soundA: { actionId: 'flashbang', options: { flashOpacity: 0.4, flashPulses: 1, durationMs: 500 } },
        soundB: {
          actionId: 'censored',
          options: { 'censoredBox.x': 0.1, 'censoredBox.y': 0.2, 'censoredBox.w': 0.3, 'censoredBox.h': 0.4 },
        },
      },
    });

    activation = await mod.activate(shell.context);
    assert.equal(typeof activation.deactivate, 'function');
    assert.equal(typeof activation.getStatus, 'function');
    assert.equal(typeof activation.getLog, 'function');
    assert.equal(typeof activation.testTrigger, 'function');

    const ready = await waitFor(
      () => {
        const status = activation.getStatus();
        return status.state === 'ready' && status.detail?.overlay?.url ? status : null;
      },
      6000,
      'packaged extension ready with overlay URL',
    );
    assert.equal(ready.code, 'OK');
    assert.equal(ready.detail.obs?.status, 'connected');
    const overlayUrl = ready.detail.overlay.url;
    assert.match(overlayUrl, /^http:\/\/127\.0\.0\.1:\d+\/overlay\.html\?token=/);

    // The overlay page is served by the packaged overlay assets; token is enforced.
    const page = await httpGet(overlayUrl);
    assert.equal(page.status, 200);
    assert.match(page.body, /fxCanvas/);
    const denied = await httpGet(overlayUrl.replace(/token=[^&]+/, 'token=wrong-token'));
    assert.equal(denied.status, 403);

    overlay = await connectOverlay(overlayUrl);
    await waitFor(() => activation.getStatus().detail?.overlay?.ready === true, 2500, 'overlay marked ready');

    // 1. sound.play with per-sound flashbang options (clamped <= 0.65).
    shell.emitSoundPlay({ soundId: 'soundA', name: 'Flashbang', tags: ['meme'], volume: 0.8, source: 'deck' });
    const flashCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'flashbang'), 3000, 'flashbang cue');
    assert.equal(flashCue.params.flashMaxOpacity, 0.4);
    assert.ok(flashCue.params.flashMaxOpacity <= 0.65, 'flash opacity never exceeds 65%');
    assert.equal(flashCue.params.flashPulses, 1);
    assert.equal(flashCue.durationMs, 500);
    const startedLog = await waitFor(
      () => shell.logs.find((entry) => entry.soundId === 'soundA' && typeof entry.latencyMs === 'number'),
      3000,
      'flash latency log',
    );
    assert.ok(startedLog.latencyMs >= 0, 'latency measured from trigger to visible');
    assert.equal(startedLog.actionId, 'flashbang');
    assert.equal(activation.getStatus().detail.latencyMs, startedLog.latencyMs);
    await wait(650);

    // 2. sound.play with flat censoredBox fields from the panel schema -> nested box in the cue.
    shell.emitSoundPlay({ soundId: 'soundB', name: 'Censored', source: 'hotkey' });
    const censoredCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'censored'), 3000, 'censored cue');
    assert.deepEqual(censoredCue.params.censoredBox, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    await wait(1900);

    // 3. Test button uses the same path: by sound id and by forced action id.
    const cueCountBefore = overlay.cues().length;
    const bySound = await activation.testTrigger({ soundId: 'soundA' });
    assert.equal(bySound.accepted, true);
    await waitFor(() => overlay.cues().length === cueCountBefore + 1, 2500, 'test trigger by soundId cue');
    assert.equal(overlay.cues().at(-1).actionId, 'flashbang');
    await wait(600);
    const byAction = await activation.testTrigger({ actionId: 'element-of-surprise' });
    assert.equal(byAction.accepted, true);
    await waitFor(() => overlay.cues().at(-1)?.actionId === 'element-of-surprise', 2500, 'test trigger by actionId cue');
    const testEntry = shell.logs.find((entry) => entry.result === 'test');
    assert.ok(testEntry, 'test trigger is logged as test');
    await wait(1600);

    // 4. A sound without a per-sound choice does nothing.
    const beforeUnmapped = overlay.cues().length;
    shell.emitSoundPlay({ soundId: 'soundZ', name: 'Unmapped', source: 'ui' });
    await wait(250);
    assert.equal(overlay.cues().length, beforeUnmapped, 'unmapped sound must not cue the overlay');

    // 5. Toggle off: sockets closed, server stopped, events ignored, no OBS traffic.
    const wsClosed = new Promise((resolve) => overlay.ws.once('close', () => resolve(true)));
    const obsRequestsBeforeOff = mock.requests.length;
    await activation.deactivate();
    await Promise.race([wsClosed, wait(2000).then(() => assert.fail('overlay WebSocket did not close on deactivate'))]);
    overlay = null;
    const offStatus = activation.getStatus();
    assert.equal(offStatus.state, 'off');
    await assert.rejects(() => httpGet(overlayUrl), (error) => {
      assert.ok(['ECONNREFUSED', 'ECONNRESET'].includes(error.code) || /connect|refused/i.test(error.message));
      return true;
    });
    assert.equal(shell.soundHandlerCount(), 0, 'sound.play listener removed on deactivate');
    shell.emitSoundPlay({ soundId: 'soundA', source: 'deck' });
    await wait(200);
    assert.equal(mock.requests.length, obsRequestsBeforeOff, 'no OBS requests after deactivate');

    // 6. Refused local-overlay permission: needs_setup, no overlay URL, no OBS connection.
    const obsRequestsBeforeRefused = mock.requests.length;
    const refusedShell = createMockShell({
      dir: extractDir,
      dataDir: refusedDataDir,
      permissions: { obs: true, 'local-overlay': false },
      settings: { obsUrl: mock.url, flashbangEnabled: true },
      secrets: { obsPassword: 'package-test-password' },
      perSound: { soundA: { actionId: 'flashbang' } },
    });
    refusedActivation = await mod.activate(refusedShell.context);
    const refusedStatus = refusedActivation.getStatus();
    assert.equal(refusedStatus.state, 'needs_setup');
    assert.equal(refusedStatus.code, 'PERMISSION_DENIED');
    assert.equal(refusedStatus.detail?.overlay?.url ?? '', '', 'refused overlay permission opens no overlay URL');
    assert.notEqual(refusedStatus.detail?.overlay?.ready, true, 'refused overlay permission leaves the overlay not ready');
    refusedShell.emitSoundPlay({ soundId: 'soundA', source: 'deck' });
    await wait(200);
    assert.equal(mock.requests.length, obsRequestsBeforeRefused, 'refused extension makes no OBS requests');
    assert.equal((refusedShell.logs ?? []).length, 0, 'refused extension does not handle sound.play events');
  },
);
