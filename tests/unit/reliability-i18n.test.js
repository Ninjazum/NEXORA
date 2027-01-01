// Source reliability (score with reasons) and customer-facing languages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessSource, sourceType } from "../../server/research/reliability.js";
import { widgetStrings, optOutFooter, normLang, replySubject } from "../../server/core/i18n.js";

const now = Date.parse("2026-11-29T12:00:00Z");
const long = "x ".repeat(800);

test("official, statistical and major news sources score high; forums, blogs and ad lists score low — with reasons", () => {
  const off = assessSource({ url: "https://ec.europa.eu/eurostat/news", published: "2026-10-01", text: long }, { current: true, now });
  const stat = assessSource({ url: "https://www.nsi.bg/bg/content/1", published: "2026-09-01", text: long }, { now });
  const news = assessSource({ url: "https://www.reuters.com/markets/x", published: "2026-11-25", text: `By Anna Petrova ${long}` }, { current: true, now });
  const forum = assessSource({ url: "https://www.reddit.com/r/pets/x", text: "short" }, { now });
  const ad = assessSource({ url: "https://best-gadgets.example/top", title: "Top 10 best pet fountains 2026", text: `affiliate links ${long}` }, { now });
  for (const a of [off, stat, news]) assert.equal(a.level, "high", JSON.stringify(a));
  for (const a of [forum, ad]) assert.equal(a.level, "low", JSON.stringify(a));
  assert.ok(news.reasons.some((r) => /автор/.test(r)));
  assert.ok(ad.reasons.some((r) => /топ N/.test(r)) && ad.reasons.some((r) => /реклама/.test(r)));
  // an old page on a current topic loses points even on a good site
  const old = assessSource({ url: "https://www.reuters.com/markets/old", published: "2022-01-01", text: long }, { current: true, now });
  assert.ok(old.score < news.score && old.reasons.some((r) => /старо/.test(r)));
  assert.ok(assessSource({ url: "http://example.org/x", published: "2026-11-01", text: long }, { now }).reasons.some((r) => /HTTPS/.test(r)));
  assert.equal(sourceType("https://www.bnb.bg/").type, "official");
  assert.equal(sourceType("https://web.mit.edu/x").type, "academic");
  assert.equal(sourceType("https://arxiv.org/abs/1").type, "preprint");
});

test("customer-facing text in many languages, English fallback", () => {
  assert.equal(normLang("de-AT"), "de");
  assert.equal(normLang("???"), "en");
  assert.equal(widgetStrings("de").send, "Senden");
  assert.equal(widgetStrings("ro").send, "Trimite");
  assert.equal(widgetStrings("ja").send, "Send", "unknown language → English");
  assert.match(optOutFooter("tr"), /stop/);
  assert.match(optOutFooter("bg"), /стоп/);
  assert.equal(replySubject("el"), "Το αίτημά σας");
});
