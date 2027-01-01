// REST routes of the Creative Studio. Store and ad-account changes go through Autopilot actions (approvals, limits).
import fs from "node:fs";
import express from "express";
import { aiEnabled } from "./config.js";
import { budgetLeft, requestAction } from "./core/policy.js";
import { generateVideoScript, generateLandingPage } from "./ai.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";
import { geminiEnabled, geminiImage } from "./ai-gemini.js";
import { synthesize, elevenConnected } from "./voice.js";
import { listProducts } from "./commerce/products.js";
import { checkCompliance, listCreatives, getCreative, listExperiments, setCreativeImage } from "./ads/creatives.js";
import { performance } from "./ads/ops.js";
import {
  brandKit, setBrandKit, listAssets, getAsset, saveFileAsset, deleteAsset, assetPath, productPhoto,
  IMAGE_TEMPLATES, generateImage, createScript, createVoiceover, createLanding, creativePerformance,
} from "./creative/studio.js";

const aiGuard = () => {
  if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY или GEMINI_API_KEY в .env.");
  if (!aiAvailable()) throw new Error(`AI не е наличен: ${whyNoAi()}.`);
};

export function mountCreativeApi(api) {
  api.get("/creative", (req, res) => {
    const productId = req.query.productId || null;
    res.json({
      brand: brandKit(),
      assets: listAssets({ productId }),
      templates: Object.fromEntries(Object.entries(IMAGE_TEMPLATES).map(([k, v]) => [k, v.label])),
      products: listProducts().map((p) => ({ id: p.id, name: p.name, price: p.sellPrice, photo: Boolean(p.supplier?.image), status: p.status || "research", copy: Boolean(p.copy), shopify: Boolean(p.shopify?.productId) })),
      creatives: listCreatives(productId),
      capabilities: {
        ai: aiEnabled(),
        aiImages: geminiEnabled(), // Gemini image models (paid Google plan)
        voice: elevenConnected(),
        video: "builder", // videos are built in the browser from images + script + voiceover
      },
    });
  });
  api.put("/creative/brand", (req, res) => res.json(setBrandKit(req.body || {})));

  // upload (also what the browser builders send): raw bytes, type checked from the content
  api.post("/creative/assets/upload", express.raw({ type: () => true, limit: "60mb" }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error("Празен файл.");
    const meta = {};
    if (req.query.builder) meta.builder = String(req.query.builder).slice(0, 40);
    if (req.query.scriptId) meta.scriptId = String(req.query.scriptId).slice(0, 20);
    res.json(saveFileAsset({ productId: req.query.productId || null, title: String(req.query.title || "Качен файл"), source: req.query.builder ? `конструктор · ${meta.builder}` : "качен от теб", buffer: req.body, meta }));
  });
  api.get("/creative/assets/:id/file", (req, res) => {
    const a = getAsset(req.params.id);
    if (!a?.file) return res.status(404).json({ error: "Няма такъв файл." });
    res.setHeader("content-type", a.mime);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-disposition", `${req.query.download ? "attachment" : "inline"}; filename="${a.id}.${a.mime.split("/")[1].replace("mpeg", "mp3")}"`);
    res.setHeader("cache-control", "private, max-age=86400");
    fs.createReadStream(assetPath(a)).pipe(res);
  });
  api.delete("/creative/assets/:id", (req, res) => res.json(deleteAsset(req.params.id)));

  // the supplier's product photo through NEXORA (same origin → usable on a canvas)
  api.get("/creative/products/:id/photo", async (req, res) => {
    const ph = await productPhoto(req.params.id);
    if (!ph) return res.status(404).json({ error: "Продуктът няма снимка от доставчика." });
    res.setHeader("content-type", ph.mime);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "private, max-age=3600");
    res.end(ph.buffer);
  });

  api.post("/creative/images/generate", async (req, res) => {
    if (!geminiEnabled()) throw new Error("AI снимките ползват Gemini: добави GEMINI_API_KEY (с включено плащане в Google AI Studio).");
    if (!aiAvailable()) throw new Error(`AI не е наличен: ${whyNoAi()}.`);
    const b = req.body || {};
    res.json(await generateImage({ productId: b.productId, template: b.template, extra: b.extra, aspect: ["1:1", "4:5", "9:16", "16:9"].includes(b.aspect) ? b.aspect : "1:1" }, geminiImage));
  });
  api.post("/creative/scripts", async (req, res) => {
    aiGuard();
    res.json(await createScript(req.body || {}, generateVideoScript, checkCompliance));
  });
  api.post("/creative/voiceovers", async (req, res) => {
    if (!elevenConnected()) throw new Error("Свържи ElevenLabs в Nexora › Глас.");
    res.json(await createVoiceover(req.body || {}, (t) => synthesize(t)));
  });
  api.post("/creative/landing", async (req, res) => {
    aiGuard();
    res.json(await createLanding(req.body || {}, generateLandingPage));
  });
  // put a landing page into the Shopify product description — an Autopilot action (approval in ASSISTED)
  api.post("/creative/landing/:id/apply", async (req, res) => {
    const a = getAsset(req.params.id);
    if (a?.kind !== "landing") throw new Error("Няма такава страница.");
    const p = listProducts().find((x) => x.id === a.product_id);
    if (!p?.shopify?.productId) throw new Error("Продуктът още не е в Shopify (първо черновата).");
    res.json(await requestAction("shopify.update_description", { storeId: p.shopify.storeId, productId: p.shopify.productId, productName: p.name, assetId: a.id }, { trigger: "auto", requestedBy: "Creative Studio", idemKey: `landing:${a.id}` }));
  });

  // use an image asset in an ad variant (Meta gets the bytes at campaign creation)
  api.post("/creative/creatives/:id/image", (req, res) => res.json(setCreativeImage(req.params.id, req.body?.assetId || null)));

  api.get("/creative/performance", (req, res) => {
    const rows = creativePerformance({ perf: performance("ad", { days: Math.min(90, Number(req.query.days) || 30) }), experiments: listExperiments(), creatives: listCreatives(req.query.productId || null) });
    res.json({ rows, assets: Object.fromEntries(listAssets().filter((a) => rows.some((r) => r.assetId === a.id)).map((a) => [a.id, a])) });
  });
  void getCreative;
}
