// Trading › Strategy Discovery: research settings, run now, the stricter-with-more-tests bar, leaderboard and the experiment log.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const VERDICT = {
  passed: ["мина", "ok"],
  "rejected-lab": ["отхвърлена · Lab", "err"],
  "rejected-holdout": ["отхвърлена · holdout", "warn"],
  "rejected-vault": ["отхвърлена · финален тест", "warn"],
  duplicate: ["дубликат", ""],
  error: ["грешка", "err"],
};
const TFS = ["15m", "30m", "1h", "4h", "1d"];

export const discovery = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Откриване на стратегии</h1><p>Постоянно изследване: генерира стратегии (AI или мутации на доказани семейства), тества ги в Lab само върху <b>по-старите данни</b> и ги проверява на <b>скрит holdout</b> (най-новите данни), който оптимизацията никога не е виждала. Колкото повече експерименти на един пазар, толкова по-строг е изпитът — за да не се „намери“ печеливша стратегия случайно.</p></div>
        <div class="actions"><button class="btn primary small" id="dc-run">⚗ ИЗСЛЕДВАЙ СЕГА</button></div></div>
      <div class="disclaimer">Минал резултат не гарантира бъдещ. Минала стратегия отива само в paper / MT5 демо (forward тест) — реалните сметки остават блокирани.</div>
      <div class="kpis" id="dc-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">TOP</span><h2>КЛАСАЦИЯ</h2><span class="note">устойчиви стратегии · подредени по t на holdout</span></header><div id="dc-lb"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ИЗСЛЕДВАНЕ</h2><button class="chip" id="dc-save">ЗАПАЗИ</button></header><div id="dc-cfg"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">VLT</span><h2>ЗАКЛЮЧЕН ФИНАЛЕН ТЕСТ</h2><span class="note">най-новите данни на всеки пазар — изследването никога не ги вижда</span></header><div id="dc-vaults"></div></section>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LOG</span><h2>ЕКСПЕРИМЕНТИ</h2><span class="note">всички — и отхвърлените (броят им прави изпита по-строг)</span></header><div id="dc-runs"></div></section>`;
    $("#dc-run", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/discovery/run", { method: "POST" }));
      toast("Изследването започна — всеки експеримент отнема няколко секунди.", "info");
      this.poll(el, jobId);
    });
    $("#dc-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value;
      const markets = $$("#dc-markets [data-m]", el).filter((x) => x.querySelector("input").checked).map((x) => ({ symbol: x.dataset.m, tf: x.querySelector("select").value }));
      if (!markets.length) return toast("Избери поне един пазар.", "error");
      await withBusy(e.currentTarget, () => api("/discovery/settings", { method: "PUT", body: { enabled: $("#dc-on", el).checked, autoPropose: $("#dc-prop", el).checked, generator: v("#dc-gen"), markets, perRun: +v("#dc-per"), maxPerDay: +v("#dc-day"), maxPerMonth: +v("#dc-month"), holdoutPct: +v("#dc-ho"), alpha: +v("#dc-alpha"), minHoldoutTrades: +v("#dc-mtr"), minHoldoutPf: +v("#dc-pf"), improveOverBestPct: +v("#dc-imp"), vaultPct: +v("#dc-vpct"), vaultMaxLooks: +v("#dc-vlook"), stressCostX: +v("#dc-stress") } }));
      toast("Настройките на изследването са запазени.", "ok");
      this.refresh(el);
    });
    el.addEventListener("click", async (e) => {
      const rv = e.target.closest("[data-vreset]");
      if (rv) {
        const [symbol, tf] = rv.dataset.vreset.split("|");
        if (!confirm(`Нов финален тест за ${symbol} ${tf}?\n\nСледващото изследване заключва най-новите данни като нов финален тест. Направи го, когато старият е „изхабен“ от много проверки.`)) return;
        await withBusy(rv, () => api("/discovery/vault/reset", { method: "POST", body: { symbol, tf } }));
        return this.refresh(el);
      }
      const b = e.target.closest("[data-deploy]");
      if (!b) return;
      if (!confirm("Да пусна ли стратегията във forward тест (paper / MT5 демо)?\n\nРеалните сметки остават блокирани.")) return;
      const r = await withBusy(b, () => api(`/discovery/${b.dataset.deploy}/deploy`, { method: "POST" }));
      toast(r.status === "executed" ? "Стратегията търгува в демо (Работещи стратегии)." : r.status, "ok");
      this.refresh(el);
    });
  },
  async poll(el, jobId) {
    for (let i = 0; i < 240; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const j = await api(`/lab/jobs/${jobId}`).catch(() => null);
      const s = await api("/discovery").catch(() => null);
      if (s) this.render(el, s);
      if (j && ["done", "failed", "cancelled"].includes(j.status)) {
        if (j.status !== "done") toast(`Изследване: ${j.last_error || j.status}`, "error");
        else if (j.result?.skipped) toast(j.result.skipped, "info");
        else toast(`${j.result.experiments} експеримента · ${j.result.passed} минаха holdout`, j.result.passed ? "ok" : "info");
        return this.refresh(el);
      }
    }
  },
  async refresh(el) {
    this.render(el, await api("/discovery"));
  },
  render(el, s) {
    const S = s.settings, c = s.counters;
    const runs = s.runs;
    const passed = runs.filter((r) => r.verdict === "passed").length;
    $("#dc-kpis", el).innerHTML = `
      <div class="kpi"><span>Изследване</span><b class="${S.enabled ? "pos" : ""}">${S.enabled ? "ВКЛЮЧЕНО" : "ИЗКЛЮЧЕНО"}</b><small>${S.enabled ? "на всеки 4 часа" : "само ръчно"} · ${S.generator === "auto" ? (s.aiEnabled ? "AI + мутации" : "мутации (AI офлайн)") : S.generator}</small></div>
      <div class="kpi"><span>Експерименти днес</span><b>${c.today} / ${c.maxPerDay}</b><small>месец ${c.month} / ${c.maxPerMonth}</small></div>
      <div class="kpi"><span>Минали holdout</span><b class="pos">${passed}</b><small>от последните ${runs.length} · ${runs.length ? ((passed / runs.length) * 100).toFixed(0) : 0}%</small></div>
      <div class="kpi"><span>В класацията</span><b>${s.leaderboard.length}</b><small>${s.leaderboard.filter((x) => x.deployed).length} търгуват в демо</small></div>
      ${s.progress ? `<div class="kpi"><span>Сега</span><b class="warnc">${s.progress.i} / ${s.progress.of}</b><small>${esc(s.progress.market.symbol)} ${esc(s.progress.market.tf)} · ${esc(s.progress.step)}</small></div>` : ""}`;

    $("#dc-lb", el).innerHTML = s.leaderboard.length
      ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>#</th><th>Стратегия</th><th>Пазар</th><th>t holdout</th><th>Сделки</th><th>Очакв.</th><th>PF</th><th>DD</th><th>Стрес</th><th>Финален</th><th>Статус</th><th></th></tr>
        ${s.leaderboard.map((x, i) => `<tr class="${i === 0 ? "best" : ""}"><td>${i + 1}</td><td><b>${esc(x.name)}</b><div class="note">v${x.version} · ${esc(x.generator)}${x.at ? ` · ${fmt.dt(x.at)}` : ""}</div></td><td>${esc(x.symbol)} ${esc(x.tf)}</td>
          <td class="num"><b class="pos">${x.t}</b><div class="note">нужно ${x.need}</div></td><td class="num">${x.trades}</td><td class="num ${fmt.cls(x.expR)}">${fmt.signed(x.expR, 3)}R</td><td class="num">${x.pf ?? "∞"}</td><td class="num">${fmt.pct(x.dd, 1)}</td>
          <td class="num ${fmt.cls(x.stressExpR)}">${x.stressExpR == null ? "—" : `${fmt.signed(x.stressExpR, 3)}R`}</td>
          <td class="num">${x.vault ? (x.vault.trades >= 5 ? `<span class="${fmt.cls(x.vault.expR)}">${fmt.signed(x.vault.expR, 2)}R</span><div class="note">${x.vault.trades} сд.</div>` : '<span class="note">малко данни</span>') : "—"}</td>
          <td>${x.deployed ? '<span class="tag ok">в демо</span>' : `<span class="tag">${esc(x.status)}</span>`}</td>
          <td>${x.status === "validated" ? `<button class="chip" data-deploy="${x.id}">▶ В ДЕМО</button>` : ""}</td></tr>`).join("")}</table></div>`
      : `<p class="note">Още няма стратегия, минала holdout. Това е нормално — повечето идеи не издържат честен тест. Пусни изследването и го остави да работи.</p>`;

    if (!$("#dc-on", el)) {
      const marketRows = s.symbols.map((x) => {
        const cur = S.markets.find((m) => m.symbol === x.symbol);
        return `<label class="dc-market ${x.source ? "" : "off"}" data-m="${x.symbol}"><input type="checkbox" ${cur ? "checked" : ""} ${x.source ? "" : "disabled"} /><b>${x.symbol}</b><select ${x.source ? "" : "disabled"}>${TFS.map((t) => `<option ${t === (cur?.tf || "1h") ? "selected" : ""}>${t}</option>`).join("")}</select><span class="note">${x.source ? (x.source === "mt5" ? "MT5" : "Binance") : "няма данни"}</span></label>`;
      }).join("");
      $("#dc-cfg", el).innerHTML = `
        <label class="switch"><input type="checkbox" id="dc-on" ${S.enabled ? "checked" : ""} /><i></i>Изследвай автоматично (на 4 ч.)</label>
        <label class="switch"><input type="checkbox" id="dc-prop" ${S.autoPropose ? "checked" : ""} /><i></i>Предлагай минали стратегии за демо (одобрение в ASSISTED)</label>
        <div class="lbl" style="margin-top:8px">Пазари</div><div id="dc-markets" class="dc-markets">${marketRows}</div>
        <div class="form-grid" style="margin-top:8px">
          <div class="field"><label>Генератор</label><select id="dc-gen"><option value="auto" ${S.generator === "auto" ? "selected" : ""}>Авто (AI + мутации)</option><option value="mutation" ${S.generator === "mutation" ? "selected" : ""}>Само мутации (без разход)</option><option value="ai" ${S.generator === "ai" ? "selected" : ""}>Само AI</option></select></div>
          <div class="field"><label>На едно пускане</label><input id="dc-per" type="number" min="1" max="10" value="${S.perRun}" /></div>
          <div class="field"><label>Макс. на ден</label><input id="dc-day" type="number" min="1" value="${S.maxPerDay}" /></div>
          <div class="field"><label>Макс. на месец</label><input id="dc-month" type="number" min="1" value="${S.maxPerMonth}" /></div>
          <div class="field"><label>Holdout %</label><input id="dc-ho" type="number" min="10" max="40" value="${S.holdoutPct}" /></div>
          <div class="field"><label>α (строгост)</label><input id="dc-alpha" type="number" step="0.01" min="0.001" max="0.5" value="${S.alpha}" /></div>
          <div class="field"><label>Мин. holdout сделки</label><input id="dc-mtr" type="number" value="${S.minHoldoutTrades}" /></div>
          <div class="field"><label>Мин. holdout PF</label><input id="dc-pf" type="number" step="0.05" value="${S.minHoldoutPf}" /></div>
          <div class="field"><label>Да бие текущата с %</label><input id="dc-imp" type="number" value="${S.improveOverBestPct}" /></div>
          <div class="field"><label>Стрес: разходи ×</label><input id="dc-stress" type="number" step="0.5" min="1" max="10" value="${S.stressCostX}" /></div>
          <div class="field"><label>Финален тест %</label><input id="dc-vpct" type="number" min="10" max="30" value="${S.vaultPct}" /></div>
          <div class="field"><label>Макс. проверки на финалния</label><input id="dc-vlook" type="number" min="5" max="500" value="${S.vaultMaxLooks}" /></div>
        </div>
        <div class="lbl" style="margin-top:10px">Колко строг е изпитът</div>
        <div class="dc-bar">${s.bar.map((b) => `<div><b>${b.t}</b><span>${b.n} ${b.n === 1 ? "тест" : "теста"}</span></div>`).join("")}</div>
        <p class="note">Нужното t на holdout расте с броя експерименти на пазара (последните 90 дни) — корекция за множествено тестване (Šidák).</p>`;
    }

    $("#dc-vaults", el).innerHTML = `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Пазар</th><th>Заключен от</th><th>Свещи в теста</th><th>Проверки</th><th>Състояние</th><th></th></tr>${(s.vaults || []).map((m) => `<tr><td><b>${esc(m.symbol)}</b> ${esc(m.tf)}</td>${m.vault ? `<td>${fmt.dt(m.vault.from)}</td><td class="num">${m.vault.bars}</td><td class="num">${m.vault.looks} / ${S.vaultMaxLooks}</td><td>${m.vault.worn ? '<span class="tag warn">изхабен — заключи нов</span>' : '<span class="tag ok">независим</span>'}</td><td><button class="chip" data-vreset="${esc(m.symbol)}|${esc(m.tf)}">⟲ НОВ</button></td>` : '<td colspan="4" class="note">ще се заключи при първото изследване</td><td></td>'}</tr>`).join("")}</table></div>
      <p class="note">Стратегия, минала holdout, стрес теста (${S.stressCostX}× разходи) и проверката в 3 периода, се проверява и тук. Всяка проверка се брои — след ${S.vaultMaxLooks} тестът вече не е напълно независим.</p>`;

    $("#dc-runs", el).innerHTML = runs.length
      ? `<div class="tbl-wrap"><table class="tbl"><tr><th>Кога</th><th>Пазар</th><th>Стратегия</th><th>Генератор</th><th>Lab (80%)</th><th>Holdout</th><th>Резултат</th></tr>
        ${runs.map((r) => `<tr><td>${fmt.dt(r.at)}</td><td>${esc(r.symbol)} ${esc(r.tf)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.generator)}</td>
          <td>${r.research ? (r.research.oos ? `${r.research.oos.trades} сд. · ${fmt.signed(r.research.oos.expR, 2)}R · WFE ${r.research.wfe ?? "—"}` : "—") : "—"}</td>
          <td>${r.holdout ? `${r.holdout.trades} сд. · ${fmt.signed(r.holdout.expR, 2)}R · t ${r.holdout.t} / ${r.holdout.need}` : "—"}</td>
          <td><span class="tag ${VERDICT[r.verdict]?.[1] ?? ""}">${VERDICT[r.verdict]?.[0] ?? esc(r.verdict)}</span>${r.reasons?.length ? `<div class="note">${r.reasons.slice(0, 3).map(esc).join(" · ")}</div>` : ""}</td></tr>`).join("")}</table></div>`
      : `<p class="note">Още няма експерименти.</p>`;
  },
};
