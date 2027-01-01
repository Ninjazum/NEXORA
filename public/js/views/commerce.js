import { $, $$, esc, fmt, api, withBusy, toast, copyText } from "../ui.js";
import { store } from "../store.js";
import { commerceNav } from "./commerce-ops.js";

const VERDICT = { strong: "силен", test: "за тест", risky: "рисков", skip: "пропусни", unknown: "малко данни" };
const STATUS = { research: "проучване", testing: "тест", winner: "победител", dropped: "отпаднал" };
const SUB_LABEL = { demand: "Пазарно търсене", margin: "Потенциален марж", adPotential: "Рекламен потенциал", competition: "Конкуренция (обратна)", supplier: "Надеждност на доставчика" };
const verdictColor = (v) => ({ strong: "var(--ok)", test: "var(--s1)", risky: "var(--warn)", skip: "var(--err)" })[v] || "var(--muted)";

function scoreRing(score) {
  const C = 389.6;
  return `<div class="score-ring"><svg viewBox="0 0 150 150"><defs><linearGradient id="scoreGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--s2)"/><stop offset="1" stop-color="var(--s1)"/></linearGradient></defs>
    <circle class="track" cx="75" cy="75" r="62"/><circle class="val" cx="75" cy="75" r="62" style="stroke-dashoffset:${C - (C * score) / 100}"/></svg>
    <div class="center"><b>${score}</b><small>/100</small></div></div>`;
}

// ═══════════════════ PRODUCT RESEARCH ═══════════════════════

const DEFAULT_PRODUCT = { name: "", category: "", url: "", notes: "", supplierCost: 8.5, shippingCost: 0, sellPrice: 29.99, adCostPerSale: 7, demand: 50, competition: 50, wowFactor: 50, supplierRating: 4.5, shippingDays: 8, returnRatePct: 3 };

const research = {
  editing: null,
  ai: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Проучване</h1><p>AI Product Research Engine: всеки продукт получава Opportunity Score от търсене, марж, рекламен потенциал, конкуренция и доставчик. Маржът се смята реално — след ДДС, такси, реклама и връщания.</p></div></div>
      <div class="tabs" id="rs-tabs"><button class="on" data-t="score">OPPORTUNITY SCORE</button><button data-t="profit">PROFIT CALCULATOR</button></div>
      <div data-tab="score">
        <div class="grid g-side">
          <section class="panel"><header class="panel-head"><span class="idx">IN</span><h2 id="rs-form-title">НОВ ПРОДУКТ</h2></header>
            <div class="form-grid">
              <div class="field full"><label>Продукт *</label><input data-f="name" placeholder="напр. LED Sunset Lamp" /></div>
              <div class="field"><label>Категория</label><input data-f="category" placeholder="Дом, Фитнес…" /></div>
              <div class="field"><label>Линк</label><input data-f="url" /></div>
              <div class="field"><label>Доставна цена €</label><input data-f="supplierCost" type="number" step="0.01" /></div>
              <div class="field"><label>Доставка €</label><input data-f="shippingCost" type="number" step="0.01" /></div>
              <div class="field"><label>Продажна цена €</label><input data-f="sellPrice" type="number" step="0.01" /></div>
              <div class="field"><label>Реклама/продажба €</label><input data-f="adCostPerSale" type="number" step="0.1" /></div>
              <div class="field"><label>Доставчик ★ 0-5</label><input data-f="supplierRating" type="number" step="0.1" min="0" max="5" /></div>
              <div class="field"><label>Дни доставка</label><input data-f="shippingDays" type="number" step="1" /></div>
              <div class="field"><label>Връщания %</label><input data-f="returnRatePct" type="number" step="0.5" /></div>
              <div class="field full"><label>Бележки</label><textarea data-f="notes" rows="2" placeholder="Какъв проблем решава, кой го купува, видяни реклами…"></textarea></div>
            </div>
            <div style="margin-top:10px">
              <div class="slider"><span>Търсене</span><input type="range" data-f="demand" min="0" max="100" /><b data-v="demand"></b></div>
              <div class="slider"><span>Конкуренция</span><input type="range" data-f="competition" min="0" max="100" /><b data-v="competition"></b></div>
              <div class="slider"><span>Wow фактор</span><input type="range" data-f="wowFactor" min="0" max="100" /><b data-v="wowFactor"></b></div>
            </div>
            <div class="row-flex" style="margin-top:12px">
              <button class="btn" id="rs-ai">✦ AI ОЦЕНКА</button>
              <button class="btn primary" id="rs-save">ЗАПАЗИ</button>
              <button class="btn ghost" id="rs-new">НОВ</button>
            </div>
          </section>
          <div class="stack">
            <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>PRODUCT OPPORTUNITY SCORE</h2><em id="rs-verdict"></em></header><div id="rs-score"></div></section>
            <section class="panel" id="rs-ai-panel" hidden><header class="panel-head"><span class="idx">AI</span><h2>AI ИНСАЙТ</h2><em>оценка без live пазарни данни</em></header><div id="rs-ai-out"></div></section>
          </div>
        </div>
        <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">DB</span><h2>ПРОУЧЕНИ ПРОДУКТИ</h2><em id="rs-count"></em></header><div class="tbl-wrap" id="rs-list"></div></section>
      </div>
      <div data-tab="profit" hidden>${profitCalcHtml()}</div>`;

    $$("#rs-tabs button", el).forEach((b) =>
      b.addEventListener("click", () => {
        $$("#rs-tabs button", el).forEach((x) => x.classList.toggle("on", x === b));
        $$("[data-tab]", el).forEach((p) => (p.hidden = p.dataset.tab !== b.dataset.t));
        if (b.dataset.t === "profit") calcProfit(el);
      }),
    );
    let t;
    $$("[data-f]", el).forEach((inp) =>
      inp.addEventListener("input", () => {
        if (inp.type === "range") $(`[data-v="${inp.dataset.f}"]`, el).textContent = inp.value;
        clearTimeout(t);
        t = setTimeout(() => this.preview(el), 220);
      }),
    );
    $("#rs-ai", el).addEventListener("click", (e) => this.estimate(el, e.currentTarget));
    $("#rs-save", el).addEventListener("click", (e) => this.save(el, e.currentTarget));
    $("#rs-new", el).addEventListener("click", () => this.load(el, DEFAULT_PRODUCT, null));
    $("#rs-list", el).addEventListener("click", async (e) => {
      const id = e.target.closest("[data-id]")?.dataset.id;
      const p = store.products.find((x) => x.id === id);
      if (!p) return;
      if (e.target.matches("[data-act=edit]")) this.load(el, p, p.id);
      if (e.target.matches("[data-act=copy]")) { marketing.selected = p.id; location.hash = "#/marketing"; }
      if (e.target.matches("[data-act=supplier]")) { commerceNav.supplierQuery = p.name; commerceNav.linkTarget = p.id; location.hash = "#/suppliers"; }
      if (e.target.matches("[data-act=shop]")) location.hash = "#/stores";
      if (e.target.matches("[data-act=del]") && confirm(`Изтриване на „${p.name}“?`)) await api(`/commerce/products/${p.id}`, { method: "DELETE" });
    });
    $("#rs-list", el).addEventListener("change", async (e) => {
      if (!e.target.matches("[data-act=status]")) return;
      await api(`/commerce/products/${e.target.closest("[data-id]").dataset.id}`, { method: "PATCH", body: { status: e.target.value } });
    });
    $$("[data-pc]", el).forEach((inp) => inp.addEventListener("input", () => calcProfit(el)));
    this.load(el, DEFAULT_PRODUCT, null);
  },
  read(el) {
    const p = {};
    $$("[data-f]", el).forEach((inp) => (p[inp.dataset.f] = inp.type === "number" || inp.type === "range" ? Number(inp.value) : inp.value.trim()));
    return p;
  },
  load(el, p, id) {
    this.editing = id;
    this.ai = p.ai ?? null;
    $$("[data-f]", el).forEach((inp) => (inp.value = p[inp.dataset.f] ?? ""));
    $$("[data-v]", el).forEach((b) => (b.textContent = p[b.dataset.v]));
    $("#rs-form-title", el).textContent = id ? `РЕДАКЦИЯ · ${p.name}` : "НОВ ПРОДУКТ";
    this.renderAi(el);
    this.preview(el);
    if (id) el.scrollTo({ top: 0, behavior: "smooth" });
  },
  async preview(el) {
    const p = this.read(el);
    if (!p.name) p.name = "—";
    const r = await api("/commerce/score", { method: "POST", body: p }).catch(() => null);
    if (!r) return;
    $("#rs-verdict", el).innerHTML = `<span class="tag ${r.verdict}">${VERDICT[r.verdict]}</span>`;
    $("#rs-score", el).innerHTML = `
      <div class="score-card">${scoreRing(r.score)}
        <div>${Object.entries(r.subscores).map(([k, v]) => `<div class="subscore"><span>${SUB_LABEL[k]}</span><b>${v == null ? "неизвестно" : `${v}/100`}</b><div class="bar"><i style="width:${v ?? 0}%"></i></div></div>`).join("")}${r.coverage != null && r.coverage < 100 ? `<p class="note">Оценката стъпва на ${r.coverage}% от модела — неизвестното не се замества със средна стойност.</p>` : ""}</div>
      </div>
      <div class="econ">
        <div><span>Доставна цена</span><b>${fmt.eur(p.supplierCost + p.shippingCost)}</b></div>
        <div><span>Продажна цена</span><b>${fmt.eur(p.sellPrice)}</b></div>
        <div><span>Реклама</span><b>${fmt.eur(p.adCostPerSale)}</b></div>
        <div><span>Печалба / поръчка</span><b class="${fmt.cls(r.profit.profit)}">${fmt.eur(r.profit.profit)}</b></div>
      </div>
      <div class="note" style="margin-top:6px">Марж ${fmt.pct(r.profit.marginPct)} · break-even CPA ${fmt.eur(r.profit.breakEvenCpa)} · break-even ROAS ${r.profit.breakEvenRoas ?? "—"} · такси ${fmt.eur(r.profit.paymentFees)}</div>
      ${r.flags.length ? `<ul class="flags">${r.flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}`;
  },
  renderAi(el) {
    const a = this.ai;
    $("#rs-ai-panel", el).hidden = !a;
    if (!a) return;
    $("#rs-ai-out", el).innerHTML = `
      <p style="line-height:1.55;margin-top:0">${esc(a.reasoning)}</p>
      <div class="grid g2">
        <div><span class="lbl">АУДИТОРИЯ</span><p class="note">${esc(a.targetAudience)}</p><span class="lbl">РЕКЛАМНИ ЪГЛИ</span><ul class="note" style="padding-left:16px">${a.angles.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div><span class="lbl">РИСКОВЕ</span><ul class="flags">${a.risks.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
      </div>`;
  },
  async estimate(el, btn) {
    const p = this.read(el);
    if (!p.name) return toast("Въведи име на продукта.", "error");
    const a = await withBusy(btn, () => api("/commerce/estimate", { method: "POST", body: p }));
    const clamp = (x) => Math.max(0, Math.min(100, Math.round(x)));
    for (const k of ["demand", "competition", "wowFactor"]) {
      $(`[data-f="${k}"]`, el).value = clamp(a[k]);
      $(`[data-v="${k}"]`, el).textContent = clamp(a[k]);
    }
    this.ai = a;
    this.renderAi(el);
    this.preview(el);
    toast("AI попълни търсене, конкуренция и wow фактор — провери ги.", "ok");
  },
  async save(el, btn) {
    const p = this.read(el);
    if (!p.name) return toast("Въведи име на продукта.", "error");
    const saved = await withBusy(btn, () => api("/commerce/products", { method: "POST", body: { product: p, id: this.editing, ai: this.ai } }));
    this.editing = saved.id;
    $("#rs-form-title", el).textContent = `РЕДАКЦИЯ · ${saved.name}`;
    toast(`${saved.name}: ${saved.score}/100`, "ok");
  },
  refresh(el) {
    if (commerceNav.researchPrefill) {
      const pre = commerceNav.researchPrefill;
      commerceNav.researchPrefill = null;
      this.load(el, { ...DEFAULT_PRODUCT, name: pre.name.slice(0, 120), sellPrice: pre.sellPrice || DEFAULT_PRODUCT.sellPrice, notes: "Идея от конкурентите / трендовете." }, null);
      toast("Попълних формата — натисни ✦ AI ОЦЕНКА или намери доставчик (⛓) след запазване.", "info");
    }
    const items = [...store.products].sort((a, b) => b.score - a.score);
    $("#rs-count", el).textContent = `${items.length} ПРОДУКТА`;
    $("#rs-list", el).innerHTML = items.length
      ? `<table class="tbl"><thead><tr><th>Продукт</th><th>Категория</th><th class="num">Score</th><th>Оценка</th><th class="num">Цена</th><th class="num">Печалба</th><th class="num">Марж</th><th>Статус</th><th></th></tr></thead><tbody>
        ${items.map((p) => `<tr data-id="${p.id}"><td><b>${esc(p.name)}</b>${p.copy ? ' <span class="tag test">copy</span>' : ""}${p.supplier ? ` <span class="tag ok" title="${esc(p.supplier.name)}">CJ</span>` : ""}${p.shopify ? ' <a class="tag ok" href="' + esc(p.shopify.adminUrl) + '" target="_blank" rel="noopener">SHOPIFY</a>' : ""}</td><td class="muted">${esc(p.category || "—")}</td>
          <td class="num"><b style="color:${verdictColor(p.verdict)}">${p.score}</b></td><td><span class="tag ${p.verdict}">${VERDICT[p.verdict]}</span></td>
          <td class="num">${fmt.eur(p.sellPrice)}</td><td class="num ${fmt.cls(p.profit.profit)}">${fmt.eur(p.profit.profit)}</td><td class="num">${fmt.pct(p.profit.marginPct)}</td>
          <td><select data-act="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === p.status ? "selected" : ""}>${v}</option>`).join("")}</select></td>
          <td style="white-space:nowrap"><button class="chip" data-act="edit">✎</button> <button class="chip" data-act="supplier" title="Намери доставчик">⛓</button> <button class="chip" data-act="copy">✦ COPY</button> <button class="chip" data-act="shop" title="Публикувай в Shopify">⇪</button> <button class="chip" data-act="del">✕</button></td></tr>`).join("")}
        </tbody></table>`
      : `<div class="empty-big"><b>НЯМА ПРОДУКТИ</b>Въведи първата идея отгоре и натисни ЗАПАЗИ.</div>`;
  },
};

function profitCalcHtml() {
  const f = (k, label, v, step = "0.01") => `<div class="field"><label>${label}</label><input data-pc="${k}" type="number" step="${step}" value="${v}" /></div>`;
  return `<div class="grid g-side">
    <section class="panel"><header class="panel-head"><span class="idx">IN</span><h2>ВХОДНИ ДАННИ</h2></header>
      <div class="form-grid">
        ${f("sellPrice", "Продажна цена € (с ДДС)", 29.99)}${f("productCost", "Цена на продукта €", 8.5)}
        ${f("shippingCost", "Доставка €", 2.5)}${f("adCostPerSale", "Реклама на продажба (CPA) €", 7, "0.1")}
        ${f("paymentFeePct", "Такса плащане %", 2.9, "0.1")}${f("paymentFeeFixed", "Такса плащане фикс. €", 0.3)}
        ${f("platformFeePct", "Такса платформа %", 0, "0.1")}${f("returnRatePct", "Връщания %", 3, "0.5")}
        ${f("vatPct", "ДДС % (в цената)", 20, "1")}${f("ordersPerDay", "Поръчки на ден", 10, "1")}
      </div>
      <p class="note">ДДС в България е 20%. Ако не си регистриран по ДДС, сложи 0.</p>
    </section>
    <div class="stack"><div class="kpis" id="pc-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">€</span><h2>РАЗБИВКА НА ПОРЪЧКА</h2></header><div id="pc-break"></div></section>
    </div></div>`;
}

async function calcProfit(el) {
  const body = {};
  $$("[data-pc]", el).forEach((i) => (body[i.dataset.pc] = Number(i.value) || 0));
  const r = await api("/commerce/profit", { method: "POST", body }).catch(() => null);
  if (!r) return;
  $("#pc-kpis", el).innerHTML = `
    <div class="kpi"><span>Печалба / поръчка</span><b class="${fmt.cls(r.profit)}">${fmt.eur(r.profit)}</b><small>марж ${fmt.pct(r.marginPct)}</small></div>
    <div class="kpi"><span>Break-even CPA</span><b>${fmt.eur(r.breakEvenCpa)}</b><small>макс. реклама на продажба</small></div>
    <div class="kpi"><span>Break-even ROAS</span><b>${r.breakEvenRoas ?? "—"}</b><small>под това губиш</small></div>
    <div class="kpi"><span>Месечна печалба</span><b class="${fmt.cls(r.monthly.profit)}">${fmt.eur(r.monthly.profit)}</b><small>оборот ${fmt.eur(r.monthly.revenue)}</small></div>`;
  const row = (l, v, neg) => `<tr><td>${l}</td><td class="num ${neg ? "neg" : ""}">${neg ? "−" : ""}${fmt.eur(Math.abs(v))}</td></tr>`;
  $("#pc-break", el).innerHTML = `<table class="tbl"><tbody>
    ${row("Продажна цена", body.sellPrice)}${row("ДДС", r.vat, true)}${row("Нетни приходи", r.netRevenue)}
    ${row("Продукт", body.productCost, true)}${row("Доставка", body.shippingCost, true)}${row("Такси плащане", r.paymentFees, true)}
    ${row("Такса платформа", r.platformFees, true)}${row("Връщания (очаквани)", r.returnsCost, true)}${row("Печалба преди реклама", r.profitBeforeAds)}
    ${row("Реклама (CPA)", body.adCostPerSale, true)}<tr><td><b>ПЕЧАЛБА</b></td><td class="num ${fmt.cls(r.profit)}"><b>${fmt.eur(r.profit)}</b></td></tr></tbody></table>`;
}

// ═══════════════════ AI MARKETING ═══════════════════════

const marketing = {
  selected: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>AI текстове</h1><p>Заглавие, описание, булети, hooks за видео, текст за Meta реклама и UGC сценарий за всеки продукт. Без измислени твърдения, фалшив недостиг или фалшиви ревюта.</p></div></div>
      <div class="grid g-side">
        <section class="panel"><header class="panel-head"><span class="idx">IN</span><h2>ГЕНЕРАТОР</h2></header>
          <div class="field"><label>Продукт</label><select id="mk2-prod"></select></div>
          <div class="form-grid" style="margin-top:8px">
            <div class="field"><label>Език</label><select id="mk2-lang"><option>Bulgarian</option><option>English</option><option>German</option><option>Romanian</option></select></div>
            <div class="field"><label>Тон</label><select id="mk2-tone"><option value="confident, benefit-led">уверен</option><option value="playful, energetic">игрив</option><option value="premium, calm">премиум</option><option value="direct-response, urgent but honest">директен</option></select></div>
          </div>
          <button class="btn primary" id="mk2-go" style="margin-top:10px;width:100%">✦ ГЕНЕРИРАЙ</button>
          <p class="note">Продуктите идват от Product Research. AI използва аудиторията и ъглите от AI оценката, ако има такава.</p>
        </section>
        <div id="mk2-out" class="stack"></div>
      </div>`;
    $("#mk2-prod", el).addEventListener("change", (e) => { this.selected = e.target.value; this.renderCopy(el); });
    $("#mk2-go", el).addEventListener("click", async (e) => {
      if (!this.selected) return toast("Първо добави продукт в Product Research.", "error");
      await withBusy(e.currentTarget, () => api(`/commerce/products/${this.selected}/copy`, { method: "POST", body: { language: $("#mk2-lang", el).value, tone: $("#mk2-tone", el).value } }));
      toast("Текстовете са готови.", "ok");
    });
    $("#mk2-out", el).addEventListener("click", (e) => {
      const b = e.target.closest("[data-copy]");
      if (b) copyText(b.closest(".copyblock").dataset.text);
    });
  },
  refresh(el) {
    const sel = $("#mk2-prod", el);
    if (!this.selected || !store.products.some((p) => p.id === this.selected)) this.selected = store.products[0]?.id ?? null;
    sel.innerHTML = store.products.length ? store.products.map((p) => `<option value="${p.id}" ${p.id === this.selected ? "selected" : ""}>${esc(p.name)} · ${p.score}/100</option>`).join("") : `<option value="">— няма продукти —</option>`;
    this.renderCopy(el);
  },
  renderCopy(el) {
    const p = store.products.find((x) => x.id === this.selected);
    const c = p?.copy;
    const block = (label, text, html) => `<div class="copyblock" data-text="${esc(text)}"><span class="lbl">${label}</span>${html ?? `<p>${esc(text).replace(/\n/g, "<br>")}</p>`}<button class="chip copy-btn" data-copy>⧉</button></div>`;
    $("#mk2-out", el).innerHTML = c
      ? `<section class="panel"><header class="panel-head"><span class="idx">✦</span><h2>${esc(p.name)}</h2><em>${fmt.dt(c.createdAt)}</em></header>
          ${block("ЗАГЛАВИЕ", c.title)}${block("ОПИСАНИЕ", c.description)}
          ${block("БУЛЕТИ", c.bullets.join("\n"), `<ul>${c.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`)}
          ${block("HOOKS (първите 3 сек.)", c.adHooks.join("\n"), `<ul>${c.adHooks.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`)}
          ${block("META AD · PRIMARY TEXT", c.adPrimaryText)}${block("UGC ВИДЕО СЦЕНАРИЙ", c.videoScript)}
          ${c.imagePrompts?.length ? block("ПРОМПТОВЕ ЗА AI ИЗОБРАЖЕНИЯ", c.imagePrompts.join("\n\n"), `<ol>${c.imagePrompts.map((x) => `<li style="margin-bottom:6px">${esc(x)}</li>`).join("")}</ol>`) : ""}</section>`
      : `<section class="panel"><div class="empty-big"><b>НЯМА ТЕКСТОВЕ</b>${p ? "Натисни ГЕНЕРИРАЙ." : "Добави продукт в Product Research."}</div></section>`;
  },
};

export const commerceViews = { research, marketing };
