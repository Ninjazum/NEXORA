// Контрол › Мрежа и офлайн: every remote host NEXORA connected to (and from which module), whether "strict-offline"
// is blocking now, what the browser page would load from the internet, and the offline drill — proof of what works
// without the internet and that nothing gets out.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const RES = { works: ["работи офлайн", "ok"], refused: ["отказва чисто (иска интернет)", ""], failed: ["не работи", "err"], unexpected: ["ИЗЛЕЗЕ НАВЪН", "err"] };

export const netguard = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Мрежа и офлайн</h1><p>Всяка връзка на NEXORA към интернет се записва тук: <b>към кой адрес, колко пъти и от кой модул</b>. В режим <b>„строго офлайн“</b> (Nexora › AI Gateway) всяка такава връзка се блокира — не само за AI, а за целия NEXORA: ботовете, пазарните данни, синхронизациите. Локалните адреси (MT5 мостът, Ollama) винаги работят. <b>Офлайн тренировката</b> блокира интернета за около минута и доказва какво работи без него.</p></div>
        <div class="actions"><button class="btn small" id="ng-reset">ИЗЧИСТИ СПИСЪКА</button><button class="btn primary small" id="ng-drill">▶ ОФЛАЙН ТРЕНИРОВКА</button></div></div>
      <div class="kpis" id="ng-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">NET</span><h2>ВРЪЗКИ КЪМ ИНТЕРНЕТ</h2></header><div id="ng-hosts"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">WEB</span><h2>СТРАНИЦАТА ЗАРЕЖДА ОТВЪН</h2></header><div id="ng-web"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">DRL</span><h2>ПОСЛЕДНА ОФЛАЙН ТРЕНИРОВКА</h2><span class="note" id="ng-when"></span></header><div id="ng-drill-out"></div></section>`;
    $("#ng-reset", el).addEventListener("click", (e) => withBusy(e.currentTarget, async () => (await api("/netguard/reset", { method: "POST" }), this.refresh(el))));
    $("#ng-drill", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        if (!confirm("Тренировката блокира интернета на NEXORA за около минута (ботовете и синхронизациите ще дадат грешка през това време). Продължаваш ли?")) return;
        const r = await api("/offline/drill", { method: "POST" });
        toast(r.verdict === "pass" ? `Готово: ${r.works.length} неща работят офлайн, нищо не излезе навън.` : "Тренировката намери проблем — виж отчета.", r.verdict === "pass" ? "ok" : "warn");
        this.refresh(el);
      }),
    );
  },
  async refresh(el) {
    const d = await api("/netguard");
    const blocked = d.hosts.reduce((a, h) => a + h.blocked, 0);
    $("#ng-kpis", el).innerHTML = `<div class="kpi"><span>Режим</span><b class="${d.enforcing ? "pos" : ""}">${d.enforcing ? "СТРОГО ОФЛАЙН" : esc(d.privacy)}</b><small>${d.enforcing ? "всяка връзка навън се блокира" : "връзките навън са позволени"}</small></div>
      <div class="kpi"><span>Адреси навън</span><b>${d.hosts.length}</b><small>от старта на NEXORA</small></div>
      <div class="kpi"><span>Блокирани опити</span><b>${blocked}</b><small>в строго офлайн / тренировка</small></div>
      <div class="kpi"><span>Тренировка</span><b class="${d.lastDrill ? (d.lastDrill.verdict === "pass" ? "pos" : "neg") : ""}">${d.lastDrill ? (d.lastDrill.verdict === "pass" ? "МИНАТА" : "ПРОБЛЕМ") : "—"}</b><small>${d.lastDrill ? `${d.lastDrill.works.length} работят офлайн · ${d.lastDrill.leaked.length} изтекли` : "още не е пускана"}</small></div>`;
    $("#ng-hosts", el).innerHTML = d.hosts.length ? `<div class="tbl-wrap" style="max-height:420px"><table class="tbl"><tr><th>Адрес</th><th>Връзки</th><th>Блокирани</th><th>Последна</th><th>От модул</th></tr>${d.hosts.map((h) => `<tr><td><b>${esc(h.host)}</b>${h.port ? `<span class="note">:${h.port}</span>` : ""}</td><td class="num">${h.count}</td><td class="num">${h.blocked ? `<span class="tag warn">${h.blocked}</span>` : "—"}</td><td class="note">${fmt.dt(h.lastAt)}</td><td class="note">${esc(h.modules.join(", "))}</td></tr>`).join("")}</table></div>` : '<p class="note">Още няма връзки навън.</p>';
    $("#ng-web", el).innerHTML = d.webAssets.length ? `<ul class="note">${d.webAssets.map((w) => `<li><b>${esc(w.host)}</b> — ${esc(w.file)}</li>`).join("")}</ul><p class="note">Шрифтовете от Google не се зареждат в „строго офлайн“ (страницата минава на системните шрифтове). Ако сложиш шрифтовете в <code>public/fonts/fonts.css</code>, се ползват те и Google не се вика никога.</p>` : '<p class="note pos">Нищо — страницата зарежда само от NEXORA.</p>';
    const r = d.lastDrill;
    $("#ng-when", el).textContent = r ? `${fmt.dt(r.at)} · ${Math.round(r.ms / 100) / 10} s · ${r.attempts} опита за връзка навън, всички блокирани: ${r.leaked.length ? "НЕ" : "да"}` : "";
    $("#ng-drill-out", el).innerHTML = r ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Проверка</th><th>Вид</th><th>Резултат</th><th>Подробно</th></tr>${r.steps.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td class="note">${s.kind === "local" ? "трябва да работи офлайн" : "иска интернет"}</td><td><span class="tag ${RES[s.result][1]}">${RES[s.result][0]}</span></td><td class="note">${esc(s.detail)}</td></tr>`).join("")}</table></div>${r.leaked.length ? `<p class="neg">Изтекли връзки: ${esc(r.leaked.join(", "))}</p>` : `<p class="note">Опитани и блокирани адреси: ${esc(r.hosts.join(", ") || "няма")}.</p>`}` : '<p class="note">Натисни „Офлайн тренировка“.</p>';
  },
};
