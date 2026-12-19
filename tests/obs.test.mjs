import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { startMockObs, TINY_JPEG_DATA_URL } from '../scripts/mock-obs.mjs';

const require = createRequire(import.meta.url);
const { ObsClient, obsAuth } = require('../dist/host/obs-client.js');
const { ObsManager } = require('../dist/host/obs-manager.js');

const FORBIDDEN = ['SetCurrentProgramScene', 'RemoveSceneItem'];

function forbiddenSent(requests) {
  return requests.filter(
    (entry) =>
      FORBIDDEN.includes(entry.requestType) ||
      (/^Toggle/.test(entry.requestType) && entry.requestType !== 'GetVersion'),
  );
}

async function withMock(options, fn) {
  const mock = await startMockObs(options);
  const clients = [];
  const makeClient = (clientOptions) => {
    const client = new ObsClient(clientOptions);
    clients.push(client);
    return client;
  };
  try {
    await fn({ mock, makeClient });
  } finally {
    for (const client of clients) client.disconnect();
    await mock.close();
  }
}

async function settle(ms = 25) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test('obsAuth matches the OBS WebSocket 5 formula', () => {
  const value = obsAuth('secret', 'c2FsdA==', 'Y2hhbGxlbmdl');
  assert.equal(typeof value, 'string');
  assert.equal(Buffer.from(value, 'base64').length, 32);
  assert.notEqual(value, obsAuth('other', 'c2FsdA==', 'Y2hhbGxlbmdl'));
});

test('client connects without a password and reads GetVersion', async () => {
  await withMock({}, async ({ mock, makeClient }) => {
    const client = makeClient();
    const events = [];
    client.on('connected', () => events.push('connected'));
    client.on('disconnected', () => events.push('disconnected'));
    await client.connect(mock.url);
    assert.equal(client.connected, true);
    const version = await client.request('GetVersion');
    assert.equal(version.obsWebSocketVersion, '5.5.2');
    assert.equal(version.obsVersion, '30.2.3-mock');
    assert.deepEqual(events, ['connected']);
    client.disconnect();
    await settle();
    assert.equal(client.connected, false);
    assert.deepEqual(events, ['connected', 'disconnected']);
  });
});

test('client authenticates with the right password and rejects the wrong one', async () => {
  await withMock({ password: 'hunter2' }, async ({ mock, makeClient }) => {
    const wrong = makeClient();
    await assert.rejects(() => wrong.connect(mock.url, 'nope'), /4009|Authentication|closed/);
    assert.equal(wrong.connected, false);

    const right = makeClient();
    await right.connect(mock.url, 'hunter2');
    assert.equal(right.connected, true);
    const version = await right.request('GetVersion');
    assert.equal(version.obsVersion, '30.2.3-mock');
  });
});

test('a failed request rejects with the OBS comment and code', async () => {
  await withMock({}, async ({ mock, makeClient }) => {
    const client = makeClient();
    await client.connect(mock.url);
    mock.failNext('GetVersion', 'mock says no', 601);
    await assert.rejects(
      () => client.request('GetVersion'),
      (error) => /mock says no/.test(error.message) && error.code === 601,
    );
    // The client still works after a failed request.
    const version = await client.request('GetVersion');
    assert.equal(version.obsVersion, '30.2.3-mock');
  });
});

test('a request times out and an unreachable port fails cleanly', async () => {
  await withMock(
    { screenshotDelayMs: 150, inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }] },
    async ({ mock, makeClient }) => {
      const client = makeClient({ requestTimeoutMs: 40 });
      await client.connect(mock.url);
      await assert.rejects(() => client.request('GetSourceScreenshot', { sourceName: 'Webcam' }), /timed out/);
    },
  );
  const client = new ObsClient({ connectTimeoutMs: 200 });
  await assert.rejects(() => client.connect('ws://127.0.0.1:1'), /ECONNREFUSED|connect|closed/i);
});

test('manager connects, reports status and controls the virtual camera', async () => {
  await withMock({ virtualCam: false }, async ({ mock, makeClient }) => {
    const manager = new ObsManager(makeClient());
    const status = await manager.connect(mock.url, '');
    assert.equal(status.status, 'connected');
    assert.equal(status.obsWebSocketVersion, '5.5.2');
    assert.equal(status.obsVersion, '30.2.3-mock');
    assert.equal(status.virtualCam, false);
    assert.equal(manager.status().status, 'connected');

    assert.equal(await manager.getVirtualCamStatus(), false);
    await manager.startVirtualCam();
    assert.equal(await manager.getVirtualCamStatus(), true);
    assert.equal(manager.status().virtualCam, true);
    await manager.stopVirtualCam();
    assert.equal(await manager.getVirtualCamStatus(), false);
    assert.ok(mock.requests.some((entry) => entry.requestType === 'StartVirtualCam'));
  });
});

test('manager reports a clean error status when OBS is not reachable', async () => {
  const manager = new ObsManager(new ObsClient({ connectTimeoutMs: 200 }));
  const status = await manager.connect('ws://127.0.0.1:1');
  assert.equal(status.status, 'error');
  assert.match(status.message, /ECONNREFUSED|connect|closed/i);
});

test('ensureSetup creates the scene, camera and overlay once and reuses them', async () => {
  await withMock({ scenes: ['Main'], inputs: [] }, async ({ mock, makeClient }) => {
    const manager = new ObsManager(makeClient());
    await manager.connect(mock.url);
    const options = {
      scene: 'SideTone Camera FX',
      cameraSource: '',
      overlayInputName: 'SideTone Camera FX Overlay',
      overlayUrl: 'http://127.0.0.1:4567/overlay.html?token=abc',
      width: 1280,
      height: 720,
    };
    const first = await manager.ensureSetup(options);
    assert.equal(first.sceneName, 'SideTone Camera FX');
    assert.equal(first.sceneCreated, true);
    assert.equal(first.cameraSource, 'SideTone Camera');
    assert.equal(first.overlayCreated, true);
    assert.ok(first.cameraItemId > 0);
    assert.ok(first.overlayItemId > 0);
    assert.notEqual(first.cameraItemId, first.overlayItemId);

    const state = mock.getState();
    assert.ok(state.scenes.includes('SideTone Camera FX'));
    const overlayInput = state.inputs.find((input) => input.inputName === 'SideTone Camera FX Overlay');
    assert.equal(overlayInput.inputKind, 'browser_source');
    assert.equal(overlayInput.inputSettings.url, options.overlayUrl);
    assert.equal(overlayInput.inputSettings.width, 1280);
    assert.equal(overlayInput.inputSettings.height, 720);
    assert.equal(overlayInput.inputSettings.fps_custom, true);
    assert.equal(overlayInput.inputSettings.fps, 60);
    assert.equal(overlayInput.inputSettings.shutdown, false);
    assert.equal(overlayInput.inputSettings.restart_when_active, false);

    const items = state.sceneItems['SideTone Camera FX'];
    assert.deepEqual(
      items.map((item) => item.sourceName),
      ['SideTone Camera', 'SideTone Camera FX Overlay'],
      'camera at the bottom, overlay on top',
    );
    assert.equal(items[0].sceneItemEnabled, true, 'the camera stays enabled');

    const createCalls = mock.requests.filter((entry) => entry.requestType === 'CreateInput');
    assert.equal(createCalls.length, 2);

    const second = await manager.ensureSetup({
      ...options,
      overlayUrl: 'http://127.0.0.1:4567/overlay.html?token=new',
    });
    assert.equal(second.sceneCreated, false);
    assert.equal(second.cameraSource, 'SideTone Camera');
    assert.equal(second.overlayCreated, false);
    assert.equal(second.overlayItemId, first.overlayItemId);
    const after = mock.getState();
    assert.equal(after.inputs.length, 2, 'no duplicate inputs');
    assert.equal(after.sceneItems['SideTone Camera FX'].length, 2, 'no duplicate scene items');
    const overlayAfter = after.inputs.find((input) => input.inputName === 'SideTone Camera FX Overlay');
    assert.match(overlayAfter.inputSettings.url, /token=new/, 'the new URL is applied');
    assert.equal(after.sceneItems['SideTone Camera FX'][1].sourceName, 'SideTone Camera FX Overlay');
    assert.equal(forbiddenSent(mock.requests).length, 0, 'no program-scene or destructive requests');
  });
});

test('ensureSetup reuses an existing camera source and puts the overlay above it', async () => {
  await withMock(
    {
      scenes: ['Main', 'SideTone Camera FX'],
      inputs: [{ inputName: 'Webcam', inputKind: 'dshow_input' }],
      sceneItems: { 'SideTone Camera FX': ['SideTone Camera FX Overlay', 'Webcam'] },
    },
    async ({ mock, makeClient }) => {
      // Pre-existing scene with the overlay below the camera: setup must lift it.
      const manager = new ObsManager(makeClient());
      await manager.connect(mock.url);
      const result = await manager.ensureSetup({
        scene: 'SideTone Camera FX',
        cameraSource: 'Webcam',
        overlayInputName: 'SideTone Camera FX Overlay',
        overlayUrl: 'http://127.0.0.1:1/overlay.html?token=t',
        width: 1280,
        height: 720,
      });
      assert.equal(result.sceneCreated, false);
      assert.equal(result.cameraSource, 'Webcam');
      assert.equal(result.overlayCreated, true);
      const state = mock.getState();
      const items = state.sceneItems['SideTone Camera FX'];
      assert.equal(items[0].sourceName, 'Webcam');
      assert.equal(items.at(-1).sourceName, 'SideTone Camera FX Overlay');
      assert.equal(state.inputs.find((input) => input.inputName === 'Webcam').inputKind, 'dshow_input');
      assert.ok(
        mock.requests.some((entry) => entry.requestType === 'SetSceneItemIndex'),
        'ordering uses SetSceneItemIndex',
      );
      assert.equal(forbiddenSent(mock.requests).length, 0);
    },
  );
});

test('ensureSetup picks the first camera-kind input when no camera name is configured', async () => {
  await withMock(
    {
      scenes: ['Main'],
      inputs: [
        { inputName: 'Mic/Aux', inputKind: 'wasapi_input_capture' },
        { inputName: 'Face Cam', inputKind: 'dshow_input' },
        { inputName: 'Screen', inputKind: 'monitor_capture' },
      ],
    },
    async ({ mock, makeClient }) => {
      const manager = new ObsManager(makeClient());
      await manager.connect(mock.url);
      const candidates = await manager.findCameraCandidates();
      assert.deepEqual(candidates, [{ name: 'Face Cam', kind: 'dshow_input' }]);
      const result = await manager.ensureSetup({
        scene: 'SideTone Camera FX',
        cameraSource: '',
        overlayInputName: 'SideTone Camera FX Overlay',
        overlayUrl: 'http://127.0.0.1:1/o',
        width: 1280,
        height: 720,
      });
      assert.equal(result.cameraSource, 'Face Cam');
      assert.equal(mock.getState().inputs.length, 4, 'only the overlay input was added');
    },
  );
});

test('screenshot, screenshot failure and refresh browser source', async () => {
  await withMock(
    {
      scenes: ['Main'],
      inputs: [
        { inputName: 'Webcam', inputKind: 'dshow_input' },
        { inputName: 'SideTone Camera FX Overlay', inputKind: 'browser_source' },
      ],
    },
    async ({ mock, makeClient }) => {
      const manager = new ObsManager(makeClient());
      await manager.connect(mock.url);
      const shot = await manager.captureSourceScreenshot('Webcam', 960);
      assert.equal(shot, TINY_JPEG_DATA_URL);
      const call = mock.requests.filter((entry) => entry.requestType === 'GetSourceScreenshot').at(-1);
      assert.deepEqual(call.requestData, {
        sourceName: 'Webcam',
        imageFormat: 'jpeg',
        imageWidth: 960,
        imageCompressionQuality: 85,
      });
      await assert.rejects(() => manager.captureSourceScreenshot(''), /No camera source/);
      await assert.rejects(() => manager.captureSourceScreenshot('Missing'), /Source not found/);

      mock.setScreenshotError('camera busy');
      await assert.rejects(() => manager.captureSourceScreenshot('Webcam'), /camera busy/);

      await manager.refreshBrowserSource('SideTone Camera FX Overlay');
      const refresh = mock.requests.filter((entry) => entry.requestType === 'PressInputPropertiesButton').at(-1);
      assert.equal(refresh.requestData.propertyName, 'refreshnocache');
      assert.equal(refresh.requestData.inputName, 'SideTone Camera FX Overlay');
    },
  );
});

test('a late response after disconnect is rejected and pending requests are cleaned up', async () => {
  await withMock({ screenshotDelayMs: 200 }, async ({ mock, makeClient }) => {
    const client = makeClient({ requestTimeoutMs: 1000 });
    await client.connect(mock.url);
    const pending = client.request('GetSourceScreenshot', { sourceName: 'Webcam' });
    mock.dropClients();
    await assert.rejects(() => pending, /closed|not connected/i);
    assert.equal(client.connected, false);
  });
});
