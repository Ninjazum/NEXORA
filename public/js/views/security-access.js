// Security › access & server: two-factor login, active sessions, backups, runtime status (Phase 5).
import { $, esc, fmt, api, withBusy, toast, copyText } from "../ui.js";

const mb = (b) => `${(b / 1048576).toFixed(1)} MB`;
const dur = (s) => (s < 3600 ? `${Math.round(s / 60)} мин` : s < 86400 ? `${(s / 3600).toFixed(1)} ч` : `${(s / 86400).toFixed(1)} дни`);

export const accessPanels = `
  <section class="panel"><header class="panel-head"><span class="idx">2FA</span><h2>ДВУФАКТОРЕН ВХОД</h2><span id="sa-2fa-tag"></span></header><div id="sa-2fa"></div></section>
  <section class="panel"><header class="panel-head"><span class="idx">SES</span><h2>АКТИВНИ СЕСИИ</h2><button class="chip" id="sa-revoke">ИЗХОД ОТ ДРУГИТЕ</button></header><div id="sa-sessions" class="list"></div></section>
  <section class="panel"><header class="panel-head"><span class="idx">BAK</span><h2>BACKUP И СЪРВЪР</h2><button class="chip" id="sa-backup">⤓ BACKUP СЕГА</button></header><div id="sa-runtime"></div></section>`;

let enroll = null;

export function mountAccess(el, refresh) {
  el.addEventListener("click", async (e) => {
    const t = e.target.closest("button, [data-copy]");
    if (!t) return;
    if (t.id === "sa-revoke") {
      if (!confirm("Изход от всички други браузъри и устройства?")) return;
      const r = await withBusy(t, () => api("/auth/sessions/revoke-others", { method: "POST" }));
      toast(`Прекратени ${r.revoked} сесии.`, "ok");
      refresh();
    } else if (t.id === "sa-backup") {
      const { jobId } = await withBusy(t, () => api("/system/backup", { method: "POST" }));
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const j = await api(`/system/jobs/${jobId}`).catch(() => null);
        if (j?.status === "done") {
          toast(`Backup: ${mb(j.result.size)}`, "ok");
          break;
        }
        if (j?.status === "failed") {
          toast(`Backup: ${j.last_error}`, "error");
          break;
        }
      }
      refresh();
    } else if (t.id === "sa-2fa-start") {
      enroll = await withBusy(t, () => api("/auth/2fa/start", { method: "POST" }));
      renderEnroll(el);
    } else if (t.id === "sa-2fa-enable") {
      await withBusy(t, () => api("/auth/2fa/enable", { method: "POST", body: { enrollId: enroll.enrollId, code: $("#sa-code", el).value } }));
      enroll = null;
      toast("2FA е включена.", "ok");
      refresh();
    } else if (t.id === "sa-2fa-disable") {
      const pw = prompt("Парола за изключване на 2FA:");
      if (pw === null) return;
      const code = prompt("6-цифрен код от приложението:");
      if (code === null) return;
      await withBusy(t, () => api("/auth/2fa/disable", { method: "POST", body: { password: pw, code } }));
      toast("2FA е изключена.", "info");
      refresh();
    } else if (t.dataset.copy) copyText(t.dataset.copy, "Ключът е копиран");
  });
}

function renderEnroll(el) {
  $("#sa-2fa", el).innerHTML = `
    <ol class="auth-steps"><li>Отвори приложение за удостоверяване (Google/Microsoft Authenticator, Authy, 1Password).</li><li>„Добави акаунт“ → „Въведи ключ“ → постави ключа (по време).</li><li>Въведи кода, който се показва.</li></ol>
    <div class="auth-secret" data-copy="${esc(enroll.secret)}" data-private>${esc(enroll.secret.match(/.{1,4}/g).join(" "))}</div>
    <div class="row-flex" style="margin-top:8px"><input id="sa-code" inputmode="numeric" maxlength="6" placeholder="6-цифрен код" /><button class="btn small primary" id="sa-2fa-enable" style="flex:none">ВКЛЮЧИ</button></div>`;
}

export async function refreshAccess(el) {
  const [s, rt] = await Promise.all([api("/auth/sessions"), api("/system/runtime")]);
  $("#sa-2fa-tag", el).innerHTML = s.twoFactor ? '<span class="tag ok">ВКЛЮЧЕНА</span>' : '<span class="tag warn">ИЗКЛЮЧЕНА</span>';
  if (!enroll)
    $("#sa-2fa", el).innerHTML = s.twoFactor
      ? `<div class="sub">Всеки вход иска и 6-цифрен код от телефона. ${rt.remote.enabled ? "При отдалечен достъп не може да се изключи." : ""}</div>${rt.remote.enabled ? "" : `<button class="btn small ghost" id="sa-2fa-disable" style="margin-top:8px">ИЗКЛЮЧИ 2FA</button>`}`
      : `<div class="sub">Втори ключ освен паролата: код от телефона, който се сменя на 30 секунди. Задължителна, ако отваряш NEXORA от интернет (VPS).</div><button class="btn small primary" id="sa-2fa-start" style="margin-top:8px">ВКЛЮЧИ 2FA</button>`;
  $("#sa-sessions", el).innerHTML = s.sessions.map((x) => `<div class="item"><div class="head"><b data-private>${esc(x.agent || "браузър")}</b>${x.current ? '<span class="tag ok">тази</span>' : ""}</div><div class="sub">влизане ${fmt.dt(x.createdAt)} · изтича ${fmt.dt(x.expiresAt)}</div></div>`).join("") || '<div class="note">—</div>';
  const b = rt.backups;
  $("#sa-runtime", el).innerHTML = `
    <div class="kpis mini" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div class="kpi"><span>Работи от</span><b>${dur(rt.uptimeSec)}</b></div>
      <div class="kpi"><span>Памет</span><b>${rt.memoryMb} MB</b></div>
      <div class="kpi"><span>Данни</span><b>${rt.dataSizeMb} MB</b></div></div>
    <div class="sub">v${esc(rt.version)} · Node ${esc(rt.node)} · ${esc(rt.platform)} · ${rt.remote.enabled ? `отдалечен: <b>${esc(rt.remote.publicUrl)}</b>` : "само локално"}</div>
    <div class="sub">Heartbeat: ${rt.heartbeat.url ? (rt.heartbeat.lastOk ? `<span class="pos">ОК ${fmt.dt(rt.heartbeat.lastOk)}</span>` : `<span class="warnc">${esc(rt.heartbeat.lastError || "чака")}</span>`) : "не е зададен (NEXORA_HEARTBEAT_URL)"}</div>
    <div class="lbl" style="margin-top:8px">Backups · всеки ден 03:30 · пазят се ${b.keep}</div>
    <div class="sub" data-private>${esc(b.dir)}</div>
    ${b.recent.length ? `<div class="list">${b.recent.slice(0, 5).map((x) => `<div class="sub">${fmt.dt(x.at)} · ${mb(x.size)} · ${esc(x.label)}</div>`).join("")}</div>` : '<p class="warnc">Още няма backup.</p>'}
    <p class="note">Master key НЕ е в backup-а — пази го отделно (горе: „Криптиране на ключовете“). Възстановяване: <code>npm run restore -- &lt;папка&gt;</code> при спрян NEXORA.</p>`;
}
