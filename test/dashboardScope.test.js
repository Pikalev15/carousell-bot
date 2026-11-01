import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const publicDir = path.resolve(process.env.DASHBOARD_FIXTURE_DIR || "public");
const calls = [];
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    calls.push(url.pathname + url.search);
    let body = {};
    if (url.pathname === "/api/listings") {
      const filtered = url.searchParams.get("min_price") === "500";
      const offset = Number(url.searchParams.get("offset") || 0);
      const total = filtered ? 1 : 120;
      const count = Math.min(100, total - offset);
      const items = Array.from({ length: Math.max(0, count) }, (_, index) => ({
        id: offset + index + 1, title: `Fixture item ${offset + index + 1}`, current_price: filtered ? 600 : 200,
        seller_id: `seller-${offset + index + 1}`, seller_name: "Local fixture", seller_rating: 5, location: "Singapore",
        condition: "good", classification: { is_filtered: false, post_type: "wts", reasons: [] },
        score: { deal_score: 50, price_score: 50, training_preference: 50, explanation: { summary: "fixture", components: {}, reasons: [] } },
        market_insight: { rating: "unknown", risk_flags: [] }, duplicate_count: 1
      }));
      body = { items, total, offset, limit: 100, next_offset: offset + count < total ? offset + count : null };
    } else if (url.pathname === "/api/deals" || url.pathname === "/api/activity" || url.pathname === "/api/filters/blacklist" || url.pathname === "/api/sellers/blacklist" || url.pathname === "/api/feedback/labels" || url.pathname === "/api/search/history" || url.pathname === "/api/price-targets") body = [];
    else if (url.pathname === "/api/alerts") body = { unread: 0, alerts: [] };
    else if (url.pathname === "/api/config") body = { telegram: {}, digestEmail: {}, categoryPresets: {} };
    else if (url.pathname === "/api/training/model") body = {};
    else if (url.pathname === "/api/filters/stats") body = {};
    else if (url.pathname === "/api/scheduler") body = {};
    else if (url.pathname === "/api/system/health") body = { ok: true, counts: {} };
    else if (url.pathname === "/api/training/benchmark") body = {};
    else if (url.pathname === "/api/search/diagnostics") body = {};
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    return;
  }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    const data = await readFile(path.join(publicDir, file));
    response.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
test("dashboard loads only active view data and applies listing filters/sorts in the server query", async () => {
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const navigationStarted = Date.now();
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("is-loading") === false);
  const dashboardReadyMs = Date.now() - navigationStarted;
  const initialBrowserMetrics = await readBrowserMetrics(page);
  assert.equal(calls.some((path) => path.startsWith("/api/listings")), false);
  assert.equal(calls.some((path) => path === "/api/training/model"), false);

  const listingViewStarted = Date.now();
  await page.locator('.nav-button[data-view="listings"]').click();
  await page.waitForFunction(() => document.querySelectorAll("#listing-list .card").length > 0);
  const firstListingMs = Date.now() - listingViewStarted;
  const firstListingBrowserMetrics = await readBrowserMetrics(page);
  assert.equal(calls.some((path) => path === "/api/search/history"), false);

  const minPriceResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/listings" && url.searchParams.get("min_price") === "500" && url.searchParams.get("offset") === "0";
  });
  await page.locator("#listing-min-price").fill("500");
  await minPriceResponse;
  assert.equal(await page.locator("#listing-list .card").count(), 1);

  const sortResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/listings" && url.searchParams.get("min_price") === "500" && url.searchParams.get("sort") === "price_high" && url.searchParams.get("offset") === "0";
  });
  await page.locator("#listing-sort").selectOption("price_high");
  await sortResponse;
  assert.ok(calls.some((path) => path.startsWith("/api/listings?") && path.includes("min_price=500") && path.includes("sort=price_high") && path.includes("offset=0")));

  const trainingResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/training/model");
  await page.locator('.nav-button[data-view="settings"]').click();
  await trainingResponse;
  assert.ok(calls.includes("/api/training/model"), "settings data loads when the settings view is opened");

  const historyResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/search/history");
  await page.locator('.nav-button[data-view="search"]').click();
  await historyResponse;
  assert.ok(calls.includes("/api/search/history"));
  assert.ok(calls.some((path) => path.startsWith("/api/listings?") && path.includes("collapse_duplicates=true")));
  assert.deepEqual(errors, []);
  if (process.env.BENCHMARK_OUTPUT_DIR) {
    const afterViewSwitchMetrics = await readBrowserMetrics(page);
    await writeFile(path.join(process.env.BENCHMARK_OUTPUT_DIR, "dashboard-fixture.json"), `${JSON.stringify({
      dashboard_ready_ms: dashboardReadyMs,
      first_listing_results_ms: firstListingMs,
      initial_dashboard: initialBrowserMetrics,
      after_first_listing_results: firstListingBrowserMetrics,
      after_settings_and_search_view_switch: afterViewSwitchMetrics,
      fixture_asset_root: publicDir,
      fixture_only: true
    }, null, 2)}\n`);
  }
  await page.close();
});
after(async () => { await browser?.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

function readBrowserMetrics(page) {
  return page.evaluate(() => ({
    used_js_heap_bytes: performance.memory?.usedJSHeapSize ?? null,
    resource_transfer_bytes: performance.getEntriesByType("resource").reduce((sum, item) => sum + Number(item.transferSize || 0), 0),
    javascript_transfer_bytes: performance.getEntriesByType("resource").filter((item) => /\.js(?:\?|$)/.test(item.name)).reduce((sum, item) => sum + Number(item.transferSize || 0), 0)
  }));
}
