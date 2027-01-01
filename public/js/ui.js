// Shared helpers for every NEXORA view: DOM, formatting, API calls, toasts, charts.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const fmt = {
  money: (n, cur = "USD") => {
    if (n == null || !Number.isFinite(+n)) return "—";
    const sym = { USD: "$", EUR: "€", GBP: "£", JPY: "¥" }[cur];
    const abs = Math.abs(+n).toLocaleString("bg-BG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${n < 0 ? "−" : ""}${sym ? sym + abs : abs + " " + cur}`;
  },
  eur: (n) => fmt.money(n, "EUR"),
  num: (n, d = 2) => (n == null || !Number.isFinite(+n) ? "—" : (+n).toLocaleString("bg-BG", { maximumFractionDigits: d, minimumFractionDigits: 0 })),
  pct: (n, d = 1) => (n == null || !Number.isFinite(+n) ? "—" : `${(+n).toFixed(d)}%`),
  signed: (n, d = 2) => (n == null ? "—" : `${n > 0 ? "+" : ""}${(+n).toFixed(d)}`),
  time: (ts) => new Date(ts).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" }),
  dt: (ts) => new Date(ts).toLocaleString("bg-BG", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
  date: (ts) => new Date(ts).toLocaleDateString("bg-BG", { day: "2-digit", month: "short", year: "numeric" }),
  cls: (n) => (n > 0 ? "pos" : n < 0 ? "neg" : ""),
};

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("/api" + path, { method, headers: { "x-nexora": "1", "x-nexora-lang": document.documentElement.lang, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }).catch(() => {
    throw new Error("Няма връзка със сървъра на NEXORA. Провери дали още е пуснат и опитай пак.");
  });
  if (res.status === 401) {
    location.reload(); // session expired → login screen
    throw new Error("Нужен е вход.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || (res.status >= 500 ? `Сървърът върна грешка (${res.status}). Опитай пак; подробностите са в лога му.` : `HTTP ${res.status}`));
  return data;
}

/** Run an async action with a busy button and a toast on error. */
export async function withBusy(btn, fn) {
  btn?.classList.add("busy");
  try {
    return await fn();
  } catch (err) {
    toast(err.message, "error");
    throw err;
  } finally {
    btn?.classList.remove("busy");
  }
}

export function toast(message, level = "info") {
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.textContent = message;
  el.style.setProperty("--t", "4.8s");
  $("#toasts").appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 380);
  }, 4800);
}

export async function copyText(text, label = "Копирано") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, "ok");
  } catch {
    toast("Копирането не е позволено в този браузър.", "error");
  }
}

/** Simple event hub between the WebSocket and the views. */
export const hub = new EventTarget();
export const on = (type, fn) => hub.addEventListener(type, (e) => fn(e.detail));
export const emit = (type, detail) => hub.dispatchEvent(new CustomEvent(type, { detail }));

export function meter(label, value, limit, unit = "") {
  const pct = limit > 0 ? Math.min(100, (value / limit) * 100) : 0;
  const cls = pct > 75 ? "high" : pct > 45 ? "mid" : "";
  return `<div class="meter ${cls}"><div class="top"><span>${esc(label)}</span><b>${fmt.num(value)} / ${fmt.num(limit)} ${esc(unit)} · ${pct.toFixed(0)}%</b></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;
}

export function placeholder({ phase, title, intro, items, need }) {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p>${esc(intro)}</p></div></div>
  <section class="panel phase" style="max-width:820px">
    <span class="phase-badge">${esc(phase)}</span>
    <h3 style="margin:0;font-family:var(--f-body);color:var(--ink)">ПЛАНИРАНО</h3>
    <ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>
    ${need ? `<div class="need"><b>Нужно за старт:</b> ${esc(need)}</div>` : ""}
  </section>`;
}

// ── canvas charts: see charts.js (smooth curves, hover tooltips, animated draw-in) ──
export { lineChart, candleChart } from "./charts.js";

// client-side indicator helpers for charts
export function emaSeries(values, n) {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (n + 1);
  let prev;
  for (let i = 0; i < values.length; i++) {
    if (i === n - 1) prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else if (i >= n) prev = values[i] * k + prev * (1 - k);
    else continue;
    out[i] = prev;
  }
  return out;
}
export function rsiSeries(values, n = 14) {
  const out = new Array(values.length).fill(NaN);
  let g = 0, l = 0;
  for (let i = 1; i < values.length; i++) {
    const ch = values[i] - values[i - 1];
    const up = Math.max(0, ch), dn = Math.max(0, -ch);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l ? 100 - 100 / (1 + g / l) : 100; } }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = l ? 100 - 100 / (1 + g / l) : 100; }
  }
  return out;
}

/** Redraw charts in a view when it becomes visible or the window resizes. */
export function onResize(fn) {
  let t;
  addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(fn, 120);
  });
}
