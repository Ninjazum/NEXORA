// Visual effects layer: quality level (full / lite / off), reduced-motion respect, automatic downgrade on slow machines,
// count-up numbers, pointer spotlight on cards, staggered page entrance.
const KEY = "nx.fx";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

export const fx = {
  level() {
    const v = localStorage.getItem(KEY);
    if (v === "full" || v === "lite" || v === "off") return v;
    return reduced.matches ? "lite" : "full";
  },
  set(v) {
    localStorage.setItem(KEY, v);
    apply();
    dispatchEvent(new CustomEvent("nx:fx", { detail: v }));
  },
  next() {
    const order = ["full", "lite", "off"];
    this.set(order[(order.indexOf(this.level()) + 1) % 3]);
    return this.level();
  },
};
export const FX_LABEL = { full: "ПЪЛНИ", lite: "ЛЕКИ", off: "ИЗКЛ." };

function apply() {
  const l = fx.level();
  document.body.classList.toggle("fx-lite", l === "lite");
  document.body.classList.toggle("fx-off", l === "off");
}

// ── automatic downgrade: if the machine cannot keep up, use lighter effects (once, remembered) ──
function watchFps() {
  if (localStorage.getItem(KEY)) return; // the user chose
  let frames = 0, t0 = performance.now(), bad = 0;
  const loop = (now) => {
    frames++;
    if (now - t0 >= 2000) {
      const fps = (frames * 1000) / (now - t0);
      if (!document.hidden) bad = fps < 28 ? bad + 1 : 0;
      frames = 0;
      t0 = now;
      if (bad >= 3) {
        localStorage.setItem(KEY, "lite");
        apply();
        dispatchEvent(new CustomEvent("nx:fx", { detail: "lite" }));
        return;
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ── count-up numbers: KPI values animate from 0 when a page opens ──
const NUM = /(-|−)?\d{1,3}(?:[\s  ]\d{3})*(?:[.,]\d+)?|(-|−)?\d+(?:[.,]\d+)?/;
export function countUp(root) {
  if (fx.level() !== "full") return;
  const els = root.querySelectorAll(".kpi b, .hcard-big, .hcard-trio b, .ap-big, .kpis.mini .kpi b");
  els.forEach((el) => {
    if (el.children.length || el.dataset.counted === el.textContent) return;
    const text = el.textContent;
    const m = text.match(NUM);
    if (!m) return;
    const raw = m[0];
    const neg = /^[-−]/.test(raw);
    const digits = raw.replace(/^[-−]/, "");
    const decSep = /[.,]\d+$/.test(digits) && !/[\s  ]\d{3}$/.test(digits) ? digits.match(/[.,](\d+)$/) : null;
    const decimals = decSep ? decSep[1].length : 0;
    const value = Number(digits.replace(/[\s  ]/g, "").replace(",", ".")) * (neg ? -1 : 1);
    if (!Number.isFinite(value) || Math.abs(value) < 2) return;
    const usesSpace = /[\s  ]/.test(digits);
    const sep = decSep ? decSep[0][0] : ",";
    const format = (v) => {
      let s = Math.abs(v).toFixed(decimals);
      let [i, d] = s.split(".");
      if (usesSpace || Math.abs(value) >= 10000) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
      s = d ? `${i}${sep}${d}` : i;
      return (v < 0 ? (raw.startsWith("−") ? "−" : "-") : "") + s;
    };
    const t0 = performance.now(), dur = 900;
    el.dataset.counted = text;
    const step = (now) => {
      if (el.dataset.counted !== text) return; // replaced meanwhile
      const p = Math.min(1, (now - t0) / dur);
      const e = 1 - (1 - p) ** 4;
      el.textContent = text.replace(raw, format(value * e));
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = text;
    };
    requestAnimationFrame(step);
  });
}

// ── spotlight: a soft light follows the pointer over panels and cards ──
function spotlight() {
  let raf = 0, last = null;
  addEventListener("pointermove", (e) => {
    last = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (fx.level() === "off") return;
      const el = last.target.closest?.(".view .panel, .hcard, .kpi, .pipe-card, .vc-card, .cr-card");
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${last.clientX - r.left}px`);
      el.style.setProperty("--my", `${last.clientY - r.top}px`);
    });
  }, { passive: true });
}

/** Re-trigger the staggered entrance of a page's blocks. */
export function enter(view) {
  if (fx.level() === "off") return;
  view.classList.remove("entering");
  void view.offsetWidth;
  view.classList.add("entering");
  setTimeout(() => view.classList.remove("entering"), 1400);
}

export function initFx() {
  apply();
  reduced.addEventListener?.("change", apply);
  watchFps();
  spotlight();
}
