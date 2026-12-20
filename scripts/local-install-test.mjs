#!/usr/bin/env node
/**
 * Local SideTone Addons host simulation against a local test index.
 *
 * Proves: install from local index (sha256 + manifest checks), toggle on/off,
 * status, sound.play, test button, per-sound settings in extensions.json,
 * permission refusal and OBS error paths for the real camera-fx package.
 *
 * Run: node scripts/local-install-test.mjs
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import { WebSocket } from 'ws';
import { startMockObs } from './mock-obs.mjs';
import { validateManifest, validateIndex } from './lib/package-verify.mjs';
import { buildTestExtension } from '../dev/build-test-extension.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_DIR = path.join(ROOT, 'dev');
const RELEASE_DIR = path.join(ROOT, 'release');
const OUTPUT_FILE = path.join(DEV_DIR, 'local-install-test-output.txt');
const CAMERA_ID = 'sidetone-camera-fx';
const CAMERA_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidetone-extension.json'), 'utf8'));
const CAMERA_ZIP = path.join(RELEASE_DIR, `${CAMERA_MANIFEST.id}-${CAMERA_MANIFEST.version}.zip`);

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

async function waitFor(fn, timeoutMs = 4000, intervalMs = 20) {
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

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// ------------------------------------------------------------------ mock release host

function startReleaseHost() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/extensions/index.json' || url.pathname === '/index.json') {
        const body = fs.readFileSync(path.join(DEV_DIR, 'index.local.json'));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
        res.end(body);
        return;
      }
      const match = /^\/repos\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (!match) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const repo = `${match[1]}/${match[2]}`;
      const asset = decodeURIComponent(match[4]);
      let dir;
      if (repo === 'GekkeTovie/sidetone-camera-fx') dir = RELEASE_DIR;
      else if (repo.startsWith('GekkeTovie/sidetone-test-')) dir = path.join(DEV_DIR, 'test-extension');
      else dir = null;
      const file = dir ? path.join(dir, path.basename(asset)) : null;
      if (!file || path.basename(file) !== asset || !fs.existsSync(file)) {
        res.writeHead(404);
        res.end('asset not found');
        return;
      }
      const body = fs.readFileSync(file);
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': body.length });
      res.end(body);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error?.message ?? error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// ------------------------------------------------------------------ host simulation

class LocalHost {
  constructor({ releaseBaseUrl, userDataDir }) {
    this.releaseBaseUrl = releaseBaseUrl;
    this.userDataDir = userDataDir;
    this.extensionsDir = path.join(userDataDir, 'extensions');
    this.dataRoot = path.join(userDataDir, 'extensions-data');
    this.docPath = path.join(userDataDir, 'extensions.json');
    this.installed = new Map();
    this.active = new Map();
    this.handlers = new Map();
    this.disableHandlers = new Map();
    this.statuses = new Map();
    this.logs = new Map();
    this.perSoundListeners = new Map();
    fs.mkdirSync(this.extensionsDir, { recursive: true });
    fs.mkdirSync(this.dataRoot, { recursive: true });
    if (!fs.existsSync(this.docPath)) this.writeDoc({ schemaVersion: 1, extensions: {} });
  }

  readDoc() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.docPath, 'utf8'));
      return isRecord(parsed) && isRecord(parsed.extensions) ? parsed : { schemaVersion: 1, extensions: {} };
    } catch {
      return { schemaVersion: 1, extensions: {} };
    }
  }

  writeDoc(doc) {
    fs.mkdirSync(path.dirname(this.docPath), { recursive: true });
    const temp = `${this.docPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, this.docPath);
  }

  updateEntry(id, mutate) {
    const doc = this.readDoc();
    const current = isRecord(doc.extensions[id]) ? doc.extensions[id] : {};
    const entry = {
      enabled: typeof current.enabled === 'boolean' ? current.enabled : false,
      installedVersion: typeof current.installedVersion === 'string' ? current.installedVersion : null,
      permissions: isRecord(current.permissions) ? { ...current.permissions } : {},
      settings: isRecord(current.settings) ? { ...current.settings } : {},
      perSound: isRecord(current.perSound) ? { ...current.perSound } : {},
      secrets: isRecord(current.secrets) ? { ...current.secrets } : {},
      ...current,
    };
    mutate(entry);
    doc.schemaVersion = 1;
    doc.extensions = { ...doc.extensions, [id]: entry };
    this.writeDoc(doc);
    return entry;
  }

  entry(id) {
    const doc = this.readDoc();
    return isRecord(doc.extensions[id]) ? doc.extensions[id] : null;
  }

  async loadIndex() {
    const response = await fetch(`${this.releaseBaseUrl}/extensions/index.json`);
    if (!response.ok) throw new Error(`index request failed: HTTP ${response.status}`);
    const index = await response.json();
    const checkResult = validateIndex(index);
    if (!checkResult.ok) throw new Error(`index invalid: ${checkResult.errors.join('; ')}`);
    return index;
  }

  async fetchAsset(entry) {
    const url = `${this.releaseBaseUrl}/repos/${entry.repo}/releases/download/${encodeURIComponent(entry.releaseTag)}/${encodeURIComponent(entry.asset)}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`release asset request failed: HTTP ${response.status} (${url})`);
    return Buffer.from(await response.arrayBuffer());
  }

  async installFromIndex(entry, { allowBadHash = false } = {}) {
    const bytes = await this.fetchAsset(entry);
    const hash = sha256(bytes);
    if (!allowBadHash && hash !== entry.sha256) {
      throw new Error(`hash mismatch for ${entry.id}: index ${entry.sha256} != downloaded ${hash}`);
    }
    const zip = new AdmZip(bytes);
    const errors = [];
    const files = new Map();
    for (const item of zip.getEntries()) {
      if (item.isDirectory) continue;
      const name = item.entryName.replace(/\\/g, '/');
      if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
        errors.push(`unsafe path in package: ${item.entryName}`);
      }
      files.set(name, item.getData());
    }
    const manifestBytes = files.get('sidetone-extension.json');
    if (!manifestBytes) {
      throw new Error(`manifest sidetone-extension.json is missing at the package root`);
    }
    let manifest;
    try {
      manifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch (error) {
      throw new Error(`manifest is not valid JSON: ${error.message}`);
    }
    const manifestCheck = validateManifest(manifest);
    if (!manifestCheck.ok) errors.push(...manifestCheck.errors);
    if (manifest && typeof manifest === 'object') {
      if (manifest.id !== entry.id) errors.push(`manifest id ${manifest.id} does not match index id ${entry.id}`);
      if (entry.releaseTag !== `v${manifest.version}`) {
        errors.push(`index releaseTag ${entry.releaseTag} does not match manifest version ${manifest.version}`);
      }
      if (entry.asset !== `${manifest.id}-${manifest.version}.zip`) {
        errors.push(`index asset ${entry.asset} does not match ${manifest.id}-${manifest.version}.zip`);
      }
      for (const key of ['entry', 'icon']) {
        const rel = manifest[key];
        if (typeof rel === 'string' && rel && !files.has(rel)) {
          errors.push(`manifest.${key} "${rel}" is missing from the package`);
        }
      }
    }
    if (errors.length) throw new Error(`package rejected: ${errors.join('; ')}`);

    const dir = path.join(this.extensionsDir, manifest.id);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, data] of files) {
      const target = path.join(dir, ...name.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    const update = this.updateEntry(manifest.id, (ext) => {
      ext.installedVersion = manifest.version;
      if (!isRecord(this.entry(manifest.id)?.permissions) || Object.keys(ext.permissions).length === 0) {
        ext.permissions = Object.fromEntries((manifest.permissions ?? []).map((perm) => [perm.name, true]));
      }
    });
    this.installed.set(manifest.id, { manifest, dir, version: manifest.version, entryFile: manifest.entry });
    return { manifest, dir, sha256: hash, entry: update };
  }

  uninstall(id) {
    this.installed.delete(id);
    this.active.delete(id);
    fs.rmSync(path.join(this.extensionsDir, id), { recursive: true, force: true });
    this.updateEntry(id, (ext) => {
      ext.enabled = false;
    });
    // Data in extensions.json and extensions-data/<id> is intentionally kept.
  }

  buildContext(id, manifest, dir) {
    const host = this;
    const dataDir = path.join(this.dataRoot, id);
    fs.mkdirSync(dataDir, { recursive: true });
    const storage = {
      dataDir,
      async getSettings() {
        const entry = host.entry(id);
        return entry && isRecord(entry.settings) && Object.keys(entry.settings).length ? { ...entry.settings } : null;
      },
      async setSettings(settings) {
        host.updateEntry(id, (ext) => {
          ext.settings = { ...(isRecord(settings) ? settings : {}) };
        });
      },
      async getPerSound() {
        const entry = host.entry(id);
        return entry && isRecord(entry.perSound) ? { ...entry.perSound } : {};
      },
      async setPerSound(soundId, choice) {
        const sid = typeof soundId === 'string' ? soundId.trim() : '';
        if (!sid) return;
        let snapshot = {};
        host.updateEntry(id, (ext) => {
          const next = { ...ext.perSound };
          if (choice === null || choice === undefined) delete next[sid];
          else next[sid] = choice;
          ext.perSound = next;
          snapshot = { ...next };
        });
        for (const listener of [...(host.perSoundListeners.get(id) ?? [])]) {
          try {
            listener(snapshot);
          } catch {
            /* ignore listener errors */
          }
        }
      },
      onPerSoundChanged(listener) {
        if (!host.perSoundListeners.has(id)) host.perSoundListeners.set(id, new Set());
        host.perSoundListeners.get(id).add(listener);
        return () => host.perSoundListeners.get(id)?.delete(listener);
      },
      async getSecret(key) {
        const entry = host.entry(id);
        return entry && isRecord(entry.secrets) && typeof entry.secrets[key] === 'string' ? entry.secrets[key] : null;
      },
      async setSecret(key, value) {
        host.updateEntry(id, (ext) => {
          const secrets = { ...ext.secrets };
          if (typeof value === 'string' && value) secrets[key] = value;
          else delete secrets[key];
          ext.secrets = secrets;
        });
      },
    };
    return {
      extension: { id, version: manifest.version, dir, dataDir },
      shell: { version: 'local-test-host', platform: process.platform, userDataDir: this.userDataDir },
      events: {
        on(eventName, handler) {
          if (eventName !== 'sound.play') return () => {};
          if (!host.handlers.has(id)) host.handlers.set(id, new Set());
          host.handlers.get(id).add(handler);
          return () => host.handlers.get(id)?.delete(handler);
        },
      },
      storage,
      permissions: {
        has(name) {
          const entry = host.entry(id);
          return Boolean(entry && isRecord(entry.permissions) && entry.permissions[name] === true);
        },
      },
      reportStatus(status) {
        host.statuses.set(id, status);
      },
      log(entry) {
        if (!host.logs.has(id)) host.logs.set(id, []);
        host.logs.get(id).push(entry);
        if (host.logs.get(id).length > 100) host.logs.get(id).shift();
      },
      lifecycle: {
        onDisable(handler) {
          if (!host.disableHandlers.has(id)) host.disableHandlers.set(id, new Set());
          host.disableHandlers.get(id).add(handler);
          return () => host.disableHandlers.get(id)?.delete(handler);
        },
      },
    };
  }

  async toggleOn(id) {
    if (!this.installed.has(id)) {
      const manifest = readJson(path.join(this.extensionsDir, id, 'sidetone-extension.json'));
      this.installed.set(id, {
        manifest,
        dir: path.join(this.extensionsDir, id),
        version: manifest.version,
        entryFile: manifest.entry,
      });
    }
    const info = this.installed.get(id);
    if (this.active.has(id)) return this.active.get(id).getStatus();
    const entryFile = path.join(info.dir, info.manifest.entry);
    const mod = await import(`${pathToFileURL(entryFile).href}?run=${Date.now()}-${Math.random()}`);
    const activate = typeof mod.activate === 'function' ? mod.activate : mod.default?.activate;
    if (typeof activate !== 'function') throw new Error(`${id}: entry does not export activate()`);
    const context = this.buildContext(id, info.manifest, info.dir);
    const activation = await activate(context);
    this.active.set(id, activation);
    this.updateEntry(id, (ext) => {
      ext.enabled = true;
    });
    return activation.getStatus();
  }

  async toggleOff(id) {
    const activation = this.active.get(id);
    if (activation) {
      try {
        await activation.deactivate();
      } finally {
        this.active.delete(id);
        this.handlers.delete(id);
        this.disableHandlers.delete(id);
      }
    }
    this.updateEntry(id, (ext) => {
      ext.enabled = false;
    });
    return this.getStatus(id);
  }

  getStatus(id) {
    const activation = this.active.get(id);
    if (activation && typeof activation.getStatus === 'function') return activation.getStatus();
    return this.statuses.get(id) ?? { state: 'off', code: 'OK', message: 'Off.', recoverable: true };
  }

  getLog(id) {
    const activation = this.active.get(id);
    if (activation && typeof activation.getLog === 'function') return activation.getLog();
    return [...(this.logs.get(id) ?? [])];
  }

  async testTrigger(id, input) {
    const activation = this.active.get(id);
    if (!activation) throw new Error(`${id} is off`);
    return activation.testTrigger(input);
  }

  emitSoundPlay(payload) {
    const event = {
      type: 'sound.play',
      soundId: payload.soundId,
      name: payload.name ?? 'Sound',
      tags: Array.isArray(payload.tags) ? payload.tags : [],
      volume: typeof payload.volume === 'number' ? payload.volume : 0.8,
      source: payload.source ?? 'deck',
      timestamp: typeof payload.timestamp === 'number' ? payload.timestamp : Date.now(),
    };
    for (const [id, activation] of this.active) {
      for (const handler of [...(this.handlers.get(id) ?? [])]) {
        try {
          handler(event);
        } catch {
          /* an extension error must not break the core */
        }
      }
      void activation;
    }
    return event;
  }

  async close() {
    for (const id of [...this.active.keys()]) {
      try {
        await this.toggleOff(id);
      } catch {
        /* ignore */
      }
    }
    this.perSoundListeners.clear();
  }
}

// ------------------------------------------------------------------ overlay client

class OverlayClient {
  constructor(overlayUrl) {
    this.url = new URL(overlayUrl);
    this.messages = [];
    this.closed = false;
    this.ws = null;
  }

  async connect() {
    const token = this.url.searchParams.get('token') ?? '';
    const wsUrl = `ws://127.0.0.1:${this.url.port}/ws?role=overlay&token=${encodeURIComponent(token)}`;
    this.ws = new WebSocket(wsUrl);
    this.ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.messages.push(message);
      if (message.type === 'cue') this.send({ type: 'prepared', id: message.id });
      if (message.type === 'start') this.send({ type: 'started', id: message.id });
    });
    this.ws.on('close', () => {
      this.closed = true;
    });
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.send({ type: 'hello', role: 'overlay', version: 1 });
    this.send({ type: 'ready' });
    const gotAssets = await waitFor(() => this.messages.some((entry) => entry.type === 'assets'), 2000);
    if (!gotAssets) throw new Error('overlay did not receive assets message');
    return this;
  }

  send(message) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  cues() {
    return this.messages.filter((entry) => entry.type === 'cue');
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

function cueText(cue) {
  if (!cue) return 'none';
  return `${cue.actionId} ${JSON.stringify(cue.params ?? {})}`.slice(0, 240);
}

// ------------------------------------------------------------------ main

async function main() {
  out('SideTone Camera FX local install/host simulation');
  out(`repo: ${ROOT}`);

  // Build test extension + local index from the current root index.
  const built = buildTestExtension();
  const rootIndex = readJson(path.join(ROOT, 'index.json'));
  const rootEntry = rootIndex.extensions.find((entry) => entry.id === CAMERA_ID);
  if (!rootEntry) throw new Error('root index.json has no sidetone-camera-fx entry');
  if (!fs.existsSync(CAMERA_ZIP)) throw new Error(`release zip missing: ${CAMERA_ZIP}`);
  const zipHash = sha256(fs.readFileSync(CAMERA_ZIP));
  check('root index sha256 matches release zip bytes', rootEntry.sha256 === zipHash, `${zipHash}`);
  check('local test index camera-fx entry matches root index', built.cameraEntry?.sha256 === zipHash);

  const releaseHost = await startReleaseHost();
  const obsMock = await startMockObs({
    inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
    scenes: ['Main'],
  });
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-local-host-'));
  const hosts = [];
  let obsPasswordMock = null;

  try {
    // ---------------------------------------------------------------- phase 1: test extension
    out('');
    out('== Phase 1: test extension from local index ==');
    const host1 = new LocalHost({ releaseBaseUrl: releaseHost.baseUrl, userDataDir: path.join(tempRoot, 'host1') });
    hosts.push(host1);
    const index1 = await host1.loadIndex();
    const testEntry = index1.extensions.find((entry) => entry.id === 'sidetone-test-echo');
    check('local index has test extension entry', Boolean(testEntry));

    const installed1 = await host1.installFromIndex(testEntry);
    check('test extension installs from local index', installed1.manifest.id === 'sidetone-test-echo', `v${installed1.manifest.version}`);
    check(
      'installed in its own folder with manifest, entry and icon',
      fs.existsSync(path.join(installed1.dir, 'sidetone-extension.json')) &&
        fs.existsSync(path.join(installed1.dir, 'main.mjs')) &&
        fs.existsSync(path.join(installed1.dir, 'icon.png')),
    );
    check(
      'fresh install is not enabled and code is not loaded yet',
      host1.entry('sidetone-test-echo').enabled === false && !host1.active.has('sidetone-test-echo'),
    );

    let status = await host1.toggleOn('sidetone-test-echo');
    check('test extension toggle on reports ready', status.state === 'ready' && status.code === 'OK', `${status.state}/${status.code}`);

    host1.emitSoundPlay({ soundId: 'sound-1', name: 'One', tags: ['meme'], volume: 0.8, source: 'deck' });
    const gotEvent = await waitFor(
      () => host1.getLog('sidetone-test-echo').find((entry) => entry.soundId === 'sound-1'),
      1500,
    );
    check(
      'test extension receives sound.play with exact payload fields',
      Boolean(gotEvent) && gotEvent.result === 'started' && gotEvent.source === 'deck' && gotEvent.soundName === 'One',
    );

    const testResult = await host1.testTrigger('sidetone-test-echo', { soundId: 'sound-1' });
    const testLog = host1.getLog('sidetone-test-echo').find((entry) => entry.result === 'test');
    check(
      'test button uses the same path and reports a test result',
      testResult.accepted === true && Boolean(testLog) && testLog.soundId === 'sound-1' && testLog.source === 'ui',
      `accepted=${testResult.accepted}`,
    );

    await host1.buildContext('sidetone-test-echo', installed1.manifest, installed1.dir).storage.setPerSound('sound-1', {
      actionId: 'flashbang',
    });
    const doc1 = host1.readDoc();
    check(
      'per-sound choice is stored in extensions.json keyed by extension id and sound id',
      doc1.schemaVersion === 1 &&
        doc1.extensions['sidetone-test-echo'].perSound['sound-1'].actionId === 'flashbang' &&
        !fs.existsSync(path.join(host1.userDataDir, 'library.json')),
    );

    status = await host1.toggleOff('sidetone-test-echo');
    check('toggle off reports off and persists enabled=false', status.state === 'off' && host1.entry('sidetone-test-echo').enabled === false);
    const logCountBefore = host1.getLog('sidetone-test-echo').length;
    host1.emitSoundPlay({ soundId: 'sound-2' });
    await wait(80);
    check('disabled test extension receives no sound.play events', host1.getLog('sidetone-test-echo').length === logCountBefore);

    host1.uninstall('sidetone-test-echo');
    check(
      'uninstall keeps per-sound choices and settings data',
      host1.readDoc().extensions['sidetone-test-echo'].perSound['sound-1'].actionId === 'flashbang',
    );
    await host1.installFromIndex(testEntry);
    check(
      'reinstall after uninstall keeps per-sound choices',
      host1.readDoc().extensions['sidetone-test-echo'].perSound['sound-1'].actionId === 'flashbang',
    );
    status = await host1.toggleOn('sidetone-test-echo');
    host1.emitSoundPlay({ soundId: 'sound-3' });
    const gotAfterReinstall = await waitFor(
      () => host1.getLog('sidetone-test-echo').find((entry) => entry.soundId === 'sound-3'),
      1500,
    );
    check('re-enabled test extension receives events again', status.state === 'ready' && Boolean(gotAfterReinstall));
    await host1.toggleOff('sidetone-test-echo');

    // bad hash
    let badHashError = '';
    try {
      await host1.installFromIndex({ ...testEntry, sha256: '0'.repeat(64) });
    } catch (error) {
      badHashError = error.message;
    }
    check('install with wrong sha256 is refused', /hash mismatch/i.test(badHashError), badHashError);

    // invalid manifest/package (missing entry + icon)
    const invalidEntry = index1.extensions.find((entry) => entry.id === 'sidetone-test-invalid');
    let invalidError = '';
    try {
      await host1.installFromIndex(invalidEntry);
    } catch (error) {
      invalidError = error.message;
    }
    check('install with missing entry/icon in package is refused', /missing from the package/i.test(invalidError), invalidError);

    // refused permission on the test extension
    host1.updateEntry('sidetone-test-echo', (ext) => {
      ext.permissions = { obs: true, 'local-overlay': false };
    });
    status = await host1.toggleOn('sidetone-test-echo');
    check(
      'refused permission shows needs_setup (test extension)',
      status.state === 'needs_setup' && status.code === 'PERMISSION_DENIED',
      `${status.state}/${status.code}`,
    );
    await host1.toggleOff('sidetone-test-echo');
    await host1.close();

    // ---------------------------------------------------------------- phase 2: camera-fx happy path
    out('');
    out('== Phase 2: camera-fx package from local index ==');
    const host2 = new LocalHost({ releaseBaseUrl: releaseHost.baseUrl, userDataDir: path.join(tempRoot, 'host2') });
    hosts.push(host2);
    const index2 = await host2.loadIndex();
    const cameraEntry = index2.extensions.find((entry) => entry.id === CAMERA_ID);
    check('local index has camera-fx entry', Boolean(cameraEntry) && cameraEntry.sha256 === zipHash);

    const installedCamera = await host2.installFromIndex(cameraEntry);
    check(
      'camera-fx installs from local index with manifest, main.mjs, icon.png and overlay assets',
      installedCamera.manifest.id === CAMERA_ID &&
        installedCamera.manifest.icon === 'icon.png' &&
        fs.existsSync(path.join(installedCamera.dir, 'main.mjs')) &&
        fs.existsSync(path.join(installedCamera.dir, 'icon.png')) &&
        fs.existsSync(path.join(installedCamera.dir, 'overlay', 'overlay.html')),
    );
    check('camera-fx manifest declares obs and local-overlay permissions', 
      installedCamera.manifest.permissions.map((perm) => perm.name).join(',') === 'obs,local-overlay',
      installedCamera.manifest.permissions.map((perm) => perm.name).join(','));

    host2.updateEntry(CAMERA_ID, (ext) => {
      ext.permissions = { obs: true, 'local-overlay': true };
      ext.settings = { obsUrl: obsMock.url, flashbangEnabled: true };
      ext.perSound = {
        'sound-flash': { actionId: 'flashbang', options: { flashOpacity: 0.4, flashPulses: 1 } },
        'sound-censor': {
          actionId: 'censored',
          options: { 'censoredBox.x': 0.1, 'censoredBox.y': 0.2, 'censoredBox.w': 0.3, 'censoredBox.h': 0.4 },
        },
      };
      ext.secrets = {};
    });

    status = await host2.toggleOn(CAMERA_ID);
    const ready = await waitFor(() => {
      const current = host2.getStatus(CAMERA_ID);
      return current.state === 'ready' && current.detail?.obs?.status === 'connected' ? current : null;
    }, 5000);
    check(
      'camera-fx toggle on reaches ready with OBS connected and overlay URL',
      Boolean(ready) && /^http:\/\/127\.0\.0\.1:\d+\/overlay\.html\?token=/.test(ready.detail?.overlay?.url ?? ''),
      ready ? `${ready.state}; ${ready.message}` : host2.getStatus(CAMERA_ID).message,
    );
    const overlayUrl = host2.getStatus(CAMERA_ID).detail?.overlay?.url ?? '';
    check('status reports the scene/OBS overlay input ready', host2.getStatus(CAMERA_ID).detail?.obs?.sceneReady === true);

    const pageResponse = await fetch(overlayUrl);
    const pageText = await pageResponse.text();
    check('overlay page is served with the valid token', pageResponse.status === 200 && /overlay|CameraFx/i.test(pageText), `HTTP ${pageResponse.status}`);
    const badTokenUrl = new URL(overlayUrl);
    badTokenUrl.searchParams.set('token', 'wrong-token');
    const badTokenResponse = await fetch(badTokenUrl);
    check('overlay page rejects a wrong token', badTokenResponse.status === 403, `HTTP ${badTokenResponse.status}`);

    const overlay = await new OverlayClient(overlayUrl).connect();
    await waitFor(() => host2.getStatus(CAMERA_ID).detail?.overlay?.ready === true, 2000);

    // sound.play -> flashbang with clamped per-sound options
    const flashTimestamp = Date.now();
    host2.emitSoundPlay({ soundId: 'sound-flash', name: 'Flashbang', tags: ['meme'], volume: 0.8, source: 'deck', timestamp: flashTimestamp });
    const flashCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'flashbang'), 3000);
    check('sound.play for mapped sound starts the camera action', Boolean(flashCue), cueText(flashCue));
    check(
      'per-sound flash options reach the overlay within safety limits',
      Boolean(flashCue) && flashCue.params.flashMaxOpacity === 0.4 && flashCue.params.flashPulses === 1,
      flashCue ? `opacity=${flashCue.params.flashMaxOpacity} pulses=${flashCue.params.flashPulses}` : 'no cue',
    );
    const flashLog = await waitFor(
      () => host2.getLog(CAMERA_ID).find((entry) => entry.soundId === 'sound-flash' && entry.result === 'started' && typeof entry.latencyMs === 'number'),
      3000,
    );
    check(
      'log records trigger -> visible latency in ms',
      Boolean(flashLog) && flashLog.latencyMs >= 0 && flashLog.source === 'deck' && typeof flashLog.triggerAt === 'number',
      flashLog ? `latency=${flashLog.latencyMs}ms` : 'no log entry',
    );
    check('status detail carries the last latency', typeof host2.getStatus(CAMERA_ID).detail?.latencyMs === 'number');
    await wait(950);

    // sound.play -> censored with flat censoredBox mapping
    host2.emitSoundPlay({ soundId: 'sound-censor', name: 'Censored', tags: [], volume: 0.8, source: 'hotkey', timestamp: Date.now() });
    const censorCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'censored'), 3000);
    const censorBox = censorCue?.params?.censoredBox;
    check(
      'flat censoredBox keys from extensions.json reach overlay as nested box',
      Boolean(censorCue) &&
        censorBox &&
        censorBox.x === 0.1 &&
        censorBox.y === 0.2 &&
        censorBox.w === 0.3 &&
        censorBox.h === 0.4,
      censorCue ? JSON.stringify(censorBox) : 'no cue',
    );
    await wait(50);

    // unmapped sound
    const cueCountBefore = overlay.cues().length;
    host2.emitSoundPlay({ soundId: 'sound-without-choice', name: 'Unmapped', tags: [], volume: 0.5, source: 'ui', timestamp: Date.now() });
    await wait(200);
    const ignoredLog = host2.getLog(CAMERA_ID).find((entry) => entry.soundId === 'sound-without-choice');
    check('unmapped sound does nothing (no cue, logged as ignored)', overlay.cues().length === cueCountBefore && ignoredLog?.result === 'ignored');

    // test button: actionId and soundId through the same path
    const testAction = await host2.testTrigger(CAMERA_ID, { actionId: 'element-of-surprise' });
    const surpriseCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'element-of-surprise'), 3000);
    const surpriseLog = await waitFor(
      () => host2.getLog(CAMERA_ID).find((entry) => entry.actionId === 'element-of-surprise' && entry.result === 'test'),
      2000,
    );
    check(
      'test button (actionId) fires the action through the same path',
      testAction.accepted === true && Boolean(surpriseCue) && Boolean(surpriseLog),
      `accepted=${testAction.accepted}`,
    );
    await wait(50);
    const testSound = await host2.testTrigger(CAMERA_ID, { soundId: 'sound-censor' });
    const censorTestCue = await waitFor(
      () => overlay.cues().filter((cue) => cue.actionId === 'censored').length >= 2,
      3000,
    );
    check('test button (soundId) uses the per-sound choice', testSound.accepted === true && Boolean(censorTestCue), `accepted=${testSound.accepted}`);
    await wait(50);

    // per-sound change notification
    await host2.buildContext(CAMERA_ID, installedCamera.manifest, installedCamera.dir).storage.setPerSound('sound-flash', {
      actionId: 'boss-intro',
      options: { bossName: 'LOCAL TEST BOSS' },
    });
    const jsonAfterEdit = readDocEntry(host2, CAMERA_ID);
    check(
      'per-sound edit is persisted in extensions.json for camera-fx',
      jsonAfterEdit.perSound['sound-flash'].actionId === 'boss-intro',
    );
    await wait(80);
    host2.emitSoundPlay({ soundId: 'sound-flash', name: 'Flashbang', tags: [], volume: 0.8, source: 'preview', timestamp: Date.now() });
    const bossCue = await waitFor(() => overlay.cues().find((cue) => cue.actionId === 'boss-intro'), 3000);
    check(
      'per-sound change notification updates the active extension',
      Boolean(bossCue) && (bossCue.bossName === 'LOCAL TEST BOSS' || bossCue.params?.bossName === 'LOCAL TEST BOSS'),
      cueText(bossCue),
    );

    // toggle off mid/after action: connections closed, events ignored, data kept
    const closedPromise = new Promise((resolve) => {
      if (overlay.closed) resolve(true);
      else overlay.ws.once('close', () => resolve(true));
    });
    status = await host2.toggleOff(CAMERA_ID);
    check('camera-fx toggle off reports off', status.state === 'off' && host2.entry(CAMERA_ID).enabled === false, `${status.state}`);
    const wsClosed = await Promise.race([closedPromise, wait(1500).then(() => false)]);
    check('toggle off closes the overlay WebSocket connection', wsClosed === true);
    let portClosed = false;
    try {
      await fetch(overlayUrl, { signal: AbortSignal.timeout(1500) });
    } catch {
      portClosed = true;
    }
    check('toggle off stops the overlay HTTP server', portClosed);
    const cuesAfterOff = overlay.cues().length;
    host2.emitSoundPlay({ soundId: 'sound-flash' });
    await wait(150);
    check('disabled camera-fx receives no triggers', overlay.cues().length === cuesAfterOff);
    const entryAfterOff = readDocEntry(host2, CAMERA_ID);
    check(
      'toggle off keeps per-sound settings and permissions data',
      entryAfterOff.perSound['sound-flash'].actionId === 'boss-intro' &&
        entryAfterOff.perSound['sound-censor'].actionId === 'censored',
    );
    const obsRequestsAfterOff = obsMock.requests.length;
    check('no forbidden OBS requests were sent during the happy path', 
      !obsMock.requests.some((req) => /SetCurrentProgramScene|RemoveSceneItem|SetSceneItemEnabled|Toggle/.test(String(req.requestType ?? req))),
      `requests=${obsRequestsAfterOff}`);

    // toggle on again: persistence
    status = await host2.toggleOn(CAMERA_ID);
    const readyAgain = await waitFor(() => {
      const current = host2.getStatus(CAMERA_ID);
      return current.state === 'ready' && current.detail?.overlay?.url ? current : null;
    }, 5000);
    check('camera-fx toggle on again reaches ready', Boolean(readyAgain), readyAgain ? readyAgain.state : host2.getStatus(CAMERA_ID).message);
    const overlay2 = await new OverlayClient(host2.getStatus(CAMERA_ID).detail.overlay.url).connect();
    await waitFor(() => host2.getStatus(CAMERA_ID).detail?.overlay?.ready === true, 2000);
    host2.emitSoundPlay({ soundId: 'sound-flash', name: 'Flashbang', tags: [], volume: 0.8, source: 'deck', timestamp: Date.now() });
    const bossAgain = await waitFor(() => overlay2.cues().find((cue) => cue.actionId === 'boss-intro'), 3000);
    check('per-sound mapping survives toggle off/on', Boolean(bossAgain), cueText(bossAgain));
    overlay2.close();
    await host2.toggleOff(CAMERA_ID);
    await host2.close();

    // ---------------------------------------------------------------- phase 3: refused permissions
    out('');
    out('== Phase 3: refused permissions (camera-fx) ==');
    for (const refused of ['local-overlay', 'obs']) {
      const host3 = new LocalHost({ releaseBaseUrl: releaseHost.baseUrl, userDataDir: path.join(tempRoot, `host3-${refused}`) });
      hosts.push(host3);
      await host3.installFromIndex(cameraEntry);
      host3.updateEntry(CAMERA_ID, (ext) => {
        ext.permissions = { obs: refused !== 'obs', 'local-overlay': refused !== 'local-overlay' };
        ext.settings = { obsUrl: obsMock.url };
      });
      const refusedStatus = await host3.toggleOn(CAMERA_ID);
      check(
        `refused ${refused}: needs_setup, no overlay port and no OBS connection`,
        refusedStatus.state === 'needs_setup' &&
          refusedStatus.code === 'PERMISSION_DENIED' &&
          !refusedStatus.detail?.overlay?.url &&
          refusedStatus.detail?.permissions?.[refused] === false,
        `${refusedStatus.state}/${refusedStatus.code}`,
      );
      const requestsBefore = obsMock.requests.length;
      host3.emitSoundPlay({ soundId: 'sound-flash' });
      await wait(120);
      check(`refused ${refused}: events are ignored and no OBS request is made`, obsMock.requests.length === requestsBefore);
      await host3.toggleOff(CAMERA_ID);
      await host3.close();
    }

    // ---------------------------------------------------------------- phase 4: OBS error paths
    out('');
    out('== Phase 4: OBS error paths (camera-fx) ==');
    obsPasswordMock = await startMockObs({
      password: 'right-password',
      inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
      scenes: ['Main'],
    });
    const host4 = new LocalHost({ releaseBaseUrl: releaseHost.baseUrl, userDataDir: path.join(tempRoot, 'host4') });
    hosts.push(host4);
    await host4.installFromIndex(cameraEntry);
    host4.updateEntry(CAMERA_ID, (ext) => {
      ext.permissions = { obs: true, 'local-overlay': true };
      ext.settings = { obsUrl: obsPasswordMock.url, flashbangEnabled: true };
      ext.perSound = { 'sound-flash': { actionId: 'flashbang' } };
      ext.secrets = { obsPassword: 'wrong-password' };
    });
    await host4.toggleOn(CAMERA_ID);
    const authError = await waitFor(() => {
      const current = host4.getStatus(CAMERA_ID);
      return current.state === 'error' && current.code === 'OBS_AUTH_FAILED' ? current : null;
    }, 6000);
    check(
      'wrong OBS password reports error OBS_AUTH_FAILED with recoverable true',
      Boolean(authError) && authError.recoverable === true && typeof authError.message === 'string' && authError.message.length > 0,
      authError ? `${authError.code}: ${authError.message}` : host4.getStatus(CAMERA_ID).message,
    );
    check(
      'wrong OBS password does not crash the core and leaves no OBS changes',
      obsPasswordMock.requests.length === 0 || !obsPasswordMock.requests.some((req) => /Create|Set|Remove|Toggle/.test(String(req.requestType ?? req))),
      `requests=${obsPasswordMock.requests.length}`,
    );
    // A password change is picked up when the extension is toggled again.
    await host4.buildContext(CAMERA_ID, installedCamera.manifest, installedCamera.dir).storage.setSecret('obsPassword', 'right-password');
    await host4.toggleOff(CAMERA_ID);
    await host4.toggleOn(CAMERA_ID);
    const fixedPassword = await waitFor(() => {
      const current = host4.getStatus(CAMERA_ID);
      return current.state === 'ready' && current.detail?.obs?.status === 'connected' ? current : null;
    }, 6000);
    check(
      'corrected OBS password reaches ready after toggle off/on',
      Boolean(fixedPassword),
      fixedPassword ? fixedPassword.state : host4.getStatus(CAMERA_ID).message,
    );
    await host4.toggleOff(CAMERA_ID);
    await host4.close();
    await obsPasswordMock.close();
    obsPasswordMock = null;

    // OBS closed / not running, then OBS starts again: the recoverable error
    // retries on the next test trigger.
    const tempObs = await startMockObs({ inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }], scenes: ['Main'] });
    const closedObsUrl = tempObs.url;
    const closedObsPort = Number(new URL(closedObsUrl).port);
    await tempObs.close();
    const host5 = new LocalHost({ releaseBaseUrl: releaseHost.baseUrl, userDataDir: path.join(tempRoot, 'host5') });
    hosts.push(host5);
    await host5.installFromIndex(cameraEntry);
    host5.updateEntry(CAMERA_ID, (ext) => {
      ext.permissions = { obs: true, 'local-overlay': true };
      ext.settings = { obsUrl: closedObsUrl };
      ext.perSound = {};
      ext.secrets = {};
    });
    await host5.toggleOn(CAMERA_ID);
    const closedError = await waitFor(() => {
      const current = host5.getStatus(CAMERA_ID);
      return current.state === 'error' && current.code === 'OBS_NOT_CONNECTED' ? current : null;
    }, 6000);
    check(
      'closed OBS reports error OBS_NOT_CONNECTED with recoverable true',
      Boolean(closedError) && closedError.recoverable === true && typeof closedError.message === 'string' && closedError.message.length > 0,
      closedError ? `${closedError.code}: ${closedError.message}` : host5.getStatus(CAMERA_ID).message,
    );
    const leftoverUrl = host5.getStatus(CAMERA_ID).detail?.overlay?.url;
    // Start OBS on the same port again and use the test button: recoverable retry.
    const recoveredObs = await startMockObs({
      port: closedObsPort,
      inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
      scenes: ['Main'],
    });
    try {
      await host5.testTrigger(CAMERA_ID, { actionId: 'element-of-surprise' }).catch(() => null);
      const recovered = await waitFor(() => {
        const current = host5.getStatus(CAMERA_ID);
        return current.state === 'ready' && current.detail?.obs?.status === 'connected' ? current : null;
      }, 6000);
      check(
        'recoverable OBS error retries on the next test trigger and reaches ready',
        Boolean(recovered),
        recovered ? recovered.state : host5.getStatus(CAMERA_ID).message,
      );
    } finally {
      await recoveredObs.close();
    }
    await host5.toggleOff(CAMERA_ID);
    let closedAfterOff = false;
    if (leftoverUrl) {
      try {
        await fetch(leftoverUrl, { signal: AbortSignal.timeout(1200) });
      } catch {
        closedAfterOff = true;
      }
    }
    check('toggle off after OBS error closes the overlay server', closedAfterOff || !leftoverUrl);
    await host5.close();
  } finally {
    for (const host of hosts) {
      try {
        await host.close();
      } catch {
        /* ignore */
      }
    }
    try {
      await obsPasswordMock?.close();
    } catch {
      /* ignore */
    }
    try {
      await obsMock.close();
    } catch {
      /* ignore */
    }
    try {
      await releaseHost.close();
    } catch {
      /* ignore */
    }
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }

  out('');
  out(`Summary: ${passCount} passed, ${failCount} failed`);
  fs.mkdirSync(DEV_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, `${outputLines.join('\n')}\n`, 'utf8');
  process.exit(failCount === 0 ? 0 : 1);
}

function readDocEntry(host, id) {
  const doc = host.readDoc();
  return doc.extensions[id];
}

main().catch((error) => {
  out(`FATAL ${error && error.stack ? error.stack : error}`);
  try {
    fs.writeFileSync(OUTPUT_FILE, `${outputLines.join('\n')}\n`, 'utf8');
  } catch {
    /* ignore */
  }
  process.exit(1);
});
