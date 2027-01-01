// Command-center screens: AI network (live graph), Tasks, Brain, Security, Finance.
import { $, $$, esc, fmt, api, withBusy, toast, on, lineChart } from "../ui.js";
import { accessPanels, mountAccess, refreshAccess } from "./security-access.js";
import { store } from "../store.js";

const DEPT_LABEL = { assistant: "Личен асистент", trading: "Trading", commerce: "Магазини", intel: "Разузнаване", marketing: "Маркетинг", support: "Обслужване", finance: "Финанси", security: "Защита", brain: "Мозъкът" };
const hhmmss = (ts) => new Date(ts).toTimeString().slice(0, 8);

function sparkline(values, color, w = 90, h = 22) {
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" class="spark-mini"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

// ═══════════════════ NEURAL NETWORK GRAPH ═══════════════════════

class NetworkGraph {
  constructor(canvas, { onSelect }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSelect = onSelect;
    this.nodes = [];
    this.edges = [];
    this.particles = [];
    this.pulses = new Map();
    this.view = { x: 0, y: 0, k: 1 };
    this.hover = null;
    this.selected = null;
    this.running = false;
    this.bind();
  }

  setData(state) {
    const depts = state.departments;
    const N = depts.length;
    const R1 = 240, R2 = 92, R3 = 430;
    const nodes = [{ id: "brain", type: "brain", label: "МОЗЪКЪТ", x: 0, y: 0, color: "#22d3ee", r: 34 }];
    const edges = [];
    depts.forEach((d, i) => {
      const a = -Math.PI / 2 + (i / N) * Math.PI * 2;
      const dx = Math.cos(a) * R1, dy = Math.sin(a) * R1;
      nodes.push({ id: `d:${d.id}`, type: "dept", dept: d.id, label: d.name.toUpperCase(), x: dx, y: dy, color: d.color, r: 21, status: d.status, angle: a, info: d });
      edges.push({ a: "brain", b: `d:${d.id}`, kind: "core", color: d.color });
      const spread = Math.min(Math.PI * 0.95, 0.42 * d.roles.length);
      d.roles.forEach((role, j) => {
        const t = d.roles.length === 1 ? 0 : j / (d.roles.length - 1) - 0.5;
        const aa = a + t * spread;
        nodes.push({ id: `a:${d.id}:${role}`, type: "agent", dept: d.id, label: role, x: dx + Math.cos(aa) * R2, y: dy + Math.sin(aa) * R2, color: d.color, r: 5 });
        edges.push({ a: `d:${d.id}`, b: `a:${d.id}:${role}`, kind: "agent", color: d.color });
      });
    });
    // integrations on the outer ring, ordered by the departments they serve
    const deptAngle = Object.fromEntries(nodes.filter((n) => n.type === "dept").map((n) => [n.dept, n.angle]));
    const ints = state.integrations.map((it) => {
      const linked = depts.filter((d) => d.links.includes(it.id));
      const ang = linked.length ? Math.atan2(linked.reduce((s, d) => s + Math.sin(deptAngle[d.id]), 0), linked.reduce((s, d) => s + Math.cos(deptAngle[d.id]), 0)) : 0;
      return { ...it, linked, ang };
    }).sort((x, y) => x.ang - y.ang);
    ints.forEach((it, i) => {
      const a = it.ang + ((i - ints.length / 2) * 0.04);
      const id = `i:${it.id}`;
      nodes.push({ id, type: "int", label: it.name, x: Math.cos(a) * R3, y: Math.sin(a) * R3, color: it.on ? "#34d399" : "#6b8a9a", on: it.on, r: 9 });
      for (const d of it.linked) edges.push({ a: `d:${d.id}`, b: id, kind: "link", color: it.on ? "#34d399" : "#6b8a9a" });
    });
    this.nodes = nodes;
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.edges = edges;
    this.extent = R3 + 80;
    if (!this.running) this.start();
  }

  // a real feed message → a particle travelling between the agents involved
  message(m) {
    if (!this.byId) return;
    const dept = m.dept === "brain" ? null : m.dept;
    const find = (name) => {
      if (!name) return null;
      if (/мозъкът/i.test(name)) return this.byId.get("brain");
      if (dept && this.byId.get(`a:${dept}:${name}`)) return this.byId.get(`a:${dept}:${name}`);
      const int = this.nodes.find((n) => n.type === "int" && n.label.toLowerCase().includes(String(name).toLowerCase().split(" ")[0]));
      if (int) return int;
      const d = this.nodes.find((n) => n.type === "dept" && n.info.name === name);
      return d || null;
    };
    const home = dept ? this.byId.get(`d:${dept}`) : this.byId.get("brain");
    const from = find(m.from) || home;
    const to = find(m.to) || (from === home ? this.byId.get("brain") : home);
    if (!from || !to || from === to) return;
    this.particles.push({ from, to, t: 0, color: (home || from).color, speed: 0.9 + Math.random() * 0.5 });
    this.pulses.set(from.id, 1);
    if (this.particles.length > 80) this.particles.shift();
  }

  bind() {
    const c = this.canvas;
    const toWorld = (e) => {
      const r = c.getBoundingClientRect();
      const s = this.scale * this.view.k;
      return { x: (e.clientX - r.left - r.width / 2 - this.view.x) / s, y: (e.clientY - r.top - r.height / 2 - this.view.y) / s };
    };
    const pick = (e) => {
      const p = toWorld(e);
      let best = null, bd = Infinity;
      for (const n of this.nodes) {
        const d = Math.hypot(n.x - p.x, n.y - p.y) - n.r;
        if (d < bd) { bd = d; best = n; }
      }
      return bd < 14 / (this.scale * this.view.k) + 6 ? best : null;
    };
    let drag = null;
    c.addEventListener("mousemove", (e) => {
      if (drag) {
        this.view.x = drag.vx + e.clientX - drag.x;
        this.view.y = drag.vy + e.clientY - drag.y;
        drag.moved = true;
        return;
      }
      this.hover = pick(e);
      this.mouse = { x: e.offsetX, y: e.offsetY };
      c.style.cursor = this.hover ? "pointer" : "grab";
    });
    c.addEventListener("mouseleave", () => (this.hover = null));
    c.addEventListener("mousedown", (e) => (drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, moved: false }));
    addEventListener("mouseup", (e) => {
      if (drag && !drag.moved && e.target === c) {
        const n = pick(e);
        if (n?.dept) {
          this.selected = n.dept;
          this.onSelect?.(n.dept, n.type === "agent" ? n.label : null);
        }
      }
      drag = null;
    });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.view.k = Math.max(0.5, Math.min(2.6, this.view.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    }, { passive: false });
    c.addEventListener("dblclick", () => (this.view = { x: 0, y: 0, k: 1 }));
  }

  start() {
    this.running = true;
    let last = performance.now();
    const frame = (now) => {
      if (!this.canvas.isConnected) { this.running = false; return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (this.canvas.offsetParent) this.draw(now / 1000, dt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  draw(t, dt) {
    const c = this.canvas, ctx = this.ctx;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.scale = Math.min(w, h) / (2 * (this.extent || 500));
    const s = this.scale * this.view.k;
    ctx.save();
    ctx.translate(w / 2 + this.view.x, h / 2 + this.view.y);
    ctx.scale(s, s);
    const hov = this.hover;
    const sel = this.selected;
    const focus = (n) => !sel || n.dept === sel || n.type === "brain" || (n.type === "int");

    // rings
    ctx.strokeStyle = "rgba(34,211,238,0.06)";
    ctx.lineWidth = 1 / s;
    for (const r of [240, 430]) { ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.save();
    ctx.rotate(t * 0.05);
    ctx.setLineDash([4, 10]);
    ctx.strokeStyle = "rgba(34,211,238,0.18)";
    ctx.beginPath(); ctx.arc(0, 0, 120, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    ctx.setLineDash([]);

    // edges
    for (const e of this.edges) {
      const a = this.byId.get(e.a), b = this.byId.get(e.b);
      const dim = sel && !(a.dept === sel || b.dept === sel);
      ctx.strokeStyle = e.color;
      ctx.globalAlpha = dim ? 0.05 : e.kind === "core" ? 0.45 : e.kind === "agent" ? 0.28 : 0.16;
      ctx.lineWidth = (e.kind === "core" ? 1.6 : 1) / Math.sqrt(s);
      if (e.kind === "link") ctx.setLineDash([3, 6]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([]);
      // constant data flow along core and agent links (moving light dashes)
      if (!dim && e.kind !== "link" && !document.body.classList.contains("fx-off")) {
        ctx.globalAlpha = e.kind === "core" ? 0.85 : 0.5;
        ctx.setLineDash([2 / Math.sqrt(s), 16 / Math.sqrt(s)]);
        ctx.lineDashOffset = -t * (e.kind === "core" ? 46 : 30);
        ctx.lineWidth = (e.kind === "core" ? 2.4 : 1.6) / Math.sqrt(s);
        ctx.shadowColor = e.color;
        ctx.shadowBlur = 8;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
    }
    ctx.globalAlpha = 1;

    // particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.t += dt * p.speed;
      if (p.t >= 1) { this.pulses.set(p.to.id, 1); this.particles.splice(i, 1); continue; }
      const x = p.from.x + (p.to.x - p.from.x) * p.t, y = p.from.y + (p.to.y - p.from.y) * p.t;
      for (let k = 0; k < 6; k++) {
        const tt = Math.max(0, p.t - k * 0.025);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = (1 - k / 6) * 0.9;
        ctx.beginPath();
        ctx.arc(p.from.x + (p.to.x - p.from.x) * tt, p.from.y + (p.to.y - p.from.y) * tt, (4 - k * 0.5) / Math.sqrt(s), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.shadowColor = p.color; ctx.shadowBlur = 12;
      ctx.beginPath(); ctx.arc(x, y, 3.5 / Math.sqrt(s), 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    }

    // nodes
    for (const n of this.nodes) {
      const pulse = this.pulses.get(n.id) || 0;
      if (pulse > 0) this.pulses.set(n.id, Math.max(0, pulse - dt * 1.2));
      const dim = !focus(n);
      ctx.globalAlpha = dim ? 0.25 : 1;
      const isHover = hov === n;
      if (n.type === "brain") {
        this.hex(n.x, n.y, n.r * (1 + Math.sin(t * 2) * 0.04 + pulse * 0.15), n.color, 3, t * 0.3, true);
        this.hex(n.x, n.y, n.r * 0.62, "#8b5cf6", 1.5, -t * 0.5);
        const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r * 1.8);
        g.addColorStop(0, "rgba(255,255,255,0.9)"); g.addColorStop(0.2, "rgba(34,211,238,0.7)"); g.addColorStop(1, "rgba(34,211,238,0)");
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 0.5, 0, Math.PI * 2); ctx.fill();
      } else if (n.type === "dept") {
        const working = n.status === "working";
        this.hex(n.x, n.y, n.r * (1 + pulse * 0.25 + (working ? Math.sin(t * 6) * 0.08 : 0)), n.color, isHover || sel === n.dept ? 3 : 2, 0, false, n.status === "local" ? 0.35 : 0.9);
      } else if (n.type === "agent") {
        ctx.fillStyle = n.color;
        ctx.shadowColor = n.color; ctx.shadowBlur = 6 + pulse * 14;
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r * (1 + pulse * 0.8) * (isHover ? 1.5 : 1), 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
      } else {
        ctx.save();
        ctx.translate(n.x, n.y); ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = n.color; ctx.lineWidth = 2 / Math.sqrt(s);
        ctx.fillStyle = n.on ? "rgba(52,211,153,0.15)" : "rgba(107,138,154,0.08)";
        ctx.fillRect(-n.r, -n.r, n.r * 2, n.r * 2); ctx.strokeRect(-n.r, -n.r, n.r * 2, n.r * 2);
        ctx.restore();
      }
      // labels
      const fs = n.type === "dept" ? 13 : n.type === "brain" ? 14 : n.type === "agent" ? 10 : 11;
      ctx.font = `${n.type === "dept" || n.type === "brain" ? "700" : "500"} ${fs / Math.sqrt(s)}px Rajdhani, "Exo 2", sans-serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = n.type === "agent" ? "rgba(207,233,243,0.75)" : n.type === "int" ? (n.on ? "#a7f3d0" : "#6b8a9a") : "#f8fafc";
      const ly = n.type === "agent" ? n.y + 13 / Math.sqrt(s) + n.r : n.type === "int" ? n.y + n.r + 16 / Math.sqrt(s) : n.y + n.r + 18 / Math.sqrt(s);
      if (n.type !== "agent" || s > 0.45 || isHover || sel === n.dept) ctx.fillText(n.type === "brain" ? "NEXORA" : n.label, n.x, ly);
      if (n.type === "brain") { ctx.fillStyle = "#22d3ee"; ctx.fillText(n.label, n.x, ly + 15 / Math.sqrt(s)); }
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // tooltip
    if (hov && this.mouse) {
      const lines = hov.type === "dept" ? [hov.info.name, `${hov.info.roles.length} агента · ${hov.status === "working" ? "РАБОТИ" : hov.status === "online" ? "ОНЛАЙН" : "ЛОКАЛНО"}`, (hov.info.lastText || "").slice(0, 60)]
        : hov.type === "agent" ? [hov.label, DEPT_LABEL[hov.dept]] : hov.type === "int" ? [hov.label, hov.on ? "свързана" : "не е свързана"] : ["Мозъкът", "обща памет на агентите"];
      ctx.font = '12px "Exo 2", sans-serif';
      const wBox = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 18;
      const x = Math.min(this.mouse.x + 14, w - wBox - 4), y = Math.min(this.mouse.y + 14, h - lines.length * 16 - 14);
      ctx.fillStyle = "rgba(6,12,24,0.94)"; ctx.strokeStyle = "rgba(34,211,238,0.5)";
      ctx.fillRect(x, y, wBox, lines.length * 16 + 10); ctx.strokeRect(x, y, wBox, lines.length * 16 + 10);
      ctx.textAlign = "left";
      lines.forEach((l, i) => { ctx.fillStyle = i ? "#9fb8c6" : "#f8fafc"; ctx.fillText(l, x + 9, y + 18 + i * 16); });
    }
  }

  hex(x, y, r, color, lw, rot = 0, glow = false, fillAlpha = 0.6) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI * 2 + Math.PI / 6; i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
    ctx.fillStyle = `rgba(6,12,24,${fillAlpha})`;
    ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = lw;
    if (glow) { ctx.shadowColor = color; ctx.shadowBlur = 24; }
    ctx.stroke();
    ctx.restore();
  }
}

const network = {
  state: null,
  dept: "assistant",
  tab: "chat",
  mount(el) {
    el.innerHTML = `
      <div class="net-grid">
        <section class="panel net-canvas-panel">
          <header class="panel-head"><span class="idx">03</span><h2>НЕВРОННАТА МРЕЖА</h2><em id="nw-sub"></em></header>
          <canvas id="nw-canvas"></canvas>
          <div class="net-legend"><span><i class="lg-hex"></i>отдел</span><span><i class="lg-dot"></i>агент</span><span><i class="lg-dia"></i>интеграция</span><span><i class="lg-flow"></i>реално събитие</span><span class="note">колелце = зуум · влачи = местене · 2× клик = център · клик = избери отдел</span></div>
        </section>
        <div class="stack net-side">
          <section class="panel">
            <div class="tabs" id="nw-tabs"><button data-t="chat" class="on">ОБЩО</button><button data-t="playbooks">PLAYBOOKS</button><button data-t="runs">ИСТОРИЯ</button></div>
            <div data-tab="chat">
              <p class="note" style="margin-top:0">Пиши директно на <b id="nw-target"></b>. Кликни отдел или агент в мрежата, за да смениш. Важните неща агентите записват в Мозъка.</p>
              <div class="chips-row" id="nw-depts"></div>
              <form id="nw-form" class="row-flex" style="margin-top:8px"><input id="nw-input" placeholder="> напиши команда или въпрос" autocomplete="off" /><button class="btn primary">ИЗПРАТИ</button></form>
              <div id="nw-answer" class="net-answer"></div>
            </div>
            <div data-tab="playbooks" hidden><div id="nw-playbooks" class="list"></div></div>
            <div data-tab="runs" hidden><div id="nw-runs" class="list"></div></div>
          </section>
          <section class="panel"><header class="panel-head"><span class="idx">LIVE</span><h2>AI МРЕЖА · НА ЖИВО</h2><em id="nw-count"></em></header><div id="nw-depts-live" class="dept-live"></div></section>
          <section class="panel grow"><header class="panel-head"><span class="idx">FLOW</span><h2>КОМУНИКАЦИЯ МЕЖДУ АГЕНТИТЕ</h2><em>ПОТОК</em></header><div id="nw-feed" class="agent-feed"></div></section>
        </div>
      </div>`;
    this.graph = new NetworkGraph($("#nw-canvas", el), { onSelect: (d, agent) => this.select(el, d, agent) });
    $$("#nw-tabs button", el).forEach((b) => b.addEventListener("click", () => {
      this.tab = b.dataset.t;
      $$("#nw-tabs button", el).forEach((x) => x.classList.toggle("on", x === b));
      $$("[data-tab]", el).forEach((p) => (p.hidden = p.dataset.tab !== this.tab));
    }));
    $("#nw-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("#nw-input", el);
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      $("#nw-answer", el).innerHTML = `<div class="note">⏳ ${esc(DEPT_LABEL[this.dept])} работи…</div>`;
      try {
        const r = await withBusy(e.submitter, () => api(`/network/chat/${this.dept}`, { method: "POST", body: { text } }));
        $("#nw-answer", el).innerHTML = `<div class="lbl">${esc(DEPT_LABEL[this.dept])}</div><div class="net-answer-body">${esc(r.answer).replace(/\n/g, "<br>")}</div>`;
      } catch {
        $("#nw-answer", el).innerHTML = "";
      }
    });
    el.addEventListener("click", async (e) => {
      const chip = e.target.closest("[data-dept]");
      if (chip) return this.select(el, chip.dataset.dept);
      const run = e.target.closest("[data-run]");
      if (run) {
        await withBusy(run, () => api(`/network/playbooks/${run.dataset.run}/run`, { method: "POST" }));
        toast("Стартирано — следи потока между агентите.", "ok");
      }
      const sch = e.target.closest("[data-sched]");
      if (sch) {
        const row = sch.closest(".item");
        await api("/network/schedules", { method: "POST", body: { playbook: sch.dataset.sched, time: $("input[type=time]", row).value || "07:30", enabled: $("input[type=checkbox]", row).checked } }).then(() => toast("Графикът е запазен.", "ok")).catch((err) => toast(err.message, "error"));
      }
    });
    on("agents.feed", (m) => {
      this.graph.message(m);
      const feed = $("#nw-feed", el);
      if (!feed) return;
      feed.insertAdjacentHTML("afterbegin", this.feedRow(m));
      while (feed.children.length > 150) feed.lastChild.remove();
    });
    this.load(el);
  },
  feedRow(m) {
    const d = this.state?.departments.find((x) => x.id === m.dept);
    const color = d?.color || "#22d3ee";
    return `<div class="feed-row"><time>${hhmmss(m.ts)}</time><b style="color:${color}">${esc((DEPT_LABEL[m.dept] || m.dept).toUpperCase())}</b><span><i>${esc(m.from)}</i> → <i>${esc(m.to)}</i>: ${esc(m.text)}</span></div>`;
  },
  select(el, dept, agent) {
    this.dept = dept;
    this.graph.selected = dept;
    $("#nw-target", el).textContent = `${DEPT_LABEL[dept]}${agent ? ` (${agent})` : ""}`;
    $$("#nw-depts [data-dept]", el).forEach((c) => c.classList.toggle("on", c.dataset.dept === dept));
    $("#nw-input", el).focus();
  },
  async load(el) {
    this.state = await api("/network");
    const s = this.state;
    this.graph.setData(s);
    $("#nw-sub", el).textContent = `${s.agents} АГЕНТА · ${s.departments.length} ОТДЕЛА · ${s.integrations.filter((i) => i.on).length}/${s.integrations.length} ИНТЕГРАЦИИ`;
    $("#nw-count", el).textContent = `${s.agents} АГЕНТА`;
    $("#nw-depts", el).innerHTML = s.departments.map((d) => `<button class="chip ${d.id === this.dept ? "on" : ""}" data-dept="${d.id}" style="border-color:${d.color}55">${esc(d.name)}</button>`).join("");
    if (!$("#nw-target", el).textContent) $("#nw-target", el).textContent = DEPT_LABEL[this.dept];
    $("#nw-depts-live", el).innerHTML = s.departments.map((d) => `
      <div class="dept-row" data-dept="${d.id}">
        <div class="dept-count" style="border-color:${d.color};color:${d.color}">${d.roles.length}</div>
        <div class="dept-main"><b>${esc(d.name.toUpperCase())}</b><span>${esc(d.lastText || d.roles.join(" · "))}</span></div>
        <div class="dept-state"><em class="${d.status}">${d.status === "working" ? "РАБОТИ" : d.status === "online" ? "ОНЛАЙН" : "ЛОКАЛНО"}</em>${sparkline(d.activity, d.color)}</div>
      </div>`).join("");
    $("#nw-playbooks", el).innerHTML = s.departments.flatMap((d) => d.playbooks.map((p) => {
      const sch = s.schedules.find((x) => x.playbook === p.id);
      return `<div class="item"><div class="head"><b><span style="color:${d.color}">◆</span> ${esc(p.name)}</b><button class="chip" data-run="${p.id}">▶ ПУСНИ</button></div>
        <div class="sub">${esc(d.name)} · ${esc(p.description)}${p.usesAi ? " · AI" : ""}</div>
        <div class="row-flex" style="margin-top:6px"><span class="note" style="flex:none">всеки ден в</span><input type="time" value="${sch?.time || "07:30"}" style="max-width:110px" /><label class="switch" style="flex:none"><input type="checkbox" ${sch?.enabled ? "checked" : ""}/><i></i>по график</label><button class="chip" data-sched="${p.id}" style="flex:none">ЗАПАЗИ</button></div></div>`;
    })).join("");
    $("#nw-runs", el).innerHTML = s.runs.length
      ? s.runs.map((r) => `<div class="item"><div class="head"><b>${r.ok ? "✓" : "✕"} ${esc(r.name)}</b><span class="note">${fmt.dt(r.startedAt)} · ${Math.round(((r.finishedAt || Date.now()) - r.startedAt) / 1000)} с · ${esc(r.trigger)}</span></div><div class="sub">${esc(r.result || "").slice(0, 400).replace(/\n/g, "<br>")}</div></div>`).join("")
      : `<div class="note">Още няма изпълнени playbooks.</div>`;
    const feed = $("#nw-feed", el);
    if (!feed.children.length) feed.innerHTML = s.feed.map((m) => this.feedRow(m)).join("") || `<div class="note">Потокът се пълни с реални действия: сигнали, синхронизации, playbooks, разговори.</div>`;
  },
  refresh(el) {
    clearTimeout(this.t);
    this.t = setTimeout(() => this.load(el), 150);
  },
};

// ═══════════════════ TASKS ═══════════════════════

const PRIO = { high: ["❗", "спешно"], normal: ["", "нормално"], low: ["·", "ниско"] };
const tasks = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Задачи</h1><p>Общата дъска за теб и агентите. Агентите създават задачи от разузнаването, поръчките и сигурността; ▶ AI дава задачата на съответния отдел и записва резултата.</p></div><div class="actions"><span class="kpi-inline" id="tk-today"></span></div></div>
      <section class="panel" style="margin-bottom:14px"><form id="tk-form" class="tk-form">
        <input id="tk-title" placeholder="Нова задача…" />
        <select id="tk-dept">${Object.entries(DEPT_LABEL).filter(([k]) => k !== "brain").map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
        <select id="tk-prio"><option value="normal">нормално</option><option value="high">спешно</option><option value="low">ниско</option></select>
        <input id="tk-due" type="date" />
        <button class="btn primary">+ ДОБАВИ</button></form></section>
      <div class="kanban" id="tk-board"></div>`;
    $("#tk-due", el).value = new Date().toLocaleDateString("sv-SE");
    $("#tk-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!$("#tk-title", el).value.trim()) return;
      await withBusy(e.submitter, () => api("/tasks", { method: "POST", body: { title: $("#tk-title", el).value.trim(), dept: $("#tk-dept", el).value, priority: $("#tk-prio", el).value, due: $("#tk-due", el).value } }));
      $("#tk-title", el).value = "";
    });
    $("#tk-board", el).addEventListener("click", async (e) => {
      const card = e.target.closest("[data-task]");
      const b = e.target.closest("[data-act]");
      if (!card || !b) return;
      const id = card.dataset.task;
      if (b.dataset.act === "del") { if (confirm("Изтриване на задачата?")) await api(`/tasks/${id}`, { method: "DELETE" }); return; }
      if (b.dataset.act === "ai") {
        await withBusy(b, () => api(`/tasks/${id}/run`, { method: "POST" }));
        toast("Агентът записа резултат в задачата.", "ok");
        return;
      }
      await api(`/tasks/${id}`, { method: "PATCH", body: { status: b.dataset.act } });
    });
  },
  async refresh(el) {
    const { tasks: list, today } = await api("/tasks");
    $("#tk-today", el).innerHTML = `ЗАДАЧИ ДНЕС <b>${today.done} / ${today.total}</b>`;
    const col = (status, title) => {
      const items = list.filter((t) => t.status === status).sort((a, b) => (a.priority === "high" ? -1 : 0) - (b.priority === "high" ? -1 : 0) || (a.due || "").localeCompare(b.due || "")).slice(status === "done" ? -30 : 0);
      return `<section class="panel kcol"><header class="panel-head"><span class="idx">${items.length}</span><h2>${title}</h2></header><div class="list">${items.map((t) => {
        const color = network.state?.departments.find((d) => d.id === t.dept)?.color || "#22d3ee";
        const overdue = t.status !== "done" && t.due && t.due < new Date().toLocaleDateString("sv-SE");
        return `<div class="item task ${t.priority}" data-task="${t.id}" style="border-left:3px solid ${color}">
          <div class="head"><b>${PRIO[t.priority][0]} ${esc(t.title)}</b></div>
          <div class="sub">${esc(DEPT_LABEL[t.dept] || t.dept)} · ${t.due ? `<span class="${overdue ? "neg" : ""}">${t.due}</span>` : ""} · от ${esc(t.createdBy)}</div>
          ${t.notes ? `<details><summary>бележки</summary><div class="sub">${esc(t.notes).replace(/\n/g, "<br>")}</div></details>` : ""}
          ${t.result ? `<details open><summary>резултат от агента</summary><div class="sub task-result">${esc(t.result).replace(/\n/g, "<br>")}</div></details>` : ""}
          <div class="row-flex task-actions">${status !== "todo" ? `<button class="chip" data-act="todo">↺</button>` : ""}${status !== "doing" ? `<button class="chip" data-act="doing">▷ В ПРОЦЕС</button>` : ""}${status !== "done" ? `<button class="chip" data-act="done">✓ ГОТОВО</button><button class="chip" data-act="ai" title="Дай задачата на AI отдела">▶ AI</button>` : ""}<button class="chip" data-act="del">✕</button></div>
        </div>`;
      }).join("") || `<div class="note">—</div>`}</div></section>`;
    };
    $("#tk-board", el).innerHTML = col("todo", "ЗА ПРАВЕНЕ") + col("doing", "В ПРОЦЕС") + col("done", "ГОТОВИ");
  },
};

// ═══════════════════ BRAIN ═══════════════════════

const brain = {
  current: "business.md",
  dirty: false,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Бележки</h1><p>Свободни Markdown бележки (бизнесът, хора, идеи). Каквото агентите добавят тук, отива и в <a href="#/memory">структурираната Памет</a> с източник и увереност — там агентите търсят. За важни факти, решения и правила ползвай Памет.</p></div></div>
      <div class="grid g-side">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">🧠</span><h2>БЕЛЕЖКИ</h2><button class="chip" id="br-new">+ НОВА</button></header><div id="br-list" class="list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">⌕</span><h2>ТЪРСЕНЕ</h2></header><input id="br-q" placeholder="търси във всички бележки" /><div id="br-hits" class="list" style="margin-top:8px"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">+</span><h2>ЗАПОМНИ</h2></header><form id="br-rem"><textarea id="br-rem-text" rows="3" placeholder="Решение / правило / факт…"></textarea><div class="row-flex" style="margin-top:6px"><select id="br-rem-doc"><option value="decisions">Решения</option><option value="rules">Правила</option><option value="business">Бизнесът</option><option value="ideas">Идеи</option><option value="people">Хора</option></select><button class="btn primary small">ЗАПОМНИ</button></div></form></section>
        </div>
        <section class="panel"><header class="panel-head"><span class="idx">MD</span><h2 id="br-title">—</h2><em id="br-state"></em><button class="btn primary small" id="br-save">ЗАПАЗИ</button></header><textarea id="br-body" class="brain-editor" spellcheck="false"></textarea></section>
      </div>`;
    $("#br-body", el).addEventListener("input", () => { this.dirty = true; $("#br-state", el).textContent = "незапазено"; });
    $("#br-save", el).addEventListener("click", async (e) => {
      await withBusy(e.currentTarget, () => api(`/brain/doc/${this.current}`, { method: "PUT", body: { body: $("#br-body", el).value } }));
      this.dirty = false;
      $("#br-state", el).textContent = "запазено";
    });
    $("#br-new", el).addEventListener("click", async () => {
      const name = prompt("Име на бележката (латиница или кирилица, без интервали):", "notes");
      if (!name) return;
      const r = await api(`/brain/doc/${encodeURIComponent(name)}`, { method: "PUT", body: { body: `# ${name}\n\n` } });
      this.open(el, r.name);
    });
    $("#br-list", el).addEventListener("click", (e) => {
      const d = e.target.closest("[data-doc]");
      if (d) this.open(el, d.dataset.doc);
    });
    $("#br-hits", el).addEventListener("click", (e) => {
      const d = e.target.closest("[data-doc]");
      if (d) this.open(el, d.dataset.doc);
    });
    let t;
    $("#br-q", el).addEventListener("input", (e) => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const hits = e.target.value.trim() ? await api(`/brain/search?q=${encodeURIComponent(e.target.value)}`) : [];
        $("#br-hits", el).innerHTML = hits.map((h) => `<div class="item" data-doc="${esc(h.doc)}" style="cursor:pointer"><div class="sub"><b>${esc(h.doc)}</b>:${h.line} — ${esc(h.text)}</div></div>`).join("");
      }, 250);
    });
    $("#br-rem", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = $("#br-rem-text", el).value.trim();
      if (!text) return;
      await api("/brain/remember", { method: "POST", body: { text, doc: $("#br-rem-doc", el).value } });
      $("#br-rem-text", el).value = "";
      toast("Записано в Мозъка.", "ok");
    });
    this.open(el, this.current);
  },
  async open(el, name) {
    if (this.dirty && !confirm("Има незапазени промени. Да ги изхвърля ли?")) return;
    const { body } = await api(`/brain/doc/${encodeURIComponent(name)}`);
    this.current = name;
    this.dirty = false;
    $("#br-title", el).textContent = name.toUpperCase();
    $("#br-state", el).textContent = "";
    $("#br-body", el).value = body;
    this.refresh(el);
  },
  async refresh(el) {
    const docs = await api("/brain");
    $("#br-list", el).innerHTML = docs.map((d) => `<div class="item ${d.name === this.current ? "sel" : ""}" data-doc="${esc(d.name)}" style="cursor:pointer"><div class="head"><b>${esc(d.title)}</b><span class="note">${d.lines} реда</span></div><div class="sub">${esc(d.name)} · ${fmt.dt(d.updatedAt)}</div></div>`).join("");
    if (!this.dirty && this.current) {
      const { body } = await api(`/brain/doc/${encodeURIComponent(this.current)}`).catch(() => ({ body: null }));
      if (body != null && $("#br-body", el).value !== body && document.activeElement !== $("#br-body", el)) $("#br-body", el).value = body;
    }
  },
};

// ═══════════════════ SECURITY ═══════════════════════

const security = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Защита</h1><p>Състояние на защитите, неуспешни опити за достъп и Telegram. <b>Режим ЕФИР</b> (горе или Ctrl+B) скрива суми, ключове и лични данни, когато показваш екрана.</p></div></div>
      <div class="kpis" id="sc-kpis"></div>
      <div class="grid g2">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">✓</span><h2>ПРОВЕРКИ</h2></header><div id="sc-checks" class="checks-list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">TG</span><h2>TELEGRAM</h2></header><div id="sc-tg"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">🔑</span><h2>КЛЮЧОВЕ И ВХОД</h2></header>
            <div class="list">
              <div class="item"><div class="head"><b>Криптиране на ключовете</b><span class="tag ok">AES-256-GCM</span></div><div class="sub">Shopify, CJ и Telegram ключовете са криптирани. Главният ключ е извън папката на проекта: <code id="sc-mk" data-private>—</code>. Копирай го при преместване на NEXORA на друг компютър.</div></div>
              <div class="item"><div class="head"><b>Смени споделените тайни</b></div><div class="sub">Ако си споделял архив с папката <code>data/</code>, смени ги.</div>
                <div class="row-flex" style="margin-top:6px"><button class="chip" data-rotate="webhook" style="flex:none">⟲ TRADINGVIEW SECRET</button><button class="chip" data-rotate="mt5" style="flex:none">⟲ MT5 ТОКЕН</button></div></div>
              <form class="item" id="sc-pw"><div class="head"><b>Смяна на паролата</b></div>
                <div class="row-flex" style="margin-top:6px"><input type="password" id="sc-old" placeholder="текуща" autocomplete="current-password" /><input type="password" id="sc-new" placeholder="нова (10+ символа)" autocomplete="new-password" /><button class="btn small" style="flex:none">СМЕНИ</button></div></form>
              <div class="item"><div class="head"><b>Изход</b><button class="chip" id="sc-logout">⏻ ИЗХОД</button></div></div>
            </div></section>
        </div>
        <div class="stack">${accessPanels}
          <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>ОДИТ</h2></header><div class="tbl-wrap" id="sc-log" style="max-height:640px"></div></section></div>
      </div>`;
    mountAccess(el, () => refreshAccess(el).catch(() => {}));
    el.addEventListener("submit", async (e) => {
      if (e.target.id !== "sc-tg-form") return;
      e.preventDefault();
      await withBusy(e.submitter, () => api("/telegram", { method: "POST", body: { token: $("#sc-tg-token", el).value } }));
      toast("Ботът е свързан — сдвои чата си с кода.", "ok");
      this.refresh(el);
    });
    el.addEventListener("submit", async (e) => {
      if (e.target.id !== "sc-pw") return;
      e.preventDefault();
      await withBusy(e.submitter, () => api("/auth/password", { method: "POST", body: { old: $("#sc-old", el).value, new: $("#sc-new", el).value } }));
      toast("Паролата е сменена — влез отново.", "ok");
      setTimeout(() => location.reload(), 800);
    });
    el.addEventListener("click", async (e) => {
      const rot = e.target.closest("[data-rotate]");
      if (rot) {
        if (!confirm(rot.dataset.rotate === "mt5" ? "Нов MT5 токен? EA-то спира да се свързва, докато не поставиш новия токен в Inputs." : "Нов TradingView secret? Alert-ите спират, докато не обновиш JSON-а им.")) return;
        const r = await withBusy(rot, () => api(`/security/rotate/${rot.dataset.rotate}`, { method: "POST" }));
        toast(r.note, "ok");
        return;
      }
      if (e.target.closest("#sc-logout")) {
        await api("/auth/logout", { method: "POST" }).catch(() => {});
        location.reload();
        return;
      }
      const b = e.target.closest("[data-tg]");
      if (!b) return;
      if (b.dataset.tg === "unpair" && confirm("Да разкача ли Telegram чата?")) await api("/telegram/unpair", { method: "POST" });
      if (b.dataset.tg === "off" && confirm("Да изключа ли Telegram бота?")) await api("/telegram", { method: "DELETE" });
      if (b.dataset.tg === "notify") await api("/telegram/notify", { method: "PUT", body: { on: b.dataset.on === "1" } });
      this.refresh(el);
    });
  },
  async refresh(el) {
    const s = await api("/security");
    api("/security/keys").then((k) => ($("#sc-mk", el).textContent = k.masterKey)).catch(() => {});
    refreshAccess(el).catch((err) => toast(err.message, "error"));
    const okCount = s.checks.filter((c) => c.ok).length;
    $("#sc-kpis", el).innerHTML = `
      <div class="kpi"><span>Проверки</span><b class="${okCount === s.checks.length ? "pos" : "warnc"}">${okCount} / ${s.checks.length}</b><small>изпълнени</small></div>
      <div class="kpi"><span>Аларми 24 ч.</span><b class="${s.summary.alerts ? "neg" : "pos"}">${s.summary.alerts}</b><small>блокирани външни опити, непознати чатове</small></div>
      <div class="kpi"><span>Предупреждения 24 ч.</span><b class="${s.summary.warns ? "warnc" : ""}">${s.summary.warns}</b><small>грешни ключове/токени</small></div>
      <div class="kpi"><span>Режим ЕФИР</span><b>${document.body.classList.contains("broadcast") ? "СКРИТО" : "ВИДИМО"}</b><small>Ctrl+B</small></div>`;
    $("#sc-checks", el).innerHTML = s.checks.map((c) => `<div class="check-row"><b class="${c.ok ? "pos" : "neg"}">${c.ok ? "✓" : "✕"}</b><span>${esc(c.name)}</span><em>${esc(c.detail)}</em></div>`).join("");
    const tg = s.telegram;
    $("#sc-tg", el).innerHTML = !tg.configured
      ? `<form id="sc-tg-form" class="row-flex"><input id="sc-tg-token" placeholder="токен от @BotFather" autocomplete="off" data-private /><button class="btn primary">СВЪРЖИ</button></form>
         <p class="note">В Telegram: <b>@BotFather</b> → /newbot → копирай токена тук. После сдвояваш само своя чат с еднократен код — другите хора получават отказ.</p>`
      : tg.paired
        ? `<div class="item"><div class="head"><b>✓ @${esc(tg.bot)} · сдвоен с ${esc(tg.owner)}</b><span class="tag ${tg.polling ? "ok" : "warn"}">${tg.polling ? "слуша" : "спрял"}</span></div>
            ${tg.error ? `<div class="sub neg">${esc(tg.error)}</div>` : ""}
            <div class="sub">Пиши на бота от телефона: въпроси към AI, /brief, /tasks, /task …, /remember …, /run. Брифингите и известията идват тук.</div>
            <div class="row-flex" style="margin-top:8px"><button class="chip" data-tg="notify" data-on="${tg.notify ? 0 : 1}">${tg.notify ? "🔔 ИЗВЕСТИЯ: ВКЛ." : "🔕 ИЗВЕСТИЯ: ИЗКЛ."}</button><button class="chip" data-tg="unpair">РАЗКАЧИ ЧАТА</button><button class="chip" data-tg="off">ИЗКЛЮЧИ БОТА</button></div></div>`
        : `<div class="item"><div class="head"><b>@${esc(tg.bot)} чака сдвояване</b></div>${tg.error ? `<div class="sub neg">${esc(tg.error)}</div>` : ""}<div class="sub">Отвори бота в Telegram и изпрати:</div><div class="code" data-private>/start ${esc(tg.pairCode)}</div><button class="chip" data-tg="off">ИЗКЛЮЧИ БОТА</button></div>`;
    $("#sc-log", el).innerHTML = s.events.length
      ? `<table class="tbl"><thead><tr><th>Време</th><th>Ниво</th><th>Тип</th><th>Събитие</th></tr></thead><tbody>${s.events.map((e) => `<tr><td class="muted">${fmt.dt(e.ts)}</td><td><span class="tag ${e.level === "alert" ? "err" : e.level === "warn" ? "warn" : "test"}">${e.level}</span></td><td class="muted">${esc(e.kind)}</td><td data-private>${esc(e.message)}</td></tr>`).join("")}</tbody></table>`
      : `<div class="note">Няма събития. Тук се записват неуспешни опити с грешен ключ, блокиран външен достъп, непознати Telegram чатове и промени на ключове.</div>`;
  },
};

// ═══════════════════ FINANCE ═══════════════════════

const finance = {
  days: 30,
  renderFx(el, m) {
    const fx = m.fx;
    $("#fx-body", el).innerHTML = `
      <div class="sub">Основна валута: <b>${m.base}</b>. Всички печалби, маржове и бюджети са в евро: цените от CJ (USD) и поръчките от магазини в друга валута се превалутират по официалния курс на ЕЦБ.</div>
      ${fx ? `<div class="row-flex" style="gap:8px;flex-wrap:wrap;margin-top:8px">${Object.entries(fx.rates).map(([c, r]) => `<span class="tag">1 € = ${r} ${c}</span>`).join("")}</div>
        <div class="sub" style="margin-top:6px">${fx.source === "ECB" ? "Европейска централна банка" : esc(fx.source)} · курс от ${esc(fx.date || "?")} ${fx.stale ? '<b class="warnc">· ОСТАРЕЛИ — автоматичните плащания чакат одобрение</b>' : ""}</div>`
      : '<p class="warnc">Още няма курсове — натисни ОБНОВИ. Докато ги няма, поръчките към CJ и възстановяванията не се правят автоматично.</p>'}
      <div class="row-flex" style="margin-top:10px;align-items:center;gap:8px"><label class="note" style="flex:none">Такса за превалутиране при плащане в USD (карта/PayPal), %</label><input id="fx-fee" type="number" step="0.1" min="0" max="10" value="${m.settings.conversionFeePct}" style="max-width:90px" /></div>`;
  },
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Финанси</h1><p>Цялата картина на едно място: търговия, магазини, клиенти и разходи за AI. Paper/демо търговията е симулирана — показва се отделно и не се смята за приход.</p></div>
        <div class="actions"><select id="fn-days" style="max-width:110px"><option value="7">7 дни</option><option value="30" selected>30 дни</option><option value="90">90 дни</option></select></div></div>
      <div class="kpis" id="fn-kpis"></div>
      <div class="grid g2">
        <section class="panel"><header class="panel-head"><span class="idx">TR</span><h2>TRADING EQUITY</h2><em id="fn-tr-venue"></em></header><canvas id="fn-eq" class="chart chart-h220"></canvas></section>
        <section class="panel"><header class="panel-head"><span class="idx">CM</span><h2>МАГАЗИНИ · ПЕЧАЛБА ПО ДНИ</h2></header><canvas id="fn-cm" class="chart chart-h220"></canvas></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">€</span><h2>ВАЛУТИ</h2><button class="chip" id="fx-refresh">⟳ ОБНОВИ КУРСОВЕТЕ</button></header><div id="fx-body"></div></section>`;
    $("#fn-days", el).addEventListener("change", (e) => { this.days = Number(e.target.value); this.refresh(el); });
    $("#fx-refresh", el).addEventListener("click", async (e) => { this.renderFx(el, await withBusy(e.currentTarget, () => api("/money/refresh", { method: "POST" }))); });
    el.addEventListener("change", async (e) => {
      if (e.target.id !== "fx-fee") return;
      this.renderFx(el, await api("/money", { method: "PUT", body: { conversionFeePct: Number(e.target.value) } }));
      toast("Таксата за превалутиране е запазена.", "ok");
    });
    api("/money").then((m) => this.renderFx(el, m)).catch(() => {});
  },
  async refresh(el) {
    const f = await api(`/finance?days=${this.days}`);
    const tc = f.trading.currency, cc = f.commerce.currency === "MIXED" ? "EUR" : f.commerce.currency;
    const realProfit = f.commerce.profit + f.clients.wonInPeriod;
    $("#fn-kpis", el).innerHTML = `
      <div class="kpi"><span>Реална печалба (${this.days} д.)</span><b class="${fmt.cls(realProfit)}">${fmt.money(realProfit, cc)}</b><small>магазини + спечелени клиенти</small></div>
      <div class="kpi"><span>Магазини</span><b class="${fmt.cls(f.commerce.profit)}">${fmt.money(f.commerce.profit, cc)}</b><small>${f.commerce.orders} поръчки · оборот ${fmt.money(f.commerce.revenue, cc)} · ROAS ${f.commerce.roas ?? "—"}</small></div>
      <div class="kpi"><span>Клиенти (агенция)</span><b class="pos">${fmt.eur(f.clients.wonInPeriod)}</b><small>спечелени · ${fmt.eur(f.clients.openValue)} в процес</small></div>
      <div class="kpi violet"><span>Trading (${f.trading.venue === "mt5" ? "MT5 демо" : "paper"})</span><b class="${fmt.cls(f.trading.netPnl)}">${fmt.money(f.trading.netPnl, tc)}</b><small>симулирано · equity ${fmt.money(f.trading.equity, tc)}</small></div>
      <div class="kpi"><span>AI разходи</span><b class="warnc">$${f.ai.costUsd.toFixed(2)}</b><small>${f.ai.requests} заявки (тази сесия)</small></div>`;
    $("#fn-tr-venue", el).textContent = f.trading.venue === "mt5" ? "MT5 ДЕМО · СИМУЛИРАНО" : "PAPER · СИМУЛИРАНО";
    lineChart($("#fn-eq", el), [{ points: f.trading.equityHistory.map((p, i) => ({ x: i, y: p.equity })), color: "#8b5cf6", fill: "rgba(139,92,246,0.18)" }], { baseline: f.trading.start });
    lineChart($("#fn-cm", el), [
      { points: f.commerce.daily.map((d, i) => ({ x: i, y: d.revenue })), color: "#22d3ee", fill: "rgba(34,211,238,0.12)" },
      { points: f.commerce.daily.map((d, i) => ({ x: i, y: d.profit })), color: "#34d399" },
    ], { baseline: 0 });
  },
};

export const commandViews = { network, tasks, brain, security, finance };
