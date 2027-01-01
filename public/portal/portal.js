// LeadPilot client portal — a separate app from the owner's Command Center. Every request goes to /portal/api with
// the client's own session; the server decides which workspace it belongs to.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dt = (t) => (t ? new Date(t).toLocaleString("bg-BG", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const app = $("#app");
let me = null;

async function api(path, { method = "GET", body } = {}) {
  const r = await fetch(`/portal/api${path}`, { method, headers: { "content-type": "application/json", ...(method !== "GET" ? { "x-lp": "1" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.auth) {
    me = null;
    route();
    throw new Error("Нужен е вход.");
  }
  if (!r.ok) throw new Error(j.error || `Грешка ${r.status}`);
  return j;
}
function toast(text) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}
async function busy(btn, fn) {
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

// ── login / password ─────────────────────────────────────────
function loginView() {
  $("#nav").hidden = true;
  $("#who").textContent = "";
  app.innerHTML = `<div class="card" style="max-width:420px;margin:40px auto"><h1>Вход</h1><form id="lf"><label>Имейл</label><input name="email" type="email" autocomplete="username" required /><label>Парола</label><input name="password" type="password" autocomplete="current-password" required /><div class="row" style="margin-top:12px"><button class="primary">Влез</button><span class="err" id="lerr"></span></div></form></div>`;
  $("#lf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await fetch("/portal/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: f.email.value, password: f.password.value }) }).then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
      });
      await boot();
    } catch (err) {
      $("#lerr").textContent = err.message;
    }
  });
}
function passwordView() {
  app.innerHTML = `<div class="card" style="max-width:460px;margin:40px auto"><h1>Смени временната парола</h1><p class="mute">Временната парола е за еднократен вход. Избери своя — поне 10 символа.</p><form id="pf"><label>Временна парола</label><input name="old" type="password" required /><label>Нова парола</label><input name="n1" type="password" minlength="10" autocomplete="new-password" required /><label>Нова парола отново</label><input name="n2" type="password" minlength="10" autocomplete="new-password" required /><div class="row" style="margin-top:12px"><button class="primary">Запази</button><span class="err" id="perr"></span></div></form></div>`;
  $("#pf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.n1.value !== f.n2.value) return ($("#perr").textContent = "Паролите не съвпадат.");
    try {
      await api("/password", { method: "POST", body: { oldPassword: f.old.value, newPassword: f.n1.value } });
      toast("Паролата е сменена — влез отново.");
      me = null;
      loginView();
    } catch (err) {
      $("#perr").textContent = err.message;
    }
  });
}

// ── inbox ────────────────────────────────────────────────────
const ST = { new: ["обработва се", ""], awaiting_approval: ["чака одобрение", "warn"], replied: ["отговорено", "ok"], customer_replied: ["клиентът отговори", "warn"], spam: ["спам", "bad"], closed: ["затворено", ""], error: ["грешка", "bad"] };
const eur = (c) => (c == null ? "—" : `${(c / 100).toFixed(2).replace(".", ",")} €`);
let team = null;
let selected = null;
async function inboxView() {
  const d = await api("/inquiries");
  const fu = new Set(d.followUps);
  let banner = "";
  if (me.user.role === "owner") {
    const a = await api("/account").catch(() => null);
    if (a && a.onboarding.done < a.onboarding.total) banner = `<div class="card"><h2>Първи стъпки (${a.onboarding.done}/${a.onboarding.total})</h2>${a.onboarding.steps.map((s) => `<div>${s.done ? "✅" : "⬜"} ${esc(s.label)}</div>`).join("")}<p class="mute">Ценоразпис → „Каталог“ · работно време и проверка на формата → „Настройки“.</p></div>`;
  }
  app.innerHTML = `<h1>Запитвания</h1>${banner}<div class="grid"><div class="list" id="ilist">${d.list.length ? d.list.map((q) => `<div class="item ${q.id === selected ? "sel" : ""}" data-id="${q.id}"><div class="row"><b>${esc(q.name || q.email || q.phone)}</b><span class="tag ${ST[q.status]?.[1] || ""}">${ST[q.status]?.[0] || esc(q.status)}</span>${fu.has(q.id) ? '<span class="tag warn">последващ контакт</span>' : ""}${q.urgency === "high" ? '<span class="tag bad">спешно</span>' : ""}${q.score != null ? `<span class="tag ${q.score >= 70 ? "ok" : ""}" title="оценка на запитването">${q.score}</span>` : ""}${q.source === "email" ? '<span class="tag">✉</span>' : ""}</div><div class="mute">${esc(me.categories[q.category] || "")} · ${dt(q.received_at)}</div><div>${esc((q.summary || q.message).slice(0, 110))}</div></div>`).join("") : `<p class="mute">Още няма запитвания. Сложи формата на сайта си (раздел „Форма за сайта“).</p>`}</div><div id="idetail"></div></div>`;
  $("#ilist").addEventListener("click", (e) => {
    const it = e.target.closest("[data-id]");
    if (!it) return;
    selected = it.dataset.id;
    document.querySelectorAll(".item").forEach((x) => x.classList.toggle("sel", x.dataset.id === selected));
    detail(selected);
  });
  if (selected && d.list.some((q) => q.id === selected)) detail(selected);
}
async function detail(id) {
  const q = await api(`/inquiries/${id}`);
  const box = $("#idetail");
  // no AI draft yet (or no AI at all): the team can still answer by hand
  const manual = !q.draft && !["spam", "closed"].includes(q.status);
  const draft = q.draft || (manual ? { subject: ({ bg: "Относно вашето запитване", en: "Re: your inquiry", de: "Ihre Anfrage", ro: "Solicitarea dvs.", ru: "Ваш запрос", tr: "Talebiniz", el: "Το αίτημά σας", fr: "Votre demande", es: "Su consulta", it: "La sua richiesta" })[q.lang] || "Re: your inquiry", body: `\n\n${me.tenant.settings.signature || me.tenant.settings.displayName || me.tenant.name}` } : null);
  const canSend = q.email && ["new", "error", "awaiting_approval", "replied"].includes(q.status) && me.mail;
  box.innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">${esc(q.name || "Клиент")}</h2><span class="tag">${esc(me.categories[q.category] || "необработено")}</span><span class="mute">${dt(q.received_at)}</span></div>
    <p class="mute">${q.email ? `✉ ${esc(q.email)}` : ""} ${q.phone ? `☎ ${esc(q.phone)}` : ""} ${q.page_url ? `· от ${esc(q.page_url)}` : ""}</p>
    <div class="msg">${esc(q.message)}</div>
    ${q.summary ? `<p><b>Резюме:</b> ${esc(q.summary)}</p>` : ""}
    ${q.ai?.missingInfo?.length ? `<p class="mute"><b>Да се уточни:</b> ${esc(q.ai.missingInfo.join("; "))}</p>` : ""}
    <div class="row"><label style="margin:0">Етап</label><select id="stage" style="width:auto">${Object.entries(me.stages).map(([k, v]) => `<option value="${k}" ${k === q.stage ? "selected" : ""}>${esc(v)}</option>`).join("")}</select><label style="margin:0">Стойност €</label><input id="val" type="number" min="0" step="1" value="${q.valueEur ?? ""}" style="width:120px" /><button id="savestage">Запази</button></div>
  </div>
  ${draft ? `<div class="card"><h2>Отговор ${q.status === "replied" ? "(изпратен)" : manual ? "— напиши го сам" : "— провери и редактирай"}</h2><label>Тема</label><input id="dsub" value="${esc(draft.subject)}" /><label>Текст</label><textarea id="dbody" rows="10">${esc(draft.body)}</textarea>
    <p class="mute">${manual ? (q.status === "new" ? "AI още подготвя чернова (или в момента няма AI) — можеш да отговориш и сам." : "") : "AI е видял запитването без име, имейл и телефон."} Проверете цени, срокове и обещания — изпраща се само след вашето одобрение.${q.email ? "" : " Клиентът е оставил само телефон — обадете се."}${me.mail ? "" : " Изпращането на имейли още не е настроено от доставчика на услугата."}</p>
    <div class="row">${canSend ? `<button class="primary" id="send">✓ Одобри и изпрати</button>` : ""}<button id="redraft">↻ Нова чернова</button><button id="spam">Спам</button><button id="close">Затвори</button></div></div>` : ""}
  <div id="sales"></div>
  ${q.messages.length ? `<div class="card"><h2>Съобщения</h2><table>${q.messages.map((m) => `<tr><td>${esc(m.kind === "reply" ? "отговор" : m.kind)}</td><td>${esc(m.to_addr)}</td><td><span class="tag ${m.status === "sent" ? "ok" : m.status === "failed" || m.status === "blocked" ? "bad" : m.status === "unknown" || m.status === "simulated" ? "warn" : ""}">${esc(m.status === "simulated" ? "симулация (не е изпратено)" : m.status)}</span> ${esc(m.error || "")}</td><td class="mute">${esc(m.approved_by || "")} · ${dt(m.sent_at || m.created_at)}</td></tr>`).join("")}</table></div>` : ""}`;
  salesPanel(q).catch((err) => ($("#sales").innerHTML = `<div class="card err">${esc(err.message)}</div>`));
  $("#savestage")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/inquiries/${id}`, { method: "PATCH", body: { stage: $("#stage").value, valueEur: $("#val").value === "" ? null : Number($("#val").value) } });
    toast("Запазено.");
  }));
  $("#send")?.addEventListener("click", (e) => busy(e.target, async () => {
    if (!confirm(`Да изпратя ли отговора до ${q.email}?`)) return;
    const r = await api(`/inquiries/${id}/send`, { method: "POST", body: { subject: $("#dsub").value, body: $("#dbody").value } });
    toast(r.message.status === "sent" ? "Изпратено." : r.message.status === "simulated" ? "Симулация: НЕ е изпратено (тестов режим)." : `Не е изпратено: ${r.message.error || r.message.status}`);
    inboxView();
  }));
  $("#redraft")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/inquiries/${id}/redraft`, { method: "POST" });
    toast("AI подготвя нова чернова…");
    setTimeout(inboxView, 2500);
  }));
  for (const [sel, status] of [["#spam", "spam"], ["#close", "closed"]]) $(sel)?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/inquiries/${id}`, { method: "PATCH", body: { status } });
    inboxView();
  }));
}

// ── sales on an inquiry: score, assignee, conversation, quote, visit ──
async function salesPanel(q) {
  team ||= await api("/team");
  const [thread, quotes, slots] = await Promise.all([api(`/inquiries/${q.id}/thread`), api(`/inquiries/${q.id}/quotes`), api(`/slots?days=10`).catch(() => [])]);
  const why = (() => { try { return JSON.parse(q.score_why || "[]"); } catch { return []; } })();
  const qd = quotes.find((x) => x.status === "draft");
  const S = me.tenant.settings;
  const fmtSlot = (s) => new Date(s.startsAt).toLocaleString("bg-BG", { timeZone: S.timezone || "Europe/Sofia", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  $("#sales").innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">Продажба</h2>${q.score != null ? `<span class="tag ${q.score >= 70 ? "ok" : ""}">оценка ${q.score}/100</span>` : ""}<label style="margin:0 0 0 auto">Отговаря</label><select id="asg" style="width:auto"><option value="">—</option>${team.map((u) => `<option value="${u.id}" ${u.id === q.assigned_user_id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>${why.length ? `<p class="mute">${esc(why.join(" · "))}</p>` : ""}</div>
    <div class="card"><h2>Разговор</h2>${thread.map((m) => `<div class="msg" style="margin:6px 0;${m.direction === "out" ? "border-left:3px solid #0a7d3c" : m.direction === "note" ? "border-left:3px solid #999;opacity:.85" : "border-left:3px solid #2563eb"}"><div class="mute">${m.direction === "out" ? "→ изпратено" : m.direction === "note" ? "✎ бележка" : "← клиент"} · ${esc(m.channel)} · ${dt(m.at)}${m.status && m.status !== "sent" ? ` · ${esc(m.status === "simulated" ? "симулация" : m.status)}` : ""}${m.from ? ` · ${esc(m.from)}` : ""}</div>${m.subject ? `<b>${esc(m.subject)}</b><br>` : ""}${esc(String(m.body).slice(0, 1500))}</div>`).join("")}
      <div class="row"><input id="note" placeholder="вътрешна бележка (клиентът не я вижда)" style="flex:1" /><button id="addnote">Добави</button></div></div>
    <div class="card"><h2>Оферта</h2>${quotes.filter((x) => x.status !== "draft").map((x) => `<div class="row"><b>№ ${esc(x.number)}</b> ${eur(x.total_cents)}${x.estimate ? " (ориентировъчно)" : ""}<span class="tag ${x.status === "accepted" ? "ok" : x.status === "declined" ? "bad" : ""}">${esc({ sent: "изпратена", simulated: "симулация", approved: "одобрена", accepted: "ПРИЕТА", declined: "отказана" }[x.status] || x.status)}</span></div>`).join("")}
      ${qd ? `<table id="qlines"><tr><th>Услуга</th><th>Кол.</th><th>Ед. цена</th><th>Източник</th></tr>${qd.lines.map((l, i) => `<tr data-i="${i}"><td>${esc(l.name)}</td><td><input class="qq" type="number" min="0.01" step="0.5" value="${l.qty}" style="width:70px" /></td><td>${l.catalogId ? `${l.estimate ? `${eur(l.fromCents)} – ` : ""}${eur(l.unitCents)}` : `<input class="qp" type="number" min="0" step="0.01" value="${l.unitCents == null ? "" : l.unitCents / 100}" placeholder="цена €" style="width:90px" />`}</td><td class="mute">${l.catalogId ? (l.estimate ? "ценоразпис (диапазон)" : "ценоразпис") : "ръчно — въведи цена"}</td></tr>`).join("")}</table>
        <p><b>Общо: ${eur(qd.total_cents)}</b>${qd.estimate ? " (ориентировъчно — има ценови диапазон)" : ""}</p>${qd.notes ? `<p class="mute">${esc(qd.notes)}</p>` : ""}
        <div class="row"><button id="qsave">Запази промените</button>${q.email ? `<button class="primary" id="qsend">✓ Одобри и изпрати офертата</button>` : ""}</div>` : `<button id="qdraft">✦ Подготви оферта от ценоразписа</button><p class="mute">AI само разпознава какво иска клиентът; цените са от вашия ценоразпис. Неразпознатото остава за ръчна цена.</p>`}</div>
    <div class="card"><h2>Посещение</h2>${slots.length ? `<div class="row"><select id="slot" style="width:auto">${slots.slice(0, 40).map((s) => `<option value="${s.startsAt}">${esc(fmtSlot(s))}</option>`).join("")}</select><input id="baddr" placeholder="адрес (по желание)" style="flex:1" /><select id="bwho" style="width:auto"><option value="">кой отива</option>${team.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join("")}</select>${q.email ? `<button id="bsend">Предложи час</button>` : ""}</div><p class="mute">Клиентът потвърждава с бутон по имейла. Свободните часове са от работното ви време (Настройки) минус записаните.</p>` : `<p class="mute">Няма свободни часове в следващите 10 дни (или не е зададено работно време в Настройки).</p>`}</div>`;
  $("#asg").addEventListener("change", (e) => api(`/inquiries/${q.id}/assign`, { method: "POST", body: { userId: e.target.value || null } }).then(() => toast("Запазено.")).catch((err) => toast(err.message)));
  $("#addnote").addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/inquiries/${q.id}/notes`, { method: "POST", body: { text: $("#note").value } });
    salesPanel(q);
  }));
  const lines = () => qd.lines.map((l, i) => {
    const tr = document.querySelector(`#qlines tr[data-i="${i}"]`);
    const qty = Number(tr.querySelector(".qq").value) || l.qty;
    const p = tr.querySelector(".qp");
    return { ...l, qty, unitCents: p ? (p.value === "" ? null : Math.round(Number(p.value) * 100)) : l.unitCents };
  });
  $("#qdraft")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/inquiries/${q.id}/quotes/draft`, { method: "POST" });
    salesPanel(q);
  }));
  $("#qsave")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/quotes/${qd.id}`, { method: "PUT", body: { lines: lines() } });
    salesPanel(q);
  }));
  $("#qsend")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api(`/quotes/${qd.id}`, { method: "PUT", body: { lines: lines() } });
    if (!confirm(`Да изпратя ли офертата до ${q.email}?`)) return;
    const r = await api(`/quotes/${qd.id}/send`, { method: "POST" });
    toast(r.message.status === "sent" ? "Офертата е изпратена." : r.message.status === "simulated" ? "Симулация: НЕ е изпратено." : `Не е изпратено: ${r.message.error || r.message.status}`);
    salesPanel(q);
  }));
  $("#bsend")?.addEventListener("click", (e) => busy(e.target, async () => {
    if (!confirm(`Да предложа ли часа на ${q.email}?`)) return;
    const r = await api(`/inquiries/${q.id}/booking`, { method: "POST", body: { startsAt: Number($("#slot").value), address: $("#baddr").value, assignedUserId: $("#bwho").value || null } });
    toast(r.message.status === "sent" ? "Предложението е изпратено." : r.message.status === "simulated" ? "Симулация: НЕ е изпратено." : `Не е изпратено: ${r.message.error || r.message.status}`);
    salesPanel(q);
  }));
}

// ── catalog (prices for quotes) ──
async function catalogView() {
  const list = await api("/catalog");
  const owner = me.user.role === "owner";
  app.innerHTML = `<h1>Каталог и цени</h1><p class="mute">Офертите вземат цените ОТ ТУК. Цена „от–до“ се показва на клиента като ориентировъчна.</p>
    <div class="card"><table><tr><th>Услуга</th><th>Ед.</th><th>Цена</th><th>Продължителност</th><th></th></tr>${list.map((c) => `<tr data-id="${c.id}"><td>${esc(c.name)}${c.notes ? `<div class="mute">${esc(c.notes)}</div>` : ""}</td><td>${esc(c.unit)}</td><td>${c.priceEur != null ? `${c.priceEur} €` : `${c.priceFromEur} – ${c.priceToEur ?? "?"} €`}${c.active ? "" : ' <span class="tag">изключена</span>'}</td><td>${c.durationMin ? `${c.durationMin} мин.` : ""}</td><td>${owner ? '<button data-del>✕</button>' : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="mute">Още няма услуги.</td></tr>'}</table></div>
    ${owner ? `<div class="card"><h2>Нова услуга</h2><div class="row"><input id="cn" placeholder="напр. Монтаж на климатик до 12000 BTU" style="flex:2" /><input id="cu" placeholder="бр." style="width:70px" /></div>
      <div class="row"><input id="cp" type="number" min="0" step="0.01" placeholder="точна цена €" style="width:130px" /><span class="mute">или</span><input id="cf" type="number" min="0" step="0.01" placeholder="от €" style="width:100px" /><input id="ct" type="number" min="0" step="0.01" placeholder="до €" style="width:100px" /><input id="cd" type="number" min="0" placeholder="мин." style="width:80px" /></div>
      <input id="cnotes" placeholder="бележка (кога важи цената)" /><button class="primary" id="cadd" style="margin-top:8px">Добави</button></div>` : ""}`;
  const num = (id) => ($(id).value === "" ? null : Number($(id).value));
  $("#cadd")?.addEventListener("click", (e) => busy(e.target, async () => {
    await api("/catalog", { method: "POST", body: { name: $("#cn").value, unit: $("#cu").value || "бр.", priceEur: num("#cp"), priceFromEur: num("#cf"), priceToEur: num("#ct"), durationMin: num("#cd"), notes: $("#cnotes").value } });
    catalogView();
  }));
  app.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => busy(b, async () => {
    if (!confirm("Да изтрия ли услугата от каталога?")) return;
    await api(`/catalog/${b.closest("tr").dataset.id}`, { method: "DELETE" });
    catalogView();
  })));
}

// ── calendar (visits) ──
async function calendarView() {
  const list = await api("/bookings");
  const S = me.tenant.settings;
  const fmt = (t) => new Date(t).toLocaleString("bg-BG", { timeZone: S.timezone || "Europe/Sofia", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  app.innerHTML = `<h1>Посещения</h1><div class="card"><table><tr><th>Кога</th><th>Клиент</th><th>Адрес</th><th>Статус</th><th></th></tr>${list.map((b) => `<tr data-id="${b.id}"><td>${esc(fmt(b.starts_at))}</td><td>${esc(b.customer || b.email || "")}${b.phone ? ` · ${esc(b.phone)}` : ""}</td><td>${esc(b.address || "")}</td><td><span class="tag ${b.status === "confirmed" ? "ok" : b.status === "proposed" ? "warn" : ""}">${esc({ proposed: "предложен", confirmed: "потвърден", declined: "отказан", cancelled: "отменен" }[b.status] || b.status)}</span>${b.reminder_at ? ' <span class="mute">напомнено</span>' : ""}</td><td>${["proposed", "confirmed"].includes(b.status) ? "<button data-cancel>Отмени</button>" : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="mute">Няма записани посещения.</td></tr>'}</table></div>`;
  app.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () => busy(b, async () => {
    if (!confirm("Да отменя ли посещението? (Клиентът НЕ се уведомява автоматично — обадете му се.)")) return;
    await api(`/bookings/${b.closest("tr").dataset.id}/cancel`, { method: "POST" });
    calendarView();
  })));
}

// ── knowledge base ───────────────────────────────────────────
async function kbView() {
  const kb = await api("/kb");
  app.innerHTML = `<div id="kbw"><h1>Знания за фирмата</h1><p class="mute">AI използва САМО това за цени, услуги, райони, работно време и условия. Каквото липсва тук, отговорът казва, че ще бъде потвърдено.</p>
    <div class="card"><label>Заглавие</label><input id="kt" placeholder="напр. Цени и монтаж" /><label>Съдържание</label><textarea id="kc" placeholder="Факти, които клиентите питат"></textarea><button class="primary" id="kadd" style="margin-top:8px">+ Добави</button></div>
    ${kb.map((k) => `<div class="card" data-k="${k.id}"><input class="kt" value="${esc(k.title)}" /><textarea class="kc">${esc(k.content)}</textarea><div class="row" style="margin-top:6px"><button class="ksave">Запази</button><button class="kdel">Изтрий</button><span class="mute">${dt(k.updated_at)}</span></div></div>`).join("")}</div>`;
  $("#kadd").addEventListener("click", (e) => busy(e.target, async () => {
    await api("/kb", { method: "POST", body: { title: $("#kt").value, content: $("#kc").value } });
    kbView();
  }));
  $("#kbw").addEventListener("click", (e) => {
    const card = e.target.closest("[data-k]");
    if (!card) return;
    if (e.target.classList.contains("ksave")) busy(e.target, async () => {
      await api(`/kb/${card.dataset.k}`, { method: "PUT", body: { title: $(".kt", card).value, content: $(".kc", card).value } });
      toast("Запазено.");
    });
    if (e.target.classList.contains("kdel")) busy(e.target, async () => {
      if (!confirm("Да изтрия ли записа?")) return;
      await api(`/kb/${card.dataset.k}`, { method: "DELETE" });
      kbView();
    });
  });
}

// ── results ──────────────────────────────────────────────────
async function statsView() {
  const a = await api("/analytics?days=30");
  app.innerHTML = `<h1>Резултати · последните 30 дни</h1><div class="kpis">
    <div class="kpi"><span class="mute">Запитвания</span><b>${a.total}</b><span class="mute">+${a.spam} спам</span></div>
    <div class="kpi"><span class="mute">Отговорени</span><b>${a.replied}</b><span class="mute">${a.awaiting} чакат</span></div>
    <div class="kpi"><span class="mute">Време за отговор</span><b>${a.medianResponseMin == null ? "—" : `${a.medianResponseMin} мин.`}</b><span class="mute">медиана · средно ${a.avgResponseMin ?? "—"}</span></div>
    <div class="kpi"><span class="mute">Спечелени</span><b>${a.won}</b><span class="mute">${a.conversionPct == null ? "—" : `${a.conversionPct}%`} конверсия</span></div>
    <div class="kpi"><span class="mute">Стойност (спечелени)</span><b>${a.wonValueEur.toLocaleString("bg-BG")} €</b><span class="mute">въведена от вас</span></div>
    <div class="kpi"><span class="mute">Последващ контакт</span><b>${a.followUpsDue}</b><span class="mute">чакат</span></div></div>
    <div class="card" style="margin-top:14px"><h2>По вид</h2>${Object.entries(a.byCategory).map(([k, n]) => `<span class="tag">${esc(me.categories[k] || k)}: ${n}</span>`).join(" ") || "—"}<h2 style="margin-top:12px">По етап</h2>${Object.entries(a.byStage).map(([k, n]) => `<span class="tag">${esc(me.stages[k])}: ${n}</span>`).join(" ")}</div>`;
}

// ── form code ────────────────────────────────────────────────
async function formView() {
  const f = await api("/form");
  app.innerHTML = `<h1>Форма за сайта</h1>${f.note ? `<div class="card err">${esc(f.note)}</div>` : ""}
    <div class="card"><h2>Вариант 1 — скрипт (препоръчително)</h2><p class="mute">Сложи го там, където искаш формата.</p><pre class="code">${esc(f.script)}</pre></div>
    <div class="card"><h2>Вариант 2 — вградена страница (iframe)</h2><pre class="code">${esc(f.iframe)}</pre></div>
    <div class="card"><h2>Вариант 3 — от собствена форма (API)</h2><p class="mute">POST с JSON: name, email, phone, message (+ по желание idempotencyKey). Поне имейл или телефон.</p><pre class="code">${esc(f.api)}</pre></div>`;
}

// ── account: plan, usage, first steps, tickets ───────────────
async function accountView() {
  const a = await api("/account");
  const lim = a.limits, u = a.usage;
  app.innerHTML = `<div id="accw"><h1>Акаунт</h1>
    <div class="card"><h2>Абонамент</h2>${a.subscription ? `<p>${esc({ trialing: "Пробен период", active: "Активен", past_due: "Просрочено плащане", paused: "Пауза" }[a.subscription.status] || a.subscription.status)} · ${a.subscription.priceEur} € / ${a.subscription.interval === "year" ? "година" : "месец"} · до ${dt(a.subscription.status === "trialing" ? a.subscription.trialEnd : a.subscription.periodEnd)}</p>` : `<p class="mute">Няма активен абонамент.</p>`}
      <p>Запитвания този месец: <b>${u.inquiriesThisMonth}</b>${lim.inquiriesPerMonth != null ? ` от ${lim.inquiriesPerMonth}` : ""} · потребители: <b>${u.users}</b>${lim.users != null ? ` от ${lim.users}` : ""}</p>
      ${a.subscription?.stripe && me.user.role === "owner" ? '<button id="billing">Плащания, фактури и карта (Stripe)</button>' : ""}
      ${lim.inquiriesPerMonth != null && u.inquiriesThisMonth >= lim.inquiriesPerMonth ? `<p class="err">Лимитът е достигнат — новите запитвания се пазят, но без AI чернова. Свържете се с нас за по-голям план.</p>` : ""}</div>
    <div class="card"><h2>Първи стъпки (${a.onboarding.done}/${a.onboarding.total})</h2>${a.onboarding.steps.map((s) => `<div>${s.done ? "✅" : "⬜"} ${esc(s.label)}</div>`).join("")}</div>
    <div class="card"><h2>Проблем или идея</h2><div class="row"><select id="tk-kind" style="width:auto"><option value="ticket">Проблем</option><option value="feature">Идея за функция</option></select><input id="tk-title" placeholder="Кратко заглавие" style="flex:1" /></div><label>Подробности</label><textarea id="tk-body" rows="3"></textarea><button class="primary" id="tk-send" style="margin-top:8px">Изпрати</button>
      ${a.tickets.length ? `<table style="margin-top:10px">${a.tickets.map((t) => `<tr><td>${t.kind === "feature" ? "идея" : "проблем"}</td><td>${esc(t.title)}</td><td class="mute">${esc({ open: "отворен", in_progress: "в работа", done: "готово", wontfix: "няма да се прави" }[t.status] || t.status)}</td><td class="mute">${dt(t.created_at)}</td></tr>`).join("")}</table>` : ""}</div></div>`;
  $("#billing")?.addEventListener("click", (e) => busy(e.target, async () => {
    const r = await api("/billing-portal");
    location.href = r.url; // Stripe's own page: your invoices, card and cancellation
  }));
  $("#tk-send").addEventListener("click", (e) => busy(e.target, async () => {
    await api("/tickets", { method: "POST", body: { kind: $("#tk-kind").value, title: $("#tk-title").value, body: $("#tk-body").value } });
    toast("Изпратено — благодарим!");
    accountView();
  }));
}

// ── settings (owner role) ────────────────────────────────────
async function settingsView() {
  const d = await api("/settings");
  const s = d.settings;
  app.innerHTML = `<div id="setw"><h1>Настройки</h1><div class="card"><label>Име на подателя</label><input id="s-name" value="${esc(s.displayName)}" /><label>Отговорите от клиенти отиват на (имейл)</label><input id="s-reply" type="email" value="${esc(s.replyTo)}" /><label>Подпис</label><textarea id="s-sig" rows="3">${esc(s.signature)}</textarea><label>Работно време</label><input id="s-hours" value="${esc(s.businessHours)}" /><label>Известия за нови запитвания до (имейли, със запетая)</label><input id="s-notify" value="${esc(s.notifyEmails.join(", "))}" /><label>Сайтове, от които се приема формата (празно = всички)</label><input id="s-origins" value="${esc(s.allowedOrigins.join(", "))}" placeholder="https://www.моятсайт.bg" /><label>Напомняне за последващ контакт след (дни)</label><input id="s-fu" type="number" min="1" max="30" value="${s.followUpDays}" style="width:100px" /><label>Запитванията се изтриват автоматично след (дни, 0 = пазят се)</label><input id="s-ret" type="number" min="0" max="3650" value="${s.retentionDays || 0}" style="width:100px" />
    <label><input type="checkbox" id="s-auto" ${s.autoSend.enabled ? "checked" : ""} style="width:auto" /> Автоматично изпращане без одобрение за видовете:</label><input id="s-autocats" value="${esc(s.autoSend.categories.join(", "))}" placeholder="напр. question" /><p class="mute">По подразбиране всеки отговор чака одобрение. Включи автоматично изпращане само за видове, при които грешка не струва нищо.</p>
    <button class="primary" id="s-save">Запази</button></div>
    <div class="card"><h2>Работно време, посещения и оферти</h2>
      ${["1", "2", "3", "4", "5", "6", "7"].map((d) => `<div class="row"><label style="width:40px;margin:0">${["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"][d]}</label><input class="sch" data-d="${d}" value="${esc((s.schedule?.[d] || []).map((x) => x.join("-")).join(", "))}" placeholder="почивен (напр. 09:00-13:00, 14:00-18:00)" /></div>`).join("")}
      <div class="row"><label style="margin:0">Час (мин.)</label><input id="s-slot" type="number" min="15" max="480" value="${s.slotMin || 60}" style="width:90px" /><label style="margin:0">ДДС %</label><input id="s-vat" type="number" min="0" max="30" value="${s.vatRate ?? 20}" style="width:80px" /><label style="margin:0">Оферта важи (дни)</label><input id="s-qv" type="number" min="1" max="120" value="${s.quoteValidDays || 14}" style="width:80px" /></div>
      <label><input type="checkbox" id="s-rem" ${s.bookingReminders ? "checked" : ""} style="width:auto" /> Изпращай на клиента напомняне 24 ч. преди потвърдено посещение</label>
      <label><input type="checkbox" id="s-aa" ${s.autoAssign ? "checked" : ""} style="width:auto" /> Разпределяй новите запитвания поравно между служителите</label>
      <button class="primary" id="s-save2" style="margin-top:8px">Запази</button></div>
    <div class="card"><h2>Входящи имейли</h2><p class="mute">Препращайте имейлите от вашата поща (или от услуга за входящи имейли като Postmark) към този адрес — те влизат като запитвания или продължават разговора с клиента. Адресът е таен: не го публикувайте.</p><div class="row"><button id="s-inb">Покажи адреса</button><code id="s-inbu" style="word-break:break-all"></code></div></div>
    <div class="card"><h2>Формата на сайта ви</h2><div class="row"><input id="s-site" value="${esc(s.siteUrl || "")}" placeholder="https://www.вашият-сайт.bg/kontakti" style="flex:1" /><button id="s-ver">Провери</button></div><p class="mute" id="s-verr">${s.formVerifiedAt ? `✅ Проверено на ${dt(s.formVerifiedAt)}` : "Още не е проверено."}</p></div>
    <div class="card"><h2>Екип</h2><table>${d.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role === "owner" ? "собственик" : "служител"}</td><td class="mute">${u.last_login ? `влизал ${dt(u.last_login)}` : "още не е влизал"}</td><td><button data-reset="${u.id}">Нова временна парола</button> ${u.id === me.user.id ? "" : `<button data-del="${u.id}">Премахни</button>`}</td></tr>`).join("")}</table>
    <div class="row" style="margin-top:8px"><input id="u-email" type="email" placeholder="имейл" style="max-width:240px" /><input id="u-name" placeholder="име" style="max-width:180px" /><select id="u-role" style="width:auto"><option value="staff">служител</option><option value="owner">собственик</option></select><button id="u-add">+ Добави</button></div><div id="u-pass"></div></div>
    <div class="card"><h2>Вашите данни</h2><p class="mute">Изтеглете всичко, което пазим за вашия акаунт (JSON), или изтрийте данните на един ваш клиент по негово искане. Адресът му остава в списъка за отказ, за да не му се пише повече.</p>
    <div class="row"><button id="d-export">⇩ Изтегли всички данни</button><input id="d-email" type="email" placeholder="имейл на клиента" style="max-width:240px" /><button id="d-erase">Изтрий данните на този клиент</button></div></div>
    <div class="card"><h2>Дневник на действията</h2><table>${d.audit.map((x) => `<tr><td class="mute">${dt(x.at)}</td><td>${esc(x.email || "система")}</td><td>${esc(x.action)}</td><td class="mute">${esc(x.detail || "")}</td></tr>`).join("")}</table></div></div>`;
  const list = (v) => v.split(",").map((x) => x.trim()).filter(Boolean);
  $("#s-save").addEventListener("click", (e) => busy(e.target, async () => {
    await api("/settings", { method: "PUT", body: { displayName: $("#s-name").value.trim(), replyTo: $("#s-reply").value.trim(), signature: $("#s-sig").value, businessHours: $("#s-hours").value, notifyEmails: list($("#s-notify").value), allowedOrigins: list($("#s-origins").value), followUpDays: Number($("#s-fu").value) || 2, retentionDays: Math.max(0, Math.round(Number($("#s-ret").value) || 0)), autoSend: { enabled: $("#s-auto").checked, categories: list($("#s-autocats").value) } } });
    toast("Настройките са запазени.");
  }));
  $("#d-export").addEventListener("click", (e) => busy(e.target, async () => {
    const data = await api("/export");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    a.download = `leadpilot-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }));
  $("#d-erase").addEventListener("click", (e) => busy(e.target, async () => {
    const email = $("#d-email").value.trim();
    if (!email || !confirm(`Да изтрия ли окончателно всички запитвания и съобщения на ${email}?`)) return;
    const r = await api("/erase", { method: "POST", body: { email } });
    toast(`Изтрити: ${r.inquiries} запитвания, ${r.messages} съобщения.`);
    settingsView();
  }));
  $("#s-save2").addEventListener("click", (e) => busy(e.target, async () => {
    const schedule = {};
    for (const i of document.querySelectorAll(".sch")) {
      const v = i.value.trim();
      if (!v) continue;
      schedule[i.dataset.d] = v.split(",").map((x) => x.trim().split("-").map((y) => y.trim().padStart(5, "0")));
    }
    await api("/settings", { method: "PUT", body: { schedule, slotMin: Number($("#s-slot").value) || 60, vatRate: Number($("#s-vat").value), quoteValidDays: Number($("#s-qv").value) || 14, bookingReminders: $("#s-rem").checked, autoAssign: $("#s-aa").checked } });
    toast("Запазено.");
  }));
  $("#s-inb").addEventListener("click", (e) => busy(e.target, async () => ($("#s-inbu").textContent = (await api("/inbound")).url)));
  $("#s-ver").addEventListener("click", (e) => busy(e.target, async () => {
    const r = await api("/form/verify", { method: "POST", body: { url: $("#s-site").value } });
    $("#s-verr").textContent = r.found ? "✅ Формата е на сайта." : `⚠ ${r.note}`;
  }));
  const showPass = (who, pw) => ($("#u-pass").innerHTML = `<p class="mute">Временна парола за <b>${esc(who)}</b> (показва се само сега — предайте я лично): <code>${esc(pw)}</code></p>`);
  $("#u-add").addEventListener("click", (e) => busy(e.target, async () => {
    const r = await api("/users", { method: "POST", body: { email: $("#u-email").value, name: $("#u-name").value, role: $("#u-role").value } });
    await settingsView();
    showPass(r.user.email, r.tempPassword);
  }));
  $("#setw").addEventListener("click", (e) => {
    const r = e.target.closest("[data-reset]"), d2 = e.target.closest("[data-del]");
    if (r) busy(r, async () => {
      const x = await api(`/users/${r.dataset.reset}/reset`, { method: "POST" });
      showPass("потребителя", x.tempPassword);
    });
    if (d2) busy(d2, async () => {
      if (!confirm("Да премахна ли достъпа на този потребител?")) return;
      await api(`/users/${d2.dataset.del}`, { method: "DELETE" });
      settingsView();
    });
  });
}

// ── routing ──────────────────────────────────────────────────
const VIEWS = { inbox: inboxView, kb: kbView, stats: statsView, form: formView, account: accountView, settings: settingsView, catalog: catalogView, calendar: calendarView };
async function route() {
  if (!me) return loginView();
  if (me.user.mustChange) return passwordView();
  const r = location.hash.slice(1) || "inbox";
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${r}`));
  try {
    await (VIEWS[r] || inboxView)();
  } catch (err) {
    if (me) app.innerHTML = `<div class="card err">${esc(err.message)}</div>`;
  }
}
async function boot() {
  try {
    me = await api("/me");
  } catch {
    me = null;
  }
  if (me) {
    $("#nav").hidden = false;
    $("#who").textContent = `${me.tenant.name} · ${me.user.name}`;
    $("#nav-settings").hidden = me.user.role !== "owner";
  }
  route();
}
window.addEventListener("hashchange", route);
$("#logout").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => {});
  me = null;
  loginView();
});
setInterval(() => me && (location.hash || "#inbox") === "#inbox" && !document.activeElement?.closest?.("#idetail") && inboxView().catch(() => {}), 30000);
boot();
