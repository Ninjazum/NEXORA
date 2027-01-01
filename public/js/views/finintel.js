// Трейдинг › Финансов анализ: the /trade and /crypto commands. Scores are computed by NEXORA's deterministic engine
// from sourced data; unknown stays unknown; the AI only fills qualitative sub-scores with evidence. Educational only.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const n = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? "—" : Math.abs(v) >= 1e6 ? Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 }) : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
const sc = (s) => (s == null ? '<span class="tag">недост. данни</span>' : `<span class="tag ${s >= 70 ? "ok" : s >= 40 ? "warn" : "err"}">${s}</span>`);
const SRC = { calc: "изчислено", ai: "AI (с доказателства)", unknown: "неизвестно" };

export const finintel = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Финансов анализ</h1><p>Командите от пакетите <b>/trade</b> (акции, ETF, плюс валути, злато и индекси през MT5) и <b>/crypto</b>. Оценките A+…F се смятат от <b>код</b>, не от AI: всяко измерение има 5 подоценки по 0–20, всяко число е с източник и дата, а липсващото остава „неизвестно“. AI може да даде само качествени подоценки (напр. конкурентно предимство) и то с посочени факти. <b>Образователен анализ, не съвет — оттук не се изпълняват сделки.</b></p></div></div>
      <div class="kpis" id="fi-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">RUN</span><h2>КОМАНДА</h2></header><div class="form-grid">
        <div class="field"><label>Пакет</label><select id="fi-pack"><option value="trade">/trade — акции, ETF, FX</option><option value="crypto">/crypto — токени</option></select></div>
        <div class="field"><label>Команда</label><select id="fi-cmd"></select></div>
        <div class="field"><label>Символи (със запетая)</label><input id="fi-sym" placeholder="напр. AAPL или BTC, ETH" /></div>
        <div class="field" style="align-self:end"><button class="btn primary small" id="fi-run">▶ ПУСНИ</button></div>
        <div class="field full"><label>Допълнително (JSON, по желание): портфейл {"holdings":[{"symbol":"AAPL","qty":10,"cost":150}]} · опции {"strike":200,"days":30} · DeFi {"protocol":"aave"} · списък {"action":"remove"}</label><input id="fi-args" placeholder="{}" /></div>
      </div><p class="note" id="fi-desc"></p></section>
      <div class="grid g3" style="margin-top:14px"><section class="panel span2"><header class="panel-head"><span class="idx">OUT</span><h2 id="fi-title">РЕЗУЛТАТ</h2><span class="note" id="fi-status"></span></header><div id="fi-out"><p class="note">Пусни команда.</p></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>ПОСЛЕДНИ</h2></header><div id="fi-list"></div></section></div>`;
    $("#fi-pack", el).addEventListener("change", () => this.fillCmds(el));
    $("#fi-cmd", el).addEventListener("change", () => ($("#fi-desc", el).textContent = this.d?.commands[$("#fi-pack", el).value][$("#fi-cmd", el).value] || ""));
    $("#fi-run", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        let args = {};
        const raw = $("#fi-args", el).value.trim();
        if (raw) {
          try {
            args = JSON.parse(raw);
          } catch {
            throw new Error("Допълнителното поле не е валиден JSON.");
          }
        }
        args.symbols = $("#fi-sym", el).value.split(/[\s,;]+/).filter(Boolean);
        const r = await api("/finance-intel/run", { method: "POST", body: { pack: $("#fi-pack", el).value, command: $("#fi-cmd", el).value, args } });
        this.watch(el, r.id);
      }),
    );
    el.addEventListener("click", (e) => {
      const a = e.target.closest("[data-rep]");
      if (a) {
        e.preventDefault();
        this.watch(el, a.dataset.rep);
      }
    });
  },
  fillCmds(el) {
    const p = $("#fi-pack", el).value;
    $("#fi-cmd", el).innerHTML = Object.keys(this.d.commands[p]).map((c) => `<option value="${c}">${c}</option>`).join("");
    $("#fi-desc", el).textContent = this.d.commands[p][$("#fi-cmd", el).value];
  },
  async refresh(el) {
    const first = !this.d;
    this.d = await api("/finance-intel");
    if (first) this.fillCmds(el);
    const d = this.d;
    const pdfScripts = d.scripts.filter((s) => /pdf/.test(s.id));
    $("#fi-kpis", el).innerHTML = `<div class="kpi"><span>Команди</span><b>${Object.keys(d.commands.trade).length} + ${Object.keys(d.commands.crypto).length}</b><small>/trade + /crypto</small></div>
      <div class="kpi"><span>Агенти</span><b>${d.agents.trade.length + d.agents.crypto.length}</b><small>рубрики 5 × 20</small></div>
      <div class="kpi"><span>Рубрики от skills</span><b class="${d.skillsForFinance ? "pos" : "warnc"}">${d.skillsForFinance}</b><small>${d.skillsForFinance ? "разрешени за анализа" : "разреши ги в Nexora › Skills"}</small></div>
      <div class="kpi"><span>PDF</span><b class="${d.python.ok && pdfScripts.some((s) => s.approved) ? "pos" : "warnc"}">${d.python.ok && pdfScripts.some((s) => s.approved) ? "ГОТОВ" : "САМО HTML"}</b><small>${esc(!d.python.ok ? d.python.why : pdfScripts.some((s) => s.approved) ? `${d.python.python} · reportlab ${d.python.reportlab}` : "одобри скрипта в Nexora › Skills")}</small></div>`;
    $("#fi-list", el).innerHTML = d.reports.length ? `<div class="list">${d.reports.map((r) => `<div class="item"><a href="#" data-rep="${r.id}"><b>/${r.pack} ${esc(r.command)}</b> ${esc(r.symbols.join(", "))}</a> <span class="tag ${r.status === "done" ? "ok" : r.status === "failed" ? "err" : "warn"}">${r.status}</span><div class="note">${fmt.dt(r.created_at)}${r.error ? ` · ${esc(r.error.slice(0, 80))}` : ""}</div></div>`).join("")}</div>` : '<p class="note">Още няма.</p>';
  },
  async watch(el, id) {
    clearTimeout(this.t);
    const r = await api(`/finance-intel/reports/${id}`);
    $("#fi-title", el).textContent = `/${r.pack} ${r.command} ${r.symbols.join(", ")}`;
    $("#fi-status", el).textContent = r.status === "running" ? "работи…" : r.status === "failed" ? "грешка" : fmt.dt(r.finished_at);
    if (r.status === "running") {
      $("#fi-out", el).innerHTML = '<p class="note">Тегля данни и смятам… (анализът с AI отнема до минута)</p>';
      this.t = setTimeout(() => this.watch(el, id), 2500);
      return;
    }
    this.refresh(el);
    $("#fi-out", el).innerHTML = r.status === "failed" ? `<p class="neg">${esc(r.error)}</p>` : this.render(r.result);
  },
  render(x) {
    const disc = x.disclaimer ? `<p class="note warnc">${esc(x.disclaimer)}</p>` : "";
    if (x.dims) {
      const g = x.composite;
      return `${g ? `<div class="kpis"><div class="kpi"><span>Обща оценка</span><b class="${g.score >= 70 ? "pos" : g.score >= 40 ? "warnc" : "neg"}">${g.score != null ? `${g.score}/100 · ${esc(g.grade)}` : "—"}</b><small>${esc(g.score != null ? g.signal : g.why)}</small></div>${g.partial && g.score != null ? `<div class="kpi"><span>Покритие</span><b>${g.coverage}%</b><small>${esc(g.why || "")}</small></div>` : ""}</div>` : ""}
        <div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Измерение</th><th>Тегло</th><th>Оценка</th><th>Подоценки (0–20)</th></tr>${Object.values(x.dims).map((d) => `<tr><td><b>${esc(d.label)}</b><div class="note">${d.known}/${d.of} известни</div></td><td>${d.weight ?? "—"}%</td><td>${sc(d.score)}</td><td>${Object.values(d.subs).map((s) => `<div>${esc(s.label)}: <b>${s.score ?? "?"}</b> <span class="note">${SRC[s.source] || s.source} — ${esc(s.why)}${s.evidence?.length ? ` [${esc(s.evidence.join(", "))}]` : ""}</span></div>`).join("")}</td></tr>`).join("")}</table></div>
        ${x.levels ? `<p><b>Ориентировъчни нива:</b> цена ${n(x.levels.price, 4)} · стоп ${n(x.levels.stop, 4)} · цел ${n(x.levels.target, 4)} · печалба/риск ${x.levels.riskReward}<br><span class="note">${esc(x.levels.note)}</span></p>` : ""}
        ${x.narrative ? `<h3>Обобщение</h3><p>${esc(x.narrative.summary || "—")}</p><div class="grid g2"><div><b>Бичи</b><ul>${x.narrative.bull.map((b) => `<li>${esc(b.text)} <span class="note">[${esc(b.evidence.join(", "))}]</span></li>`).join("") || "<li>—</li>"}</ul></div><div><b>Мечи</b><ul>${x.narrative.bear.map((b) => `<li>${esc(b.text)} <span class="note">[${esc(b.evidence.join(", "))}]</span></li>`).join("") || "<li>—</li>"}</ul></div></div>${x.narrative.invalidation ? `<p class="note">Какво би опровергало картината: ${esc(x.narrative.invalidation)}</p>` : ""}` : x.reviewNote ? `<p class="note">${esc(x.reviewNote)}</p>` : ""}
        <details><summary>Факти (${x.facts.filter((f) => f.status !== "unknown").length}) и неизвестни (${x.facts.filter((f) => f.status === "unknown").length})</summary><div class="tbl-wrap" style="max-height:360px"><table class="tbl"><tr><th>id</th><th>Факт</th><th>Стойност</th><th>Източник</th><th>Към</th><th>Статус</th></tr>${x.facts.map((f) => `<tr><td class="note">${esc(f.id)}</td><td>${esc(f.label)}</td><td>${f.value == null ? `<span class="note">${esc(f.note || "неизвестно")}</span>` : esc(typeof f.value === "number" ? `${n(f.value, 4)} ${f.unit || ""}` : String(f.value).slice(0, 200))}</td><td>${f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.source || "")}</a>` : esc(f.source || "")}</td><td class="note">${esc(f.asOf?.slice(0, 10) || "—")}</td><td>${esc(f.status)}</td></tr>`).join("")}</table></div></details>
        <p class="note">Източници: ${esc((x.sources || []).join(", "))}</p>${disc}`;
    }
    if (x.quick) return `<p><b>${esc(x.quick.symbol)}</b> · цена ${n(x.quick.price, 4)} · технически ${sc(x.quick.technical)} · риск ${sc(x.quick.risk)} · RSI ${n(x.quick.rsi, 1)} · волатилност ${n(x.quick.hv, 1)}%</p>${x.quick.levels ? `<p class="note">стоп ${n(x.quick.levels.stop, 4)} · цел ${n(x.quick.levels.target, 4)} · R:R ${x.quick.levels.riskReward}</p>` : ""}<p class="note">Източници: ${esc(x.quick.sources.join(", "))}</p>${disc}`;
    const rows = x.results || x.rows;
    if (Array.isArray(rows) && rows[0]?.technical !== undefined) return `<table class="tbl"><tr><th>Символ</th><th>Цена</th><th>Технически</th><th>Риск</th><th>RSI</th><th>Волатилност</th></tr>${rows.map((r) => (r.error ? `<tr><td>${esc(r.symbol)}</td><td colspan="5" class="note">${esc(r.error)}</td></tr>` : `<tr><td><b>${esc(r.symbol)}</b></td><td>${n(r.price, 4)}</td><td>${sc(r.technical)}</td><td>${sc(r.risk)}</td><td>${n(r.rsi, 1)}</td><td>${n(r.hv, 1)}%</td></tr>`)).join("")}</table>${x.criteria ? `<p class="note">${esc(x.criteria)}</p>` : ""}${(x.errors || []).length ? `<p class="note">Без данни: ${esc(x.errors.map((e) => e.symbol).join(", "))}</p>` : ""}${disc}`;
    if (x.rows && x.leaders) return `<table class="tbl"><tr><th>Символ</th>${Object.keys(x.leaders).map((k) => `<th>${esc(k)}</th>`).join("")}<th>Цена</th></tr>${x.rows.map((r) => `<tr><td><b>${esc(r.symbol)}</b></td>${Object.keys(x.leaders).map((k) => `<td>${sc(r.dims?.[k])}${x.leaders[k] === r.symbol ? " ★" : ""}</td>`).join("")}<td>${n(r.price, 4)}</td></tr>`).join("")}</table><p class="note">${esc(x.note)}</p>${disc}`;
    if (x.rows && x.benchmark) return `<p>SPY: 1 мес. ${n(x.benchmark.m1, 1)}% · 3 мес. ${n(x.benchmark.m3, 1)}% · 6 мес. ${n(x.benchmark.m6, 1)}%</p><table class="tbl"><tr><th>ETF</th><th>Сектор</th><th>1 мес.</th><th>3 мес.</th><th>6 мес.</th><th>3 мес. срещу SPY</th></tr>${x.rows.map((r) => `<tr><td><b>${r.etf}</b></td><td>${esc(r.name)}</td><td>${n(r.m1, 1)}%</td><td>${n(r.m3, 1)}%</td><td>${n(r.m6, 1)}%</td><td>${n(r.vsSpy3m, 1)} п.п.</td></tr>`).join("")}</table><p class="note">${esc(x.source)}</p>${disc}`;
    if (x.rows && x.sigma) return `<p>${esc(x.symbol)} · цена ${n(x.price, 4)} · историческа волатилност ${n(x.sigma * 100, 1)}% · ${x.days} дни · лихва ${n(x.rate * 100, 2)}%</p><table class="tbl"><tr><th>Страйк</th><th>Call</th><th>Δ</th><th>Put</th><th>Δ</th><th>Γ</th><th>Vega</th><th>Θ/ден (call)</th></tr>${x.rows.map((r) => `<tr><td>${n(r.strike, 4)}</td><td>${n(r.call.price, 4)}</td><td>${r.call.delta}</td><td>${n(r.put.price, 4)}</td><td>${r.put.delta}</td><td>${r.call.gamma}</td><td>${r.call.vega}</td><td>${r.call.theta}</td></tr>`).join("")}</table><p class="note">${esc(x.note)}</p>${disc}`;
    if (x.positions) return `<p><b>Стойност ${n(x.total)} USD</b> · ефективни позиции ${x.concentration.effectivePositions} (HHI ${x.concentration.hhi}) · волатилност ${x.risk.annualVolPct}% · макс. спад ${x.risk.maxDrawdownPct}% · бета спрямо ${x.risk.benchmark} ${x.risk.beta ?? "—"}</p><table class="tbl"><tr><th>Символ</th><th>Брой</th><th>Цена</th><th>Стойност</th><th>Тегло</th><th>Печалба</th></tr>${x.positions.map((p) => `<tr><td><b>${esc(p.symbol)}</b></td><td>${p.qty}</td><td>${n(p.price, 4)}</td><td>${n(p.value)}</td><td>${n(p.weight, 1)}%</td><td>${p.pnl == null ? "—" : `${n(p.pnl)} (${n(p.pnlPct, 1)}%)`}</td></tr>`).join("")}</table><p class="note">${esc(x.note)}</p>${disc}`;
    if (x.rising) return `<div class="grid g2"><div><b>Растат (24 ч.)</b><ul>${x.rising.map((c) => `<li>${esc(c.name)} ${n(c.change24h, 1)}%</li>`).join("")}</ul></div><div><b>Падат</b><ul>${x.falling.map((c) => `<li>${esc(c.name)} ${n(c.change24h, 1)}%</li>`).join("")}</ul></div></div><p class="note">${esc(x.note)}</p>${disc}`;
    if (x.dim) return `<p><b>${esc(x.protocol)}</b> · ${sc(x.dim.score)}</p>${Object.values(x.dim.subs).map((s) => `<div>${esc(s.label)}: <b>${s.score ?? "?"}</b> <span class="note">${esc(s.why)}</span></div>`).join("")}${disc}`;
    if (x.quarters) return `<p><b>${esc(x.company || x.symbol)}</b></p>${x.quarters.length ? `<table class="tbl"><tr><th>Тримесечие до</th><th>Приходи</th><th>EPS (разреден)</th><th>Подаден</th></tr>${x.quarters.map((q) => `<tr><td>${q.periodEnd}</td><td>${n(q.revenue)}</td><td>${q.epsDiluted ?? "—"}</td><td>${q.filed || "—"}</td></tr>`).join("")}</table><p class="note">${esc(x.source?.name || "")}</p>` : `<p class="note">${esc(x.secError || "няма тримесечни данни")}</p>`}<p class="note">${esc(x.researchNote || "")}${x.research ? ` <a href="#/research">→ Проучвания</a>` : ""}</p>${disc}`;
    if (x.html) return `<p><a href="/api${x.html.replace(/^\/api/, "")}" target="_blank" rel="noopener">⇩ HTML доклад</a>${x.pdf ? ` · <a href="/api${x.pdf.replace(/^\/api/, "")}" target="_blank" rel="noopener">⇩ PDF</a>` : ""}</p>${x.pdf ? `<p class="note">${esc(x.pdfStatus.note || "")}</p>` : `<p class="note">PDF: ${esc(x.pdfStatus.why)}</p>`}${disc}`;
    if (x.watchlist) return `<p>Списък: ${esc(x.watchlist.join(", ") || "празен")}</p>${this.render({ results: x.rows, disclaimer: x.disclaimer })}`;
    return `<pre style="white-space:pre-wrap">${esc(JSON.stringify(x, null, 2).slice(0, 6000))}</pre>`;
  },
};
