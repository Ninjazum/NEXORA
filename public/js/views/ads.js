// Phase 4 screens: campaigns & analytics, creatives (generator + policy check), A/B tests, ad accounts & rules.
import { $, $$, esc, fmt, api, withBusy, toast, lineChart, copyText } from "../ui.js";

const PL = { meta: "Meta", tiktok: "TikTok" };
const ST = (s) => `<span class="tag ${s === "ACTIVE" ? "ok" : s === "PAUSED" ? "warn" : "err"}">${esc(s)}</span>`;
const SAFE = `<div class="disclaimer">Твърд лимит: бюджет „Реклама“ в Autopilot (ден/месец) срещу реалния разход от платформите. При достигане NEXORA спира всички кампании. Увеличение на бюджет и пускане на кампания винаги искат твоето решение. NEXORA създава кампании на пауза.</div>`;
async function waitJob(id, label) {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 800));
    const j = await api(`/ads/jobs/${id}`).catch(() => null);
    if (j && ["done", "failed", "cancelled"].includes(j.status)) {
      toast(j.status === "done" ? (j.result?.skipped ? `${label}: ${j.result.skipped}` : `${label}: готово.`) : `${label}: ${j.last_error || j.status}`, j.status === "done" ? "ok" : "error");
      return j;
    }
  }
}
const money = (n, cur) => (n == null ? "—" : fmt.money(n, cur || "EUR"));

// ═══════════════════ CAMPAIGNS ═══════════════════════

const campaigns = {
  days: 7,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Кампании</h1><p>Разход, продажби, ROAS и реална печалба (по себестойността на свързания продукт). Break-even ROAS показва под какво губиш пари.</p></div>
        <div class="actions"><select id="ac-days" class="chip"><option value="1">днес</option><option value="3">3 дни</option><option value="7" selected>7 дни</option><option value="30">30 дни</option></select>
        <button class="btn small" id="ac-sync">⟳ СИНХРОН</button><button class="btn small" id="ac-opt">⚙ ПРАВИЛА СЕГА</button></div></div>
      ${SAFE}
      <div class="kpis" id="ac-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">CHT</span><h2>РАЗХОД И ПРИХОД ПО ДНИ</h2></header><canvas id="ac-chart" height="160" style="width:100%;height:160px"></canvas></section>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">CMP</span><h2>КАМПАНИИ</h2></header><div id="ac-list"></div></section>
      <div class="grid g2" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">GRD</span><h2>SPEND GUARD</h2></header><div id="ac-guard"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">RUL</span><h2>ПОСЛЕДНИ РЕШЕНИЯ</h2></header><div id="ac-opt-out"></div></section>
      </div>`;
    $("#ac-days", el).addEventListener("change", (e) => {
      this.days = Number(e.target.value);
      this.refresh(el);
    });
    $("#ac-sync", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/ads/sync", { method: "POST" }));
      await waitJob(jobId, "Синхрон");
      this.refresh(el);
    });
    $("#ac-opt", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/ads/optimize", { method: "POST" }));
      await waitJob(jobId, "Правила");
      this.refresh(el);
    });
    $("#ac-list", el).addEventListener("change", async (e) => {
      const sel = e.target.closest("[data-link]");
      if (!sel) return;
      const [platform, campaignId] = sel.dataset.link.split("|");
      await api("/ads/links", { method: "PUT", body: { platform, campaignId, productId: sel.value || null } });
      toast(sel.value ? "Кампанията е свързана — решенията вече са по печалба." : "Връзката е премахната.", "ok");
      this.refresh(el);
    });
    $("#ac-list", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const row = b.closest("[data-c]");
      const c = this.state.campaigns.find((x) => `${x.platform}|${x.id}` === row.dataset.c);
      const cur = this.state.accounts[c.platform]?.currency;
      if (b.dataset.act === "pause") {
        if (!confirm(`Пауза на „${c.name}“?`)) return;
        await withBusy(b, () => api("/ads/pause", { method: "POST", body: { platform: c.platform, level: "campaign", id: c.id, name: c.name } }));
      } else if (b.dataset.act === "activate") {
        if (!confirm(`Пускане на „${c.name}“?\n\nЗапочва реално харчене: ${c.budget.map((h) => money(h.dailyBudget, cur)).join(" + ") || "?"}/ден.\nЛимит днес: ${money(this.state.spend.cap.daily, cur)}.`)) return;
        const r = await withBusy(b, () => api("/ads/activate", { method: "POST", body: { platform: c.platform, level: "campaign", id: c.id, name: c.name, confirm: true } }));
        toast(r.status === "executed" ? "Кампанията е пусната." : r.status, "ok");
      } else if (b.dataset.act === "budget") {
        const h = c.budget[0];
        if (!h) return toast("Бюджетът не е на ниво кампания/ad set — промени го в Ads Manager.", "error");
        const to = prompt(`Нов дневен бюджет за „${h.name}“ (сега ${h.dailyBudget} ${cur || ""}):`, h.dailyBudget);
        if (to === null) return;
        await withBusy(b, () => api("/ads/budget", { method: "POST", body: { platform: c.platform, level: h.level, id: h.id, name: h.name, from: h.dailyBudget, to: Number(to) } }));
        toast("Бюджетът е сменен.", "ok");
      }
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.state = await api(`/ads?days=${this.days}`);
    this.render(el);
  },
  render(el) {
    const s = this.state;
    const any = s.connections.meta.connected || s.connections.tiktok.connected;
    const cur = s.accounts.meta?.currency || s.accounts.tiktok?.currency || "EUR";
    const tot = s.campaigns.reduce((a, c) => ({ spend: a.spend + c.spend, revenue: a.revenue + c.revenue, purchases: a.purchases + c.purchases, profit: c.profit == null ? a.profit : a.profit + c.profit }), { spend: 0, revenue: 0, purchases: 0, profit: 0 });
    const cap = s.spend.cap;
    $("#ac-kpis", el).innerHTML = `
      <div class="kpi"><span>Разход днес</span><b class="${cap.daily && s.spend.today >= cap.daily ? "neg" : ""}">${money(s.spend.today, cur)}</b><small>лимит ${cap.daily ? money(cap.daily, cur) : '<span class="warnc">няма — задай в Autopilot</span>'}</small></div>
      <div class="kpi"><span>Разход месец</span><b>${money(s.spend.month, cur)}</b><small>лимит ${cap.monthly ? money(cap.monthly, cur) : "—"}</small></div>
      <div class="kpi"><span>ROAS (${s.days} д.)</span><b>${tot.spend ? (tot.revenue / tot.spend).toFixed(2) : "—"}</b><small>${tot.purchases} продажби · ${money(tot.revenue, cur)}</small></div>
      <div class="kpi"><span>Печалба (свързани)</span><b class="${fmt.cls(tot.profit)}">${money(tot.profit, cur)}</b><small>след себестойност, такси и реклама</small></div>
      <div class="kpi"><span>Активни бюджети</span><b>${money(s.spend.activeDailyBudgets, cur)}</b><small>на ден, сбор</small></div>`;
    lineChart($("#ac-chart", el), [
      { label: "Приход", points: s.daily.map((d, i) => ({ x: i, y: d.revenue })), color: "#34d399", fill: "rgba(52,211,153,0.16)" },
      { label: "Разход", points: s.daily.map((d, i) => ({ x: i, y: d.spend })), color: "#f43f5e" },
    ], { yFormat: (v) => fmt.num(v, 0), xFormat: (i) => { const d = s.daily[Math.round(i)]; return d ? new Date(d.date).toLocaleDateString("bg-BG", { day: "numeric", month: "short" }) : ""; } });
    const prodOpts = (sel) => `<option value="">— свържи с продукт —</option>${s.products.map((p) => `<option value="${p.id}" ${p.id === sel ? "selected" : ""}>${esc(p.name)}${p.economics?.breakEvenRoas ? ` · BE ${p.economics.breakEvenRoas}` : ""}</option>`).join("")}`;
    $("#ac-list", el).innerHTML = !any
      ? `<p class="note">Няма свързан рекламен акаунт. Отиди на <a href="#/ads-accounts">Акаунти</a>.</p>`
      : s.campaigns.length
        ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Кампания</th><th>Статус</th><th>Бюджет/ден</th><th>Разход</th><th>CTR</th><th>CPA</th><th>Продажби</th><th>ROAS</th><th>BE ROAS</th><th>Печалба</th><th>Продукт</th><th></th></tr>
          ${s.campaigns.map((c) => `<tr data-c="${c.platform}|${esc(c.id)}"><td><b>${esc(c.name)}</b><div class="note">${PL[c.platform]} · ${esc(c.objective || "")}</div></td><td>${ST(c.status)}${c.effective && c.effective !== c.status ? `<div class="note">${esc(c.effective)}</div>` : ""}</td>
            <td class="num">${c.budget.map((h) => fmt.num(h.dailyBudget)).join(" + ") || "—"}</td><td class="num">${fmt.num(c.spend)}</td><td class="num">${fmt.pct(c.ctr, 2)}</td><td class="num">${c.cpa ?? "—"}</td><td class="num">${c.purchases}</td>
            <td class="num ${c.breakEvenRoas && c.roas != null ? (c.roas >= c.breakEvenRoas ? "pos" : "neg") : ""}">${c.roas ?? "—"}</td><td class="num">${c.breakEvenRoas ?? "—"}</td><td class="num ${fmt.cls(c.profit)}">${c.profit == null ? "—" : fmt.num(c.profit)}</td>
            <td><select data-link="${c.platform}|${esc(c.id)}" style="max-width:170px">${prodOpts(c.productId)}</select></td>
            <td style="white-space:nowrap">${c.status === "ACTIVE" ? `<button class="chip" data-act="pause">❚❚</button>` : `<button class="chip" data-act="activate">▶ ПУСНИ</button>`} <button class="chip" data-act="budget">€</button></td></tr>`).join("")}</table></div>`
        : `<p class="note">Няма кампании в акаунта. Създай от <a href="#/ads-creatives">Криейтиви</a>.</p>`;
    const g = s.guard;
    $("#ac-guard", el).innerHTML = g
      ? `<div class="sub">${fmt.dt(g.at)} · днес ${money(g.spentDay, cur)} / ${money(g.capDay, cur)} · месец ${money(g.spentMonth, cur)} / ${money(g.capMonth, cur)}</div>
         <div class="sub"><b class="${g.level === "ok" ? "pos" : g.level === "warn" ? "warnc" : "neg"}">${{ ok: "в лимита", warn: "близо до лимита", stop: "ЛИМИТ — кампаниите са спрени", nocap: "няма зададен лимит" }[g.level]}</b></div>
         ${g.paused?.length ? `<div class="sub">${g.paused.map((p) => `${esc(p.name)}: ${esc(p.status)}`).join(" · ")}</div>` : ""}`
      : `<p class="note">Проверява се на всеки синхрон (15 мин.).</p>`;
    const o = s.optimize;
    $("#ac-opt-out", el).innerHTML = o
      ? `<div class="sub">${fmt.dt(o.at)}</div>${[...o.paused.map((p) => `<div class="item">❚❚ <b>${esc(p.name)}</b> — ${esc(p.reason)} <span class="tag">${esc(p.status)}</span></div>`), ...o.scale.map((p) => `<div class="item">▲ <b>${esc(p.name)}</b> ${p.from} → ${p.to}/ден <span class="tag">${esc(p.status)}</span></div>`), ...(o.experiments || []).map((x) => `<div class="item">🧪 ${esc(x.experiment)}: пауза ${esc(x.variant)} <span class="tag">${esc(x.status)}</span></div>`), ...o.notes.map((n) => `<div class="sub warnc">${esc(n)}</div>`)].join("") || '<p class="note">Няма промени.</p>'}`
      : `<p class="note">Правилата тичат на 60 мин., когато Marketing Engine е включен.</p>`;
  },
};

// ═══════════════════ CREATIVES & NEW CAMPAIGN ═══════════════════════

const creatives = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Криейтиви и нова кампания</h1><p>Варианти с различен ъгъл → A/B тест. Всеки текст минава проверка за рекламната политика (здравни твърдения, гаранции, фалшив недостиг, „преди/след“…). Кампанията се създава на пауза.</p></div></div>
      <div class="grid g3">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>ГЕНЕРАТОР</h2></header>
            <div class="form-grid"><div class="field full"><label>Продукт</label><select id="cr-prod"></select></div>
              <div class="field"><label>Платформа</label><select id="cr-plat"><option value="meta">Meta</option><option value="tiktok">TikTok</option></select></div>
              <div class="field"><label>Варианти</label><input id="cr-count" type="number" min="2" max="5" value="3" /></div>
              <div class="field full"><label>Бележки</label><input id="cr-notes" placeholder="напр. акцент върху подарък" /></div></div>
            <button class="btn small" id="cr-gen" style="margin-top:8px">✦ ГЕНЕРИРАЙ</button><div id="cr-extra" class="note" style="margin-top:8px"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">TXT</span><h2>РЪЧЕН ВАРИАНТ</h2></header>
            <div class="form-grid"><div class="field"><label>Етикет</label><input id="cm-label" placeholder="A · уют" /></div><div class="field"><label>CTA</label><select id="cm-cta"><option>SHOP_NOW</option><option>LEARN_MORE</option><option>ORDER_NOW</option><option>GET_OFFER</option></select></div>
              <div class="field full"><label>Основен текст</label><textarea id="cm-text" rows="3"></textarea></div>
              <div class="field"><label>Заглавие</label><input id="cm-head" /></div><div class="field"><label>Описание</label><input id="cm-desc" /></div>
              <div class="field full"><label>Изображение (https://)</label><input id="cm-img" placeholder="по желание" /></div></div>
            <div id="cm-check" class="note"></div>
            <button class="btn small" id="cm-save" style="margin-top:8px">+ ЗАПАЗИ</button></section>
        </div>
        <div class="stack span2">
          <section class="panel"><header class="panel-head"><span class="idx">LIB</span><h2>БИБЛИОТЕКА</h2><span class="note">избери 2–5 за A/B</span></header><div id="cr-list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">NEW</span><h2>НОВА META КАМПАНИЯ (НА ПАУЗА)</h2></header>
            <div class="form-grid"><div class="field"><label>Дневен бюджет</label><input id="nc-budget" type="number" step="1" value="10" /></div><div class="field"><label>Държава</label><input id="nc-country" value="BG" maxlength="2" /></div>
              <div class="field"><label>Възраст от</label><input id="nc-a1" type="number" value="18" /></div><div class="field"><label>до</label><input id="nc-a2" type="number" value="65" /></div></div>
            <button class="btn primary small" id="nc-go" style="margin-top:8px">⚑ СЪЗДАЙ (PAUSED)</button>
            <p class="note">Създава кампания за продажби → ad set (държава, възраст, оптимизация за покупка по Pixel) → по една реклама на вариант → A/B тест. Нужни са Page ID и Pixel ID, а продуктът — активен в Shopify. Пускаш я от Кампании.</p></section>
        </div>
      </div>`;
    $("#cr-prod", el).addEventListener("change", () => this.refresh(el));
    $("#cr-gen", el).addEventListener("click", async (e) => {
      const r = await withBusy(e.currentTarget, () => api("/ads/creatives/generate", { method: "POST", body: { productId: $("#cr-prod", el).value, platform: $("#cr-plat", el).value, count: Number($("#cr-count", el).value), notes: $("#cr-notes", el).value } }));
      $("#cr-extra", el).innerHTML = `<b>Видео сценарий:</b><div class="ticket-msg">${esc(r.videoScript)}</div><b>Промптове за изображения:</b>${r.imagePrompts.map((p) => `<div class="ticket-msg" style="cursor:copy" data-copy>${esc(p)}</div>`).join("")}`;
      toast(`${r.creatives.length} варианта · ${r.creatives.filter((c) => c.status === "blocked").length} спрени от проверката`, "ok");
      this.refresh(el);
    });
    $("#cr-extra", el).addEventListener("click", (e) => {
      const d = e.target.closest("[data-copy]");
      if (d) copyText(d.textContent, "Промптът е копиран");
    });
    let t;
    $("#cm-text", el).addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const r = await api("/ads/creatives/check", { method: "POST", body: { primaryText: $("#cm-text", el).value, headline: $("#cm-head", el).value, platform: $("#cr-plat", el).value } });
        $("#cm-check", el).innerHTML = r.issues.length ? r.issues.map((i) => `<div class="${i.level === "block" ? "neg" : "warnc"}">${i.level === "block" ? "✕" : "!"} ${esc(i.text)}</div>`).join("") : '<span class="pos">✓ без забележки</span>';
      }, 300);
    });
    $("#cm-save", el).addEventListener("click", async (e) => {
      const c = await withBusy(e.currentTarget, () => api("/ads/creatives", { method: "POST", body: { productId: $("#cr-prod", el).value || null, platform: $("#cr-plat", el).value, label: $("#cm-label", el).value, primaryText: $("#cm-text", el).value, headline: $("#cm-head", el).value, description: $("#cm-desc", el).value, cta: $("#cm-cta", el).value, image: $("#cm-img", el).value || null } }));
      toast(c.status === "ready" ? "Запазено." : "Запазено, но спряно от проверката за политика.", c.status === "ready" ? "ok" : "error");
      this.refresh(el);
    });
    $("#cr-list", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-del]");
      if (!b || !confirm("Изтриване на варианта?")) return;
      await api(`/ads/creatives/${b.dataset.del}`, { method: "DELETE" });
      this.refresh(el);
    });
    $("#nc-go", el).addEventListener("click", async (e) => {
      const ids = $$("#cr-list input[type=checkbox]:checked", el).map((x) => x.value);
      if (!ids.length) return toast("Избери поне един вариант.", "error");
      const r = await withBusy(e.currentTarget, () => api("/ads/campaigns", { method: "POST", body: { productId: $("#cr-prod", el).value, creativeIds: ids, dailyBudget: Number($("#nc-budget", el).value), country: $("#nc-country", el).value, ageMin: Number($("#nc-a1", el).value), ageMax: Number($("#nc-a2", el).value) } }));
      toast(r.status === "executed" ? `Кампанията е създадена на пауза${r.result.experiment ? " + A/B тест" : ""}.` : r.status, "ok");
    });
  },
  async refresh(el) {
    if (!this.products) this.products = (await api("/ads")).products;
    const sel = $("#cr-prod", el);
    if (!sel.options.length) sel.innerHTML = this.products.map((p) => `<option value="${p.id}">${esc(p.name)}${p.link ? "" : " (не е в Shopify)"}</option>`).join("") || "<option value=''>няма продукти</option>";
    const { creatives: list, aiEnabled } = await api(`/ads/creatives?productId=${encodeURIComponent(sel.value || "")}`);
    $("#cr-gen", el).disabled = !aiEnabled;
    $("#cr-gen", el).title = aiEnabled ? "" : "AI ядрото е офлайн (ANTHROPIC_API_KEY)";
    $("#cr-list", el).innerHTML = list.length
      ? `<div class="cr-grid">${list.map((c) => `<label class="cr-card ${c.status}"><div class="head"><span><input type="checkbox" value="${c.id}" ${c.status !== "ready" || c.platform !== "meta" ? "disabled" : ""}/> <b>${esc(c.label)}</b></span><span class="tag ${c.status === "ready" ? "ok" : "err"}">${c.status === "ready" ? PL[c.platform] : "спрян"}</span></div>
          ${c.hook ? `<div class="sub"><i>${esc(c.hook)}</i></div>` : ""}<div class="cr-text">${esc(c.primary_text)}</div><div class="sub"><b>${esc(c.headline)}</b> ${esc(c.description || "")} · ${esc(c.cta)} · ${esc(c.source)}</div>
          ${c.compliance?.issues?.length ? `<div class="sub">${c.compliance.issues.map((i) => `<span class="${i.level === "block" ? "neg" : "warnc"}">${esc(i.text)}</span>`).join("<br>")}</div>` : ""}
          <div style="text-align:right"><button class="chip" data-del="${c.id}">✕</button></div></label>`).join("")}</div>`
      : `<p class="note">Няма варианти за този продукт.</p>`;
  },
};

// ═══════════════════ A/B TESTS ═══════════════════════

const experiments = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>A/B тестове</h1><p>Варианти в един ad set се сравняват с двупропорционален z-тест (CTR или покупки на клик). Победител има само при значимост p &lt; 0.05 и достатъчно импресии — после губещите се спират.</p></div></div>
      <section class="panel"><div id="ab-list"></div></section>`;
    $("#ab-list", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-stop]");
      if (!b || !confirm("Спиране на теста? Рекламите остават както са.")) return;
      await api(`/ads/experiments/${b.dataset.stop}/stop`, { method: "POST" });
      this.refresh(el);
    });
  },
  async refresh(el) {
    const { experiments: list, minImpressions } = await api("/ads/experiments");
    $("#ab-list", el).innerHTML = list.length
      ? list.map((x) => {
          const r = x.live || x.result;
          return `<div class="item"><div class="head"><b>${esc(x.name)}</b><span><span class="tag ${x.status === "decided" ? "ok" : x.status === "running" ? "test" : ""}">${x.status === "decided" ? "решен" : x.status === "running" ? "тече" : "спрян"}</span> ${x.status === "running" ? `<button class="chip" data-stop="${x.id}">СПРИ</button>` : ""}</span></div>
            <div class="sub">${PL[x.platform]} · метрика ${x.metric === "ctr" ? "CTR (клик/импресия)" : "покупки/клик"} · мин. ${minImpressions} импресии на вариант · от ${fmt.dt(x.created_at)}</div>
            ${r ? `<div class="tbl-wrap"><table class="tbl"><tr><th>Вариант</th><th>Импресии</th><th>Кликове</th><th>Покупки</th><th>Разход</th><th>${x.metric === "ctr" ? "CTR" : "CVR"}</th></tr>
              ${r.stats.map((v) => `<tr class="${v.label === r.winner ? "best" : ""}"><td><b>${esc(v.label)}</b>${v.label === r.winner ? " 🏆" : ""}</td><td class="num">${v.impressions}</td><td class="num">${v.clicks}</td><td class="num">${v.purchases}</td><td class="num">${v.spend}</td><td class="num">${v.rate}%</td></tr>`).join("")}</table></div>
              <div class="sub">${r.tests.map((t) => `${esc(r.best)} vs ${esc(t.vs)}: z=${t.z}, p=${t.p}`).join(" · ")}${r.enough ? "" : ' · <span class="warnc">още няма достатъчно данни</span>'}</div>` : ""}</div>`;
        }).join("")
      : `<p class="note">Няма тестове. Създай кампания с 2+ варианта от Криейтиви.</p>`;
  },
};

// ═══════════════════ ACCOUNTS & RULES ═══════════════════════

const accounts = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Рекламни акаунти и правила</h1><p>Официалните API на Meta и TikTok. Токените се пазят криптирани на този компютър.</p></div></div>
      <div class="grid g2">
        <section class="panel"><header class="panel-head"><span class="idx">META</span><h2>META (FACEBOOK / INSTAGRAM)</h2><span id="ma-st"></span></header>
          <div class="form-grid"><div class="field full"><label>System User access token</label><input id="ma-token" type="password" /></div>
            <div class="field"><label>Ad account ID</label><input id="ma-acc" placeholder="act_1234567890" /></div><div class="field"><label>Page ID</label><input id="ma-page" /></div>
            <div class="field full"><label>Pixel ID</label><input id="ma-pixel" /></div></div>
          <div class="row-flex" style="margin-top:8px;gap:6px"><button class="btn small primary" id="ma-save">СВЪРЖИ</button><button class="btn small ghost" id="ma-del">ИЗКЛЮЧИ</button></div>
          <details style="margin-top:8px"><summary class="note" style="cursor:pointer;color:var(--cyan)">Откъде да ги взема?</summary><ol class="note" style="padding-left:18px">
            <li>business.facebook.com → Настройки → Потребители → <b>System users</b> → Add (Admin) → Assign assets: рекламния акаунт (Manage), страницата, пикселa.</li>
            <li>Generate token → приложение с продукт Marketing API → права <code>ads_management</code>, <code>ads_read</code>, <code>business_management</code>, <code>pages_read_engagement</code>.</li>
            <li>Ad account ID: Ads Manager (act_…). Pixel ID: Events Manager. Page ID: страницата › About.</li></ol></details></section>
        <section class="panel"><header class="panel-head"><span class="idx">TT</span><h2>TIKTOK</h2><span id="tt-st"></span></header>
          <div class="form-grid"><div class="field full"><label>Access token</label><input id="tt-token" type="password" /></div>
            <div class="field full"><label>Advertiser ID</label><input id="tt-adv" /></div></div>
          <div class="row-flex" style="margin-top:8px;gap:6px"><button class="btn small primary" id="tt-save">СВЪРЖИ</button><button class="btn small ghost" id="tt-del">ИЗКЛЮЧИ</button></div>
          <details style="margin-top:8px"><summary class="note" style="cursor:pointer;color:var(--cyan)">Откъде да ги взема?</summary><ol class="note" style="padding-left:18px">
            <li>business-api.tiktok.com → My Apps → Create (Marketing API) → права: Ad Account Management, Ads Management, Reporting.</li>
            <li>Authorize с рекламния акаунт → обмени auth_code за long-term access token.</li>
            <li>NEXORA чете, паузира ad group-и и сменя бюджета на кампании. Нови TikTok кампании (видео) — в TikTok Ads Manager.</li></ol></details></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">RUL</span><h2>ПРАВИЛА ПО ПЕЧАЛБА</h2><button class="chip" id="ru-save">ЗАПАЗИ</button></header>
        <div class="form-grid g4" id="ru-form"></div>
        <p class="note">Дневен/месечен лимит „Реклама“ е в Autopilot › Бюджети. Правилата важат само за кампании, свързани с продукт (иначе няма реална печалба, само сигнал).</p></section>`;
    const conn = (p, body) => async (e) => {
      const r = await withBusy(e.currentTarget, () => api(`/ads/connect/${p}`, { method: "POST", body: body() }));
      toast(`Свързан: ${r.name} (${r.currency})`, "ok");
      this.refresh(el);
    };
    $("#ma-save", el).addEventListener("click", conn("meta", () => ({ token: $("#ma-token", el).value, accountId: $("#ma-acc", el).value, pageId: $("#ma-page", el).value, pixelId: $("#ma-pixel", el).value })));
    $("#tt-save", el).addEventListener("click", conn("tiktok", () => ({ token: $("#tt-token", el).value, advertiserId: $("#tt-adv", el).value })));
    for (const p of ["meta", "tiktok"])
      $(`#${p === "meta" ? "ma" : "tt"}-del`, el).addEventListener("click", async () => {
        if (!confirm(`Изключване на ${PL[p]}? Токенът се изтрива от този компютър.`)) return;
        await api(`/ads/connect/${p}`, { method: "DELETE" });
        this.refresh(el);
      });
    $("#ru-save", el).addEventListener("click", async (e) => {
      const marketing = {};
      $$("#ru-form input", el).forEach((i) => (marketing[i.dataset.k] = Number(i.value)));
      await withBusy(e.currentTarget, () => api("/autopilot", { method: "PUT", body: { limits: { marketing } } }));
      toast("Правилата са запазени.", "ok");
    });
  },
  async refresh(el) {
    const s = await api("/ads");
    const stat = (p) => (s.connections[p].connected ? `<span class="tag ok">${esc(s.accounts[p]?.name || "свързан")}${s.accounts[p]?.currency ? ` · ${s.accounts[p].currency}` : ""}</span>${s.errors[p] ? ` <span class="tag err" title="${esc(s.errors[p].message)}">грешка</span>` : ""}` : '<span class="tag">не е свързан</span>');
    $("#ma-st", el).innerHTML = stat("meta");
    $("#tt-st", el).innerHTML = stat("tiktok");
    if (s.connections.meta.connected) {
      $("#ma-acc", el).value ||= s.connections.meta.accountId;
      $("#ma-page", el).value ||= s.connections.meta.pageId || "";
      $("#ma-pixel", el).value ||= s.connections.meta.pixelId || "";
    }
    if (s.connections.tiktok.connected) $("#tt-adv", el).value ||= s.connections.tiktok.advertiserId;
    const L = s.limits;
    const F = [["killSpendMultiple", "Спри без продажба при × break-even CPA", 0.1], ["minRoasFactor", "Спри при ROAS < BE ×", 0.05], ["scaleRoasFactor", "Предложи +бюджет при ROAS ≥ BE ×", 0.05], ["scaleStepPct", "Стъпка +бюджет %", 1], ["maxDailyBudgetPerCampaign", "Макс. дневен бюджет на кампания", 1], ["warnAtPct", "Предупреди при % от лимита", 5], ["defaultBreakEvenRoas", "BE ROAS без продукт", 0.1], ["minImpressionsAB", "A/B: мин. импресии на вариант", 100]];
    if (!$("#ru-form input", el)) $("#ru-form", el).innerHTML = F.map(([k, l, st]) => `<div class="field"><label>${l}</label><input type="number" step="${st}" data-k="${k}" value="${L[k]}" /></div>`).join("");
  },
};

export const adsViews = { ads: campaigns, "ads-creatives": creatives, "ads-ab": experiments, "ads-accounts": accounts };
