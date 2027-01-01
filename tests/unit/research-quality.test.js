// Research quality: registrable domains, independence (same site / syndicated text = one origin), primary sources,
// freshness, applying the AI review strictly, and the quality score.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registrableDomain, independentOrigins, isPrimary, freshness, applyReview, qualityScore, sameText } from "../../server/research/quality.js";

test("registrable domains", () => {
  assert.equal(registrableDomain("https://www.news.bbc.co.uk/x"), "bbc.co.uk");
  assert.equal(registrableDomain("de.statista.com"), "statista.com");
  assert.equal(registrableDomain("ec.europa.eu"), "ec.europa.eu");
  assert.equal(registrableDomain("www.nsi.bg"), "nsi.bg");
  assert.equal(registrableDomain("127.0.0.1"), "127.0.0.1");
});

test("independence: same site or the same copied text is ONE origin", () => {
  const q = "Sales of pet water fountains in Germany grew by 35 percent in 2025 according to the association";
  assert.equal(independentOrigins([{ domain: "a.example.com" }, { domain: "b.example.com" }]).count, 1);
  assert.equal(independentOrigins([{ domain: "one.de", quote: q }, { domain: "two.de", quote: `${q}.` }]).count, 1, "syndicated");
  assert.equal(independentOrigins([{ domain: "one.de", quote: q }, { domain: "two.de", quote: "Cat food prices rose sharply this winter across most of the European Union markets" }]).count, 2);
  assert.equal(sameText("short", "short"), false, "too short to judge");
});

test("primary sources and freshness", () => {
  assert.ok(isPrimary("https://ec.europa.eu/eurostat/x"));
  assert.ok(isPrimary("https://www.nsi.bg/bg"));
  assert.ok(!isPrimary("https://www.reddit.com/r/x"));
  const now = Date.parse("2026-11-29");
  assert.equal(freshness({ needsCurrent: true, sources: [{ published: "2024-01-01" }], now }).ok, false);
  assert.match(freshness({ needsCurrent: true, sources: [{ published: "2024-01-01" }], now }).warning, /над 12 месеца/);
  assert.equal(freshness({ needsCurrent: true, sources: [{ published: "2026-06-01" }], now }).ok, true);
  assert.match(freshness({ needsCurrent: true, sources: [{}], now }).warning, /няма дата/);
  assert.equal(freshness({ needsCurrent: false, sources: [{ published: "2010-01-01" }], now }).ok, true);
});

test("the AI review only flags: unsupported quotes drop, conflicts need two different sites and valid indexes", () => {
  const pages = { 1: { domain: "a.com" }, 2: { domain: "b.com" }, 3: { domain: "sub.a.com" } };
  const f = [{ n: 1, claim: "x 10%" }, { n: 2, claim: "x 20%" }, { n: 3, claim: "x 30%" }, { n: 2, claim: "y" }];
  const r = applyReview(f, { support: [{ i: 0, verdict: "supports" }, { i: 3, verdict: "not_supported" }, { i: 9, verdict: "supports" }], conflicts: [{ a: 0, b: 1, why: "различни числа" }, { a: 0, b: 2, why: "същият сайт" }, { a: 1, b: 0, why: "дубликат" }, { a: 0, b: 99, why: "невалиден" }] }, (x) => pages[x.n]);
  assert.deepEqual(r.droppedIdx, [3]);
  assert.equal(r.kept.length, 3);
  assert.equal(r.conflicts.length, 1, "one real pair; same-domain, duplicate and invalid pairs ignored");
  assert.equal(r.kept.find((x) => x.idx === 0).disputed, true);
  assert.equal(r.kept.find((x) => x.idx === 2).disputed, false);
  assert.equal(r.kept.find((x) => x.idx === 2).support, "unchecked");
  assert.equal(applyReview(f, null).kept.length, 4, "no review → nothing dropped");
});

test("quality score: strong, independent, primary and fresh beats one weak source; disputes cost points", () => {
  const fresh = { ok: true, needsCurrent: true };
  const strong = qualityScore({
    sources: [{ url: "https://ec.europa.eu/a", domain: "ec.europa.eu", reliability: { score: 90 } }, { url: "https://www.nsi.bg/b", domain: "nsi.bg", reliability: { score: 92 } }, { url: "https://www.reuters.com/c", domain: "reuters.com", reliability: { score: 80 } }],
    claims: [{ otherSourcesOnQuestion: 2, support: "supports" }, { otherSourcesOnQuestion: 1, support: "supports" }],
    fresh,
    semanticChecked: true,
  });
  const weak = qualityScore({ sources: [{ url: "http://blog.example/x", domain: "blog.example", reliability: { score: 30 } }], claims: [{ otherSourcesOnQuestion: 0, weakSource: true, support: "partial" }], fresh: { ok: false, warning: "старо" }, semanticChecked: true });
  assert.ok(strong.score >= 70, JSON.stringify(strong));
  assert.equal(strong.level, "high");
  assert.ok(weak.score < 45, JSON.stringify(weak));
  const disputed = qualityScore({ sources: [{ url: "https://ec.europa.eu/a", domain: "ec.europa.eu", reliability: { score: 90 } }, { url: "https://www.nsi.bg/b", domain: "nsi.bg", reliability: { score: 92 } }, { url: "https://www.reuters.com/c", domain: "reuters.com", reliability: { score: 80 } }], claims: [{ otherSourcesOnQuestion: 2, support: "supports", disputed: true }, { otherSourcesOnQuestion: 1, support: "supports", disputed: true }], fresh, semanticChecked: true });
  assert.equal(strong.score - disputed.score, 10);
  assert.ok(disputed.reasons.some((x) => /оспорени/.test(x)));
  assert.equal(qualityScore({ sources: [], claims: [], fresh }).score, 0);
});
