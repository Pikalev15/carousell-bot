import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";

const directory = await mkdtemp(path.join(os.tmpdir(), "carousell-market-scale-"));
process.env.CAROUSELL_DB_PATH = path.join(directory, "test.db");
const { buildMarketInsights, buildListings, buildPriceDropListing } = await import("../src/server.js");
const { closeDatabase, getDatabase } = await import("../src/store.js");
const { installPlusRuntime } = await import("../src/plusRuntime.js");
after(async () => { closeDatabase(); await rm(directory, { recursive: true, force: true }); });

test("valuation settings endpoint persists economics and rollback mode", async () => {
  const { readJson, writeJson } = await import("../src/store.js");
  const original = await readJson("config");
  const server = http.createServer();
  installPlusRuntime({ server, originalHandler: (_, response) => response.writeHead(404).end(), buildListings: () => [], coreHandleTelegramCommand: async () => "" });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/config/valuation`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "shadow", resaleCosts: 25, minProfit: 60, minReturn: 0.25 })
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.valuation, (await readJson("config")).valuation);
    assert.equal(result.valuation.mode, "shadow");
    assert.equal(result.valuation.resaleCosts, 25);
    assert.equal(result.valuation.minProfit, 60);
    assert.equal(result.valuation.minReturn, 0.25);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await writeJson("config", original);
  }
});

test("per-listing price history uses an ordered index instead of scanning all price points", () => {
  const plan = getDatabase().prepare("EXPLAIN QUERY PLAN SELECT listing_id, price, recorded_at FROM price_history WHERE listing_id = ? ORDER BY recorded_at ASC, id ASC").all(1);
  assert.ok(plan.some(row => /SEARCH .*USING .*INDEX/.test(row.detail)), JSON.stringify(plan));
  assert.ok(plan.every(row => !/TEMP B-TREE/.test(row.detail)));
});

test("market comparisons sort shared category prices once rather than once per listing", () => {
  const listings = Array.from({ length: 400 }, (_, index) => ({ id: index + 1, category: "gpu", title: `Graphics card model ${index}`, current_price: index + 10 }));
  const originalSort = Array.prototype.sort;
  let sortedElements = 0;
  let result;
  try {
    Array.prototype.sort = function (...args) { sortedElements += this.length; return originalSort.apply(this, args); };
    result = buildMarketInsights(listings);
  } finally { Array.prototype.sort = originalSort; }
  assert.equal(result.get(1).median_price, 210);
  assert.equal(result.get(1).sample_size, 400);
  assert.ok(sortedElements <= listings.length * 4, `${sortedElements} elements sorted for ${listings.length} listings`);
});

test("market cache preserves unique-price medians and cross-category title comparisons", () => {
  const listings = [
    { id: 1, category: "gpu", title: "Nvidia RTX 3070", current_price: 100 },
    { id: 2, category: "gpu", title: "Nvidia RTX 3080", current_price: 200 },
    { id: 3, category: "gpu", title: "AMD RX 6800", current_price: 200 },
    { id: 4, category: "gpu", title: "AMD RX 7800", current_price: 300 },
    { id: 5, category: "computer", title: "Nvidia RTX 3070", current_price: 400 },
    { id: 6, category: "gpu", title: "Placeholder", current_price: 1 }
  ];
  const result = buildMarketInsights(listings);
  assert.equal(result.get(1).median_price, 300);
  assert.equal(result.get(1).sample_size, 4);
  assert.equal(result.get(2).median_price, 200);
  assert.equal(result.get(2).sample_size, 3);
  assert.equal(result.get(6).rating, "unknown");
});

test("stored Carousell UI assets do not replace real listing photos", () => {
  const photo = "https://media.karousell.com/products/camera.jpg";
  const [result] = buildListings({
    listings: [{ id: 10000, title: "Sony camera", category: "camera", current_price: 250, image_urls: ["https://sl3-cdn.karousell.com/components/dm/help@3x.png", "https://mweb-cdn.karousell.com/build/verification-complete-bb87b98051.svg", photo] }],
    filters: [], sellers: [], labels: [], config: {}, trainingModel: {}
  }, "", { includeFiltered: true });
  assert.deepEqual(result.image_urls, [`/api/images?url=${encodeURIComponent(photo)}`]);
});

test("dashboard valuation ignores category medians, defaults enabled, and honors explicit shadow rollback", () => {
  const now = new Date().toISOString();
  const comps = Array.from({ length: 5 }, (_, index) => ({ id: index + 200, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good", current_price: 300 + index * 10, seller_id: `comp-${index}`, description: "Working product with detail", scraped_at: now }));
  const candidate = { id: 199, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good", current_price: 200, seller_id: "candidate", seller_rating: 4.9, location: "Singapore", image_urls: ["a", "b", "c"], description: "Working product with detail and tested condition", scraped_at: now };
  const state = { listings: [candidate, ...comps], filters: [], sellers: [], labels: [], trainingModel: {}, config: { categoryMedians: { "graphics card": 9999 }, dealThreshold: 70 } };
  const [shadow] = buildListings(state, "", { includeFiltered: true });
  assert.equal(shadow.market_median, 320);
  assert.equal(shadow.score.valuation.buying_eligible, true);
  assert.equal(shadow.score.is_deal, true);
  const feedbackState = { ...state, trainingModel: { price_feedback: { "rtx:3070-base-8gb": { count: 3, mean_price_ratio: 1.5 } } }, listings: [{ ...candidate, current_price: 260 }, ...comps] };
  const [explicitShadow] = buildListings({ ...feedbackState, config: { ...state.config, valuation: { mode: "shadow" } } }, "", { includeFiltered: true });
  assert.equal(explicitShadow.score.valuation.buying_eligible, false);
  assert.equal(explicitShadow.score.is_deal, true);
  state.config.valuation = { mode: "enabled" };
  const [enabled] = buildListings(state, "", { includeFiltered: true });
  assert.equal(enabled.score.is_deal, true);
  const [overpriced] = buildListings({ ...feedbackState, config: { ...state.config, valuation: { mode: "enabled" } } }, "", { includeFiltered: true });
  assert.equal(overpriced.score.valuation.buying_eligible, false);
  assert.equal(overpriced.score.is_deal, false);
});

test("price-drop evaluation rebuilds the enriched listing against the full current market", () => {
  const now = new Date().toISOString();
  const candidate = { id: 190, title: "Nvidia RTX 3070 8GB graphics card", category: "graphics card", condition: "good", current_price: 400,
    seller_id: "drop-candidate", seller_rating: 5, seller_review_count: 40, location: "Singapore", image_urls: ["candidate-photo"],
    description: "Fully tested working graphics card with detailed condition and usage information", scraped_at: now };
  const comps = Array.from({ length: 5 }, (_, index) => ({ id: 191 + index, title: candidate.title, category: candidate.category, condition: "good",
    current_price: 300 + index * 10, seller_id: `drop-comp-${index}`, seller_rating: 5, seller_review_count: 40, image_urls: [`comp-${index}`],
    description: "Fully tested working graphics card with detailed condition and usage information", scraped_at: now }));
  const state = { listings: [candidate, ...comps], filters: [], sellers: [], labels: [], trainingModel: {}, config: { valuation: { mode: "enabled" }, dealThreshold: 70 } };
  const builtDrop = buildPriceDropListing(state, { listing: candidate, newPrice: 250 }, "RTX 3070");
  assert.equal(builtDrop.current_price, 250);
  assert.equal(builtDrop.score.valuation.comparable_count, 5);
  assert.equal(builtDrop.score.valuation.independent_seller_count, 5);
  assert.equal(builtDrop.score.valuation.buying_eligible, true);
  assert.ok(builtDrop.market_insight.comparable_range);
});

test("startup listings and deals reuse scoring while preserving filtering and invalidation", async () => {
  const { readJson, writeJson } = await import("../src/store.js");
  const config = await readJson("config");
  await writeJson("config", { ...config, categoryMedianAutoTune: { enabled: false } });
  const server = http.createServer();
  let builds = 0;
  const rows = [1, 2, 3].map(id => ({ id, title: id === 1 ? "Product 1 GPU" : id === 2 ? "Product 1 GPU repost" : `Product ${id}`, category: "test", seller_id: id < 3 ? "seller-1" : `seller-${id}`, current_price: id * 10, classification: { is_filtered: id === 3 }, score: { is_deal: true, deal_score: id * 10 } }));
  const runtime = installPlusRuntime({ server, originalHandler: (_, response) => response.writeHead(404).end(), coreHandleTelegramCommand: async () => "", buildListings: (_, query, options) => { builds += 1; return rows.filter(row => (options.includeFiltered || !row.classification.is_filtered) && (options.minPrice == null || row.current_price >= options.minPrice)); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const fullUrl = base + "/api/listings?include_filtered=true";
    const firstFull = await fetch(fullUrl, { headers: { "accept-encoding": "gzip" } });
    assert.equal((await firstFull.json()).length, 3);
    assert.ok(runtime.cacheStats().retainedBytes <= runtime.cacheStats().maxBytes);
    assert.ok(runtime.cacheStats().entries <= 12);
    assert.match(firstFull.headers.get("vary") || "", /Accept-Encoding/i);
    const buildsAfterFirstFull = builds;
    const repeatedFull = await fetch(fullUrl, { headers: { "accept-encoding": "identity" } });
    assert.equal((await repeatedFull.json()).length, 3);
    assert.equal(repeatedFull.headers.get("content-encoding"), null);
    assert.match(repeatedFull.headers.get("vary") || "", /Accept-Encoding/i);
    assert.equal(builds, buildsAfterFirstFull, "An exact warm route scope should bypass state reads and listing construction");
    const gzipOnly = await fetch(fullUrl, { headers: { "accept-encoding": "gzip, identity;q=0" } });
    assert.equal(gzipOnly.headers.get("content-encoding"), "gzip", "Use an accepted encoding when identity is forbidden, even for a small body");
    await gzipOnly.arrayBuffer();
    const rejectedEncoding = await fetch(fullUrl, { headers: { "accept-encoding": "gzip;q=0, identity;q=0" } });
    assert.equal(rejectedEncoding.status, 406, "The server must not send an encoding explicitly rejected by the client");
    assert.equal((await (await fetch(base + "/api/deals")).json()).length, 2);
    const page = await fetch(base + "/api/listings?paginated=true&lightweight=true&limit=1&offset=1&include_filtered=true");
    const pageBody = await page.json();
    assert.equal(pageBody.total, 3);
    assert.equal(pageBody.items.length, 1);
    assert.equal(pageBody.next_offset, 2);
    assert.equal(page.headers.get("cache-control"), "private, no-store");
    const filteredPage = await (await fetch(base + "/api/listings?paginated=true&lightweight=true&limit=10&include_filtered=true&min_price=20&sort=price_high&collapse_duplicates=true")).json();
    assert.equal(filteredPage.total, 2);
    assert.deepEqual(filteredPage.items.map(row => row.id), [3, 2]);
    const cleanPage = await (await fetch(base + "/api/listings?paginated=true&lightweight=true&include_filtered=true&listing_filter=clean&collapse_duplicates=true")).json();
    assert.equal(cleanPage.total, 1);
    assert.equal(builds, 2);
    runtime.clearScopedListingsCache();
    await fetch(base + "/api/deals");
    assert.equal(builds, 3);
    await fetch(base + "/api/listings?q=camera");
    assert.equal(builds, 4, "Query-specific scoring must not use the default cache");
    await fetch(base + "/api/listings?q=camera");
    assert.equal(builds, 4, "The same query should reuse its scoped cache");
    const external = new DatabaseSync(getDatabase().location());
    const changedConfig = { ...config, valuation: { ...(config.valuation || {}), minProfit: 9876 } };
    external.prepare("UPDATE config SET value = ? WHERE key = 'main'").run(JSON.stringify(changedConfig));
    external.close();
    await fetch(fullUrl, { headers: { "accept-encoding": "gzip" } });
    assert.equal(builds, 5, "An external SQLite config write must invalidate derived listing scopes");
    const { writeFile } = await import("node:fs/promises");
    const overrideFile = path.join(directory, "duplicate-overrides.local.json");
    await writeFile(overrideFile, JSON.stringify([{ listing_id_a: 1, listing_id_b: 3, action: "merge" }]));
    await (await fetch(fullUrl)).arrayBuffer();
    assert.equal(builds, 6, "External duplicate override changes must invalidate both cache layers");
    await rm(overrideFile);
    const originalNow = Date.now;
    const beforeExpiry = builds;
    try {
      Date.now = () => originalNow() + 31000;
      await (await fetch(fullUrl)).arrayBuffer();
      assert.ok(builds > beforeExpiry, "Time-dependent valuations must refresh without a store write");
    } finally { Date.now = originalNow; }
    await writeJson("config", config);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await writeJson("config", config);
  }
});
