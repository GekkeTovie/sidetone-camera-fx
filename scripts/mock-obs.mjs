/**
 * Mock OBS WebSocket 5.x server for tests and local dry runs.
 *
 * Implements the handshake (with optional password), the small safe request set
 * used by ObsManager, and failure injection. It is not a real OBS.
 */
import { WebSocketServer } from 'ws';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A tiny valid 1x1 JPEG used as the camera screenshot. */
export const TINY_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

function authString(password, salt, challenge) {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

function reindex(items) {
  items.forEach((item, index) => {
    item.sceneItemIndex = index;
  });
}

function fail(code, comment) {
  return { ok: false, code, comment };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export async function startMockObs(options = {}) {
  const password = typeof options.password === 'string' ? options.password : '';
  const state = {
    virtualCam: options.virtualCam === true,
    scenes: [...(options.scenes ?? ['Main'])],
    inputs: (options.inputs ?? []).map((input) => ({
      inputName: input.inputName,
      inputKind: input.inputKind ?? 'dshow_input',
      inputSettings: clone(input.inputSettings ?? {}),
    })),
    sceneItems: {},
    screenshotDataUrl: options.screenshotDataUrl ?? TINY_JPEG_DATA_URL,
    nextSceneItemId: 1,
    nextInputId: 1,
  };
  for (const scene of state.scenes) state.sceneItems[scene] = [];
  for (const [scene, entries] of Object.entries(options.sceneItems ?? {})) {
    if (!state.sceneItems[scene] || !Array.isArray(entries)) continue;
    entries.forEach((entry, index) => {
      const sourceName = typeof entry === 'string' ? entry : entry.sourceName;
      state.sceneItems[scene].push({
        sourceName,
        sceneItemId: state.nextSceneItemId++,
        sceneItemIndex: index,
        sceneItemEnabled: typeof entry === 'object' ? entry.sceneItemEnabled !== false : true,
      });
    });
  }

  const requests = [];
  const failNextMap = new Map();
  const sockets = new Set();
  let screenshotDelayMs = Number(options.screenshotDelayMs ?? 0);

  function addSceneItem(sceneName, sourceName, enabled = true) {
    const items = state.sceneItems[sceneName];
    if (!items) return null;
    const item = {
      sourceName,
      sceneItemId: state.nextSceneItemId++,
      sceneItemIndex: items.length,
      sceneItemEnabled: enabled !== false,
    };
    items.push(item);
    reindex(items);
    return item;
  }

  function findInput(name) {
    return state.inputs.find((input) => input.inputName === name) ?? null;
  }

  function findSceneItem(sceneName, sceneItemId) {
    const items = state.sceneItems[sceneName];
    if (!items) return null;
    return items.find((item) => item.sceneItemId === sceneItemId) ?? null;
  }

  function itemView(item) {
    const input = findInput(item.sourceName);
    return {
      sourceName: item.sourceName,
      sceneItemId: item.sceneItemId,
      sceneItemIndex: item.sceneItemIndex,
      sceneItemEnabled: item.sceneItemEnabled,
      inputKind: input?.inputKind ?? 'scene',
    };
  }

  async function handleRequest(requestType, requestData) {
    const injected = failNextMap.get(requestType);
    if (injected) {
      failNextMap.delete(requestType);
      return fail(injected.code ?? 600, injected.comment ?? `${requestType} injected failure`);
    }
    if (typeof options.onRequest === 'function') {
      const answer = await options.onRequest(requestType, requestData, state);
      if (answer) return answer;
    }

    switch (requestType) {
      case 'GetVersion':
        return {
          ok: true,
          data: {
            obsWebSocketVersion: '5.5.2',
            obsVersion: '30.2.3-mock',
            rpcVersion: 1,
            supportedImageFormats: ['jpeg', 'png'],
            platform: 'windows',
            platformDescription: 'Windows 11 (mock OBS)',
          },
        };

      case 'GetVirtualCamStatus':
        return { ok: true, data: { outputActive: state.virtualCam } };

      case 'StartVirtualCam':
        state.virtualCam = true;
        return { ok: true, data: {} };

      case 'StopVirtualCam':
        state.virtualCam = false;
        return { ok: true, data: {} };

      case 'GetSceneList':
        return {
          ok: true,
          data: {
            currentProgramSceneName: state.scenes[0] ?? '',
            currentPreviewSceneName: null,
            scenes: state.scenes.map((sceneName, index) => ({ sceneName, sceneIndex: index })),
          },
        };

      case 'CreateScene': {
        const sceneName = String(requestData.sceneName ?? '').trim();
        if (!sceneName) return fail(600, 'sceneName is required');
        if (state.sceneItems[sceneName]) return fail(601, 'Scene already exists');
        state.scenes.push(sceneName);
        state.sceneItems[sceneName] = [];
        return { ok: true, data: {} };
      }

      case 'GetInputList':
        return {
          ok: true,
          data: {
            inputs: state.inputs.map((input) => ({
              inputName: input.inputName,
              inputKind: input.inputKind,
              unversionedInputKind: input.inputKind,
            })),
          },
        };

      case 'CreateInput': {
        const sceneName = typeof requestData.sceneName === 'string' ? requestData.sceneName : '';
        const inputName = String(requestData.inputName ?? '').trim();
        const inputKind = String(requestData.inputKind ?? '').trim();
        if (!inputName || !inputKind) return fail(600, 'inputName and inputKind are required');
        if (findInput(inputName)) return fail(601, 'An input with that name already exists');
        if (sceneName && !state.sceneItems[sceneName]) return fail(600, 'Scene not found');
        state.inputs.push({
          inputName,
          inputKind,
          inputSettings: clone(requestData.inputSettings ?? {}),
        });
        const inputUuid = `mock-input-${state.nextInputId++}`;
        if (!sceneName) return { ok: true, data: { inputUuid } };
        const item = addSceneItem(sceneName, inputName, requestData.sceneItemEnabled !== false);
        return { ok: true, data: { inputUuid, sceneItemId: item.sceneItemId } };
      }

      case 'SetInputSettings': {
        const input = findInput(String(requestData.inputName ?? ''));
        if (!input) return fail(600, 'Input not found');
        const next = clone(requestData.inputSettings ?? {});
        input.inputSettings = requestData.overlay === false ? next : { ...input.inputSettings, ...next };
        return { ok: true, data: {} };
      }

      case 'PressInputPropertiesButton': {
        const input = findInput(String(requestData.inputName ?? ''));
        if (!input) return fail(600, 'Input not found');
        if (typeof requestData.propertyName !== 'string' || !requestData.propertyName) {
          return fail(600, 'propertyName is required');
        }
        return { ok: true, data: {} };
      }

      case 'GetSceneItemList': {
        const sceneName = String(requestData.sceneName ?? '');
        const items = state.sceneItems[sceneName];
        if (!items) return fail(600, 'Scene not found');
        return {
          ok: true,
          data: { sceneItems: [...items].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).map(itemView) },
        };
      }

      case 'GetSceneItemId': {
        const sceneName = String(requestData.sceneName ?? '');
        const sourceName = String(requestData.sourceName ?? '');
        const items = state.sceneItems[sceneName];
        if (!items) return fail(600, 'Scene not found');
        const item = items.find((entry) => entry.sourceName === sourceName);
        if (!item) return fail(600, 'No source was found in the scene');
        return { ok: true, data: { sceneItemId: item.sceneItemId } };
      }

      case 'CreateSceneItem': {
        const sceneName = String(requestData.sceneName ?? '');
        const sourceName = String(requestData.sourceName ?? '');
        if (!state.sceneItems[sceneName]) return fail(600, 'Scene not found');
        if (!findInput(sourceName) && !state.sceneItems[sourceName]) return fail(600, 'Source not found');
        const item = addSceneItem(sceneName, sourceName, requestData.sceneItemEnabled !== false);
        return { ok: true, data: { sceneItemId: item.sceneItemId } };
      }

      case 'SetSceneItemIndex': {
        const sceneName = String(requestData.sceneName ?? '');
        const items = state.sceneItems[sceneName];
        if (!items) return fail(600, 'Scene not found');
        const item = findSceneItem(sceneName, Number(requestData.sceneItemId));
        if (!item) return fail(600, 'Scene item not found');
        const asked = Math.trunc(Number(requestData.sceneItemIndex));
        const target = Math.max(0, Math.min(items.length - 1, Number.isFinite(asked) ? asked : 0));
        items.splice(items.indexOf(item), 1);
        items.splice(target, 0, item);
        reindex(items);
        return { ok: true, data: {} };
      }

      case 'SetSceneItemEnabled': {
        const sceneName = String(requestData.sceneName ?? '');
        const item = findSceneItem(sceneName, Number(requestData.sceneItemId));
        if (!item) return fail(600, 'Scene item not found');
        item.sceneItemEnabled = requestData.sceneItemEnabled === true;
        return { ok: true, data: {} };
      }

      case 'GetSourceScreenshot': {
        const sourceName = String(requestData.sourceName ?? '');
        if (!findInput(sourceName) && !state.sceneItems[sourceName]) {
          return fail(600, 'Source not found');
        }
        if (options.screenshotError) return fail(600, String(options.screenshotError));
        if (screenshotDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, screenshotDelayMs));
        }
        return { ok: true, data: { imageData: state.screenshotDataUrl } };
      }

      default:
        return fail(204, `Unknown request type: ${requestType}`);
    }
  }

  const wss = new WebSocketServer({ host: '127.0.0.1', port: options.port ?? 0 });
  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const port = wss.address().port;
  const url = `ws://127.0.0.1:${port}`;

  wss.on('connection', (ws) => {
    sockets.add(ws);
    const challenge = randomBytes(32).toString('base64');
    const salt = randomBytes(32).toString('base64');
    ws.send(
      JSON.stringify({
        op: 0,
        d: {
          obsWebSocketVersion: '5.5.2',
          rpcVersion: 1,
          ...(password ? { authentication: { challenge, salt } } : {}),
        },
      }),
    );

    ws.on('message', async (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (message.op === 1) {
        const data = message.d ?? {};
        if (password) {
          const expected = authString(password, salt, challenge);
          if (data.authentication !== expected) {
            ws.close(4009, 'Authentication failed');
            return;
          }
        }
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        return;
      }
      if (message.op !== 6) return;
      const { requestType, requestId, requestData } = message.d ?? {};
      if (typeof requestType !== 'string' || typeof requestId !== 'string') return;
      requests.push({ requestType, requestData: clone(requestData ?? {}), requestId, at: Date.now() });
      let answer;
      try {
        answer = await handleRequest(requestType, requestData ?? {});
      } catch (error) {
        answer = fail(600, error instanceof Error ? error.message : String(error));
      }
      if (ws.readyState !== 1) return;
      const response = {
        op: 7,
        d: {
          requestType,
          requestId,
          requestStatus: answer.ok
            ? { result: true, code: 100 }
            : { result: false, code: answer.code ?? 600, comment: answer.comment ?? 'Request failed' },
        },
      };
      if (answer.ok) response.d.responseData = answer.data ?? {};
      ws.send(JSON.stringify(response));
    });

    ws.on('close', () => sockets.delete(ws));
    ws.on('error', () => sockets.delete(ws));
  });

  return {
    port,
    url,
    requests,
    failNext(requestType, comment = `${requestType} failed`, code = 600) {
      failNextMap.set(requestType, { comment, code });
    },
    setScreenshotDelay(ms) {
      screenshotDelayMs = Number(ms) || 0;
    },
    setVirtualCam(active) {
      state.virtualCam = active === true;
    },
    setScreenshotError(message) {
      options.screenshotError = message || undefined;
    },
    getState() {
      return clone(state);
    },
    emitEvent(eventType, eventData = {}) {
      const payload = JSON.stringify({ op: 5, d: { eventType, eventIntent: 0, eventData } });
      for (const socket of sockets) {
        if (socket.readyState === 1) socket.send(payload);
      }
    },
    dropClients() {
      for (const socket of sockets) {
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }
      sockets.clear();
    },
    async close() {
      for (const socket of [...sockets]) {
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }
      sockets.clear();
      await new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env.OBS_MOCK_PORT ?? 4455);
  const password = process.env.OBS_PASSWORD ?? '';
  startMockObs({ port, password })
    .then((mock) => {
      console.log(`Mock OBS WebSocket 5 listening on ${mock.url}${password ? ' (password required)' : ''}`);
      const stop = async () => {
        await mock.close();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
