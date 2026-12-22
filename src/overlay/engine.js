/**
 * Pure overlay state machine, timing and socket handshake for SideTone Camera FX.
 * Works in OBS Browser Source (globalThis.CameraFxEngine) and in Node tests
 * (module.exports). No DOM and no audio.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CameraFxEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_DURATION_MS = 15000;
  const DEADMAN_GRACE_MS = 150;
  const MAX_FLASH_WHITE = 0.65;
  const VERSION = 1;

  const CLEAN_PLATE_ACTIONS = new Set(['naruto-disappear', 'wood-log', 'instant-transmission']);

  const DURATION_HINTS = {
    flashbang: 800,
    'element-of-surprise': 1500,
    'naruto-disappear': 2000,
    'wood-log': 2500,
    'instant-transmission': 10000,
    'emergency-meeting': 3500,
    'za-warudo': 5000,
    'you-died': 3000,
    'fake-bsod': 3000,
    'rage-quit': 2000,
    'anime-power-up': 2500,
    buffering: 2500,
    censored: 1800,
    'shock-punch-in': 1200,
    'boss-intro': 3000,
    'togi-sunflower': 3000,
  };

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function computeDuration(actionId, durationMs, params) {
    const p = params && typeof params === 'object' ? params : {};
    let wanted = finite(Number(durationMs), NaN);
    if (!Number.isFinite(wanted)) {
      if (actionId === 'instant-transmission') {
        const hide = clamp(finite(Number(p.hideSeconds), 8), 2, 8);
        wanted = 1200 + hide * 1000 + 800;
      } else {
        wanted = finite(DURATION_HINTS[actionId], 2000);
      }
    }
    return clamp(Math.round(wanted), 100, MAX_DURATION_MS);
  }

  function normalizeParams(actionId, params) {
    const input = params && typeof params === 'object' ? params : {};
    const out = Object.assign({}, input);
    if (actionId === 'flashbang') {
      out.flashMaxOpacity = clamp(finite(Number(input.flashMaxOpacity), MAX_FLASH_WHITE), 0, MAX_FLASH_WHITE);
      out.flashPulses = clamp(Math.round(finite(Number(input.flashPulses), 2)), 1, 2);
    }
    if (actionId === 'instant-transmission') {
      out.hideSeconds = clamp(finite(Number(input.hideSeconds), 8), 2, 8);
    }
    return out;
  }

  function defaultFrame() {
    if (typeof requestAnimationFrame === 'function') {
      return {
        schedule: (cb) => requestAnimationFrame(cb),
        cancel: (id) => {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
        },
      };
    }
    return {
      schedule: (cb) => setTimeout(cb, 16),
      cancel: (id) => clearTimeout(id),
    };
  }

  /**
   * The overlay controller.
   * Options: now, setTimer, clearTimer, frame ({schedule,cancel}), send(message),
   * draw(frame|null), loadImage(url) -> Promise<image>, maxDurationMs,
   * deadManGraceMs, cleanPlateUrl.
   */
  function createController(options) {
    const opts = options || {};
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const setTimer = typeof opts.setTimer === 'function' ? opts.setTimer : (fn, ms) => setTimeout(fn, ms);
    const clearTimer = typeof opts.clearTimer === 'function' ? opts.clearTimer : (id) => clearTimeout(id);
    const frameApi = opts.frame || defaultFrame();
    const send = typeof opts.send === 'function' ? opts.send : () => {};
    const draw = typeof opts.draw === 'function' ? opts.draw : () => {};
    const loadImage =
      typeof opts.loadImage === 'function'
        ? opts.loadImage
        : () => Promise.reject(new Error('no image loader'));
    const maxDurationMs = clamp(finite(Number(opts.maxDurationMs), MAX_DURATION_MS), 100, MAX_DURATION_MS);
    const deadManGraceMs = Math.max(0, finite(Number(opts.deadManGraceMs), DEADMAN_GRACE_MS));
    const cleanPlateUrl = typeof opts.cleanPlateUrl === 'string' ? opts.cleanPlateUrl : '';

    let prepared = null;
    let preparing = null; // { id, token, promise }
    let active = null;
    let generationCounter = 0;
    let prepareCounter = 0;
    let pendingStart = null; // { timer, generation }
    let cleanPlateCache = null; // { url, image }
    let socketClosed = false;

    function emit(message) {
      try {
        send(message);
      } catch (_err) {
        /* the socket can close under us; clearing still has to happen */
      }
    }

    function clearPendingStart() {
      if (pendingStart) {
        clearTimer(pendingStart.timer);
        pendingStart = null;
      }
    }

    function clearActive(sendDone) {
      clearPendingStart();
      if (!active) {
        // Even without an active action, a stop/panic must make the page transparent.
        try {
          draw(null);
        } catch (_err) {
          /* ignore */
        }
        return;
      }
      const current = active;
      active = null;
      generationCounter += 1;
      if (current.timerDone !== null) clearTimer(current.timerDone);
      if (current.timerDead !== null) clearTimer(current.timerDead);
      if (current.frameHandle !== null) frameApi.cancel(current.frameHandle);
      current.timerDone = null;
      current.timerDead = null;
      current.frameHandle = null;
      try {
        draw(null);
      } catch (_err) {
        /* ignore */
      }
      if (sendDone && !current.doneSent) {
        current.doneSent = true;
        emit({ type: 'done', id: current.id });
      }
    }

    function cancelPrepared() {
      prepareCounter += 1;
      prepared = null;
      preparing = null;
    }

    async function prepareCue(message) {
      const token = ++prepareCounter;
      prepared = null;
      preparing = null;
      const actionId = typeof message.actionId === 'string' ? message.actionId : '';
      const params = normalizeParams(actionId, message.params);
      const durationMs = computeDuration(actionId, message.durationMs, params);
      const wantsClean = CLEAN_PLATE_ACTIONS.has(actionId);
      const url = typeof message.cleanPlateUrl === 'string' && message.cleanPlateUrl ? message.cleanPlateUrl : cleanPlateUrl;

      const task = (async () => {
        let cleanPlate = null;
        let freeze = null;
        let fallback = false;

        if (wantsClean) {
          if (message.hasCleanPlate && url) {
            try {
              if (cleanPlateCache && cleanPlateCache.url === url) {
                cleanPlate = cleanPlateCache.image;
              } else {
                cleanPlate = await loadImage(url);
                if (cleanPlate) cleanPlateCache = { url, image: cleanPlate };
              }
            } catch (_err) {
              cleanPlate = null;
            }
          }
          if (!cleanPlate) fallback = true;
        }

        // A clean-plate action that lost its clean plate falls back to a limited
        // smoke overlay on the live camera. Do not use a full-frame freeze there.
        if (message.freezeDataUrl && !fallback) {
          try {
            freeze = await loadImage(message.freezeDataUrl);
          } catch (_err) {
            freeze = null;
          }
        }

        if (token !== prepareCounter) return;
        prepared = {
          id: String(message.id),
          actionId,
          number: finite(Number(message.number), 0),
          durationMs,
          params,
          bossName: typeof message.bossName === 'string' ? message.bossName : '',
          fallback,
          hasCleanPlate: Boolean(cleanPlate),
          cleanPlate,
          freeze,
          token,
        };
        emit({ type: 'prepared', id: prepared.id });
      })();

      preparing = { id: String(message.id), token, promise: task };
      await task;
      if (preparing && preparing.token === token) preparing = null;
    }

    function renderNow(gen) {
      if (!active || active.generation !== gen) return;
      const elapsed = clamp(now() - active.startedAt, 0, active.durationMs);
      try {
        draw({
          id: active.id,
          actionId: active.actionId,
          number: active.number,
          elapsedMs: elapsed,
          durationMs: active.durationMs,
          params: active.params,
          bossName: active.bossName,
          fallback: active.fallback,
          hasCleanPlate: active.hasCleanPlate,
          assets: {
            cleanPlate: active.cleanPlate,
            freeze: active.freeze,
            hasCleanPlate: active.hasCleanPlate,
          },
          generation: gen,
        });
      } catch (_err) {
        /* a drawing error must never leave a stale frame on screen; the timers still clear */
      }
    }

    function scheduleNextFrame(gen) {
      if (!active || active.generation !== gen) return;
      const current = active;
      current.frameHandle = frameApi.schedule(() => {
        if (!active || active.generation !== gen) return;
        current.frameHandle = null;
        renderNow(gen);
        if (!active || active.generation !== gen) return;
        if (now() - current.startedAt >= current.durationMs) {
          finish(gen);
          return;
        }
        scheduleNextFrame(gen);
      });
    }

    function finish(gen) {
      if (!active || active.generation !== gen) return;
      clearActive(true);
    }

    function begin(gen, data) {
      clearPendingStart();
      if (generationCounter !== gen) return;
      if (socketClosed) return;
      active = data;
      data.startedAt = now() - data.advanceMs;
      data.endsAt = data.startedAt + data.durationMs;
      data.doneSent = false;
      data.frameHandle = null;
      const remainingMs = Math.max(1, data.durationMs - data.advanceMs);
      data.timerDone = setTimer(() => finish(gen), remainingMs);
      data.timerDead = setTimer(
        () => finish(gen),
        Math.min(remainingMs, Math.max(1, maxDurationMs - data.advanceMs)) + deadManGraceMs,
      );
      emit({ type: 'started', id: data.id });
      renderNow(gen);
      scheduleNextFrame(gen);
    }

    async function startPrepared(message) {
      const id = String(message.id);
      let source = prepared && prepared.id === id ? prepared : null;
      if (!source && preparing && preparing.id === id) {
        await preparing.promise;
        source = prepared && prepared.id === id ? prepared : null;
      }
      if (!source) {
        emit({ type: 'error', id, message: 'no prepared cue for this start' });
        return;
      }
      prepared = null;
      preparing = null;
      clearActive(false);
      cancelPrepared();

      const gen = ++generationCounter;
      const advanceMs = clamp(Math.round(finite(Number(message.advanceMs), 0)), 0, Math.max(0, source.durationMs - 1));
      const data = {
        id: source.id,
        actionId: source.actionId,
        number: source.number,
        durationMs: source.durationMs,
        advanceMs,
        params: source.params,
        bossName: source.bossName,
        fallback: source.fallback,
        hasCleanPlate: source.hasCleanPlate,
        cleanPlate: source.cleanPlate,
        freeze: source.freeze,
        generation: gen,
        startedAt: 0,
        endsAt: 0,
        timerDone: null,
        timerDead: null,
        frameHandle: null,
        doneSent: false,
      };
      const startAt = finite(Number(message.startAt), now());
      const delay = Math.max(0, startAt - now());
      if (delay <= 0) {
        begin(gen, data);
        return;
      }
      pendingStart = {
        generation: gen,
        timer: setTimer(() => {
          if (pendingStart && pendingStart.generation === gen) pendingStart = null;
          begin(gen, data);
        }, delay),
      };
    }

    async function handleMessage(message) {
      if (!message || typeof message !== 'object') return;
      switch (message.type) {
        case 'cue':
          await prepareCue(message);
          return;
        case 'start':
          await startPrepared(message);
          return;
        case 'stop':
          if (message.id) {
            if (prepared && prepared.id === message.id) prepared = null;
            if (!active || active.id === message.id) {
              clearActive(false);
              cancelPrepared();
            }
          } else {
            clearActive(false);
            cancelPrepared();
          }
          return;
        case 'panic':
          socketClosed = false;
          clearActive(false);
          cancelPrepared();
          return;
        case 'assets':
          // The next cue reloads the clean plate from the host. Clear the cache
          // so a freshly captured clean plate is picked up at once.
          cleanPlateCache = null;
          return;
        default:
          return;
      }
    }

    function handleSocketClose() {
      socketClosed = true;
      clearActive(false);
      cancelPrepared();
    }

    function panic() {
      socketClosed = false;
      clearActive(false);
      cancelPrepared();
    }

    function stop(id) {
      if (id) {
        if (prepared && prepared.id === id) prepared = null;
        if (active && active.id === id) clearActive(false);
      } else {
        clearActive(false);
        cancelPrepared();
      }
    }

    return {
      handleMessage,
      handleSocketClose,
      panic,
      stop,
      // Test/introspection helpers.
      get active() {
        return active;
      },
      get prepared() {
        return prepared;
      },
      get generation() {
        return generationCounter;
      },
      get state() {
        if (active) {
          return {
            phase: 'running',
            actionId: active.actionId,
            id: active.id,
            fallback: active.fallback,
            elapsedMs: clamp(now() - active.startedAt, 0, active.durationMs),
            durationMs: active.durationMs,
            generation: active.generation,
          };
        }
        if (prepared) {
          return { phase: 'prepared', actionId: prepared.actionId, id: prepared.id, fallback: prepared.fallback };
        }
        return { phase: 'idle', actionId: null, id: null };
      },
    };
  }

  /**
   * Connect a WebSocket and perform the overlay handshake. Returns the socket.
   * The controller is cleared on close, error and beforeunload by overlay.js.
   */
  function connectOverlaySocket(params) {
    const p = params || {};
    const WS = p.WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!WS) throw new Error('WebSocket is not available');
    const ws = new WS(p.url);
    const controller = p.controller;
    let closed = false;
    const onClose = () => {
      if (closed) return;
      closed = true;
      controller.handleSocketClose();
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', role: 'overlay', version: VERSION }));
      ws.send(JSON.stringify({ type: 'ready' }));
    };
    ws.onmessage = (event) => {
      let message;
      try {
        const raw = event && typeof event === 'object' && 'data' in event ? event.data : event;
        message = JSON.parse(typeof raw === 'string' ? raw : String(raw));
      } catch (_err) {
        return;
      }
      Promise.resolve(controller.handleMessage(message)).catch(() => {});
    };
    ws.onclose = onClose;
    ws.onerror = onClose;
    return ws;
  }

  return {
    VERSION,
    MAX_DURATION_MS,
    DEADMAN_GRACE_MS,
    MAX_FLASH_WHITE,
    CLEAN_PLATE_ACTIONS,
    DURATION_HINTS,
    clamp,
    computeDuration,
    normalizeParams,
    createController,
    connectOverlaySocket,
  };
});
