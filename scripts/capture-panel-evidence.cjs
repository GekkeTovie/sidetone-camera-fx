/*
 * Captures the real Camera FX panel.html (release panel) step by step.
 * Run inside Electron:
 *   node_modules/electron/dist/electron.exe scripts/capture-panel-evidence.cjs
 *
 * A mock host state is injected with the panel's own test event; clicks and
 * form inputs are real DOM events inside the sandboxed page. Messages the panel
 * sends are recorded through its top-level fallback event for evidence.
 */
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence');
app.disableHardwareAcceleration();
app.setPath('userData', path.join(os.tmpdir(), 'cxf-panel-capture'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();

function mockState(presets) {
  return {
    version: '0.6.0',
    status: {
      state: 'ready',
      code: 'OK',
      recoverable: true,
      message: 'Connected to OBS and the overlay. Camera FX is ready.',
      detail: {
        obs: { status: 'connected', obsVersion: '31.1.2' },
        overlay: { ready: true, clients: 1, url: 'http://127.0.0.1:47880/overlay.html?token=demo-token' },
        latencyMs: 42,
        permissions: { obs: true, 'local-overlay': true },
      },
    },
    overlayUrl: 'http://127.0.0.1:47880/overlay.html?token=demo-token',
    hasPassword: false,
    testAction: 'element-of-surprise',
    vcam: {
      supported: true,
      installed: false,
      complete: false,
      dll64: null,
      dll32: null,
      dll64Exists: false,
      dll32Exists: false,
      directShow64: false,
      directShow32: false,
      target: '',
      admin: false,
    },
    settings: {
      obsUrl: 'ws://127.0.0.1:4455',
      obsScene: 'SideTone Camera FX',
      cameraSource: 'Webcam',
      overlayInputName: 'SideTone Camera FX Overlay',
      overlayWidth: 1280,
      overlayHeight: 720,
      overlayPort: 0,
      testAction: 'element-of-surprise',
      flashbangEnabled: false,
      flashMaxOpacity: 0.65,
      flashPulses: 2,
      flashCooldownMs: 1200,
      maxDurationMs: 15000,
      overlayOffsetMs: 0,
      cleanPlateFile: 'clean-plate.jpg',
      autoStartVirtualCam: false,
      bossName: 'STREAM BOSS',
    },
    presets,
    activity: [
      { at: now - 9000, source: 'deck', soundName: 'Green Screen Horn', soundId: 'sound-green', actionId: 'custom', result: 'started', message: 'Custom Effect started.', latencyMs: 42 },
      { at: now - 7000, source: 'ui', actionId: 'element-of-surprise', result: 'test', message: 'ELEMENT OF SURPRISE started.', latencyMs: 38 },
      { at: now - 4000, source: 'hotkey', soundName: 'Drum Hit', soundId: 'sound-drum', actionId: 'za-warudo', result: 'started', message: 'ZA WARUDO (Time Stop) started.', latencyMs: 51 },
    ],
  };
}

const SIGNAL = (state) => `window.dispatchEvent(new CustomEvent('camera-fx-panel-test-state', { detail: ${JSON.stringify(state)} }));`;

app.whenReady().then(async () => {
  let win;
  try {
    fs.mkdirSync(OUT, { recursive: true });
    win = new BrowserWindow({
      width: 1280,
      height: 720,
      useContentSize: true,
      show: false,
      backgroundColor: '#070b0a',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });
    win.webContents.on('console-message', (_e, level, message) => console.log('[panel console]', level, message));
    win.setBounds({ x: -4000, y: -4000, width: 1280, height: 720 });
    await win.loadFile(path.join(ROOT, 'panel.html'));
    win.showInactive();
    await wait(300);
    await win.webContents.executeJavaScript(`
      window.__cxfMessages = [];
      window.addEventListener('camera-fx-panel-message', (event) => {
        if (event && event.detail) window.__cxfMessages.push(event.detail);
      });
    `);
    await win.webContents.executeJavaScript(SIGNAL(mockState([])));
    await wait(500);

    const steps = [];
    async function shot(file, note) {
      const img = await win.webContents.capturePage();
      const png = img.toPNG();
      fs.writeFileSync(path.join(OUT, file), png);
      const size = img.getSize();
      steps.push({ file, note, width: size.width, height: size.height, bytes: png.length });
      console.log('saved', file, size.width + 'x' + size.height, png.length);
    }
    async function clickTab(tab) {
      await win.webContents.executeJavaScript(`document.querySelector('.tab[data-tab="${tab}"]').click(); true`);
      await wait(350);
    }

    await clickTab('start');
    await shot('panel-01-start.png', 'Start: live status, one next step, route checklist, overlay URL');

    await clickTab('effects');
    await win.webContents.executeJavaScript(`document.querySelector('.action-card[data-action-id="za-warudo"]').click(); true`);
    await wait(300);
    await shot('panel-02-effects.png', 'Effects gallery: search, filters, thumbnails and animated detail preview');

    await clickTab('presets');
    await wait(200);
    await shot('panel-03-presets-edit.png', 'My effects: editor with live preview and example preset');
    // User types their own effect and saves it.
    await win.webContents.executeJavaScript(`(() => {
      const set = (id, value) => { const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('preset-name', 'Party pop');
      set('preset-text', 'PARTY TIME');
      set('preset-subtext', 'Made in the panel');
      set('preset-style', 'green');
      document.getElementById('preset-style').dispatchEvent(new Event('change', { bubbles: true }));
      set('preset-duration', '1800');
      set('preset-offset', '-150');
      document.getElementById('btn-preset-save').click();
      return true;
    })()`);
    await wait(250);
    const sent = await win.webContents.executeJavaScript('window.__cxfMessages.slice()');
    const saveMessage = sent.find((message) => message && message.type === 'savePreset');
    if (!saveMessage) throw new Error('savePreset message was not sent by the panel');
    const saved = {
      id: 'party-pop',
      name: 'Party pop',
      text: 'PARTY TIME',
      subtext: 'Made in the panel',
      style: 'green',
      background: 'green',
      color: '#fff3d6',
      accent: '#f2a43a',
      durationMs: 1800,
      offsetMs: -150,
    };
    await win.webContents.executeJavaScript(SIGNAL(mockState([saved])));
    await wait(350);
    await shot('panel-03-presets-saved.png', 'My effects: user-made Party pop saved with exact code and green layout');
    await win.webContents.executeJavaScript(`document.getElementById('btn-preset-test').click(); true`);
    await wait(200);
    const sentAfterTest = await win.webContents.executeJavaScript('window.__cxfMessages.slice()');
    const testMessage = sentAfterTest.find((message) => message && message.type === 'testPreset');
    if (!testMessage) throw new Error('testPreset message was not sent by the panel');
    await win.webContents.executeJavaScript(SIGNAL(mockState([saved])));
    await wait(200);

    await clickTab('sync');
    await win.webContents.executeJavaScript(`(() => {
      const range = document.getElementById('sync-offset');
      range.value = '-300';
      range.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await wait(350);
    await shot('panel-04-sync.png', 'Sound sync: timing diagram, chroma #00b140 explanation and recent sounds with Test');

    await clickTab('vcam');
    await shot('panel-05-vcam.png', 'Virtual camera: status and install/remove in one place');

    await clickTab('advanced');
    await win.webContents.executeJavaScript(`(() => {
      const details = document.getElementById('details-password');
      if (details) details.open = true;
      return true;
    })()`);
    await wait(250);
    await shot('panel-06-advanced.png', 'Advanced: collapsed connection details, OBS password, flash safety warning');

    await clickTab('activity');
    await shot('panel-07-activity.png', 'Activity: latest events in plain language');

    await win.setContentSize(560, 900);
    await clickTab('start');
    await wait(300);
    await shot('panel-08-narrow.png', 'Narrow window: Start route stays readable at 560 px');
    await clickTab('presets');
    await wait(250);
    await shot('panel-09-narrow-presets.png', 'Narrow window: preset editor stacks cleanly');

    const evidence = {
      panel: 'panel.html',
      version: '0.6.0',
      steps,
      panelMessages: { savePreset: saveMessage, testPreset: testMessage },
      savedPreset: saved,
    };
    fs.writeFileSync(path.join(OUT, '_panel-capture.json'), JSON.stringify(evidence, null, 2));
    console.log('panel evidence complete:', steps.length, 'screenshots; savePreset/testPreset sent');
    app.exit(0);
  } catch (error) {
    console.error('panel capture failed:', error && error.stack ? error.stack : error);
    app.exit(1);
  }
});
