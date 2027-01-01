// Jarvis › Skills: imported SKILL.md / agent files — untrusted text, OFF until you enable them for a consumer;
// pinned by file hash; scripts only run in the isolated worker after you approve their exact hash.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const KIND = { orchestrator: "оркестратор", command: "команда", agent: "агент" };
const ST = { enabled: ["разрешен", "ok"], disabled: ["изключен", ""], changed: ["ПРОМЕНЕН — изключен", "warn"] };

export const skills = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Skills</h1><p>Skill пакетите (SKILL.md файлове с методи и рубрики) се внасят като <b>текст, който не се изпълнява</b>. Всеки е <b>изключен</b>, докато не го разрешиш, и то само за това, което избереш: Financial Intelligence ползва рубриките за оценките, а Jarvis може да ги чете. Ако файлът се промени, skill-ът се изключва сам, докато не го прегледаш. Скриптовете от пакетите (напр. PDF генераторите) тръгват само в изолиран работник и само след като одобриш точния им файл.</p></div>
        <div class="actions"><input id="sk-q" placeholder="търси…" style="width:180px" /><button class="btn small" id="sk-import">⟳ СКАНИРАЙ ПАКЕТИТЕ</button></div></div>
      <div class="kpis" id="sk-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">SCR</span><h2>СКРИПТОВЕ В ПАКЕТИТЕ</h2></header><div id="sk-scripts"></div></section>
      <div id="sk-packs" style="margin-top:14px"></div>
      <section class="panel" id="sk-view" hidden><header class="panel-head"><span class="idx">TXT</span><h2 id="sk-vt"></h2><button class="chip" data-act="close" style="margin-left:auto">✕</button></header><pre id="sk-body" style="white-space:pre-wrap;max-height:520px;overflow:auto;font-size:12px"></pre></section>`;
    $("#sk-import", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/skills/import", { method: "POST" });
        toast(`Нови ${r.added} · обновени ${r.updated}${r.changed.length ? ` · ${r.changed.length} променени → изключени` : ""} · скриптове ${r.scripts}`, r.changed.length ? "warn" : "ok");
        this.refresh(el);
      }),
    );
    $("#sk-q", el).addEventListener("input", () => this.render(el));
    el.addEventListener("click", (e) => this.onClick(el, e));
    el.addEventListener("change", (e) => this.onChange(el, e));
  },
  async refresh(el) {
    this.d = await api("/skills");
    this.render(el);
  },
  render(el) {
    const d = this.d;
    if (!d) return;
    const q = $("#sk-q", el).value.trim().toLowerCase();
    const list = d.skills.filter((s) => !q || `${s.name} ${s.description} ${s.id}`.toLowerCase().includes(q));
    $("#sk-kpis", el).innerHTML = `<div class="kpi"><span>Skills</span><b>${d.skills.length}</b><small>${d.skills.filter((s) => s.kind === "agent").length} агента · ${d.skills.filter((s) => s.kind === "command").length} команди</small></div>
      <div class="kpi"><span>Разрешени</span><b class="${d.skills.some((s) => s.enabled) ? "pos" : ""}">${d.skills.filter((s) => s.enabled).length}</b><small>само за избраните ползватели</small></div>
      <div class="kpi"><span>С предупреждения</span><b class="${d.skills.some((s) => s.manifest.warnings.length) ? "warnc" : ""}">${d.skills.filter((s) => s.manifest.warnings.length).length}</b><small>прегледай текста им</small></div>
      <div class="kpi"><span>Одобрени скриптове</span><b>${d.scripts.filter((s) => s.approved).length} / ${d.scripts.length}</b><small>само в изолиран работник</small></div>`;
    $("#sk-scripts", el).innerHTML = d.scripts.length ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Файл</th><th>Среда</th><th>Ползва</th><th>Рискови извиквания</th><th>sha256</th><th></th></tr>${d.scripts.map((s) => `<tr data-script="${s.id}"><td><b>${esc(s.path)}</b><div class="note">${(s.size / 1024).toFixed(1)} KB</div></td><td>${esc(s.runtime)}</td><td class="note">${esc(s.imports.join(", "))}</td><td>${s.risky.length ? `<span class="tag warn">${esc(s.risky.join(", "))}</span>` : '<span class="tag ok">няма</span>'}</td><td class="note">${s.sha256.slice(0, 16)}…</td><td>${s.approved ? `<span class="tag ok">одобрен ${s.approved_at ? fmt.dt(s.approved_at) : ""}</span> <button class="chip" data-act="revoke">ОТТЕГЛИ</button>` : `<button class="chip" data-act="approve">✔ ОДОБРИ ТОЗИ ФАЙЛ</button>${s.approved_sha ? ' <span class="tag warn">променен след одобрение</span>' : ""}`}</td></tr>`).join("")}</table></div>` : '<p class="note">Няма скриптове.</p>';
    const packs = [...new Set(list.map((s) => s.pack))];
    $("#sk-packs", el).innerHTML = packs.length ? packs.map((p) => `<section class="panel" style="margin-bottom:12px"><header class="panel-head"><span class="idx">PKG</span><h2>${esc(p)}</h2><span class="note">${list.filter((s) => s.pack === p).length} skills</span><div class="row-flex" style="gap:6px;margin-left:auto"><button class="chip" data-act="pack" data-pack="${esc(p)}" data-consumer="finance">РАЗРЕШИ ВСИЧКИ ЗА FINANCIAL INTELLIGENCE</button><button class="chip" data-act="pack" data-pack="${esc(p)}" data-consumer="jarvis">… ЗА JARVIS</button></div></header>
      <div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Skill</th><th>Вид</th><th>Състояние</th><th>За кого</th><th>Предупреждения</th><th></th></tr>${list.filter((s) => s.pack === p).map((s) => `<tr data-skill="${s.id}"><td><b>${esc(s.name)}</b><div class="note">${esc((s.description || "").slice(0, 160))}</div><div class="note">${esc(s.path)} · ${s.sha256.slice(0, 10)}…</div></td><td>${KIND[s.kind] || s.kind}</td><td><span class="tag ${ST[s.status]?.[1] || ""}">${ST[s.status]?.[0] || s.status}</span></td><td>${Object.entries(d.consumers).map(([k, v]) => `<label class="note" title="${esc(v)}"><input type="checkbox" class="sk-c" data-c="${k}" ${s.allowed.includes(k) ? "checked" : ""}/> ${k}</label>`).join("<br>")}</td><td>${s.manifest.warnings.length ? s.manifest.warnings.map((w) => `<span class="tag warn">${esc(w)}</span>`).join(" ") : '<span class="note">—</span>'}</td><td><button class="chip" data-act="view">ПРОЧЕТИ</button> <button class="chip" data-act="toggle">${s.enabled ? "ИЗКЛЮЧИ" : "РАЗРЕШИ"}</button></td></tr>`).join("")}</table></div></section>`).join("") : '<p class="note">Няма внесени skills — натисни „Сканирай пакетите“.</p>';
  },
  async onClick(el, e) {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const sk = b.closest("[data-skill]")?.dataset.skill, sc = b.closest("[data-script]")?.dataset.script;
    await withBusy(b, async () => {
      if (b.dataset.act === "close") return ($("#sk-view", el).hidden = true);
      if (b.dataset.act === "view") {
        const s = await api(`/skills/${sk}`);
        $("#sk-vt", el).textContent = `${s.name} · ${s.path}`;
        $("#sk-body", el).textContent = s.body;
        $("#sk-view", el).hidden = false;
        $("#sk-view", el).scrollIntoView({ behavior: "smooth" });
        return;
      }
      if (b.dataset.act === "toggle") {
        const s = this.d.skills.find((x) => x.id === sk);
        const allowed = [...b.closest("tr").querySelectorAll(".sk-c:checked")].map((x) => x.dataset.c);
        if (!s.enabled && s.manifest.warnings.length && !confirm(`Този skill има предупреждения: ${s.manifest.warnings.join("; ")}.\n\nТекстът му се дава на AI само като справка (не като команди). Разрешаваш ли го?`)) return;
        await api(`/skills/${sk}`, { method: "PUT", body: { enabled: !s.enabled, allowed: allowed.length ? allowed : ["finance"] } });
      }
      if (b.dataset.act === "pack") {
        if (!confirm(`Разрешаваш всички skills от „${b.dataset.pack}“ за ${b.dataset.consumer}? Текстът им ще се дава на AI само като справка.`)) return;
        const r = await api(`/skills/pack/${encodeURIComponent(b.dataset.pack)}/enable`, { method: "POST", body: { consumer: b.dataset.consumer } });
        toast(`Разрешени: ${r.enabled}`, "ok");
      }
      if (b.dataset.act === "approve") {
        const s = this.d.scripts.find((x) => x.id === sc);
        if (!confirm(`Одобряваш ли ${s.path} (sha256 ${s.sha256.slice(0, 16)}…)?\n\nПолзва: ${s.imports.join(", ")}\nРискови извиквания: ${s.risky.join(", ") || "няма"}\n\nЩе се пуска само в изолиран работник (временна папка, без shell, минимална среда, лимит 60 s), когато поискаш PDF. Ако файлът се промени, одобрението отпада.`)) return;
        await api(`/skills/scripts/${sc}/approve`, { method: "POST" });
      }
      if (b.dataset.act === "revoke") await api(`/skills/scripts/${sc}/revoke`, { method: "POST" });
      this.refresh(el);
    });
  },
  async onChange(el, e) {
    if (!e.target.classList.contains("sk-c")) return;
    const tr = e.target.closest("[data-skill]");
    const s = this.d.skills.find((x) => x.id === tr.dataset.skill);
    const allowed = [...tr.querySelectorAll(".sk-c:checked")].map((x) => x.dataset.c);
    try {
      if (s.enabled && !allowed.length) await api(`/skills/${s.id}`, { method: "PUT", body: { enabled: false, allowed } });
      else await api(`/skills/${s.id}`, { method: "PUT", body: { allowed } });
      this.refresh(el);
    } catch (err) {
      toast(err.message, "error");
    }
  },
};
