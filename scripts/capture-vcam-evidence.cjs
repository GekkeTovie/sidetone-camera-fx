/*
 * Real Windows evidence for the bundled virtual camera:
 * starts the real CameraHost, starts DirectVirtualCam (writer + hidden camera
 * capture page), plays a real Camera FX action and captures frames from the
 * DirectShow device "OBS Virtual Camera" with ffmpeg.
 *
 * Run from the repo root:
 *   CFX_FFMPEG=<path to ffmpeg.exe> node_modules/electron/dist/electron.exe scripts/capture-vcam-evidence.cjs
 */
'use strict';

const { app } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'evidence');
const HOME_DIR = path.join(ROOT, '.tmp', 'vcam-evidence-home');
const FFMPEG = process.env.CFX_FFMPEG || 'ffmpeg';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.disableHardwareAcceleration();
app.setPath('userData', path.join(os.tmpdir(), 'sidetone-camera-fx-vcam-evidence'));
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

function log(...parts) {
  console.log('[vcam-evidence]', ...parts);
}

function captureFfmpeg(outPath) {
  return new Promise((resolve, reject) => {
    execFile(
      FFMPEG,
      ['-hide_banner', '-y', '-f', 'dshow', '-i', 'video=OBS Virtual Camera', '-frames:v', '1', '-update', '1', '-pix_fmt', 'rgb24', outPath],
      { timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`ffmpeg failed for ${path.basename(outPath)}: ${error.message}\n${stderr || stdout}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.rmSync(HOME_DIR, { recursive: true, force: true });
  fs.mkdirSync(HOME_DIR, { recursive: true });

  const { CameraHost } = require(path.join(ROOT, 'dist', 'host', 'host.js'));
  const { DirectVirtualCam } = require(path.join(ROOT, 'dist', 'vcam', 'output.js'));

  const host = new CameraHost({
    homeDir: HOME_DIR,
    overlayDir: path.join(ROOT, 'src', 'overlay'),
    log: (line) => log(line),
    autoConnect: false,
  });
  const started = await host.start();
  log('overlay URL', started.overlayUrl);
  await host.updateConfig({ enabled: true, obs: { ...host.getConfig().obs, url: 'ws://127.0.0.1:1' } });

  const direct = new DirectVirtualCam({
    rootDir: ROOT,
    sourceHtmlPath: path.join(ROOT, 'src', 'vcam', 'vcam-source.html'),
    preloadPath: path.join(ROOT, 'dist', 'vcam-preload.js'),
    overlayUrl: started.overlayUrl,
    width: 1280,
    height: 720,
    fps: 15,
    log: (line) => log(line),
    onStopped: (error) => log('direct stopped', error || ''),
  });

  let exitCode = 0;
  try {
    await direct.start();
    host.setDirectOutput(true);
    log('DirectVirtualCam started, frames=', direct.frameCount);
    await wait(500);
    log('frames after warmup=', direct.frameCount);

    const livePath = path.join(EVIDENCE_DIR, 'vcam-live-camera.png');
    await captureFfmpeg(livePath);
    log('saved', path.basename(livePath), fs.statSync(livePath).size, 'bytes');

    const framesBeforeAction = direct.frameCount;
    const result = await host.playAction('boss-intro', { withSound: false });
    log('playAction boss-intro:', JSON.stringify(result));
    if (!result.accepted) throw new Error(`playAction rejected: ${result.message}`);
    await wait(900);
    const effectPath = path.join(EVIDENCE_DIR, 'vcam-boss-intro-effect.png');
    await captureFfmpeg(effectPath);
    log('saved', path.basename(effectPath), fs.statSync(effectPath).size, 'bytes');
    log('frames written during action=', direct.frameCount - framesBeforeAction);
    log('frames total=', direct.frameCount);

    await host.panic();
    await wait(300);
    await direct.stop();
    host.setDirectOutput(false);
    log('DirectVirtualCam stopped cleanly');
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'vcam-capture.json'),
      JSON.stringify(
        {
          device: 'OBS Virtual Camera',
          width: 1280,
          height: 720,
          fps: 15,
          framesTotal: direct.frameCount,
          framesDuringAction: direct.frameCount - framesBeforeAction,
          action: 'boss-intro',
          files: [path.basename(livePath), path.basename(effectPath)],
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error('[vcam-evidence] FAILED:', error && error.stack ? error.stack : error);
    exitCode = 1;
  } finally {
    try {
      if (direct.isActive) await direct.stop();
    } catch (_err) {}
    try {
      await host.stop();
    } catch (_err) {}
    fs.rmSync(HOME_DIR, { recursive: true, force: true });
  }
  app.exit(exitCode);
}

app.whenReady().then(main).catch((error) => {
  console.error('[vcam-evidence] startup failed:', error && error.stack ? error.stack : error);
  app.exit(1);
});
