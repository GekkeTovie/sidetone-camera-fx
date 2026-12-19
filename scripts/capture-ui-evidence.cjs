#!/usr/bin/env node
/*
 * Captures the extension panel (Electron render, preview mode) and the
 * companion UI from the real Electron app (mock OBS on a fixed local port,
 * remote debugging + CDP screenshot). Writes PNGs to docs/evidence/.
 *
 * Run from the repo root: node scripts/capture-ui-evidence.cjs
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { WebSocket } = require('ws');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function log(...parts) {
  console.log('[ui-evidence]', ...parts);
}

async function httpJson(url) {
  const response = await fetch(url);
  return response.json();
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => ws.close() };
}

async function capturePanel() {
  const script = path.join(ROOT, 'scripts', 'capture-panel-evidence.cjs');
  return new Promise((resolve) => {
    const child = spawn(ELECTRON, [script], { cwd: ROOT, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  });
}

function writeCompanionConfig(dataDir, obsUrl) {
  fs.mkdirSync(dataDir, { recursive: true });
  const config = {
    version: 1,
    enabled: true,
    obs: {
      url: obsUrl,
      scene: 'SideTone Camera FX',
      cameraSource: '',
      overlayInputName: 'SideTone Camera FX Overlay',
      overlayWidth: 1280,
      overlayHeight: 720,
    },
    bindings: [
      { soundId: 'snd-flash', actionId: 'flashbang' },
      { soundId: 'snd-naruto', actionId: 'naruto-disappear' },
      { soundId: 'snd-boss', actionId: 'boss-intro' },
    ],
    actionSettings: { flashbang: { enabled: false } },
    flash: { maxOpacity: 0.65, pulses: 2, cooldownMs: 1200 },
    maxDurationMs: 15000,
    overlayOffsetMs: 0,
    cleanPlateFile: '',
    autoStartVirtualCam: false,
    bossName: 'STREAM BOSS',
  };
  fs.writeFileSync(path.join(dataDir, 'camera-effects.json'), JSON.stringify(config, null, 2));
  const library = {
    sounds: [
      { id: 'snd-flash', name: 'Flashbang', emoji: '💥' },
      { id: 'snd-naruto', name: 'Naruto Poof', emoji: '💨' },
      { id: 'snd-boss', name: 'Boss Music', emoji: '👑' },
      { id: 'snd-plain', name: 'Air Horn', emoji: '📣' },
    ],
  };
  const deck = {
    pages: [{ name: 'Main', keys: ['snd-flash', 'snd-naruto', 'snd-boss', 'snd-plain'] }],
    folders: [],
    page: 0,
    side: ['snd-plain'],
    encoders: [],
  };
  fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify(library, null, 2));
  fs.writeFileSync(path.join(dataDir, 'deck.json'), JSON.stringify(deck, null, 2));
}

async function captureCompanion() {
  const { startMockObs } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'mock-obs.mjs')).href);
  const mock = await startMockObs({
    port: 0,
    inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
    scenes: ['Main'],
  });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cxf-ui-userdata-'));
  writeCompanionConfig(userData, mock.url);
  const debugPort = 9333;
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'cxf-ui-appdata-'));
  log('starting real companion app; mock OBS at', mock.url);
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${debugPort}`, '--remote-allow-origins=*'], {
    cwd: ROOT,
    env: { ...process.env, SIDETONE_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => (appLog += d.toString()));
  child.stderr.on('data', (d) => (appLog += d.toString()));
  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i += 1) {
      await wait(500);
      try {
        const list = await httpJson(`http://127.0.0.1:${debugPort}/json`);
        target = list.find((t) => t.type === 'page' && t.url && t.url.includes('index.html'));
      } catch {
        /* not up yet */
      }
    }
    if (!target) throw new Error('no CDP page target; app log: ' + appLog.slice(-800));
    const client = await cdp(target.webSocketDebuggerUrl);
    await client.send('Page.enable');
    await wait(2500);
    const shot = async (name) => {
      const res = await client.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(res.data, 'base64');
      fs.writeFileSync(path.join(OUT, name), buf);
      log('saved', name, buf.length + ' bytes');
      return buf.length;
    };
    await shot('ui-companion.png');
    // Actions tab
    await client.send('Runtime.evaluate', {
      expression: "document.querySelector('[data-tab=\"actions\"]')?.click(); void 0;",
    });
    await wait(900);
    await shot('ui-companion-actions.png');
    // Bindings tab
    await client.send('Runtime.evaluate', {
      expression: "document.querySelector('[data-tab=\"bindings\"]')?.click(); void 0;",
    });
    await wait(900);
    await shot('ui-companion-bindings.png');
    client.close();
    return { method: 'real Electron app via remote debugging (CDP), mock OBS, temp SIDETONE_USER_DATA' };
  } finally {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
    await wait(400);
    try {
      await mock.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const result = { files: [], panel: null, companion: null };
  result.panel = await capturePanel();
  log('panel capture ok:', result.panel);
  try {
    result.companion = await captureCompanion();
    log('companion capture ok');
  } catch (error) {
    log('companion capture FAILED:', error && error.message ? error.message : error);
    result.companion = { error: String(error && error.message ? error.message : error) };
  }
  for (const name of ['ui-panel.png', 'ui-panel-narrow.png', 'ui-companion.png', 'ui-companion-actions.png', 'ui-companion-bindings.png']) {
    const file = path.join(OUT, name);
    if (!fs.existsSync(file)) continue;
    const bytes = fs.statSync(file).size;
    result.files.push({ file: name, bytes });
  }
  fs.writeFileSync(path.join(OUT, '_ui-capture.json'), JSON.stringify(result, null, 2) + '\n');
  log('done:', JSON.stringify(result.files));
  process.exit(result.panel && result.companion && !result.companion.error ? 0 : 1);
}

main().catch((error) => {
  console.error('[ui-evidence] failed:', error && error.stack ? error.stack : error);
  process.exit(1);
});
