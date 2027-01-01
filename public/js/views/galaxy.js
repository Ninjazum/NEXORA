// Nexora › Knowledge Galaxy: everything NEXORA knows as a 3D graph (vendored three.js, own force layout — nothing
// from the internet). Time Machine slider = the graph as it was on a date. Click a star → fly to it → open the source.
// Total Recall: the timeline of what you asked Nexora and what happened, searchable; capture or forget moments.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const TYPES = {
  business: { label: "Бизнеси", color: 0xffc857 },
  mission: { label: "Мисии", color: 0xff7a59 },
  memory: { label: "Памет", color: 0x4fd1c5 },
  research: { label: "Проучвания", color: 0x7aa2ff },
  site: { label: "Източници", color: 0x5b6b8c },
  note: { label: "Бележки", color: 0xb388ff },
  prospect: { label: "Фирми", color: 0x9be564 },
  symbol: { label: "Анализи", color: 0xff5fa2 },
  recall: { label: "Total Recall", color: 0xe8e8e8 },
  tag: { label: "Тагове", color: 0x3a4a5a },
};
const hex = (c) => `#${c.toString(16).padStart(6, "0")}`;

export const galaxy = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Knowledge Galaxy</h1><p>Всичко, което NEXORA знае, като 3D галактика: <b>памет, бележки, проучвания и сайтовете им, мисии, бизнеси, фирми, анализи и Total Recall</b>. Плъзгачът <b>Time Machine</b> показва как е изглеждало знанието на всяка дата. Клик върху звезда → полет до нея → „Отвори източника“. Всичко е локално — нищо не се тегли от интернет.</p></div>
        <div class="actions"><input id="gx-q" placeholder="търси в знанието…" style="width:200px" /><a class="btn small" href="/holo/" target="_blank" rel="noopener">✋ HOLO — с ръце</a></div></div>
      <div class="grid g3">
        <section class="panel span2" style="position:relative;padding:0;overflow:hidden"><canvas id="gx-c" class="dark-screen" style="width:100%;height:560px;display:block;cursor:grab"></canvas>
          <div id="gx-tip" style="position:absolute;pointer-events:none;padding:3px 8px;border-radius:6px;background:#0e1214;color:#f4f7f7;font-size:13px;display:none"></div>
          <div id="gx-legend" style="position:absolute;left:10px;top:10px;font-size:13px;line-height:1.5;color:#d2dadd"></div>
          <div style="position:absolute;left:10px;right:10px;bottom:10px;display:flex;gap:8px;align-items:center"><button class="chip" id="gx-play">▶</button><input type="range" id="gx-time" min="0" max="1000" value="1000" style="flex:1" /><span class="note" id="gx-when" style="color:#d2dadd">днес</span></div>
          <div id="gx-empty" class="note" style="position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:#d2dadd"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">STAR</span><h2>ИЗБРАНО</h2></header><div id="gx-sel"><p class="note">Кликни звезда.</p></div>
          <header class="panel-head" style="margin-top:12px"><span class="idx">REC</span><h2>TOTAL RECALL</h2><label class="switch" style="margin-left:auto"><input type="checkbox" id="gx-chats" /><i></i>пази разговорите</label></header>
          <div class="row-flex" style="gap:6px"><input id="gx-cap" placeholder="запомни този момент…" style="flex:1" /><button class="chip" id="gx-capb">+</button></div>
          <div id="gx-tl" style="max-height:300px;overflow:auto;margin-top:6px"></div></section>
      </div>`;
    this.el = el;
    // a fresh scene per visit (the view object lives on between visits)
    cancelAnimationFrame(this.raf);
    Object.assign(this, { g: null, pending: null, byId: null, meshes: null, edges: null, scene: null, renderer: null, fly: null });
    $("#gx-q", el).addEventListener("input", () => this.search($("#gx-q", el).value.trim()));
    $("#gx-time", el).addEventListener("input", () => this.applyTime());
    $("#gx-play", el).addEventListener("click", () => this.play());
    $("#gx-capb", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const t = $("#gx-cap", el).value.trim();
        if (!t) return;
        await api("/knowledge/recall", { method: "POST", body: { title: t } });
        $("#gx-cap", el).value = "";
        toast("Запомнено.", "ok");
        this.refresh(el, true);
      }),
    );
    $("#gx-chats", el).addEventListener("change", async (e) => {
      await api("/knowledge/settings", { method: "PUT", body: { chats: e.target.checked } });
      toast(e.target.checked ? "Разговорите с Nexora се пазят в Total Recall (само на този компютър)." : "Разговорите вече не се пазят.", "ok");
    });
    $("#gx-tl", el).addEventListener("click", async (e) => {
      const f = e.target.closest("[data-forget]");
      if (f) {
        e.preventDefault();
        if (!confirm("Да забравя ли този момент завинаги?")) return;
        await api(`/knowledge/recall/${f.dataset.forget}`, { method: "DELETE" });
        return this.refresh(el, true);
      }
      const it = e.target.closest("[data-node]");
      if (it) this.select(it.dataset.node, true);
    });
    $("#gx-sel", el).addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]");
      if (!o) return;
      const n = this.byId.get(o.dataset.open);
      if (n?.url && o.dataset.kind === "url") window.open(n.url, "_blank", "noopener,noreferrer");
      else if (n?.route) location.hash = `#/${n.route}`;
    });
    this.initGL(el).catch((err) => {
      $("#gx-empty", el).style.display = "flex";
      $("#gx-empty", el).textContent = /holo\/vendor/.test(err.message) ? "3D изгледът иска модула HOLO, който не е инсталиран в това копие на NEXORA. Търсенето и списъкът вдясно работят и без него." : `3D изгледът не тръгна в този браузър: ${err.message}`;
    });
  },
  async initGL(el) {
    const T = (this.T = await import("/holo/vendor/three.module.js"));
    const canvas = $("#gx-c", el);
    const r = (this.renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true }));
    r.setPixelRatio(Math.min(2, devicePixelRatio));
    this.scene = new T.Scene();
    this.cam = new T.PerspectiveCamera(55, 1, 1, 20000);
    this.cam.position.set(0, 0, 900);
    this.scene.add(new T.AmbientLight(0xffffff, 1.2));
    this.geo = new T.SphereGeometry(1, 14, 10);
    this.orbit = { theta: 0, phi: 0.25, dist: 900, target: new T.Vector3(), auto: true };
    this.ray = new T.Raycaster();
    let drag = null;
    canvas.addEventListener("pointerdown", (e) => (drag = { x: e.clientX, y: e.clientY, moved: false }));
    window.addEventListener("pointerup", (e) => {
      if (drag && !drag.moved) this.pick(e);
      drag = null;
    });
    canvas.addEventListener("pointermove", (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        this.orbit.theta -= dx * 0.005;
        this.orbit.phi = Math.max(-1.4, Math.min(1.4, this.orbit.phi + dy * 0.005));
        this.orbit.auto = false;
        drag.x = e.clientX;
        drag.y = e.clientY;
      } else this.hover(e);
    });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.orbit.dist = Math.max(60, Math.min(6000, this.orbit.dist * (e.deltaY > 0 ? 1.12 : 0.89)));
    }, { passive: false });
    const loop = () => {
      if (!this.el?.isConnected) return; // the view was left: stop
      this.raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      this.tick();
      this.draw();
    };
    loop();
    if (this.pending) this.setGraph(this.pending);
  },
  async refresh(el, force = false) {
    const [g, tl, st] = await Promise.all([this.g && !force ? null : api("/knowledge/graph"), api(`/knowledge/timeline?q=${encodeURIComponent($("#gx-q", el).value.trim())}&limit=60`), api("/knowledge/settings")]);
    $("#gx-chats", el).checked = st.chats;
    $("#gx-tl", el).innerHTML = tl.length ? tl.map((t) => `<div class="item" data-node="${esc(t.id)}" style="cursor:pointer;padding:4px 0;border-bottom:1px solid var(--hair)"><span style="color:${hex(TYPES[t.type]?.color || 0xffffff)}">●</span> <b>${esc(t.label.slice(0, 90))}</b>${t.type === "recall" ? ` <a href="#" class="note" data-forget="${esc(t.id.slice(7))}">забрави</a>` : ""}<div class="note">${fmt.dt(t.at)} · ${esc(TYPES[t.type]?.label || t.type)}${t.text ? ` · ${esc(t.text.slice(0, 120))}` : ""}</div></div>`).join("") : '<p class="note">Още няма моменти.</p>';
    if (g) {
      this.g = g;
      if (this.scene) this.setGraph(g);
      else this.pending = g;
    }
  },
  setGraph(g) {
    const T = this.T;
    for (const m of this.meshes || []) this.scene.remove(m);
    if (this.lines) this.scene.remove(this.lines);
    this.byId = new Map();
    this.meshes = [];
    const n = g.nodes.length;
    $("#gx-empty", this.el).style.display = n ? "none" : "flex";
    $("#gx-empty", this.el).textContent = n ? "" : "Още няма знание — добави памет, проучване или мисия.";
    const R = 140 + Math.sqrt(n) * 28;
    g.nodes.forEach((d, i) => {
      // start on a sphere (golden spiral) so the layout settles quickly and the same graph looks the same
      const y = 1 - (i / Math.max(1, n - 1)) * 2, rr = Math.sqrt(1 - y * y), th = i * 2.399963;
      const node = { ...d, p: new T.Vector3(Math.cos(th) * rr * R, y * R, Math.sin(th) * rr * R), v: new T.Vector3() };
      const mat = new T.MeshBasicMaterial({ color: TYPES[d.type]?.color ?? 0xffffff, transparent: true, opacity: 0.95 });
      const m = new T.Mesh(this.geo, mat);
      const s = (d.type === "tag" ? 3 : 4) + Math.min(10, (d.size || 1) * 2 + (d.degree || 0) * 0.4);
      m.scale.setScalar(s);
      m.userData.id = d.id;
      node.mesh = m;
      this.scene.add(m);
      this.meshes.push(m);
      this.byId.set(d.id, node);
    });
    this.edges = g.edges.map((e) => [this.byId.get(e.source), this.byId.get(e.target)]).filter(([a, b]) => a && b);
    const pos = new Float32Array(this.edges.length * 6);
    const lg = new T.BufferGeometry();
    lg.setAttribute("position", new T.BufferAttribute(pos, 3));
    this.lines = new T.LineSegments(lg, new T.LineBasicMaterial({ color: 0x6f8fb0, transparent: true, opacity: 0.28 }));
    this.scene.add(this.lines);
    this.alpha = 1;
    this.legend();
    this.applyTime();
  },
  legend() {
    const c = this.g.counts;
    $("#gx-legend", this.el).innerHTML = Object.entries(TYPES).filter(([k]) => c[k]).map(([k, t]) => `<div><span style="color:${hex(t.color)}">●</span> ${t.label} ${c[k]}</div>`).join("");
  },
  // Time Machine: 0..1000 over [first item, now]
  applyTime() {
    if (!this.g?.range) return;
    const v = Number($("#gx-time", this.el).value);
    const { from, to } = this.g.range;
    const at = v >= 1000 ? null : from + ((to - from) * v) / 1000;
    $("#gx-when", this.el).textContent = at ? new Date(at).toLocaleDateString("bg-BG", { day: "numeric", month: "short", year: "numeric" }) : "днес";
    for (const n of this.byId.values()) n.mesh.visible = !at || ((n.at ?? 0) <= at && !(n.until && n.until <= at));
    this.asOf = at;
  },
  play() {
    clearInterval(this.playT);
    const s = $("#gx-time", this.el);
    if (this.playing) return (this.playing = false), ($("#gx-play", this.el).textContent = "▶");
    this.playing = true;
    $("#gx-play", this.el).textContent = "❚❚";
    s.value = 0;
    this.playT = setInterval(() => {
      s.value = Math.min(1000, Number(s.value) + 8);
      this.applyTime();
      if (Number(s.value) >= 1000) this.play();
    }, 40);
  },
  // force layout: repulsion between all visible nodes, springs along edges, gentle pull to the centre
  tick() {
    if (!this.byId || this.alpha < 0.002) return;
    const ns = [...this.byId.values()].filter((n) => n.mesh.visible);
    const k = this.alpha;
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i];
      for (let j = i + 1; j < ns.length; j++) {
        const b = ns[j];
        let dx = a.p.x - b.p.x, dy = a.p.y - b.p.y, dz = a.p.z - b.p.z;
        let d2 = dx * dx + dy * dy + dz * dz + 0.01;
        if (d2 > 250000) continue;
        const f = (1800 / d2) * k;
        a.v.x += dx * f; a.v.y += dy * f; a.v.z += dz * f;
        b.v.x -= dx * f; b.v.y -= dy * f; b.v.z -= dz * f;
      }
    }
    for (const [a, b] of this.edges) {
      if (!a.mesh.visible || !b.mesh.visible) continue;
      const dx = b.p.x - a.p.x, dy = b.p.y - a.p.y, dz = b.p.z - a.p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const f = ((d - 60) / d) * 0.04 * k;
      a.v.x += dx * f; a.v.y += dy * f; a.v.z += dz * f;
      b.v.x -= dx * f; b.v.y -= dy * f; b.v.z -= dz * f;
    }
    for (const n of ns) {
      n.v.addScaledVector(n.p, -0.002 * k);
      n.v.multiplyScalar(0.82);
      n.p.add(n.v);
    }
    this.alpha *= 0.985;
  },
  draw() {
    if (!this.renderer) return;
    const c = this.renderer.domElement, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * this.renderer.getPixelRatio()) || c.height !== Math.round(h * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
    }
    const o = this.orbit;
    if (o.auto) o.theta += 0.0012;
    if (this.fly) {
      // fly to a star: ease the orbit target and distance
      o.target.lerp(this.fly.to, 0.08);
      o.dist += (this.fly.dist - o.dist) * 0.08;
      if (o.target.distanceTo(this.fly.to) < 1) this.fly = null;
    }
    this.cam.position.set(o.target.x + o.dist * Math.cos(o.phi) * Math.sin(o.theta), o.target.y + o.dist * Math.sin(o.phi), o.target.z + o.dist * Math.cos(o.phi) * Math.cos(o.theta));
    this.cam.lookAt(o.target);
    if (this.byId) {
      for (const n of this.byId.values()) n.mesh.position.copy(n.p);
      const pos = this.lines.geometry.attributes.position.array;
      this.edges.forEach(([a, b], i) => {
        const vis = a.mesh.visible && b.mesh.visible;
        pos.set(vis ? [a.p.x, a.p.y, a.p.z, b.p.x, b.p.y, b.p.z] : [0, 0, 0, 0, 0, 0], i * 6);
      });
      this.lines.geometry.attributes.position.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.cam);
  },
  hit(e) {
    if (!this.meshes?.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new this.T.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), this.cam);
    const h = this.ray.intersectObjects(this.meshes.filter((m) => m.visible))[0];
    return h ? this.byId.get(h.object.userData.id) : null;
  },
  hover(e) {
    const n = this.hit(e), tip = $("#gx-tip", this.el);
    if (!n) return (tip.style.display = "none");
    this.orbit.auto = false; // stop the slow spin while aiming at a star
    const rect = this.renderer.domElement.getBoundingClientRect();
    tip.style.display = "block";
    tip.style.left = `${e.clientX - rect.left + 12}px`;
    tip.style.top = `${e.clientY - rect.top + 12}px`;
    tip.textContent = `${TYPES[n.type]?.label || n.type}: ${n.label}`;
  },
  pick(e) {
    const n = this.hit(e);
    if (n) this.select(n.id, true);
  },
  select(id, fly) {
    const n = this.byId?.get(id);
    if (!n) return toast("Този момент не е в галактиката (може да е скрит от Time Machine).", "info");
    for (const m of this.meshes) m.material.opacity = 0.35;
    const near = new Set([id, ...this.edges.filter(([a, b]) => a.id === id || b.id === id).flatMap(([a, b]) => [a.id, b.id])]);
    for (const x of near) this.byId.get(x).mesh.material.opacity = 1;
    if (fly) {
      this.orbit.auto = false;
      this.fly = { to: n.p.clone(), dist: 220 };
    }
    const links = this.edges.filter(([a, b]) => a.id === id || b.id === id).slice(0, 12).map(([a, b]) => (a.id === id ? b : a));
    $("#gx-sel", this.el).innerHTML = `<div><span style="color:${hex(TYPES[n.type]?.color || 0xffffff)}">●</span> <b>${esc(n.label)}</b></div><div class="note">${esc(TYPES[n.type]?.label || n.type)}${n.kind ? ` · ${esc(n.kind)}` : ""} · ${n.at ? fmt.dt(n.at) : "—"}${n.until ? ` · до ${fmt.dt(n.until)}` : ""}${n.quality != null ? ` · качество ${n.quality}/100` : ""}${n.reliability != null ? ` · надеждност ${n.reliability}/100` : ""}</div>
      ${n.text ? `<p style="font-size:12px">${esc(n.text)}</p>` : ""}
      <div class="row-flex" style="gap:6px;flex-wrap:wrap">${n.route ? `<button class="chip" data-open="${esc(n.id)}" data-kind="route">→ ОТВОРИ ИЗТОЧНИКА</button>` : ""}${n.url ? `<button class="chip" data-open="${esc(n.id)}" data-kind="url">↗ ${esc(new URL(n.url).hostname)}</button>` : ""}</div>
      ${links.length ? `<div class="note" style="margin-top:6px">Свързано: ${links.map((l) => `<a href="#" data-link="${esc(l.id)}">${esc(l.label.slice(0, 40))}</a>`).join(" · ")}</div>` : ""}`;
    $("#gx-sel", this.el).querySelectorAll("[data-link]").forEach((a) => a.addEventListener("click", (ev) => {
      ev.preventDefault();
      this.select(a.dataset.link, true);
    }));
  },
  search(q) {
    clearTimeout(this.qt);
    this.qt = setTimeout(async () => {
      this.refresh(this.el);
      if (!q || !this.byId) return;
      const s = q.toLowerCase();
      const hit = [...this.byId.values()].find((n) => n.mesh.visible && `${n.label} ${n.text || ""}`.toLowerCase().includes(s));
      if (hit) this.select(hit.id, true);
    }, 300);
  },
};
