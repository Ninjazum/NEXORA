// Meta Marketing API (Graph API). Auth: a System User access token with ads_management + ads_read,
// the ad account (act_…), and — only for creating campaigns — a Facebook Page and a Meta Pixel.
// NEXORA creates everything PAUSED; activating spend is a separate action that always needs your approval.
import { log } from "../bus.js";
import { audit } from "../audit.js";
import { adsDb, adsSecrets, replacePlatform, key } from "./store.js";

export const META_VERSION = process.env.META_GRAPH_VERSION || "v26.0";
const BASE = () => process.env.NEXORA_META_MOCK || `https://graph.facebook.com/${META_VERSION}`;
const sec = () => adsSecrets.get().meta;

async function graph(path, { method = "GET", params = {}, token = sec()?.token } = {}) {
  if (!token) throw new Error("Meta не е свързан.");
  const url = new URL(`${BASE()}/${path.replace(/^\//, "")}`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const val = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (method === "GET") url.searchParams.set(k, val);
    else body.set(k, val);
  }
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, ...(method === "GET" ? {} : { "content-type": "application/x-www-form-urlencoded" }) }, body: method === "GET" ? undefined : body, signal: AbortSignal.timeout(30000) });
    } catch (err) {
      last = new Error(`Meta: няма връзка (${err.message})`);
      if (method !== "GET") throw last;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok && !data.error) return data;
    const e = data.error || {};
    last = new Error(`Meta: ${e.code === 190 ? "токенът е изтекъл или отнет — създай нов на System User и свържи отново. " : ""}${e.error_user_msg || e.message || `HTTP ${res.status}`}${e.code ? ` (код ${e.code})` : ""}`);
    // Rate limits (refused before anything happened) → back off. A server error is repeated only for reads: after a failed
    // POST the campaign may exist, and a second POST would create it twice.
    const limited = [4, 17, 32, 613, 80000, 80003, 80004, 80014].includes(e.code);
    if (!limited && !(method === "GET" && (res.status >= 500 || [1, 2].includes(e.code)))) throw last;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw last;
}

async function all(path, params) {
  const out = [];
  let after = null;
  for (let i = 0; ; i++) {
    if (i >= 250) throw new Error("Meta: твърде много редове за един период."); // never report half of the spend as all of it
    const d = await graph(path, { params: { ...params, limit: 200, ...(after ? { after } : {}) } });
    if (!Array.isArray(d.data)) throw new Error("Meta върна неочакван отговор.");
    out.push(...d.data);
    after = d.paging?.cursors?.after;
    if (!d.paging?.next || !after) break;
  }
  return out;
}

const actId = (id) => (String(id).startsWith("act_") ? String(id) : `act_${id}`);

export async function connectMeta({ token, accountId, pageId = "", pixelId = "" }) {
  token = String(token || "").trim();
  if (token.length < 20) throw new Error("Невалиден access token.");
  if (!/^(act_)?\d{5,20}$/.test(String(accountId || "").trim())) throw new Error("Ad account ID е число (може с act_).");
  const acc = await graph(actId(String(accountId).trim()), { params: { fields: "name,currency,account_status,timezone_name" }, token });
  adsSecrets.get().meta = { token, accountId: actId(String(accountId).trim()), currency: acc.currency, pageId: String(pageId).trim(), pixelId: String(pixelId).trim() };
  adsSecrets.save();
  audit("info", "credentials", `Meta Ads достъп записан за ${acc.name}`);
  log("ok", "ads", `Meta Ads: свързан ${acc.name} (${acc.currency})`);
  return { name: acc.name, currency: acc.currency, status: acc.account_status };
}
export function disconnectMeta() {
  adsSecrets.get().meta = null;
  adsSecrets.save();
  audit("info", "credentials", "Meta Ads достъпът е изтрит");
}
export const metaStatus = () => (sec() ? { connected: true, accountId: sec().accountId, pageId: sec().pageId || null, pixelId: sec().pixelId || null } : { connected: false });

const ACCOUNT_STATUS = { 1: "ACTIVE", 2: "DISABLED", 3: "UNSETTLED", 7: "PENDING_RISK_REVIEW", 8: "PENDING_SETTLEMENT", 9: "IN_GRACE_PERIOD", 100: "PENDING_CLOSURE", 101: "CLOSED" };
// Meta budgets are in the currency's smallest unit: cents, except for these currencies, which Meta counts in whole units
const WHOLE = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
const currencyNow = () => sec()?.currency || adsDb.get().accounts?.meta?.currency || "EUR";
const unit = (cur = currencyNow()) => (WHOLE.has(cur) ? 1 : 100);
const minor = (v, cur) => (v == null || v === "" ? null : Number(v) / unit(cur));
const sumActions = (list, types) => {
  for (const t of types) {
    const hit = (list || []).find((a) => a.action_type === t);
    if (hit) return Number(hit.value) || 0;
  }
  return 0;
};
const PURCHASE = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];

export async function syncMeta({ days = 30 } = {}) {
  const s = sec();
  if (!s) return null;
  const a = s.accountId;
  const acc = await graph(a, { params: { fields: "name,currency,account_status,timezone_name,amount_spent,spend_cap" } });
  const cur = acc.currency;
  if (s.currency !== cur) {
    s.currency = cur;
    adsSecrets.save();
  }
  const campaigns = (await all(`${a}/campaigns`, { fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time" })).map((c) => ({
    platform: "meta", id: c.id, key: key("meta", c.id), name: c.name, status: c.status, effective: c.effective_status, objective: c.objective, dailyBudget: minor(c.daily_budget, cur), lifetimeBudget: minor(c.lifetime_budget, cur), createdAt: c.created_time,
  }));
  const adsets = (await all(`${a}/adsets`, { fields: "id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget" })).map((x) => ({
    platform: "meta", id: x.id, key: key("meta", x.id), name: x.name, status: x.status, effective: x.effective_status, campaignId: x.campaign_id, dailyBudget: minor(x.daily_budget, cur), lifetimeBudget: minor(x.lifetime_budget, cur),
  }));
  const ads = (await all(`${a}/ads`, { fields: "id,name,status,effective_status,adset_id,campaign_id" })).map((x) => ({ platform: "meta", id: x.id, key: key("meta", x.id), name: x.name, status: x.status, effective: x.effective_status, adsetId: x.adset_id, campaignId: x.campaign_id }));
  const since = new Date(Date.now() - days * 86400_000).toLocaleDateString("sv-SE");
  const until = new Date().toLocaleDateString("sv-SE");
  const rows = await all(`${a}/insights`, { level: "ad", time_increment: 1, time_range: { since, until }, fields: "ad_id,adset_id,campaign_id,spend,impressions,clicks,actions,action_values,date_start" });
  const daily = rows.map((r) => ({
    platform: "meta", date: r.date_start, adId: r.ad_id, adsetId: r.adset_id, campaignId: r.campaign_id,
    spend: Number(r.spend) || 0, impressions: Number(r.impressions) || 0, clicks: Number(r.clicks) || 0,
    purchases: sumActions(r.actions, PURCHASE), revenue: sumActions(r.action_values, PURCHASE),
  }));
  replacePlatform("meta", { account: { name: acc.name, currency: acc.currency, status: ACCOUNT_STATUS[acc.account_status] || String(acc.account_status), timezone: acc.timezone_name }, campaigns, adsets, ads, daily });
  return { campaigns: campaigns.length, adsets: adsets.length, ads: ads.length, rows: daily.length };
}

/** PAUSED or ACTIVE on a campaign / ad set / ad. Verified by reading the status back. */
export async function metaSetStatus(id, status) {
  if (!["PAUSED", "ACTIVE"].includes(status)) throw new Error("Невалиден статус.");
  const r = await graph(id, { method: "POST", params: { status } });
  if (r.success === false) throw new Error("Meta не потвърди промяната.");
  const back = await graph(id, { params: { fields: "status" } });
  if (back.status !== status) throw new Error(`Meta отчита статус ${back.status}, не ${status}.`);
  return { id, status };
}

/** Daily budget in account currency (sent in cents). Campaign (CBO) or ad set — wherever the budget lives. */
export async function metaSetDailyBudget(id, amount) {
  const cents = Math.round(Number(amount) * unit());
  if (!(Number(amount) >= 1)) throw new Error("Дневният бюджет трябва да е поне 1.");
  await graph(id, { method: "POST", params: { daily_budget: cents } });
  const back = await graph(id, { params: { fields: "daily_budget" } });
  if (Number(back.daily_budget) !== cents) throw new Error("Meta не потвърди новия бюджет.");
  return { id, dailyBudget: cents / unit() };
}

/** Upload image bytes to the ad account's image library. Returns the image hash used by ad creatives. */
export async function metaUploadImage(buffer) {
  const s = sec();
  const r = await graph(`${s.accountId}/adimages`, { method: "POST", params: { bytes: buffer.toString("base64") } });
  const img = Object.values(r.images || {})[0];
  if (!img?.hash) throw new Error("Meta не върна hash на снимката.");
  return img.hash;
}

/**
 * Sales campaign → one ad set (country/age, purchase optimisation on the pixel) → one ad per creative variant (A/B).
 * Everything is created PAUSED. Returns the ids.
 */
export async function metaCreateCampaign({ name, dailyBudget, country, ageMin = 18, ageMax = 65, link, variants }) {
  const s = sec();
  if (!s?.pageId || !s?.pixelId) throw new Error("За създаване на кампании са нужни Facebook Page ID и Pixel ID (Реклама › Акаунти).");
  const a = s.accountId;
  const camp = await graph(`${a}/campaigns`, { method: "POST", params: { name, objective: "OUTCOME_SALES", status: "PAUSED", special_ad_categories: [], buying_type: "AUCTION", is_adset_budget_sharing_enabled: false } }); // required since v24 when the budget is on the ad set
  if (!camp.id) throw new Error("Meta не върна ID на кампанията.");
  try {
    return await fillCampaign(s, camp, { name, dailyBudget, country, ageMin, ageMax, link, variants });
  } catch (err) {
    // a half-made campaign (nothing in it ever ran) would pile up with every attempt → remove it, or say where it is
    const gone = await graph(camp.id, { method: "DELETE" }).then(() => true, () => false);
    throw new Error(`${err.message}${gone ? "" : ` В Meta остана непълна спряна кампания ${camp.id} — изтрий я там.`}`);
  }
}
async function fillCampaign(s, camp, { name, dailyBudget, country, ageMin, ageMax, link, variants }) {
  const a = s.accountId;
  const adset = await graph(`${a}/adsets`, {
    method: "POST",
    params: {
      name: `${name} · ${country}`, campaign_id: camp.id, status: "PAUSED", daily_budget: Math.round(dailyBudget * unit()), billing_event: "IMPRESSIONS", optimization_goal: "OFFSITE_CONVERSIONS", bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      promoted_object: { pixel_id: s.pixelId, custom_event_type: "PURCHASE" }, targeting: { geo_locations: { countries: [country] }, age_min: ageMin, age_max: ageMax, targeting_automation: { advantage_audience: 0 } }, // 0 = exactly the country and ages you approved
    },
  });
  if (!adset.id) throw new Error("Meta не върна ID на ad set-а.");
  const ads = [];
  for (const v of variants) {
    const creative = await graph(`${a}/adcreatives`, {
      method: "POST",
      params: { name: `${name} · ${v.label}`, object_story_spec: { page_id: s.pageId, link_data: { link, message: v.primaryText, name: v.headline, description: v.description || undefined, ...(v.imageHash ? { image_hash: v.imageHash } : v.image ? { picture: v.image } : {}), call_to_action: { type: v.cta || "SHOP_NOW", value: { link } } } } },
    });
    const ad = await graph(`${a}/ads`, { method: "POST", params: { name: `${name} · ${v.label}`, adset_id: adset.id, creative: { creative_id: creative.id }, status: "PAUSED" } });
    ads.push({ variant: v.label, creativeId: creative.id, adId: ad.id });
  }
  log("ok", "ads", `Meta: създадена кампания „${name}“ (PAUSED) с ${ads.length} реклами`);
  return { platform: "meta", campaignId: camp.id, adsetId: adset.id, ads };
}


/**
 * Read-only health check of the Meta connection (Production Validation): account state, the ACCOUNT-LEVEL spend cap
 * (the only hard limit Meta itself enforces), and whether the Page and the Pixel are reachable with this token.
 */
export async function metaProbe() {
  const s = sec();
  if (!s) return null;
  const acc = await graph(s.accountId, { params: { fields: "name,currency,account_status,disable_reason,spend_cap,amount_spent,timezone_name" } });
  const check = async (id) => {
    if (!id) return null;
    try {
      await graph(id, { params: { fields: "id,name" } });
      return true;
    } catch {
      return false;
    }
  };
  return {
    name: acc.name, currency: acc.currency, status: Number(acc.account_status), disableReason: acc.disable_reason ?? null, timezone: acc.timezone_name,
    // Meta returns spend_cap and amount_spent in the account currency's smallest unit; 0 = no cap
    spendCap: Number(acc.spend_cap) ? minor(acc.spend_cap, acc.currency) : null, amountSpent: minor(acc.amount_spent, acc.currency) ?? 0,
    page: await check(s.pageId), pixel: await check(s.pixelId),
  };
}
