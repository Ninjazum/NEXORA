// Competitor tracker for Shopify stores, based on their public catalog (/products.json).
// Polite by design: max 4 pages (1,000 products) per store, 1.5 s between requests, checks every few hours.
// Detects new products, removed products, price changes and stock changes, and finds trends across stores.
import crypto from "node:crypto";
import { jsonFile } from "../jsonfile.js";
import { bus, log } from "../bus.js";
import { safeFetch, assertPublicUrl } from "../core/netguard.js";

const db = jsonFile("competitors.json", { stores: [], catalogs: {}, events: [], settings: { intervalHours: 6 } });
const PAGES = 4, PER_PAGE = 250;
const GAP = () => Number(process.env.NEXORA_COMPETITOR_INTERVAL_MS ?? 1500);
/** The store has (or may have) more products than NEXORA reads, so a product can leave or enter the part it sees. */
const isPartial = (catalog) => catalog.length >= PAGES * PER_PAGE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normUrl(raw) {
  let u = String(raw || "").trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  return new URL(u).origin;
}

export const listCompetitors = () =>
  db.get().stores.map((s) => ({ ...s, products: (db.get().catalogs[s.id] || []).length, partial: isPartial(db.get().catalogs[s.id] || []) }));
export const competitorCatalog = (id) => db.get().catalogs[id] || [];
export const competitorEvents = (limit = 200) => db.get().events.slice(-limit).reverse();
export const competitorSettings = () => db.get().settings;

export function setCompetitorSettings({ intervalHours }) {
  db.get().settings.intervalHours = Math.max(1, Math.min(48, Number(intervalHours) || 6));
  db.save();
  return db.get().settings;
}

async function fetchCatalog(origin) {
  const out = [];
  for (let page = 1; page <= PAGES; page++) {
    // safeFetch: public addresses only, every redirect re-checked (SSRF protection)
    const res = await safeFetch(`${origin}/products.json?limit=${PER_PAGE}&page=${page}`, {
      headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; NEXORA-PriceMonitor/1.0)" },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 404) throw new Error("няма /products.json — магазинът не е Shopify или го е изключил");
    if (res.status === 429) throw new Error("магазинът ограничава заявките (429) — опитай по-късно");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json().catch(() => null);
    if (!body || !Array.isArray(body.products)) throw new Error("неочакван отговор — вероятно не е Shopify магазин");
    out.push(...body.products);
    if (body.products.length < PER_PAGE) break;
    if (page < PAGES) await sleep(GAP());
  }
  return out.map((p) => {
    const prices = p.variants.map((v) => Number(v.price)).filter((x) => x > 0);
    const compare = p.variants.map((v) => Number(v.compare_at_price)).filter((x) => x > 0);
    return {
      id: p.id,
      title: p.title,
      handle: p.handle,
      type: p.product_type || "",
      vendor: p.vendor || "",
      tags: Array.isArray(p.tags) ? p.tags : String(p.tags || "").split(",").map((t) => t.trim()).filter(Boolean),
      createdAt: p.created_at,
      publishedAt: p.published_at,
      price: prices.length ? Math.min(...prices) : null,
      compareAt: compare.length ? Math.max(...compare) : null,
      available: p.variants.some((v) => v.available !== false),
      variants: p.variants.length,
      image: p.images?.[0]?.src ?? null,
    };
  });
}

export async function addCompetitor({ url, name }) {
  const origin = normUrl(url);
  await assertPublicUrl(origin);
  const st = db.get();
  if (st.stores.some((s) => s.url === origin)) throw new Error("Този магазин вече се следи.");
  const store = { id: crypto.randomUUID().slice(0, 8), url: origin, name: (name || new URL(origin).hostname.replace(/^www\./, "")).slice(0, 60), addedAt: Date.now(), lastCheck: null, status: "new", error: null };
  st.stores.push(store);
  db.save();
  try {
    await checkCompetitor(store.id, { baseline: true });
  } catch (err) {
    st.stores = st.stores.filter((s) => s.id !== store.id);
    db.save();
    throw new Error(`${origin}: ${err.message}`);
  }
  return store;
}

export function removeCompetitor(id) {
  const st = db.get();
  st.stores = st.stores.filter((s) => s.id !== id);
  delete st.catalogs[id];
  db.save();
}

function pushEvent(ev) {
  const st = db.get();
  st.events.push({ ts: Date.now(), ...ev });
  if (st.events.length > 1500) st.events.splice(0, st.events.length - 1500);
}

/** Fetch the catalog and diff it against the previous snapshot. */
export async function checkCompetitor(id, { baseline = false } = {}) {
  const st = db.get();
  const store = st.stores.find((s) => s.id === id);
  if (!store) throw new Error("Няма такъв конкурент.");
  try {
    const next = await fetchCatalog(store.url);
    const prev = new Map((st.catalogs[id] || []).map((p) => [p.id, p]));
    // A password page or a maintenance app answers with an empty list. Keep what is known instead of reporting that
    // everything was removed.
    if (!next.length && prev.size) throw new Error("магазинът върна празен каталог — пазя последния известен");
    const partial = isPartial(next), wasPartial = isPartial([...prev.values()]);
    const since = store.lastOk || store.lastCheck || 0;
    const changes = { added: 0, removed: 0, price: 0, stock: 0 };
    if (!baseline && prev.size) {
      const nextIds = new Set(next.map((p) => p.id));
      for (const p of next) {
        const old = prev.get(p.id);
        if (!old) {
          // it may only have moved into the part NEXORA reads
          if ((partial || wasPartial) && !(Date.parse(p.publishedAt || p.createdAt) >= since)) continue;
          changes.added++;
          pushEvent({ storeId: id, store: store.name, kind: "new", title: p.title, price: p.price, image: p.image, url: `${store.url}/products/${p.handle}` });
          continue;
        }
        if (old.price && p.price && Math.abs(p.price - old.price) >= 0.01) {
          changes.price++;
          pushEvent({ storeId: id, store: store.name, kind: "price", title: p.title, from: old.price, to: p.price, pct: +(((p.price - old.price) / old.price) * 100).toFixed(1), url: `${store.url}/products/${p.handle}` });
        }
        if (old.available !== p.available) {
          changes.stock++;
          pushEvent({ storeId: id, store: store.name, kind: p.available ? "restock" : "soldout", title: p.title, url: `${store.url}/products/${p.handle}` });
        }
        p.priceHistory = [...(old.priceHistory || [{ t: old.seenAt || Date.now(), p: old.price }])];
        if (old.price !== p.price) p.priceHistory.push({ t: Date.now(), p: p.price });
        p.priceHistory = p.priceHistory.slice(-30);
        p.seenAt = old.seenAt;
      }
      for (const [pid, old] of prev) {
        // in a partly read store a missing product may only have moved out of that part
        if (!nextIds.has(pid) && !partial) {
          changes.removed++;
          pushEvent({ storeId: id, store: store.name, kind: "removed", title: old.title, price: old.price });
        }
      }
    }
    for (const p of next) {
      p.seenAt ||= Date.now();
      p.priceHistory ||= [{ t: Date.now(), p: p.price }];
    }
    st.catalogs[id] = next;
    Object.assign(store, { lastCheck: Date.now(), lastOk: Date.now(), status: "ok", error: null, lastChanges: changes });
    db.save();
    const total = changes.added + changes.removed + changes.price;
    if (total > 0) {
      log("info", "competitors", `${store.name}: +${changes.added} нови, −${changes.removed} махнати, ${changes.price} промени в цени`);
      bus.emit("commerce.event", { kind: "competitor", title: `🔎 ${store.name}: ${total} промени`, text: `+${changes.added} нови продукта · ${changes.price} промени в цени · ${changes.removed} премахнати · ${changes.stock} наличност` });
    }
    bus.emit("commerce.changed", "competitors");
    return { products: next.length, changes };
  } catch (err) {
    Object.assign(store, { lastCheck: Date.now(), status: "error", error: err.message });
    db.save();
    bus.emit("commerce.changed", "competitors");
    throw err;
  }
}

export async function checkDueCompetitors() {
  const st = db.get();
  const due = st.stores.filter((s) => !s.lastCheck || Date.now() - s.lastCheck > st.settings.intervalHours * 3600_000);
  for (const s of due) {
    await checkCompetitor(s.id).catch((e) => log("warn", "competitors", `${s.name}: ${e.message}`));
    await sleep(2000);
  }
}

// ── trend detection ──────────────────────────────────────────

const STOP = new Set("the a an and or for with of to in on by from your you new set pcs pc piece pieces 1 2 3 4 5 x mini pro max plus premium best kit pack".split(" "));
const words = (t) => String(t).toLowerCase().replace(/[^a-z0-9а-я\s-]/gi, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));

/**
 * Trend signals from the tracked catalogs: product keywords that several competitors added recently,
 * plus their newest launches. A signal, not proof of demand — validate before buying ads.
 */
export function trendSignals({ days = 30 } = {}) {
  const st = db.get();
  const since = Date.now() - days * 86400_000;
  const recent = [];
  for (const s of st.stores) {
    for (const p of st.catalogs[s.id] || []) {
      const t = Date.parse(p.publishedAt || p.createdAt || 0);
      if (t >= since) recent.push({ ...p, store: s.name, storeId: s.id, url: `${s.url}/products/${p.handle}`, launchedAt: t });
    }
  }
  const byWord = new Map();
  for (const p of recent) {
    const ws = new Set(words(p.title));
    // two-word phrases catch things like "sunset lamp"
    const arr = words(p.title);
    for (let i = 0; i < arr.length - 1; i++) ws.add(`${arr[i]} ${arr[i + 1]}`);
    for (const w of ws) {
      if (!byWord.has(w)) byWord.set(w, { term: w, stores: new Set(), products: [] });
      const e = byWord.get(w);
      e.stores.add(p.store);
      e.products.push({ title: p.title, store: p.store, price: p.price, url: p.url });
    }
  }
  const signals = [...byWord.values()]
    .filter((e) => e.stores.size >= 2 || (st.stores.length === 1 && e.products.length >= 3))
    .map((e) => ({ term: e.term, stores: [...e.stores], count: e.products.length, avgPrice: +(e.products.reduce((s, p) => s + (p.price || 0), 0) / e.products.length).toFixed(2), examples: e.products.slice(0, 4) }))
    .sort((a, b) => b.stores.length - a.stores.length || b.count - a.count || b.term.split(" ").length - a.term.split(" ").length)
    .slice(0, 25);
  return {
    days,
    stores: st.stores.length,
    recentLaunches: recent.sort((a, b) => b.launchedAt - a.launchedAt).slice(0, 30),
    signals,
  };
}
