// NEXORA Autopilot — central control of the autonomous engines, approvals, budgets, jobs and the execution log.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const MODE_LABEL = { manual: "MANUAL", assisted: "ASSISTED", autonomous: "AUTONOMOUS" };
const MODE_DESC = {
  manual: "Нищо не се изпълнява само. Само твоите действия.",
  assisted: "Анализите текат сами; всяко действие с външен ефект чака твоето одобрение.",
  autonomous: "Действията в рамките на лимитите се изпълняват сами; всичко извън тях чака одобрение.",
};
const STATUS_TAG = { pending: "warn", approved: "test", rejected: "err", expired: "", executed: "ok", failed: "err", queued: "test", running: "warn", done: "ok", cancelled: "" };
const JOB_LABEL = { "playbook.run": "Playbook", "shopify.sync": "Shopify синхрон", "shopify.sync.store": "Shopify (webhook)", "competitors.due": "Конкуренти", "fulfillment.scan": "Сканиране на поръчки", "fulfillment.reconcile": "Сверка с доставчика", "approval.execute": "Изпълнение на одобрение", "commerce.hunt": "Product Hunter", "commerce.pipeline": "Product Pipeline", "commerce.inventory": "Наличности", "commerce.reprice": "Ценови правила", "support.triage": "Support triage", "trading.runner": "Strategy Runner", "trading.reconcile": "Сверка на позициите", "trading.scan": "Скенер", "calendar.refresh": "Календар", "lab.validate": "Strategy Lab" };

function syncChrome(s) {
  const b = document.getElementById("appr-badge");
  if (b) {
    b.hidden = !s.approvals.pending.length;
    b.textContent = s.approvals.pending.length;
  }
  document.body.classList.toggle("emergency", s.policy.emergency.active);
}
api("/autopilot").then(syncChrome).catch(() => {});

const ago = (ts) => {
  const s = Math.round((ts - Date.now()) / 1000);
  const a = Math.abs(s);
  const t = a < 60 ? `${a} с` : a < 3600 ? `${Math.round(a / 60)} мин` : `${Math.round(a / 3600)} ч`;
  return s >= 0 ? `след ${t}` : `преди ${t}`;
};

function approvalItem(a, actions = true) {
  const d = a.details || {};
  const facts = Object.entries(d).filter(([k]) => k !== "reason").map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(" · ");
  return `<div class="item appr" data-appr="${a.id}">
    <div class="head"><b>${esc(a.title)}</b><span class="tag ${STATUS_TAG[a.status] || ""}">${esc(a.status)}</span></div>
    <div class="sub">${esc(a.engine)} · ${esc(a.requested_by || "")} · ${fmt.dt(a.created_at)}${a.status === "pending" ? ` · изтича ${ago(a.expires_at)}` : ""}${a.amount ? ` · <b data-private>${a.amount} ${a.currency || ""}</b>` : ""}</div>
    ${d.reason ? `<div class="sub warnc">${esc(d.reason)}</div>` : ""}
    ${facts ? `<div class="sub" data-private>${esc(facts)}</div>` : ""}
    ${a.result ? `<div class="sub">${esc(JSON.stringify(a.result)).slice(0, 220)}</div>` : ""}
    ${actions && a.status === "pending" ? `<div class="row-flex" style="margin-top:6px;justify-content:flex-end"><button class="btn small ok" data-decide="1" style="flex:none">✓ ОДОБРИ</button><button class="btn small danger" data-decide="0" style="flex:none">✕ ОТКАЖИ</button></div>` : ""}
  </div>`;
}

async function decide(e) {
  const b = e.target.closest("[data-decide]");
  if (!b) return false;
  const id = b.closest("[data-appr]").dataset.appr;
  await withBusy(b, () => api(`/autopilot/approvals/${id}`, { method: "POST", body: { approve: b.dataset.decide === "1" } }));
  toast(b.dataset.decide === "1" ? "Одобрено — изпълнява се през опашката." : "Отказано.", b.dataset.decide === "1" ? "ok" : "info");
  return true;
}

// ═══════════════════ CONTROL ═══════════════════════

const autopilot = {
  mount(el) {
    el.innerHTML = `
      <div class="ap-hero">
        <div>
          <div class="ap-title">NEXORA AUTOPILOT</div>
          <div class="ap-sub">Autonomous Business Control</div>
          <div class="ap-modes" id="ap-modes">${["manual", "assisted", "autonomous"].map((m) => `<button data-mode="${m}">${MODE_LABEL[m]}</button>`).join("")}</div>
          <p class="note" id="ap-mode-desc"></p>
        </div>
        <div class="ap-stats" id="ap-stats"></div>
        <div class="ap-stop">
          <button class="ap-stop-btn" id="ap-stop">EMERGENCY<br>STOP</button>
          <label class="switch" style="font-size:11.5px"><input type="checkbox" id="ap-close" /><i></i>затвори и MT5 позициите</label>
        </div>
      </div>
      <div id="ap-emergency"></div>
      <div class="ap-engines" id="ap-engines"></div>
      <div class="grid g3" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">€</span><h2>БЮДЖЕТИ</h2><button class="chip" id="ap-save-budgets">ЗАПАЗИ</button></header><div id="ap-budgets"></div>
          <p class="note">Твърди лимити — важат и за твоите кликове. AI не може да ги вдига.</p></section>
        <section class="panel"><header class="panel-head"><span class="idx">⚖</span><h2>ЛИМИТИ</h2><button class="chip" id="ap-save-limits">ЗАПАЗИ</button></header><div id="ap-limits"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">⏱</span><h2>ГРАФИЦИ</h2></header><div id="ap-schedules" class="list" style="max-height:330px;overflow:auto"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">✋</span><h2>ЧАКАЩИ ОДОБРЕНИЯ</h2><a class="chip" href="#/approvals">ВСИЧКИ →</a></header><div id="ap-pending" class="list"></div></section>`;

    $("#ap-modes", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-mode]");
      if (!b) return;
      if (b.dataset.mode === "autonomous" && !confirm("Глобален режим AUTONOMOUS?\n\nДвигателите в autonomous ще изпълняват действия сами в рамките на бюджетите и лимитите. Търговията остава paper/демо.")) return;
      this.render(el, await api("/autopilot", { method: "PUT", body: { globalMode: b.dataset.mode } }));
    });
    $("#ap-stop", el).addEventListener("click", async (e) => {
      const s = this.state;
      if (s.policy.emergency.active) {
        if (!confirm("Възобновяване на Autopilot?\n\nТърговията остава спряна — включваш я ръчно от Risk Manager.")) return;
        this.render(el, await withBusy(e.currentTarget, () => api("/autopilot/resume", { method: "POST" })));
        return;
      }
      const reason = prompt("EMERGENCY STOP — причина (по желание):", "ръчно");
      if (reason === null) return;
      await withBusy(e.currentTarget, () => api("/autopilot/emergency", { method: "POST", body: { reason, closePositions: $("#ap-close", el).checked } }));
      toast("EMERGENCY STOP: всичко автоматично е спряно.", "error");
      this.refresh(el);
    });
    $("#ap-engines", el).addEventListener("change", async (e) => {
      const card = e.target.closest("[data-engine]");
      if (!card) return;
      const id = card.dataset.engine;
      const patch = e.target.matches("[data-k=enabled]") ? { enabled: e.target.checked } : { mode: e.target.value };
      if (patch.mode === "autonomous" && !confirm(`${this.state.engines.find((x) => x.id === id).name} в AUTONOMOUS?`)) return this.render(el, this.state);
      this.render(el, await api("/autopilot", { method: "PUT", body: { engines: { [id]: patch } } }));
    });
    $("#ap-save-budgets", el).addEventListener("click", async (e) => {
      const budgets = {};
      $$("[data-budget]", el).forEach((row) => (budgets[row.dataset.budget] = { daily: Number($("[data-f=daily]", row).value), monthly: Number($("[data-f=monthly]", row).value) }));
      this.render(el, await withBusy(e.currentTarget, () => api("/autopilot", { method: "PUT", body: { budgets } })));
      toast("Бюджетите са запазени.", "ok");
    });
    $("#ap-save-limits", el).addEventListener("click", async (e) => {
      const f = { minMarginPct: Number($("#lim-margin", el).value), maxOrderCost: Number($("#lim-cost", el).value), minOrderAgeMin: Number($("#lim-age", el).value) };
      const pricing = { maxChangePct: Number($("#lim-pchg", el).value), minMarginPct: Number($("#lim-pmargin", el).value) };
      const support = { autoRefundMax: Number($("#lim-refund", el).value), refundWindowDays: Number($("#lim-window", el).value) };
      this.render(el, await withBusy(e.currentTarget, () => api("/autopilot", { method: "PUT", body: { limits: { fulfillment: f, pricing, support } } })));
      toast("Лимитите са запазени.", "ok");
    });
    $("#ap-schedules", el).addEventListener("change", async (e) => {
      const row = e.target.closest("[data-sched]");
      if (!row) return;
      const body = e.target.matches("[type=checkbox]") ? { enabled: e.target.checked } : e.target.matches("[type=time]") ? { time: e.target.value } : { everyMin: Number(e.target.value) };
      await api(`/autopilot/schedules/${encodeURIComponent(row.dataset.sched)}`, { method: "PUT", body }).catch((err) => toast(err.message, "error"));
      this.refresh(el);
    });
    $("#ap-schedules", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-runsched]");
      if (!b) return;
      await withBusy(b, () => api(`/autopilot/schedules/${encodeURIComponent(b.dataset.runsched)}/run`, { method: "POST" }));
      toast("Добавено в опашката.", "ok");
    });
    $("#ap-pending", el).addEventListener("click", async (e) => {
      if (await decide(e)) this.refresh(el);
    });
  },
  async refresh(el) {
    this.render(el, await api("/autopilot"));
  },
  render(el, s) {
    this.state = s;
    syncChrome(s);
    const p = s.policy;
    const em = p.emergency.active;
    $$("#ap-modes button", el).forEach((b) => b.classList.toggle("on", b.dataset.mode === p.globalMode));
    $("#ap-mode-desc", el).textContent = `Глобален таван: ${MODE_DESC[p.globalMode]} Двигател не може да е над глобалния режим.`;
    const enabled = s.engines.filter((e) => e.enabled).length;
    const js = s.jobs.stats;
    $("#ap-stats", el).innerHTML = `
      <div><span>Активни двигатели</span><b>${enabled} / ${s.engines.length}</b></div>
      <div><span>Режим</span><b>${em ? "STOP" : MODE_LABEL[p.globalMode]}</b></div>
      <div><span>Чакат одобрение</span><b class="${s.approvals.pending.length ? "warnc" : ""}">${s.approvals.pending.length}</b></div>
      <div><span>Задачи 24 ч.</span><b>${js.done || 0} ✓ · ${js.failed || 0} ✕ · ${(js.queued || 0) + (js.running || 0)} ⏳</b></div>`;
    const stop = $("#ap-stop", el);
    stop.innerHTML = em ? "▶ RESUME<br>AUTOPILOT" : "EMERGENCY<br>STOP";
    stop.classList.toggle("resume", em);
    $("#ap-emergency", el).innerHTML = em ? `<div class="dc-warning ap-em">🛑 EMERGENCY STOP е активен от ${fmt.dt(p.emergency.at)} — ${esc(p.emergency.reason || "")}. Всички автоматични действия и задачи са спрени; търговията е спряна.</div>` : "";
    $("#ap-engines", el).innerHTML = s.engines.map((e) => `
      <section class="panel ap-engine ${e.enabled ? "on" : ""}" data-engine="${e.id}">
        <header class="panel-head"><h2>${esc(e.name)}</h2><label class="switch"><input type="checkbox" data-k="enabled" ${e.enabled ? "checked" : ""}/><i></i></label></header>
        <p class="note" style="margin:0 0 8px">${esc(e.desc)}</p>
        <div class="row-flex"><select data-k="mode">${["manual", "assisted", "autonomous"].map((m) => `<option value="${m}" ${m === e.mode ? "selected" : ""}>${MODE_LABEL[m]}</option>`).join("")}</select></div>
        <div class="ap-eff">ефективно: <b class="${e.effective === "autonomous" ? "pos" : e.effective === "assisted" ? "warnc" : ""}">${MODE_LABEL[e.effective]}</b>${e.effective !== e.mode && e.enabled ? ` <span class="note">(таван: глобален режим${em ? " / STOP" : ""})</span>` : ""}</div>
        ${e.id === "trading" ? `<div class="note">Изпълнение: <b>${s.live.trading === "mt5demo" ? "MT5 демо" : s.live.trading === "paper" ? "paper" : "само известия"}</b>${s.live.tradingHalted ? ' · <span class="neg">търговията е спряна</span>' : ""} · реални акаунти: <b class="neg">блокирани</b></div>` : ""}
        ${e.id === "marketing" ? `<div class="note warnc">Meta/TikTok Ads не са свързани — двигателят прави само планове и текстове.</div>` : ""}
        ${e.id === "fulfillment" ? `<div class="note">CJ поръчките се създават неплатени; плащането остава при теб в CJ.</div>` : ""}
      </section>`).join("");
    $("#ap-budgets", el).innerHTML = s.budgets.map((b) => {
      const pct = b.daily ? Math.min(100, (b.usage.day / b.daily) * 100) : 0;
      return `<div class="ap-budget" data-budget="${b.id}"><div class="head"><b>${esc(b.label)}</b><span class="note" data-private>днес ${b.usage.day.toFixed(2)} · месец ${b.usage.month.toFixed(2)} ${b.currency}</span></div>
        <div class="meter ${pct > 75 ? "high" : pct > 45 ? "mid" : ""}" style="margin:4px 0"><div class="bar"><i style="width:${pct}%"></i></div></div>
        <div class="row-flex"><label class="note" style="flex:none">ден</label><input data-f="daily" type="number" min="0" step="1" value="${b.daily}" /><label class="note" style="flex:none">месец</label><input data-f="monthly" type="number" min="0" step="1" value="${b.monthly}" /></div></div>`;
    }).join("");
    const L = p.limits.fulfillment;
    $("#ap-limits", el).innerHTML = `<div class="form-grid">
      <div class="field"><label>Мин. марж %</label><input id="lim-margin" type="number" step="1" value="${L.minMarginPct}" /></div>
      <div class="field"><label>Макс. себестойност на поръчка $</label><input id="lim-cost" type="number" step="1" value="${L.maxOrderCost}" /></div>
      <div class="field full"><label>Изчакай преди изпращане (мин.)</label><input id="lim-age" type="number" step="1" value="${L.minOrderAgeMin}" /></div>
      <div class="field"><label>Цени: макс. промяна %</label><input id="lim-pchg" type="number" step="1" value="${p.limits.pricing.maxChangePct}" /></div>
      <div class="field"><label>Цени: мин. марж %</label><input id="lim-pmargin" type="number" step="1" value="${p.limits.pricing.minMarginPct}" /></div>
      <div class="field"><label>Авто възстановяване до</label><input id="lim-refund" type="number" step="1" value="${p.limits.support.autoRefundMax}" /></div>
      <div class="field"><label>Срок за възстановяване (дни)</label><input id="lim-window" type="number" step="1" value="${p.limits.support.refundWindowDays}" /></div></div>
      <p class="note">В AUTONOMOUS: всичко извън тези лимити отива за одобрение. Неплатени поръчки никога не се изпращат. Възстановяване 0 = винаги с одобрение.</p>`;
    $("#ap-schedules", el).innerHTML = s.schedules.map((x) => `<div class="item" data-sched="${esc(x.id)}"><div class="head"><b>${esc(x.label)}</b><label class="switch"><input type="checkbox" ${x.enabled ? "checked" : ""}/><i></i></label></div>
      <div class="row-flex" style="margin-top:4px"><span class="note" style="flex:none">${esc(x.engine)} ·</span>${x.kind === "daily" ? `<input type="time" value="${x.time}" style="max-width:110px" />` : `<span class="note" style="flex:none">на всеки</span><input type="number" min="1" value="${x.every_min}" style="max-width:70px" /><span class="note" style="flex:none">мин.</span>`}<button class="chip" data-runsched="${esc(x.id)}" style="flex:none">▶ СЕГА</button></div>
      <div class="sub">последно: ${x.last_run ? fmt.dt(x.last_run) : "—"}</div></div>`).join("") || `<div class="note">Няма графици.</div>`;
    $("#ap-pending", el).innerHTML = s.approvals.pending.map((a) => approvalItem(a)).join("") || `<div class="note">Няма чакащи одобрения.</div>`;
  },
};

// ═══════════════════ APPROVALS & LOG ═══════════════════════

const approvals = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Одобрения и журнал</h1><p>Всичко, което Autopilot е поискал, направил, пропуснал или блокирал — запазено в базата и след рестарт. Одобреното се изпълнява през опашката, точно веднъж.</p></div></div>
      <div class="grid g2">
        <div class="stack">
          <section class="panel" id="apr-unknown-panel" hidden><header class="panel-head"><span class="idx">!</span><h2>НЕИЗВЕСТЕН ИЗХОД СЛЕД СРИВ</h2></header>
            <p class="note">NEXORA спря, докато тези действия се изпълняваха. Външната система може вече да ги е изпълнила — затова не се повтарят сами. Провери (CJ, Shopify, Ads Manager) и избери.</p>
            <div id="apr-unknown" class="list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">✋</span><h2>ЧАКАЩИ</h2></header><div id="apr-pending" class="list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">✓</span><h2>РЕШЕНИ</h2></header><div id="apr-recent" class="list" style="max-height:360px;overflow:auto"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">⏳</span><h2>ФОНОВИ ЗАДАЧИ</h2></header><div class="tbl-wrap" id="apr-jobs" style="max-height:360px"></div></section>
        </div>
        <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>ЖУРНАЛ НА ИЗПЪЛНЕНИЕТО</h2></header><div class="tbl-wrap" id="apr-log" style="max-height:78vh"></div></section>
      </div>`;
    el.addEventListener("click", async (e) => {
      if (await decide(e)) return this.refresh(el);
      const u = e.target.closest("[data-unknown]");
      if (u) {
        const outcome = u.dataset.outcome;
        if (!confirm(outcome === "done" ? "Потвърждаваш, че действието Е изпълнено във външната система? Няма да се повтори." : "Потвърждаваш, че действието НЕ е изпълнено? Следващият опит ще го изпълни.")) return;
        await withBusy(u, () => api("/autopilot/unknown/resolve", { method: "POST", body: { key: u.dataset.unknown, outcome } }));
        return this.refresh(el);
      }
      const j = e.target.closest("[data-job]");
      if (j) {
        await api(`/autopilot/jobs/${j.dataset.job}/${j.dataset.op}`, { method: "POST" });
        this.refresh(el);
      }
    });
  },
  async refresh(el) {
    const s = await api("/autopilot");
    syncChrome(s);
    $("#apr-pending", el).innerHTML = s.approvals.pending.map((a) => approvalItem(a)).join("") || `<div class="note">Няма чакащи одобрения.</div>`;
    $("#apr-unknown-panel", el).hidden = !s.unknown?.length;
    $("#apr-unknown", el).innerHTML = (s.unknown || []).map((u) => `<div class="item"><div class="head"><b>${esc(u.title || u.actionId)}</b><span class="tag warn">неизвестно</span></div><div class="sub">${fmt.dt(u.at)}</div>
      <div class="row-flex" style="gap:6px;justify-content:flex-end;margin-top:6px"><button class="btn small ok" data-unknown="${esc(u.key)}" data-outcome="done" style="flex:none">✓ ИЗПЪЛНЕНО Е</button><button class="btn small" data-unknown="${esc(u.key)}" data-outcome="retry" style="flex:none">⟳ НЕ Е — ПОВТОРИ</button></div></div>`).join("");
    $("#apr-recent", el).innerHTML = s.approvals.recent.map((a) => approvalItem(a, false)).join("") || `<div class="note">—</div>`;
    $("#apr-jobs", el).innerHTML = `<table class="tbl"><thead><tr><th>Задача</th><th>Източник</th><th>Статус</th><th>Опити</th><th>Кога</th><th></th></tr></thead><tbody>${s.jobs.recent.map((j) => `<tr><td>${esc(JOB_LABEL[j.type] || j.type)}${j.payload?.id ? ` <span class="note">${esc(j.payload.id)}</span>` : ""}</td><td class="muted">${esc(j.source || "")}</td><td><span class="tag ${STATUS_TAG[j.status] || ""}">${j.status}</span>${j.last_error ? `<div class="note neg">${esc(j.last_error).slice(0, 90)}</div>` : ""}</td><td class="num">${j.attempts}/${j.max_attempts}</td><td class="muted">${fmt.dt(j.finished_at || j.started_at || j.created_at)}</td><td>${j.status === "failed" || j.status === "cancelled" ? `<button class="chip" data-job="${j.id}" data-op="retry">↻</button>` : j.status === "queued" ? `<button class="chip" data-job="${j.id}" data-op="cancel">✕</button>` : ""}</td></tr>`).join("")}</tbody></table>`;
    $("#apr-log", el).innerHTML = `<table class="tbl"><thead><tr><th>Време</th><th>Двигател</th><th>Действие</th><th>Статус</th><th>Съобщение</th></tr></thead><tbody>${s.log.map((l) => `<tr><td class="muted">${fmt.dt(l.ts)}</td><td class="muted">${esc(l.engine || "")}</td><td>${esc(l.action || "")}</td><td><span class="tag ${({ done: "ok", executed: "ok", failed: "err", blocked: "err", stop: "err", approval: "warn", skipped: "", approved: "test", rejected: "err", retry: "warn", resume: "ok" })[l.status] || ""}">${esc(l.status)}</span></td><td data-private>${esc(l.message)}</td></tr>`).join("") || `<tr><td class="muted" colspan="5">Журналът е празен.</td></tr>`}</tbody></table>`;
  },
};

export const autopilotViews = { autopilot, approvals };
