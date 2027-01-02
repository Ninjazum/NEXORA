// Competitor tracking when NEXORA does not see the whole catalog: stores above 1,000 products and empty answers.
import { mockServer } from "../connection-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const old = "2026-01-01T00:00:00Z";
const product = (id, publishedAt = old) => ({ id, title: `P${id}`, handle: `p${id}`, published_at: publishedAt, created_at: old, variants: [{ price: "10.00" }] });
const many = (from, n) => Array.from({ length: n }, (_, i) => product(from + i));
let catalog = [];
const shop = await mockServer((r) => {
  const page = Number(r.query.get("page")), limit = Number(r.query.get("limit"));
  return { products: catalog.slice((page - 1) * limit, page * limit) };
});
Object.assign(process.env, { NEXORA_ALLOW_PRIVATE_FETCH: "1", NEXORA_COMPETITOR_INTERVAL_MS: "0" });
const C = await import("../../server/commerce/competitors.js");
after(() => {
  shop.close();
  setTimeout(() => process.exit(), 200).unref();
});

async function tracked(products) {
  for (const s of C.listCompetitors()) C.removeCompetitor(s.id);
  catalog = products;
  return (await C.addCompetitor({ url: shop.url, name: "Rival" })).id;
}

test("a launch in a store above 1,000 products reports one new product and no removed one", async () => {
  const id = await tracked(many(1, 1100));
  assert.equal(C.listCompetitors()[0].partial, true);
  catalog = [product(5000, new Date().toISOString()), ...catalog]; // pushes product 1000 out of what NEXORA reads
  const { changes } = await C.checkCompetitor(id);
  assert.deepEqual([changes.added, changes.removed], [1, 0]);
});

test("an old product that moves into the part NEXORA reads is not a launch", async () => {
  const id = await tracked(many(1, 1100));
  catalog = catalog.slice(1);
  const { changes } = await C.checkCompetitor(id);
  assert.deepEqual([changes.added, changes.removed], [0, 0]);
});

test("a fully read store still reports new and removed products, whatever their date", async () => {
  const id = await tracked(many(1, 10));
  catalog = [...catalog.slice(1), product(77)];
  const { changes } = await C.checkCompetitor(id);
  assert.deepEqual([changes.added, changes.removed], [1, 1]);
  assert.equal(C.listCompetitors()[0].partial, false);
});

test("an empty answer keeps the last catalog, and the next good one is compared with it", async () => {
  const id = await tracked(many(1, 10));
  const before = C.competitorEvents().length;
  catalog = [];
  await assert.rejects(C.checkCompetitor(id), /празен каталог/);
  assert.equal(C.listCompetitors()[0].status, "error");
  assert.equal(C.competitorCatalog(id).length, 10);
  assert.equal(C.competitorEvents().length, before);
  catalog = many(1, 11);
  assert.equal((await C.checkCompetitor(id)).changes.added, 1);
});
