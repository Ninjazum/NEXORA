// Control › Production Validation: is NEXORA ready for real work? Read-only checks of the real accounts and this machine.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const ICON = { pass: "✓", warn: "!", fail: "✕", skip: "–" };
const ORDER = { fail: 0, warn: 1, pass: 2, skip: 3 };

export const validation = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Production Validation</h1><p>Проверява дали NEXORA е готова за реална работа: <b>истинските</b> ти акаунти (Shopify, CJ, Meta, TikTok, MT5, AI, ElevenLabs, Telegram), тази машина (час, диск, база, графици), backup-ите (реално се отварят) и защитата. <b>Проверките само четат</b>: нищо не се купува, поръчва, публикува или харчи. Всеки ден в 06:40 се пускат сами. Нов проблем идва като известие и задача.</p></div>
        <div class="actions"><a class="btn small" id="vl-md" href="/api/validation/report.md">⬇ ОТЧЕТ (.md)</a><button class="btn primary small" id="vl-run">⟳ ПРОВЕРИ СЕГА</button></div></div>
      <div id="vl-gates" class="vl-gates"></div>
      <div id="vl-body"></div>`;
    $("#vl-run", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const { jobId } = await api("/validation/run", { method: "POST" });
        toast("Проверявам… (до минута — някои услуги отговарят бавно)", "info");
        for (let i = 0; i < 120; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const j = await api(`/lab/jobs/${jobId}`).catch(() => null);
          if (j && ["done", "failed"].includes(j.status)) {
            toast(j.status === "done" ? `${j.result.pass} ok · ${j.result.warn} внимание · ${j.result.fail} проблема` : j.last_error, j.status === "done" && !j.result.fail ? "ok" : "info");
            break;
          }
        }
        this.refresh(el);
      }),
    );
  },
  async refresh(el) {
    const d = await api("/validation");
    const rep = d.last;
    $("#vl-md", el).hidden = !rep;
    if (!rep) {
      $("#vl-gates", el).innerHTML = "";
      $("#vl-body", el).innerHTML = `<p class="note">Още няма проверка. Натисни ПРОВЕРИ СЕГА.</p>`;
      return;
    }
    $("#vl-gates", el).innerHTML = Object.entries(rep.gates).map(([k, g]) => `<div class="vl-gate ${g.ready ? "ok" : g.configured ? "bad" : "off"}">
      <span>${g.ready ? "ГОТОВО" : g.configured ? "НЕ Е ГОТОВО" : "НЕ Е НАСТРОЕНО"}</span><b>${esc(g.label)}</b>
      ${!g.configured ? `<small>свържи акаунта / включи го</small>` : g.blockers.length ? `<small>блокира: ${g.blockers.map(esc).join(", ")}</small>` : g.warnings.length ? `<small>внимание: ${g.warnings.map(esc).join(", ")}</small>` : `<small>${g.ready ? "без проблеми" : "свържи акаунта"}</small>`}</div>`).join("");
    const hist = d.history.slice(-14);
    const areas = Object.entries(d.areas).filter(([a]) => rep.results.some((x) => x.area === a));
    $("#vl-body", el).innerHTML = `
      <div class="vl-meta note">Последна проверка: ${fmt.dt(rep.at)} (${esc(rep.trigger)}, ${(rep.ms / 1000).toFixed(1)} сек.) · <b class="pos">${rep.totals.pass} ok</b> · <b class="warnc">${rep.totals.warn} внимание</b> · <b class="neg">${rep.totals.fail} проблема</b> · ${rep.totals.skip} не е настроено
        ${hist.length > 1 ? `<span class="vl-hist" title="последните проверки">${hist.map((h) => `<i class="${h.fail ? "bad" : h.warn ? "mid" : "ok"}" title="${fmt.dt(h.at)}: ${h.fail} проблема, ${h.warn} внимание"></i>`).join("")}</span>` : ""}</div>
      ${rep.regressions?.length ? `<div class="vl-reg">⚠ Нови проблеми от предишната проверка: ${rep.regressions.map((x) => esc(x.title)).join(", ")}</div>` : ""}
      <div class="vl-areas">${areas.map(([a, label]) => {
        const xs = rep.results.filter((x) => x.area === a).sort((p, q) => ORDER[p.status] - ORDER[q.status]);
        const s = rep.areas[a];
        return `<section class="panel"><header class="panel-head"><span class="idx vl-${s.status}">${ICON[s.status]}</span><h2>${esc(label).toUpperCase()}</h2><span class="note">${s.pass}/${xs.length - s.skip} ok</span></header>
          <div class="vl-list">${xs.map((x) => `<div class="vl-item ${x.status}"><i>${ICON[x.status]}</i><div><b>${esc(x.title)}</b><div class="note">${esc(x.detail)}</div>${x.fix ? `<div class="vl-fix">→ ${esc(x.fix)}</div>` : ""}</div></div>`).join("")}</div></section>`;
      }).join("")}</div>`;
  },
};
