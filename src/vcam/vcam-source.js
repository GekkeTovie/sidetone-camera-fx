/*
 * Hidden capture page for the companion's direct virtual camera mode.
 *
 * It captures the physical camera with getUserMedia, draws the live camera
 * frame into a canvas, applies the real Camera FX overlay controller from
 * ../overlay/engine.js + overlay.js, and sends RGBA frames to the main process.
 * The main process forwards them to camera-fx-vcam-writer.exe, which writes
 * NV12 frames into the OBSVirtualCamVideo ring read by the bundled DirectShow
 * filter.
 */
(function () {
  'use strict';

  function fail(message) {
    try {
      window.vcam.fail(String(message));
    } catch (_err) {
      /* ignore */
    }
  }

  window.addEventListener('error', (event) => fail(event.message || 'capture page error'));
  window.addEventListener('unhandledrejection', (event) =>
    fail(event.reason && event.reason.message ? event.reason.message : String(event.reason)),
  );

  const params = new URLSearchParams(window.location.search);
  const width = Math.max(160, Math.min(3840, parseInt(params.get('width') || '1280', 10) || 1280));
  const height = Math.max(90, Math.min(2160, parseInt(params.get('height') || '720', 10) || 720));
  const fps = Math.max(1, Math.min(30, parseInt(params.get('fps') || '15', 10) || 15));
  const overlayUrl = params.get('overlay') || '';

  const video = document.getElementById('camera');
  const canvas = document.getElementById('composite');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const engine = window.CameraFxEngine;
  const overlay = window.CameraFxOverlay;
  if (!engine || !overlay) {
    fail('overlay engine did not load');
    return;
  }

  let latestFrame = null;
  let ws = null;
  let controller = null;
  let token = '';
  let wsUrl = '';
  let cleanPlateUrl = '';
  try {
    const parsed = new URL(overlayUrl);
    token = parsed.searchParams.get('token') || '';
    wsUrl = (parsed.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + parsed.host + '/ws?role=overlay&token=' + encodeURIComponent(token);
    cleanPlateUrl = new URL('/asset/clean-plate?token=' + encodeURIComponent(token), parsed).toString();
  } catch (_err) {
    fail('overlay URL is missing or invalid');
    return;
  }

  function send(message) {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(message));
      } catch (_err) {
        /* closing */
      }
    }
  }

  controller = engine.createController({
    draw(frame) {
      latestFrame = frame;
    },
    cleanPlateUrl,
    send,
    loadImage(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('could not load overlay image'));
        img.src = url;
      });
    },
  });

  try {
    ws = engine.connectOverlaySocket({ url: wsUrl, controller });
  } catch (_err) {
    controller.handleSocketClose();
  }

  function drawVideoCover() {
    const vw = video.videoWidth || width;
    const vh = video.videoHeight || height;
    const targetRatio = width / height;
    const sourceRatio = vw / vh;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (sourceRatio > targetRatio) {
      sw = vh * targetRatio;
      sx = (vw - sw) / 2;
    } else if (sourceRatio < targetRatio) {
      sh = vw / targetRatio;
      sy = (vh - sh) / 2;
    }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, width, height);
  }

  let busy = false;
  let sent = 0;
  function tick() {
    if (busy) return;
    if (video.readyState < 2 || video.videoWidth === 0) return;
    busy = true;
    try {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      drawVideoCover();
      if (latestFrame) {
        try {
          overlay.drawAction(ctx, width, height, latestFrame);
        } catch (error) {
          window.vcam.log('overlay draw failed: ' + (error && error.message ? error.message : String(error)));
        }
      }
      ctx.restore();
      const data = ctx.getImageData(0, 0, width, height).data;
      window.vcam.sendFrame(data.buffer);
      sent += 1;
      if (sent === 1) window.vcam.log('capture page: first frame captured');
    } catch (error) {
      fail('capture failed: ' + (error && error.message ? error.message : String(error)));
    } finally {
      busy = false;
    }
  }

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: fps },
        },
      });
      video.srcObject = stream;
      await video.play();
      window.vcam.log('capture page: camera started ' + video.videoWidth + 'x' + video.videoHeight);
      setInterval(tick, Math.max(16, Math.round(1000 / fps)));
      tick();
    } catch (error) {
      fail('camera capture failed: ' + (error && error.message ? error.message : String(error)));
    }
  }

  window.addEventListener('beforeunload', () => {
    try {
      if (ws) ws.close();
    } catch (_err) {
      /* ignore */
    }
    if (controller) controller.handleSocketClose();
  });

  start();
})();
