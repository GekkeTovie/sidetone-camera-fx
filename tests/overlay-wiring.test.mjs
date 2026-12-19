// Regression test for the overlay boot wiring: overlay.js must give the
// controller a send callback that writes prepared/started/done to its
// WebSocket. Without it the host times out preparing every real OBS cue.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const overlaySource = fs.readFileSync(path.resolve('src/overlay/overlay.js'), 'utf8');

test('overlay boot wires controller send to the overlay WebSocket', () => {
  const sent = [];
  const controllerOptions = [];
  let socket = null;
  let closed = false;

  const fakeEngine = {
    createController(options) {
      controllerOptions.push(options);
      return {
        handleMessage() {},
        handleSocketClose() {},
        panic() {},
        stop() {},
      };
    },
    connectOverlaySocket(params) {
      assert.equal(typeof params.controller.handleMessage, 'function');
      socket = {
        readyState: 1,
        send(data) {
          sent.push(JSON.parse(data));
        },
        close() {
          closed = true;
        },
      };
      return socket;
    },
  };

  const noop = () => {};
  const ctx = {
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: () => ({ width: 10 }),
    setTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    clip: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
  };
  const canvas = {
    width: 1280,
    height: 720,
    getContext: () => ctx,
  };

  const sandbox = {
    console,
    Math,
    Date,
    Promise,
    Error,
    Number,
    String,
    Array,
    Object,
    JSON,
    Set,
    Map,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
    Image: class {
      set src(_value) {}
    },
    document: {
      getElementById: (id) => (id === 'fxCanvas' ? canvas : null),
      createElement: () => ({ getContext: () => ctx }),
    },
    CameraFxEngine: fakeEngine,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = {
    location: { search: '?token=test-token', host: '127.0.0.1:5555', protocol: 'http:' },
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: noop,
  };

  vm.runInNewContext(overlaySource, sandbox, { filename: 'overlay.js' });

  assert.equal(controllerOptions.length, 1, 'boot creates one controller');
  const options = controllerOptions[0];
  assert.equal(typeof options.send, 'function', 'controller must receive a send callback');
  assert.ok(socket, 'boot connects the overlay socket');

  options.send({ type: 'prepared', id: 'cue-1' });
  options.send({ type: 'started', id: 'cue-1' });
  assert.deepEqual(sent, [
    { type: 'prepared', id: 'cue-1' },
    { type: 'started', id: 'cue-1' },
  ]);

  // A closed socket must swallow sends without throwing.
  socket.readyState = 3;
  assert.doesNotThrow(() => options.send({ type: 'done', id: 'cue-1' }));
  assert.equal(sent.length, 2);
  assert.equal(closed, false);
});
