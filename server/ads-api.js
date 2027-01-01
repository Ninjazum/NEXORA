// REST routes for Phase 4 (advertising). Every change in an ad account goes through an Autopilot action.
import { bus } from "./bus.js";
import { aiEnabled } from "./config.js";
import { generateAdCreatives } from "./ai.js";
import { enqueue, getJob } from "./core/queue.js";
import { requestAction, getPolicy, budgetLeft } from "./core/policy.js";
import { listProducts } from "./commerce/products.js";
import { adsDb, setLink, PLATFORMS, key } from "./ads/store.js";
import { connectMeta, disconnectMeta, metaStatus, META_VERSION } from "./ads/meta.js";
import { connectTiktok, disconnectTiktok, tiktokStatus } from "./ads/tiktok.js";
import { performance, spendToday, spendMonth, activeDailyBudget, unitEconomics, budgetHolders } from "./ads/ops.js";
import { lastGuard, lastOptimize } from "./ads/rules.js";
import { listCreatives, saveCreative, deleteCreative, listExperiments, createExperiment, setExperiment, evaluateExperiment, checkCompliance } from "./ads/creatives.js";
import { productLink } from "./autopilot-ads.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

export function mountAdsApi(api, broadcast) {
  let t;
  bus.on("ads.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "ads" }), 300);
  });
  const job = (type) => enqueue(type, {}, { source: "ръчно", maxAttempts: 1 });

  api.get("/ads", (req, res) => {
    const days = Math.min(90, Number(req.query.days) || 7);
    const st = adsDb.get();
    const since = new Date(Date.now() - (days - 1) * 86400_000).toLocaleDateString("sv-SE");
    const byDay = {};
    for (const d of st.daily.filter((x) => x.date >= since)) {
      byDay[d.date] ||= { date: d.date, spend: 0, revenue: 0, purchases: 0 };
      byDay[d.date].spend += d.spend;
      byDay[d.date].revenue += d.revenue;
      byDay[d.date].purchases += d.purchases;
    }
    res.json({
      platforms: PLATFORMS,
      connections: { meta: metaStatus(), tiktok: tiktokStatus() },
      metaVersion: META_VERSION,
      accounts: st.accounts,
      lastSync: st.lastSync,
      errors: st.errors,
      campaigns: performance("campaign", { days }).map((c) => ({ ...c, budget: budgetHolders(c.platform, c.id) })),
      adsets: performance("adset", { days }),
      ads: performance("ad", { days }),
      daily: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)),
      spend: { today: spendToday(), month: spendMonth(), activeDailyBudgets: activeDailyBudget(), cap: getPolicy().budgets.ad_spend },
      limits: getPolicy().limits.marketing,
      guard: lastGuard(),
      optimize: lastOptimize(),
      products: listProducts().filter((p) => p.status !== "dropped").map((p) => ({ id: p.id, name: p.name, link: productLink(p), economics: unitEconomics(p) })),
      days,
    });
  });
  api.post("/ads/sync", (_req, res) => res.json({ jobId: job("ads.sync") }));
  api.post("/ads/optimize", (_req, res) => res.json({ jobId: job("ads.optimize") }));
  api.get("/ads/jobs/:id", (req, res) => res.json(getJob(req.params.id)));

  api.post("/ads/connect/meta", async (req, res) => {
    const r = await connectMeta(req.body || {});
    enqueue("ads.sync", {}, { source: "свързване" });
    res.json(r);
  });
  api.post("/ads/connect/tiktok", async (req, res) => {
    const r = await connectTiktok(req.body || {});
    enqueue("ads.sync", {}, { source: "свързване" });
    res.json(r);
  });
  api.delete("/ads/connect/:platform", (req, res) => {
    if (req.params.platform === "meta") disconnectMeta();
    else if (req.params.platform === "tiktok") disconnectTiktok();
    else throw new Error("Непозната платформа.");
    res.json({ ok: true });
  });

  api.put("/ads/links", (req, res) => {
    const { platform, campaignId, productId } = req.body || {};
    if (productId && !listProducts().some((p) => p.id === productId)) throw new Error("Няма такъв продукт.");
    setLink(key(platform, campaignId), productId || null);
    bus.emit("ads.changed");
    res.json({ ok: true });
  });

  // your clicks: still checked against hard caps; a budget increase or activation by click is your approval
  const act = (action, idem) => async (req, res) => {
    const b = req.body || {};
    const r = await requestAction(action, { platform: b.platform, level: b.level, id: String(b.id), name: b.name, from: b.from, to: b.to != null ? Number(b.to) : undefined, reason: "ръчно" }, { trigger: "user", requestedBy: "ти", idemKey: `${idem}:${b.platform}:${b.id}:${Date.now()}` });
    bus.emit("ads.changed");
    res.json(r);
  };
  api.post("/ads/pause", act("ads.pause", "u-pause"));
  api.post("/ads/budget", act("ads.set_budget", "u-budget"));
  api.post("/ads/activate", async (req, res) => {
    // starting spend by your click: explicit confirmation; the hard caps in prepare still block
    const b = req.body || {};
    if (b.confirm !== true) throw new Error("Потвърди пускането.");
    const r = await requestAction("ads.activate", { platform: b.platform, level: b.level, id: String(b.id), name: b.name }, { trigger: "user", requestedBy: "ти", idemKey: `u-act:${b.platform}:${b.id}:${Date.now()}` });
    bus.emit("ads.changed");
    res.json(r);
  });

  // ── creatives ──
  api.get("/ads/creatives", (req, res) => res.json({ creatives: listCreatives(req.query.productId || null), aiEnabled: aiEnabled() }));
  api.post("/ads/creatives", (req, res) => res.json(saveCreative({ ...req.body, source: "ти" })));
  api.post("/ads/creatives/check", (req, res) => res.json(checkCompliance(req.body || {}, req.body?.platform || "meta")));
  api.delete("/ads/creatives/:id", (req, res) => {
    deleteCreative(req.params.id);
    res.json({ ok: true });
  });
  api.post("/ads/creatives/generate", async (req, res) => {
    if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY в .env.");
    if (!aiAvailable()) throw new Error(`AI не е наличен: ${whyNoAi()}.`);
    const product = listProducts().find((p) => p.id === req.body.productId);
    if (!product) throw new Error("Избери продукт.");
    const platform = req.body.platform === "tiktok" ? "tiktok" : "meta";
    const g = await generateAdCreatives(product, { platform, count: Math.min(5, Math.max(2, Number(req.body.count) || 3)), notes: req.body.notes });
    const saved = g.variants.map((v, i) => saveCreative({ productId: product.id, platform, label: `${String.fromCharCode(65 + i)} · ${v.angle}`.slice(0, 60), angle: v.angle, hook: v.hook, primaryText: v.primaryText, headline: v.headline, description: v.description, cta: v.cta, videoScript: i === 0 ? g.videoScript : "", source: "AI" }));
    res.json({ creatives: saved, imagePrompts: g.imagePrompts, videoScript: g.videoScript });
  });

  // ── campaigns & experiments ──
  api.post("/ads/campaigns", async (req, res) => {
    const b = req.body || {};
    const product = listProducts().find((p) => p.id === b.productId);
    const name = String(b.name || `NEXORA · ${product?.name || "кампания"}`).slice(0, 80);
    const r = await requestAction("ads.create_campaign", { productId: b.productId, creativeIds: (b.creativeIds || []).slice(0, 5), dailyBudget: Number(b.dailyBudget), country: String(b.country || "BG").toUpperCase(), ageMin: Number(b.ageMin) || 18, ageMax: Number(b.ageMax) || 65, name }, { trigger: "user", requestedBy: "ти (Campaign Manager)", idemKey: `create:${b.productId}:${(b.creativeIds || []).join(",")}:${Date.now()}` });
    res.json(r);
  });
  api.get("/ads/experiments", (_req, res) => {
    const L = getPolicy().limits.marketing;
    res.json({ experiments: listExperiments().map((e) => ({ ...e, live: e.status === "running" ? evaluateExperiment(e, { minImpressions: L.minImpressionsAB }) : e.result })), minImpressions: L.minImpressionsAB });
  });
  api.post("/ads/experiments", (req, res) => res.json(createExperiment(req.body || {})));
  api.post("/ads/experiments/:id/stop", (req, res) => res.json(setExperiment(req.params.id, { status: "stopped" })));
}
