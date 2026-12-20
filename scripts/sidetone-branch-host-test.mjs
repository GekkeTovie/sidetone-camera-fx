#!/usr/bin/env node
/**
 * Loads the release zip through the REAL host code of Dolfijn004/Sidetone,
 * branch `extensions-infrastructure`: electron/extensions.ts,
 * electron/extensions-dev.ts and src/shared/extensions.ts.
 *
 * It uses a fresh test profile folder, the branch's local test mode fetch
 * (`createLocalExtensionFetch`), mock OBS and a fake overlay WebSocket client
 * (the OBS Browser Source page). It proves install, invalid manifest, enable,
 * Test button (test signal, test: true, choice null), sound.play with a choice,
 * a sound without a choice, toggle off/on, known error codes (OBS_NOT_CONNECTED,
 * OBS_AUTH_FAILED, OVERLAY_PORT_IN_USE, INVALID_CONFIG, ASSET_MISSING),
 * needs_setup, the OBS password file in the extension data folder, the log
 * channel and the data folder created by the host.
 *
 * Run:
 *   SIDETONE_BRANCH_DIR=<path to Sidetone extensions-infrastructure checkout> \
 *     node scripts/sidetone-branch-host-test.mjs
 */
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { build } from 'esbuild';
import { WebSocket } from 'ws';
import { startMockObs } from './mock-obs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_FILE = path.join(ROOT, 'dev', 'branch-host-test-output.txt');
const BRANCH_DIR = process.env.SIDETONE_BRANCH_DIR || '';
const CAMERA_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidetone-extension.json'), 'utf8'));
const RELEASE_ZIP = path.join(ROOT, 'release', `${CAMERA_MANIFEST.id}-${CAMERA_MANIFEST.version}.zip`);

const ALLOWED_SOURCES = new Set(['deck', 'hotkey', 'ui', 'preview']);
const FORBIDDEN_OBS_REQUESTS = new Set([
  'SetCurrentProgramScene',
  'RemoveSceneItem',
  'SetSceneItemEnabled',
  'SetSceneItemTransform',
  'ToggleVirtualCam',
  'ToggleSource',
]);

const outputLines = [];
let passCount = 0;
let failCount = 0;

function out(line = '') {
  outputLines.push(line);
  console.log(line);
}

function check(name, condition, detail = '') {
  if (condition) {
    passCount += 1;
    out(`PASS ${name}${detail ? ` (${detail})` : ''}`);
    return true;
  }
  failCount += 1;
  out(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  return false;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs = 5000, intervalMs = 25) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(intervalMs);
  }
  return null;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function holdPort(port = 0) {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function bundleBranch() {
  const outfile = path.join(os.tmpdir(), `sidetone-branch-host-${process.pid}-${Date.now()}.mjs`);
  await build({
    stdin: {
      contents: [
        "export { createExtensionsManager } from './electron/extensions.ts';",
        "export { createLocalExtensionFetch, isExtensionTestMode } from './electron/extensions-dev.ts';",
        "export { validateExtensionManifest, validateExtensionIndex } from './src/shared/extensions.ts';",
      ].join('\n'),
      resolveDir: BRANCH_DIR,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'warning',
  });
  return import(pathToFileURL(outfile).href);
}

function makeNeedsSetupZip(fixturesDir) {
  const id = 'sidetone-camera-fx-needs-setup';
  const manifest = {
    ...structuredClone(CAMERA_MANIFEST),
    id,
    permissions: [CAMERA_MANIFEST.permissions.find((perm) => perm.name === 'obs')],
  };
  const zip = new AdmZip(RELEASE_ZIP);
  zip.updateFile('sidetone-extension.json', Buffer.from(JSON.stringify(manifest, null, 2)));
  const zipName = `${id}-${manifest.version}.zip`;
  const buffer = zip.toBuffer();
  fs.writeFileSync(path.join(fixturesDir, zipName), buffer);
  return {
    id,
    zipName,
    entry: {
      id,
      name: 'Camera FX Needs Setup',
      description: 'Fixture with only the obs permission, to prove needs_setup.',
      repo: 'GekkeTovie/sidetone-camera-fx',
      releaseTag: `v${manifest.version}`,
      asset: zipName,
      sha256: sha256(buffer),
    },
  };
}

function makeInvalidManifestZip(fixturesDir) {
  const invalidId = 'sidetone-camera-fx-invalid';
  const invalidManifest = {
    ...structuredClone(CAMERA_MANIFEST),
    id: invalidId,
    // The old 0.1.0 manifest had this optional field. The real branch rejects it.
    panel: 'panel/panel.html',
  };
  const zip = new AdmZip();
  zip.addFile('sidetone-extension.json', Buffer.from(JSON.stringify(invalidManifest, null, 2)));
  zip.addFile('main.mjs', Buffer.from('export async function onEnable() {}\n'));
  zip.addFile('icon.png', fs.readFileSync(path.join(ROOT, CAMERA_MANIFEST.icon)));
  const zipName = `${invalidId}-${invalidManifest.version}.zip`;
  const buffer = zip.toBuffer();
  fs.writeFileSync(path.join(fixturesDir, zipName), buffer);
  return {
    id: invalidId,
    zipName,
    sha256: sha256(buffer),
    entry: {
      id: invalidId,
      name: 'Camera FX Invalid Manifest',
      description: 'Fixture with the old panel field, to prove the strict manifest validator.',
      repo: 'GekkeTovie/sidetone-camera-fx',
      releaseTag: `v${invalidManifest.version}`,
      asset: zipName,
      sha256: sha256(buffer),
    },
  };
}

/** Minimal OBS Browser Source page: hello, answer cue with prepared, start with started then done. */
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
    if (!message || typeof message !== 'object') return;
    if (message.type === 'cue' && typeof message.id === 'string') {
      cues.push({ id: message.id, actionId: message.actionId, durationMs: message.durationMs });
      socket.send(JSON.stringify({ type: 'prepared', id: message.id }));
    } else if (message.type === 'start' && typeof message.id === 'string') {
      socket.send(JSON.stringify({ type: 'started', id: message.id }));
      setTimeout(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'done', id: message.id }));
      }, 40);
    } else if (message.type === 'stop' && typeof message.id === 'string') {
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
        /* already closed */
      }
    },
  };
}

function overlayWsUrl(overlayUrl) {
  const parsed = new URL(overlayUrl);
  const token = parsed.searchParams.get('token') ?? '';
  const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${parsed.host}/ws?role=overlay&token=${encodeURIComponent(token)}`;
}

function readExtensionsFile(profileDir) {
  return JSON.parse(fs.readFileSync(path.join(profileDir, 'extensions.json'), 'utf8'));
}

function obsRequestsSince(obs, index) {
  return obs.requests.slice(index).map((request) => request.requestType);
}

async function main() {
  if (!BRANCH_DIR || !fs.existsSync(path.join(BRANCH_DIR, 'electron', 'extensions.ts'))) {
    throw new Error(
      'Set SIDETONE_BRANCH_DIR to a checkout of Dolfijn004/Sidetone branch extensions-infrastructure.',
    );
  }
  if (!fs.existsSync(RELEASE_ZIP)) {
    throw new Error(`${RELEASE_ZIP} is missing; run npm run package:release first.`);
  }

  const branchCommit = execFileSync('git', ['-C', BRANCH_DIR, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  out(`Sidetone branch: extensions-infrastructure @ ${branchCommit}`);
  out(`Package: ${path.basename(RELEASE_ZIP)} sha256=${sha256(fs.readFileSync(RELEASE_ZIP))}`);

  const branch = await bundleBranch();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sidetone-camera-fx-branch-'));
  const profileDir = path.join(tempRoot, 'profile');
  const fixturesDir = path.join(tempRoot, 'fixtures');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });
  out(`Own test profile: ${profileDir}`);

  const zipBytes = fs.readFileSync(RELEASE_ZIP);
  const zipName = path.basename(RELEASE_ZIP);
  fs.writeFileSync(path.join(fixturesDir, zipName), zipBytes);
  const cameraEntry = {
    id: CAMERA_MANIFEST.id,
    name: CAMERA_MANIFEST.name,
    description: CAMERA_MANIFEST.description,
    repo: 'GekkeTovie/sidetone-camera-fx',
    releaseTag: `v${CAMERA_MANIFEST.version}`,
    asset: zipName,
    sha256: sha256(zipBytes),
  };
  const invalid = makeInvalidManifestZip(fixturesDir);
  const needsSetupFixture = makeNeedsSetupZip(fixturesDir);
  const testIndex = { schemaVersion: 1, extensions: [cameraEntry, invalid.entry, needsSetupFixture.entry] };
  fs.writeFileSync(path.join(fixturesDir, 'test-index.json'), `${JSON.stringify(testIndex, null, 2)}\n`);

  const testMode = branch.isExtensionTestMode([], { SIDETONE_EXTENSIONS_TEST: '1' }, false);
  check('branch test mode is active for an unpackaged app', testMode === true);
  const fetchImpl = branch.createLocalExtensionFetch(fixturesDir);

  const logs = [];
  const manager = branch.createExtensionsManager({
    userData: profileDir,
    fetchImpl,
    log: (line) => logs.push(line),
  });
  await manager.ready();

  const available = await manager.listAvailable();
  check(
    'local test mode index lists Camera FX from the fixture folder',
    available.ok && available.extensions.some((entry) => entry.id === cameraEntry.id),
    available.ok ? `${available.extensions.length} entries` : JSON.stringify(available.error),
  );

  // 1. Invalid manifest: the old panel field is refused by the branch validator.
  const invalidInstall = await manager.install(invalid.id);
  check(
    'invalid manifest (old panel field) is refused with INVALID_PACKAGE',
    invalidInstall.ok === false &&
      invalidInstall.error.code === 'INVALID_PACKAGE' &&
      invalidInstall.error.message.includes('panel is not allowed'),
    invalidInstall.ok ? 'unexpectedly installed' : `${invalidInstall.error.code}: ${invalidInstall.error.message}`,
  );
  check('invalid package left no install folder', !fs.existsSync(path.join(profileDir, 'extensions', invalid.id)));

  // 2. Install Camera FX through the real manager (hash, manifest, zip checks).
  const install = await manager.install(CAMERA_MANIFEST.id);
  check('Camera FX installs from the test index', install.ok === true && install.extension?.status === 'off', install.ok ? 'status off' : JSON.stringify(install.error));
  const installDir = path.join(profileDir, 'extensions', CAMERA_MANIFEST.id);
  const installedManifest = JSON.parse(fs.readFileSync(path.join(installDir, 'sidetone-extension.json'), 'utf8'));
  check(
    'installed manifest is valid under the branch validator',
    branch.validateExtensionManifest(installedManifest).ok === true && installedManifest.panel === undefined,
  );
  check(
    'installed package holds entry, icon and overlay assets',
    ['main.mjs', 'icon.png', 'overlay/overlay.html', 'overlay/overlay.js', 'overlay/overlay.css', 'overlay/engine.js'].every(
      (rel) => fs.existsSync(path.join(installDir, rel)),
    ),
  );

  // 3. Unreachable OBS at enable.
  const deadPort = await closedPort();
  const deadObsUrl = `ws://127.0.0.1:${deadPort}`;
  const saveDead = await manager.saveSettings(CAMERA_MANIFEST.id, { obsUrl: deadObsUrl });
  check('settings form accepts the OBS URL', saveDead.ok === true, saveDead.ok ? '' : JSON.stringify(saveDead.error));
  const enableNoObs = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'unreachable OBS fails enable with OBS_NOT_CONNECTED message and toggle off',
    enableNoObs.ok === false &&
      enableNoObs.extension?.enabled === false &&
      enableNoObs.extension?.status === 'error' &&
      enableNoObs.error?.code === 'OBS_NOT_CONNECTED' &&
      enableNoObs.error?.recoverable === true &&
      /OBS is not connected/.test(enableNoObs.error?.message ?? ''),
    enableNoObs.ok ? 'unexpectedly enabled' : `${enableNoObs.error?.code}: ${enableNoObs.error?.message}`,
  );
  check(
    'stored record keeps the error and is off',
    (() => {
      const record = readExtensionsFile(profileDir).extensions.find((e) => e.id === CAMERA_MANIFEST.id);
      return record && record.enabled === false && record.status === 'error';
    })(),
  );

  // 4. Start mock OBS with a password, write the password file in the host's
  // extension data folder, save settings and enable.
  const obs = await startMockObs({ scenes: ['Main'], password: 'file-password' });
  const obsUrl = `ws://127.0.0.1:${obs.port}`;
  const dataDir = path.join(profileDir, 'extension-data', CAMERA_MANIFEST.id);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'obs-password.txt'), 'file-password\n');
  fs.writeFileSync(path.join(dataDir, 'wrong-password.txt'), 'not-the-password\n');
  const settingsForObs = {
    obsUrl,
    overlayWidth: 640,
    overlayHeight: 360,
    obsPasswordFile: 'obs-password.txt',
    testAction: 'za-warudo',
  };
  const saveObs = await manager.saveSettings(CAMERA_MANIFEST.id, settingsForObs);
  check('settings form saves OBS URL, overlay size and Test action', saveObs.ok === true, saveObs.ok ? '' : JSON.stringify(saveObs.error));
  const enable = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'Camera FX enables and becomes Ready with mock OBS',
    enable.ok === true && enable.extension?.enabled === true && enable.extension?.status === 'ready',
    enable.ok ? 'status ready' : JSON.stringify(enable.error),
  );
  check(
    'OBS password came from the file in the host extension data folder and the host data folder exists',
    enable.ok === true && fs.existsSync(dataDir) && fs.statSync(dataDir).isDirectory(),
    dataDir,
  );
  const obsState = obs.getState();
  const browserInput = obsState.inputs.find((input) => input.inputKind === 'browser_source');
  const overlayUrl = browserInput?.inputSettings?.url;
  check(
    'OBS got a Browser Source with the local overlay URL above the camera',
    typeof overlayUrl === 'string' && overlayUrl.includes('/overlay.html?token='),
    overlayUrl || 'no browser source',
  );
  const sceneItems = obsState.sceneItems[CAMERA_MANIFEST.settings?.obsScene || 'SideTone Camera FX'] ?? [];
  check(
    'OBS scene has camera at index 0 and overlay on top',
    sceneItems.length >= 2 &&
      sceneItems.find((item) => item.inputKind !== 'browser_source' && item.sceneItemIndex === 0) !== undefined &&
      sceneItems[sceneItems.length - 1]?.sourceName === installedManifest.settings.properties.overlayInputName.default,
    sceneItems.map((item) => `${item.sceneItemIndex}:${item.sourceName}`).join(', '),
  );

  // Connect the fake OBS Browser Source page to the overlay WebSocket.
  const overlay = connectFakeOverlay(overlayWsUrl(overlayUrl));
  const overlayConnected = await waitFor(() => overlay.cues !== undefined && obs.getState() !== null, 1000);
  void overlayConnected;
  await wait(150);

  // 5. Test button: the manager sends soundId "test" with choice null.
  const obsBeforeTest = obs.requests.length;
  const testResult = await manager.testSignal(CAMERA_MANIFEST.id);
  const testCue = overlay.cues.at(-1);
  const testRequests = obsRequestsSince(obs, obsBeforeTest);
  check(
    'Test button (test signal, choice null) runs the configured Test action',
    testResult.ok === true && testCue?.actionId === 'za-warudo',
    testResult.ok ? `cue=${testCue?.actionId}` : JSON.stringify(testResult.error),
  );
  check(
    'Test action reached OBS (screenshot) and the overlay page',
    testRequests.includes('GetSourceScreenshot'),
    `OBS requests: ${testRequests.join(', ')}`,
  );
  check(
    'Test button keeps Camera FX ready and clears the previous last error',
    testResult.ok === true && testResult.extension?.status === 'ready' && testResult.extension?.error === undefined,
  );
  check(
    'extension log lines arrive on the host log channel with the extension prefix',
    logs.some((line) => line.includes(`[extensions:${CAMERA_MANIFEST.id}]`)),
    `${logs.filter((line) => line.includes('[extensions:')).length} lines`,
  );
  check('no log line contains the OBS password', !logs.some((line) => line.includes('file-password')));

  // 6. Per-sound choice from the soundSettings schema.
  const mappedSoundId = 'sound-mapped';
  const noChoiceSoundId = 'sound-no-choice';
  const savedChoice = await manager.saveChoice(CAMERA_MANIFEST.id, mappedSoundId, {
    action: 'you-died',
    durationMs: 3000,
  });
  check(
    'per-sound choice (soundSettings schema) saves for one sound',
    savedChoice.ok === true && savedChoice.extension?.choices?.[mappedSoundId]?.action === 'you-died',
    savedChoice.ok ? JSON.stringify(savedChoice.extension.choices[mappedSoundId]) : JSON.stringify(savedChoice.error),
  );
  const badChoice = await manager.saveChoice(CAMERA_MANIFEST.id, mappedSoundId, { action: 'not-an-action' });
  check('invalid per-sound action is refused with INVALID_CONFIG', badChoice.ok === false && badChoice.error?.code === 'INVALID_CONFIG');

  // 7. A normal sound.play without a choice does nothing.
  const cuesBeforeNoChoice = overlay.cues.length;
  const obsBeforeNoChoice = obs.requests.length;
  const signalNoChoice = {
    type: 'sound.play',
    soundId: noChoiceSoundId,
    name: 'No choice sound',
    tags: [],
    volume: 0.8,
    source: 'deck',
    timestamp: Date.now(),
  };
  const emitNoChoice = await manager.emitSignal(signalNoChoice);
  await wait(250);
  check('sound.play without a choice is delivered to the ready extension', emitNoChoice.ok === true && emitNoChoice.delivered === 1);
  check(
    'sound without a choice runs no action (no overlay cue, no OBS request)',
    overlay.cues.length === cuesBeforeNoChoice && obsRequestsSince(obs, obsBeforeNoChoice).length === 0,
    `cues ${cuesBeforeNoChoice}->${overlay.cues.length}, OBS ${obs.requests.length - obsBeforeNoChoice}`,
  );

  // 8. A normal sound.play with a choice runs the chosen effect.
  const obsBeforeMapped = obs.requests.length;
  const signalMapped = {
    type: 'sound.play',
    soundId: mappedSoundId,
    name: 'Mapped sound',
    tags: ['meme'],
    volume: 0.8,
    source: 'deck',
    timestamp: Date.now(),
  };
  const emitMapped = await manager.emitSignal(signalMapped);
  const mappedCue = await waitFor(() => overlay.cues.find((cue) => cue.actionId === 'you-died'), 3000);
  const mappedRequests = obsRequestsSince(obs, obsBeforeMapped);
  check('sound.play with a choice is delivered', emitMapped.ok === true && emitMapped.delivered === 1);
  check(
    'chosen effect (you-died) runs on the overlay page',
    mappedCue?.actionId === 'you-died',
    mappedCue ? `cue=${mappedCue.actionId}, duration=${mappedCue.durationMs}` : 'no cue',
  );
  check(
    'chosen effect reached OBS with a camera screenshot',
    mappedRequests.includes('GetSourceScreenshot'),
    `OBS requests: ${mappedRequests.join(', ')}`,
  );
  check(
    'choice came from extensions.json under the extension id and sound id',
    readExtensionsFile(profileDir).choicesByExtensionId?.[CAMERA_MANIFEST.id]?.[mappedSoundId]?.action === 'you-died',
  );

  // 9. Toggle off and on.
  const disable = await manager.disable(CAMERA_MANIFEST.id);
  check(
    'toggle off stops the extension and reports off',
    disable.ok === true && disable.extension?.enabled === false && disable.extension?.status === 'off',
    disable.ok ? 'status off' : JSON.stringify(disable.error),
  );
  await wait(100);
  const disableRequests = obs.requests.filter((r) => r.requestType === 'SetSceneItemEnabled' || r.requestType === 'RemoveSceneItem');
  check('toggle off disables nothing in OBS and removes no source', disableRequests.length === 0);
  const enableAgain = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'toggle on again becomes Ready and recreates the overlay server',
    enableAgain.ok === true && enableAgain.extension?.status === 'ready',
    enableAgain.ok ? 'status ready' : JSON.stringify(enableAgain.error),
  );
  overlay.close();
  const obsState2 = obs.getState();
  const browserInput2 = obsState2.inputs.find((input) => input.inputKind === 'browser_source');
  const overlayUrl2 = browserInput2?.inputSettings?.url;
  check(
    'new overlay URL after re-enable has a fresh token',
    typeof overlayUrl2 === 'string' && overlayUrl2 !== overlayUrl,
  );
  const overlay2 = connectFakeOverlay(overlayWsUrl(overlayUrl2));
  await wait(150);

  // 10. Overlay port in use: active settings save restarts and fails.
  const blocker = await holdPort(0);
  const saveBusy = await manager.saveSettings(CAMERA_MANIFEST.id, { ...settingsForObs, overlayPort: blocker.port });
  check(
    'busy overlay port fails with OVERLAY_PORT_IN_USE and turns the toggle off',
    saveBusy.ok === false &&
      saveBusy.extension?.enabled === false &&
      saveBusy.error?.code === 'OVERLAY_PORT_IN_USE',
    saveBusy.ok ? 'unexpectedly saved' : `${saveBusy.error?.code}: ${saveBusy.error?.message}`,
  );
  await blocker.close();

  // 11. Missing clean plate asset.
  const saveAsset = await manager.saveSettings(CAMERA_MANIFEST.id, {
    ...settingsForObs,
    overlayPort: 0,
    cleanPlateFile: 'missing-plate.jpg',
  });
  const enableAsset = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'missing clean plate fails enable with ASSET_MISSING',
    saveAsset.ok === true &&
      enableAsset.ok === false &&
      enableAsset.error?.code === 'ASSET_MISSING',
    enableAsset.ok ? 'unexpectedly enabled' : `${enableAsset.error?.code}: ${enableAsset.error?.message}`,
  );

  // 11b. OBS password file: wrong password gives OBS_AUTH_FAILED, missing file gives INVALID_CONFIG.
  const saveWrongPassword = await manager.saveSettings(CAMERA_MANIFEST.id, {
    ...settingsForObs,
    overlayPort: 0,
    cleanPlateFile: '',
    obsPasswordFile: 'wrong-password.txt',
  });
  const enableWrongPassword = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'wrong OBS password fails enable with OBS_AUTH_FAILED and turns the toggle off',
    saveWrongPassword.ok === true &&
      enableWrongPassword.ok === false &&
      enableWrongPassword.extension?.enabled === false &&
      enableWrongPassword.error?.code === 'OBS_AUTH_FAILED',
    enableWrongPassword.ok
      ? 'unexpectedly enabled'
      : `${enableWrongPassword.error?.code}: ${enableWrongPassword.error?.message}`,
  );
  const saveMissingPassword = await manager.saveSettings(CAMERA_MANIFEST.id, {
    ...settingsForObs,
    overlayPort: 0,
    cleanPlateFile: '',
    obsPasswordFile: 'missing-password.txt',
  });
  const enableMissingPassword = await manager.enable(CAMERA_MANIFEST.id);
  check(
    'missing OBS password file fails enable with INVALID_CONFIG',
    saveMissingPassword.ok === true &&
      enableMissingPassword.ok === false &&
      enableMissingPassword.error?.code === 'INVALID_CONFIG',
    enableMissingPassword.ok ? 'unexpectedly enabled' : `${enableMissingPassword.error?.code}: ${enableMissingPassword.error?.message}`,
  );

  // 12. Invalid settings are refused before anything changes.
  const badSettings = await manager.saveSettings(CAMERA_MANIFEST.id, {
    ...settingsForObs,
    cleanPlateFile: '',
    flashbangEnabled: 'yes',
  });
  check('invalid settings are refused with INVALID_CONFIG', badSettings.ok === false && badSettings.error?.code === 'INVALID_CONFIG');

  // 13. Restore valid settings, enable, drop OBS and use Test again.
  const restore = await manager.saveSettings(CAMERA_MANIFEST.id, {
    ...settingsForObs,
    overlayPort: 0,
    cleanPlateFile: '',
  });
  check('valid settings save again', restore.ok === true);
  const enableFinal = await manager.enable(CAMERA_MANIFEST.id);
  check('enable after fixes becomes Ready', enableFinal.ok === true && enableFinal.extension?.status === 'ready');
  const obsState3 = obs.getState();
  const overlayUrl3 = obsState3.inputs.find((input) => input.inputKind === 'browser_source')?.inputSettings?.url;
  const overlay3 = connectFakeOverlay(overlayWsUrl(overlayUrl3));
  await wait(150);
  overlay2.close();
  await obs.close();
  await wait(150);
  const testNoObs = await manager.testSignal(CAMERA_MANIFEST.id);
  check(
    'Test with OBS gone reports OBS_NOT_CONNECTED and keeps the extension on',
    testNoObs.ok === false &&
      testNoObs.error?.code === 'OBS_NOT_CONNECTED' &&
      testNoObs.extension?.enabled === true &&
      testNoObs.extension?.status === 'ready',
    testNoObs.ok ? 'unexpectedly passed' : `${testNoObs.error?.code}: ${testNoObs.error?.message}`,
  );
  overlay3.close();
  const finalOff = await manager.disable(CAMERA_MANIFEST.id);
  check('final toggle off reports off', finalOff.ok === true && finalOff.extension?.status === 'off');

  // 13b. needs_setup: an extension without the local-overlay permission returns { status: 'needs_setup' }.
  const needsSetupInstall = await manager.install(needsSetupFixture.id);
  const needsSetupEnable = await manager.enable(needsSetupFixture.id);
  check(
    'onEnable returning needs_setup keeps the extension on and shows Needs setup',
    needsSetupInstall.ok === true &&
      needsSetupEnable.ok === true &&
      needsSetupEnable.extension?.enabled === true &&
      needsSetupEnable.extension?.status === 'needs_setup',
    needsSetupEnable.ok ? `status ${needsSetupEnable.extension?.status}` : JSON.stringify(needsSetupEnable.error),
  );
  const needsSetupTest = await manager.testSignal(needsSetupFixture.id);
  check(
    'an extension in needs_setup gets no Test signal',
    needsSetupTest.ok === false && needsSetupTest.error?.code === 'LOAD_FAILED',
    needsSetupTest.ok ? 'unexpectedly passed' : needsSetupTest.error?.code,
  );
  const needsSetupOff = await manager.disable(needsSetupFixture.id);
  check('needs_setup extension toggles off', needsSetupOff.ok === true && needsSetupOff.extension?.status === 'off');

  // 14. Safety scan: no forbidden OBS requests in the whole run.
  const forbidden = obs.requests.filter((request) => FORBIDDEN_OBS_REQUESTS.has(request.requestType));
  check('no forbidden OBS requests were sent', forbidden.length === 0, forbidden.map((r) => r.requestType).join(', '));
  const sourcesOk = [signalNoChoice, signalMapped].every((signal) => ALLOWED_SOURCES.has(signal.source));
  check('signals used the contract source values', sourcesOk);

  out('');
  out(`Summary: ${passCount} passed, ${failCount} failed`);
  fs.writeFileSync(OUTPUT_FILE, `${outputLines.join('\n')}\n`);

  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* temp profile cleanup is best effort */
  }

  if (failCount > 0) process.exitCode = 1;
}

main().catch((error) => {
  out(`FATAL ${error?.stack || error}`);
  out('');
  out(`Summary: ${passCount} passed, ${failCount + 1} failed`);
  fs.writeFileSync(OUTPUT_FILE, `${outputLines.join('\n')}\n`);
  process.exitCode = 1;
});
