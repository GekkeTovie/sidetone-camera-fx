/**
 * SideTone Camera FX overlay renderer.
 *
 * One canvas above the live camera in OBS. Every visual is drawn procedurally
 * with Canvas 2D: no external images, no network and no audio. The camera is
 * never hidden by the overlay host; freeze and clean-plate actions paint an
 * opaque full-frame image, and a missing clean plate falls back to a limited
 * smoke puff on the live camera.
 *
 * Works in OBS Browser Source (boots itself) and in Node tests (module.exports).
 */
(function (root) {
  'use strict';

  const isNode = typeof module === 'object' && module.exports;
  const engine = root.CameraFxEngine || (isNode ? require('./engine.js') : null);
  const clamp = engine
    ? engine.clamp
    : (value, low, high) => Math.min(high, Math.max(low, value));
  const MAX_WHITE = 0.65;

  // ------------------------------------------------------------------ helpers

  function easeOut(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  }

  function easeIn(t) {
    return Math.pow(clamp(t, 0, 1), 3);
  }

  function easeInOut(t) {
    const v = clamp(t, 0, 1);
    return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
  }

  function alpha(ctx, value) {
    ctx.globalAlpha = clamp(value, 0, 1);
  }

  function reset(ctx) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function rgba(r, g, b, a) {
    return 'rgba(' + r + ',' + g + ',' + b + ',' + clamp(a, 0, 1) + ')';
  }

  function seeded(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(Math.max(0, r), Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function fillRound(ctx, x, y, w, h, r, fill, stroke, lineWidth) {
    roundRectPath(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth || 2;
      ctx.stroke();
    }
  }

  function drawText(ctx, text, x, y, options) {
    const o = options || {};
    ctx.save();
    ctx.font = (o.weight || '800') + ' ' + (o.size || 48) + 'px ' + (o.family || '"Segoe UI", "Arial Black", Arial, sans-serif');
    ctx.textAlign = o.align || 'center';
    ctx.textBaseline = o.baseline || 'middle';
    if (o.shadow) {
      ctx.shadowColor = o.shadow;
      ctx.shadowBlur = o.shadowBlur || 18;
      ctx.shadowOffsetY = o.shadowY || 4;
    }
    if (o.stroke) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = o.strokeWidth || Math.max(4, (o.size || 48) * 0.12);
      ctx.strokeStyle = o.stroke;
      ctx.strokeText(String(text), x, y);
    }
    ctx.fillStyle = o.color || '#ffffff';
    ctx.fillText(String(text), x, y);
    ctx.restore();
  }

  function drawImageCover(ctx, img, w, h, options) {
    if (!img) return false;
    const o = options || {};
    const iw = Number(img.naturalWidth || img.videoWidth || img.width) || 16;
    const ih = Number(img.naturalHeight || img.videoHeight || img.height) || 16;
    const zoom = o.zoom || 1;
    const scale = Math.max(w / iw, h / ih) * zoom;
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (w - dw) / 2 + (o.offsetX || 0);
    const dy = (h - dh) / 2 + (o.offsetY || 0);
    ctx.save();
    if (o.filter) ctx.filter = o.filter;
    ctx.globalAlpha = o.alpha === undefined ? 1 : clamp(o.alpha, 0, 1);
    ctx.imageSmoothingEnabled = o.smooth !== false;
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
    return true;
  }

  function opaqueBackdrop(ctx, w, h, top, bottom) {
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, top || '#12151d');
    gradient.addColorStop(1, bottom || '#05070b');
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  function vignette(ctx, w, h, color, strength, inner) {
    const radius = Math.hypot(w, h) * 0.62;
    const gradient = ctx.createRadialGradient(w / 2, h / 2, radius * (inner === undefined ? 0.28 : inner), w / 2, h / 2, radius);
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(0.62, 'rgba(0,0,0,' + (strength * 0.38).toFixed(3) + ')');
    gradient.addColorStop(1, color || 'rgba(0,0,0,' + strength.toFixed(3) + ')');
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  function smokePuff(ctx, w, h, x, y, radius, opacity, seed) {
    if (radius <= 0 || opacity <= 0) return;
    const rand = seeded(seed || 1);
    const unit = Math.min(w, h);
    for (let i = 0; i < 9; i += 1) {
      const angle = rand() * Math.PI * 2;
      const dist = rand() * radius * 0.58;
      const cx = x + Math.cos(angle) * dist;
      const cy = y + Math.sin(angle) * dist;
      const r = unit * radius * (0.32 + rand() * 0.42);
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      gradient.addColorStop(0, rgba(255, 255, 255, 0.85 * opacity));
      gradient.addColorStop(0.45, rgba(214, 218, 226, 0.62 * opacity));
      gradient.addColorStop(1, rgba(150, 158, 174, 0));
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function smokeFallback(ctx, w, h, elapsed, duration, label) {
    // Limited smoke on the live camera: never an opaque full-frame layer.
    const t = clamp(elapsed / Math.max(1, duration), 0, 1);
    const cx = w * 0.72;
    const cy = h * 0.64;
    const burst = Math.sin(clamp(t / 0.55, 0, 1) * Math.PI);
    const opacity = 0.28 + 0.5 * burst;
    const radius = 0.08 + 0.16 * easeOut(t / 0.55);
    smokePuff(ctx, w, h, cx, cy, radius, opacity, 7);
    smokePuff(ctx, w, h, w * 0.64, h * 0.58, radius * 0.7, opacity * 0.8, 19);
    // Small badge so the user knows the safe fallback ran.
    ctx.save();
    ctx.globalAlpha = clamp(1 - Math.max(0, t - 0.75) / 0.25, 0, 1);
    const bw = Math.min(w * 0.36, 420);
    const bh = Math.max(38, h * 0.062);
    fillRound(ctx, cx - bw / 2, h * 0.16 - bh / 2, bw, bh, bh / 2, 'rgba(10,14,22,0.82)', 'rgba(255,255,255,0.4)', 2);
    drawText(ctx, label || 'Clean plate missing — smoke only', cx, h * 0.16, {
      size: Math.max(14, Math.min(22, bh * 0.42)),
      weight: '700',
      color: '#fff4d6',
      stroke: 'rgba(0,0,0,0.65)',
      strokeWidth: 3,
    });
    ctx.restore();
  }

  function drawSparkles(ctx, w, h, t, count, color, opacity) {
    const rand = seeded(41);
    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const x = rand() * w;
      const y = rand() * h;
      const phase = rand() * Math.PI * 2;
      const size = (0.4 + rand()) * Math.min(w, h) * 0.012;
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(phase + t * 9));
      ctx.globalAlpha = clamp((opacity === undefined ? 1 : opacity) * twinkle, 0, 1);
      ctx.fillStyle = color || '#ffe58a';
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function comicBurst(ctx, cx, cy, radius, points, fill, stroke, rotation) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotation || 0);
    ctx.beginPath();
    for (let i = 0; i < points * 2; i += 1) {
      const r = i % 2 === 0 ? radius : radius * 0.62;
      const a = (i / (points * 2)) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(3, radius * 0.035);
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSunflower(ctx, cx, cy, radius, t) {
    ctx.save();
    ctx.translate(cx, cy);
    const petals = 18;
    const reach = radius * (1 + 0.04 * Math.sin(t * Math.PI * 2));
    for (let i = 0; i < petals; i += 1) {
      const angle = (i / petals) * Math.PI * 2;
      ctx.save();
      ctx.rotate(angle);
      const gradient = ctx.createLinearGradient(0, -reach * 0.35, 0, -reach * 1.28);
      gradient.addColorStop(0, '#ffb703');
      gradient.addColorStop(0.55, '#ffd166');
      gradient.addColorStop(1, '#fff1a8');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.ellipse(0, -reach * 0.88, radius * 0.19, radius * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(145, 82, 0, 0.35)';
      ctx.lineWidth = Math.max(1.5, radius * 0.012);
      ctx.stroke();
      ctx.restore();
    }
    // seed disc
    const disc = ctx.createRadialGradient(-radius * 0.12, -radius * 0.14, radius * 0.05, 0, 0, radius * 0.62);
    disc.addColorStop(0, '#6b3f12');
    disc.addColorStop(0.6, '#3e240a');
    disc.addColorStop(1, '#1c1005');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.6, 0, Math.PI * 2);
    ctx.fill();
    const rand = seeded(13);
    for (let i = 0; i < 46; i += 1) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * radius * 0.5;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 205, 110, 0.55)' : 'rgba(16, 9, 3, 0.7)';
      ctx.beginPath();
      ctx.arc(Math.cos(a) * r, Math.sin(a) * r, radius * 0.025, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawCharacterBust(ctx, w, h, cx, cy, size, options) {
    const o = options || {};
    const skin = o.skin || '#f1c9a5';
    ctx.save();
    // shoulders
    fillRound(ctx, cx - size * 0.62, cy + size * 0.42, size * 1.24, size * 0.9, size * 0.38, o.shirt || '#3b4a6b', 'rgba(0,0,0,0.25)', 2);
    // neck
    fillRound(ctx, cx - size * 0.15, cy + size * 0.2, size * 0.3, size * 0.36, size * 0.12, skin);
    // head
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.ellipse(cx, cy - size * 0.06, size * 0.42, size * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(70, 40, 25, 0.3)';
    ctx.lineWidth = Math.max(2, size * 0.025);
    ctx.stroke();
    if (o.hood) {
      // Original red hood with dark mask and big white eye shapes.
      ctx.fillStyle = '#c1121f';
      ctx.beginPath();
      ctx.ellipse(cx, cy - size * 0.12, size * 0.52, size * 0.62, 0, Math.PI * 0.92, Math.PI * 0.08, false);
      ctx.quadraticCurveTo(cx + size * 0.42, cy + size * 0.46, cx + size * 0.3, cy + size * 0.44);
      ctx.quadraticCurveTo(cx, cy + size * 0.28, cx - size * 0.3, cy + size * 0.44);
      ctx.quadraticCurveTo(cx - size * 0.42, cy + size * 0.46, cx - size * 0.52, cy - size * 0.1);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#161a22';
      ctx.beginPath();
      ctx.ellipse(cx, cy - size * 0.04, size * 0.4, size * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      if (o.eyes) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx - size * 0.17, cy - size * 0.08, size * 0.13, size * 0.085, -0.35, 0, Math.PI * 2);
        ctx.ellipse(cx + size * 0.17, cy - size * 0.08, size * 0.13, size * 0.085, 0.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#101318';
        ctx.beginPath();
        ctx.arc(cx - size * 0.15, cy - size * 0.07, size * 0.045, 0, Math.PI * 2);
        ctx.arc(cx + size * 0.15, cy - size * 0.07, size * 0.045, 0, Math.PI * 2);
        ctx.fill();
      }
      // web-ish hood lines, original geometry
      ctx.strokeStyle = 'rgba(40, 8, 10, 0.55)';
      ctx.lineWidth = Math.max(2, size * 0.022);
      ctx.beginPath();
      ctx.moveTo(cx, cy - size * 0.72);
      ctx.lineTo(cx, cy - size * 0.46);
      ctx.moveTo(cx - size * 0.4, cy - size * 0.4);
      ctx.lineTo(cx + size * 0.4, cy - size * 0.4);
      ctx.stroke();
    } else if (o.smile) {
      // Smiling creator looking up and to the side, with a forced grin.
      ctx.fillStyle = '#2b2118';
      ctx.beginPath();
      ctx.ellipse(cx, cy - size * 0.36, size * 0.44, size * 0.26, -0.08, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(cx - size * 0.14, cy - size * 0.13, size * 0.09, size * 0.055, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + size * 0.14, cy - size * 0.13, size * 0.09, size * 0.055, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1a1410';
      ctx.beginPath();
      ctx.arc(cx - size * 0.12, cy - size * 0.15, size * 0.035, 0, Math.PI * 2);
      ctx.arc(cx + size * 0.16, cy - size * 0.15, size * 0.035, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#5d2a1c';
      ctx.lineWidth = Math.max(2, size * 0.03);
      ctx.beginPath();
      ctx.arc(cx + size * 0.03, cy + size * 0.05, size * 0.24, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();
      ctx.fillStyle = '#fff8ee';
      ctx.beginPath();
      ctx.rect(cx - size * 0.15, cy + size * 0.1, size * 0.34, size * 0.085);
      ctx.fill();
      // raised eyebrow for the forced look
      ctx.strokeStyle = '#2b2118';
      ctx.lineWidth = Math.max(2, size * 0.025);
      ctx.beginPath();
      ctx.moveTo(cx + size * 0.04, cy - size * 0.23);
      ctx.lineTo(cx + size * 0.24, cy - size * 0.27);
      ctx.stroke();
    } else {
      // generic friendly face
      ctx.fillStyle = '#2b2118';
      ctx.beginPath();
      ctx.arc(cx - size * 0.15, cy - size * 0.12, size * 0.045, 0, Math.PI * 2);
      ctx.arc(cx + size * 0.15, cy - size * 0.12, size * 0.045, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#6b3b2a';
      ctx.lineWidth = Math.max(2, size * 0.03);
      ctx.beginPath();
      ctx.arc(cx, cy + size * 0.02, size * 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------ actions

  const HANDLERS = {};

  // 1. Flashbang: alpha explosion + at most two bounded white pulses.
  HANDLERS['flashbang'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const params = frame.params || {};
    const wantedOpacity = Number(params.flashMaxOpacity);
    const maxOpacity = clamp(Number.isFinite(wantedOpacity) ? wantedOpacity : MAX_WHITE, 0, MAX_WHITE);
    const wantedPulses = Number(params.flashPulses);
    const pulses = clamp(Math.round(Number.isFinite(wantedPulses) ? wantedPulses : 2), 1, 2);
    const unit = Math.min(w, h);
    const cx = w * 0.5;
    const cy = h * 0.48;

    // Explosion burst (transparent around it, original art).
    const burst = t < 0.55 ? easeOut(t / 0.55) : Math.max(0, 1 - (t - 0.55) / 0.45);
    if (burst > 0) {
      const core = unit * (0.08 + 0.34 * burst);
      const outer = ctx.createRadialGradient(cx, cy, core * 0.1, cx, cy, unit * 0.52 * burst);
      outer.addColorStop(0, rgba(255, 255, 255, 0.95 * burst));
      outer.addColorStop(0.28, rgba(255, 220, 120, 0.9 * burst));
      outer.addColorStop(0.55, rgba(255, 138, 35, 0.7 * burst));
      outer.addColorStop(1, rgba(160, 34, 0, 0));
      ctx.save();
      alpha(ctx, 1);
      ctx.fillStyle = outer;
      ctx.beginPath();
      ctx.arc(cx, cy, unit * 0.52 * burst, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // comic shards around the burst
      const rand = seeded(91);
      ctx.save();
      for (let i = 0; i < 16; i += 1) {
        const a = rand() * Math.PI * 2;
        const d0 = unit * (0.06 + 0.25 * burst * (0.6 + rand() * 0.5));
        const d1 = d0 + unit * (0.06 + rand() * 0.09) * burst;
        ctx.strokeStyle = i % 2 ? 'rgba(255, 236, 170, 0.9)' : 'rgba(255, 154, 60, 0.85)';
        ctx.lineWidth = Math.max(2, unit * 0.008 * burst);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * d0, cy + Math.sin(a) * d0);
        ctx.lineTo(cx + Math.cos(a) * d1, cy + Math.sin(a) * d1);
        ctx.stroke();
      }
      ctx.restore();
    }

    // White flash pulses. Each pulse is a bounded window; two max.
    const pulseStarts = [20, 380].slice(0, pulses);
    const pulseLength = 170;
    let white = 0;
    for (let i = 0; i < pulseStarts.length; i += 1) {
      const dt = frame.elapsed - pulseStarts[i];
      if (dt >= 0 && dt <= pulseLength) {
        const peak = i === 0 ? 1 : 0.72;
        white = Math.max(white, maxOpacity * peak * (1 - dt / pulseLength));
      }
    }
    if (white > 0.001) {
      ctx.save();
      alpha(ctx, Math.min(MAX_WHITE, white));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
    reset(ctx);
  };

  // 2. ELEMENT OF SURPRISE: shock burst + text + shake/zoom.
  HANDLERS['element-of-surprise'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const pop = t < 0.18 ? easeOut(t / 0.18) : 1;
    const fade = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1;
    const shake = Math.sin(frame.elapsed * 0.045) * unit * 0.014 * (1 - t * 0.6);
    ctx.save();
    alpha(ctx, clamp(fade, 0, 1));
    ctx.translate(shake, Math.cos(frame.elapsed * 0.038) * unit * 0.008);

    const cx = w * 0.56;
    const cy = h * 0.48;
    // sunburst rays
    const rays = 22;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(frame.elapsed * 0.0006);
    for (let i = 0; i < rays; i += 1) {
      const a0 = (i / rays) * Math.PI * 2;
      const a1 = a0 + (Math.PI / rays) * 0.55;
      const len = unit * (0.4 + 0.16 * (i % 3)) * pop;
      ctx.fillStyle = i % 2 ? 'rgba(255, 214, 64, 0.82)' : 'rgba(255, 72, 52, 0.86)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a0) * len, Math.sin(a0) * len);
      ctx.lineTo(Math.cos(a1) * len, Math.sin(a1) * len);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    const burstR = unit * 0.33 * pop;
    comicBurst(ctx, cx, cy, burstR, 14, '#ffd60a', '#1b1b1f', -0.12);
    comicBurst(ctx, cx, cy, burstR * 0.72, 12, '#ff5d3b', 'rgba(0,0,0,0.35)', 0.18);
    const scale = 0.82 + 0.18 * pop;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.rotate(-0.06);
    drawText(ctx, 'ELEMENT', 0, -unit * 0.075, {
      size: unit * 0.13,
      weight: '900',
      color: '#ffffff',
      stroke: '#17121f',
      strokeWidth: unit * 0.032,
      shadow: 'rgba(0,0,0,0.55)',
      shadowBlur: unit * 0.04,
    });
    drawText(ctx, 'OF SURPRISE', 0, unit * 0.05, {
      size: unit * 0.115,
      weight: '900',
      color: '#ffe45c',
      stroke: '#17121f',
      strokeWidth: unit * 0.03,
      shadow: 'rgba(0,0,0,0.55)',
      shadowBlur: unit * 0.04,
    });
    ctx.restore();
    // little accent stars
    drawSparkles(ctx, w, h, t, 14, '#fff2a8', 0.9 * fade);
    ctx.restore();
    reset(ctx);
  };

  // 3. Naruto Disappear: freeze, smoke, clean plate; missing clean plate = smoke only.
  HANDLERS['naruto-disappear'] = function (ctx, w, h, frame) {
    if (frame.fallback || !frame.assets || !frame.assets.cleanPlate) {
      smokeFallback(ctx, w, h, frame.elapsed, frame.duration, 'Clean plate missing — smoke only');
      return;
    }
    const unit = Math.min(w, h);
    const freezeMs = Math.min(420, frame.duration * 0.22);
    const popping = frame.elapsed < freezeMs;
    const base = popping ? frame.assets.freeze || frame.assets.cleanPlate : frame.assets.cleanPlate;
    opaqueBackdrop(ctx, w, h);
    drawImageCover(ctx, base, w, h);
    // freeze tint + smoke
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    ctx.save();
    alpha(ctx, popping ? 0.18 : 0.06);
    ctx.fillStyle = '#e8edf7';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    // smoke puffs at the freeze->vanish cut and at the return
    const puff1 = t < 0.34 ? Math.sin((t / 0.34) * Math.PI) : 0;
    const puff2 = t > 0.76 ? Math.sin(((t - 0.76) / 0.24) * Math.PI) : 0;
    smokePuff(ctx, w, h, w * 0.5, h * 0.58, unit * (0.1 + 0.2 * puff1), puff1 * 0.95, 11);
    smokePuff(ctx, w, h, w * 0.42, h * 0.62, unit * (0.08 + 0.14 * puff1), puff1 * 0.7, 23);
    smokePuff(ctx, w, h, w * 0.5, h * 0.58, unit * (0.08 + 0.16 * puff2), puff2 * 0.95, 31);
    if (t > 0.34 && t < 0.76) {
      // tiny origami leaf mark so the empty room reads as a ninja trick
      const cx = w * 0.79;
      const cy = h * 0.2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.sin(frame.elapsed * 0.004) * 0.25);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.moveTo(0, -unit * 0.03);
      ctx.quadraticCurveTo(unit * 0.055, -unit * 0.01, 0, unit * 0.04);
      ctx.quadraticCurveTo(-unit * 0.05, -unit * 0.005, 0, -unit * 0.03);
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,30,40,0.5)';
      ctx.lineWidth = Math.max(1.5, unit * 0.004);
      ctx.stroke();
      ctx.restore();
    }
    reset(ctx);
  };

  // 4. Wood Log Substitution Jutsu: clean plate + original log + smoke.
  HANDLERS['wood-log'] = function (ctx, w, h, frame) {
    if (frame.fallback || !frame.assets || !frame.assets.cleanPlate) {
      smokeFallback(ctx, w, h, frame.elapsed, frame.duration, 'Clean plate missing — smoke only');
      return;
    }
    const unit = Math.min(w, h);
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    opaqueBackdrop(ctx, w, h);
    drawImageCover(ctx, frame.assets.cleanPlate, w, h);
    const appear = t < 0.2 ? easeOut(t / 0.2) : 1;
    const leave = t > 0.78 ? 1 - easeInOut((t - 0.78) / 0.22) : 1;
    const scale = clamp(Math.min(appear, leave), 0, 1);
    const params = frame.params || {};
    const cx = w * (Number.isFinite(params.logX) ? params.logX : 0.5);
    const cy = h * (Number.isFinite(params.logY) ? params.logY : 0.6);
    const logW = unit * 0.3 * (0.7 + 0.3 * scale);
    const logH = unit * 0.36 * (0.7 + 0.3 * scale);
    if (scale > 0) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.08 + Math.sin(frame.elapsed * 0.01) * 0.015);
      alpha(ctx, scale);
      // body of log (original drawing)
      const body = ctx.createLinearGradient(-logW / 2, 0, logW / 2, 0);
      body.addColorStop(0, '#6f4523');
      body.addColorStop(0.35, '#b97a45');
      body.addColorStop(0.62, '#9a6032');
      body.addColorStop(1, '#5b3518');
      fillRound(ctx, -logW / 2, -logH * 0.42, logW, logH, logW * 0.16, body, '#2d190b', Math.max(3, unit * 0.009));
      // bark lines
      ctx.strokeStyle = 'rgba(45, 25, 11, 0.55)';
      ctx.lineWidth = Math.max(2, unit * 0.006);
      for (let i = -2; i <= 2; i += 1) {
        ctx.beginPath();
        ctx.moveTo(-logW * 0.36 + i * logW * 0.03, -logH * 0.32);
        ctx.quadraticCurveTo(-logW * 0.25 + i * logW * 0.05, 0, -logW * 0.34 + i * logW * 0.03, logH * 0.32);
        ctx.stroke();
      }
      // cut end at the right
      ctx.fillStyle = '#e2b27a';
      ctx.strokeStyle = '#4b2b12';
      ctx.lineWidth = Math.max(3, unit * 0.009);
      ctx.beginPath();
      ctx.ellipse(logW * 0.36, 0, logW * 0.16, logH * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(107, 65, 28, 0.6)';
      ctx.lineWidth = Math.max(1.5, unit * 0.005);
      for (let r = 0.22; r < 1; r += 0.25) {
        ctx.beginPath();
        ctx.ellipse(logW * 0.36, 0, logW * 0.16 * r, logH * 0.38 * r, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      // small leaf sprout
      ctx.fillStyle = '#6fae4b';
      ctx.beginPath();
      ctx.ellipse(logW * 0.1, -logH * 0.48, logW * 0.1, logH * 0.07, -0.5, 0, Math.PI * 2);
      ctx.ellipse(logW * 0.22, -logH * 0.54, logW * 0.09, logH * 0.065, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const puff = t < 0.2 ? Math.sin((t / 0.2) * Math.PI) : t > 0.78 ? Math.sin(((t - 0.78) / 0.22) * Math.PI) : 0;
    smokePuff(ctx, w, h, w * 0.5, h * 0.6, unit * (0.08 + 0.16 * puff), puff * 0.95, 53);
    smokePuff(ctx, w, h, w * 0.62, h * 0.52, unit * (0.06 + 0.1 * puff), puff * 0.7, 61);
    reset(ctx);
  };

  // 5. Instant Transmission: gesture + aura, hide on clean plate for hideSeconds, pop back.
  HANDLERS['instant-transmission'] = function (ctx, w, h, frame) {
    const unit = Math.min(w, h);
    const duration = frame.duration;
    const hideSeconds = clamp(Number((frame.params || {}).hideSeconds) || 8, 2, 8);
    const gestureMs = Math.min(1200, duration * 0.2);
    const returnMs = Math.min(800, duration * 0.15);
    const hideMs = clamp(duration - gestureMs - returnMs, 0, hideSeconds * 1000);
    const elapsed = frame.elapsed;

    const drawGesture = (opacity) => {
      const local = clamp(elapsed / gestureMs, 0, 1);
      // aura rings around the upper body
      ctx.save();
      alpha(ctx, opacity);
      const cy = h * 0.45;
      const cx = w * 0.5;
      const aura = ctx.createRadialGradient(cx, cy, unit * 0.05, cx, cy, unit * 0.42);
      aura.addColorStop(0, 'rgba(255,255,255,0.8)');
      aura.addColorStop(0.35, 'rgba(120, 235, 255, 0.55)');
      aura.addColorStop(0.7, 'rgba(70, 130, 255, 0.28)');
      aura.addColorStop(1, 'rgba(40, 70, 200, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, unit * (0.22 + 0.2 * local), 0, Math.PI * 2);
      ctx.fill();
      // swirling aura lines
      ctx.strokeStyle = 'rgba(180, 245, 255, 0.8)';
      ctx.lineWidth = Math.max(2, unit * 0.007);
      for (let i = 0; i < 5; i += 1) {
        const r = unit * (0.14 + i * 0.055 + 0.02 * Math.sin(frame.elapsed * 0.012 + i));
        ctx.beginPath();
        ctx.arc(cx, cy, r, -1.2 + i * 0.3, 1.3 + i * 0.3);
        ctx.stroke();
      }
      // original gesture: gloved hand with two fingers raised to the forehead
      const hx = w * 0.53;
      const hy = h * 0.27;
      const rise = easeOut(clamp(local / 0.55, 0, 1));
      ctx.translate(0, (1 - rise) * unit * 0.14);
      // sleeve
      fillRound(ctx, hx - unit * 0.07, hy + unit * 0.1, unit * 0.14, unit * 0.24, unit * 0.05, '#2a3346', '#0f141f', Math.max(2, unit * 0.006));
      // palm
      fillRound(ctx, hx - unit * 0.075, hy - unit * 0.02, unit * 0.15, unit * 0.14, unit * 0.045, '#f0c9a4', '#4c2d1a', Math.max(2, unit * 0.006));
      // two raised fingers
      fillRound(ctx, hx - unit * 0.045, hy - unit * 0.17, unit * 0.042, unit * 0.18, unit * 0.022, '#f0c9a4', '#4c2d1a', Math.max(2, unit * 0.006));
      fillRound(ctx, hx + unit * 0.004, hy - unit * 0.2, unit * 0.042, unit * 0.21, unit * 0.022, '#f0c9a4', '#4c2d1a', Math.max(2, unit * 0.006));
      // wristband
      fillRound(ctx, hx - unit * 0.075, hy + unit * 0.12, unit * 0.15, unit * 0.035, unit * 0.012, '#3b6ea8', '#0f141f', 2);
      // speed sparkle
      drawSparkles(ctx, w, h, local, 10, '#bff6ff', opacity * (0.5 + 0.5 * Math.sin(frame.elapsed * 0.02)));
      ctx.restore();
    };

    if (frame.fallback || !frame.assets || !frame.assets.cleanPlate) {
      // Never cover the live camera without a clean plate.
      if (elapsed < gestureMs) drawGesture(1);
      else smokeFallback(ctx, w, h, Math.max(0, elapsed - gestureMs), Math.max(1, duration - gestureMs), 'Clean plate missing — smoke only');
      return;
    }

    const hideStart = gestureMs;
    const hideEnd = hideStart + hideMs;
    if (elapsed < hideStart) {
      drawGesture(1);
      return;
    }
    opaqueBackdrop(ctx, w, h);
    if (elapsed < hideEnd) {
      drawImageCover(ctx, frame.assets.cleanPlate, w, h);
      // faint afterimage ring right after vanishing
      const since = elapsed - hideStart;
      if (since < 500) {
        const k = 1 - since / 500;
        ctx.save();
        alpha(ctx, k * 0.55);
        ctx.strokeStyle = '#9fe9ff';
        ctx.lineWidth = Math.max(3, unit * 0.012 * k);
        ctx.beginPath();
        ctx.ellipse(w * 0.5, h * 0.52, unit * (0.18 + 0.16 * (1 - k)), unit * (0.26 + 0.2 * (1 - k)), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      // little countdown tick marks so the hidden state is clearly intentional
      ctx.save();
      alpha(ctx, 0.75);
      const remaining = Math.max(0, hideEnd - elapsed) / 1000;
      fillRound(ctx, w * 0.5 - unit * 0.09, h * 0.08, unit * 0.18, unit * 0.065, unit * 0.03, 'rgba(8,14,24,0.68)', 'rgba(160,235,255,0.5)', 2);
      drawText(ctx, remaining.toFixed(1) + 's', w * 0.5, h * 0.08 + unit * 0.033, {
        size: unit * 0.036,
        weight: '800',
        color: '#d9f7ff',
      });
      ctx.restore();
      reset(ctx);
      return;
    }
    // Return: clean plate fades out over the live camera, with a pop ring.
    const back = clamp((elapsed - hideEnd) / Math.max(1, returnMs), 0, 1);
    drawImageCover(ctx, frame.assets.cleanPlate, w, h, { alpha: 1 - easeInOut(back) });
    ctx.save();
    alpha(ctx, (1 - back) * 0.9);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(3, unit * 0.014);
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, unit * (0.15 + 0.35 * easeOut(back)), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    drawSparkles(ctx, w, h, back, 12, '#e8fbff', 1 - back);
    reset(ctx);
  };

  // 6. Emergency Meeting.
  HANDLERS['emergency-meeting'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    opaqueBackdrop(ctx, w, h);
    if (!drawImageCover(ctx, frame.assets && frame.assets.freeze, w, h)) {
      opaqueBackdrop(ctx, w, h, '#231018', '#070406');
    }
    const pulse = 0.5 + 0.5 * Math.sin(frame.elapsed * 0.016);
    vignette(ctx, w, h, rgba(220, 24, 36, 0.72), 0.55 + pulse * 0.32, 0.24);
    // siren stripes on the sides
    ctx.save();
    alpha(ctx, 0.35 + pulse * 0.35);
    ctx.fillStyle = '#ff2e3e';
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.moveTo(0, h * (0.1 + i * 0.24));
      ctx.lineTo(w * 0.1, h * (0.16 + i * 0.24));
      ctx.lineTo(w * 0.1, h * (0.21 + i * 0.24));
      ctx.lineTo(0, h * (0.15 + i * 0.24));
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w, h * (0.1 + i * 0.24));
      ctx.lineTo(w * 0.9, h * (0.16 + i * 0.24));
      ctx.lineTo(w * 0.9, h * (0.21 + i * 0.24));
      ctx.lineTo(w, h * (0.15 + i * 0.24));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Banner
    const slide = t < 0.16 ? easeOut(t / 0.16) : 1;
    const bannerW = Math.min(w * 0.86, unit * 1.45);
    const bannerH = unit * 0.25;
    const bx = w / 2;
    const by = h * 0.46 + (1 - slide) * unit * 0.2;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(-0.025);
    alpha(ctx, 0.96);
    fillRound(ctx, -bannerW / 2, -bannerH / 2, bannerW, bannerH, unit * 0.03, '#d90429', '#2b0509', Math.max(4, unit * 0.012));
    fillRound(ctx, -bannerW / 2 + unit * 0.02, -bannerH / 2 + unit * 0.02, bannerW - unit * 0.04, bannerH - unit * 0.04, unit * 0.02, null, 'rgba(255,255,255,0.35)', 2);
    // original bean crewmate placeholder silhouette
    const beanX = -bannerW * 0.36;
    ctx.fillStyle = '#ffe8ea';
    ctx.beginPath();
    ctx.ellipse(beanX, -bannerH * 0.02, bannerH * 0.2, bannerH * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    fillRound(ctx, beanX + bannerH * 0.08, -bannerH * 0.12, bannerH * 0.2, bannerH * 0.2, bannerH * 0.07, '#9bd7ff', '#0e2a3d', 3);
    ctx.fillStyle = '#243447';
    ctx.beginPath();
    ctx.ellipse(beanX - bannerH * 0.06, -bannerH * 0.03, bannerH * 0.055, bannerH * 0.085, 0, 0, Math.PI * 2);
    ctx.fill();
    drawText(ctx, 'EMERGENCY', bannerW * 0.1, -bannerH * 0.19, {
      size: bannerH * 0.36,
      weight: '900',
      color: '#ffffff',
      stroke: '#3a0409',
      strokeWidth: bannerH * 0.055,
    });
    drawText(ctx, 'MEETING', bannerW * 0.1, bannerH * 0.16, {
      size: bannerH * 0.36,
      weight: '900',
      color: '#ffe066',
      stroke: '#3a0409',
      strokeWidth: bannerH * 0.055,
    });
    ctx.restore();
    reset(ctx);
  };

  // 7. ZA WARUDO: sepia freeze, clock ring, scan lines.
  HANDLERS['za-warudo'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    opaqueBackdrop(ctx, w, h);
    if (!drawImageCover(ctx, frame.assets && frame.assets.freeze, w, h, { filter: 'sepia(0.92) contrast(1.12) brightness(0.92)' })) {
      opaqueBackdrop(ctx, w, h, '#3a2b18', '#0b0805');
    }
    // golden tint + vignette
    ctx.save();
    alpha(ctx, 0.16 + 0.04 * Math.sin(frame.elapsed * 0.004));
    ctx.fillStyle = '#ffc857';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    vignette(ctx, w, h, 'rgba(12, 6, 0, 0.88)', 0.86, 0.2);
    // scanning lines
    ctx.save();
    alpha(ctx, 0.16);
    ctx.fillStyle = '#1b1308';
    for (let y = 0; y < h; y += Math.max(4, unit * 0.012)) ctx.fillRect(0, y, w, Math.max(1, unit * 0.002));
    ctx.restore();

    const cx = w * 0.5;
    const cy = h * 0.5;
    const clockR = unit * 0.32;
    const appear = t < 0.12 ? easeOut(t / 0.12) : 1;
    ctx.save();
    alpha(ctx, appear);
    ctx.translate(cx, cy);
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = Math.max(4, unit * 0.014);
    ctx.beginPath();
    ctx.arc(0, 0, clockR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.45)';
    ctx.lineWidth = Math.max(2, unit * 0.005);
    ctx.beginPath();
    ctx.arc(0, 0, clockR * 0.88, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2;
      const r0 = clockR * (i % 3 === 0 ? 0.78 : 0.84);
      ctx.strokeStyle = '#ffe3a3';
      ctx.lineWidth = Math.max(2, unit * (i % 3 === 0 ? 0.01 : 0.006));
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * clockR * 0.95, Math.sin(a) * clockR * 0.95);
      ctx.stroke();
    }
    // stopped hand
    ctx.strokeStyle = '#fff3c4';
    ctx.lineWidth = Math.max(4, unit * 0.012);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -clockR * 0.72);
    ctx.moveTo(0, 0);
    ctx.lineTo(clockR * 0.45, clockR * 0.16);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, unit * 0.028, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd166';
    ctx.fill();
    ctx.restore();

    drawText(ctx, 'ZA WARUDO', w * 0.5, h * 0.16, {
      size: unit * 0.105,
      weight: '900',
      color: '#ffe6a8',
      stroke: '#1b1002',
      strokeWidth: unit * 0.026,
      shadow: 'rgba(0,0,0,0.6)',
      shadowBlur: unit * 0.04,
    });
    drawText(ctx, 'TIME STOPPED', w * 0.5, h * 0.85, {
      size: unit * 0.052,
      weight: '800',
      color: '#fff3cf',
      stroke: '#1b1002',
      strokeWidth: unit * 0.014,
    });
    reset(ctx);
  };

  // 8. YOU DIED.
  HANDLERS['you-died'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    opaqueBackdrop(ctx, w, h);
    if (!drawImageCover(ctx, frame.assets && frame.assets.freeze, w, h, { filter: 'grayscale(1) brightness(0.62) contrast(1.12)' })) {
      opaqueBackdrop(ctx, w, h, '#1a1a1a', '#050505');
    }
    vignette(ctx, w, h, 'rgba(0,0,0,0.92)', 0.95, 0.15);
    const reveal = t < 0.18 ? easeOut(t / 0.18) : 1;
    ctx.save();
    alpha(ctx, reveal);
    const bandH = unit * 0.26;
    ctx.fillStyle = 'rgba(0,0,0,0.52)';
    ctx.fillRect(0, h * 0.5 - bandH / 2, w, bandH);
    ctx.strokeStyle = 'rgba(190, 30, 30, 0.55)';
    ctx.lineWidth = Math.max(2, unit * 0.004);
    ctx.beginPath();
    ctx.moveTo(0, h * 0.5 - bandH / 2);
    ctx.lineTo(w, h * 0.5 - bandH / 2);
    ctx.moveTo(0, h * 0.5 + bandH / 2);
    ctx.lineTo(w, h * 0.5 + bandH / 2);
    ctx.stroke();
    drawText(ctx, 'YOU DIED', w * 0.5, h * 0.5, {
      size: unit * 0.16,
      weight: '700',
      family: 'Georgia, "Times New Roman", serif',
      color: '#b5121b',
      stroke: '#2a0205',
      strokeWidth: unit * 0.02,
      shadow: 'rgba(0,0,0,0.8)',
      shadowBlur: unit * 0.05,
    });
    ctx.restore();
    reset(ctx);
  };

  // 9. Fake Blue Screen.
  HANDLERS['fake-bsod'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    ctx.save();
    alpha(ctx, 1);
    ctx.fillStyle = '#0f4bb8';
    ctx.fillRect(0, 0, w, h);
    // subtle scan band
    const bandY = (frame.elapsed * 0.08) % (h + 120) - 120;
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    ctx.fillRect(0, bandY, w, 60);
    ctx.restore();

    const pad = w * 0.1;
    drawText(ctx, ':(', pad, h * 0.31, {
      size: unit * 0.22,
      weight: '300',
      align: 'left',
      color: '#ffffff',
    });
    drawText(ctx, 'Your stream ran into a problem', pad, h * 0.47, {
      size: unit * 0.062,
      weight: '600',
      align: 'left',
      color: '#ffffff',
    });
    drawText(ctx, "We're just collecting some error info, and then we'll", pad, h * 0.55, {
      size: unit * 0.037,
      weight: '400',
      align: 'left',
      color: 'rgba(255,255,255,0.9)',
    });
    drawText(ctx, 'get you back to the funny part.', pad, h * 0.595, {
      size: unit * 0.037,
      weight: '400',
      align: 'left',
      color: 'rgba(255,255,255,0.9)',
    });
    const pct = Math.min(99, Math.floor(t * 99));
    drawText(ctx, pct + '% complete', pad, h * 0.7, {
      size: unit * 0.04,
      weight: '600',
      align: 'left',
      color: '#ffffff',
    });
    // fake QR block and stop code
    const qr = unit * 0.16;
    const qx = w - pad - qr;
    const qy = h * 0.63;
    ctx.save();
    alpha(ctx, 0.9);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(qx, qy, qr, qr);
    ctx.fillStyle = '#0f4bb8';
    const rand = seeded(77);
    const cells = 9;
    const cell = qr / cells;
    for (let y = 0; y < cells; y += 1) {
      for (let x = 0; x < cells; x += 1) {
        const corner = (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5);
        const on = corner ? !(x === 1 && y === 1) && (x % 2 === 0 || y % 2 === 0) : rand() > 0.52;
        if (on) ctx.fillRect(qx + x * cell, qy + y * cell, cell * 0.92, cell * 0.92);
      }
    }
    ctx.restore();
    drawText(ctx, 'Stop code: STREAM_EFFECT_NOT_FOUND', pad, h * 0.86, {
      size: unit * 0.028,
      weight: '400',
      align: 'left',
      color: 'rgba(255,255,255,0.82)',
    });
    reset(ctx);
  };

  // 10. Rage Quit / Table Flip.
  HANDLERS['rage-quit'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const fade = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1;
    const shake = Math.sin(frame.elapsed * 0.07) * unit * 0.02 * (1 - t);
    ctx.save();
    alpha(ctx, clamp(fade, 0, 1));
    // red border (not a full cover)
    ctx.strokeStyle = 'rgba(255, 46, 68, 0.85)';
    ctx.lineWidth = unit * 0.03;
    ctx.strokeRect(0, 0, w, h);
    ctx.translate(shake, Math.cos(frame.elapsed * 0.06) * unit * 0.012);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const pop = t < 0.16 ? easeOut(t / 0.16) : 1;
    comicBurst(ctx, cx, cy, unit * 0.36 * pop, 16, '#ff2e3e', '#2a0507', 0.08);
    comicBurst(ctx, cx, cy, unit * 0.26 * pop, 12, '#ffd60a', '#2a0507', -0.1);
    drawText(ctx, 'RAGE', cx, cy - unit * 0.09, {
      size: unit * 0.16,
      weight: '900',
      color: '#ffffff',
      stroke: '#2a0507',
      strokeWidth: unit * 0.035,
    });
    drawText(ctx, 'QUIT', cx, cy + unit * 0.07, {
      size: unit * 0.15,
      weight: '900',
      color: '#ffe45c',
      stroke: '#2a0507',
      strokeWidth: unit * 0.035,
    });
    // flying gamepad
    const fly = easeOut(clamp(t / 0.7, 0, 1));
    const gx = w * (0.12 + 0.8 * fly);
    const gy = h * (0.78 - 0.42 * fly + 0.16 * Math.sin(fly * Math.PI));
    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(fly * 13);
    const gw = unit * 0.2;
    const gh = unit * 0.11;
    fillRound(ctx, -gw / 2, -gh / 2, gw, gh, gh * 0.45, '#252a36', '#0b0d12', Math.max(3, unit * 0.01));
    ctx.fillStyle = '#ffd60a';
    ctx.beginPath();
    ctx.arc(-gw * 0.16, 0, gh * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ff4d5f';
    ctx.beginPath();
    ctx.arc(gw * 0.18, -gh * 0.1, gh * 0.11, 0, Math.PI * 2);
    ctx.arc(gw * 0.3, gh * 0.1, gh * 0.11, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    drawSparkles(ctx, w, h, t, 10, '#ffd60a', 0.8 * fade);
    ctx.restore();
    reset(ctx);
  };

  // 11. Anime Power-Up: speed lines + aura + zoom pulse.
  HANDLERS['anime-power-up'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const appear = t < 0.18 ? easeOut(t / 0.18) : 1;
    const fade = t > 0.8 ? 1 - (t - 0.8) / 0.2 : 1;
    const cx = w * 0.5;
    const cy = h * 0.5;
    ctx.save();
    alpha(ctx, clamp(appear * fade, 0, 1));

    // radial aura edge
    const aura = ctx.createRadialGradient(cx, cy, unit * 0.25, cx, cy, Math.hypot(w, h) * 0.62);
    aura.addColorStop(0, 'rgba(0,0,0,0)');
    aura.addColorStop(0.52, 'rgba(255, 190, 40, 0.18)');
    aura.addColorStop(0.8, 'rgba(255, 90, 30, 0.5)');
    aura.addColorStop(1, 'rgba(255, 220, 100, 0.75)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, w, h);

    // speed lines closing in
    const rand = seeded(17);
    const lines = 54;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(frame.elapsed * 0.001);
    for (let i = 0; i < lines; i += 1) {
      const angle = (i / lines) * Math.PI * 2 + rand() * 0.08;
      const inner = unit * (0.44 + 0.1 * rand() - 0.16 * easeInOut(t));
      const length = unit * (0.12 + 0.24 * rand());
      const width = Math.max(1.5, unit * (0.003 + 0.009 * rand()));
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(255, 232, 150, 0.95)' : i % 3 === 1 ? 'rgba(255,255,255,0.9)' : 'rgba(20,20,26,0.9)';
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
      ctx.lineTo(Math.cos(angle) * (inner + length), Math.sin(angle) * (inner + length));
      ctx.stroke();
    }
    ctx.restore();

    // pulsing center ring
    const pulse = 0.5 + 0.5 * Math.sin(frame.elapsed * 0.018);
    ctx.strokeStyle = 'rgba(255, 243, 180, ' + (0.55 + 0.35 * pulse).toFixed(3) + ')';
    ctx.lineWidth = Math.max(3, unit * 0.012);
    ctx.beginPath();
    ctx.arc(cx, cy, unit * (0.2 + 0.03 * pulse), 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = Math.max(2, unit * 0.005);
    ctx.beginPath();
    ctx.arc(cx, cy, unit * (0.27 + 0.05 * pulse), 0, Math.PI * 2);
    ctx.stroke();
    drawSparkles(ctx, w, h, t, 16, '#fff3b0', 0.85 * fade);
    ctx.restore();
    reset(ctx);
  };

  // 12. Buffering / Lag Spike: pixelated freeze + spinner.
  let pixelCanvas = null;
  function drawPixelated(ctx, img, w, h, block) {
    if (!img) return false;
    const size = Math.max(8, Math.floor(block));
    const sw = Math.max(16, Math.ceil(w / size));
    const sh = Math.max(16, Math.ceil(h / size));
    const canOffscreen = typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined';
    if (canOffscreen) {
      try {
        if (!pixelCanvas) {
          pixelCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(sw, sh) : document.createElement('canvas');
        }
        if (pixelCanvas.width !== sw || pixelCanvas.height !== sh) {
          pixelCanvas.width = sw;
          pixelCanvas.height = sh;
        }
        const pctx = pixelCanvas.getContext('2d');
        if (pctx) {
          pctx.imageSmoothingEnabled = false;
          const iw = Number(img.naturalWidth || img.width) || 16;
          const ih = Number(img.naturalHeight || img.height) || 16;
          const scale = Math.max(sw / iw, sh / ih);
          pctx.drawImage(img, (sw - iw * scale) / 2, (sh - ih * scale) / 2, iw * scale, ih * scale);
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(pixelCanvas, 0, 0, sw, sh, 0, 0, w, h);
          ctx.restore();
          return true;
        }
      } catch (_err) {
        /* fall through to the normal cover draw */
      }
    }
    return drawImageCover(ctx, img, w, h, { smooth: false });
  }

  HANDLERS['buffering'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    // The block size can pulse gently like a real network stall.
    const block = Math.max(14, unit * (0.035 + 0.015 * Math.sin(frame.elapsed * 0.012)));
    opaqueBackdrop(ctx, w, h);
    if (!drawPixelated(ctx, frame.assets && frame.assets.freeze, w, h, block)) {
      opaqueBackdrop(ctx, w, h, '#1a2233', '#080b12');
    }
    ctx.save();
    alpha(ctx, 0.3);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    const cx = w * 0.5;
    const cy = h * 0.45;
    const spin = frame.elapsed * 0.006;
    ctx.save();
    ctx.lineWidth = Math.max(6, unit * 0.024);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath();
    ctx.arc(cx, cy, unit * 0.09, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#7ee0ff';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, unit * 0.09, spin, spin + Math.PI * 1.25);
    ctx.stroke();
    ctx.restore();
    drawText(ctx, 'Buffering… ' + Math.min(99, Math.floor(t * 99)) + '%', cx, cy + unit * 0.2, {
      size: unit * 0.07,
      weight: '800',
      color: '#ffffff',
      stroke: 'rgba(0,0,0,0.7)',
      strokeWidth: unit * 0.018,
    });
    // progress bar
    const bw = Math.min(w * 0.56, unit * 0.9);
    const bh = unit * 0.035;
    fillRound(ctx, cx - bw / 2, cy + unit * 0.29, bw, bh, bh / 2, 'rgba(8,14,26,0.8)', 'rgba(255,255,255,0.35)', 2);
    fillRound(ctx, cx - bw / 2 + 3, cy + unit * 0.29 + 3, Math.max(bh, (bw - 6) * t), bh - 6, (bh - 6) / 2, '#7ee0ff');
    reset(ctx);
  };

  // 13. Censored!: mosaic box over the configured face box + stamp.
  HANDLERS['censored'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const params = frame.params || {};
    const box = params.censoredBox && typeof params.censoredBox === 'object' ? params.censoredBox : { x: 0.32, y: 0.12, w: 0.36, h: 0.45 };
    const bx = w * clamp(Number(box.x) || 0.32, 0, 0.9);
    const by = h * clamp(Number(box.y) || 0.12, 0, 0.9);
    const bw = w * clamp(Number(box.w) || 0.36, 0.05, 1);
    const bh = h * clamp(Number(box.h) || 0.45, 0.05, 1);
    const fade = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1;
    const pop = t < 0.14 ? easeOut(t / 0.14) : 1;
    ctx.save();
    alpha(ctx, clamp(fade, 0, 1));

    // mosaic tiles (deterministic, region-limited)
    const cols = 8;
    const rows = Math.max(6, Math.round(cols * (bh / Math.max(1, bw))));
    const cw = bw / cols;
    const ch = bh / rows;
    const rand = seeded(131);
    ctx.save();
    ctx.beginPath();
    ctx.rect(bx, by, bw, bh);
    ctx.clip();
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const shade = Math.floor(70 + rand() * 110);
        const warm = Math.floor(20 + rand() * 50);
        ctx.fillStyle = 'rgb(' + shade + ',' + (shade - 8) + ',' + Math.max(0, shade - warm) + ')';
        ctx.fillRect(bx + x * cw, by + y * ch, cw + 1, ch + 1);
      }
    }
    ctx.restore();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(3, unit * 0.01);
    ctx.strokeRect(bx, by, bw, bh);

    // black censor bar
    const barH = Math.min(bh * 0.42, unit * 0.16);
    ctx.fillStyle = '#050506';
    ctx.fillRect(bx - unit * 0.02, by + bh * 0.5 - barH / 2, bw + unit * 0.04, barH);

    // CENSORED stamp
    ctx.save();
    alpha(ctx, pop);
    ctx.translate(w * 0.5, h * 0.78);
    ctx.rotate(-0.09);
    ctx.scale(0.8 + 0.2 * pop, 0.8 + 0.2 * pop);
    const sw = Math.min(w * 0.58, unit * 0.95);
    const sh = unit * 0.18;
    ctx.strokeStyle = '#ff2e3e';
    ctx.lineWidth = Math.max(5, unit * 0.016);
    ctx.strokeRect(-sw / 2, -sh / 2, sw, sh);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = Math.max(2, unit * 0.005);
    ctx.strokeRect(-sw / 2 + unit * 0.02, -sh / 2 + unit * 0.02, sw - unit * 0.04, sh - unit * 0.04);
    drawText(ctx, 'CENSORED', 0, 2, {
      size: sh * 0.62,
      weight: '900',
      color: '#ff2e3e',
      stroke: 'rgba(40,0,4,0.75)',
      strokeWidth: unit * 0.01,
    });
    ctx.restore();
    ctx.restore();
    reset(ctx);
  };

  // 14. Shock Punch-In: zoomed freeze + white border + "!" burst.
  HANDLERS['shock-punch-in'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const shake = Math.sin(frame.elapsed * 0.09) * unit * 0.01 * (1 - t);
    opaqueBackdrop(ctx, w, h);
    drawImageCover(ctx, frame.assets && frame.assets.freeze, w, h, {
      zoom: t < 0.18 ? 1.22 + 0.13 * easeOut(t / 0.18) : 1.35 + 0.015 * Math.sin(frame.elapsed * 0.02),
      offsetX: shake,
      offsetY: Math.cos(frame.elapsed * 0.08) * unit * 0.006,
      filter: 'contrast(1.08) saturate(1.15)',
    });
    // white frame border
    ctx.save();
    alpha(ctx, 1);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = unit * 0.045;
    ctx.strokeRect(0, 0, w, h);
    ctx.restore();
    const pop = t < 0.16 ? easeOut(t / 0.16) : 1;
    const fade = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1;
    ctx.save();
    alpha(ctx, clamp(fade, 0, 1));
    const cx = w * 0.74;
    const cy = h * 0.3;
    comicBurst(ctx, cx, cy, unit * 0.17 * pop, 12, '#ffe45c', '#17121f', 0.14);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(0.12);
    drawText(ctx, '!', 0, -unit * 0.005, {
      size: unit * 0.24,
      weight: '900',
      color: '#ff2e3e',
      stroke: '#17121f',
      strokeWidth: unit * 0.03,
    });
    ctx.restore();
    ctx.restore();
    reset(ctx);
  };

  // 15. Boss Intro: letterbox bars, name card and draining health bar.
  HANDLERS['boss-intro'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const params = frame.params || {};
    const boss = String(frame.bossName || params.bossName || 'STREAM BOSS').slice(0, 28);
    const reveal = t < 0.16 ? easeOut(t / 0.16) : 1;
    const fade = t > 0.84 ? 1 - (t - 0.84) / 0.16 : 1;
    ctx.save();
    alpha(ctx, 1);
    const bar = h * 0.1 * reveal;
    ctx.fillStyle = '#050608';
    ctx.fillRect(0, 0, w, bar);
    ctx.fillRect(0, h - bar, w, bar);
    ctx.restore();

    ctx.save();
    alpha(ctx, clamp(fade, 0, 1));
    const left = w * 0.08;
    const baseY = h * 0.79;
    // name
    drawText(ctx, 'BOSS', left, baseY - unit * 0.17, {
      size: unit * 0.035,
      weight: '800',
      align: 'left',
      color: '#ff5d6c',
      stroke: '#120306',
      strokeWidth: unit * 0.008,
    });
    drawText(ctx, boss.toUpperCase(), left, baseY - unit * 0.09, {
      size: unit * 0.095,
      weight: '900',
      align: 'left',
      color: '#fff3d6',
      stroke: '#120306',
      strokeWidth: unit * 0.024,
      shadow: 'rgba(0,0,0,0.7)',
      shadowBlur: unit * 0.04,
    });
    // health bar
    const bw = w * 0.84;
    const bh = unit * 0.045;
    fillRound(ctx, left, baseY, bw, bh, bh * 0.2, 'rgba(10,6,8,0.8)', 'rgba(255, 220, 180, 0.55)', Math.max(2, unit * 0.006));
    const drain = easeInOut(clamp(t / 0.95, 0, 1));
    const hpW = Math.max(0, (bw - 8) * (1 - 0.88 * drain));
    const hpGrad = ctx.createLinearGradient(left, 0, left + bw, 0);
    hpGrad.addColorStop(0, '#ff2e3e');
    hpGrad.addColorStop(0.6, '#ff7a45');
    hpGrad.addColorStop(1, '#ffd166');
    if (hpW > 4) fillRound(ctx, left + 4, baseY + 4, hpW, bh - 8, (bh - 8) * 0.2, hpGrad);
    // phase ticks
    ctx.save();
    ctx.strokeStyle = 'rgba(8,4,6,0.65)';
    ctx.lineWidth = Math.max(2, unit * 0.005);
    for (let i = 1; i < 5; i += 1) {
      const x = left + 4 + ((bw - 8) * i) / 5;
      ctx.beginPath();
      ctx.moveTo(x, baseY + 4);
      ctx.lineTo(x, baseY + bh - 4);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
    reset(ctx);
  };

  // 16. Togi Sunflower: original placeholder visual, two figures fading into a sunflower.
  HANDLERS['togi-sunflower'] = function (ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const fadeOut = t > 0.86 ? 1 - (t - 0.86) / 0.14 : 1;
    ctx.save();
    alpha(ctx, clamp(fadeOut, 0, 1));

    // Soft stage glow behind the placeholder figures (not a full-frame opaque layer).
    const glow = ctx.createRadialGradient(w * 0.5, h * 0.55, unit * 0.05, w * 0.5, h * 0.55, unit * 0.62);
    glow.addColorStop(0, 'rgba(255, 236, 170, 0.42)');
    glow.addColorStop(0.55, 'rgba(255, 190, 90, 0.16)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    const figureAlpha = t < 0.45 ? 1 : Math.max(0, 1 - (t - 0.45) / 0.18);
    const flowerAlpha = t > 0.55 ? clamp((t - 0.55) / 0.15, 0, 1) : 0;

    if (figureAlpha > 0) {
      ctx.save();
      alpha(ctx, figureAlpha);
      const cy = h * 0.55 + Math.sin(t * Math.PI * 2) * unit * 0.008;
      const size = unit * 0.26;
      drawCharacterBust(ctx, w, h, w * 0.38, cy, size, { hood: true, eyes: true, skin: '#b97855', shirt: '#7a1220' });
      drawCharacterBust(ctx, w, h, w * 0.62, cy, size * 0.96, { smile: true, skin: '#f1c9a5', shirt: '#3b6ea8' });
      // little looking-up arrow cue
      ctx.save();
      alpha(ctx, 0.75);
      ctx.strokeStyle = '#fff3c4';
      ctx.lineWidth = Math.max(2, unit * 0.006);
      ctx.beginPath();
      ctx.moveTo(w * 0.705, cy - size * 0.5);
      ctx.lineTo(w * 0.745, cy - size * 0.72);
      ctx.moveTo(w * 0.745, cy - size * 0.72);
      ctx.lineTo(w * 0.722, cy - size * 0.7);
      ctx.moveTo(w * 0.745, cy - size * 0.72);
      ctx.lineTo(w * 0.742, cy - size * 0.64);
      ctx.stroke();
      ctx.restore();
      // name tag
      const tagW = Math.min(w * 0.36, unit * 0.54);
      const tagH = Math.max(36, unit * 0.068);
      fillRound(ctx, w * 0.5 - tagW / 2, h * 0.12, tagW, tagH, tagH / 2, 'rgba(12, 10, 16, 0.78)', 'rgba(255, 226, 140, 0.6)', 2);
      drawText(ctx, 'TOGI', w * 0.5, h * 0.12 + tagH / 2, {
        size: tagH * 0.48,
        weight: '900',
        color: '#ffe9a8',
        stroke: 'rgba(0,0,0,0.6)',
        strokeWidth: 3,
      });
      ctx.restore();
    }

    if (flowerAlpha > 0) {
      ctx.save();
      alpha(ctx, flowerAlpha);
      const bloom = 0.65 + 0.35 * easeOut(clamp((t - 0.55) / 0.25, 0, 1));
      const cx = w * 0.5;
      const cy = h * 0.52;
      // stem and leaves
      ctx.strokeStyle = '#3f8f3a';
      ctx.lineWidth = Math.max(10, unit * 0.03);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx, cy + unit * 0.24);
      ctx.quadraticCurveTo(cx - unit * 0.03, cy + unit * 0.36, cx, cy + unit * 0.48);
      ctx.stroke();
      ctx.fillStyle = '#4ca64a';
      ctx.beginPath();
      ctx.ellipse(cx - unit * 0.1, cy + unit * 0.38, unit * 0.11, unit * 0.045, -0.45, 0, Math.PI * 2);
      ctx.ellipse(cx + unit * 0.11, cy + unit * 0.34, unit * 0.1, unit * 0.04, 0.4, 0, Math.PI * 2);
      ctx.fill();
      drawSunflower(ctx, cx, cy, unit * 0.26 * bloom, t);
      drawSparkles(ctx, w, h, t, 16, '#ffe58a', flowerAlpha * 0.9);
      const tagW = Math.min(w * 0.46, unit * 0.7);
      const tagH = Math.max(38, unit * 0.072);
      fillRound(ctx, w * 0.5 - tagW / 2, h * 0.85 - tagH / 2, tagW, tagH, tagH / 2, 'rgba(12, 16, 10, 0.82)', 'rgba(255, 226, 140, 0.65)', 2);
      drawText(ctx, 'TOGI SUNFLOWER', w * 0.5, h * 0.85, {
        size: tagH * 0.46,
        weight: '900',
        color: '#fff1b8',
        stroke: 'rgba(0,0,0,0.65)',
        strokeWidth: 3,
      });
      ctx.restore();
    }
    ctx.restore();
    reset(ctx);
  };

  // Custom Effect (17th choice): safe preset values drawn on the canvas only.
  // The chroma green is an exact solid fill (#00b140) for the whole duration so
  // an OBS Chroma Key filter on the Browser Source removes it cleanly.
  const CHROMA_GREEN = '#00b140';
  function safeHex(value, fallback) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
  }
  function drawCustom(ctx, w, h, frame) {
    const t = clamp(frame.elapsed / frame.duration, 0, 1);
    const unit = Math.min(w, h);
    const params = frame.params && typeof frame.params === 'object' ? frame.params : {};
    const p = params.custom && typeof params.custom === 'object' ? params.custom : {};
    const style = p.style === 'badge' || p.style === 'green' ? p.style : 'banner';
    const background = style === 'green' ? 'green' : p.background === 'green' || p.background === 'transparent' ? p.background : 'dark';
    const color = safeHex(p.color, '#fff3d6');
    const accent = safeHex(p.accent, '#f2a43a');
    const text = String(p.text || '').slice(0, 48);
    const subtext = String(p.subtext || '').slice(0, 80);
    const fadeIn = easeOut(clamp(t / 0.12, 0, 1));
    const fadeOut = t > 0.86 ? clamp(1 - (t - 0.86) / 0.14, 0, 1) : 1;
    const textAlpha = Math.min(fadeIn, fadeOut);

    if (background === 'green') {
      ctx.save();
      reset(ctx);
      ctx.fillStyle = CHROMA_GREEN;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    } else if (background === 'dark') {
      opaqueBackdrop(ctx, w, h, '#10161f', '#05070b');
    }

    ctx.save();
    alpha(ctx, clamp(textAlpha, 0, 1));
    const cx = w * 0.5;
    const cy = h * 0.5;
    if (p.found === false) {
      const boxW = Math.min(w * 0.72, 720);
      const boxH = Math.min(h * 0.32, 190);
      fillRound(ctx, cx - boxW / 2, cy - boxH / 2, boxW, boxH, 10, 'rgba(17, 22, 30, 0.92)', accent, 3);
      drawText(ctx, text || 'Preset missing', cx, cy - boxH * 0.16, {
        size: Math.max(18, unit * 0.045), weight: '800', color, stroke: '#12080a', strokeWidth: 3,
      });
      drawText(ctx, subtext, cx, cy + boxH * 0.17, {
        size: Math.max(11, unit * 0.024), weight: '600', color: '#c9d2cc', stroke: 'rgba(0,0,0,0.55)', strokeWidth: 2,
      });
      ctx.restore();
      reset(ctx);
      return;
    }

    if (style === 'banner') {
      if (background !== 'green') {
        const reveal = h * 0.13 * fadeIn;
        ctx.save();
        ctx.fillStyle = '#05070a';
        ctx.fillRect(0, 0, w, reveal);
        ctx.fillRect(0, h - reveal, w, reveal);
        ctx.restore();
      }
      if (text) {
        drawText(ctx, text, cx, cy - (subtext ? unit * 0.035 : 0), {
          size: Math.max(22, unit * 0.095), weight: '900', color,
          stroke: background === 'green' ? accent : '#0b0d10', strokeWidth: Math.max(4, unit * 0.022),
          shadow: background === 'green' ? undefined : 'rgba(0,0,0,0.65)', shadowBlur: unit * 0.035,
        });
      }
      if (subtext) {
        drawText(ctx, subtext, cx, cy + unit * 0.105, {
          size: Math.max(13, unit * 0.038), weight: '600', color: background === 'green' ? accent : '#d8ded9',
          stroke: background === 'green' ? '#ffffff' : 'rgba(0,0,0,0.55)', strokeWidth: 2,
        });
      }
      ctx.save();
      ctx.fillStyle = accent;
      ctx.fillRect(cx - Math.min(w * 0.16, 180) * fadeIn, cy + unit * 0.175, Math.min(w * 0.32, 360) * fadeIn, Math.max(3, unit * 0.009));
      ctx.restore();
    } else if (style === 'badge') {
      const boxW = Math.min(w * 0.58, 620);
      const boxH = Math.max(70, unit * (subtext ? 0.24 : 0.18));
      const boxY = h * 0.7 - boxH / 2;
      fillRound(ctx, cx - boxW / 2, boxY, boxW, boxH, 8, background === 'green' ? 'rgba(7, 19, 13, 0.86)' : 'rgba(9, 13, 18, 0.88)', accent, Math.max(2, unit * 0.006));
      if (text) {
        drawText(ctx, text, cx, boxY + boxH * (subtext ? 0.36 : 0.5), {
          size: Math.max(18, unit * 0.06), weight: '900', color, stroke: 'rgba(0,0,0,0.6)', strokeWidth: 3,
        });
      }
      if (subtext) {
        drawText(ctx, subtext, cx, boxY + boxH * 0.7, {
          size: Math.max(12, unit * 0.03), weight: '600', color: '#c9d2cc', stroke: 'rgba(0,0,0,0.5)', strokeWidth: 2,
        });
      }
    } else {
      if (!text && !subtext) {
        ctx.restore();
        reset(ctx);
        return;
      }
      if (text) {
        drawText(ctx, text, cx, cy - (subtext ? unit * 0.04 : 0), {
          size: Math.max(24, unit * 0.1), weight: '900', color, stroke: accent, strokeWidth: Math.max(4, unit * 0.024),
        });
      }
      if (subtext) {
        drawText(ctx, subtext, cx, cy + unit * 0.105, {
          size: Math.max(13, unit * 0.038), weight: '700', color: accent, stroke: '#ffffff', strokeWidth: 2,
        });
      }
    }
    ctx.restore();
    reset(ctx);
  }

  // ------------------------------------------------------------------ entry

  function drawAction(ctx, w, h, frame) {
    if (!ctx || !frame) return;
    const handler = frame.actionId === 'custom' ? drawCustom : HANDLERS[frame.actionId];
    if (!handler) return;
    // The host sends elapsedMs/durationMs; the drawing code uses elapsed/duration.
    const elapsed = Number.isFinite(frame.elapsedMs) ? frame.elapsedMs : Number(frame.elapsed) || 0;
    const duration = Math.max(1, Number.isFinite(frame.durationMs) ? frame.durationMs : Number(frame.duration) || 1);
    const view = Object.assign({}, frame, { elapsed: Math.max(0, elapsed), duration: duration });
    ctx.save();
    reset(ctx);
    try {
      handler(ctx, w, h, view);
    } finally {
      reset(ctx);
      ctx.restore();
    }
  }

  function boot() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const canvas = document.getElementById('fxCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    function resize() {
      const width = Math.max(1, Math.floor(window.innerWidth || 1280));
      const height = Math.max(1, Math.floor(window.innerHeight || 720));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    }
    resize();
    window.addEventListener('resize', resize);

    function clear() {
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.filter = 'none';
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      } catch (_err) {
        /* ignore */
      }
    }

    function draw(frame) {
      clear();
      if (!frame) return;
      drawAction(ctx, canvas.width, canvas.height, frame);
    }

    const token = new URLSearchParams(window.location.search).get('token') || '';
    const cleanPlateUrl = '/asset/clean-plate?token=' + encodeURIComponent(token);
    let ws = null;
    const controller = engine.createController({
      draw,
      cleanPlateUrl,
      send: function (message) {
        if (ws && ws.readyState === 1) {
          try {
            ws.send(JSON.stringify(message));
          } catch (_err) {
            /* a closing socket must not stop the local clear timers */
          }
        }
      },
      loadImage: function (url) {
        return new Promise(function (resolve, reject) {
          const img = new Image();
          img.onload = function () {
            resolve(img);
          };
          img.onerror = function () {
            reject(new Error('could not load overlay image'));
          };
          img.src = url;
        });
      },
    });
    clear();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl =
      protocol + '//' + window.location.host + '/ws?role=overlay&token=' + encodeURIComponent(token);
    try {
      ws = engine.connectOverlaySocket({ url: wsUrl, controller: controller });
    } catch (_err) {
      controller.handleSocketClose();
      return;
    }
    window.addEventListener('beforeunload', function () {
      try {
        if (ws) ws.close();
      } catch (_err) {
        /* ignore */
      }
      controller.handleSocketClose();
    });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      HANDLERS,
      drawAction,
      drawImageCover,
      drawSunflower,
      smokePuff,
      drawCharacterBust,
    };
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.CameraFxOverlay = { HANDLERS, drawAction };
  }
  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
