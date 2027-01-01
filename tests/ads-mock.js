// Stateful mock of the Meta Graph API (/meta/...) and the TikTok Business API (/tt/open_api/v1.3/...).
import http from "node:http";
import { listenFree } from "./helpers.js";

export const META_TOKEN = "meta-token-0123456789abcdef";
export const TT_TOKEN = "tiktok-token-0123456789abcdef";
export const today = () => new Date().toLocaleDateString("sv-SE");

export async function startAdsMock() {
  let n = 1000;
  const state = {
    meta: {
      campaigns: [{ id: "c1", name: "Lamp · Sales", status: "ACTIVE", effective_status: "ACTIVE", objective: "OUTCOME_SALES", daily_budget: "2000" }],
      adsets: [{ id: "s1", name: "Lamp · BG", status: "ACTIVE", effective_status: "ACTIVE", campaign_id: "c1" }],
      ads: [{ id: "a1", name: "Lamp · A", status: "ACTIVE", effective_status: "ACTIVE", adset_id: "s1", campaign_id: "c1" }, { id: "a2", name: "Lamp · B", status: "ACTIVE", effective_status: "ACTIVE", adset_id: "s1", campaign_id: "c1" }],
      insights: [],
      creatives: [],
    },
    tt: {
      campaigns: [{ campaign_id: "7001", campaign_name: "TT Lamp", operation_status: "ENABLE", objective_type: "PRODUCT_SALES", budget_mode: "BUDGET_MODE_DAY", budget: 15 }],
      adgroups: [{ adgroup_id: "8001", adgroup_name: "TT BG", operation_status: "ENABLE", campaign_id: "7001", budget_mode: "BUDGET_MODE_INFINITE" }],
      ads: [{ ad_id: "9001", ad_name: "TT ad", operation_status: "ENABLE", adgroup_id: "8001", campaign_id: "7001" }],
      report: [],
    },
    seen: { metaPosts: [], ttPosts: [] },
  };
  const json = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      // ── Meta ──
      if (u.pathname.startsWith("/meta/")) {
        if (req.headers.authorization !== `Bearer ${META_TOKEN}`) return json(res, 400, { error: { message: "Invalid OAuth access token", code: 190 } });
        const p = u.pathname.slice(6).split("/");
        const M = state.meta;
        if (req.method === "GET") {
          if (p[0] === "act_12345" && p.length === 1) return json(res, 200, { name: "NEXORA Test", currency: "EUR", account_status: state.meta.accountStatus ?? 1, timezone_name: "Europe/Sofia", spend_cap: state.meta.spendCap ?? "0", amount_spent: "1234" });
          if (["777", "888"].includes(p[0])) return json(res, 200, { id: p[0], name: p[0] === "777" ? "NEXORA Page" : "NEXORA Pixel" });
          if (p[0] === "act_12345") {
            const data = { campaigns: M.campaigns, adsets: M.adsets, ads: M.ads, insights: M.insights }[p[1]];
            if (data) return json(res, 200, { data, paging: {} });
          }
          const all = [...M.campaigns, ...M.adsets, ...M.ads];
          const e = all.find((x) => x.id === p[0]);
          if (e) return json(res, 200, { id: e.id, status: e.status, daily_budget: e.daily_budget });
          return json(res, 404, { error: { message: "not found", code: 100 } });
        }
        const form = Object.fromEntries(new URLSearchParams(b));
        state.seen.metaPosts.push({ path: u.pathname.slice(6), form });
        if (p[0] === "act_12345") {
          const id = `n${n++}`;
          if (p[1] === "campaigns") M.campaigns.push({ id, name: form.name, status: form.status, effective_status: form.status, objective: form.objective });
          if (p[1] === "adsets") M.adsets.push({ id, name: form.name, status: form.status, effective_status: form.status, campaign_id: form.campaign_id, daily_budget: form.daily_budget });
          if (p[1] === "adcreatives") M.creatives.push({ id, ...form });
          if (p[1] === "adimages") {
            (M.images ||= []).push(form.bytes);
            return json(res, 200, { images: { bytes: { hash: `hash${M.images.length}`, url: "https://example.com/i.png" } } });
          }
          if (p[1] === "ads") {
            const set = M.adsets.find((s) => s.id === form.adset_id);
            M.ads.push({ id, name: form.name, status: form.status, effective_status: form.status, adset_id: form.adset_id, campaign_id: set?.campaign_id });
          }
          return json(res, 200, { id });
        }
        const e = [...M.campaigns, ...M.adsets, ...M.ads].find((x) => x.id === p[0]);
        if (!e) return json(res, 400, { error: { message: "Unsupported post request", code: 100 } });
        if (form.status) e.status = e.effective_status = form.status;
        if (form.daily_budget) e.daily_budget = form.daily_budget;
        return json(res, 200, { success: true });
      }
      // ── TikTok ──
      if (u.pathname.startsWith("/tt/open_api/v1.3/")) {
        if (req.headers["access-token"] !== TT_TOKEN) return json(res, 200, { code: 40105, message: "Access token is incorrect", data: {} });
        const path = u.pathname.slice("/tt/open_api/v1.3".length);
        const T = state.tt;
        const ok = (data) => json(res, 200, { code: 0, message: "OK", data });
        const page = (list) => ok({ list, page_info: { page: 1, page_size: 100, total_number: list.length, total_page: 1 } });
        const filt = JSON.parse(u.searchParams.get("filtering") || "{}");
        if (path === "/advertiser/info/") return ok({ list: [{ advertiser_id: "555000111", name: "TT Test", currency: "EUR", status: "STATUS_ENABLE", timezone: "Europe/Sofia" }] });
        if (path === "/campaign/get/") return page(filt.campaign_ids ? T.campaigns.filter((c) => filt.campaign_ids.includes(c.campaign_id)) : T.campaigns);
        if (path === "/adgroup/get/") return page(filt.adgroup_ids ? T.adgroups.filter((g) => filt.adgroup_ids.includes(g.adgroup_id)) : T.adgroups);
        if (path === "/ad/get/") return page(T.ads);
        if (path === "/report/integrated/get/") return page(T.report);
        const body = b ? JSON.parse(b) : {};
        state.seen.ttPosts.push({ path, body });
        if (path === "/adgroup/status/update/") {
          for (const g of T.adgroups) if (body.adgroup_ids.includes(g.adgroup_id)) g.operation_status = body.operation_status;
          return ok({});
        }
        if (path === "/campaign/update/") {
          const c = T.campaigns.find((x) => x.campaign_id === body.campaign_id);
          if (c) c.budget = body.budget;
          return ok({});
        }
        return json(res, 200, { code: 40002, message: "mock: unknown path " + path });
      }
      json(res, 404, {});
    });
  });
  const port = await listenFree(server);
  return { url: `http://127.0.0.1:${port}`, state, close: () => server.close() };
}

/** One Meta insights row for today. */
export const metaRow = (ad, { spend, impressions = 1000, clicks = 20, purchases = 0, revenue = 0, date = today() }) => ({
  ad_id: ad, adset_id: "s1", campaign_id: "c1", date_start: date, spend: String(spend), impressions: String(impressions), clicks: String(clicks),
  actions: purchases ? [{ action_type: "omni_purchase", value: String(purchases) }] : [], action_values: revenue ? [{ action_type: "omni_purchase", value: String(revenue) }] : [],
});
