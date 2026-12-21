#!/usr/bin/env node
/**
 * Loads the default release zip through the REAL upstream host code
 * Dolfijn004/Sidetone extensions-infrastructure at ff890bc (v1.2.0):
 * electron/extensions.ts, electron/extensions-host.ts,
 * electron/extensions-package.ts, electron/extensions-secrets.ts and
 * src/shared/extensions.ts. There is NO panel field in that host.
 *
 * Run:
 *   node scripts/sidetone-upstream-host-test.mjs
 * Env:
 *   SIDETONE_DIR=<Sidetone checkout> (default ../Sidetone)
 *   SIDETONE_UPSTREAM_REF=upstream/extensions-infrastructure (default)
 */
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { build } from 'esbuild';
import { WebSocket } from 'ws';
import { startMockObs } from './mock-obs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIDETONE_DIR = path.resolve(process.env.SIDETONE_DIR || path.join(ROOT, '..', 'Sidetone'));
const UPSTREAM_REF = process.env.SIDETONE_UPSTREAM_REF || 'upstream/extensions-infrastructure';
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidetone-extension.json'), 'utf8'));
const RELEASE_ZIP = path.join(ROOT, 'release', `${MANIFEST.id}-${MANIFEST.version}.zip`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

async function waitFor(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry */
    }
    await wait(40);
  }
  return null;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function connectFakeOverlay(wsUrl) {
  const cues = [];
  const socket = new WebSocket(wsUrl);
  socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', role: 'overlay' })));
  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message?.type === 'cue') {
      cues.push({ id: message.id, actionId: message.actionId });
      socket.send(JSON.stringify({ type: 'prepared', id: message.id }));
    } else if (message?.type === 'start') {
      socket.send(JSON.stringify({ type: 'started', id: message.id }));
      setTimeout(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'done', id: message.id }));
      }, 40);
    } else if (message?.type === 'stop') {
      socket.send(JSON.stringify({ type: 'done', id: message.id }));
    }
  });
  socket.on('error', () => {});
  return {
    cues,
    close() {
      try {
        socket.close();
      } catch {
        /* closed */
      }
    },
  };
}

function overlayWsUrl(overlayUrl) {
  const parsed = new URL(overlayUrl);
  return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}/ws?role=overlay&token=${encodeURIComponent(parsed.searchParams.get('token') || '')}`;
}

async function main() {
  if (!fs.existsSync(path.join(SIDETONE_DIR, '.git'))) throw new Error(`Sidetone checkout not found at ${SIDETONE_DIR}`);
  if (!fs.existsSync(RELEASE_ZIP)) throw new Error(`${RELEASE_ZIP} is missing; run npm run package:release first.`);

  const commit = execFileSync('git', ['-C', SIDETONE_DIR, 'rev-parse', '--short', UPSTREAM_REF], { encoding: 'utf8' }).trim();
  console.log(`Upstream: ${UPSTREAM_REF} @ ${commit}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sidetone-upstream-host-'));
  const upstreamDir = path.join(temp, 'upstream');
  const profileDir = path.join(temp, 'profile');
  const fixturesDir = path.join(temp, 'fixtures');
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });

  let obs = null;
  let overlay = null;
  try {
    const archivePath = path.join(temp, 'upstream.zip');
    execFileSync('git', ['-C', SIDETONE_DIR, 'archive', '--format=zip', `--output=${archivePath}`, UPSTREAM_REF], { stdio: 'pipe' });
    new AdmZip(archivePath).extractAllTo(upstreamDir, true);

    const bundlePath = path.join(temp, 'host-bundle.mjs');
    await build({
      stdin: {
        contents: [
          "export { createExtensionsManager } from './electron/extensions.ts';",
          "export { createLocalExtensionFetch, isExtensionTestMode } from './electron/extensions-dev.ts';",
          "export { validateExtensionManifest } from './src/shared/extensions.ts';",
        ].join('\n'),
        resolveDir: upstreamDir,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: bundlePath,
      logLevel: 'warning',
    });
    const host = await import(pathToFileURL(bundlePath).href);

    const checked = host.validateExtensionManifest(MANIFEST);
    check('upstream 1.2.0 validator accepts the default manifest (no panel field)', checked.ok === true, checked.ok ? 'ok' : checked.errors.join('; '));

    const zipBytes = fs.readFileSync(RELEASE_ZIP);
    const zipName = path.basename(RELEASE_ZIP);
    fs.writeFileSync(path.join(fixturesDir, zipName), zipBytes);
    const entry = {
      id: MANIFEST.id,
      name: MANIFEST.name,
      description: MANIFEST.description,
      repo: 'GekkeTovie/sidetone-camera-fx',
      releaseTag: `v${MANIFEST.version}`,
      asset: zipName,
      sha256: sha256(zipBytes),
    };
    fs.writeFileSync(path.join(fixturesDir, 'test-index.json'), `${JSON.stringify({ schemaVersion: 1, extensions: [entry] }, null, 2)}\n`);

    const logs = [];
    const manager = host.createExtensionsManager({
      userData: profileDir,
      fetchImpl: host.createLocalExtensionFetch(fixturesDir),
      log: (line) => logs.push(line),
      secretCipher: {
        isAvailable: () => true,
        encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
        decrypt: (stored) => stored.toString('utf8').replace(/^enc:/, ''),
      },
    });
    await manager.ready();

    const install = await manager.install(MANIFEST.id);
    check('release zip installs through upstream manager (hash, manifest, zip limits)', install.ok === true, install.ok ? `status ${install.extension?.status}` : JSON.stringify(install.error));
    const installDir = path.join(profileDir, 'extensions', MANIFEST.id);
    const installedManifest = JSON.parse(fs.readFileSync(path.join(installDir, 'sidetone-extension.json'), 'utf8'));
    check('installed manifest has secrets and no panel field', installedManifest.panel === undefined && Array.isArray(installedManifest.secrets));
    check(
      'installed package holds bundled filter binaries, source, licences and helpers',
      [
        'virtualcam/bin/obs-virtualcam-module64.dll',
        'virtualcam/bin/obs-virtualcam-module32.dll',
        'virtualcam/bin/camera-fx-vcam-writer.exe',
        'virtualcam/bin/camera-fx-vcam-setup.exe',
        'virtualcam/bin/placeholder.png',
        'virtualcam/obs-studio/COPYING',
        'virtualcam/obs-studio/deps/libdshowcapture/src/COPYING',
        'virtualcam/install-vcam.cmd',
        'virtualcam/uninstall-vcam.cmd',
        'virtualcam/status-vcam.cmd',
      ].every((rel) => fs.existsSync(path.join(installDir, rel))),
    );

    obs = await startMockObs({ scenes: ['Main'], password: 'host-secret' });
    const saveSecret = await manager.saveSecret(MANIFEST.id, 'obs-password', 'host-secret');
    check('upstream secret store saves the declared obs-password secret', saveSecret.ok === true && saveSecret.secret?.name === 'obs-password' && saveSecret.secret?.configured === true, saveSecret.ok ? 'configured' : JSON.stringify(saveSecret.error));
    const saveSettings = await manager.saveSettings(MANIFEST.id, {
      obsUrl: `ws://127.0.0.1:${obs.port}`,
      overlayWidth: 640,
      overlayHeight: 360,
      testAction: 'za-warudo',
    });
    check('upstream settings form saves the Camera FX settings', saveSettings.ok === true, saveSettings.ok ? '' : JSON.stringify(saveSettings.error));

    const enable = await manager.enable(MANIFEST.id);
    check('Camera FX enables on upstream 1.2.0 and becomes ready with context.secrets.get', enable.ok === true && enable.extension?.enabled === true && enable.extension?.status === 'ready', enable.ok ? 'ready' : JSON.stringify(enable.error));
    check('upstream log shows the virtual camera registration status', logs.some((line) => /\[vcam\]/i.test(line)), logs.find((line) => /\[vcam\]/i.test(line)) || 'no [vcam] log');
    const browser = obs.getState().inputs.find((input) => input.inputKind === 'browser_source');
    const overlayUrl = browser?.inputSettings?.url;
    check('OBS got the local overlay Browser Source', typeof overlayUrl === 'string' && overlayUrl.includes('/overlay.html?token='), overlayUrl || 'none');
    overlay = connectFakeOverlay(overlayWsUrl(overlayUrl));
    await wait(200);

    const obsBefore = obs.requests.length;
    const testSignal = await manager.testSignal(MANIFEST.id);
    const testCue = await waitFor(() => overlay.cues.find((cue) => cue.actionId === 'za-warudo'), 2500);
    check('upstream Test button runs the configured action on the overlay', testSignal.ok === true && testCue?.actionId === 'za-warudo', testSignal.ok ? `cue=${testCue?.actionId}` : JSON.stringify(testSignal.error));
    check('Test action reached OBS with a camera screenshot', obs.requests.slice(obsBefore).some((r) => r.requestType === 'GetSourceScreenshot'));
    await wait(250);

    await manager.saveChoice(MANIFEST.id, 'sound-upstream', { action: 'you-died', durationMs: 1500 });
    const cuesBefore = overlay.cues.length;
    const emit = await manager.emitSignal({
      type: 'sound.play',
      soundId: 'sound-upstream',
      name: 'Upstream sound',
      tags: [],
      volume: 0.8,
      source: 'deck',
      timestamp: Date.now(),
    });
    const mappedCue = await waitFor(() => overlay.cues.slice(cuesBefore).find((cue) => cue.actionId === 'you-died'), 2500);
    check('upstream sound.play with a saved choice runs that action', emit.ok === true && emit.delivered === 1 && mappedCue?.actionId === 'you-died', emit.ok ? `delivered ${emit.delivered}` : JSON.stringify(emit.error));

    overlay.close();
    overlay = null;
    const off = await manager.disable(MANIFEST.id);
    check('toggle off stops the extension on upstream', off.ok === true && off.extension?.status === 'off');
    const remove = await manager.removeExtension(MANIFEST.id);
    check('removeExtension removes the installed folder', remove.ok === true && !fs.existsSync(installDir), remove.ok ? 'removed' : JSON.stringify(remove.error));
    check('no log line contains the OBS password', !logs.some((line) => line.includes('host-secret')));
  } finally {
    try {
      overlay?.close();
    } catch {
      /* closed */
    }
    try {
      await obs?.close();
    } catch {
      /* closed */
    }
    try {
      fs.rmSync(temp, { recursive: true, force: true });
    } catch {
      /* cleanup */
    }
  }
  console.log(`Summary: ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`FATAL ${error?.stack || error}`);
  process.exitCode = 1;
});
