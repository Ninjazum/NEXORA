// Knowledge Galaxy — everything NEXORA knows as one graph, with time:
//   nodes: memories, notes (data/brain), research reports and the sites they cite, missions, businesses, prospects,
//          financial analyses (by symbol), tags and Total Recall moments
//   edges: research → source site / business · mission → business · memory → mission / business / tags ·
//          note → [[note]] links and tags · prospect → business · analysis → symbol · recall → what it mentions
//   every node has `at` (when it appeared) and `until` (when it was archived / cancelled, if so) → the Time Machine
//   shows the graph as it was on any date. "Fly to source": each node carries the NEXORA screen (route) or URL.
// Total Recall: what you asked Jarvis and what it answered (HUD), plus moments you capture yourself, stored only on
// this computer — searchable on a timeline together with everything else. You can switch the chat capture off and
// forget any moment.
import { db, uid, kvGet, kvSet } from "../core/db.js";
import { bus } from "../bus.js";
import { listDocs, readDoc } from "../brain.js";

// table: recall (migration in core/db.js)

const J = (s, d) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const recallSettings = () => ({ chats: true, ...kvGet("recall.settings", {}) });
export const setRecallSettings = (p) => {
  const s = { ...recallSettings(), chats: p.chats === undefined ? recallSettings().chats : Boolean(p.chats) };
  kvSet("recall.settings", s);
  return s;
};

/** Save one Total Recall moment. kind: chat | note | decision | research | analysis */
export function recordRecall({ kind, title, body = "", refs = [], at = Date.now() }) {
  if (kind === "chat" && !recallSettings().chats) return null;
  const id = uid(10);
  db.prepare("INSERT INTO recall (id, kind, title, body, refs, at) VALUES (?,?,?,?,?,?)").run(id, String(kind).slice(0, 20), cut(title, 200) || "—", String(body || "").slice(0, 6000), JSON.stringify(refs.slice(0, 20)), at);
  bus.emit("knowledge.changed");
  return id;
}
export function forgetRecall({ id = null, before = null } = {}) {
  const n = id ? db.prepare("DELETE FROM recall WHERE id = ?").run(id).changes : before ? db.prepare("DELETE FROM recall WHERE at < ?").run(Number(before)).changes : 0;
  bus.emit("knowledge.changed");
  return { deleted: n };
}
// capture the moments that already happen elsewhere (answers to decisions, finished research)
bus.on("decision.answered", (d) => {
  try {
    const row = d?.id ? db.prepare("SELECT title, answer, mission_id FROM decisions WHERE id = ?").get(d.id) : null;
    if (row) recordRecall({ kind: "decision", title: `Решение: ${row.title}`, body: String(row.answer || ""), refs: row.mission_id ? [`mission:${row.mission_id}`] : [] });
  } catch {}
});
bus.on("research.done", (r) => {
  try {
    const row = r?.id ? db.prepare("SELECT objective FROM research WHERE id = ?").get(r.id) : null;
    if (row) recordRecall({ kind: "research", title: `Проучване завърши: ${row.objective}`, refs: [`research:${r.id}`] });
  } catch {}
});

const TAG = (t) => `tag:${String(t).toLowerCase().slice(0, 40)}`;
const domainOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

/** The whole graph (optionally as of a date, and/or filtered by text). */
export function buildGraph({ asOf = null, q = "", limit = 1500 } = {}) {
  const nodes = new Map();
  const edges = [];
  const add = (n) => {
    if (!nodes.has(n.id)) nodes.set(n.id, { size: 1, ...n });
    return nodes.get(n.id);
  };
  const link = (a, b, kind) => a && b && a !== b && edges.push({ source: a, target: b, kind });
  const tagNode = (t, at) => {
    const id = TAG(t);
    const n = add({ id, type: "tag", label: `#${t}`, at });
    n.at = Math.min(n.at ?? at, at);
    return id;
  };
  // businesses
  for (const b of db.prepare("SELECT id, name, status, created_at, updated_at FROM businesses").all())
    add({ id: `business:${b.id}`, type: "business", label: b.name, at: b.created_at, until: b.status === "archived" ? b.updated_at : null, route: "business", size: 4 });
  // missions
  for (const m of db.prepare("SELECT id, title, status, data, created_at, updated_at FROM missions ORDER BY created_at DESC LIMIT 300").all()) {
    const d = J(m.data, {});
    add({ id: `mission:${m.id}`, type: "mission", label: m.title, at: m.created_at, until: m.status === "cancelled" ? m.updated_at : null, route: "commander", status: m.status, size: 2.5 });
    if (d.businessId) link(`mission:${m.id}`, `business:${d.businessId}`, "за бизнес");
  }
  // memories
  for (const r of db.prepare("SELECT id, kind, scope, title, content, tags, source, confidence, status, mission_id, created_at, updated_at FROM memories ORDER BY updated_at DESC LIMIT 800").all()) {
    const id = `memory:${r.id}`;
    add({ id, type: "memory", kind: r.kind, label: r.title, text: cut(r.content, 400), at: r.created_at, until: ["archived", "rejected"].includes(r.status) ? r.updated_at : null, route: "memory", confidence: r.confidence, source: r.source, size: 1.5 + r.confidence });
    for (const t of J(r.tags, []).slice(0, 6)) link(id, tagNode(t, r.created_at), "таг");
    if (r.mission_id) link(id, `mission:${r.mission_id}`, "от мисия");
    const bm = String(r.scope).match(/^business:(.+)$/);
    if (bm) link(id, `business:${bm[1]}`, "за бизнес");
  }
  // research and the sites it read
  for (const r of db.prepare("SELECT id, objective, status, report, business_id, created_at, finished_at FROM research ORDER BY created_at DESC LIMIT 200").all()) {
    const rep = J(r.report, null);
    const id = `research:${r.id}`;
    add({ id, type: "research", label: rep?.title || r.objective, text: cut(rep?.summary || r.objective, 400), at: r.created_at, until: r.status === "cancelled" ? r.finished_at : null, route: "research", quality: rep?.quality?.score ?? null, size: 3 });
    if (r.business_id) link(id, `business:${r.business_id}`, "за бизнес");
    for (const s of (rep?.sources || []).slice(0, 12)) {
      const d = domainOf(s.url);
      if (!d) continue;
      add({ id: `site:${d}`, type: "site", label: d, at: r.created_at, url: `https://${d}`, reliability: s.reliability?.score ?? null });
      link(id, `site:${d}`, "цитира");
    }
  }
  // prospects
  for (const p of db.prepare("SELECT id, name, domain, business_id, status, created_at FROM prospects ORDER BY created_at DESC LIMIT 200").all()) {
    add({ id: `prospect:${p.id}`, type: "prospect", label: p.name, at: p.created_at, route: "prospects", url: p.domain ? `https://${p.domain}` : null });
    if (p.business_id) link(`prospect:${p.id}`, `business:${p.business_id}`, "клиент за");
  }
  // financial analyses → symbols
  for (const f of db.prepare("SELECT id, pack, command, symbols, created_at FROM fin_reports WHERE status = 'done' ORDER BY created_at DESC LIMIT 200").all()) {
    for (const s of J(f.symbols, []).slice(0, 5)) {
      const id = `symbol:${String(s).toUpperCase()}`;
      const n = add({ id, type: "symbol", label: String(s).toUpperCase(), at: f.created_at, route: "finintel", size: 1.5 });
      n.size = Math.min(4, n.size + 0.3);
      n.at = Math.min(n.at, f.created_at);
    }
  }
  // notes (data/brain) with [[links]] and #tags
  try {
    for (const d of listDocs()) {
      const id = `note:${d.name}`;
      let body = "";
      try {
        body = readDoc(d.name);
      } catch {}
      add({ id, type: "note", label: d.title, text: cut(body.replace(/^#.*$/m, ""), 400), at: d.updatedAt, route: "brain", size: 2 });
      for (const m of body.matchAll(/\[\[([^\]]{1,60})\]\]/g)) link(id, `note:${m[1].toLowerCase().replace(/[^a-z0-9а-я_-]/gi, "-").replace(/-+/g, "-")}.md`, "връзка");
      for (const m of body.matchAll(/(?:^|\s)#([\p{L}0-9_-]{2,30})/gu)) link(id, tagNode(m[1], d.updatedAt), "таг");
    }
  } catch {}
  // Total Recall moments
  for (const r of db.prepare("SELECT * FROM recall ORDER BY at DESC LIMIT 300").all()) {
    const id = `recall:${r.id}`;
    add({ id, type: "recall", kind: r.kind, label: r.title, text: cut(r.body, 400), at: r.at, route: "galaxy", size: 1.2 });
    for (const ref of J(r.refs, [])) link(id, ref, "споменава");
  }
  // time machine + text filter
  let list = [...nodes.values()];
  if (asOf) list = list.filter((n) => (n.at ?? 0) <= asOf && !(n.until && n.until <= asOf));
  if (q) {
    const s = String(q).toLowerCase();
    const direct = new Set(list.filter((n) => `${n.label} ${n.text || ""}`.toLowerCase().includes(s)).map((n) => n.id));
    const hit = new Set(direct); // the matches and their direct neighbours (one step, not the whole chain)
    for (const e of edges) if (direct.has(e.source) || direct.has(e.target)) hit.add(e.source), hit.add(e.target);
    list = list.filter((n) => hit.has(n.id));
  }
  // tags only when they connect at least two things
  const ids = new Set(list.map((n) => n.id));
  let es = edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const deg = new Map();
  for (const e of es) deg.set(e.source, (deg.get(e.source) || 0) + 1), deg.set(e.target, (deg.get(e.target) || 0) + 1);
  list = list.filter((n) => n.type !== "tag" || (deg.get(n.id) || 0) >= 2).slice(0, limit);
  const keep = new Set(list.map((n) => n.id));
  es = es.filter((e) => keep.has(e.source) && keep.has(e.target));
  for (const n of list) n.degree = deg.get(n.id) || 0;
  const times = list.map((n) => n.at).filter(Number.isFinite);
  return { nodes: list, edges: es, asOf: asOf || null, range: times.length ? { from: Math.min(...times), to: Date.now() } : null, counts: Object.fromEntries([...new Set(list.map((n) => n.type))].map((t) => [t, list.filter((n) => n.type === t).length])) };
}

/** Total Recall timeline: recall moments + the dated things from everywhere, newest first. */
export function timeline({ q = "", from = 0, to = Date.now(), limit = 100 } = {}) {
  const g = buildGraph({ q });
  return g.nodes.filter((n) => n.type !== "tag" && n.type !== "site" && n.at >= from && n.at <= to).sort((a, b) => b.at - a.at).slice(0, limit).map((n) => ({ id: n.id, type: n.type, kind: n.kind || null, label: n.label, text: n.text || "", at: n.at, route: n.route || null, url: n.url || null }));
}
