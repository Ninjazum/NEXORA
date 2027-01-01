// Trading › Jarvis Market Watch: the latest brief, alerts (news, volatility, limits, prop rules), upcoming news and settings.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const LVL = { alert: ["ВАЖНО", "err"], warn: ["ВНИМАНИЕ", "warn"], info: ["инфо", ""] };
const KIND = { news: "◷", volatility: "≋", regime: "⌁", alignment: "⇈", signal: "▶", risk: "⛨", prop: "◎", data: "⚠" };
const RISK = { low: ["нисък", "pos"], medium: ["среден", "warnc"], high: ["висок", "neg"] };
const hm = (t) => new Date(t).toTimeString().slice(0, 5);

export const watch = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Jarvis Market Watch</h1><p>Jarvis следи пазарите, новините от икономическия календар и сметката ти. <b>Правилата</b> пускат сигналите (работят и без AI). <b>AI</b> пише кратък брифинг, ако има кредити. Jarvis само наблюдава: <b>не отваря и не затваря сделки</b>.</p></div>
        <div class="actions"><button class="btn small" id="mw-ack">✓ ПРОЧЕТЕНИ</button><button class="btn primary small" id="mw-run">◉ ПРОВЕРИ СЕГА</button></div></div>
      <div class="kpis" id="mw-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">BRF</span><h2>БРИФИНГ</h2><span class="note" id="mw-brief-note"></span></header><div id="mw-brief"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CAL</span><h2>НОВИНИ · 24 Ч.</h2></header><div id="mw-news"></div></section>
      </div>
      <div class="grid g3" style="margin-top:14px">
        <section class="panel span2"><header class="panel-head"><span class="idx">ALR</span><h2>СИГНАЛИ</h2><span class="note">всеки сигнал се показва веднъж</span></header><div id="mw-alerts"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>НАСТРОЙКИ</h2><button class="chip" id="mw-save">ЗАПАЗИ</button></header><div id="mw-cfg"></div></section>
      </div>`;
    $("#mw-run", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/watch/run", { method: "POST" }));
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const j = await api(`/lab/jobs/${jobId}`).catch(() => null);
        if (j && ["done", "failed", "cancelled"].includes(j.status)) {
          if (j.status !== "done") toast(`Market Watch: ${j.last_error || j.status}`, "error");
          else if (j.result?.skipped) toast(j.result.skipped, "info");
          else toast(`Проверени ${j.result.scanned} пазара · ${j.result.alerts} нови сигнала · брифинг: ${j.result.brief === "ai" ? "AI" : "правила"}`, "ok");
          break;
        }
      }
      this.refresh(el);
    });
    $("#mw-ack", el).addEventListener("click", async (e) => {
      await withBusy(e.currentTarget, () => api("/watch/ack", { method: "POST" }));
      this.refresh(el);
    });
    $("#mw-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value, c = (id) => $(id, el).checked;
      await withBusy(e.currentTarget, async () => {
        await api("/watch/settings", { method: "PUT", body: { enabled: c("#mw-on"), ai: c("#mw-ai"), speak: c("#mw-speak"), notify: c("#mw-notify"), speakMin: v("#mw-smin"), newsLeadMin: +v("#mw-lead"), volSpike: +v("#mw-vol"), lossWarnPct: +v("#mw-loss"), briefEveryMin: +v("#mw-every"), maxAiPerDay: +v("#mw-maxai"), quietStart: v("#mw-q1"), quietEnd: v("#mw-q2") } });
        await api("/trading/config", { method: "PUT", body: { aiReview: c("#mw-veto") } });
      });
      toast("Настройките на Market Watch са запазени.", "ok");
      this.refresh(el);
    });
  },
  async refresh(el) {
    this.render(el, await api("/watch"));
  },
  render(el, s) {
    const S = s.settings, brief = s.briefs[0];
    const aiLine = !s.aiEnabled ? "AI офлайн — няма ключ" : s.ai.backoffUntil && s.ai.backoffUntil > Date.now() ? `AI на пауза до ${hm(s.ai.backoffUntil)}` : !S.ai ? "AI изключен" : `${s.ai.today} / ${s.ai.max} брифинга днес`;
    $("#mw-kpis", el).innerHTML = `
      <div class="kpi"><span>Наблюдение</span><b class="${S.enabled ? "pos" : ""}">${S.enabled ? "АКТИВНО" : "ИЗКЛЮЧЕНО"}</b><small>${s.lastRun ? `последно ${fmt.dt(s.lastRun.at)} · ${s.lastRun.scanned} пазара` : "още не е пускано"}</small></div>
      <div class="kpi"><span>Непрочетени</span><b class="${s.unread ? "warnc" : ""}">${s.unread}</b><small>важни и „внимание“</small></div>
      <div class="kpi"><span>Следваща новина</span><b>${s.upcoming[0] ? `${hm(s.upcoming[0].time)}` : "—"}</b><small>${s.upcoming[0] ? `${esc(s.upcoming[0].currency)} ${esc(s.upcoming[0].title)}` : "няма силни новини 24 ч."}</small></div>
      <div class="kpi"><span>AI брифинг</span><b class="${s.aiEnabled && S.ai && !(s.ai.backoffUntil > Date.now()) ? "pos" : ""}">${s.aiEnabled && S.ai ? "ВКЛ." : "ПРАВИЛА"}</b><small>${esc(aiLine)}</small></div>
      <div class="kpi"><span>Глас</span><b class="${S.speak && !s.quiet ? "pos" : ""}">${S.speak ? (s.quiet ? "ТИХИ ЧАСОВЕ" : "ГОВОРИ") : "БЕЗ ГЛАС"}</b><small>${S.speak ? `от ниво „${S.speakMin === "alert" ? "важно" : "внимание"}“ · тихо ${S.quietStart}–${S.quietEnd}` : "само на екрана"}</small></div>`;

    $("#mw-brief-note", el).textContent = brief ? `${brief.source === "ai" ? "AI" : "правила"} · ${fmt.dt(brief.at)}` : "";
    $("#mw-brief", el).innerHTML = brief
      ? `<div class="mw-brief"><div class="mw-headline"><span class="tag ${RISK[brief.risk]?.[1] === "neg" ? "err" : RISK[brief.risk]?.[1] === "warnc" ? "warn" : "ok"}">риск: ${RISK[brief.risk]?.[0] ?? esc(brief.risk)}</span><b>${esc(brief.headline)}</b><button class="chip" id="mw-say" title="Jarvis прочита брифинга">♫ ПРОЧЕТИ</button></div>
          <ul class="mw-bullets">${brief.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>
          ${brief.watch?.length ? `<div class="mw-watch">${brief.watch.map((w) => `<div><b>${esc(w.symbol)}</b><span>${esc(w.note)}</span></div>`).join("")}</div>` : ""}
          ${s.ai.lastError ? `<p class="note">AI брифингът не мина: ${esc(s.ai.lastError)} — показвам обобщение по правилата.</p>` : ""}</div>`
      : `<p class="note">Още няма брифинг. Натисни ПРОВЕРИ СЕГА.</p>`;
    $("#mw-say", el)?.addEventListener("click", () => {
      const j = window.__nexoraJarvis;
      const text = `${brief.headline} ${brief.bullets.slice(0, 3).join(". ")}`;
      if (j) j.speak(text).catch(() => toast("Гласът не е наличен.", "error"));
    });

    $("#mw-news", el).innerHTML = s.upcoming.length
      ? `<div class="mw-news">${s.upcoming.map((e) => `<div class="${e.exposed.length ? "exp" : ""}"><b>${hm(e.time)}</b><span><b>${esc(e.currency)}</b> ${esc(e.title)}<small>${e.inMin >= 0 ? `след ${e.inMin < 120 ? `${e.inMin} мин.` : `${Math.round(e.inMin / 60)} ч.`}` : "сега"} · ${e.symbols.map(esc).join(", ")}${e.exposed.length ? ` · <b class="neg">отворена позиция</b>` : ""}${e.forecast ? ` · прогн. ${esc(e.forecast)}` : ""}</small></span></div>`).join("")}</div>`
      : `<p class="note">Няма силни новини за твоите пазари в следващите 24 часа.</p>`;
    $("#mw-news", el).insertAdjacentHTML("beforeend", `<p class="note" style="margin-top:6px">Само новини със силно влияние за твоите пазари (ForexFactory).</p>`);

    $("#mw-alerts", el).innerHTML = s.alerts.length
      ? `<div class="mw-alerts">${s.alerts.map((a) => `<div class="mw-alert ${a.level} ${a.ack ? "ack" : ""}"><i>${KIND[a.kind] ?? "•"}</i><div><div><span class="tag ${LVL[a.level][1]}">${LVL[a.level][0]}</span> <b>${esc(a.title)}</b> <span class="note">${fmt.dt(a.at)}</span></div><div class="note">${esc(a.text)}</div></div></div>`).join("")}</div>`
      : `<p class="note">Няма сигнали. Jarvis проверява на всеки 15 минути.</p>`;

    if (!$("#mw-on", el)) {
      $("#mw-cfg", el).innerHTML = `
        <label class="switch"><input type="checkbox" id="mw-on" ${S.enabled ? "checked" : ""} /><i></i>Наблюдавай автоматично (на 15 мин.)</label>
        <label class="switch"><input type="checkbox" id="mw-ai" ${S.ai ? "checked" : ""} /><i></i>AI брифинг (харчи AI кредити)</label>
        <label class="switch"><input type="checkbox" id="mw-speak" ${S.speak ? "checked" : ""} /><i></i>Jarvis казва сигналите на глас</label>
        <label class="switch"><input type="checkbox" id="mw-notify" ${S.notify ? "checked" : ""} /><i></i>Важните сигнали — в Telegram / Discord</label>
        <label class="switch"><input type="checkbox" id="mw-veto" ${s.aiReview ? "checked" : ""} /><i></i>AI ревю на всеки сигнал за сделка (може само да откаже)</label>
        <div class="form-grid" style="margin-top:8px">
          <div class="field"><label>Глас от ниво</label><select id="mw-smin"><option value="warn" ${S.speakMin === "warn" ? "selected" : ""}>внимание + важно</option><option value="alert" ${S.speakMin === "alert" ? "selected" : ""}>само важно</option></select></div>
          <div class="field"><label>Новини: предупреди (мин.)</label><input id="mw-lead" type="number" min="10" max="360" value="${S.newsLeadMin}" /></div>
          <div class="field"><label>Волатилност ×</label><input id="mw-vol" type="number" step="0.1" min="1.2" max="5" value="${S.volSpike}" /></div>
          <div class="field"><label>Лимит на загуба: при %</label><input id="mw-loss" type="number" min="30" max="95" value="${S.lossWarnPct}" /></div>
          <div class="field"><label>AI брифинг на (мин.)</label><input id="mw-every" type="number" min="30" max="1440" value="${S.briefEveryMin}" /></div>
          <div class="field"><label>Макс. AI брифинга на ден</label><input id="mw-maxai" type="number" min="0" max="96" value="${S.maxAiPerDay}" /></div>
          <div class="field"><label>Тихо от</label><input id="mw-q1" type="time" value="${S.quietStart}" /></div>
          <div class="field"><label>Тихо до</label><input id="mw-q2" type="time" value="${S.quietEnd}" /></div>
        </div>
        <p class="note">AI получава само данните на NEXORA: скенер, календар, сметка. Не чете новинарски статии и няма право да търгува.</p>`;
    }
  },
};
