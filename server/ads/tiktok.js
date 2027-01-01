// TikTok Business API v1.3. Auth: a long-term access token from a TikTok for Business developer app + advertiser ID.
// NEXORA reads campaigns / ad groups / ads / daily reports, pauses ad groups and changes campaign budgets.
// Creating TikTok campaigns needs video creatives and stays in TikTok Ads Manager.
import { log } from "../bus.js";
import { audit } from "../audit.js";
import { adsSecrets, replacePlatform, key } from "./store.js";

const BASE = () => process.env.NEXORA_TIKTOK_MOCK || "https://business-api.tiktok.com";
const sec = () => adsSecrets.get().tiktok;

async function tt(path, { method = "GET", params = {}, body = null, token = sec()?.token } = {}) {
  if (!token) throw new Error("TikTok не е свързан.");
  const url = new URL(`${BASE()}/open_api/v1.3${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch(url, { method, headers: { "Access-Token": token, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    } catch (err) {
      last = new Error(`TikTok: няма връзка (${err.message})`); // every write here sets a value, so repeating it is safe
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.code === 0) return d.data ?? {};
    last = new Error(`TikTok: ${d.message || `HTTP ${res.status}`}${d.code ? ` (код ${d.code})` : ""}`);
    if (d.code !== 51000 && d.code !== 40100 && res.status < 500) throw last; // 40100 / 51000 = rate limit / busy
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw last;
}

async function pages(path, params, size = 100) {
  const out = [];
  for (let page = 1; ; page++) {
    if (page > 200) throw new Error("TikTok: твърде много редове за един период."); // never report half of the spend as all of it
    const d = await tt(path, { params: { ...params, page, page_size: size } });
    if (!Array.isArray(d.list)) throw new Error("TikTok върна неочакван отговор.");
    out.push(...d.list);
    if (!d.page_info || page >= d.page_info.total_page) break;
  }
  return out;
}

export async function connectTiktok({ token, advertiserId }) {
  token = String(token || "").trim();
  advertiserId = String(advertiserId || "").trim();
  if (token.length < 20) throw new Error("Невалиден access token.");
  if (!/^\d{5,25}$/.test(advertiserId)) throw new Error("Advertiser ID е число.");
  const d = await tt("/advertiser/info/", { params: { advertiser_ids: [advertiserId] }, token });
  const info = d.list?.[0];
  if (!info) throw new Error("TikTok не върна този рекламен акаунт (провери правата на токена).");
  adsSecrets.get().tiktok = { token, advertiserId };
  adsSecrets.save();
  audit("info", "credentials", `TikTok Ads достъп записан за ${info.name}`);
  log("ok", "ads", `TikTok Ads: свързан ${info.name} (${info.currency})`);
  return { name: info.name, currency: info.currency, status: info.status };
}
export function disconnectTiktok() {
  adsSecrets.get().tiktok = null;
  adsSecrets.save();
  audit("info", "credentials", "TikTok Ads достъпът е изтрит");
}
export const tiktokStatus = () => (sec() ? { connected: true, advertiserId: sec().advertiserId } : { connected: false });

// TikTok: ENABLE / DISABLE operation status; "secondary_status" says why something is not delivering.
const st = (s) => (s === "ENABLE" ? "ACTIVE" : s === "DISABLE" ? "PAUSED" : s || "UNKNOWN");
const budgetOf = (x) => (x.budget_mode === "BUDGET_MODE_DAY" ? Number(x.budget) || null : null);

export async function syncTiktok({ days = 30 } = {}) {
  const s = sec();
  if (!s) return null;
  const adv = s.advertiserId;
  const info = (await tt("/advertiser/info/", { params: { advertiser_ids: [adv] } })).list?.[0] || {};
  const campaigns = (await pages("/campaign/get/", { advertiser_id: adv })).map((c) => ({ platform: "tiktok", id: String(c.campaign_id), key: key("tiktok", c.campaign_id), name: c.campaign_name, status: st(c.operation_status), effective: c.secondary_status || st(c.operation_status), objective: c.objective_type, dailyBudget: budgetOf(c), lifetimeBudget: c.budget_mode === "BUDGET_MODE_TOTAL" ? Number(c.budget) : null }));
  const adsets = (await pages("/adgroup/get/", { advertiser_id: adv })).map((g) => ({ platform: "tiktok", id: String(g.adgroup_id), key: key("tiktok", g.adgroup_id), name: g.adgroup_name, status: st(g.operation_status), effective: g.secondary_status || st(g.operation_status), campaignId: String(g.campaign_id), dailyBudget: budgetOf(g), lifetimeBudget: null }));
  const ads = (await pages("/ad/get/", { advertiser_id: adv })).map((x) => ({ platform: "tiktok", id: String(x.ad_id), key: key("tiktok", x.ad_id), name: x.ad_name, status: st(x.operation_status), effective: x.secondary_status || st(x.operation_status), adsetId: String(x.adgroup_id), campaignId: String(x.campaign_id) }));
  const byAd = new Map(ads.map((a) => [a.id, a]));
  // a daily report covers at most 30 days, both ends included
  const start = new Date(Date.now() - (Math.min(days, 30) - 1) * 86400_000).toLocaleDateString("sv-SE");
  const end = new Date().toLocaleDateString("sv-SE");
  const rows = await pages("/report/integrated/get/", { advertiser_id: adv, report_type: "BASIC", data_level: "AUCTION_AD", dimensions: ["ad_id", "stat_time_day"], metrics: ["spend", "impressions", "clicks", "complete_payment", "complete_payment_roas"], start_date: start, end_date: end }, 1000);
  const daily = rows.map((r) => {
    const m = r.metrics || {}, d = r.dimensions || {};
    const ad = byAd.get(String(d.ad_id));
    const spend = Number(m.spend) || 0;
    return { platform: "tiktok", date: String(d.stat_time_day).slice(0, 10), adId: String(d.ad_id), adsetId: ad?.adsetId ?? null, campaignId: ad?.campaignId ?? null, spend, impressions: Number(m.impressions) || 0, clicks: Number(m.clicks) || 0, purchases: Number(m.complete_payment) || 0, revenue: +(spend * (Number(m.complete_payment_roas) || 0)).toFixed(2) };
  });
  replacePlatform("tiktok", { account: { name: info.name, currency: info.currency, status: info.status, timezone: info.timezone }, campaigns, adsets, ads, daily });
  return { campaigns: campaigns.length, adsets: adsets.length, ads: ads.length, rows: daily.length };
}

/** Pause / resume ad groups. A campaign is paused by pausing all of its ad groups. */
export async function tiktokSetAdgroupStatus(adgroupIds, status) {
  if (!["PAUSED", "ACTIVE"].includes(status)) throw new Error("Невалиден статус.");
  const s = sec();
  await tt("/adgroup/status/update/", { method: "POST", body: { advertiser_id: s.advertiserId, adgroup_ids: adgroupIds.map(String), operation_status: status === "PAUSED" ? "DISABLE" : "ENABLE" } });
  const back = await pages("/adgroup/get/", { advertiser_id: s.advertiserId, filtering: { adgroup_ids: adgroupIds.map(String) } });
  const wrong = back.filter((g) => st(g.operation_status) !== status);
  if (wrong.length) throw new Error(`TikTok не потвърди статуса за ${wrong.length} ad group(s).`);
  return { ids: adgroupIds, status };
}

/** Daily budget of a campaign (TikTok campaign budget). */
export async function tiktokSetCampaignBudget(campaignId, amount) {
  const s = sec();
  await tt("/campaign/update/", { method: "POST", body: { advertiser_id: s.advertiserId, campaign_id: String(campaignId), budget: Number(amount) } });
  const back = (await pages("/campaign/get/", { advertiser_id: s.advertiserId, filtering: { campaign_ids: [String(campaignId)] } }))[0];
  if (Number(back?.budget) !== Number(amount)) throw new Error("TikTok не потвърди новия бюджет.");
  return { id: campaignId, dailyBudget: Number(amount) };
}


/** Read-only health check of the TikTok connection (Production Validation). */
export async function tiktokProbe() {
  const s = sec();
  if (!s) return null;
  const d = await tt("/advertiser/info/", { params: { advertiser_ids: [s.advertiserId] } });
  const info = d.list?.[0];
  if (!info) throw new Error("TikTok не върна рекламния акаунт");
  return { name: info.name, currency: info.currency, status: info.status, balance: info.balance ?? null };
}
