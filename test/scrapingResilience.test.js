import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { hydrateCarousellListings, needsListingDetailHydration, searchCarousell } from "../src/carousellSearch.js";
import { closeSharedBrowser } from "../src/browserSession.js";

const requests = [];
let searchAttempts = 0;
let detailAttempts = 0;

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const base = `http://127.0.0.1:${server.address().port}`;
  requests.push({ path: url.pathname + url.search, cookie: request.headers.cookie || "" });

  if (url.pathname === "/search/retry") {
    searchAttempts += 1;
    if (searchAttempts === 1) {
      response.writeHead(403, { "content-type": "text/html", "set-cookie": "challenge_cookie=1; Path=/" });
      response.end("<html><head><title>Just a moment...</title></head><body>Checking your browser. Press &amp; hold to verify you are human.</body></html>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`
      <html><head><title>Search results</title></head><body>
        <main><div><a href="${base}/p/rtx-3070-123"><span>RTX 3070</span><span>S$450</span><span>Like new</span></a></div></main>
        <script id="__NEXT_DATA__">{"props":{}}</script>
      </body></html>
    `);
    return;
  }

  if (url.pathname === "/search/network") {
    searchAttempts += 1;
    if (searchAttempts === 1) {
      response.writeHead(503, { "content-type": "text/html", "set-cookie": "network_cookie=1; Path=/" });
      response.end("<html><body>Service temporarily unavailable</body></html>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`
      <html><head><title>Search results</title></head><body>
        <main><div><a href="${base}/p/network-123"><span>Network card</span><span>S$120</span></a></div></main>
        <script id="__NEXT_DATA__">{"props":{}}</script>
      </body></html>
    `);
    return;
  }

  if (url.pathname === "/search/consent") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`
      <html><head><title>Carousell</title></head><body>
        <div id="cookie-banner">We use cookies <button onclick="acceptCookies()">Accept all</button></div>
        <div id="results"></div>
        <script>
          function acceptCookies() {
            document.getElementById("cookie-banner").remove();
            document.getElementById("results").innerHTML = '<a href="${base}/p/ssd-456"><span>SSD 1TB</span><span>S$80</span></a>';
          }
        </script>
      </body></html>
    `);
    return;
  }

  if (url.pathname === "/p/detail-1") {
    detailAttempts += 1;
    if (detailAttempts === 1) {
      response.writeHead(403, { "content-type": "text/html", "set-cookie": "challenge_cookie=1; Path=/" });
      response.end("<html><head><title>Just a moment...</title></head><body>Checking your browser. Press &amp; hold.</body></html>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`
      <html><head><title>RTX 3070</title><meta name="description" content="Great card"></head><body>
        <h1>RTX 3070</h1><div>S$450 Like new</div>
        <a href="/u/seller1">seller1</a>
        <div>Description</div>
        <div>This is a long enough description for the listing detail hydration test of the RTX 3070 graphics card with extra detail.</div>
        <div>Meet-up</div><div>Admiralty MRT Station</div>
        <img src="${base}/photo1.jpg">
      </body></html>
    `);
    return;
  }

  response.writeHead(404, { "content-type": "text/plain" }).end("not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

beforeEach(async () => {
  requests.length = 0;
  searchAttempts = 0;
  detailAttempts = 0;
  await closeSharedBrowser();
});

after(async () => {
  await closeSharedBrowser();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test("retries a blocked search in a fresh context after backoff", async () => {
  const result = await searchCarousell("retry", {
    baseUrl,
    hydrateDetails: false,
    maxAttempts: 3,
    retryBaseDelayMs: 0,
    retryJitterMs: 0
  });

  const searchRequests = requests.filter((item) => item.path.startsWith("/search/retry"));
  assert.equal(searchRequests.length, 2);
  assert.doesNotMatch(searchRequests[1].cookie, /challenge_cookie=1/);
  assert.equal(result.status, "success");
  assert.equal(result.ok, true);
  assert.equal(result.result_count, 1);
  assert.equal(result.attempts, 2);
  assert.deepEqual(result.retry_reasons, ["blocked"]);
  assert.equal(result.diagnostic.attempts, 2);
});

test("retries server errors in a fresh context", async () => {
  const result = await searchCarousell("network", {
    baseUrl,
    hydrateDetails: false,
    maxAttempts: 2,
    retryBaseDelayMs: 0,
    retryJitterMs: 0
  });

  const networkRequests = requests.filter((item) => item.path.startsWith("/search/network"));
  assert.equal(networkRequests.length, 2);
  assert.doesNotMatch(networkRequests[1].cookie, /network_cookie=1/);
  assert.equal(result.status, "success");
  assert.equal(result.attempts, 2);
  assert.deepEqual(result.retry_reasons, ["network_error"]);
});

test("dismisses a consent wall and continues waiting for results", async () => {
  const result = await searchCarousell("consent", {
    baseUrl,
    hydrateDetails: false,
    maxAttempts: 1,
    searchWaitTimeoutMs: 4000
  });

  assert.equal(result.status, "success");
  assert.equal(result.ok, true);
  assert.equal(result.result_count, 1);
  assert.equal(result.attempts, 1);
  assert.equal(result.consent_page_detected, false);
});

test("retries blocked detail hydration in a fresh context and extracts fields", async () => {
  const [hydrated] = await hydrateCarousellListings([
    {
      id: 1,
      carousell_id: "web-detail-1",
      title: "RTX 3070",
      carousell_url: `${baseUrl}/p/detail-1`,
      current_price: 450,
      display_price: 450,
      image_urls: [],
      scraped_at: new Date().toISOString()
    }
  ], {
    concurrency: 1,
    maxAttempts: 2,
    retryBaseDelayMs: 0,
    retryJitterMs: 0
  });

  const detailRequests = requests.filter((item) => item.path === "/p/detail-1");
  assert.equal(detailRequests.length, 2);
  assert.doesNotMatch(detailRequests[1].cookie, /challenge_cookie=1/);
  assert.equal(hydrated.hydration_error_at, undefined);
  assert.match(hydrated.description, /long enough description/);
  assert.equal(hydrated.seller_name, "seller1");
  assert.equal(hydrated.location, "Admiralty MRT Station");
  assert.deepEqual(hydrated.image_urls, [`${baseUrl}/photo1.jpg`]);
});

test("skips detail hydration for fresh complete listings", async () => {
  const [unchanged] = await hydrateCarousellListings([
    {
      id: 2,
      carousell_id: "web-fresh-2",
      title: "Fresh listing",
      carousell_url: `${baseUrl}/p/fresh-2`,
      current_price: 450,
      display_price: 450,
      description: "A complete fresh description that is definitely longer than fifty characters for skipping hydration.",
      location: "Admiralty MRT Station",
      image_urls: ["https://media.carousell.sg/photo.jpg"],
      details_scraped_at: new Date().toISOString()
    }
  ]);

  assert.equal(requests.length, 0);
  assert.equal(unchanged.title, "Fresh listing");
  assert.equal(unchanged.hydration_error_at, undefined);
});

test("identifies listings that still need detail hydration", () => {
  const freshComplete = {
    description: "A complete fresh description that is definitely longer than fifty characters for skipping hydration.",
    location: "Admiralty MRT Station",
    image_urls: ["https://media.carousell.sg/photo.jpg"],
    current_price: 450,
    details_scraped_at: new Date().toISOString()
  };
  assert.equal(needsListingDetailHydration(freshComplete), false);
  assert.equal(needsListingDetailHydration({ ...freshComplete, details_scraped_at: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString() }), true);
  assert.equal(needsListingDetailHydration({ ...freshComplete, description: "short" }), true);
  assert.equal(needsListingDetailHydration({ ...freshComplete, location: "Carousell SG" }), true);
  assert.equal(needsListingDetailHydration({ ...freshComplete, current_price: 88 }), true);
  assert.equal(needsListingDetailHydration({ ...freshComplete, image_urls: [] }), true);
  assert.equal(needsListingDetailHydration({ ...freshComplete, details_scraped_at: "" }), true);
});
