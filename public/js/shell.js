// Shell behaviour: Ctrl+K command palette, "?" page help, attention bell, emergency shortcut.
import { ALL_PAGES, pageOf } from "./nav.js";
import { HELP } from "./help.js";
import { api, toast, emit, esc } from "./ui.js";
import { fx, FX_LABEL } from "./fx.js";

const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

// ── actions available from the palette ──
const ACTIONS = [
  { id: "ask", icon: "◈", label: "Попитай Nexora…", desc: "Изпраща текста към AI асистента", kw: "ai ask nexora питай", run: (q) => emit("assistant:ask", q || "Какво е най-важното днес?") },
  { id: "broadcast", icon: "◐", label: "ЕФИР режим (скрий суми)", desc: "Ctrl+B — за споделяне на екрана", kw: "broadcast ефир скрий", run: () => document.getElementById("cell-broadcast")?.click() },
  { id: "fx", icon: "✧", label: "Анимации: пълни / леки / изкл.", desc: "Качество на ефектите (леки = по-малко натоварване)", kw: "animations анимации ефекти fx performance бързо", run: () => toast(`Анимации: ${FX_LABEL[fx.next()]}`, "ok") },
  { id: "theme", icon: "◐", label: "Светла / тъмна тема", desc: "Сменя цветовете на целия интерфейс", kw: "theme dark light тема тъмна светла", run: () => document.getElementById("btn-theme").click() },
  { id: "backup", icon: "⤓", label: "Backup сега", desc: "Копие на всички данни", kw: "backup архив", run: async () => { await api("/system/backup", { method: "POST" }); toast("Backup-ът е в опашката.", "ok"); } },
  { id: "scan", icon: "⌕", label: "Сканирай пазарите", desc: "Режим и сигнали на всички символи", kw: "scan скенер", run: async () => { location.hash = "#/scanner"; await api("/scanner/run", { method: "POST", body: {} }).catch(() => {}); } },
  { id: "hunt", icon: "⌖", label: "Product Hunter — търси сега", desc: "Нови продукти по ключовите думи", kw: "hunter продукти търси", run: async () => { await api("/commerce/pipeline/hunt", { method: "POST" }); toast("Product Hunter търси…", "info"); location.hash = "#/pipeline"; } },
  { id: "emergency", icon: "■", label: "EMERGENCY STOP", desc: "Спира всичко автоматично, търговията и рекламите", kw: "emergency stop спри всичко kill", danger: true, run: async () => { if (!confirm("EMERGENCY STOP?\n\nСпира всички автоматични действия, търговията и рекламните кампании.")) return; await api("/autopilot/emergency", { method: "POST", body: { reason: "от търсачката" } }); toast("EMERGENCY STOP", "error"); } },
  { id: "logout", icon: "⏻", label: "Изход", desc: "Край на сесията", kw: "logout изход", run: async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); location.reload(); } },
];

function results(q) {
  const tokens = norm(q).split(/\s+/).filter(Boolean);
  const score = (item) => {
    const hay = norm(`${item.label} ${item.desc} ${item.kw || ""} ${item.area?.label || ""} ${item.group || ""}`);
    if (!tokens.every((t) => hay.includes(t))) return null;
    const lab = norm(item.label);
    return 1 + (tokens[0] && lab.startsWith(tokens[0]) ? 10 : 0) + (tokens.every((t) => lab.includes(t)) ? 5 : 0) - lab.length / 100;
  };
  const pages = ALL_PAGES.map((p) => ({ type: "page", ...p, s: score(p) })).filter((x) => x.s != null);
  const acts = ACTIONS.map((a) => ({ type: "action", ...a, s: score(a) })).filter((x) => x.s != null).map((x) => ({ ...x, s: x.s - 0.5 }));
  const out = [...pages, ...acts].sort((a, b) => b.s - a.s).slice(0, 12);
  if (q.trim() && !out.some((x) => x.id === "ask")) out.push({ type: "action", ...ACTIONS[0], label: `Попитай Nexora: „${q.trim()}“` });
  return q.trim() ? out : [...ALL_PAGES.filter((p) => ["home", "assistant", "approvals", "pipeline", "runner", "ads", "support"].includes(p.r)).map((p) => ({ type: "page", ...p })), ...ACTIONS.slice(1, 6).map((a) => ({ type: "action", ...a }))];
}

let sel = 0, list = [];
function openPalette(prefill = "") {
  const box = document.getElementById("palette");
  box.hidden = false;
  const input = box.querySelector("input");
  input.value = prefill;
  draw("");
  setTimeout(() => input.focus(), 10);
}
const closePalette = () => (document.getElementById("palette").hidden = true);
function draw(q) {
  list = results(q);
  sel = 0;
  render();
}
function render() {
  document.getElementById("palette-list").innerHTML = list
    .map((x, i) => `<button class="pal-item ${i === sel ? "sel" : ""} ${x.danger ? "danger" : ""}" data-i="${i}">${x.type === "page" ? `<span class="bullet" data-line="${x.area.n}">${x.area.n}</span>` : `<span class="pal-ico">${x.icon || "·"}</span>`}<span class="pal-main"><b>${esc(x.label)}</b><small>${esc(x.desc || "")}</small></span><span class="pal-meta">${x.type === "page" ? esc(x.group || x.area.label) : "действие"}</span></button>`)
    .join("") || `<div class="note" style="padding:14px">Нищо не е намерено.</div>`;
}
function choose(i) {
  const x = list[i];
  if (!x) return;
  const q = document.querySelector("#palette input").value;
  closePalette();
  if (x.type === "page") location.hash = `#/${x.r}`;
  else Promise.resolve(x.run(q)).catch((err) => toast(err.message, "error"));
}

// ── help drawer ──
export function renderHelp(route) {
  const h = HELP[route];
  const p = pageOf(route);
  const box = document.getElementById("help-body");
  if (!box) return;
  document.getElementById("btn-help")?.classList.toggle("has", Boolean(h));
  box.innerHTML = h
    ? `<div class="help-kicker">${esc(p.area.label)}${p.group ? ` · ${esc(p.group)}` : ""}</div><h3>${esc(p.label)}</h3>
       <p class="help-what">${esc(h.what)}</p>
       <div class="help-lbl">Как се ползва</div><ol class="help-steps">${h.how.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
       ${h.tip ? `<div class="help-tip">${esc(h.tip)}</div>` : ""}
       ${h.related?.length ? `<div class="help-lbl">Свързано</div><div class="help-rel">${h.related.map((r) => `<a href="#/${r}"><span class="bullet" data-line="${pageOf(r).area.n}">${pageOf(r).area.n}</span>${esc(pageOf(r).label)}</a>`).join("")}</div>` : ""}`
    : `<p class="note">Няма описание за тази страница.</p>`;
}

// ── attention bell ──
export async function refreshAttention() {
  const d = await api("/home").catch(() => null);
  if (!d) return null;
  const n = d.attention.filter((a) => a.level !== "info").length;
  const b = document.getElementById("bell-count");
  b.hidden = !d.attention.length;
  b.textContent = d.attention.length;
  b.classList.toggle("hot", n > 0);
  document.getElementById("bell-list").innerHTML = d.attention.length
    ? d.attention.map((a) => `<a class="att ${a.level}" href="${a.href}"><i></i><span><small>${esc(a.area)}</small>${esc(a.text)}</span></a>`).join("")
    : `<div class="note" style="padding:12px">Всичко е наред. ✓</div>`;
  emit("home:data", d);
  return d;
}

export function initShell() {
  document.getElementById("search-btn").addEventListener("click", () => openPalette());
  const pal = document.getElementById("palette");
  pal.addEventListener("click", (e) => {
    if (e.target === pal) return closePalette();
    const b = e.target.closest("[data-i]");
    if (b) choose(Number(b.dataset.i));
  });
  const input = pal.querySelector("input");
  input.addEventListener("input", () => draw(input.value));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") (sel = Math.min(list.length - 1, sel + 1)), render(), e.preventDefault();
    else if (e.key === "ArrowUp") (sel = Math.max(0, sel - 1)), render(), e.preventDefault();
    else if (e.key === "Enter") choose(sel), e.preventDefault();
    else if (e.key === "Escape") closePalette();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      pal.hidden ? openPalette() : closePalette();
    } else if (e.key === "F1") {
      e.preventDefault();
      document.body.classList.toggle("help-open");
    } else if (e.key === "Escape") {
      document.body.classList.remove("help-open");
      document.getElementById("bell-pop").hidden = true;
    }
  });
  document.getElementById("btn-help").addEventListener("click", () => document.body.classList.toggle("help-open"));
  document.getElementById("help-close").addEventListener("click", () => document.body.classList.remove("help-open"));
  document.getElementById("help-drawer").addEventListener("click", (e) => {
    if (e.target.closest("a[href^='#/']")) document.body.classList.remove("help-open");
  });
  const bell = document.getElementById("bell");
  bell.addEventListener("click", (e) => {
    e.stopPropagation();
    const pop = document.getElementById("bell-pop");
    pop.hidden = !pop.hidden;
    if (!pop.hidden) refreshAttention();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#bell-pop")) document.getElementById("bell-pop").hidden = true;
  });
  refreshAttention();
  setInterval(refreshAttention, 60_000);
  if (localStorage.getItem("nx.tour") !== "3") showTour();
}

/** One-time intro to the line map. */
function showTour() {
  const el = document.createElement("div");
  el.className = "tour";
  el.innerHTML = `<h4>NEXORA вече е карта</h4>
    <div class="tour-row"><svg class="ico"><use href="#i-map"/></svg><span>Всяка от седемте области е линия със свой цвят. Страниците са спирки по нея.</span></div>
    <div class="tour-row"><svg class="ico"><use href="#i-stop"/></svg><span>Черният кръг „Ти решаваш“ на началния екран показва къде линията чака твоето одобрение.</span></div>
    <div class="tour-row"><svg class="ico"><use href="#i-search"/></svg><span>Ctrl+K намира всяка страница или действие.</span></div>
    <button class="btn primary small">Разбрах</button>`;
  document.body.appendChild(el);
  el.querySelector("button").addEventListener("click", () => {
    localStorage.setItem("nx.tour", "3");
    el.remove();
  });
}
