// Phase 3 screens: Product Pipeline & Hunter, pricing rules, fulfillment (supplier reconciliation, tracking, webhooks),
// support inbox and returns.
import { $, $$, esc, fmt, api, withBusy, toast, copyText } from "../ui.js";

const EV_NAME = { supplierCost: "доставна цена", shippingDays: "доставка (дни)", demand: "търсене", competition: "конкуренция", wowFactor: "рекламен потенциал", supplierRating: "рейтинг на доставчика", returnRatePct: "връщания %", adCostPerSale: "реклама на продажба" };
const EV_LABEL = { measured: "измерени", estimated: "оценки", assumption: "допускания", unknown: "неизвестни" };
const STAGE = {
  research: ["Проучване", ""],
  candidate: ["Кандидат", "test"],
  listed: ["Чернова в Shopify", "research"],
  testing: ["Тест", "warn"],
  winner: ["Winner", "ok"],
  dropped: ["Спрян", "err"],
};
const money = (n, cur = "EUR") => fmt.money(n, cur);
const SAFE = `<div class="disclaimer">NEXORA създава продукти в Shopify само като ЧЕРНОВИ — пускането в продажба е твое решение. Сваля продукт от продажба само при липса при доставчика. Цени и възстановявания минават през Autopilot: лимити, бюджети и одобрения.</div>`;

async function waitJob(id, label) {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 800));
    const j = await api(`/commerce/jobs/${id}`).catch(() => null);
    if (j && ["done", "failed", "cancelled"].includes(j.status)) {
      if (j.status !== "done") toast(`${label}: ${j.last_error || j.status}`, "error");
      else if (j.result?.skipped) toast(`${label}: ${j.result.skipped}`, "info");
      else toast(`${label}: готово.`, "ok");
      return j;
    }
  }
}

// ═══════════════════ PIPELINE ═══════════════════════

const pipeline = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Product Pipeline</h1><p>Проучване → кандидат (валидиран доставчик) → чернова в Shopify → тест → winner. Product Hunter търси сам по ключови думи и по това, което пускат конкурентите.</p></div>
        <div class="actions"><button class="btn small" id="pl-hunt">⌖ ТЪРСИ СЕГА</button><button class="btn small" id="pl-run">⟳ ПРЕМИНИ ЕТАПИТЕ</button><button class="btn small" id="pl-inv">▣ НАЛИЧНОСТИ</button></div></div>
      ${SAFE}
      <div class="kpis" id="pl-kpis"></div>
      <div class="pipe-board" id="pl-board"></div>
      <div class="grid g3" style="margin-top:14px">
        <section class="panel span2"><header class="panel-head"><span class="idx">HNT</span><h2>PRODUCT HUNTER</h2><button class="chip" id="pl-save">ЗАПАЗИ</button></header>
          <div class="form-grid" id="pl-form"></div>
          <div id="pl-hunt-out" style="margin-top:10px"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>ПОСЛЕДНИ ПРОВЕРКИ</h2></header><div id="pl-last"></div></section>
      </div>`;
    $("#pl-hunt", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/commerce/pipeline/hunt", { method: "POST" }));
      toast("Product Hunter търси…", "info");
      await waitJob(jobId, "Product Hunter");
      this.refresh(el);
    });
    $("#pl-run", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/commerce/pipeline/run", { method: "POST" }));
      await waitJob(jobId, "Pipeline");
      this.refresh(el);
    });
    $("#pl-inv", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/commerce/pipeline/inventory", { method: "POST" }));
      await waitJob(jobId, "Наличности");
      this.refresh(el);
    });
    $("#pl-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value;
      const body = { keywords: v("#pf-kw"), country: v("#pf-country"), maxPerRun: +v("#pf-max"), maxShippingDays: +v("#pf-days"), minInventory: +v("#pf-inv"), maxCostDriftPct: +v("#pf-drift"), minScore: +v("#pf-score"), testDays: +v("#pf-test"), winnerMinOrders: +v("#pf-win"), storeId: v("#pf-store") || null, useTrends: $("#pf-trends", el).checked, autoCopy: $("#pf-copy", el).checked };
      this.state.settings = await withBusy(e.currentTarget, () => api("/commerce/pipeline/settings", { method: "PUT", body }));
      toast("Настройките са запазени.", "ok");
    });
    $("#pl-board", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const id = b.closest("[data-pid]").dataset.pid;
      if (b.dataset.act === "validate") {
        const r = await withBusy(b, () => api(`/commerce/products/${id}/validate-supplier`, { method: "POST" }));
        toast(r.ok ? "Доставчикът е валидиран." : `Проверката не мина: ${r.checks.filter((c) => c.ok === false).map((c) => c.name).join(", ")}`, r.ok ? "ok" : "error");
      } else if (b.dataset.act === "stage") {
        const to = b.dataset.to;
        if (to === "dropped" && !confirm("Да спра ли продукта? В Shopify нищо не се променя — свали го там, ако е активен.")) return;
        await withBusy(b, () => api(`/commerce/products/${id}/stage`, { method: "POST", body: { status: to } }));
      }
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api("/commerce/pipeline");
    this.render(el);
  },
  render(el) {
    const { products, stages, settings: S, hunter, lifecycle, inventory, stores } = this.state;
    const by = Object.fromEntries(stages.map((s) => [s, products.filter((p) => (p.status || "research") === s)]));
    $("#pl-kpis", el).innerHTML = `
      <div class="kpi"><span>В pipeline</span><b>${products.filter((p) => p.status !== "dropped").length}</b><small>${by.candidate.length} кандидата · ${by.listed.length} чернови</small></div>
      <div class="kpi"><span>В тест</span><b>${by.testing.length}</b><small>${S.testDays} дни · winner от ${S.winnerMinOrders} поръчки</small></div>
      <div class="kpi"><span>Winners</span><b class="pos">${by.winner.length}</b><small>${products.filter((p) => p.suggestion === "drop").length} предложени за спиране</small></div>
      <div class="kpi"><span>Сигнали от доставчик</span><b class="${products.some((p) => p.supplierAlert) ? "warnc" : ""}">${products.filter((p) => p.supplierAlert).length}</b><small>${inventory ? `проверка ${fmt.dt(inventory.at)}` : "още няма проверка"}</small></div>`;
    const card = (p) => {
      const chk = p.supplierCheck;
      const m = p.netMarginPct ?? p.profit?.marginPct;
      const next = { research: ["candidate"], candidate: ["research"], listed: ["testing"], testing: ["winner", "dropped"], winner: ["dropped"], dropped: ["research"] }[p.status || "research"] || [];
      return `<div class="pipe-card ${p.supplierAlert ? "alert" : ""} ${p.suggestion === "drop" ? "suggest-drop" : ""}" data-pid="${p.id}">
        <div class="head"><b>${esc(p.name)}</b><span class="tag ${p.verdict}">${p.score}</span></div>
        <div class="sub">${money(p.sellPrice)} · нетен марж ${fmt.pct(m)} ${p.supplier ? `· CJ ${p.supplier.cost}+${p.supplier.shipping}` : '· <span class="warnc">без доставчик</span>'}</div>
        ${p.source === "hunter" ? `<div class="sub">⌖ ${esc(p.hunter?.term || "hunter")}</div>` : ""}
        ${p.evidence ? `<div class="sub ev-line" title="${esc(Object.entries(p.evidence.metrics).map(([k, m]) => `${EV_NAME[k] || k}: ${m.value ?? "—"} · ${m.label} (${m.source})`).join("\n"))}"><span class="ev-conf ${p.evidence.confidence >= 60 ? "hi" : p.evidence.confidence >= 35 ? "mid" : "lo"}">данни ${p.evidence.confidence}%</span>${["measured", "estimated", "assumption", "unknown"].filter((s) => p.evidence.counts[s]).map((s) => `<span class="ev-${s}">${p.evidence.counts[s]} ${EV_LABEL[s]}</span>`).join("")}</div>` : ""}
        ${chk ? `<div class="sub ${chk.ok ? "pos" : "neg"}">${chk.ok ? "✓" : "✕"} доставчик ${fmt.dt(chk.at)}${chk.stock != null ? ` · ${chk.stock} бр.` : ""}</div>` : ""}
        ${p.supplierAlert ? `<div class="sub warnc">⚠ ${esc(p.supplierAlert.problems.join("; "))}</div>` : ""}
        ${p.stats?.sales ? `<div class="sub">${p.stats.sales.orders} поръчки · ${money(p.stats.sales.revenue)}</div>` : ""}
        ${p.suggestion === "drop" ? `<div class="sub warnc">предложение: спри теста</div>` : ""}
        <div class="row-flex" style="gap:4px;margin-top:6px;flex-wrap:wrap">
          ${p.supplier?.vid ? `<button class="chip" data-act="validate">✓ ПРОВЕРИ</button>` : ""}
          ${next.map((to) => `<button class="chip" data-act="stage" data-to="${to}">→ ${STAGE[to][0]}</button>`).join("")}
        </div></div>`;
    };
    $("#pl-board", el).innerHTML = stages.map((s) => `<div class="pipe-col"><div class="pipe-col-head"><span class="tag ${STAGE[s][1]}">${STAGE[s][0]}</span><b>${by[s].length}</b></div>${by[s].map(card).join("") || '<div class="note">—</div>'}</div>`).join("");

    if (!$("#pf-kw", el)) {
      $("#pl-form", el).innerHTML = `
        <div class="field full"><label>Ключови думи (запетая)</label><input id="pf-kw" placeholder="sunset lamp, posture corrector" /></div>
        <div class="field"><label>Държава за доставка</label><input id="pf-country" maxlength="2" /></div>
        <div class="field"><label>Макс. нови на търсене</label><input id="pf-max" type="number" min="1" max="20" /></div>
        <div class="field"><label>Макс. дни доставка</label><input id="pf-days" type="number" /></div>
        <div class="field"><label>Мин. наличност</label><input id="pf-inv" type="number" /></div>
        <div class="field"><label>Поскъпване за сигнал %</label><input id="pf-drift" type="number" /></div>
        <div class="field"><label>Мин. score за чернова</label><input id="pf-score" type="number" /></div>
        <div class="field"><label>Дни тест</label><input id="pf-test" type="number" /></div>
        <div class="field"><label>Поръчки за winner</label><input id="pf-win" type="number" /></div>
        <div class="field full"><label>Магазин за черновите</label><select id="pf-store"></select></div>
        <label class="switch full"><input type="checkbox" id="pf-trends" /><i></i>Търси и по трендовете от конкурентите</label>
        <label class="switch full"><input type="checkbox" id="pf-copy" /><i></i>AI пише продуктовата страница на кандидатите (AI бюджет)</label>`;
      $("#pf-kw", el).value = S.keywords.join(", ");
      $("#pf-country", el).value = S.country;
      $("#pf-max", el).value = S.maxPerRun;
      $("#pf-days", el).value = S.maxShippingDays;
      $("#pf-inv", el).value = S.minInventory;
      $("#pf-drift", el).value = S.maxCostDriftPct;
      $("#pf-score", el).value = S.minScore;
      $("#pf-test", el).value = S.testDays;
      $("#pf-win", el).value = S.winnerMinOrders;
      $("#pf-store", el).innerHTML = `<option value="">— първият свързан —</option>${stores.map((s) => `<option value="${s.id}" ${s.id === S.storeId ? "selected" : ""}>${esc(s.name)}</option>`).join("")}`;
      $("#pf-trends", el).checked = S.useTrends;
      $("#pf-copy", el).checked = S.autoCopy;
    }
    $("#pl-hunt-out", el).innerHTML = hunter
      ? `<div class="note">Последно търсене ${fmt.dt(hunter.at)} · ${hunter.terms.map(esc).join(", ")}</div>
         ${hunter.created.length ? `<div class="list">${hunter.created.map((c) => `<div class="item"><b>${esc(c.name)}</b> <span class="note">„${esc(c.term)}“ · ${money(c.price)}</span></div>`).join("")}</div>` : '<p class="note">Нищо ново този път.</p>'}
         ${hunter.rejected.length ? `<details><summary class="note">отхвърлени (${hunter.rejected.length})</summary><div class="list">${hunter.rejected.map((r) => `<div class="sub">${esc(r.name || r.term)} — ${esc(r.reason)}</div>`).join("")}</div></details>` : ""}`
      : `<p class="note">Още няма търсене. Нужен е свързан CJ акаунт (Доставчици) и ключови думи или конкуренти.</p>`;
    $("#pl-last", el).innerHTML = `
      <div class="item"><b>Етапи</b><div class="sub">${lifecycle ? `${fmt.dt(lifecycle.at)} · валидирани ${lifecycle.validated} · чернови ${lifecycle.drafts.length} · тест ${lifecycle.testing} · winners ${lifecycle.winners}` : "—"}</div></div>
      <div class="item"><b>Наличности</b><div class="sub">${inventory ? `${fmt.dt(inventory.at)} · проверени ${inventory.checked} · сигнали ${inventory.alerts.length} · свалени ${inventory.paused.length}` : "—"}</div>
      ${inventory?.alerts.length ? `<div class="sub warnc">${inventory.alerts.map((a) => `${esc(a.product)}: ${esc(a.text)}`).join("<br>")}</div>` : ""}</div>
      <p class="note">График: Hunter 07:30 · етапи на 60 мин. · наличности на 6 ч. (Autopilot › Графици).</p>`;
  },
};

// ═══════════════════ PRICING ═══════════════════════

const pricing = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Ценови правила</h1><p>Цената се смята от реалната себестойност при доставчика, ДДС, такси, реклама и връщания, за да даде целевия марж. Таван спрямо конкурентите. Автоматично — само в лимита на Autopilot.</p></div>
        <div class="actions"><button class="btn small" id="pr-run">⟳ ПРИЛОЖИ ПРАВИЛАТА</button></div></div>
      <div class="grid g3">
        <section class="panel"><header class="panel-head"><span class="idx">RUL</span><h2>ПРАВИЛА</h2><button class="chip" id="pr-save">ЗАПАЗИ</button></header><div class="form-grid" id="pr-form"></div>
          <p class="note" id="pr-limits"></p></section>
        <section class="panel span2"><header class="panel-head"><span class="idx">PLN</span><h2>ПРЕДЛОЖЕНИЯ</h2></header><div id="pr-plan"></div></section>
      </div>`;
    $("#pr-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value;
      const cap = v("#rp-cap");
      await withBusy(e.currentTarget, () => api("/commerce/pricing/rules", { method: "PUT", body: { targetMarginPct: +v("#rp-margin"), vatPct: +v("#rp-vat"), ending: v("#rp-end"), competitorCapPct: cap === "" ? null : +cap, minPrice: +v("#rp-min"), maxPrice: +v("#rp-max"), minDiffPct: +v("#rp-diff") } }));
      toast("Правилата са запазени.", "ok");
      this.refresh(el);
    });
    $("#pr-run", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/commerce/pricing/run", { method: "POST" }));
      const j = await waitJob(jobId, "Цени");
      if (j?.result?.changes) toast(j.result.changes.map((c) => `${c.product}: ${c.status}`).join(" · ") || "Няма промени.", "info");
      this.refresh(el);
    });
    $("#pr-plan", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-apply]");
      if (!b) return;
      const row = this.state.plan.find((r) => r.productId === b.dataset.apply);
      if (!confirm(`Смяна на цената на „${row.name}“: ${row.current} → ${row.suggested}?\n\nПромяната е веднага в Shopify.`)) return;
      const r = await withBusy(b, () => api("/commerce/pricing/apply", { method: "POST", body: { productId: row.productId } }));
      toast(r.status === "executed" ? "Цената е сменена в Shopify." : r.status, r.status === "executed" ? "ok" : "info");
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api("/commerce/pricing");
    this.render(el);
  },
  render(el) {
    const { rules: R, limits: L, plan } = this.state;
    if (!$("#rp-margin", el)) {
      $("#pr-form", el).innerHTML = `
        <div class="field"><label>Целеви нетен марж %</label><input id="rp-margin" type="number" step="1" value="${R.targetMarginPct}" /></div>
        <div class="field"><label>ДДС в цената %</label><input id="rp-vat" type="number" step="1" value="${R.vatPct}" /></div>
        <div class="field"><label>Окончание</label><select id="rp-end">${[".99", ".95", ".90", ".00"].map((x) => `<option ${x === R.ending ? "selected" : ""}>${x}</option>`).join("")}</select></div>
        <div class="field"><label>Таван над конкуренцията % (празно = изкл.)</label><input id="rp-cap" type="number" value="${R.competitorCapPct ?? ""}" /></div>
        <div class="field"><label>Мин. цена</label><input id="rp-min" type="number" step="0.01" value="${R.minPrice}" /></div>
        <div class="field"><label>Макс. цена</label><input id="rp-max" type="number" step="0.01" value="${R.maxPrice}" /></div>
        <div class="field full"><label>Пренебрегни промени под %</label><input id="rp-diff" type="number" step="0.5" value="${R.minDiffPct}" /></div>`;
    }
    $("#pr-limits", el).innerHTML = `Автоматично (AUTONOMOUS): промяна до <b>${L.maxChangePct}%</b> и марж над <b>${L.minMarginPct}%</b>. Всичко друго чака одобрение. Лимитите са в Autopilot › Лимити.`;
    $("#pr-plan", el).innerHTML = plan.length
      ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Продукт</th><th>Себест.</th><th>Сега</th><th>Марж</th><th>Предлож.</th><th>Марж</th><th>Промяна</th><th>Конкуренти</th><th></th></tr>
        ${plan.map((r) => `<tr><td><b>${esc(r.name)}</b><div class="note">${esc(r.shopifyStatus || "")}</div></td><td class="num">${r.cost}</td><td class="num">${r.current}</td><td class="num ${fmt.cls(r.currentMargin)}">${fmt.pct(r.currentMargin)}</td>
          <td class="num"><b>${r.suggested ?? "—"}</b></td><td class="num ${fmt.cls(r.suggestedMargin)}">${fmt.pct(r.suggestedMargin)}</td>
          <td class="num ${Math.abs(r.changePct || 0) > L.maxChangePct ? "warnc" : ""}">${r.changePct == null ? "—" : fmt.signed(r.changePct, 1) + "%"}</td>
          <td>${r.competitor ? `${r.competitor.median} <span class="note">(${r.competitor.count})</span>` : '<span class="note">—</span>'}</td>
          <td>${r.action ? `<button class="chip" data-apply="${r.productId}">ПРИЛОЖИ</button>` : '<span class="note">ок</span>'}</td></tr>
          <tr><td colspan="9" class="note" style="padding-top:0">${r.notes.map(esc).join(" · ")}</td></tr>`).join("")}</table></div>`
      : `<p class="note">Няма продукти, свързани с Shopify. Изпрати продукт като чернова от Pipeline или Магазини.</p>`;
  },
};

// ═══════════════════ FULFILLMENT ═══════════════════════

const fulfillment = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Изпълнение и webhooks</h1><p>Сверка на поръчките към CJ, tracking към Shopify (Shopify праща имейл на клиента) и webhooks за мигновена реакция на нови поръчки. NEXORA никога не плаща и не отказва CJ поръчки сама.</p></div>
        <div class="actions"><button class="btn small" id="fu-rec">⚖ СВЕРКА СЕГА</button></div></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">REC</span><h2>СВЕРКА С ДОСТАВЧИКА</h2></header><div id="fu-rec-out"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">TRK</span><h2>TRACKING ЗА ИЗПРАЩАНЕ</h2></header><div id="fu-trk"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">WHK</span><h2>SHOPIFY WEBHOOKS</h2></header>
        <div class="note" style="margin-bottom:8px">1) Пусни тунел: <code>cloudflared tunnel --url http://localhost:7777</code> 2) Запиши подписа (Client secret на приложението или „webhook signing secret“ от Shopify) 3) РЕГИСТРИРАЙ. Отвън се виждат само webhook адресите. Без webhooks NEXORA пак синхронизира на 5 мин.</div>
        <div id="fu-stores"></div>
        <details style="margin-top:8px"><summary class="note" style="cursor:pointer">Последни събития</summary><div id="fu-recent" class="list"></div></details></section>`;
    $("#fu-rec", el).addEventListener("click", async (e) => {
      await withBusy(e.currentTarget, () => api("/commerce/fulfillment/reconcile", { method: "POST" }));
      this.refresh(el);
    });
    $("#fu-stores", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const row = b.closest("[data-store]");
      const id = row.dataset.store;
      if (b.dataset.act === "secret") {
        const secret = $("[data-f=secret]", row).value.trim();
        await withBusy(b, () => api(`/commerce/stores/${id}/webhook-secret`, { method: "PUT", body: { secret } }));
        toast(secret ? "Подписът е записан (криптиран)." : "Подписът е изтрит.", "ok");
      } else {
        const r = await withBusy(b, () => api(`/commerce/stores/${id}/webhooks`, { method: "POST", body: { publicBase: $("[data-f=base]", row).value } }));
        const bad = r.topics.filter((t) => t.status === "error");
        toast(bad.length ? `Грешки: ${bad.map((t) => `${t.topic}: ${t.error}`).join("; ")}` : "Webhooks са регистрирани.", bad.length ? "error" : "ok");
      }
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api("/commerce/fulfillment");
    this.render(el);
  },
  render(el) {
    const { reconcile: R, stores, recent, awaitingTracking, topics } = this.state;
    $("#fu-rec-out", el).innerHTML = R
      ? `<div class="note">${fmt.dt(R.at)} · проверени ${R.checked} CJ поръчки · tracking заявки ${R.trackingRequested}</div>
         ${R.issues.length ? `<div class="list">${R.issues.map((i) => `<div class="item"><span class="tag ${i.level === "alert" ? "err" : "warn"}">${esc(i.order)}</span> ${esc(i.text)}</div>`).join("")}</div>` : '<p class="pos">✓ Всичко съвпада.</p>'}`
      : `<p class="note">Сверката тече на 30 мин., когато Fulfillment Engine е включен.</p>`;
    $("#fu-trk", el).innerHTML = awaitingTracking.length
      ? `<div class="list">${awaitingTracking.map((t) => `<div class="item"><b>${esc(t.name)}</b> <span class="note">${esc(t.number)}</span></div>`).join("")}</div><p class="note">Изпращат се през Autopilot (одобрение в ASSISTED).</p>`
      : `<p class="note">Няма чакащи номера.</p>`;
    $("#fu-stores", el).innerHTML = stores.length
      ? stores.map((s) => `<div class="item" data-store="${s.id}">
          <div class="head"><b>${esc(s.name)}</b><span>${s.hasSecret ? '<span class="tag ok">подпис ✓</span>' : '<span class="tag warn">няма подпис</span>'} ${s.webhooks ? `<span class="tag test">${s.webhooks.topics.filter((t) => t.status !== "error").length}/${topics.length} теми</span>` : ""}</span></div>
          <div class="sub">адрес: <code>${esc(s.webhooks?.uri || `https://<тунел>${s.path}`)}</code>${s.lastWebhookAt ? ` · последно събитие ${fmt.dt(s.lastWebhookAt)}` : ""}</div>
          <div class="row-flex" style="gap:6px;margin-top:6px;flex-wrap:wrap">
            <input data-f="secret" type="password" placeholder="${s.auth === "client" && !s.hasSecret ? "ползва Client secret" : "webhook signing secret"}" style="max-width:260px" />
            <button class="chip" data-act="secret" style="flex:none">ЗАПИШИ ПОДПИС</button>
            <input data-f="base" placeholder="https://xxxx.trycloudflare.com" value="${esc(s.webhooks?.uri?.replace(/\/api\/webhook\/.*$/, "") || "")}" style="max-width:300px" />
            <button class="chip" data-act="register" style="flex:none">РЕГИСТРИРАЙ</button></div></div>`).join("")
      : `<p class="note">Няма свързани магазини.</p>`;
    $("#fu-recent", el).innerHTML = recent.map((r) => `<div class="sub">${fmt.dt(r.at)} · ${esc(r.store)} · <b>${esc(r.topic)}</b></div>`).join("") || '<div class="note">—</div>';
  },
};

// ═══════════════════ SUPPORT INBOX ═══════════════════════

const STATUS_T = { open: ["нов", "warn"], drafted: ["чернова", "test"], waiting: ["чака решение", "research"], answered: ["отговорен", "ok"], closed: ["затворен", ""] };
const support = {
  sel: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Support Inbox</h1><p>Запитванията се класифицират, свързват с поръчката и получават чернова: „къде е пратката“ — от реалните данни; останалото — от AI (ако е включен). Връщания и пари → екран Връщания. Отговорите копираш и изпращаш ти.</p></div></div>
      <div class="kpis" id="su-kpis"></div>
      <div class="grid g3">
        <section class="panel"><header class="panel-head"><span class="idx">INB</span><h2>ЗАПИТВАНИЯ</h2></header><div id="su-list" class="list" style="max-height:560px;overflow:auto"></div></section>
        <section class="panel span2"><header class="panel-head"><span class="idx">MSG</span><h2 id="su-title">—</h2><span id="su-tag"></span></header><div id="su-detail" class="note">Избери запитване.</div></section>
      </div>
      <div class="grid g2" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">NEW</span><h2>НОВО ЗАПИТВАНЕ (ПОСТАВИ)</h2></header>
          <div class="form-grid"><div class="field"><label>Име</label><input id="sn-name" /></div><div class="field"><label>Поръчка №</label><input id="sn-order" placeholder="#1001" /></div>
          <div class="field full"><label>Съобщение</label><textarea id="sn-msg" rows="4"></textarea></div></div>
          <button class="btn small" id="sn-add" style="margin-top:8px">+ ДОБАВИ</button></section>
        <section class="panel"><header class="panel-head"><span class="idx">API</span><h2>АВТОМАТИЧЕН ВХОД</h2><button class="chip" id="su-rotate">⟲ НОВ ТОКЕН</button></header>
          <div class="lbl">POST (JSON) през тунела</div><div class="code" id="su-intake" data-private></div>
          <div class="note">Полета: <code>id, name, email, subject, message, orderNumber</code>. Свържи Shopify Flow, контактна форма или имейл парсер (Zapier/Make). Повторен <code>id</code> не създава дубликат.</div></section>
      </div>`;
    $("#su-list", el).addEventListener("click", (e) => {
      const it = e.target.closest("[data-tid]");
      if (!it) return;
      this.sel = it.dataset.tid;
      this.render(el);
    });
    $("#sn-add", el).addEventListener("click", async (e) => {
      const t = await withBusy(e.currentTarget, () => api("/support/tickets", { method: "POST", body: { name: $("#sn-name", el).value, orderName: $("#sn-order", el).value, message: $("#sn-msg", el).value } }));
      $("#sn-msg", el).value = "";
      this.sel = t.id;
      setTimeout(() => this.refresh(el), 1500);
      this.refresh(el);
    });
    $("#su-rotate", el).addEventListener("click", async () => {
      if (!confirm("Нов токен? Старият адрес спира да работи.")) return;
      await api("/support/intake/rotate", { method: "POST" });
      this.refresh(el);
    });
    $("#su-detail", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const id = this.sel;
      if (b.dataset.act === "copy") {
        await copyText($("#su-draft", el).value, "Отговорът е копиран");
        return;
      }
      if (b.dataset.act === "ai") await withBusy(b, () => api(`/support/tickets/${id}/ai-draft`, { method: "POST" }));
      else if (b.dataset.act === "save") await withBusy(b, () => api(`/support/tickets/${id}`, { method: "POST", body: { draft: $("#su-draft", el).value } }));
      else await withBusy(b, () => api(`/support/tickets/${id}`, { method: "POST", body: { status: b.dataset.act } }));
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api("/support");
    if (!this.sel || !this.state.tickets.some((t) => t.id === this.sel)) this.sel = this.state.tickets[0]?.id ?? null;
    this.render(el);
  },
  render(el) {
    const { tickets, stats, categories, intakePath, returns, aiEnabled } = this.state;
    $("#su-kpis", el).innerHTML = `
      <div class="kpi"><span>Отворени</span><b>${stats.open}</b><small>${stats.high} спешни</small></div>
      <div class="kpi"><span>Просрочени</span><b class="${stats.overdue ? "neg" : "pos"}">${stats.overdue}</b><small>SLA: 4 ч. спешни · 24 ч. нормални</small></div>
      <div class="kpi"><span>Връщания</span><b>${returns.filter((r) => !["refunded", "rejected", "closed"].includes(r.status)).length}</b><small><a href="#/returns">към Връщания →</a></small></div>
      <div class="kpi"><span>AI чернови</span><b>${aiEnabled ? "ВКЛ." : "ИЗКЛ."}</b><small>${aiEnabled ? "в рамките на AI бюджета" : "само шаблони"}</small></div>`;
    $("#su-intake", el).textContent = `https://<тунел>${intakePath}`;
    const now = Date.now();
    $("#su-list", el).innerHTML = tickets.length
      ? tickets.map((t) => `<div class="item clickable ${t.id === this.sel ? "sel" : ""}" data-tid="${t.id}"><div class="head"><b data-private>${esc(t.name || t.email || "клиент")}</b><span class="tag ${STATUS_T[t.status]?.[1] ?? ""}">${STATUS_T[t.status]?.[0] ?? t.status}</span></div>
          <div class="sub">${esc(categories[t.category] || "друго")}${t.order_name ? ` · ${esc(t.order_name)}` : ""} · ${fmt.dt(t.created_at)}${t.due_at < now && !["answered", "closed"].includes(t.status) ? ' · <b class="neg">просрочено</b>' : ""}</div>
          <div class="sub" data-private>${esc((t.subject || t.message).slice(0, 90))}</div></div>`).join("")
      : `<p class="note">Няма запитвания.</p>`;
    const t = tickets.find((x) => x.id === this.sel);
    if (!t) return;
    $("#su-title", el).textContent = `${t.subject || categories[t.category] || "Запитване"}`;
    $("#su-tag", el).innerHTML = `<span class="tag ${t.priority === "high" ? "err" : ""}">${esc(categories[t.category] || "друго")}</span>`;
    $("#su-detail", el).innerHTML = `
      <div class="sub" data-private>${esc(t.name)} ${t.email ? `· ${esc(t.email)}` : ""} · ${esc(t.channel)} · ${fmt.dt(t.created_at)}${t.order_name ? ` · поръчка <b>${esc(t.order_name)}</b>` : ' · <span class="warnc">няма поръчка</span>'}${t.return_id ? ' · <a href="#/returns">връщане ↗</a>' : ""}</div>
      <div class="ticket-msg" data-private>${esc(t.message)}</div>
      <div class="lbl" style="margin-top:10px">Отговор ${t.draft_by ? `<span class="note">(${esc(t.draft_by)})</span>` : ""}</div>
      <textarea id="su-draft" rows="8" style="width:100%">${esc(t.draft || "")}</textarea>
      <div class="row-flex" style="gap:6px;margin-top:8px;flex-wrap:wrap">
        <button class="btn small primary" data-act="copy" style="flex:none">⧉ КОПИРАЙ</button>
        <button class="btn small" data-act="save" style="flex:none">ЗАПАЗИ</button>
        ${aiEnabled ? `<button class="btn small" data-act="ai" style="flex:none">✦ AI ЧЕРНОВА</button>` : ""}
        <button class="btn small ok" data-act="answered" style="flex:none">✓ ОТГОВОРЕНО</button>
        <button class="btn small ghost" data-act="closed" style="flex:none">ЗАТВОРИ</button>
        ${["answered", "closed"].includes(t.status) ? `<button class="btn small ghost" data-act="open" style="flex:none">ОТВОРИ ПАК</button>` : ""}
      </div>
      <p class="note">Черновата не обещава пари — решенията за връщане и възстановяване са в екран Връщания и минават през политиката.</p>`;
  },
};

// ═══════════════════ RETURNS ═══════════════════════

const RS = { requested: ["заявено", "warn"], approved: ["одобрено", "test"], received: ["получено", "research"], refund_pending: ["възстановява се", "warn"], refunded: ["възстановено", "ok"], rejected: ["отказано", "err"], closed: ["затворено", ""] };
const returns = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Връщания и възстановявания</h1><p>Заявено → одобрено → получено → възстановено. Парите се връщат през Shopify по оригиналното плащане, никога повече от стойността на върнатото и от предложеното от Shopify.</p></div></div>
      <div class="kpis" id="rt-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">RMA</span><h2>ВРЪЩАНИЯ</h2></header><div id="rt-list"></div></section>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">NEW</span><h2>НОВО ВРЪЩАНЕ</h2></header>
            <div class="form-grid"><div class="field full"><label>Поръчка</label><select id="rn-order"></select></div>
            <div class="field full"><label>Причина</label><select id="rn-reason"></select></div>
            <div class="field full"><label>Бележка</label><input id="rn-note" /></div></div>
            <button class="btn small" id="rn-add" style="margin-top:8px">+ СЪЗДАЙ</button></section>
          <section class="panel"><header class="panel-head"><span class="idx">POL</span><h2>ПОЛИТИКА</h2></header><div id="rt-pol"></div></section>
        </div>
      </div>`;
    $("#rn-add", el).addEventListener("click", async (e) => {
      const [storeId, orderId] = $("#rn-order", el).value.split("|");
      await withBusy(e.currentTarget, () => api("/returns", { method: "POST", body: { storeId, orderId, reason: $("#rn-reason", el).value, note: $("#rn-note", el).value } }));
      toast("Връщането е създадено.", "ok");
      this.refresh(el);
    });
    $("#rt-list", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const r = this.state.returns.find((x) => x.id === b.closest("[data-rid]").dataset.rid);
      if (b.dataset.act === "refund") {
        const amount = Number($(`[data-amount="${r.id}"]`, el).value);
        const typed = prompt(`Възстановяване ${amount} ${r.currency} по ${r.order_name} през Shopify.\nСумата се връща по картата на клиента и Shopify му праща имейл.\n\nНапиши номера на поръчката за потвърждение:`, "");
        if (typed === null) return;
        const res = await withBusy(b, () => api(`/returns/${r.id}/refund`, { method: "POST", body: { amount, confirm: typed.trim() } }));
        toast(res.status === "executed" ? `Възстановени ${res.result.amount} ${res.result.currency}.` : res.status, res.status === "executed" ? "ok" : "info");
      } else {
        const note = b.dataset.act === "rejected" ? prompt("Причина за отказа:", "") : "";
        if (note === null) return;
        const res = await withBusy(b, () => api(`/returns/${r.id}/status`, { method: "POST", body: { status: b.dataset.act, note } }));
        if (res.refundRequest) toast(`Автоматично възстановяване: ${res.refundRequest.status}${res.refundRequest.reason ? ` — ${res.refundRequest.reason}` : ""}`, "info");
      }
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api("/support");
    this.render(el);
  },
  render(el) {
    const { returns: list, reasons, policy, orders } = this.state;
    const open = list.filter((r) => !["refunded", "rejected", "closed"].includes(r.status));
    const refunded = list.filter((r) => r.status === "refunded");
    $("#rt-kpis", el).innerHTML = `
      <div class="kpi"><span>Отворени</span><b>${open.length}</b><small>${list.filter((r) => r.status === "requested").length} чакат решение</small></div>
      <div class="kpi"><span>Възстановено</span><b>${money(refunded.reduce((s, r) => s + (r.refund?.amount || 0), 0))}</b><small>${refunded.length} случая</small></div>
      <div class="kpi"><span>Авто лимит</span><b>${money(policy.autoRefundMax)}</b><small>${policy.autoRefundMax ? "над него → одобрение" : "всяко възстановяване иска одобрение"}</small></div>`;
    $("#rn-order", el).innerHTML = orders.map((o) => `<option value="${o.storeId}|${esc(o.id)}">${esc(o.name)} · ${money(o.total, o.currency)} · ${esc(o.financial)}</option>`).join("") || "<option disabled>няма поръчки</option>";
    if (!$("#rn-reason", el).options.length) $("#rn-reason", el).innerHTML = Object.entries(reasons).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
    $("#rt-pol", el).innerHTML = `<div class="sub">Автоматично възстановяване до <b>${money(policy.autoRefundMax)}</b>, до <b>${policy.refundWindowDays}</b> дни от поръчката, при „отказ“ — след като продуктът е получен обратно.</div>
      <div class="sub">Бюджет „Възстановени суми“ и лимитите: Autopilot › Бюджети / Лимити. Важат и за твоите кликове.</div>
      <div class="sub">За възстановяване Shopify приложението трябва да има scope <code>write_orders</code>.</div>`;
    $("#rt-list", el).innerHTML = list.length
      ? list.map((r) => {
          const acts = {
            requested: [["approved", "✓ ОДОБРИ", "ok"], ["rejected", "✕ ОТКАЖИ", "danger"]],
            approved: [["received", "▣ ПОЛУЧЕНО", ""], ["refund", "€ ВЪЗСТАНОВИ", "primary"]],
            received: [["refund", "€ ВЪЗСТАНОВИ", "primary"], ["closed", "ЗАТВОРИ", "ghost"]],
            refunded: [["closed", "ЗАТВОРИ", "ghost"]],
          }[r.status] || [];
          return `<div class="item" data-rid="${r.id}"><div class="head"><b>${esc(r.order_name)} · ${esc(reasons[r.reason] || r.reason)}</b><span class="tag ${RS[r.status]?.[1] ?? ""}">${RS[r.status]?.[0] ?? r.status}</span></div>
            <div class="sub">${r.items.map((i) => `${i.quantity}× ${esc(i.title)} (${i.price})`).join(", ")} · ${fmt.dt(r.created_at)}${r.ticket_id ? ' · <a href="#/support">запитване ↗</a>' : ""}</div>
            ${r.note ? `<div class="sub">${esc(r.note)}</div>` : ""}
            ${r.decision?.note ? `<div class="sub">решение: ${esc(r.decision.note)}</div>` : ""}
            ${r.refund ? `<div class="sub pos">възстановени ${r.refund.amount} ${esc(r.refund.currency)} · ${fmt.dt(r.refund.at)}</div>` : ""}
            ${acts.length ? `<div class="row-flex" style="gap:6px;justify-content:flex-end;margin-top:6px;align-items:center">
              ${acts.some((a) => a[0] === "refund") ? `<input type="number" step="0.01" data-amount="${r.id}" value="${r.refund_amount}" style="max-width:100px" />` : ""}
              ${acts.map(([a, l, c]) => `<button class="btn small ${c}" data-act="${a}" style="flex:none">${l}</button>`).join("")}</div>` : ""}</div>`;
        }).join("")
      : `<p class="note">Няма връщания.</p>`;
  },
};

export const commerceAutoViews = { pipeline, pricing, fulfillment, support, returns };
