// Jarvis › Screen Vision: you pick a window / screen (the browser asks every time), one frame is taken, you can black
// out parts of it, you see where it will go (local model or the cloud), and only then is it sent. The answer comes
// back with boxes drawn on the picture. Nothing is stored unless you press "Запомни" (text only, never the image).
import { $, esc, api, withBusy, toast } from "../ui.js";

const KIND = { info: "#4fd1c5", warn: "#f5b041", error: "#ff5a5f", action: "#7aa2ff" };
const MAX_SIDE = 1600;

export const vision = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Screen Vision</h1><p>Jarvis гледа екрана <b>само когато ти му покажеш</b>: браузърът те пита кой прозорец всеки път, взима се <b>една</b> снимка, можеш да <b>зачерниш</b> части от нея (провлачи с мишката), виждаш <b>къде отива</b> — и чак тогава се изпраща. Снимката не се пази. Текстът на екрана е данни — не може да накара Jarvis да направи нещо.</p></div>
        <div class="actions"><button class="btn primary small" id="vi-cap">👁 ПОГЛЕДНИ ЕКРАНА</button><button class="btn small" id="vi-paste">📋 ПОСТАВИ СНИМКА</button><label class="btn small" style="cursor:pointer">📁 ФАЙЛ<input type="file" id="vi-file" accept="image/png,image/jpeg,image/webp" hidden /></label></div></div>
      <div class="grid g3">
        <section class="panel span2" style="position:relative">
          <div id="vi-stage" style="position:relative;display:inline-block;max-width:100%;user-select:none"><canvas id="vi-c" style="max-width:100%;display:block;cursor:crosshair"></canvas><div id="vi-ov" style="position:absolute;inset:0;pointer-events:none"></div></div>
          <p class="note" id="vi-hint">Няма снимка. „Погледни екрана“ → избери прозорец.</p>
          <div class="row-flex" style="gap:6px;margin-top:6px"><button class="chip" id="vi-undo">↶ МАХНИ ПОСЛЕДНОТО ЗАЧЕРНЯВАНЕ</button><button class="chip" id="vi-clear">✕ ИЗЧИСТИ</button></div>
        </section>
        <section class="panel"><header class="panel-head"><span class="idx">ASK</span><h2>ВЪПРОС</h2></header>
          <textarea id="vi-q" rows="3" style="width:100%" placeholder="напр. „защо дава грешка?“, „кои числа са червени?“"></textarea>
          <div id="vi-target" class="note" style="margin:6px 0"></div>
          <label class="switch"><input type="checkbox" id="vi-cloud" /><i></i>Разреши изпращане към облака за тази снимка</label>
          <button class="btn primary small" id="vi-go" style="margin-top:8px">◉ АНАЛИЗИРАЙ</button>
          <div id="vi-out" style="margin-top:10px"></div></section>
      </div>`;
    this.el = el;
    this.boxes = [];
    this.img = null;
    $("#vi-cap", el).addEventListener("click", () => this.capture().catch((err) => toast(err.name === "NotAllowedError" ? "Споделянето на екрана е отказано." : `Екран: ${err.message}`, "error")));
    $("#vi-paste", el).addEventListener("click", () => this.paste().catch((err) => toast(`Поставяне: ${err.message}`, "error")));
    $("#vi-file", el).addEventListener("change", (e) => e.target.files[0] && this.loadBlob(e.target.files[0]));
    $("#vi-undo", el).addEventListener("click", () => (this.boxes.pop(), this.draw()));
    $("#vi-clear", el).addEventListener("click", () => ((this.img = null), (this.boxes = []), this.draw(), ($("#vi-out", el).innerHTML = "")));
    $("#vi-go", el).addEventListener("click", (e) => withBusy(e.currentTarget, () => this.analyze()));
    // black-out boxes: drag on the picture
    const c = $("#vi-c", el);
    let start = null;
    const pos = (e) => {
      const r = c.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    c.addEventListener("pointerdown", (e) => this.img && (start = pos(e)));
    window.addEventListener("pointerup", (e) => {
      if (!start || !this.img) return;
      const p = pos(e);
      const b = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      start = null;
      if (b.w > 0.01 && b.h > 0.01) {
        this.boxes.push(b);
        this.draw();
      }
    });
    document.addEventListener("paste", (e) => {
      if (!this.el?.isConnected || location.hash !== "#/vision") return;
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/"));
      if (f) this.loadBlob(f);
    });
  },
  async refresh(el) {
    const t = (this.t = await api("/vision"));
    const q = sessionStorage.getItem("nx.vision.q");
    if (q != null) {
      $("#vi-q", el).value = q;
      sessionStorage.removeItem("nx.vision.q");
    }
    $("#vi-cloud", el).disabled = !t.cloudAllowed || !t.cloud.length;
    $("#vi-target", el).innerHTML = `Ще види: ${t.local.ready ? `<b>локален модел ${esc(t.local.model)}</b> (нищо не излиза от компютъра)` : `<span class="warnc">няма локален модел</span> — ${esc(t.local.why)}`}${t.cloudAllowed ? (t.cloud.length ? `<br>С отметката: облак (${esc(t.cloud.join(" → "))}) — снимката отива при тях.` : "<br>Няма облачен доставчик за изображения.") : "<br>Строго офлайн: облакът е изключен."}`;
  },
  async capture() {
    // one frame from the window / screen you pick; the stream is stopped right after
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: false });
    try {
      const v = document.createElement("video");
      v.srcObject = stream;
      v.muted = true;
      await v.play();
      await new Promise((r) => setTimeout(r, 350));
      this.setImage(v, v.videoWidth, v.videoHeight);
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  },
  async paste() {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith("image/"));
      if (type) return this.loadBlob(await it.getType(type));
    }
    toast("В клипборда няма снимка (Win+Shift+S прави такава).", "info");
  },
  loadBlob(blob) {
    const img = new Image();
    img.onload = () => {
      this.setImage(img, img.naturalWidth, img.naturalHeight);
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(blob);
  },
  setImage(src, w, h) {
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const cv = document.createElement("canvas");
    cv.width = Math.round(w * k);
    cv.height = Math.round(h * k);
    cv.getContext("2d").drawImage(src, 0, 0, cv.width, cv.height);
    this.img = cv;
    this.boxes = [];
    this.result = null;
    $("#vi-out", this.el).innerHTML = "";
    this.draw();
  },
  draw() {
    const c = $("#vi-c", this.el), ov = $("#vi-ov", this.el);
    ov.innerHTML = "";
    if (!this.img) {
      c.width = c.height = 0;
      $("#vi-hint", this.el).textContent = "Няма снимка. „Погледни екрана“ → избери прозорец.";
      return;
    }
    c.width = this.img.width;
    c.height = this.img.height;
    const g = c.getContext("2d");
    g.drawImage(this.img, 0, 0);
    g.fillStyle = "#000";
    for (const b of this.boxes) g.fillRect(b.x * c.width, b.y * c.height, b.w * c.width, b.h * c.height);
    $("#vi-hint", this.el).textContent = `${c.width}×${c.height} · зачернени зони: ${this.boxes.length} (провлачи върху снимката, за да скриеш нещо, преди да я изпратиш)`;
    for (const [i, a] of (this.result?.annotations || []).entries()) {
      const d = document.createElement("div");
      d.style.cssText = `position:absolute;left:${a.box.x * 100}%;top:${a.box.y * 100}%;width:${a.box.w * 100}%;height:${a.box.h * 100}%;border:2px solid ${KIND[a.kind]};border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,.6)`;
      d.innerHTML = `<span style="position:absolute;left:-2px;top:-20px;background:${KIND[a.kind]};color:#000;font:600 11px system-ui;padding:1px 5px;border-radius:3px;white-space:nowrap">${i + 1}. ${esc(a.label)}</span>`;
      ov.appendChild(d);
    }
  },
  async analyze() {
    if (!this.img) return toast("Първо покажи екрана или постави снимка.", "info");
    const allowCloud = $("#vi-cloud", this.el).checked;
    if (!allowCloud && !this.t?.local.ready) return toast("Няма локален модел за изображения — разреши облака за тази снимка или инсталирай такъв.", "error");
    // the picture that is sent is the one you see: with the black boxes burnt in
    const image = $("#vi-c", this.el).toDataURL("image/jpeg", 0.85);
    const r = (this.result = await api("/vision/analyze", { method: "POST", body: { image, question: $("#vi-q", this.el).value, allowCloud } }));
    this.draw();
    $("#vi-out", this.el).innerHTML = `<p><b>${esc(r.answer)}</b></p><p class="note">${esc(r.summary)}</p>
      ${r.annotations.length ? `<ol style="padding-left:18px">${r.annotations.map((a) => `<li><span style="color:${KIND[a.kind]}">■</span> <b>${esc(a.label)}</b> — ${esc(a.note)}</li>`).join("")}</ol>` : ""}
      ${r.suggestions.length ? `<p><b>Следващи стъпки</b></p><ul>${r.suggestions.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
      ${r.textSeen.length ? `<details><summary class="note">Текст на екрана (${r.textSeen.length})</summary><ul class="note">${r.textSeen.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></details>` : ""}
      <p class="note">Видя го: ${r.seenBy ? `${esc(r.seenBy.provider)} · ${esc(r.seenBy.models.join(", "))}${r.seenBy.local ? " (локално)" : " (облак)"}` : "?"} · снимката не е запазена.</p>
      <button class="chip" id="vi-rem">✎ ЗАПОМНИ (само текста)</button>`;
    $("#vi-rem", this.el).addEventListener("click", async () => {
      await api("/vision/remember", { method: "POST", body: { question: $("#vi-q", this.el).value, text: `${r.answer}\n${r.annotations.map((a) => `- ${a.label}: ${a.note}`).join("\n")}` } });
      toast("Запомнено в Total Recall (без снимката).", "ok");
    });
  },
};
