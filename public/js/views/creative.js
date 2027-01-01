// Marketing › Creative Studio: ad images (built here or AI), video ads (script → voiceover → video built in the browser),
// landing pages, the asset library, the Brand Kit and how each creative performs.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const TABS = [["images", "Снимки"], ["video", "Видео"], ["landing", "Страница"], ["library", "Библиотека"], ["brand", "Марка"], ["results", "Резултати"]];
const SIZES = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] };
const LAYOUTS = { studio: "Студио", offer: "Оферта", problem: "Проблем → решение", minimal: "Минимал" };
const SCRIPT_T = { pas: "Проблем → решение", demo: "Демонстрация", ugc: "UGC (човек към камерата)", unboxing: "Разопаковане", gift: "Подарък" };
const KIND = { image: "🖼", video: "🎬", audio: "🎙", script: "📝", landing: "🧾" };

const loaded = new Set();
async function ensureFont(f) {
  if (!loaded.has(f)) {
    loaded.add(f);
    const l = document.createElement("link");
    l.rel = "stylesheet";
    if (document.querySelector('meta[name="nexora-offline"]')) return; // strict-offline: nothing from the internet
    l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f)}:wght@400;700;800&display=swap`;
    document.head.appendChild(l);
  }
  try {
    await document.fonts.load(`800 60px "${f}"`);
  } catch {}
}
const loadImg = (src) => new Promise((ok, no) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = () => no(new Error("снимката не се зареди"));
  i.src = src;
});
async function upload(blob, q) {
  const res = await fetch(`/api/creative/assets/upload?${new URLSearchParams(q)}`, { method: "POST", headers: { "x-nexora": "1", "content-type": "application/octet-stream" }, body: blob });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
  return d;
}
function wrap(ctx, text, maxW) {
  const words = String(text || "").split(/\s+/), lines = [];
  let line = "";
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > maxW && line) lines.push(line), (line = w);
    else line = t;
  }
  if (line) lines.push(line);
  return lines;
}
function cover(ctx, img, x, y, w, h, zoom = 1) {
  const r = Math.max(w / img.width, h / img.height) * zoom, iw = img.width * r, ih = img.height * r;
  ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
function contain(ctx, img, x, y, w, h, zoom = 1) {
  const r = Math.min(w / img.width, h / img.height) * zoom, iw = img.width * r, ih = img.height * r;
  ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export const creative = {
  state: { tab: "images", productId: "", data: null },
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Creative Studio</h1><p>Рекламни снимки, видео и продуктови страници за всеки продукт, по твоята марка. <b>Снимките и видеото се правят тук, в браузъра</b>: от снимката на продукта, сценарий и глас (ElevenLabs), без външна услуга. AI снимки през Gemini, ако имаш платен план. Никакви измислени отзиви, гаранции или „преди/след“.</p></div>
        <div class="actions"><select id="cs-product" class="cs-product"></select></div></div>
      <div class="cs-caps" id="cs-caps"></div>
      <div class="cs-tabs" id="cs-tabs">${TABS.map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join("")}</div>
      <div id="cs-body"></div>`;
    $("#cs-product", el).addEventListener("change", (e) => {
      this.state.productId = e.target.value;
      this.refresh(el);
    });
    $("#cs-tabs", el).addEventListener("click", (e) => {
      const b = e.target.closest("[data-tab]");
      if (!b) return;
      this.state.tab = b.dataset.tab;
      this.draw(el);
    });
  },
  async refresh(el) {
    this.state.data = await api(`/creative${this.state.productId ? `?productId=${encodeURIComponent(this.state.productId)}` : ""}`);
    const d = this.state.data;
    if (!this.state.productId && d.products[0]) {
      this.state.productId = d.products[0].id;
      this.state.data = await api(`/creative?productId=${encodeURIComponent(this.state.productId)}`);
    }
    $("#cs-product", el).innerHTML = d.products.length ? d.products.map((p) => `<option value="${p.id}" ${p.id === this.state.productId ? "selected" : ""}>${esc(p.name)}${p.photo ? "" : " · без снимка"}</option>`).join("") : `<option value="">няма продукти</option>`;
    const c = this.state.data.capabilities;
    $("#cs-caps", el).innerHTML = [["Конструктор снимки и видео", true, "работи в браузъра"], ["AI текст", c.ai, c.ai ? "Claude / Gemini" : "няма AI ключ"], ["AI снимки", c.aiImages, c.aiImages ? "Gemini (нужен платен план)" : "няма GEMINI_API_KEY"], ["Глас", c.voice, c.voice ? "ElevenLabs" : "свържи в Nexora › Глас"]].map(([l, ok, n]) => `<span class="cs-cap ${ok ? "on" : ""}"><i></i>${l}<small>${esc(n)}</small></span>`).join("");
    this.draw(el);
  },
  draw(el) {
    $$("#cs-tabs button", el).forEach((b) => b.classList.toggle("on", b.dataset.tab === this.state.tab));
    // a fresh container per draw: event listeners of the previous tab do not pile up
    const old = $("#cs-body", el);
    const body = old.cloneNode(false);
    old.replaceWith(body);
    const d = this.state.data;
    if (!d) return;
    if (!d.products.length) {
      body.innerHTML = `<p class="note">Добави продукт (Магазин › Pipeline или Проучване), за да правиш реклами за него.</p>`;
      return;
    }
    this[`tab_${this.state.tab}`](body, d);
  },
  product() {
    return this.state.data.products.find((p) => p.id === this.state.productId);
  },
  assets(kind) {
    return this.state.data.assets.filter((a) => a.kind === kind);
  },

  // ── images ──────────────────────────────────────────────
  tab_images(body, d) {
    const p = this.product();
    const imgs = this.assets("image");
    body.innerHTML = `<div class="grid g3">
      <section class="panel span2"><header class="panel-head"><span class="idx">IMG</span><h2>КОНСТРУКТОР НА РЕКЛАМНА СНИМКА</h2></header>
        <div class="cs-builder"><canvas id="ib-canvas"></canvas>
        <div class="form-grid cs-form">
          <div class="field"><label>Формат</label><select id="ib-size">${Object.keys(SIZES).map((s) => `<option>${s}</option>`).join("")}</select></div>
          <div class="field"><label>Оформление</label><select id="ib-layout">${Object.entries(LAYOUTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
          <div class="field full"><label>Заглавие</label><input id="ib-head" value="${esc(p.name)}" maxlength="60" /></div>
          <div class="field full"><label>Подзаглавие</label><input id="ib-sub" placeholder="кратка полза, без обещания" maxlength="80" /></div>
          <div class="field"><label>Цена</label><input id="ib-price" value="${p.price ? `${Number(p.price).toFixed(2)} €` : ""}" maxlength="14" /></div>
          <div class="field"><label>Бутон</label><input id="ib-cta" value="Поръчай сега" maxlength="22" /></div>
          <div class="field full"><label>Снимка на продукта</label><select id="ib-photo"><option value="supplier">${p.photo ? "от доставчика" : "няма снимка от доставчика"}</option>${imgs.map((a) => `<option value="${a.id}">${esc(a.title)}</option>`).join("")}</select></div>
          <div class="field full"><label>Фон</label><select id="ib-bg"><option value="brand">цветовете на марката</option>${imgs.map((a) => `<option value="${a.id}">${esc(a.title)}</option>`).join("")}</select></div>
          <div class="row-flex full" style="gap:6px"><button class="btn primary" id="ib-save">💾 ЗАПАЗИ В БИБЛИОТЕКАТА</button></div>
        </div></div></section>
      <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>AI СНИМКА</h2></header>
        ${d.capabilities.aiImages ? `<div class="form-grid">
          <div class="field full"><label>Вид</label><select id="ai-t">${Object.entries(d.templates).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></div>
          <div class="field"><label>Формат</label><select id="ai-a"><option>1:1</option><option>4:5</option><option>9:16</option></select></div>
          <div class="field full"><label>Допълнително</label><input id="ai-x" placeholder="напр. скандинавски интериор" maxlength="200" /></div>
          <button class="btn primary full" id="ai-go">✦ ГЕНЕРИРАЙ</button></div>
          <p class="note">Снимката на продукта се подава като образец, за да остане същият продукт. Генерирането изисква платен план в Google AI Studio.</p>`
        : `<p class="note">AI снимките ползват Gemini: добави GEMINI_API_KEY и включи плащане в Google AI Studio. Дотогава конструкторът вляво прави готови рекламни снимки.</p>`}
        <div class="cs-thumbs">${imgs.slice(0, 9).map((a) => `<img src="${a.url}" title="${esc(a.title)}" loading="lazy" />`).join("") || '<p class="note">Още няма снимки.</p>'}</div>
      </section></div>`;
    const redraw = () => this.renderImage(body).catch((e) => toast(e.message, "error"));
    $$("#ib-size,#ib-layout,#ib-photo,#ib-bg", body).forEach((x) => x.addEventListener("change", redraw));
    $$("#ib-head,#ib-sub,#ib-price,#ib-cta", body).forEach((x) => x.addEventListener("input", redraw));
    redraw();
    $("#ib-save", body).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const blob = await new Promise((r) => $("#ib-canvas", body).toBlob(r, "image/png"));
        await upload(blob, { productId: p.id, title: `${LAYOUTS[$("#ib-layout", body).value]} ${$("#ib-size", body).value} · ${$("#ib-head", body).value}`.slice(0, 110), builder: "image" });
        toast("Снимката е в библиотеката.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
    $("#ai-go", body)?.addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        toast("Генерирам… (до минута)", "info");
        await api("/creative/images/generate", { method: "POST", body: { productId: p.id, template: $("#ai-t", body).value, aspect: $("#ai-a", body).value, extra: $("#ai-x", body).value } });
        toast("AI снимката е в библиотеката.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
  },
  async photoFor(body, sel) {
    const v = $(sel, body)?.value;
    if (!v || v === "brand") return null;
    if (v === "supplier") return this.product().photo ? loadImg(`/api/creative/products/${this.state.productId}/photo`).catch(() => null) : null;
    return loadImg(`/api/creative/assets/${v}/file`).catch(() => null);
  },
  async renderImage(body) {
    const b = this.state.data.brand, c = b.colors;
    await ensureFont(b.font);
    const [W, H] = SIZES[$("#ib-size", body).value];
    const cv = $("#ib-canvas", body);
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    const layout = $("#ib-layout", body).value;
    const [photo, bgImg] = await Promise.all([this.photoFor(body, "#ib-photo"), this.photoFor(body, "#ib-bg")]);
    const F = (w, s) => `${w} ${s}px "${b.font}", sans-serif`;
    // background
    if (bgImg) cover(ctx, bgImg, 0, 0, W, H);
    else if (layout === "minimal") (ctx.fillStyle = "#f7f7f5"), ctx.fillRect(0, 0, W, H);
    else {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, c.background);
      g.addColorStop(1, c.primary);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = c.accent;
      ctx.beginPath();
      ctx.arc(W * 0.85, H * 0.15, W * 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    const textCol = layout === "minimal" ? "#111827" : c.text;
    const head = $("#ib-head", body).value, sub = $("#ib-sub", body).value, price = $("#ib-price", body).value, cta = $("#ib-cta", body).value;
    // product
    const area = layout === "problem" ? [W * 0.12, H * 0.3, W * 0.76, H * 0.45] : [W * 0.1, H * (layout === "offer" ? 0.08 : 0.06), W * 0.8, H * 0.55];
    if (photo) {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = 40;
      ctx.shadowOffsetY = 18;
      if (layout !== "minimal") {
        roundRect(ctx, area[0], area[1], area[2], area[3], 36);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.clip();
      }
      contain(ctx, photo, area[0] + 20, area[1] + 20, area[2] - 40, area[3] - 40);
      ctx.restore();
    } else {
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      roundRect(ctx, area[0], area[1], area[2], area[3], 36);
      ctx.fill();
      ctx.fillStyle = textCol;
      ctx.font = F(600, 34);
      ctx.textAlign = "center";
      ctx.fillText("няма снимка на продукта", W / 2, area[1] + area[3] / 2);
    }
    ctx.textAlign = "center";
    ctx.fillStyle = textCol;
    let y = area[1] + area[3] + 90;
    if (layout === "problem") {
      ctx.font = F(800, 58);
      for (const l of wrap(ctx, sub || "Познат проблем?", W * 0.84)) ctx.fillText(l, W / 2, H * 0.12 + 20), (y = H * 0.12 + 20);
      y = area[1] + area[3] + 90;
    }
    ctx.font = F(800, layout === "offer" ? 70 : 64);
    for (const l of wrap(ctx, head, W * 0.86).slice(0, 2)) ctx.fillText(l, W / 2, y), (y += 76);
    if (sub && layout !== "problem") {
      ctx.globalAlpha = 0.85;
      ctx.font = F(400, 38);
      for (const l of wrap(ctx, sub, W * 0.84).slice(0, 2)) ctx.fillText(l, W / 2, y), (y += 48);
      ctx.globalAlpha = 1;
    }
    // price + CTA
    if (price) {
      const bw = layout === "offer" ? 380 : 300, bh = layout === "offer" ? 120 : 92;
      const bx = layout === "offer" ? W / 2 - bw / 2 : W - bw - 50, by = layout === "offer" ? y + 10 : 50;
      ctx.fillStyle = c.accent;
      roundRect(ctx, bx, by, bw, bh, bh / 2);
      ctx.fill();
      ctx.fillStyle = "#111";
      ctx.font = F(800, layout === "offer" ? 64 : 48);
      ctx.fillText(price, bx + bw / 2, by + bh / 2 + (layout === "offer" ? 22 : 17));
      if (layout === "offer") y += bh + 30;
    }
    if (cta) {
      ctx.font = F(800, 42);
      const tw = ctx.measureText(cta).width + 110, th = 96, tx = W / 2 - tw / 2, ty = Math.min(H - th - 60, y + 20);
      ctx.fillStyle = layout === "minimal" ? c.primary : "#ffffff";
      roundRect(ctx, tx, ty, tw, th, th / 2);
      ctx.fill();
      ctx.fillStyle = layout === "minimal" ? "#ffffff" : c.background;
      ctx.fillText(cta, W / 2, ty + th / 2 + 15);
    }
    if (b.name) {
      ctx.textAlign = "left";
      ctx.font = F(700, 28);
      ctx.fillStyle = textCol;
      ctx.globalAlpha = 0.7;
      ctx.fillText(b.name, 50, H - 32);
      ctx.globalAlpha = 1;
    }
  },

  // ── video ───────────────────────────────────────────────
  tab_video(body, d) {
    const p = this.product();
    const scripts = this.assets("script"), voices = this.assets("audio"), imgs = this.assets("image");
    body.innerHTML = `<div class="grid g3">
      <section class="panel"><header class="panel-head"><span class="idx">1</span><h2>СЦЕНАРИЙ</h2></header>
        <div class="form-grid"><div class="field full"><label>Стил</label><select id="vs-t">${Object.entries(SCRIPT_T).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div class="field"><label>Секунди</label><input id="vs-d" type="number" min="8" max="60" value="20" /></div>
        <div class="field"><label>Платформа</label><select id="vs-p"><option value="tiktok">TikTok</option><option value="reels">Reels</option><option value="shorts">Shorts</option></select></div>
        <button class="btn primary full" id="vs-go" ${d.capabilities.ai ? "" : "disabled"}>✎ НАПИШИ СЦЕНАРИЙ</button></div>
        ${d.capabilities.ai ? "" : '<p class="note">Нужен е AI (Claude или Gemini).</p>'}
        <div class="cs-list">${scripts.map((s) => `<div class="cs-script"><b>${esc(s.content.title)}</b> <span class="note">${s.content.scenes.length} сцени · ${s.meta.durationSec} сек.</span>${s.meta.compliance && !s.meta.compliance.ok ? `<div class="neg note">⚠ ${esc(s.meta.compliance.issues?.map((i) => i.text || i).join("; ") || "проверка за рекламна политика")}</div>` : ""}<div class="note">🎣 ${esc(s.content.hook)}</div></div>`).join("") || '<p class="note">Още няма сценарии.</p>'}</div>
      </section>
      <section class="panel"><header class="panel-head"><span class="idx">2</span><h2>ГЛАС</h2></header>
        <div class="form-grid"><div class="field full"><label>Сценарий</label><select id="vo-s">${scripts.map((s) => `<option value="${s.id}">${esc(s.content.title)}</option>`).join("")}</select></div>
        <button class="btn primary full" id="vo-go" ${d.capabilities.voice && scripts.length ? "" : "disabled"}>🎙 ОЗВУЧИ (ElevenLabs)</button></div>
        ${d.capabilities.voice ? "" : '<p class="note">Свържи ElevenLabs в Nexora › Глас.</p>'}
        <div class="cs-list">${voices.map((v) => `<div><b>${esc(v.title)}</b><audio controls preload="none" src="${v.url}"></audio></div>`).join("") || '<p class="note">Още няма озвучаване.</p>'}</div>
      </section>
      <section class="panel"><header class="panel-head"><span class="idx">3</span><h2>ВИДЕО 9:16</h2></header>
        <div class="form-grid"><div class="field full"><label>Сценарий</label><select id="vb-s">${scripts.map((s) => `<option value="${s.id}">${esc(s.content.title)}</option>`).join("")}</select></div>
        <div class="field full"><label>Глас</label><select id="vb-v"><option value="">без глас</option>${voices.map((v) => `<option value="${v.id}">${esc(v.title)}</option>`).join("")}</select></div>
        <div class="field full"><label>Кадри</label><div class="cs-pick">${p.photo ? `<label><input type="checkbox" value="supplier" checked />снимка на продукта</label>` : ""}${imgs.map((a, i) => `<label><input type="checkbox" value="${a.id}" ${i < 3 ? "checked" : ""} />${esc(a.title.slice(0, 40))}</label>`).join("")}</div></div>
        <div class="row-flex full" style="gap:6px"><button class="btn" id="vb-prev" ${scripts.length ? "" : "disabled"}>▶ ПРЕГЛЕД</button><button class="btn primary" id="vb-rec" ${scripts.length ? "" : "disabled"}>⏺ НАПРАВИ ВИДЕО</button></div></div>
        <canvas id="vb-canvas" class="cs-video"></canvas><p class="note" id="vb-note">Видеото се записва в реално време (колкото е дълго) и се качва в библиотеката. Chrome/Edge записват MP4, другите — WebM.</p>
      </section></div>`;
    $("#vs-go", body).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        await api("/creative/scripts", { method: "POST", body: { productId: p.id, template: $("#vs-t", body).value, durationSec: +$("#vs-d", body).value, platform: $("#vs-p", body).value } });
        toast("Сценарият е готов.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
    $("#vo-go", body).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        await api("/creative/voiceovers", { method: "POST", body: { scriptId: $("#vo-s", body).value } });
        toast("Озвучаването е готово.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
    $("#vb-prev", body).addEventListener("click", (e) => withBusy(e.currentTarget, () => this.playVideo(body, false)));
    $("#vb-rec", body).addEventListener("click", (e) => withBusy(e.currentTarget, () => this.playVideo(body, true)));
  },
  async playVideo(body, record) {
    const b = this.state.data.brand, c = b.colors;
    await ensureFont(b.font);
    const script = this.state.data.assets.find((a) => a.id === $("#vb-s", body).value)?.content;
    if (!script) throw new Error("Избери сценарий.");
    const imgs = (await Promise.all($$(".cs-pick input:checked", body).map((x) => (x.value === "supplier" ? loadImg(`/api/creative/products/${this.state.productId}/photo`) : loadImg(`/api/creative/assets/${x.value}/file`)).catch(() => null)))).filter(Boolean);
    const voiceId = $("#vb-v", body).value;
    const cv = $("#vb-canvas", body);
    cv.width = 1080;
    cv.height = 1920;
    const ctx = cv.getContext("2d");
    let audio = null, ac = null, dest = null;
    if (voiceId) {
      audio = new Audio(`/api/creative/assets/${voiceId}/file`);
      audio.crossOrigin = "anonymous";
      await new Promise((ok, no) => {
        audio.onloadedmetadata = ok;
        audio.onerror = () => no(new Error("гласът не се зареди"));
      });
    }
    const raw = script.scenes.map((s) => Math.max(1.5, Number(s.seconds) || 3));
    const sum = raw.reduce((a, x) => a + x, 0);
    const endCard = 2.5;
    const total = audio ? Math.max(audio.duration + 0.6, sum * 0.6) + endCard : sum + endCard;
    const scale = (total - endCard) / sum;
    const scenes = script.scenes.map((s, i) => ({ ...s, dur: raw[i] * scale }));
    const F = (w, s) => `${w} ${s}px "${b.font}", sans-serif`;
    const frame = (t) => {
      let acc = 0, idx = scenes.length;
      for (let i = 0; i < scenes.length; i++) {
        if (t < acc + scenes[i].dur) {
          idx = i;
          break;
        }
        acc += scenes[i].dur;
      }
      const g = ctx.createLinearGradient(0, 0, 1080, 1920);
      g.addColorStop(0, c.background);
      g.addColorStop(1, c.primary);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 1080, 1920);
      if (idx < scenes.length) {
        const s = scenes[idx], local = (t - acc) / s.dur;
        const img = imgs.length ? imgs[idx % imgs.length] : null;
        if (img) {
          ctx.save();
          ctx.globalAlpha = Math.min(1, local * 6);
          cover(ctx, img, 0, 0, 1080, 1920, 1 + local * 0.08); // slow Ken Burns zoom
          ctx.restore();
          const sh = ctx.createLinearGradient(0, 1100, 0, 1920);
          sh.addColorStop(0, "rgba(0,0,0,0)");
          sh.addColorStop(1, "rgba(0,0,0,0.75)");
          ctx.fillStyle = sh;
          ctx.fillRect(0, 1100, 1080, 820);
        }
        if (s.onScreenText) {
          ctx.font = F(800, 84);
          ctx.textAlign = "center";
          const lines = wrap(ctx, s.onScreenText, 900).slice(0, 3);
          const y0 = 1460 - lines.length * 50;
          ctx.lineWidth = 14;
          ctx.strokeStyle = "rgba(0,0,0,0.55)";
          ctx.fillStyle = "#ffffff";
          lines.forEach((l, k) => {
            const yy = y0 + k * 100 + (1 - Math.min(1, local * 5)) * 40;
            ctx.strokeText(l, 540, yy);
            ctx.fillText(l, 540, yy);
          });
        }
      } else {
        // end card: brand + CTA
        const img = imgs[0];
        if (img) {
          ctx.save();
          ctx.fillStyle = "#fff";
          roundRect(ctx, 140, 380, 800, 800, 48);
          ctx.fill();
          ctx.clip();
          contain(ctx, img, 170, 410, 740, 740);
          ctx.restore();
        }
        ctx.textAlign = "center";
        ctx.fillStyle = c.text;
        ctx.font = F(800, 76);
        wrap(ctx, script.cta || "Поръчай сега", 940).slice(0, 2).forEach((l, k) => ctx.fillText(l, 540, 1340 + k * 92));
        if (b.name) (ctx.font = F(700, 46)), (ctx.globalAlpha = 0.85), ctx.fillText(b.name, 540, 1560), (ctx.globalAlpha = 1);
      }
      ctx.fillStyle = c.accent;
      ctx.fillRect(0, 1904, 1080 * Math.min(1, t / total), 16); // progress
    };
    let rec = null, chunks = [];
    if (record) {
      const stream = cv.captureStream(30);
      if (audio) {
        ac = new AudioContext();
        dest = ac.createMediaStreamDestination();
        ac.createMediaElementSource(audio).connect(dest);
        dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
      }
      const mime = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
      if (!mime) throw new Error("Браузърът не може да записва видео.");
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.start(500);
      $("#vb-note", body).textContent = `Записвам ${Math.round(total)} сек. (${mime.split(";")[0]})…`;
    }
    if (audio) {
      audio.currentTime = 0;
      await audio.play();
    }
    const t0 = performance.now();
    await new Promise((done) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        frame(Math.min(t, total));
        if (t < total) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    audio?.pause();
    if (!rec) return;
    await new Promise((r) => {
      rec.onstop = r;
      rec.stop();
    });
    ac?.close();
    const blob = new Blob(chunks, { type: rec.mimeType.split(";")[0] });
    await upload(blob, { productId: this.state.productId, title: `Видео · ${script.title}`.slice(0, 110), builder: "video", scriptId: $("#vb-s", body).value });
    $("#vb-note", body).textContent = "Видеото е в библиотеката.";
    toast("Видеото е готово и е в библиотеката.", "ok");
    this.refresh(document.querySelector('.view[data-view="creative"]'));
  },

  // ── landing page ────────────────────────────────────────
  tab_landing(body, d) {
    const p = this.product();
    const pages = this.assets("landing");
    body.innerHTML = `<div class="grid g3">
      <section class="panel"><header class="panel-head"><span class="idx">LP</span><h2>ПРОДУКТОВА СТРАНИЦА</h2></header>
        <div class="form-grid"><div class="field full"><label>Политика на магазина (доставка, връщане)</label><textarea id="lp-pol" rows="4" placeholder="напр. Доставка 5–10 работни дни. Връщане до 14 дни."></textarea></div>
        <button class="btn primary full" id="lp-go" ${d.capabilities.ai ? "" : "disabled"}>✎ НАПИШИ СТРАНИЦАТА</button></div>
        <p class="note">AI пише само от данните на продукта и от политиката, която дадеш. Не измисля отзиви, отстъпки или сертификати.</p>
        <div class="cs-list">${pages.map((a) => `<div><b>${esc(a.content.data.headline)}</b> <span class="note">${fmt.dt(a.created_at)}</span><div class="row-flex" style="gap:4px;margin-top:4px"><button class="chip" data-show="${a.id}">👁 ВИЖ</button>${p.shopify ? `<button class="chip" data-apply="${a.id}">⇪ В SHOPIFY</button>` : '<span class="note">продуктът още не е в Shopify</span>'}</div></div>`).join("") || '<p class="note">Още няма страници.</p>'}</div>
      </section>
      <section class="panel span2"><header class="panel-head"><span class="idx">VIEW</span><h2>ПРЕГЛЕД</h2></header><div id="lp-view" class="cs-landing"><p class="note">Избери страница.</p></div></section></div>`;
    $("#lp-go", body).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        await api("/creative/landing", { method: "POST", body: { productId: p.id, policy: $("#lp-pol", body).value } });
        toast("Страницата е готова.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
    body.addEventListener("click", async (e) => {
      const s = e.target.closest("[data-show]"), a = e.target.closest("[data-apply]");
      if (s) $("#lp-view", body).innerHTML = pages.find((x) => x.id === s.dataset.show).content.html; // built server-side, every value escaped
      if (a) {
        const r = await withBusy(a, () => api(`/creative/landing/${a.dataset.apply}/apply`, { method: "POST" }));
        toast(r.status === "executed" ? "Описанието в Shopify е обновено." : r.status === "awaiting_approval" ? "Чака одобрение в Autopilot › Одобрения." : r.reason || r.status, r.status === "executed" ? "ok" : "info");
      }
    });
  },

  // ── library ─────────────────────────────────────────────
  tab_library(body, d) {
    const files = d.assets.filter((a) => a.file);
    const ready = d.creatives.filter((c) => c.platform === "meta");
    body.innerHTML = `<section class="panel"><header class="panel-head"><span class="idx">LIB</span><h2>БИБЛИОТЕКА</h2><label class="chip" style="cursor:pointer">⇪ КАЧИ ФАЙЛ<input type="file" id="lib-up" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,audio/mpeg" hidden /></label></header>
      <div class="cs-lib">${files.map((a) => `<div class="cs-asset">
        ${a.kind === "image" ? `<img src="${a.url}" loading="lazy" />` : a.kind === "video" ? `<video src="${a.url}" controls preload="metadata"></video>` : `<audio src="${a.url}" controls preload="none"></audio>`}
        <b>${KIND[a.kind]} ${esc(a.title)}</b><span class="note">${esc(a.source)} · ${fmt.dt(a.created_at)} · ${(a.size / 1024).toFixed(0)} KB</span>
        <div class="row-flex" style="gap:4px;flex-wrap:wrap"><a class="chip" href="${a.url}?download=1">⬇ СВАЛИ</a>${a.kind === "image" && ready.length ? `<select data-use="${a.id}"><option value="">в рекламен вариант…</option>${ready.map((c) => `<option value="${c.id}">${esc(c.label)}</option>`).join("")}</select>` : ""}<button class="chip" data-del="${a.id}">✕</button></div></div>`).join("") || '<p class="note">Още няма файлове за този продукт.</p>'}</div>
      <p class="note">Снимка, сложена в рекламен вариант, се качва в Meta при създаването на кампанията. Видеото и гласа свали за TikTok или ръчно качване.</p></section>`;
    $("#lib-up", body).addEventListener("change", async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        await upload(f, { productId: this.state.productId, title: f.name.slice(0, 110) });
        toast("Файлът е качен.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      } catch (err) {
        toast(err.message, "error");
      }
    });
    body.addEventListener("change", async (e) => {
      const s = e.target.closest("[data-use]");
      if (!s?.value) return;
      await api(`/creative/creatives/${s.value}/image`, { method: "POST", body: { assetId: s.dataset.use } }).then(() => toast("Снимката е сложена в рекламния вариант.", "ok")).catch((err) => toast(err.message, "error"));
    });
    body.addEventListener("click", async (e) => {
      const del = e.target.closest("[data-del]");
      if (!del || !confirm("Да изтрия ли файла?")) return;
      await api(`/creative/assets/${del.dataset.del}`, { method: "DELETE" }).catch((err) => toast(err.message, "error"));
      this.refresh(document.querySelector('.view[data-view="creative"]'));
    });
  },

  // ── brand kit ───────────────────────────────────────────
  tab_brand(body, d) {
    const b = d.brand;
    body.innerHTML = `<section class="panel"><header class="panel-head"><span class="idx">BRD</span><h2>BRAND KIT</h2><button class="chip" id="bk-save">ЗАПАЗИ</button></header>
      <div class="form-grid">
        <div class="field"><label>Име на марката</label><input id="bk-name" value="${esc(b.name)}" maxlength="60" /></div>
        <div class="field"><label>Слоган</label><input id="bk-tag" value="${esc(b.tagline)}" maxlength="120" /></div>
        ${Object.entries({ primary: "Основен", accent: "Акцент", text: "Текст", background: "Фон" }).map(([k, l]) => `<div class="field"><label>${l}</label><input type="color" data-color="${k}" value="${b.colors[k]}" /></div>`).join("")}
        <div class="field"><label>Шрифт</label><select id="bk-font">${["Inter", "Montserrat", "Poppins", "Playfair Display", "Bebas Neue", "Roboto"].map((f) => `<option ${f === b.font ? "selected" : ""}>${f}</option>`).join("")}</select></div>
        <div class="field full"><label>Тон на гласа</label><input id="bk-tone" value="${esc(b.tone)}" maxlength="200" /></div>
        <div class="field full"><label>Думи, които марката не ползва (със запетая)</label><input id="bk-ban" value="${esc(b.banned.join(", "))}" /></div>
      </div><p class="note">Цветовете, шрифтът и тонът влизат във всяка снимка, видео, сценарий и страница.</p></section>`;
    $("#bk-save", body).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const colors = Object.fromEntries($$("[data-color]", body).map((x) => [x.dataset.color, x.value]));
        await api("/creative/brand", { method: "PUT", body: { name: $("#bk-name", body).value, tagline: $("#bk-tag", body).value, colors, font: $("#bk-font", body).value, tone: $("#bk-tone", body).value, banned: $("#bk-ban", body).value.split(",").map((x) => x.trim()).filter(Boolean) } });
        toast("Brand Kit е запазен.", "ok");
        this.refresh(document.querySelector('.view[data-view="creative"]'));
      }),
    );
  },

  // ── results ─────────────────────────────────────────────
  async tab_results(body) {
    body.innerHTML = `<p class="note">Зареждам…</p>`;
    const r = await api(`/creative/performance?productId=${encodeURIComponent(this.state.productId)}&days=30`);
    body.innerHTML = `<section class="panel"><header class="panel-head"><span class="idx">PERF</span><h2>КОЙ КРИЕЙТИВ ПЕЧЕЛИ</h2><span class="note">последните 30 дни · от синхронизираните рекламни акаунти</span></header>
      ${r.rows.length ? `<div class="tbl-wrap"><table class="tbl"><tr><th>Вариант</th><th>Снимка</th><th>Реклами</th><th>Разход</th><th>Показвания</th><th>CTR</th><th>CPC</th><th>Покупки</th><th>CPA</th><th>ROAS</th></tr>
        ${r.rows.map((x) => `<tr><td><b>${esc(x.label)}</b><div class="note">${esc(x.angle || "")} · ${esc(x.platform)}</div></td><td>${x.assetId && r.assets[x.assetId] ? `<img src="${r.assets[x.assetId].url}" class="cs-mini" />` : "—"}</td><td class="num">${x.ads}</td><td class="num">${x.spend}</td><td class="num">${x.impressions}</td><td class="num">${x.ctr ?? "—"}%</td><td class="num">${x.cpc ?? "—"}</td><td class="num">${x.purchases}</td><td class="num">${x.cpa ?? "—"}</td><td class="num">${x.roas ?? "—"}</td></tr>`).join("")}</table></div>` : `<p class="note">Още няма рекламни варианти с данни за този продукт.</p>`}</section>`;
  },
};
