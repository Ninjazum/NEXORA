// Business › SaaS Manager: products, plans, subscriptions, payments (only real ones), MRR / ARR / churn, client
// health and onboarding, tickets / feature requests / incidents, roadmap.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const eur = (n) => (n == null ? "—" : `${Number(n).toLocaleString("bg-BG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);
const SCLS = { active: "ok", trialing: "", past_due: "err", paused: "warn", cancelled: "" };
const LVL = { добро: "ok", внимание: "warn", риск: "err" };

export const saas = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>SaaS Manager</h1><p>Продуктите, които продаваш: <b>планове</b>, <b>абонаменти</b>, <b>плащания</b>, MRR/ARR, отказали се клиенти, разходи, <b>здраве на клиентите</b>, проблеми и заявки за функции. MRR се смята само от активни абонаменти. „Събрано“ са само плащания, които си записал или които Stripe е потвърдил с проверен подпис. NEXORA не таксува никого — със Stripe клиентът плаща на страницата на Stripe, а достъпът се дава след проверено от Stripe плащане.</p></div></div>
      <div id="ss-body"></div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">STR</span><h2>STRIPE — ПЛАЩАНЕ ОТ КЛИЕНТА</h2><span class="note" id="st-mode"></span></header><div id="st-body"></div></section>`;
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async stripePanel(el) {
    const s = await api("/saas/stripe");
    $("#st-mode", el).textContent = s.api ? (s.testMode ? "ТЕСТОВ РЕЖИМ (sk_test)" : "РЕАЛНИ ПЛАЩАНИЯ (sk_live)") : "";
    if (!s.api) return ($("#st-body", el).innerHTML = `<p class="note">Не е настроен. Добави <code>STRIPE_SECRET_KEY</code> (първо <b>sk_test_…</b> от тестовия режим на Stripe) и <code>STRIPE_WEBHOOK_SECRET</code> в .env и рестартирай. Без тях абонаментите и плащанията се водят ръчно — това също работи.</p>`);
    const plans = (this.p?.plans || []).filter((x) => x.active);
    const tenants = this.d?.tenants || [];
    $("#st-body", el).innerHTML = `${s.webhook ? "" : '<p class="neg">Липсва STRIPE_WEBHOOK_SECRET — без него NEXORA не разбира кога клиентът е платил и НЕ дава достъп.</p>'}
      <div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>План</th><th>В Stripe</th><th></th></tr>${s.plans.map((p) => `<tr><td>${esc(p.name)}</td><td class="note">${esc(p.stripe_price_id || "—")}</td><td>${p.stripe_price_id ? "" : `<button class="chip" data-stripe-plan="${p.id}">СЪЗДАЙ В STRIPE</button>`}</td></tr>`).join("")}</table></div>
      <div class="form-grid" style="margin-top:10px"><div class="field"><label>План</label><select id="st-plan">${plans.map((p) => `<option value="${p.id}">${esc(p.name)} · ${p.priceEur} €</option>`).join("")}</select></div>
        <div class="field"><label>Имейл на клиента</label><input id="st-email" type="email" /></div>
        <div class="field"><label>Съществуващ клиент</label><select id="st-tenant"><option value="">— нов (пространството се създава след плащането) —</option>${tenants.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></div>
        <div class="field"><label>Име на фирмата (за нов)</label><input id="st-name" /></div>
        <div class="field"><label>Пробен период (дни)</label><input id="st-trial" type="number" min="0" max="90" value="0" /></div>
        <div class="field" style="align-self:end"><button class="btn primary small" id="st-go">ВРЪЗКА ЗА ПЛАЩАНЕ</button></div></div>
      <p class="note" id="st-link"></p>
      <div class="row-flex" style="gap:6px"><button class="chip" id="st-rec">⇄ СВЕРКА СЪС STRIPE</button><span class="note" id="st-recr"></span></div>
      ${s.checkouts.length ? `<details style="margin-top:8px"><summary class="note">Последни връзки (${s.checkouts.length})</summary><table class="tbl">${s.checkouts.map((c) => `<tr><td>${esc(c.email)}</td><td>${esc(c.tenant_name || "")}</td><td><span class="tag ${c.status === "completed" ? "ok" : ""}">${c.status === "completed" ? "платено (проверено)" : "чака плащане"}</span></td><td class="note">${fmt.dt(c.created_at)}</td></tr>`).join("")}</table></details>` : ""}`;
    $("#st-go", el).addEventListener("click", (e) => withBusy(e.currentTarget, async () => {
      const r = await api("/saas/checkout", { method: "POST", body: { planId: $("#st-plan", el).value, email: $("#st-email", el).value, tenantId: $("#st-tenant", el).value || null, tenantName: $("#st-name", el).value, trialDays: Number($("#st-trial", el).value) || 0 } });
      $("#st-link", el).innerHTML = `Изпрати тази връзка на клиента: <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.url.slice(0, 70))}…</a>${r.testMode ? " (тестов режим — с тестова карта)" : ""}`;
      this.stripePanel(el);
    }));
    $("#st-rec", el).addEventListener("click", (e) => withBusy(e.currentTarget, async () => {
      const r = await api("/saas/stripe/reconcile", { method: "POST", body: { apply: false } });
      $("#st-recr", el).textContent = `проверени ${r.checked} · разлики ${r.diffs.length} · несвързани в Stripe ${r.unknown.length}${r.diffs.length ? ` — ${r.diffs.map((d) => `${d.customer}: ${d.issue}`).join("; ")}` : ""}`;
    }));
  },
  async refresh(el) {
    this.stripePanel(el).catch((err) => ($("#st-body", el).innerHTML = `<p class="neg">${esc(err.message)}</p>`));
    const d = await api("/saas");
    this.d = d;
    const p = d.products.find((x) => x.id === this.productId) || d.products[0];
    if (!p) return ($("#ss-body", el).innerHTML = `<p class="note">Няма продукт.</p>`);
    this.p = p;
    const m = p.metrics;
    $("#ss-body", el).innerHTML = `
      <div class="row-flex" style="flex-wrap:wrap;margin-bottom:14px">${d.products.map((x) => `<button class="chip ${x.id === p.id ? "on" : ""}" aria-pressed="${x.id === p.id}" data-product="${x.id}">${esc(x.name)}</button>`).join("")}<button class="chip" data-act="product">+ Нов продукт</button></div>
      <div class="kpis">
        <div class="kpi"><span>MRR</span><b>${eur(m.mrrEur)}</b><small>ARR ${eur(m.arrEur)}${m.mrrChange ? ` · ${m.mrrChange.eur >= 0 ? "+" : ""}${eur(m.mrrChange.eur)} от ${esc(m.mrrChange.sinceDay)}` : ""}</small></div>
        <div class="kpi"><span>Активни клиенти</span><b>${m.activeCustomers}</b><small>${m.trialing} пробни · ${m.pastDue} просрочени</small></div>
        <div class="kpi"><span>Среден приход/клиент</span><b>${eur(m.arpaEur)}</b><small>на месец</small></div>
        <div class="kpi"><span>Отказали се (30 дни)</span><b class="${m.churned30 ? "neg" : ""}">${m.churned30}</b><small>churn ${m.churnRatePct == null ? "—" : `${m.churnRatePct}%`}</small></div>
        <div class="kpi"><span>Събрано (30 дни)</span><b class="pos">${eur(m.collected30Eur)}</b><small>само реални плащания · очаквани ${eur(m.expected30Eur)}</small></div>
        <div class="kpi"><span>Разходи този месец</span><b>${eur(m.operatingCostsMonthEur)}</b><small>${esc(m.business?.name || "—")} (Business Hub)</small></div>
      </div>
      <p class="note">${esc(m.note)} ${d.stripe ? "Stripe: <b>свързан</b> (само входящи проверени събития)." : "Stripe: не е настроен (STRIPE_WEBHOOK_SECRET) — плащанията се записват ръчно."}</p>
      ${d.actions.length ? `<section class="panel" style="margin-bottom:14px"><header class="panel-head"><span class="idx">TODO</span><h2>КАКВО ДА НАПРАВЯ ДНЕС</h2></header><div class="list">${d.actions.slice(0, 12).map((a) => `<div class="item"><span class="tag ${{ alert: "err", warn: "warn" }[a.level] || ""}">${{ overdue: "плащане", trial: "пробен", renewal: "подновяване", ticket: "проблем", risk: "риск" }[a.kind]}</span> <b>${esc(a.title)}</b> <span class="note">${esc(a.why)}</span></div>`).join("")}</div></section>` : ""}
      <div class="grid g2">
        <section class="panel"><header class="panel-head"><span class="idx">PLAN</span><h2>ПЛАНОВЕ · ${esc(p.name)}</h2></header>
          ${p.plans.length ? `<div class="list">${p.plans.map((x) => `<div class="item"><b>${esc(x.name)}</b> ${eur(x.priceEur)} / ${x.interval === "year" ? "година" : "месец"} <span class="note">${x.limits.inquiriesPerMonth != null ? `до ${x.limits.inquiriesPerMonth} запитвания/мес.` : "без лимит на запитванията"} · ${x.limits.users != null ? `до ${x.limits.users} потребители` : "без лимит на потребителите"}</span> <button class="chip" data-plan="${x.id}" data-on="${x.active ? 0 : 1}">${x.active ? "СКРИЙ" : "ПОКАЖИ"}</button>${x.active ? "" : ' <span class="tag">скрит</span>'}</div>`).join("")}</div>` : `<p class="note">Още няма планове — цените са твое решение.</p>`}
          <div class="form-grid" style="margin-top:8px"><div class="field"><label>Име</label><input id="pl-name" /></div><div class="field"><label>Цена €</label><input id="pl-price" type="number" min="0" step="0.01" /></div><div class="field"><label>Период</label><select id="pl-int"><option value="month">месец</option><option value="year">година</option></select></div><div class="field"><label>Запитвания/мес. (празно = без лимит)</label><input id="pl-inq" type="number" min="0" /></div><div class="field"><label>Потребители (празно = без лимит)</label><input id="pl-users" type="number" min="1" /></div><div class="field" style="align-self:end"><button class="btn small" data-act="plan">+ ПЛАН</button></div></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">SUB</span><h2>НОВ АБОНАМЕНТ</h2></header><div class="form-grid">
          <div class="field"><label>Клиент от LeadPilot</label><select id="sb-tenant"><option value="">— друг клиент —</option>${d.tenants.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></div>
          <div class="field"><label>или име на клиента</label><input id="sb-name" /></div>
          <div class="field"><label>План</label><select id="sb-plan">${p.plans.filter((x) => x.active).map((x) => `<option value="${x.id}">${esc(x.name)} · ${eur(x.priceEur)}</option>`).join("")}</select></div>
          <div class="field"><label>Пробни дни</label><input id="sb-trial" type="number" min="0" max="90" value="0" /></div>
          <div class="field" style="align-self:end"><button class="btn primary small" data-act="sub" ${p.plans.some((x) => x.active) ? "" : "disabled"}>+ АБОНАМЕНТ</button></div></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">SUBS</span><h2>АБОНАМЕНТИ</h2></header>
        ${p.subscriptions.length ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Клиент</th><th>План</th><th>Статус</th><th>До</th><th>Stripe</th><th></th></tr>${p.subscriptions.map((s) => `<tr data-sub="${s.id}"><td><b>${esc(s.customer)}</b></td><td>${eur(s.priceEur)}/${s.interval === "year" ? "год." : "мес."}</td><td><span class="tag ${SCLS[s.status]}">${esc(d.statuses[s.status])}</span>${s.cancel_reason ? `<div class="note">${esc(s.cancel_reason)}</div>` : ""}</td><td class="note">${fmt.dt(s.trial_end && s.status === "trialing" ? s.trial_end : s.current_period_end)}</td><td class="note">${s.provider === "stripe" ? esc(s.provider_ref) : "—"}</td><td class="row-flex" style="gap:4px">${s.status === "cancelled" ? "" : `<button class="chip" data-act="pay">€ ПЛАЩАНЕ</button><button class="chip" data-act="stripe">⇄ STRIPE</button><button class="chip" data-act="cancel">✕ ПРЕКРАТИ</button>`}</td></tr>`).join("")}</table></div>` : `<p class="note">Няма абонаменти.</p>`}
        ${p.payments.length ? `<details style="margin-top:8px"><summary class="note">Плащания (${p.payments.length})</summary><table class="tbl">${p.payments.map((x) => `<tr><td class="note">${fmt.dt(x.at)}</td><td>${eur(x.amountEur)}</td><td><span class="tag ${x.status === "paid" ? "ok" : "err"}">${esc(x.status)}</span></td><td class="note">${esc(x.source === "stripe" ? "Stripe (проверено)" : "ръчно")} ${esc(x.note || "")}</td></tr>`).join("")}</table></details>` : ""}</section>
      <div class="grid g2" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">HLTH</span><h2>ЗДРАВЕ НА КЛИЕНТИТЕ</h2></header>
          ${d.health.length ? d.health.map((h) => `<div class="dcn-card"><div class="ln-head"><b>${esc(h.name)}</b><span class="tag ${LVL[h.level]}">${h.score}/100 · ${esc(h.level)}</span><span class="note">първи стъпки ${h.onboarding.done}/${h.onboarding.total} · ${h.inquiries30} запитвания (30 д.)</span></div>${h.reasons.length ? `<div class="note">${h.reasons.map(esc).join(" · ")}</div>` : ""}</div>`).join("") : `<p class="note">Няма клиенти в LeadPilot.</p>`}</section>
        <section class="panel"><header class="panel-head"><span class="idx">TKT</span><h2>ПРОБЛЕМИ · ЗАЯВКИ · ИНЦИДЕНТИ</h2></header>
          <div class="row-flex" style="gap:6px"><select id="tk-kind"><option value="ticket">проблем</option><option value="feature">заявка за функция</option><option value="incident">инцидент</option></select><input id="tk-title" placeholder="заглавие" style="flex:1" /><button class="btn small" data-act="ticket">+</button></div>
          ${p.tickets.length ? `<div class="list" style="margin-top:6px">${p.tickets.map((t) => `<div class="item" data-tk="${t.id}"><span class="tag ${t.kind === "incident" ? "err" : t.kind === "feature" ? "" : "warn"}">${{ ticket: "проблем", feature: "функция", incident: "инцидент" }[t.kind]}</span> <b>${esc(t.title)}</b> <span class="note">${esc(t.tenant || "ти")} · ${fmt.dt(t.created_at)}${t.votes ? ` · ▲${t.votes}` : ""}</span> <select class="tk-st">${["open", "in_progress", "done", "wontfix"].map((s) => `<option value="${s}" ${s === t.status ? "selected" : ""}>${{ open: "отворен", in_progress: "в работа", done: "готово", wontfix: "няма да се прави" }[s]}</option>`).join("")}</select></div>`).join("")}</div>` : `<p class="note">Няма записи.</p>`}</section>
      </div>`;
    el.querySelectorAll(".tk-st").forEach((s) => s.addEventListener("change", (e) => withBusy(e.target, async () => {
      await api(`/saas/tickets/${e.target.closest("[data-tk]").dataset.tk}`, { method: "PATCH", body: { status: e.target.value } });
      toast("Записано.", "ok");
    })));
  },
  async onClick(el, e) {
    const sp = e.target.closest("[data-stripe-plan]");
    if (sp) {
      if (!confirm("Да създам ли този план като продукт и цена в Stripe?")) return;
      await withBusy(sp, () => api(`/saas/plans/${sp.dataset.stripePlan}/stripe`, { method: "POST" }));
      return this.stripePanel(el);
    }
    const pr = e.target.closest("[data-product]");
    if (pr) {
      this.productId = pr.dataset.product;
      return this.refresh(el);
    }
    const pl = e.target.closest("[data-plan]");
    if (pl) {
      await withBusy(pl, () => api(`/saas/plans/${pl.dataset.plan}`, { method: "PATCH", body: { active: pl.dataset.on === "1" } }));
      return this.refresh(el);
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const sid = b.closest("[data-sub]")?.dataset.sub;
    const s = sid && this.p.subscriptions.find((x) => x.id === sid);
    await withBusy(b, async () => {
      const v = (q) => $(q, el).value.trim();
      if (b.dataset.act === "product") {
        const name = prompt("Как се казва продуктът, който продаваш?", "");
        if (!name?.trim()) return;
        this.productId = (await api("/saas/products", { method: "POST", body: { name: name.trim() } })).id;
      } else if (b.dataset.act === "plan") {
        await api(`/saas/products/${this.p.id}/plans`, { method: "POST", body: { name: v("#pl-name"), priceEur: Number(v("#pl-price")), interval: v("#pl-int"), limits: { inquiriesPerMonth: v("#pl-inq") === "" ? null : Number(v("#pl-inq")), users: v("#pl-users") === "" ? null : Number(v("#pl-users")) } } });
        toast("Планът е създаден.", "ok");
      } else if (b.dataset.act === "sub") {
        await api("/saas/subscriptions", { method: "POST", body: { productId: this.p.id, planId: v("#sb-plan"), tenantId: v("#sb-tenant") || null, customer: v("#sb-name"), trialDays: Number(v("#sb-trial")) || 0 } });
        toast("Абонаментът е създаден.", "ok");
      } else if (b.dataset.act === "pay") {
        const amt = prompt(`Сума, която ПОЛУЧИ от „${s.customer}“ (€):`, String(s.priceEur));
        if (amt === null) return;
        const note = prompt("Бележка (напр. банков превод, фактура №):", "") ?? "";
        await api(`/saas/subscriptions/${sid}/payments`, { method: "POST", body: { amountEur: Number(amt), note } });
        toast("Плащането е записано и влиза като реален приход.", "ok");
      } else if (b.dataset.act === "stripe") {
        const ref = prompt("Stripe абонамент (sub_…), за да идват плащанията автоматично (празно = махни връзката):", s.provider_ref || "");
        if (ref === null) return;
        await api(`/saas/subscriptions/${sid}`, { method: "PATCH", body: { stripeSubscriptionId: ref.trim() } });
      } else if (b.dataset.act === "cancel") {
        const reason = prompt(`Защо „${s.customer}“ прекратява? (важно за отлива)`, "");
        if (reason === null) return;
        await api(`/saas/subscriptions/${sid}`, { method: "PATCH", body: { status: "cancelled", cancelReason: reason } });
      } else if (b.dataset.act === "ticket") {
        await api("/saas/tickets", { method: "POST", body: { productId: this.p.id, kind: v("#tk-kind"), title: v("#tk-title") } });
      }
    });
    this.refresh(el);
  },
};
