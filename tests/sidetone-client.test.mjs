import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { WebSocketServer } from 'ws';

const require = createRequire(import.meta.url);
const {
  SidetoneClient,
  readSidetoneData,
  resolveSidetoneDataDir,
} = require('../dist/host/sidetone-client.js');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitFor(predicate, ms = 2500, label = 'condition') {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value;
      try {
        value = predicate();
      } catch {
        value = false;
      }
      if (value) return resolve(value);
      if (Date.now() - started > ms) return reject(new Error(`timed out waiting for ${label}`));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function once(emitter, event, ms = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new Error(`timed out waiting for event ${event}`));
    }, ms);
    const handler = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    emitter.once(event, handler);
  });
}

async function fakeBridge() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const port = wss.address().port;
  const clients = [];
  const requests = [];
  const messages = [];
  wss.on('connection', (ws, req) => {
    requests.push(req.url ?? '');
    clients.push(ws);
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        /* ignore */
      }
    });
  });
  return {
    port,
    wss,
    clients,
    requests,
    messages,
    send: (message) => {
      for (const ws of clients) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      }
    },
    close: async () => {
      for (const ws of clients) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
      }
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sidetone-client-'));
}

function writeBridgeFile(dir, port, token) {
  fs.writeFileSync(
    path.join(dir, 'deck-bridge.json'),
    JSON.stringify({ port, token, pid: process.pid }),
    'utf8',
  );
}

test('connect, token in the query, and every bridge message reaches an event', async () => {
  const dir = tempDir();
  const server = await fakeBridge();
  writeBridgeFile(dir, server.port, 'secret-token');
  const client = new SidetoneClient({ homeDir: dir, reconnectMs: 30 });
  try {
    const connected = once(client, 'connected');
    client.start();
    await connected;
    assert.equal(client.connected, true);
    await waitFor(() => server.requests.length === 1, 2000, 'bridge connection');
    assert.match(server.requests[0], /token=secret-token/);
    assert.match(server.requests[0], /role=camera-fx/);

    const cue = once(client, 'deck-cue');
    server.send({ type: 'deck-cue', id: 'c1', soundId: 's1', control: 'key-0' });
    assert.equal((await cue).soundId, 's1');

    client.send({ type: 'cue-result', id: 'c1', accepted: true });
    await waitFor(() => server.messages.some((m) => m.type === 'cue-result' && m.id === 'c1'));

    const go = once(client, 'deck-go');
    server.send({ type: 'deck-go', id: 'c1' });
    assert.equal((await go).id, 'c1');

    const cancel = once(client, 'deck-cancel');
    server.send({ type: 'deck-cancel', id: 'c1' });
    assert.equal((await cancel).id, 'c1');

    const panic = once(client, 'panic');
    server.send({ type: 'panic' });
    assert.equal((await panic).type, 'panic');

    const welcome = once(client, 'welcome');
    server.send({ type: 'welcome', version: 1 });
    assert.equal((await welcome).version, 1);
  } finally {
    client.stop();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the client waits for the bridge file and reconnects after a server restart', async () => {
  const dir = tempDir();
  const client = new SidetoneClient({ homeDir: dir, reconnectMs: 40 });
  let first = null;
  let second = null;
  try {
    client.start();
    await delay(90);
    assert.equal(client.connected, false, 'no token file means no connection yet');
    assert.doesNotThrow(() => client.send({ type: 'play-sound', soundId: 'ding' }));

    first = await fakeBridge();
    writeBridgeFile(dir, first.port, 'token-one');
    await waitFor(() => client.connected, 2500, 'first connection');
    await waitFor(() => first.requests.length === 1);
    assert.match(first.requests[0], /token=token-one/);

    const disconnected = once(client, 'disconnected');
    await first.close();
    first = null;
    await disconnected;
    assert.equal(client.connected, false);

    second = await fakeBridge();
    writeBridgeFile(dir, second.port, 'token-two');
    await waitFor(() => client.connected, 2500, 'second connection');
    await waitFor(() => second.requests.length === 1);
    assert.match(second.requests[0], /token=token-two/);
  } finally {
    client.stop();
    if (first) await first.close();
    if (second) await second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readSidetoneData reads library and deck read-only and collects used sound ids', () => {
  const dir = tempDir();
  try {
    const libraryText = JSON.stringify({
      version: 1,
      sounds: [
        { id: 's1', name: 'Flashbang', emoji: '💥', color: '#ff0000' },
        { id: 's2', name: 'Naruto' },
        { id: '', name: 'broken entry without id' },
        { name: 'entry without id' },
      ],
    });
    const deckText = JSON.stringify({
      version: 6,
      pages: [
        { name: 'Main', keys: ['s1', 'folder:f1', 'nav:next', 's2', ''] },
        { keys: ['s3', 's1'] },
      ],
      folders: [{ id: 'f1', name: 'Taunts', sounds: ['s4', 's2', ''] }],
      page: 9,
      side: ['s5', '', 's1'],
      encoders: ['s6', '', ''],
    });
    fs.writeFileSync(path.join(dir, 'library.json'), libraryText);
    fs.writeFileSync(path.join(dir, 'deck.json'), deckText);

    const data = readSidetoneData(dir);
    assert.equal(data.libraryLoaded, true);
    assert.deepEqual(data.sounds, [
      { id: 's1', name: 'Flashbang', emoji: '💥', color: '#ff0000' },
      { id: 's2', name: 'Naruto' },
    ]);
    assert.ok(data.deck);
    assert.equal(data.deck.pages.length, 2);
    assert.equal(data.deck.pages[1].name, 'Page 2');
    assert.equal(data.deck.page, 1, 'page is clamped to the last page');
    assert.deepEqual(data.deck.folders[0], {
      id: 'f1',
      name: 'Taunts',
      sounds: ['s4', 's2', ''],
    });
    assert.deepEqual(data.usedSoundIds.sort(), ['s1', 's2', 's3', 's4', 's5', 's6']);
    assert.equal(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'), libraryText, 'read-only');
    assert.equal(fs.readFileSync(path.join(dir, 'deck.json'), 'utf8'), deckText, 'read-only');
    assert.equal(resolveSidetoneDataDir(dir), path.resolve(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing or broken SideTone files return safe empty data', () => {
  const dir = tempDir();
  try {
    assert.deepEqual(readSidetoneData(dir), {
      sounds: [],
      deck: null,
      libraryLoaded: false,
      usedSoundIds: [],
    });
    fs.writeFileSync(path.join(dir, 'library.json'), '{ broken');
    fs.writeFileSync(path.join(dir, 'deck.json'), 'not json at all');
    assert.deepEqual(readSidetoneData(dir), {
      sounds: [],
      deck: null,
      libraryLoaded: false,
      usedSoundIds: [],
    });
    assert.deepEqual(readSidetoneData(path.join(dir, 'does-not-exist')), {
      sounds: [],
      deck: null,
      libraryLoaded: false,
      usedSoundIds: [],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
