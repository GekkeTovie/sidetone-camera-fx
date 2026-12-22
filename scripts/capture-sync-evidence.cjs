/*
 * Real overlay evidence for audio/green-screen sync and custom presets.
 *
 * Run inside Electron:
 *   node_modules/electron/dist/electron.exe scripts/capture-sync-evidence.cjs
 *
 * Starts mock OBS, the real CameraHost and a real overlay BrowserWindow, binds
 * a sound id to a Custom Effect preset with the solid #00b140 chroma green, and
 * calls host.triggerSound (the same engine path used for sound.play). It reads
 * the canvas pixels at five points and measures when the green appears and
 * disappears for offset 0, +300 ms and -300 ms.
 */
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence');
const HOME_DIR = path.join(ROOT, '.tmp', 'sync-evidence-home');
const OVERLAY_DIR = path.join(ROOT, 'src', 'overlay');
const BACKDROP = '#101418';
const VIEW = { width: 1280, height: 720 };
const GREEN = [0, 177, 64, 255];

app.disableHardwareAcceleration();
app.setPath('userData', path.join(os.tmpdir(), 'sidetone-camera-fx-sync-evidence'));
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.log('[sync-evidence]', ...parts);

function isGreen(pixels) {
  return pixels.every((pixel) => pixel[0] === GREEN[0] && pixel[1] === GREEN[1] && pixel[2] === GREEN[2] && pixel[3] === 255);
}
function isClear(pixels) {
  return pixels.every((pixel) => pixel[3] === 0);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(HOME_DIR, { recursive: true, force: true });
  fs.mkdirSync(HOME_DIR, { recursive: true });

  const { startMockObs } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'mock-obs.mjs')).href);
  const { CameraHost } = require(path.join(ROOT, 'dist', 'host', 'host.js'));

  const presets = [
    {
      id: 'sync-green', name: 'Sync green', text: '', subtext: '', style: 'green', background: 'green',
      color: '#ffffff', accent: '#07130d', durationMs: 1400, offsetMs: 0,
    },
    {
      id: 'sync-late', name: 'Sync late', text: '', subtext: '', style: 'green', background: 'green',
      color: '#ffffff', accent: '#07130d', durationMs: 900, offsetMs: 300,
    },
    {
      id: 'sync-early', name: 'Sync early', text: '', subtext: '', style: 'green', background: 'green',
      color: '#ffffff', accent: '#07130d', durationMs: 1200, offsetMs: -300,
    },
  ];
  const mock = await startMockObs({ port: 0, virtualCam: false });
  const host = new CameraHost({ homeDir: HOME_DIR, overlayDir: OVERLAY_DIR, log: (line) => log(line), autoConnect: false });
  let overlayWin = null;
  let exitCode = 0;

  try {
    const started = await host.start();
    overlayWin = new BrowserWindow({
      width: VIEW.width,
      height: VIEW.height,
      useContentSize: true,
      show: false,
      focusable: false,
      skipTaskbar: true,
      backgroundColor: BACKDROP,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });
    overlayWin.setMenuBarVisibility(false);
    await overlayWin.loadURL(started.overlayUrl);
    overlayWin.setBounds({ x: -4000, y: -4000, width: VIEW.width, height: VIEW.height });
    overlayWin.showInactive();
    overlayWin.webContents.setBackgroundThrottling(false);

    await host.updateConfig({
      enabled: true,
      obs: { ...host.getConfig().obs, url: mock.url },
      presets,
      bindings: [
        { soundId: 'sound-green', actionId: 'custom', preset: 'sync-green' },
        { soundId: 'sound-late', actionId: 'custom', preset: 'sync-late' },
        { soundId: 'sound-early', actionId: 'custom', preset: 'sync-early' },
      ],
    });
    const readyStarted = Date.now();
    while (Date.now() - readyStarted < 20000) {
      const snap = host.snapshot();
      if (snap.obs.status === 'connected' && snap.obs.sceneReady && snap.overlay.ready && snap.overlay.clients > 0) break;
      await wait(25);
    }
    const snap = host.snapshot();
    if (snap.obs.status !== 'connected' || !snap.overlay.ready) {
      throw new Error('OBS or overlay did not become ready: ' + JSON.stringify({ obs: snap.obs.status, overlay: snap.overlay }));
    }
    await wait(300);

    const sample = async () => {
      const value = await overlayWin.webContents.executeJavaScript(`(() => {
        const c = document.getElementById('fxCanvas');
        const x = c.getContext('2d');
        const points = [[8, 8], [c.width - 9, 8], [8, c.height - 9], [c.width - 9, c.height - 9], [Math.floor(c.width / 2), Math.floor(c.height / 2)]];
        return { width: c.width, height: c.height, at: Date.now(), pixels: points.map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data)) };
      })()`);
      return value;
    };

    async function measure(soundId, label, durationMs, offsetMs, shotFile) {
      await host.panic();
      await wait(150);
      const baseline = await sample();
      if (!isClear(baseline.pixels)) throw new Error(`${label}: overlay is not clear before the trigger: ${JSON.stringify(baseline.pixels)}`);
      await wait(40);
      const triggerAt = Date.now();
      const result = await host.triggerSound(soundId);
      if (!result.accepted) throw new Error(`${label}: triggerSound rejected: ${result.message}`);
      const first = await sample();
      const firstDelay = first.at - triggerAt;
      let greenFirstAt = null;
      let clearAgainAt = null;
      let frameDuring = null;
      const samples = [{ t: first.at - triggerAt, green: isGreen(first.pixels), pixels: first.pixels }];
      const deadline = Date.now() + durationMs + Math.abs(offsetMs) + 1500;
      while (Date.now() < deadline) {
        const value = await sample();
        const t = value.at - triggerAt;
        const green = isGreen(value.pixels);
        const clear = isClear(value.pixels);
        if (green && greenFirstAt === null) {
          greenFirstAt = t;
          frameDuring = value;
        }
        if (greenFirstAt !== null && clear) {
          clearAgainAt = t;
          samples.push({ t, green: false, clear: true, pixels: value.pixels });
          break;
        }
        if (samples.length < 14 || (green && samples.length % 5 === 0)) samples.push({ t, green, clear, pixels: value.pixels });
        await wait(25);
      }
      await host.panic();
      await wait(120);
      if (greenFirstAt === null || clearAgainAt === null) throw new Error(`${label}: did not observe green then clear (${greenFirstAt}, ${clearAgainAt})`);
      let shot = null;
      if (shotFile) {
        const img = await overlayWin.webContents.capturePage();
        fs.writeFileSync(path.join(OUT, shotFile), img.toPNG());
        shot = { file: shotFile, width: img.getSize().width, height: img.getSize().height, bytes: img.toPNG().length };
        log('saved', shotFile, shot.bytes + ' bytes');
      }
      return {
        label,
        soundId,
        preset: soundId.replace('sound-', 'sync-'),
        durationMs,
        offsetMs,
        triggerAt,
        resultMessage: result.message,
        baselineClear: isClear(baseline.pixels),
        firstSampleDelayMs: firstDelay,
        firstGreenAtMs: greenFirstAt,
        clearAgainAtMs: clearAgainAt,
        visibleGreenWindowMs: clearAgainAt - greenFirstAt,
        expectedVisibleWindowMs: durationMs - Math.max(0, -offsetMs),
        frameDuring,
        samples,
        shot,
      };
    }

    const green = await measure('sound-green', 'Exact chroma green at offset 0', 1400, 0, 'custom-green-frame.png');
    if (!isGreen(green.frameDuring.pixels)) throw new Error('green frame pixels are not exact #00b140: ' + JSON.stringify(green.frameDuring.pixels));

    const late = await measure('sound-late', 'Positive offset 300 ms delays the visual', 900, 300, null);
    if (late.firstGreenAtMs < 260) throw new Error(`positive offset did not delay the visual: first green at ${late.firstGreenAtMs} ms`);

    const early = await measure('sound-early', 'Negative offset 300 ms lets it hit sooner', 1200, -300, null);
    if (!(early.visibleGreenWindowMs >= 650 && early.visibleGreenWindowMs <= 1080)) {
      throw new Error(`negative offset did not shorten the visible window as expected: ${early.visibleGreenWindowMs} ms`);
    }

    const evidence = {
      enginePath: 'soundId -> binding (Custom Effect + preset) -> CameraHost.triggerSound -> overlay canvas',
      chromaGreen: '#00b140',
      expectedRgba: GREEN,
      view: VIEW,
      measured: { green, late, early },
      checks: {
        exactGreenFivePoints: isGreen(green.frameDuring.pixels),
        baselineTransparentBeforeTrigger: green.baselineClear,
        lateDelayedAtLeast260ms: late.firstGreenAtMs >= 260,
        lateGreenAppeared: late.firstGreenAtMs !== null,
        earlyVisibleWindowShorterThanDuration: early.visibleGreenWindowMs < 1080,
        earlyEndedNearDurationMinusAdvance: Math.abs(early.visibleGreenWindowMs - 900) <= 180,
        greenClearedAfterDuration: green.clearAgainAtMs >= 1300,
      },
    };
    fs.writeFileSync(path.join(OUT, '_custom-sync-evidence.json'), JSON.stringify(evidence, null, 2));
    log('measured', JSON.stringify({
      green: { firstGreenAtMs: green.firstGreenAtMs, clearAgainAtMs: green.clearAgainAtMs, pixels: green.frameDuring.pixels },
      late: { firstGreenAtMs: late.firstGreenAtMs, clearAgainAtMs: late.clearAgainAtMs },
      early: { firstGreenAtMs: early.firstGreenAtMs, clearAgainAtMs: early.clearAgainAtMs, visibleGreenWindowMs: early.visibleGreenWindowMs },
    }));
    log('sync evidence complete');
  } catch (error) {
    console.error('[sync-evidence] FAILED:', error && error.stack ? error.stack : error);
    exitCode = 1;
  } finally {
    try { if (overlayWin && !overlayWin.isDestroyed()) overlayWin.destroy(); } catch (_error) {}
    try { await host.stop(); } catch (_error) {}
    try { await mock.close(); } catch (_error) {}
    fs.rmSync(HOME_DIR, { recursive: true, force: true });
  }
  app.exit(exitCode);
}

app.whenReady().then(main).catch((error) => {
  console.error('[sync-evidence] startup failed:', error && error.stack ? error.stack : error);
  app.exit(1);
});
