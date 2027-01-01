// Shop › Product Launch: one product from idea to a measured ad test, step by step, with what it waits for.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const STATUS = { running: ["работи", "ok"], waiting_user: ["чака теб", "warn"], waiting_approval: ["чака одобрение", "warn"], blocked: ["блокирано", "err"], done: ["приключено", ""], failed: ["спряно", "err"], cancelled: ["отказано", ""] };
const OUTCOME = { winner: ["🏆 winner", "pos"], promising: ["обещаващ", "pos"], loser: ["не мина", "neg"] };
const LINK = { market: "#/research", supplier: "#/suppliers", economics: "#/autopilot", content: "#/marketing", draft: "#/approvals", creatives: "#/ads-creatives", live: "#/stores", campaign: "#/ads-accounts", activate: "#/approvals", monitor: "#/ads", decide: "#/approvals" };

export const launch = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Пускане на продукт</h1><p>Launch Engine води един продукт през целия път: <b>пазар → доставчик → икономика → страница → Shopify чернова → рекламни варианти → пускане → кампания → тест → решение</b>. Всяка стъпка се пази и продължава след рестарт. Всяко външно действие минава през Autopilot с неговите одобрения и лимити. <b>Продуктът го правиш ACTIVE ти в Shopify</b>, а харченето на реклама започва само след твоето одобрение. Губещ тест се спира сам.</p></div></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">NEW</span><h2>НОВО ПУСКАНЕ</h2></header><div id="ln-new"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ПРАВИЛА НА ТЕСТА</h2><button class="chip" id="ln-save">ЗАПАЗИ</button></header><div id="ln-cfg"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">RUN</span><h2>ПУСКАНИЯ</h2><span class="note">всяко се движи само на 10 мин. и веднага след твое одобрение</span></header><div id="ln-list"></div></section>`;
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const id = b.dataset.id;
      if (b.dataset.act === "start") {
        const productId = $("#ln-product", el).value || null;
        const r = await withBusy(b, () => api("/launch", { method: "POST", body: { productId } }));
        toast(`Пускането на „${r.name}“ започна.`, "ok");
      } else if (b.dataset.act === "advance") {
        await withBusy(b, () => api(`/launch/${id}/advance`, { method: "POST" }));
        toast("Проверявам отново…", "info");
      } else if (b.dataset.act === "cancel") {
        if (!confirm("Да спра ли пускането? Ако кампанията харчи, тя се спира на пауза.")) return;
        await withBusy(b, () => api(`/launch/${id}/cancel`, { method: "POST" }));
      } else if (b.dataset.act === "log") {
        $(`#ln-log-${id}`, el)?.toggleAttribute("hidden");
        return;
      }
      setTimeout(() => this.refresh(el), 800);
    });
    $("#ln-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value;
      await withBusy(e.currentTarget, () => api("/launch/settings", { method: "PUT", body: { minConfidence: +v("#ln-conf"), minMarginPct: +v("#ln-margin"), testDailyBudget: +v("#ln-daily"), testDays: +v("#ln-days"), maxTestSpend: +v("#ln-max"), earlyStopCpaX: +v("#ln-early"), scaleFactor: +v("#ln-scale"), country: v("#ln-country").toUpperCase() } }));
      toast("Правилата на теста са запазени (за новите пускания).", "ok");
    });
  },
  async refresh(el) {
    this.render(el, await api("/launch"));
  },
  render(el, d) {
    const S = d.settings;
    const cand = d.candidates.sort((a, b) => b.score - a.score);
    $("#ln-new", el).innerHTML = `
      <div class="row-flex" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
        <div class="field" style="flex:1;min-width:260px"><label>Продукт</label><select id="ln-product"><option value="">Най-добрият кандидат (автоматично)</option>${cand.map((p) => `<option value="${p.id}" ${p.supplier ? "" : "disabled"}>${esc(p.name)} · ${p.score} · данни ${p.confidence}%${p.supplier ? "" : " · без доставчик"}</option>`).join("")}</select></div>
        <button class="btn primary" data-act="start">🚀 ЗАПОЧНИ</button>
      </div>
      <p class="note">Тестът ще е до ${S.testDailyBudget} €/ден за ${S.testDays} дни, най-много ${S.maxTestSpend} €. Спира сам, ако похарчи ${S.earlyStopCpaX}× break-even CPA без поръчка или стигне лимита без печалба. Увеличение на бюджета за winner е винаги с одобрение.</p>`;

    if (!$("#ln-conf", el)) {
      $("#ln-cfg", el).innerHTML = `<div class="form-grid">
        <div class="field"><label>Мин. увереност в данните %</label><input id="ln-conf" type="number" min="0" max="100" value="${S.minConfidence}" /></div>
        <div class="field"><label>Мин. нетен марж %</label><input id="ln-margin" type="number" min="0" max="90" value="${S.minMarginPct}" /></div>
        <div class="field"><label>Тест: € на ден</label><input id="ln-daily" type="number" min="1" value="${S.testDailyBudget}" /></div>
        <div class="field"><label>Тест: дни</label><input id="ln-days" type="number" min="2" max="60" value="${S.testDays}" /></div>
        <div class="field"><label>Макс. разход на теста €</label><input id="ln-max" type="number" min="1" value="${S.maxTestSpend}" /></div>
        <div class="field"><label>Ранен стоп: × break-even CPA</label><input id="ln-early" type="number" step="0.5" min="1" max="10" value="${S.earlyStopCpaX}" /></div>
        <div class="field"><label>Winner: бюджет ×</label><input id="ln-scale" type="number" step="0.1" min="1.1" max="3" value="${S.scaleFactor}" /></div>
        <div class="field"><label>Държава</label><input id="ln-country" maxlength="2" value="${esc(S.country)}" /></div>
      </div><p class="note">Дневният бюджет не може да е над лимита „Реклама“ и лимита за една кампания в Autopilot.</p>`;
    }

    $("#ln-list", el).innerHTML = d.launches.length
      ? d.launches.map((l) => {
          const at = d.stages.indexOf(l.stage);
          const st = STATUS[l.status] || [l.status, ""];
          const out = l.data.outcome ? OUTCOME[l.data.outcome] : null;
          const res = l.data.result;
          return `<div class="ln-card ${l.status}">
            <div class="ln-head"><b>${esc(l.name)}</b><span class="tag ${st[1]}">${st[0]}</span>${out ? `<span class="${out[1]}"><b>${out[0]}</b></span>` : ""}<span class="note">${fmt.dt(l.created_at)}</span>
              <span class="ln-actions">${["running", "waiting_user", "waiting_approval", "blocked"].includes(l.status) ? `<button class="chip" data-act="advance" data-id="${l.id}">⟳ ПРОВЕРИ</button><button class="chip" data-act="cancel" data-id="${l.id}">■ СПРИ</button>` : ""}<button class="chip" data-act="log" data-id="${l.id}">☰ ДНЕВНИК</button></span></div>
            <div class="ln-steps">${d.stages.map((s, i) => `<div class="${i < at || l.status === "done" ? "done" : i === at ? (["failed", "cancelled"].includes(l.status) ? "fail" : "now") : ""}" title="${esc(d.labels[s])}"><i></i><span>${esc(d.labels[s])}</span></div>`).join("")}</div>
            ${l.data.waiting && !["done", "failed", "cancelled"].includes(l.status) ? `<div class="ln-wait">${l.status === "waiting_approval" ? "⏳" : l.status === "blocked" ? "⚠" : "👉"} ${esc(l.data.waiting)} <a href="${LINK[l.stage] || "#/launch"}">отвори →</a></div>` : ""}
            ${l.data.failReason ? `<div class="ln-wait neg">✕ ${esc(l.data.failReason)}</div>` : ""}
            ${l.data.economics ? `<div class="ln-eco"><span>цена <b>${fmt.eur(l.data.economics.price)}</b></span><span>марж <b>${l.data.economics.marginPct}%</b></span><span>break-even CPA <b>${fmt.eur(l.data.economics.breakEvenCpa)}</b></span><span>тест <b>${l.data.dailyBudget} €/ден · до ${l.data.maxSpend} €</b></span></div>` : ""}
            ${res ? `<div class="ln-eco"><span>ден <b>${res.days}</b></span><span>поръчки <b>${res.orders}</b></span><span>оборот <b>${fmt.eur(res.revenue)}</b></span><span>реклама <b>${fmt.eur(res.adSpend)}</b></span><span>реална печалба <b class="${fmt.cls(res.profit)}">${fmt.eur(res.profit)}</b></span>${res.roas != null ? `<span>ROAS <b>${res.roas}</b></span>` : ""}</div>` : ""}
            <div class="ln-log" id="ln-log-${l.id}" hidden>${[...l.events].reverse().map((e) => `<div class="${e.level}"><span class="note">${fmt.dt(e.at)}</span> <b>${esc(d.labels[e.stage] || e.stage)}</b> · ${esc(e.text)}</div>`).join("")}</div>
          </div>`;
        }).join("")
      : `<p class="note">Още няма пускания. Избери продукт с CJ доставчик и натисни ЗАПОЧНИ.</p>`;
  },
};
