// NEXORA core — the holographic Jarvis nucleus (Canvas 2D) and the ambient background.
// Quality follows fx.level(): full = everything at display rate, lite = 30 fps and fewer layers, off = one still frame.
// Both renderers pause while invisible (other page, hidden tab) — zero cost in the background.
import { fx } from "./fx.js";

const PALETTE = {
  idle: [94, 231, 255],
  listening: [52, 211, 153],
  thinking: [167, 139, 250],
  speaking: [199, 246, 255],
  error: [244, 63, 94],
};
const TAU = Math.PI * 2;
const rgba = ([r, g, b], a) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const BAND = " NEXORA · JARVIS PROTOCOL · INTELLIGENCE ONLINE · AUTOPILOT ARMED ·";

/** Visibility-aware animation loop with an fps cap. */
function loop(canvas, draw) {
  let visible = true, last = 0, raf = 0;
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) kick();
  }).observe(canvas);
  document.addEventListener("visibilitychange", () => !document.hidden && kick());
  addEventListener("nx:fx", () => kick());
  function kick() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }
  function tick(now) {
    const level = fx.level();
    if (!visible || document.hidden) return; // resumes via kick()
    const minDt = level === "lite" ? 33 : 0;
    if (now - last >= minDt) {
      draw(now, Math.min(0.05, (now - (last || now)) / 1000), level);
      last = now;
    }
    if (level !== "off") raf = requestAnimationFrame(tick);
  }
  kick();
  return kick;
}

export function createCore(canvas) {
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0;
  let state = "idle";
  let color = [...PALETTE.idle];
  let level = 0, targetLevel = 0, energy = 0, pulse = 0;
  const particles = [], ripples = [];
  const bars = new Float32Array(96);
  const wave = new Float32Array(72);
  const gyros = [
    { rx: 0.2, ry: 0.0, sx: 0.31, sy: 0.17, r: 0.72, dots: 3 },
    { rx: 1.1, ry: 0.6, sx: -0.22, sy: 0.27, r: 0.8, dots: 2 },
    { rx: -0.7, ry: 1.3, sx: 0.18, sy: -0.24, r: 0.64, dots: 4 },
  ];

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = rect.width;
    h = rect.height;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    kick?.();
  }

  function spawn(R, mode) {
    const a = Math.random() * TAU;
    particles.push(mode === "in"
      ? { a, r: R * (1.05 + Math.random() * 0.4), v: -(0.4 + Math.random() * 0.8), spin: 0.6 + Math.random(), life: 1, mode, s: 1 + Math.random() * 1.4 }
      : { a, r: R * 0.18, v: 2 + Math.random() * 4, spin: (Math.random() - 0.5) * 0.4, life: 1, mode, s: 1 + Math.random() * 1.6 });
  }

  /** A ring tilted in 3D, projected to 2D; front half brighter than the back half. */
  function gyro(g, t, R, c, q) {
    const ax = g.rx + t * g.sx * (1 + energy), ay = g.ry + t * g.sy * (1 + energy);
    const N = q === "full" ? 72 : 40;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * TAU;
      let x = Math.cos(a) * R * g.r, y = Math.sin(a) * R * g.r, z = 0;
      const y1 = y * Math.cos(ax) - z * Math.sin(ax), z1 = y * Math.sin(ax) + z * Math.cos(ax);
      const x2 = x * Math.cos(ay) + z1 * Math.sin(ay), z2 = -x * Math.sin(ay) + z1 * Math.cos(ay);
      pts.push([x2, y1, z2]);
    }
    for (let i = 0; i < N; i++) {
      const z = (pts[i][2] + pts[i + 1][2]) / 2 / (R * g.r);
      ctx.strokeStyle = rgba(c, 0.08 + (z + 1) * 0.16);
      ctx.lineWidth = 1 + (z + 1) * 0.5;
      ctx.beginPath();
      ctx.moveTo(pts[i][0], pts[i][1]);
      ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
      ctx.stroke();
    }
    for (let d = 0; d < g.dots; d++) {
      const i = Math.floor((((t * 0.15 * (d + 1) + d / g.dots) % 1) + 1) % 1 * N);
      const p = pts[i], z = p[2] / (R * g.r);
      ctx.fillStyle = rgba(c, 0.5 + z * 0.4);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 1.6 + (z + 1) * 1.4, 0, TAU);
      ctx.fill();
    }
  }

  function draw(now, dt, q) {
    const t = now / 1000;
    const target = PALETTE[state] || PALETTE.idle;
    color = mix(color, target, Math.min(1, dt * 3));
    const auto = state === "speaking" ? 0.3 + 0.35 * Math.abs(Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1)) : state === "thinking" ? 0.25 + 0.1 * Math.sin(t * 4) : 0;
    const want = Math.max(targetLevel, auto);
    level += (want - level) * Math.min(1, dt * (want > level ? 14 : 4));
    energy += ((state === "idle" ? 0.15 : state === "error" ? 0.3 : 0.8) - energy) * Math.min(1, dt * 2);
    pulse = Math.max(0, pulse - dt * 1.4);
    if (q === "off") dt = 0;

    ctx.clearRect(0, 0, w, h);
    const R = Math.max(40, Math.min(w, h) * 0.38);
    const c = color;
    ctx.save();
    ctx.translate(w / 2, h / 2 - h * 0.03);
    ctx.globalCompositeOperation = "lighter";

    // ambient bloom
    const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.5);
    bloom.addColorStop(0, rgba(c, 0.18 + level * 0.2 + pulse * 0.2));
    bloom.addColorStop(0.4, rgba(c, 0.05));
    bloom.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = bloom;
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.5, 0, TAU);
    ctx.fill();

    // radar sweep (conic) — the scanning beam
    if (q === "full" && ctx.createConicGradient) {
      const sweep = ctx.createConicGradient(t * (0.9 + energy * 1.5), 0, 0);
      sweep.addColorStop(0, rgba(c, 0.22));
      sweep.addColorStop(0.08, rgba(c, 0.02));
      sweep.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = sweep;
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.06, 0, TAU);
      ctx.fill();
    }

    // outer tick ring
    ctx.save();
    ctx.rotate(t * 0.04);
    const ticks = q === "full" ? 180 : 90;
    for (let i = 0; i < ticks; i++) {
      const a = (i / ticks) * TAU;
      const major = i % (ticks / 12) === 0;
      const r1 = R * 1.08, r2 = r1 + (major ? 12 : i % 5 === 0 ? 7 : 3.5);
      ctx.strokeStyle = rgba(c, major ? 0.75 : 0.26);
      ctx.lineWidth = major ? 1.6 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.stroke();
    }
    ctx.restore();

    // rotating text band
    if (q === "full") {
      ctx.save();
      ctx.rotate(-t * 0.06);
      ctx.fillStyle = rgba(c, 0.5);
      ctx.font = `600 ${Math.max(9, R * 0.048)}px "Rajdhani", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chars = BAND.repeat(2).split("");
      const step = TAU / chars.length;
      chars.forEach((ch, i) => {
        ctx.save();
        ctx.rotate(i * step);
        ctx.translate(0, -R * 1.3);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      });
      ctx.restore();
    }

    // readout arcs (level / energy) with tick labels
    const arc = (radius, from, len, alpha, lw) => {
      ctx.strokeStyle = rgba(c, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(0, 0, radius, from, from + len);
      ctx.stroke();
    };
    arc(R * 1.18, Math.PI * 0.78, Math.PI * 0.44, 0.15, 3);
    arc(R * 1.18, Math.PI * 0.78, Math.PI * 0.44 * Math.min(1, 0.15 + level), 0.85, 3);
    arc(R * 1.18, -Math.PI * 0.22, Math.PI * 0.44, 0.15, 3);
    arc(R * 1.18, -Math.PI * 0.22, Math.PI * 0.44 * energy, 0.7, 3);

    // segmented ring
    ctx.save();
    ctx.rotate(-t * (0.15 + energy * 0.5));
    ctx.lineWidth = Math.max(2, R * 0.02);
    for (let i = 0; i < 6; i++) arc(R * 0.98, (i / 6) * TAU, TAU / 6 - 0.22 - (i % 2) * 0.35, i % 2 ? 0.35 : 0.9, Math.max(2, R * 0.02));
    ctx.restore();

    // 3D gyroscope rings
    for (const g of q === "full" ? gyros : gyros.slice(0, 1)) gyro(g, t, R, c, q);

    // frequency bars
    const n = bars.length;
    for (let i = 0; i < n; i++) {
      const noise = Math.sin(i * 0.9 + t * 5.1) * 0.5 + Math.sin(i * 0.37 - t * 3.3) * 0.35 + Math.sin(i * 2.1 + t * 9) * 0.15;
      bars[i] += (0.08 + (0.5 + noise * 0.5) * (0.12 + level * 0.95) - bars[i]) * Math.min(1, dt * 12);
    }
    ctx.lineCap = "round";
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU - Math.PI / 2;
      const r1 = R * 0.58, r2 = r1 + R * 0.24 * bars[i];
      ctx.strokeStyle = rgba(c, 0.22 + bars[i] * 0.7);
      ctx.lineWidth = Math.max(1.2, R * 0.012);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.stroke();
    }

    // voice waveform ring (reacts to the mic / Jarvis's voice)
    for (let i = 0; i < wave.length; i++) {
      const target = Math.sin(i * 0.55 + t * 6) * 0.5 + Math.sin(i * 1.7 - t * 4.2) * 0.3 + Math.sin(i * 3.1 + t * 11) * 0.2;
      wave[i] += (target * (0.04 + level * 0.9) - wave[i]) * Math.min(1, dt * 10);
    }
    ctx.beginPath();
    for (let i = 0; i <= wave.length; i++) {
      const k = i % wave.length;
      const a = (k / wave.length) * TAU;
      const r = R * (0.5 + wave[k] * 0.09);
      i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.strokeStyle = rgba(c, 0.55 + level * 0.4);
    ctx.lineWidth = 1.6;
    ctx.shadowColor = rgba(c, 0.9);
    ctx.shadowBlur = q === "full" ? 12 : 0;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // hexagon lattice
    const hex = (radius, rot, alpha, lw) => {
      ctx.save();
      ctx.rotate(rot);
      ctx.strokeStyle = rgba(c, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * TAU;
        i ? ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius) : ctx.moveTo(Math.cos(a) * radius, Math.sin(a) * radius);
      }
      ctx.stroke();
      ctx.restore();
    };
    const breathe = 1 + level * 0.12 + pulse * 0.15;
    hex(R * 0.38 * breathe, t * 0.25, 0.75, 2);
    hex(R * 0.29 * breathe, -t * 0.4 + 0.5, 0.45, 1.3);
    hex(R * 0.2 * breathe, t * 0.7, 0.3, 1);

    // nucleus + lens flare
    const nr = R * (0.12 + level * 0.06 + pulse * 0.05);
    const core = ctx.createRadialGradient(0, 0, 0, 0, 0, nr * 2.4);
    core.addColorStop(0, "rgba(255,255,255,1)");
    core.addColorStop(0.22, rgba(c, 0.95));
    core.addColorStop(0.6, rgba(c, 0.25));
    core.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(0, 0, nr * 2.4, 0, TAU);
    ctx.fill();
    if (q === "full") {
      const fl = nr * (5 + level * 4);
      for (const [rot, a] of [[0, 0.5], [Math.PI / 2, 0.35]]) {
        ctx.save();
        ctx.rotate(rot + Math.sin(t * 0.3) * 0.05);
        const g = ctx.createLinearGradient(-fl, 0, fl, 0);
        g.addColorStop(0, rgba(c, 0));
        g.addColorStop(0.5, rgba([255, 255, 255], a));
        g.addColorStop(1, rgba(c, 0));
        ctx.fillStyle = g;
        ctx.fillRect(-fl, -0.8, fl * 2, 1.6);
        ctx.restore();
      }
    }

    // ripples
    if (state === "speaking" && level > 0.45 && Math.random() < dt * 5) ripples.push({ r: nr, a: 0.6 });
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.r += dt * R * 0.6;
      rp.a -= dt * 0.55;
      if (rp.a <= 0) {
        ripples.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = rgba(c, rp.a);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, rp.r, 0, TAU);
      ctx.stroke();
    }

    // particles
    const cap = q === "full" ? 200 : 60;
    if (state === "thinking" && particles.length < cap) for (let i = 0; i < 3; i++) spawn(R, "in");
    if (state === "listening" && Math.random() < level * 0.9) spawn(R, "in");
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      if (p.mode === "in") {
        p.r += p.v * R * dt;
        p.a += p.spin * dt * 1.5;
        if (p.r < R * 0.15) {
          particles.splice(i, 1);
          continue;
        }
      } else {
        p.r += p.v * R * dt * 0.5;
        p.v *= 0.985;
        p.a += p.spin * dt;
        p.life -= dt * 0.7;
        if (p.life <= 0) {
          particles.splice(i, 1);
          continue;
        }
      }
      ctx.fillStyle = rgba(c, p.mode === "in" ? Math.min(1, (p.r / R - 0.15) * 2) : p.life);
      ctx.beginPath();
      ctx.arc(Math.cos(p.a) * p.r, Math.sin(p.a) * p.r, p.s, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  const kick = loop(canvas, draw);
  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    setState(s) {
      if (s !== state) {
        state = s;
        pulse = 1;
        kick();
      }
    },
    setLevel(v) {
      targetLevel = Math.max(0, Math.min(1, v));
    },
    burst() {
      const R = Math.min(w, h) * 0.38;
      for (let i = 0; i < 160; i++) spawn(R, "out");
      pulse = 1;
      ripples.push({ r: R * 0.15, a: 0.9 }, { r: R * 0.05, a: 0.7 });
    },
    ping() {
      pulse = Math.max(pulse, 0.6);
      ripples.push({ r: Math.min(w, h) * 0.06, a: 0.5 });
    },
  };
}

/** Ambient background: 3 parallax depth layers, plexus links, drifting nebulae and rare data comets. */
export function createBackground(canvas) {
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0;
  const layers = [[], [], []]; // far → near
  const comets = [];
  let mx = 0, my = 0, px = 0, py = 0;
  addEventListener("pointermove", (e) => {
    mx = e.clientX / innerWidth - 0.5;
    my = e.clientY / innerHeight - 0.5;
  }, { passive: true });

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    w = innerWidth;
    h = innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const base = (w * h) / 30000;
    [0.9, 0.6, 0.3].forEach((k, li) => {
      const want = Math.round(base * k);
      const L = layers[li];
      while (L.length < want) L.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.12 * (li + 1), vy: (Math.random() - 0.5) * 0.12 * (li + 1), r: (Math.random() * 0.8 + 0.4) * (li + 1) * 0.7, tw: Math.random() * TAU });
      L.length = want;
    });
  }
  addEventListener("resize", resize);
  resize();

  function draw(now, dt, q) {
    const t = now / 1000;
    ctx.clearRect(0, 0, w, h);
    if (q === "off") return;
    px += (mx - px) * 0.04;
    py += (my - py) * 0.04;

    // nebulae
    const neb = (x, y, r, col, a) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${col},${a})`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    neb(w * (0.25 + Math.sin(t * 0.03) * 0.08) - px * 30, h * (0.35 + Math.cos(t * 0.025) * 0.08) - py * 30, Math.max(w, h) * 0.45, "34,211,238", 0.05);
    neb(w * (0.78 + Math.cos(t * 0.02) * 0.07) - px * 20, h * (0.7 + Math.sin(t * 0.035) * 0.07) - py * 20, Math.max(w, h) * 0.4, "139,92,246", 0.045);

    layers.forEach((L, li) => {
      if (q === "lite" && li === 0) return;
      const depth = (li + 1) / 3;
      const ox = -px * 40 * depth, oy = -py * 40 * depth;
      for (const p of L) {
        p.x = (p.x + p.vx * dt * 60 + w) % w;
        p.y = (p.y + p.vy * dt * 60 + h) % h;
      }
      // plexus links on the two nearer layers (spatial grid keeps it O(n))
      if (li > 0) {
        const cell = 110, grid = new Map();
        for (const p of L) {
          const k = `${(p.x / cell) | 0},${(p.y / cell) | 0}`;
          (grid.get(k) || grid.set(k, []).get(k)).push(p);
        }
        ctx.lineWidth = 0.6 * depth + 0.2;
        for (const a of L) {
          const gx = (a.x / cell) | 0, gy = (a.y / cell) | 0;
          for (let dx = 0; dx <= 1; dx++)
            for (let dy = -1; dy <= 1; dy++) {
              const cellPts = grid.get(`${gx + dx},${gy + dy}`);
              if (!cellPts) continue;
              for (const b of cellPts) {
                if (b === a || (dx === 0 && b.x < a.x)) continue;
                const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
                if (d > 12000) continue;
                ctx.strokeStyle = `rgba(99,140,241,${0.13 * depth * (1 - d / 12000)})`;
                ctx.beginPath();
                ctx.moveTo(a.x + ox, a.y + oy);
                ctx.lineTo(b.x + ox, b.y + oy);
                ctx.stroke();
              }
            }
        }
      }
      for (const p of L) {
        const tw = 0.55 + 0.45 * Math.sin(t * 1.3 + p.tw);
        ctx.fillStyle = `rgba(94,231,255,${(0.2 + depth * 0.45) * tw})`;
        ctx.beginPath();
        ctx.arc(p.x + ox, p.y + oy, p.r, 0, TAU);
        ctx.fill();
      }
    });

    // data comets
    if (q === "full" && Math.random() < dt * 0.25 && comets.length < 2) {
      const fromLeft = Math.random() < 0.5;
      comets.push({ x: fromLeft ? -50 : w + 50, y: Math.random() * h * 0.7, vx: (fromLeft ? 1 : -1) * (500 + Math.random() * 400), vy: 80 + Math.random() * 120, life: 1 });
    }
    for (let i = comets.length - 1; i >= 0; i--) {
      const c = comets[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.life -= dt * 0.6;
      if (c.life <= 0 || c.x < -100 || c.x > w + 100) {
        comets.splice(i, 1);
        continue;
      }
      const tail = 0.12;
      const g = ctx.createLinearGradient(c.x, c.y, c.x - c.vx * tail, c.y - c.vy * tail);
      g.addColorStop(0, `rgba(199,246,255,${0.7 * c.life})`);
      g.addColorStop(1, "rgba(94,231,255,0)");
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(c.x - c.vx * tail, c.y - c.vy * tail);
      ctx.stroke();
    }
  }
  // the background never needs more than ~40 fps
  let last = 0;
  loop(canvas, (now, dt, q) => {
    if (q === "full" && now - last < 24) return;
    draw(now, Math.min(0.05, (now - (last || now)) / 1000), q);
    last = now;
  });
}
