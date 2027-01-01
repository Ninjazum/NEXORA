// The assistant's core: the six working lines of NEXORA meet at one interchange.
// Idle: straight lines. Listening and speaking: the lines carry the sound as waves. Thinking: trains run to the centre.
import { fx } from "./fx.js";
import { tint } from "./tint.js";

const LINES = ["--l2", "--l3", "--l4", "--l5", "--l6", "--l7"];
const STATE = { idle: "--ink", listening: "--ok", thinking: "--l2", speaking: "--ink", error: "--err" };

export function createCore(canvas) {
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, raf = 0, last = 0, t = 0;
  let state = "idle", level = 0, target = 0, flow = 0, pulse = 0;
  const waves = []; // rings that leave the interchange

  function resize() {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    w = r.width;
    h = r.height;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    kick();
  }

  /** Height of line i at x: parallel tracks at the edges, a tight bundle in the middle, plus the sound wave. */
  function trackY(i, x) {
    const cy = h * 0.44, k = i - 2.5, far = Math.min(h * 0.13, 40), near = 11;
    const d = Math.min(1, Math.max(0, (Math.abs(x - w / 2) - w * 0.17) / (w * 0.1))); // 0 in the bundle, 1 outside; a 45°-like ramp between
    const env = Math.max(0, 1 - Math.abs(x - w / 2) / (w * 0.5));
    return cy + k * (near + (far - near) * d) + Math.sin(x * 0.022 + t * 5 + i * 0.9) * level * h * 0.15 * env;
  }

  function draw() {
    ctx.clearRect(0, 0, w, h);
    const width = Math.max(5, Math.min(9, h / 42));
    ctx.lineJoin = ctx.lineCap = "round";
    LINES.forEach((c, i) => {
      ctx.strokeStyle = tint(state === "error" ? "--muted" : c);
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let x = -10; x <= w + 10; x += 6) x < 0 ? ctx.moveTo(x, trackY(i, x)) : ctx.lineTo(x, trackY(i, x));
      ctx.stroke();
      if (flow > 0.02) {
        ctx.fillStyle = tint("--panel", flow);
        for (const side of [0, 1]) {
          const p = (t * 0.32 + i * 0.17 + side * 0.5) % 1;
          const x = side ? w - (p * w) / 2 : (p * w) / 2;
          ctx.beginPath();
          ctx.arc(x, trackY(i, x), width * 0.34, 0, 7);
          ctx.fill();
        }
      }
    });
    const cx = w / 2, cy = h * 0.44, R = Math.max(34, Math.min(h * 0.17, 62)) * (1 + level * 0.12 + pulse * 0.08);
    const ring = tint(STATE[state] || "--ink");
    for (const q of waves) {
      ctx.strokeStyle = tint("--ink", q.a);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, R + q.r, 0, 7);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, 7);
    ctx.fillStyle = tint("--panel");
    ctx.fill();
    ctx.strokeStyle = ring;
    ctx.lineWidth = 8;
    ctx.stroke();
    // the N of NEXORA inside the interchange
    const s = R * 0.36;
    ctx.beginPath();
    ctx.moveTo(cx - s, cy + s);
    ctx.lineTo(cx - s, cy - s);
    ctx.lineTo(cx + s, cy + s);
    ctx.lineTo(cx + s, cy - s);
    ctx.lineWidth = Math.max(6, R * 0.17);
    ctx.stroke();
  }

  function frame(now) {
    raf = 0;
    if (!canvas.isConnected || !canvas.offsetParent || document.hidden) return; // started again by kick()
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    const still = fx.level() === "off";
    t += dt;
    // without a measured level (browser voice) speech still moves the lines a little
    const want = state === "speaking" || state === "listening" ? Math.max(target, 0.18 + 0.1 * Math.sin(t * 3)) : 0;
    level += ((still ? 0 : want) - level) * Math.min(1, dt * 8);
    flow += ((state === "thinking" && !still ? 1 : 0) - flow) * Math.min(1, dt * 5);
    pulse = Math.max(0, pulse - dt * 2);
    for (const q of waves) (q.r += dt * 130), (q.a -= dt * 0.7);
    while (waves[0]?.a <= 0) waves.shift();
    draw();
    // at rest nothing moves, so nothing is drawn
    if (level > 0.005 || flow > 0.005 || pulse || waves.length || want || state === "thinking") if (!still) raf = requestAnimationFrame(frame);
  }
  function kick() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  new ResizeObserver(resize).observe(canvas);
  for (const ev of ["nx:theme", "nx:fx", "hashchange"]) addEventListener(ev, kick);
  document.addEventListener("visibilitychange", kick);
  document.fonts?.ready.then(kick);

  const ring = (a) => fx.level() !== "off" && waves.push({ r: 0, a });
  return {
    setState(s) {
      if (s !== state) (state = s), (pulse = 1);
      kick();
    },
    setLevel(v) {
      target = Math.max(0, Math.min(1, v));
      kick();
    },
    burst() {
      ring(0.9);
      setTimeout(() => (ring(0.7), kick()), 160);
      setTimeout(() => (ring(0.5), kick()), 320);
      kick();
    },
    ping() {
      pulse = 1;
      ring(0.5);
      kick();
    },
  };
}
