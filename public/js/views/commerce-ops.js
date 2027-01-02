// NEXORA Commerce operations: Suppliers (CJ), My Stores (Shopify), Orders, Competitors + Trends, Analytics, Support AI.
import { $, $$, esc, fmt, api, withBusy, toast, copyText, lineChart } from "../ui.js";
import { store } from "../store.js";

const money = (n, cur = "EUR") => fmt.money(n, cur);
const COUNTRIES = ["BG", "RO", "GR", "DE", "AT", "IT", "ES", "FR", "NL", "PL", "GB", "US", "CA", "AU"];
const shortId = (gid) => String(gid || "").split("/").pop();

// shared hand-off between screens (e.g. Research → Suppliers search)
export const commerceNav = { supplierQuery: null, linkTarget: null, researchPrefill: null };

// ═══════════════════ SUPPLIERS (CJ Dropshipping) ═══════════════════════

const suppliers = {
  results: [],
  open: {}, // pid → { variants, freight: {vid: options} }
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Доставчици</h1><p>Търсене на доставчици в CJ Dropshipping: цена, варианти и реална доставка до твоята държава. Свържи доставчик с продукт от Research — себестойността, доставката и сроковете се обновяват и продуктът се преоценява.</p></div></div>
      <div id="sp-conn"></div>
      <section class="panel" style="margin-bottom:14px"><header class="panel-head"><span class="idx">CJ</span><h2>ТЪРСЕНЕ</h2></header>
        <form class="row-flex" id="sp-form"><input id="sp-q" placeholder="напр. sunset lamp, posture corrector, pet hair remover" /><select id="sp-country" style="max-width:90px">${COUNTRIES.map((c) => `<option>${c}</option>`).join("")}</select><button class="btn primary">⌕ ТЪРСИ</button></form>
        <div class="row-flex" style="margin-top:8px"><span class="note" id="sp-target"></span></div>
      </section>
      <div id="sp-results" class="grid g3"></div>`;
    $("#sp-form", el).addEventListener("submit", (e) => {
      e.preventDefault();
      this.search(el, e.submitter);
    });
    $("#sp-conn", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      await withBusy(e.submitter, () => api("/commerce/suppliers/cj", { method: "POST", body: { apiKey: $("#sp-key", el).value } }));
      toast("CJ Dropshipping е свързан.", "ok");
      this.loadStatus(el);
    });
    $("#sp-conn", el).addEventListener("click", async (e) => {
      if (!e.target.matches("[data-disc]") || !confirm("Да изключа ли CJ акаунта от NEXORA?")) return;
      await api("/commerce/suppliers/cj", { method: "DELETE" });
      this.loadStatus(el);
    });
    $("#sp-results", el).addEventListener("click", (e) => this.onResultClick(el, e));
    this.loadStatus(el);
  },
  async loadStatus(el) {
    const { cj } = await api("/commerce/suppliers");
    this.connected = cj.connected;
    $("#sp-conn", el).innerHTML = cj.connected
      ? `<div class="dc-warning" style="border-color:var(--ok);color:var(--ok);margin-bottom:14px">✓ CJ Dropshipping е свързан · ключ ${esc(cj.key)} · токенът е валиден до ${esc(String(cj.expires || "").slice(0, 10))} <button class="chip" data-disc style="margin-left:10px">ИЗКЛЮЧИ</button></div>`
      : `<section class="panel" style="margin-bottom:14px"><header class="panel-head"><span class="idx">KEY</span><h2>СВЪРЖИ CJ DROPSHIPPING</h2></header>
          <form class="row-flex"><input id="sp-key" placeholder="CJ API Key" autocomplete="off" /><button class="btn primary">СВЪРЖИ</button></form>
          <p class="note">Безплатен акаунт в cjdropshipping.com → <b>My CJ › Authorization › API</b> → Generate API Key. Ключът се пази само на този компютър. CJ дава дневен лимит от точки за API заявки; търсенето е най-скъпото.</p></section>`;
  },
  refresh(el) {
    if (commerceNav.supplierQuery) {
      $("#sp-q", el).value = commerceNav.supplierQuery;
      commerceNav.supplierQuery = null;
      if (this.connected !== false) this.search(el);
    }
    const target = store.products.find((p) => p.id === commerceNav.linkTarget);
    $("#sp-target", el).innerHTML = target ? `Свързване към: <b>${esc(target.name)}</b> <button class="chip" id="sp-untarget">✕</button>` : "";
    $("#sp-untarget", el)?.addEventListener("click", () => { commerceNav.linkTarget = null; this.refresh(el); });
  },
  async search(el, btn) {
    const q = $("#sp-q", el).value.trim();
    if (!q) return toast("Въведи ключова дума.", "error");
    const r = await withBusy(btn, () => api(`/commerce/suppliers/search?q=${encodeURIComponent(q)}`));
    this.results = r.items;
    this.open = {};
    this.render(el);
    if (!r.items.length) toast("Няма резултати в CJ за тази дума.", "info");
  },
  render(el) {
    const country = $("#sp-country", el).value;
    $("#sp-results", el).innerHTML = this.results
      .map((p) => {
        const o = this.open[p.pid];
        return `<section class="panel" data-pid="${esc(p.pid)}">
          <div style="display:grid;grid-template-columns:90px 1fr;gap:10px">
            ${p.image ? `<img src="${esc(p.image)}" alt="" style="width:90px;height:90px;object-fit:cover;border:1px solid var(--hair)" loading="lazy" />` : `<div></div>`}
            <div><b style="color:var(--ink)">${esc(p.name)}</b><div class="note">${esc(p.category || "")}</div>
              <div style="margin-top:4px"><b class="pos" style="font-family:var(--f-mono)">$${esc(p.priceRange || p.price)}</b> <span class="note">· склад ${p.inventory ?? "?"} · ${esc(p.sku || "")}</span></div></div>
          </div>
          <div class="row-flex" style="margin-top:8px"><button class="chip" data-act="variants">${o ? "▲ СКРИЙ" : "▼ ВАРИАНТИ И ДОСТАВКА"}</button></div>
          ${o ? `<div class="list" style="margin-top:8px">${o.variants.map((v) => {
            const fr = o.freight[v.vid];
            return `<div class="item" data-vid="${esc(v.vid)}"><div class="head"><b>${esc(v.name)}</b><b class="pos">$${v.price ?? "?"}</b></div><div class="sub">${esc(v.sku)}${v.weight ? ` · ${v.weight} g` : ""}</div>
              ${fr ? (fr.length ? `<table class="tbl" style="margin-top:6px"><tbody>${fr.map((f, i) => `<tr><td><label class="switch"><input type="radio" name="fr-${esc(v.vid)}" value="${i}" ${i === 0 ? "checked" : ""}/>${esc(f.name)}</label></td><td class="num">$${f.price.toFixed(2)}</td><td class="num muted">${esc(f.aging || "?")} дни</td></tr>`).join("")}</tbody></table>
                <div class="row-flex" style="margin-top:6px"><select data-k="target">${store.products.map((rp) => `<option value="${rp.id}" ${rp.id === commerceNav.linkTarget ? "selected" : ""}>${esc(rp.name)}</option>`).join("")}<option value="__new" ${!store.products.length || !commerceNav.linkTarget ? "" : ""}>+ нов продукт от това</option></select><button class="btn small primary" data-act="link">⛓ СВЪРЖИ</button></div>`
                : `<div class="note warn">Няма доставка до ${country} за този вариант.</div>`)
              : `<button class="chip" data-act="freight" style="margin-top:6px">✈ ДОСТАВКА ДО ${country}</button>`}</div>`;
          }).join("") || `<div class="note">Няма варианти.</div>`}</div>` : ""}
        </section>`;
      })
      .join("");
  },
  async onResultClick(el, e) {
    const card = e.target.closest("[data-pid]");
    if (!card) return;
    const pid = card.dataset.pid;
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const country = $("#sp-country", el).value;
    if (btn.dataset.act === "variants") {
      if (this.open[pid]) delete this.open[pid];
      else this.open[pid] = { variants: await withBusy(btn, () => api(`/commerce/suppliers/variants/${encodeURIComponent(pid)}`)), freight: {} };
      this.render(el);
    } else if (btn.dataset.act === "freight") {
      const vid = btn.closest("[data-vid]").dataset.vid;
      this.open[pid].freight[vid] = await withBusy(btn, () => api(`/commerce/suppliers/freight/${encodeURIComponent(vid)}?country=${country}`));
      this.render(el);
    } else if (btn.dataset.act === "link") {
      const row = btn.closest("[data-vid]");
      const vid = row.dataset.vid;
      const product = this.results.find((p) => p.pid === pid);
      const variant = this.open[pid].variants.find((v) => v.vid === vid);
      const fr = this.open[pid].freight[vid][Number(row.querySelector("input[type=radio]:checked")?.value ?? 0)];
      const supplier = { pid, vid, sku: variant.sku, name: `${product.name} · ${variant.name}`, image: variant.image || product.image, cost: variant.price ?? product.price, shipping: fr.price, logistic: fr.name, maxDays: fr.maxDays, country };
      let target = $("[data-k=target]", row).value;
      if (target === "__new") {
        const created = await withBusy(btn, () => api("/commerce/products", { method: "POST", body: { product: { name: product.name.slice(0, 120), category: (product.category || "").split(" › ")[0].slice(0, 60), supplierCost: supplier.cost, shippingCost: supplier.shipping, sellPrice: Math.round(supplier.cost * 3 + supplier.shipping * 1.5) - 0.01, adCostPerSale: Math.round((supplier.cost * 3 + supplier.shipping * 1.5) * 0.25 * 100) / 100, demand: null, competition: null, wowFactor: null, supplierRating: null, shippingDays: Math.min(90, fr.maxDays || 12) } } }));
        target = created.id;
      }
      const p = await withBusy(btn, () => api(`/commerce/products/${target}/supplier`, { method: "POST", body: { supplier } }));
      commerceNav.linkTarget = null;
      toast(`${p.name}: себестойност $${supplier.cost} + доставка $${supplier.shipping} → score ${p.score}`, "ok");
    }
  },
};

// ═══════════════════ MY STORES (Shopify) ═══════════════════════

const stores = {
  data: null,
  selected: null,
  mode: "client",
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Shopify магазини</h1><p>Свързване на Shopify магазини. NEXORA синхронизира продукти и поръчки на всеки 5 минути и публикува продукти от Research като <b>чернова</b> — ти ги преглеждаш и пускаш в Shopify.</p></div></div>
      <div class="grid g-side">
        <section class="panel"><header class="panel-head"><span class="idx">+</span><h2>СВЪРЖИ МАГАЗИН</h2></header>
          <div class="tabs" id="st-mode"><button data-m="client" class="on">DEV DASHBOARD APP</button><button data-m="token">ADMIN API ТОКЕН</button></div>
          <form id="st-form" class="form-grid">
            <div class="field full"><label>Магазин</label><input id="st-domain" placeholder="твоят-магазин.myshopify.com" /></div>
            <div class="field full" data-m="client"><label>Client ID</label><input id="st-cid" autocomplete="off" /></div>
            <div class="field full" data-m="client"><label>Client secret</label><input id="st-csec" type="password" autocomplete="off" /></div>
            <div class="field full" data-m="token" hidden><label>Admin API access token</label><input id="st-token" type="password" placeholder="shpat_…" autocomplete="off" /></div>
            <button class="btn primary full">СВЪРЖИ</button>
          </form>
          <details style="margin-top:10px" open><summary class="note" style="cursor:pointer;color:var(--lc)">Как да взема достъп?</summary>
            <div class="note" id="st-help"></div></details>
        </section>
        <div class="stack"><div id="st-list" class="list"></div>
          <section class="panel"><header class="panel-head"><span class="idx">⇪</span><h2>ПУБЛИКУВАЙ ОТ PRODUCT RESEARCH</h2></header><div id="st-publish"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">SKU</span><h2 id="st-prod-title">ПРОДУКТИ В МАГАЗИНА</h2></header><div class="tbl-wrap" id="st-products"></div></section>
        </div>
      </div>`;
    $$("#st-mode button", el).forEach((b) =>
      b.addEventListener("click", () => {
        this.mode = b.dataset.m;
        $$("#st-mode button", el).forEach((x) => x.classList.toggle("on", x === b));
        $$("#st-form [data-m]", el).forEach((f) => (f.hidden = f.dataset.m !== this.mode));
      }),
    );
    $("#st-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { domain: $("#st-domain", el).value, mode: this.mode, clientId: $("#st-cid", el).value, clientSecret: $("#st-csec", el).value, token: $("#st-token", el).value };
      const s = await withBusy(e.submitter, () => api("/commerce/stores", { method: "POST", body }));
      toast(`Свързан: ${s.name}`, "ok");
      e.target.reset();
      this.selected = s.id;
      this.load(el);
    });
    $("#st-list", el).addEventListener("click", async (e) => {
      const id = e.target.closest("[data-store]")?.dataset.store;
      if (!id) return;
      if (e.target.matches("[data-act=sync]")) {
        const r = await withBusy(e.target, () => api(`/commerce/stores/${id}/sync`, { method: "POST" }));
        toast(`Синхронизирано: ${r.products} продукта, ${r.orders} поръчки`, "ok");
      } else if (e.target.matches("[data-act=del]")) {
        if (!confirm("Да изключа ли магазина от NEXORA? (В Shopify нищо не се трие.)")) return;
        await api(`/commerce/stores/${id}`, { method: "DELETE" });
        if (this.selected === id) this.selected = null;
      } else this.selected = id;
      this.load(el);
    });
    $("#st-publish", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-pub]");
      if (!b) return;
      const storeId = $("#st-pub-store", el).value;
      const p = store.products.find((x) => x.id === b.dataset.pub);
      const st = this.data.stores.find((s) => s.id === storeId);
      if (!confirm(`${p.shopify?.productId ? "Обновяване" : "Създаване"} на „${p.copy?.title || p.name}“ в ${st.name} като ЧЕРНОВА на цена ${p.sellPrice} ${st.currency || ""}?${p.copy ? "" : "\n\nНяма AI текстове — описанието ще е само бележките. Генерирай ги първо в AI Marketing."}`)) return;
      const r = await withBusy(b, () => api(`/commerce/products/${p.id}/publish`, { method: "POST", body: { storeId } }));
      toast("Готово — чернова в Shopify.", "ok");
      window.open(r.adminUrl, "_blank", "noopener");
    });
    this.load(el);
  },
  async load(el) {
    this.data = await api("/commerce/stores");
    const d = this.data;
    $("#st-help", el).innerHTML = `
      <b>Dev Dashboard app (нов начин):</b> dev.shopify.com → Apps → Create app → в Configuration задай Admin API scopes:<br><code>${d.scopes.join(", ")}</code><br>→ Release → Install на своя магазин → копирай <b>Client ID</b> и <b>Client secret</b>. Работи, когато приложението и магазинът са в една организация; NEXORA сама подновява токена на 24 ч.<br><br>
      <b>Admin API токен (стар custom app):</b> Shopify admin → Settings → Apps → Develop apps → твоето приложение → API credentials → <code>shpat_…</code>.<br><br>
      За изпращане към доставчик е нужен и достъп до <b>адреси на клиенти</b> (protected customer data) в настройките на приложението. API версия: <code>${esc(d.apiVersion)}</code>.`;
    this.selected ||= d.stores[0]?.id ?? null;
    $("#st-list", el).innerHTML = d.stores.length
      ? d.stores.map((s) => `<div class="item" data-store="${s.id}" style="cursor:pointer;${s.id === this.selected ? "border-color:var(--lc)" : ""}"><div class="head"><b>${esc(s.name)}</b><span class="tag ${s.status === "ok" ? "ok" : "err"}">${s.status === "ok" ? "свързан" : "грешка"}</span></div>
          <div class="sub">${esc(s.domain)} · ${s.currency || ""} · ${s.products} продукта · ${s.orders} поръчки (90 д.) · ${s.auth === "client" ? "Dev Dashboard" : "токен"} · синхр. ${s.lastSync ? fmt.dt(s.lastSync) : "—"}</div>
          ${s.error ? `<div class="sub neg">${esc(s.error)}</div>` : ""}
          ${s.missingScopes?.length ? `<div class="sub neg"><b>Липсват права в Shopify</b> <code>${esc(s.missingScopes.join(", "))}</code></div>` : ""}
          <div class="row-flex" style="margin-top:6px;justify-content:flex-end"><button class="chip" data-act="sync" style="flex:none">↻ СИНХРОНИЗИРАЙ</button><button class="chip" data-act="del" style="flex:none">✕</button></div></div>`).join("")
      : `<section class="panel"><div class="empty-big"><b>НЯМА МАГАЗИНИ</b>Свържи първия магазин отляво.</div></section>`;
    this.renderPublish(el);
    if (this.selected) {
      const prods = await api(`/commerce/stores/${this.selected}/products`);
      const s = d.stores.find((x) => x.id === this.selected);
      $("#st-prod-title", el).textContent = `ПРОДУКТИ В ${s?.name?.toUpperCase() ?? ""}`;
      $("#st-products", el).innerHTML = prods.length
        ? `<table class="tbl"><thead><tr><th></th><th>Продукт</th><th>Статус</th><th class="num">Цена</th><th class="num">Наличност</th><th>Research</th></tr></thead><tbody>${prods.map((p) => {
            const linked = store.products.find((r) => r.shopify?.productId === p.id);
            return `<tr><td>${p.image ? `<img src="${esc(p.image)}" style="width:32px;height:32px;object-fit:cover" loading="lazy"/>` : ""}</td><td>${esc(p.title)}</td><td><span class="tag ${p.status === "ACTIVE" ? "ok" : "test"}">${esc(p.status)}</span></td><td class="num">${p.variants[0]?.price ?? "—"}</td><td class="num">${p.inventory ?? "—"}</td><td class="muted">${linked ? `⛓ ${esc(linked.name)} · score ${linked.score}` : "—"}</td></tr>`;
          }).join("")}</tbody></table>`
        : `<div class="note">Няма продукти (или магазинът още се синхронизира).</div>`;
    } else $("#st-products", el).innerHTML = "";
  },
  renderPublish(el) {
    const d = this.data;
    if (!d) return;
    $("#st-publish", el).innerHTML = !d.stores.length
      ? `<div class="note">Първо свържи магазин.</div>`
      : !store.products.length
        ? `<div class="note">Няма продукти в Research.</div>`
        : `<div class="row-flex" style="margin-bottom:8px"><span class="note" style="flex:none">Към магазин:</span><select id="st-pub-store">${d.stores.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></div>
          <table class="tbl"><tbody>${[...store.products].sort((a, b) => b.score - a.score).map((p) => `<tr><td><b>${esc(p.name)}</b> <span class="note">· ${p.score}/100 · ${fmt.eur(p.sellPrice)}</span></td>
            <td class="muted">${p.copy ? "✦ текстове" : "без текстове"} · ${p.supplier ? "⛓ доставчик" : "без доставчик"}</td>
            <td>${p.shopify ? `<a href="${esc(p.shopify.adminUrl)}" target="_blank" rel="noopener" class="tag ok">в Shopify</a>` : ""}</td>
            <td style="text-align:right"><button class="chip" data-pub="${p.id}">${p.shopify ? "↻ ОБНОВИ" : "⇪ ПУБЛИКУВАЙ"}</button></td></tr>`).join("")}</tbody></table>`;
  },
  refresh(el) {
    if (this.data) this.load(el);
  },
};

// ═══════════════════ ORDERS ═══════════════════════

const FIN = { PAID: "платена", PENDING: "чака плащане", REFUNDED: "върната", PARTIALLY_REFUNDED: "частично върната", AUTHORIZED: "авторизирана", VOIDED: "анулирана" };
const FUL = { UNFULFILLED: "неизпълнена", FULFILLED: "изпълнена", PARTIALLY_FULFILLED: "частично", IN_PROGRESS: "в процес", ON_HOLD: "задържана", SCHEDULED: "планирана" };

const orders = {
  list: [],
  filter: "open",
  detail: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Поръчки</h1><p>Поръчките от Shopify. За всяка поръчка: изпращане към CJ (създава се <b>неплатена</b> поръчка, плащаш я в CJ), проверка на статуса и качване на tracking в Shopify. Нищо не се изпраща без твое потвърждение.</p></div></div>
      <div class="kpis" id="or-kpis"></div>
      <div class="tabs" id="or-tabs"><button data-f="open" class="on">ЗА ИЗПЪЛНЕНИЕ</button><button data-f="supplier">ПРИ ДОСТАВЧИК</button><button data-f="done">ИЗПЪЛНЕНИ</button><button data-f="all">ВСИЧКИ</button></div>
      <div id="or-detail"></div>
      <section class="panel"><div class="tbl-wrap" style="max-height:none" id="or-table"></div></section>`;
    $$("#or-tabs button", el).forEach((b) =>
      b.addEventListener("click", () => {
        this.filter = b.dataset.f;
        $$("#or-tabs button", el).forEach((x) => x.classList.toggle("on", x === b));
        this.render(el);
      }),
    );
    $("#or-table", el).addEventListener("click", (e) => this.onAction(el, e));
    $("#or-detail", el).addEventListener("click", (e) => this.onAction(el, e));
    this.load(el);
  },
  async load(el) {
    this.list = await api("/commerce/orders");
    this.render(el);
  },
  refresh(el) {
    this.load(el);
  },
  render(el) {
    const L = this.list.filter((o) => !o.cancelled);
    const open = L.filter((o) => /UNFULFILLED|PARTIALLY/.test(o.fulfillment || "") && !o.supplier?.orderId);
    const atSupplier = L.filter((o) => o.supplier?.orderId && !/^FULFILLED$/.test(o.fulfillment || ""));
    const done = L.filter((o) => o.fulfillment === "FULFILLED");
    const cur = L[0]?.currency || "EUR";
    $("#or-kpis", el).innerHTML = `
      <div class="kpi"><span>Поръчки (90 д.)</span><b>${L.length}</b><small>${money(L.reduce((s, o) => s + o.total, 0), cur)} оборот</small></div>
      <div class="kpi"><span>За изпълнение</span><b class="${open.length ? "warnc" : ""}">${open.length}</b><small>още не са пратени на доставчик</small></div>
      <div class="kpi"><span>При доставчик</span><b>${atSupplier.length}</b><small>${atSupplier.filter((o) => o.supplier?.trackNumber && !o.supplier?.trackingPushed).length} с tracking за качване</small></div>
      <div class="kpi"><span>Изпълнени</span><b class="pos">${done.length}</b></div>`;
    const rows = { open, supplier: atSupplier, done, all: this.list }[this.filter];
    $("#or-table", el).innerHTML = rows.length
      ? `<table class="tbl"><thead><tr><th>Поръчка</th><th>Дата</th><th>Магазин</th><th>Артикули</th><th class="num">Сума</th><th>Плащане</th><th>Изпълнение</th><th>Доставчик</th><th></th></tr></thead><tbody>
        ${rows.map((o) => {
          const s = o.supplier;
          const action = o.cancelled ? "" : !s?.orderId && /UNFULFILLED|PARTIALLY/.test(o.fulfillment || "") ? `<button class="chip" data-act="preview">📦 КЪМ CJ</button>`
            : s?.orderId ? `<button class="chip" data-act="status">↻ СТАТУС</button>${s.trackNumber && !s.trackingPushed && o.fulfillment !== "FULFILLED" ? ` <button class="chip" data-act="track">🚚 КАЧИ TRACKING</button>` : ""}` : "";
          return `<tr data-store="${o.storeId}" data-order="${esc(o.id)}"><td><b>${esc(o.name)}</b></td><td class="muted">${fmt.dt(Date.parse(o.createdAt))}</td><td class="muted">${esc(o.storeName)}</td>
            <td>${o.items.map((i) => `${i.quantity}× ${esc(i.title)}`).join("<br>")}</td><td class="num">${money(o.total, o.currency)}</td>
            <td><span class="tag ${o.financial === "PAID" ? "ok" : "warn"}">${FIN[o.financial] || esc(o.financial)}</span></td>
            <td><span class="tag ${o.fulfillment === "FULFILLED" ? "ok" : o.cancelled ? "err" : "test"}">${o.cancelled ? "отказана" : FUL[o.fulfillment] || esc(o.fulfillment)}</span>${o.tracking[0] ? `<div class="note">${esc(o.tracking[0].number)}</div>` : ""}</td>
            <td class="muted">${s?.orderId ? `CJ ${esc(s.orderId)}<br>${esc(s.status || "")}${s.trackNumber ? ` · <a href="${esc(s.trackUrl)}" target="_blank" rel="noopener" style="color:var(--lc)">${esc(s.trackNumber)}</a>` : ""}` : "—"}</td>
            <td style="white-space:nowrap">${action}</td></tr>`;
        }).join("")}</tbody></table>`
      : `<div class="empty-big"><b>НЯМА ПОРЪЧКИ ТУК</b>${this.list.length ? "Смени филтъра." : "Свържи Shopify магазин в My Stores."}</div>`;
  },
  async onAction(el, e) {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const row = btn.closest("[data-order]");
    const storeId = row?.dataset.store ?? this.detail?.storeId;
    const orderId = row?.dataset.order ?? this.detail?.orderId;
    const path = `/commerce/orders/${storeId}/${encodeURIComponent(orderId)}`;
    const act = btn.dataset.act;
    if (act === "preview") {
      const pv = await withBusy(btn, () => api(`${path}/fulfil-preview`));
      this.detail = { storeId, orderId, pv };
      $("#or-detail", el).innerHTML = `<section class="panel" style="margin-bottom:14px;border-color:var(--lc)"><header class="panel-head"><span class="idx">CJ</span><h2>ИЗПРАЩАНЕ НА ${esc(pv.order.name)} КЪМ CJ</h2><button class="chip" data-act="close">✕</button></header>
        <table class="tbl"><tbody>${pv.lines.map((l) => `<tr><td>${l.quantity}× ${esc(l.title)}</td><td>${l.vid ? `<span class="pos">⛓ ${esc(l.supplierName)}</span>` : `<span class="neg">няма свързан доставчик — свържи го в Suppliers</span>`}</td><td class="num">${l.cost != null ? `$${(l.cost * l.quantity).toFixed(2)}` : "—"}</td><td class="muted">${esc(l.logistic || "")}</td></tr>`).join("")}</tbody></table>
        <p class="note">Очаквана себестойност ≈ <b>$${pv.estCost}</b> (продукт + доставка) срещу ${money(pv.order.total, pv.order.currency)} платени от клиента. NEXORA ще вземе адреса от Shopify и ще създаде <b>неплатена</b> поръчка в CJ — плащаш я в CJ dashboard.</p>
        ${pv.ready ? `<div class="row-flex"><input id="or-confirm" placeholder="напиши ${esc(pv.order.name)} за потвърждение" /><button class="btn primary" data-act="fulfil">СЪЗДАЙ CJ ПОРЪЧКА</button></div>` : ""}</section>`;
    } else if (act === "close") {
      this.detail = null;
      $("#or-detail", el).innerHTML = "";
    } else if (act === "fulfil") {
      const r = await withBusy(btn, () => api(`${path}/fulfil`, { method: "POST", body: { confirm: $("#or-confirm", el).value.trim() } }));
      toast(`CJ поръчка ${r.orderId ?? ""} е създадена (неплатена).`, "ok");
      this.detail = null;
      $("#or-detail", el).innerHTML = "";
      this.load(el);
    } else if (act === "status") {
      const r = await withBusy(btn, () => api(`${path}/supplier-status`, { method: "POST" }));
      toast(`CJ: ${r.supplier.status || "?"}${r.supplier.trackNumber ? ` · tracking ${r.supplier.trackNumber}` : " · още няма tracking"}`, "info");
      this.load(el);
    } else if (act === "track") {
      const o = this.list.find((x) => x.id === orderId);
      if (!confirm(`Качване на tracking ${o.supplier.trackNumber} в Shopify за ${o.name}?\n\nПоръчката ще стане „изпълнена“ и Shopify ще изпрати имейл на клиента с номера.`)) return;
      await withBusy(btn, () => api(`${path}/tracking`, { method: "POST", body: {} }));
      toast("Tracking е качен — клиентът е уведомен.", "ok");
      this.load(el);
    }
  },
};

// ═══════════════════ COMPETITORS & TRENDS ═══════════════════════

const KIND = { new: ["＋", "нов продукт", "pos"], price: ["€", "промяна в цена", "warnc"], removed: ["−", "премахнат", "neg"], soldout: ["∅", "изчерпан", "neg"], restock: ["↺", "отново в наличност", "pos"] };

const competitors = {
  data: null,
  trends: null,
  catalog: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Конкуренти</h1><p>Следене на конкурентни Shopify магазини по публичния им каталог: нови продукти, промени в цени, изчерпани артикули. Повтарящи се нови продукти при няколко конкурента = сигнал за тренд.</p></div></div>
      <div class="grid g-side">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">+</span><h2>ДОБАВИ КОНКУРЕНТ</h2></header>
            <form id="cp-form" class="form-grid"><div class="field full"><label>Адрес на магазина</label><input id="cp-url" placeholder="https://конкурент.com" /></div>
              <div class="field full"><label>Име (по желание)</label><input id="cp-name" /></div><button class="btn primary full">ДОБАВИ И СКАНИРАЙ</button></form>
            <div class="row-flex" style="margin-top:10px"><span class="note" style="flex:none">Проверка на всеки</span><select id="cp-int" style="max-width:90px">${[3, 6, 12, 24].map((h) => `<option value="${h}">${h} ч.</option>`).join("")}</select></div>
            <p class="note">Работи с Shopify магазини (повечето dropshipping магазини). Проверките са редки и бавни нарочно, за да не натоварват сайтовете. От всеки магазин се четат до 1000 продукта; при по-големите премахнатите не се отчитат.</p></section>
          <div id="cp-list" class="list"></div>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">TR</span><h2>ТРЕНДОВЕ</h2>
            <select id="cp-days" style="max-width:100px"><option value="14">14 дни</option><option value="30" selected>30 дни</option><option value="60">60 дни</option></select><button class="chip" id="cp-ai">✦ AI АНАЛИЗ</button></header>
            <div id="cp-ai-out"></div><div id="cp-trends"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">EV</span><h2>ПРОМЕНИ</h2></header><div id="cp-events" class="list" style="max-height:420px;overflow:auto"></div></section>
          <section class="panel" id="cp-cat-panel" hidden><header class="panel-head"><span class="idx">CAT</span><h2 id="cp-cat-title">КАТАЛОГ</h2><button class="chip" id="cp-cat-close">✕</button></header><div class="tbl-wrap" id="cp-cat"></div></section>
        </div>
      </div>`;
    $("#cp-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const s = await withBusy(e.submitter, () => api("/commerce/competitors", { method: "POST", body: { url: $("#cp-url", el).value, name: $("#cp-name", el).value } }));
      toast(`${s.name} се следи.`, "ok");
      e.target.reset();
      this.load(el);
    });
    $("#cp-int", el).addEventListener("change", (e) => api("/commerce/competitors/settings", { method: "PUT", body: { intervalHours: Number(e.target.value) } }));
    $("#cp-days", el).addEventListener("change", () => this.loadTrends(el));
    $("#cp-cat-close", el).addEventListener("click", () => ($("#cp-cat-panel", el).hidden = true));
    $("#cp-ai", el).addEventListener("click", async (e) => {
      const r = await withBusy(e.currentTarget, () => api("/commerce/trends/analyze", { method: "POST", body: { days: Number($("#cp-days", el).value) } }));
      $("#cp-ai-out", el).innerHTML = `<p style="line-height:1.55">${esc(r.summary)}</p><div class="list">${r.opportunities.map((o) => `<div class="item"><div class="head"><b>${esc(o.product)}</b><button class="chip" data-research="${esc(o.product)}">→ RESEARCH</button></div><div class="sub">${esc(o.why)}</div><div class="sub">✦ ${esc(o.angle)}</div><div class="sub neg">⚠ ${esc(o.risk)}</div></div>`).join("")}</div>${r.avoid.length ? `<ul class="flags">${r.avoid.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}`;
    });
    el.addEventListener("click", async (e) => {
      const rs = e.target.closest("[data-research]");
      if (rs) {
        commerceNav.researchPrefill = { name: rs.dataset.research, sellPrice: Number(rs.dataset.price) || undefined };
        location.hash = "#/research";
        return;
      }
      const item = e.target.closest("[data-comp]");
      if (!item) return;
      const id = item.dataset.comp;
      if (e.target.matches("[data-act=check]")) {
        const r = await withBusy(e.target, () => api(`/commerce/competitors/${id}/check`, { method: "POST" }));
        toast(`${r.products} продукта · +${r.changes.added} нови · ${r.changes.price} цени`, "ok");
      } else if (e.target.matches("[data-act=del]")) {
        if (!confirm("Да спра ли следенето?")) return;
        await api(`/commerce/competitors/${id}`, { method: "DELETE" });
      } else if (e.target.matches("[data-act=cat]")) {
        const cat = await api(`/commerce/competitors/${id}/catalog`);
        const s = this.data.stores.find((x) => x.id === id);
        $("#cp-cat-panel", el).hidden = false;
        $("#cp-cat-title", el).textContent = `КАТАЛОГ · ${s.name.toUpperCase()} · ${cat.length}`;
        $("#cp-cat", el).innerHTML = `<table class="tbl"><thead><tr><th></th><th>Продукт</th><th class="num">Цена</th><th class="num">Стара</th><th>Наличен</th><th>Пуснат</th><th></th></tr></thead><tbody>${[...cat].sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0)).map((p) => `<tr><td>${p.image ? `<img src="${esc(p.image)}" style="width:30px;height:30px;object-fit:cover" loading="lazy"/>` : ""}</td><td><a href="${esc(s.url)}/products/${esc(p.handle)}" target="_blank" rel="noopener" style="color:var(--text)">${esc(p.title)}</a>${(p.priceHistory?.length ?? 0) > 1 ? ` <span class="note">(${p.priceHistory.length - 1} промени)</span>` : ""}</td><td class="num">${p.price ?? "—"}</td><td class="num muted">${p.compareAt ?? ""}</td><td>${p.available ? "✓" : '<span class="neg">✕</span>'}</td><td class="muted">${p.publishedAt ? fmt.date(Date.parse(p.publishedAt)) : ""}</td><td><button class="chip" data-research="${esc(p.title)}" data-price="${p.price ?? ""}">→ R</button></td></tr>`).join("")}</tbody></table>`;
        return;
      }
      this.load(el);
    });
    this.load(el);
  },
  async load(el) {
    this.data = await api("/commerce/competitors");
    const d = this.data;
    $("#cp-int", el).value = String(d.settings.intervalHours);
    $("#cp-list", el).innerHTML = d.stores.length
      ? d.stores.map((s) => `<div class="item" data-comp="${s.id}"><div class="head"><b>${esc(s.name)}</b><span class="tag ${s.status === "ok" ? "ok" : "err"}">${s.products}${s.partial ? "+" : ""} продукта</span></div>
          <div class="sub">${esc(s.url)} · проверен ${s.lastCheck ? fmt.dt(s.lastCheck) : "—"}${s.lastChanges ? ` · +${s.lastChanges.added} / ${s.lastChanges.price} цени` : ""}</div>${s.error ? `<div class="sub neg">${esc(s.error)}</div>` : ""}
          <div class="row-flex" style="margin-top:6px;justify-content:flex-end"><button class="chip" data-act="cat" style="flex:none">КАТАЛОГ</button><button class="chip" data-act="check" style="flex:none">↻ ПРОВЕРИ</button><button class="chip" data-act="del" style="flex:none">✕</button></div></div>`).join("")
      : `<section class="panel"><div class="empty-big"><b>НЯМА КОНКУРЕНТИ</b>Добави 3-5 магазина от твоята ниша.</div></section>`;
    $("#cp-events", el).innerHTML = d.events.length
      ? d.events.slice(0, 80).map((e) => {
          const [icon, label, cls] = KIND[e.kind] || ["•", e.kind, ""];
          return `<div class="item"><div class="head"><b class="${cls}">${icon} ${esc(e.title)}</b><span class="note">${fmt.dt(e.ts)}</span></div><div class="sub">${esc(e.store)} · ${label}${e.kind === "price" ? ` · ${e.from} → <b>${e.to}</b> (${e.pct > 0 ? "+" : ""}${e.pct}%)` : e.price ? ` · ${e.price}` : ""}${e.url ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener" style="color:var(--lc)">виж</a>` : ""}</div></div>`;
        }).join("")
      : `<div class="note">Промените се появяват след втората проверка на магазин.</div>`;
    this.loadTrends(el);
  },
  async loadTrends(el) {
    const t = await api(`/commerce/trends?days=${$("#cp-days", el).value}`);
    $("#cp-trends", el).innerHTML = !t.stores
      ? `<div class="note">Добави конкуренти, за да се появят сигнали.</div>`
      : `<div class="lbl" style="margin:6px 0">СИГНАЛИ (повтарящи се при няколко магазина)</div>
        ${t.signals.length ? `<div class="hbars">${t.signals.slice(0, 10).map((s) => `<div class="hbar"><span class="name"><b>${esc(s.term)}</b> <span class="note">· ${s.stores.length} магазина · ${s.count} продукта · ср. ${s.avgPrice}</span></span><b>${s.stores.length}</b><div class="bar"><i style="width:${Math.min(100, (s.stores.length / Math.max(2, t.stores)) * 100)}%;background:linear-gradient(90deg,var(--s2),var(--lc))"></i></div></div>`).join("")}</div>` : `<div class="note">Още няма повтарящи се продукти.</div>`}
        <div class="lbl" style="margin:12px 0 6px">НОВИ ПРОДУКТИ ПРИ КОНКУРЕНТИТЕ</div>
        <div class="list" style="max-height:260px;overflow:auto">${t.recentLaunches.slice(0, 15).map((p) => `<div class="item"><div class="head"><b>${esc(p.title)}</b><button class="chip" data-research="${esc(p.title)}" data-price="${p.price ?? ""}">→ RESEARCH</button></div><div class="sub">${esc(p.store)} · ${p.price ?? "—"} · ${fmt.date(p.launchedAt)}</div></div>`).join("") || `<div class="note">Няма нови продукти за периода.</div>`}</div>`;
  },
  refresh(el) {
    if (this.data) this.load(el);
  },
};

// ═══════════════════ COMMERCE ANALYTICS (real profit) ═══════════════════════

const PLATFORMS = { meta: "Meta (FB/IG)", tiktok: "TikTok", google: "Google", pinterest: "Pinterest", snapchat: "Snapchat", other: "Друго" };

const analytics = {
  days: 30,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Печалба</h1><p>Реална печалба от Shopify поръчките: оборот без ДДС и върнати суми − себестойност (от свързания доставчик) − такси за плащане − реклама.</p></div>
        <div class="actions"><select id="an-days" style="max-width:110px"><option value="7">7 дни</option><option value="30" selected>30 дни</option><option value="90">90 дни</option></select></div></div>
      <div id="an-warn"></div>
      <div class="kpis" id="an-kpis"></div>
      <div class="grid g-side-r">
        <section class="panel"><header class="panel-head"><span class="idx">D</span><h2>ОБОРОТ И ПЕЧАЛБА ПО ДНИ</h2><div class="legend"><span><i style="background:var(--s1)"></i>оборот</span><span><i style="background:var(--ok)"></i>печалба</span><span><i style="background:var(--err)"></i>реклама</span></div></header><canvas id="an-chart" class="chart chart-h260"></canvas></section>
        <section class="panel"><header class="panel-head"><span class="idx">AD</span><h2>РЕКЛАМЕН РАЗХОД</h2></header>
          <form id="an-ad" class="form-grid"><div class="field"><label>Дата</label><input type="date" id="an-date" /></div><div class="field"><label>Платформа</label><select id="an-plat">${Object.entries(PLATFORMS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
            <div class="field"><label>Сума</label><input type="number" step="0.01" min="0" id="an-amount" /></div><div class="field"><label>Продукт</label><select id="an-prod"><option value="">— общо —</option></select></div><button class="btn primary small full">+ ДОБАВИ</button></form>
          <div id="an-adlist" class="list" style="margin-top:8px;max-height:200px;overflow:auto"></div>
          <div class="row-flex" style="margin-top:10px"><span class="note" style="flex:none">Такса плащане</span><input id="an-fpct" type="number" step="0.1" style="max-width:70px" />%<span class="note" style="flex:none">+</span><input id="an-ffix" type="number" step="0.01" style="max-width:70px" /><button class="chip" id="an-fsave" style="flex:none">ЗАПАЗИ</button></div>
        </section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">P</span><h2>ПО ПРОДУКТИ</h2></header><div class="tbl-wrap" id="an-products"></div></section>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">R</span><h2>PRODUCT RESEARCH ПОРТФОЛИО</h2></header><div id="an-portfolio"></div></section>`;
    $("#an-date", el).value = new Date().toLocaleDateString("sv-SE"); // local date, not UTC
    $("#an-days", el).addEventListener("change", (e) => { this.days = Number(e.target.value); this.load(el); });
    $("#an-ad", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      await withBusy(e.submitter, () => api("/commerce/adspend", { method: "POST", body: { date: $("#an-date", el).value, platform: $("#an-plat", el).value, amount: Number($("#an-amount", el).value), productId: $("#an-prod", el).value || null } }));
      $("#an-amount", el).value = "";
      this.load(el);
    });
    $("#an-adlist", el).addEventListener("click", async (e) => {
      const id = e.target.closest("[data-ad]")?.dataset.ad;
      if (id && confirm("Изтриване на записа?")) { await api(`/commerce/adspend/${id}`, { method: "DELETE" }); this.load(el); }
    });
    $("#an-fsave", el).addEventListener("click", async () => {
      await api("/commerce/analytics/settings", { method: "PUT", body: { paymentFeePct: Number($("#an-fpct", el).value), paymentFeeFixed: Number($("#an-ffix", el).value) } });
      toast("Таксите са запазени.", "ok");
      this.load(el);
    });
    this.load(el);
  },
  async load(el) {
    const { report: r, adSpend, settings } = await api(`/commerce/analytics?days=${this.days}`);
    const cur = r.currency === "MIXED" ? "EUR" : r.currency;
    const m = (n) => money(n, cur);
    $("#an-fpct", el).value = settings.paymentFeePct;
    $("#an-ffix", el).value = settings.paymentFeeFixed;
    $("#an-prod", el).innerHTML = `<option value="">— общо —</option>` + store.products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    $("#an-warn", el).innerHTML = [
      r.currency === "MIXED" ? `<div class="dc-warning">Магазините са в различни валути — сумите са събрани без конвертиране.</div>` : "",
      r.unknownCostLines ? `<div class="dc-warning">${r.unknownCostLines} реда от поръчки нямат себестойност — свържи продуктите с доставчик (Suppliers) и с Shopify (My Stores), иначе печалбата е надценена.</div>` : "",
      !r.orders ? `<div class="dc-warning" style="border-color:var(--lc)">Няма поръчки за периода${store.products.length ? "" : ""}. Свържи магазин в My Stores.</div>` : "",
    ].join("");
    $("#an-kpis", el).innerHTML = `
      <div class="kpi"><span>Оборот (нето)</span><b>${m(r.revenue)}</b><small>${r.orders} поръчки · AOV ${m(r.aov)}</small></div>
      <div class="kpi"><span>Себестойност</span><b>${m(r.cogs)}</b><small>${r.units} бройки</small></div>
      <div class="kpi"><span>Такси</span><b>${m(r.fees)}</b><small>плащания</small></div>
      <div class="kpi"><span>Реклама</span><b>${m(r.adSpend)}</b><small>ROAS ${r.roas ?? "—"} · break-even ${r.breakEvenRoas ?? "—"}</small></div>
      <div class="kpi"><span>Нетна печалба</span><b class="${fmt.cls(r.profit)}">${m(r.profit)}</b><small>марж ${fmt.pct(r.marginPct)}</small></div>
      <div class="kpi"><span>За изпълнение</span><b class="${r.unfulfilled ? "warnc" : ""}">${r.unfulfilled}</b><small><a href="#/orders" style="color:var(--lc)">към Orders →</a></small></div>`;
    lineChart($("#an-chart", el), [
      { points: r.daily.map((d, i) => ({ x: i, y: d.revenue })), color: "var(--s1)", fill: true },
      { points: r.daily.map((d, i) => ({ x: i, y: d.profit })), color: "var(--ok)" },
      { points: r.daily.map((d, i) => ({ x: i, y: d.ads })), color: "var(--err)", width: 1.2 },
    ], { baseline: 0 });
    $("#an-adlist", el).innerHTML = adSpend.length
      ? adSpend.slice(0, 40).map((a) => `<div class="item" data-ad="${a.id}" style="padding:5px 9px"><div class="head"><span>${a.date} · ${PLATFORMS[a.platform]}${a.productId ? ` · ${esc(store.products.find((p) => p.id === a.productId)?.name || "")}` : ""}</span><b>${m(a.amount)} <button class="chip" style="padding:0 5px">✕</button></b></div></div>`).join("")
      : `<div class="note">Въвеждай дневния разход от рекламните платформи — така се вижда реалният ROAS.</div>`;
    $("#an-products", el).innerHTML = r.products.length
      ? `<table class="tbl"><thead><tr><th>Продукт</th><th class="num">Бройки</th><th class="num">Оборот</th><th class="num">Себестойност</th><th class="num">Брутна печалба</th></tr></thead><tbody>${r.products.map((p) => `<tr><td>${esc(p.name)}${p.costKnown ? "" : ' <span class="tag warn">без себестойност</span>'}</td><td class="num">${p.units}</td><td class="num">${m(p.revenue)}</td><td class="num">${m(p.cogs)}</td><td class="num ${fmt.cls(p.gross)}">${m(p.gross)}</td></tr>`).join("")}</tbody></table>`
      : `<div class="note">Няма продажби за периода.</div>`;
    const items = store.products;
    const active = items.filter((p) => p.status === "testing" || p.status === "winner");
    $("#an-portfolio", el).innerHTML = `<div class="econ" style="margin-top:0"><div><span>Продукти</span><b>${items.length}</b></div><div><span>Среден score</span><b>${items.length ? Math.round(items.reduce((s, p) => s + p.score, 0) / items.length) : "—"}</b></div><div><span>В тест / победители</span><b>${active.length}</b></div><div><span>Със доставчик</span><b>${items.filter((p) => p.supplier).length}</b></div></div>`;
  },
  refresh(el) {
    this.load(el);
  },
};

// ═══════════════════ SUPPORT AI ═══════════════════════

export const commerceOps = { suppliers, stores, orders, competitors, "commerce-analytics": analytics };
