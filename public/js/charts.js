// NEXORA chart engine (canvas): smooth monotone curves, animated draw-in, glow, crosshair + tooltip on hover,
// live "last value" marker, profit/loss shading around a baseline, candles with volume and OHLC readout.
// Same API as before: lineChart(canvas, series, opts) and candleChart(canvas, candles, opts).
import { fx } from "./fx.js";

const FONT = '10.5px "JetBrains Mono", monospace';
const MUTED = "rgba(120,155,172,0.9)";
const GRID = "rgba(94,231,255,0.07)";
const state = new WeakMap(); // canvas → { draw(progress, hover), sig, hover, raf, listeners }

function setup(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** Round axis ticks (1 / 2 / 2.5 / 5 × 10ⁿ). */
function niceTicks(min, max, count = 5) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { ticks, lo, hi };
}

/** Monotone cubic (Fritsch–Carlson) — smooth, never overshoots the data. */
function smoothPath(ctx, pts, move = true) {
  const n = pts.length;
  if (n < 3) {
    pts.forEach((p, i) => (i || !move ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    return;
  }
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    dy[i] = (pts[i + 1][1] - pts[i][1]) / (dx[i] || 1e-9);
  }
  m[0] = dy[0];
  m[n - 1] = dy[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = dy[i - 1] * dy[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / dy[i - 1] + (dx[i] + 2 * dx[i - 1]) / dy[i]);
  if (move) ctx.moveTo(pts[0][0], pts[0][1]);
  else ctx.lineTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    ctx.bezierCurveTo(pts[i][0] + h, pts[i][1] + m[i] * h, pts[i + 1][0] - h, pts[i + 1][1] - m[i + 1] * h, pts[i + 1][0], pts[i + 1][1]);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function tooltip(ctx, w, h, x, y, lines) {
  ctx.font = FONT;
  const pad = 8, lh = 15;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l.text).width + (l.color ? 14 : 0))) + pad * 2;
  const th = lines.length * lh + pad * 2 - 3;
  let tx = x + 14, ty = y - th - 10;
  if (tx + tw > w - 4) tx = x - tw - 14;
  if (ty < 4) ty = y + 14;
  if (ty + th > h - 2) ty = h - th - 2;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.6)";
  ctx.shadowBlur = 14;
  roundRect(ctx, tx, ty, tw, th, 7);
  ctx.fillStyle = "rgba(6,12,24,0.94)";
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(94,231,255,0.45)";
  ctx.stroke();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  lines.forEach((l, i) => {
    const ly = ty + pad + i * lh;
    if (l.color) {
      ctx.fillStyle = l.color;
      ctx.beginPath();
      ctx.arc(tx + pad + 4, ly + 6, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = l.head ? "#f8fafc" : l.color ? "#cfe9f3" : MUTED;
    ctx.font = l.head ? `600 ${FONT}` : FONT;
    ctx.fillText(l.text, tx + pad + (l.color ? 14 : 0), ly);
  });
  ctx.restore();
}

function valueTag(ctx, w, y, text, color) {
  ctx.font = FONT;
  const tw = ctx.measureText(text).width + 12;
  roundRect(ctx, w - tw - 2, y - 9, tw, 18, 5);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.92;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#001018";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w - tw + 4, y + 0.5);
}

/** Shared machinery: draw-in animation when the data changes, hover redraw, a live pulse on the last point. */
function mount(canvas, sig, draw, { live = false } = {}) {
  let st = state.get(canvas);
  if (!st) {
    st = { hover: null };
    state.set(canvas, st);
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    canvas.addEventListener("pointermove", (e) => {
      st.hover = pos(e);
      if (!st.anim) st.draw(1, st.hover, st.t);
    });
    canvas.addEventListener("pointerleave", () => {
      st.hover = null;
      if (!st.anim) st.draw(1, null, st.t);
    });
    canvas.style.cursor = "crosshair";
  }
  st.draw = draw;
  cancelAnimationFrame(st.raf);
  const animate = sig !== st.sig && fx.level() !== "off";
  st.sig = sig;
  const t0 = performance.now(), dur = fx.level() === "lite" ? 380 : 900;
  let lastDraw = 0;
  const step = (now) => {
    if (!canvas.isConnected) return;
    const visible = Boolean(canvas.offsetParent) && !document.hidden;
    const p = animate ? Math.min(1, (now - t0) / dur) : 1;
    st.anim = p < 1;
    st.t = now;
    const eased = 1 - (1 - p) ** 3;
    // while animating: every frame; afterwards only the live pulse at ~14 fps (cheap), and only when visible
    if (visible && (p < 1 || now - lastDraw > 70)) {
      draw(eased, st.hover, now);
      lastDraw = now;
    }
    if (p < 1 || (live && visible && fx.level() === "full")) st.raf = requestAnimationFrame(step);
  };
  st.raf = requestAnimationFrame(step);
}

const emptyState = (ctx, w, h, text = "Няма достатъчно данни още") => {
  ctx.fillStyle = "rgba(94,231,255,0.05)";
  roundRect(ctx, w / 2 - 120, h / 2 - 22, 240, 44, 10);
  ctx.fill();
  ctx.fillStyle = MUTED;
  ctx.font = '12.5px "Exo 2", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2);
};

/** Line/area chart. series: [{ points:[{x,y}], color, fill?, width?, label? }] */
export function lineChart(canvas, series, { yFormat = (v) => Math.round(v).toLocaleString("bg-BG"), baseline = null, xFormat = null } = {}) {
  const sig = JSON.stringify(series.map((s) => [s.points.length, s.points[0]?.y, s.points.at(-1)?.y, s.color]));
  const all = series.flatMap((x) => x.points);
  mount(canvas, sig, (progress, hover, now) => {
    const s = setup(canvas);
    if (!s) return;
    const { ctx, w, h } = s;
    if (all.length < 2) return emptyState(ctx, w, h);
    const left = 60, right = 10, top = 12, bottom = xFormat ? 22 : 10;
    let min = Math.min(...all.map((p) => p.y)), max = Math.max(...all.map((p) => p.y));
    if (baseline != null) {
      min = Math.min(min, baseline);
      max = Math.max(max, baseline);
    }
    if (min === max) (min -= 1), (max += 1);
    const { ticks, lo, hi } = niceTicks(min - (max - min) * 0.04, max + (max - min) * 0.04, 4);
    const x0 = Math.min(...all.map((p) => p.x)), x1 = Math.max(...all.map((p) => p.x));
    const W = w - left - right, H = h - top - bottom;
    const X = (x) => left + ((x - x0) / (x1 - x0 || 1)) * W;
    const Y = (y) => top + (1 - (y - lo) / (hi - lo || 1)) * H;

    // grid + y labels
    ctx.font = FONT;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of ticks) {
      const y = Y(v);
      ctx.strokeStyle = GRID;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(w - right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = MUTED;
      ctx.fillText(yFormat(v), left - 8, y);
    }
    if (xFormat) {
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = MUTED;
      const n = Math.min(5, Math.max(2, Math.floor(W / 140)));
      for (let i = 0; i < n; i++) {
        const xv = x0 + ((x1 - x0) * i) / (n - 1);
        ctx.textAlign = i === 0 ? "left" : i === n - 1 ? "right" : "center";
        ctx.fillText(xFormat(xv), X(xv), h - 5);
      }
    }
    if (baseline != null) {
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(248,250,252,0.28)";
      ctx.beginPath();
      ctx.moveTo(left, Y(baseline));
      ctx.lineTo(w - right, Y(baseline));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // reveal from left to right while animating
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 2, 0, (W + 4) * progress, h);
    ctx.clip();
    for (const ser of series) {
      if (ser.points.length < 2) continue;
      const pts = ser.points.map((p) => [X(p.x), Y(p.y)]);
      // area
      if (ser.fill) {
        const fillArea = (clipTop, clipBottom, colorTop, colorBottom) => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(left, clipTop, W, clipBottom - clipTop);
          ctx.clip();
          ctx.beginPath();
          smoothPath(ctx, pts);
          const base = baseline != null ? Y(baseline) : top + H;
          ctx.lineTo(pts.at(-1)[0], base);
          ctx.lineTo(pts[0][0], base);
          ctx.closePath();
          const g = ctx.createLinearGradient(0, clipTop, 0, clipBottom);
          g.addColorStop(0, colorTop);
          g.addColorStop(1, colorBottom);
          ctx.fillStyle = g;
          ctx.fill();
          ctx.restore();
        };
        if (baseline != null) {
          const by = Y(baseline);
          fillArea(top, by, "rgba(52,211,153,0.30)", "rgba(52,211,153,0.02)"); // above the start = profit
          fillArea(by, top + H, "rgba(244,63,94,0.02)", "rgba(244,63,94,0.30)"); // below = loss
        } else fillArea(top, top + H, ser.fill, "rgba(0,0,0,0)");
      }
      // glow pass + crisp line
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      smoothPath(ctx, pts);
      ctx.strokeStyle = ser.color;
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = (ser.width || 2) + 5;
      ctx.stroke();
      ctx.globalAlpha = 1;
      const grad = ctx.createLinearGradient(left, 0, left + W, 0);
      grad.addColorStop(0, ser.color + "66");
      grad.addColorStop(0.35, ser.color);
      grad.addColorStop(1, ser.color);
      ctx.strokeStyle = ser.color.startsWith("#") && ser.color.length === 7 ? grad : ser.color;
      ctx.lineWidth = ser.width || 2;
      ctx.shadowColor = ser.color;
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    // last value: pulsing dot + tag
    if (progress >= 1) {
      const main = series.find((x) => x.points.length >= 2);
      if (main) {
        const lp = main.points.at(-1);
        const lx = X(lp.x), ly = Y(lp.y);
        const pulse = fx.level() === "full" ? (Math.sin((now || 0) / 380) + 1) / 2 : 0.5;
        ctx.fillStyle = main.color;
        ctx.globalAlpha = 0.18 + pulse * 0.2;
        ctx.beginPath();
        ctx.arc(lx, ly, 6 + pulse * 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
        ctx.fill();
        valueTag(ctx, w, Math.max(top + 9, Math.min(top + H - 9, ly)), yFormat(lp.y), main.color);
      }
    }

    // crosshair + tooltip
    if (hover && hover.x >= left && hover.x <= left + W && progress >= 1) {
      const xv = x0 + ((hover.x - left) / W) * (x1 - x0);
      ctx.strokeStyle = "rgba(94,231,255,0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hover.x, top);
      ctx.lineTo(hover.x, top + H);
      ctx.stroke();
      ctx.setLineDash([]);
      const lines = [];
      if (xFormat) lines.push({ text: xFormat(xv), head: true });
      for (const ser of series) {
        if (!ser.points.length) continue;
        let best = ser.points[0];
        for (const p of ser.points) if (Math.abs(p.x - xv) < Math.abs(best.x - xv)) best = p;
        const px = X(best.x), py = Y(best.y);
        ctx.fillStyle = "#061020";
        ctx.strokeStyle = ser.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        lines.push({ text: `${ser.label ? ser.label + ": " : ""}${yFormat(best.y)}${baseline != null && series.length === 1 ? `  (${best.y >= baseline ? "+" : ""}${yFormat(best.y - baseline)})` : ""}`, color: ser.color });
      }
      tooltip(ctx, w, h, hover.x, hover.y, lines);
    }
  }, { live: true });
}

/** Candles with optional overlays, horizontal levels, trade markers, volume and an RSI sub-panel. */
export function candleChart(canvas, candles, { overlays = [], levels = [], rsi = null, markers = [] } = {}) {
  const sig = `${candles.length}|${candles[0]?.t}|${candles.at(-1)?.c}|${overlays.length}|${markers.length}`;
  mount(canvas, sig, (progress, hover) => {
    const s = setup(canvas);
    if (!s) return;
    const { ctx, w, h } = s;
    if (!candles.length) return emptyState(ctx, w, h, "Зареди данни");
    const left = 70, right = 62, top = 10;
    const hasVol = candles.some((c) => c.v > 0);
    const mainH = rsi ? h * 0.72 : h - 26;
    const volH = hasVol ? (mainH - top) * 0.16 : 0;
    const rsiTop = mainH + 22, rsiH = h - rsiTop - 16;
    let min = Math.min(...candles.map((c) => c.l)), max = Math.max(...candles.map((c) => c.h));
    for (const l of levels) if (l.price > min * 0.9 && l.price < max * 1.1) (min = Math.min(min, l.price)), (max = Math.max(max, l.price));
    const pad = (max - min) * 0.06;
    min -= pad;
    max += pad;
    const W = w - left - right;
    const step = W / candles.length;
    const X = (i) => left + i * step + step / 2;
    const priceBottom = mainH - volH;
    const Y = (p) => top + (1 - (p - min) / (max - min)) * (priceBottom - top);
    const digits = max > 1000 ? 1 : max > 10 ? 2 : 5;
    const { ticks } = niceTicks(min, max, 5);
    ctx.font = FONT;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of ticks) {
      const y = Y(v);
      if (y < top || y > priceBottom) continue;
      ctx.strokeStyle = GRID;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(w - right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = MUTED;
      ctx.fillText(v.toFixed(digits), left - 8, y);
    }
    // volume
    if (hasVol) {
      const vmax = Math.max(...candles.map((c) => c.v || 0)) || 1;
      candles.forEach((c, i) => {
        const vh = ((c.v || 0) / vmax) * volH * progress;
        ctx.fillStyle = c.c >= c.o ? "rgba(52,211,153,0.22)" : "rgba(244,63,94,0.22)";
        ctx.fillRect(X(i) - Math.max(1, step * 0.62) / 2, mainH - vh, Math.max(1, step * 0.62), vh);
      });
    }
    // candles grow from their middle while animating
    const bw = Math.max(1, step * 0.64);
    candles.forEach((c, i) => {
      const up = c.c >= c.o;
      const mid = (c.o + c.c) / 2;
      const k = progress;
      const g = (v) => Y(mid + (v - mid) * k);
      const col = up ? "#34d399" : "#f43f5e";
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(X(i), g(c.h));
      ctx.lineTo(X(i), g(c.l));
      ctx.stroke();
      const y1 = g(Math.max(c.o, c.c)), y2 = g(Math.min(c.o, c.c));
      const grad = ctx.createLinearGradient(0, y1, 0, y2 + 1);
      grad.addColorStop(0, up ? "rgba(52,211,153,0.95)" : "rgba(244,63,94,0.65)");
      grad.addColorStop(1, up ? "rgba(52,211,153,0.6)" : "rgba(244,63,94,0.95)");
      ctx.fillStyle = grad;
      if (i === candles.length - 1) {
        ctx.shadowColor = col;
        ctx.shadowBlur = 12;
      }
      ctx.fillRect(X(i) - bw / 2, y1, bw, Math.max(1, y2 - y1));
      ctx.shadowBlur = 0;
    });
    // overlays (EMA …) with glow
    for (const o of overlays) {
      const pts = [];
      o.values.forEach((v, i) => Number.isFinite(v) && pts.push([X(i), Y(v)]));
      if (pts.length < 2) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, 0, W * progress, h);
      ctx.clip();
      ctx.beginPath();
      smoothPath(ctx, pts);
      ctx.strokeStyle = o.color;
      ctx.lineWidth = 1.6;
      ctx.shadowColor = o.color;
      ctx.shadowBlur = 8;
      ctx.stroke();
      ctx.restore();
    }
    // levels
    for (const l of levels) {
      const y = Y(l.price);
      if (y < top || y > priceBottom) continue;
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = l.color || "rgba(139,92,246,0.85)";
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(w - right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = l.color || "#c4b5fd";
      ctx.font = FONT;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${l.label}`, left + 6, y - 3);
      valueTag(ctx, w, y, String(l.price), l.color || "#a78bfa");
    }
    // trade markers
    for (const m of markers) {
      if (m.i < 0 || m.i >= candles.length) continue;
      const buy = m.side === "buy";
      const col = buy ? "#34d399" : "#f43f5e";
      const y = buy ? Y(candles[m.i].l) + 12 : Y(candles[m.i].h) - 12;
      ctx.fillStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(X(m.i), y + (buy ? -7 : 7));
      ctx.lineTo(X(m.i) - 5, y + (buy ? 3 : -3));
      ctx.lineTo(X(m.i) + 5, y + (buy ? 3 : -3));
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    // last price line + tag
    const last = candles.at(-1);
    if (progress >= 1) {
      const ly = Y(last.c);
      const col = last.c >= last.o ? "#34d399" : "#f43f5e";
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(left, ly);
      ctx.lineTo(w - right, ly);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      valueTag(ctx, w, ly, last.c.toFixed(digits), col);
    }
    // RSI panel
    if (rsi) {
      const RY = (v) => rsiTop + (1 - v / 100) * rsiH;
      ctx.fillStyle = "rgba(244,63,94,0.06)";
      ctx.fillRect(left, RY(100), W, RY(70) - RY(100));
      ctx.fillStyle = "rgba(52,211,153,0.06)";
      ctx.fillRect(left, RY(30), W, RY(0) - RY(30));
      ctx.strokeStyle = "rgba(94,231,255,0.14)";
      ctx.strokeRect(left, rsiTop, W, rsiH);
      ctx.font = FONT;
      for (const lv of [30, 70]) {
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(left, RY(lv));
        ctx.lineTo(left + W, RY(lv));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = MUTED;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(lv, left - 8, RY(lv));
      }
      const pts = [];
      rsi.forEach((v, i) => Number.isFinite(v) && pts.push([X(i), RY(v)]));
      if (pts.length > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, rsiTop, W * progress, rsiH);
        ctx.clip();
        ctx.beginPath();
        smoothPath(ctx, pts);
        ctx.strokeStyle = "#a78bfa";
        ctx.lineWidth = 1.5;
        ctx.shadowColor = "#8b5cf6";
        ctx.shadowBlur = 8;
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = "#a78bfa";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`RSI 14${Number.isFinite(rsi.at(-1)) ? ` · ${rsi.at(-1).toFixed(1)}` : ""}`, left + 6, rsiTop + 4);
    }
    // crosshair + OHLC
    if (hover && hover.x >= left && hover.x <= left + W && progress >= 1) {
      const i = Math.max(0, Math.min(candles.length - 1, Math.floor((hover.x - left) / step)));
      const c = candles[i];
      ctx.strokeStyle = "rgba(94,231,255,0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(X(i), top);
      ctx.lineTo(X(i), rsi ? rsiTop + rsiH : mainH);
      ctx.moveTo(left, hover.y);
      ctx.lineTo(w - right, hover.y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (hover.y >= top && hover.y <= priceBottom) valueTag(ctx, w, hover.y, (min + (1 - (hover.y - top) / (priceBottom - top)) * (max - min)).toFixed(digits), "#5ee7ff");
      const ch = c.o ? ((c.c - c.o) / c.o) * 100 : 0;
      tooltip(ctx, w, h, X(i), hover.y, [
        ...(c.t ? [{ text: new Date(c.t).toLocaleString("bg-BG", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }), head: true }] : []),
        { text: `O ${c.o.toFixed(digits)}   H ${c.h.toFixed(digits)}` },
        { text: `L ${c.l.toFixed(digits)}   C ${c.c.toFixed(digits)}` },
        { text: `${ch >= 0 ? "▲" : "▼"} ${ch.toFixed(2)}%${c.v ? `   V ${Math.round(c.v).toLocaleString("bg-BG")}` : ""}`, color: ch >= 0 ? "#34d399" : "#f43f5e" },
      ]);
    }
  });
}
