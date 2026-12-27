/**
 * CPU-level parser benchmark for the Carousell search pipeline.
 *
 * Measures the pure Node-side parse costs that run on every search:
 *   - extractListingsFromHtml (Next data walk + anchor fallback)
 *   - buildPageSnapshot (search-structure diagnostics over full HTML)
 *   - server listing snapshots and state reads at realistic row counts
 *
 * No network, no browser. Fixtures are synthetic Carousell-like search pages.
 *
 * Usage:
 *   node scripts/benchmark-parser.js
 *   node scripts/benchmark-parser.js --quick          (fewer runs)
 *   node scripts/benchmark-parser.js --json out.json (also write results)
 */

import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const quick = process.argv.includes("--quick");
const jsonOut = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.CAROUSELL_DB_PATH = ":memory:";

const { extractListingsFromHtml } = await import(path.join(root, "src/carousellSearch.js"));
const { buildPageSnapshot } = await import(path.join(root, "src/scrapePageDiagnostics.js"));
const store = await import(path.join(root, "src/store.js"));

const results = { created_at: new Date().toISOString(), node: process.version, quick, cases: {} };

async function timeIt(fn, runs = quick ? 5 : 9, warmup = 2) {
  for (let index = 0; index < warmup; index += 1) await fn();
  const samples = [];
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    await fn();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return {
    median_ms: round3(samples[Math.floor(samples.length / 2)]),
    min_ms: round3(samples[0]),
    max_ms: round3(samples.at(-1)),
    runs
  };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Fixture builder: synthetic Carousell search pages.
// ---------------------------------------------------------------------------

const TITLES = [
  "RTX 3070 Ventus 3X OC 8GB graphics card",
  "Lian Li O11 Dynamic Evo PC case white",
  "Corsair RM850x 850W gold power supply",
  "Ryzen 7 5800X3D processor with box",
  "Samsung 980 Pro 1TB NVMe SSD",
  "Logitech G Pro X keyboard & mouse combo",
  "Dell S2721DGF 27\" 1440p 165hz gaming monitor",
  "Asrock B550M Pro4 motherboard AM4"
];

function buildNextData(listingCount, treeNodeCount) {
  const thumbnails = Array.from({ length: listingCount }, (_, index) => ({
    id: String(300000000 + index),
    title: `${TITLES[index % TITLES.length]} &tested&`,
    price: `S$${200 + (index % 40) * 10}`,
    priceAmount: `S$${200 + (index % 40) * 10}`,
    url: `https://www.carousell.sg/p/benchmark-listing-${index}-${300000000 + index}`,
    description: "Benchmark fixture listing. Fully working with original box & accessories.",
    sellerName: `seller_${index % 97}`,
    location: "Admiralty MRT Station",
    photos: [`https://media.karousell.com/media/products/photo-${index}.jpg`],
    belowData: { __typename: "ListingCardBelowData", leftText: `${index % 48} minutes ago` }
  }));

  // Apollo-like cache: mostly non-listing entities, some listing-shaped ones
  // (real caches duplicate the visible listings), plus generic value holders.
  const cache = {};
  for (let index = 0; index < listingCount * 4; index += 1) {
    const kind = index % 8;
    if (kind === 0) {
      cache[`Product:${index}`] = {
        __typename: "Product",
        id: String(index),
        title: `${TITLES[index % TITLES.length]} &cache&`,
        price: `S$${100 + index % 500}`,
        url: `https://www.carousell.sg/p/cached-listing-${index}-${400000000 + index}`
      };
    } else if (kind === 1) {
      cache[`MediaImage:${index}`] = { __typename: "MediaImage", id: String(index), url: `https://media.karousell.com/media/products/img-${index}.jpg`, height: 800, width: 600 };
    } else if (kind === 2) {
      cache[`User:${index}`] = { __typename: "User", id: String(index), username: `user_${index}`, followersCount: index % 500 };
    } else if (kind === 3) {
      cache[`Filter:${index}`] = { __typename: "FilterOption", id: String(index), label: `Filter option ${index}`, value: `S$${index % 900}`, selected: false };
    } else if (kind === 4) {
      cache[`Config:${index}`] = { __typename: "Config", id: String(index), value: `option-${index}`, enabled: index % 2 === 0 };
    } else if (kind === 5) {
      cache[`Experiment:${index}`] = { __typename: "Experiment", id: String(index), value: `variant-${index % 3}`, bucket: index % 100 };
    } else if (kind === 6) {
      cache[`Media:${index}`] = { __typename: "Media", id: String(index), name: `media asset ${index}`, mediaType: "photo", url: `https://media.karousell.com/media/products/media-${index}.png` };
    } else {
      cache[`Translation:${index}`] = { __typename: "Translation", id: String(index), key: `key_${index}`, value: `Translated string ${index} & more` };
    }
  }

  const translations = {};
  for (let index = 0; index < treeNodeCount; index += 1) {
    translations[`translation.key.${index}`] = { id: String(index), message: `Message ${index} & entity test`, value: `variant-${index % 7}` };
  }

  return {
    props: {
      pageProps: {
        searchResults: { __typename: "SearchResults", thumbnails, total: listingCount },
        deviceType: "desktop",
        translations,
        __APOLLO_STATE__: cache
      },
      __APOLLO_STATE__: cache
    },
    page: "/search/rtx-3070",
    buildId: "benchmark-build",
    query: { searchId: "1690000000000" }
  };
}

function buildCards(cardCount) {
  const cards = [];
  for (let index = 0; index < cardCount; index += 1) {
    const title = TITLES[index % TITLES.length];
    cards.push(`<a href="/p/benchmark-card-${index}-${500000000 + index}" data-testid="listing-card">
seller_${index % 97}
${index % 48} minutes ago
Buyer Protection
${title} &quoted&tested
S$${200 + (index % 40) * 10}
Like new
<img src="https://media.karousell.com/media/products/card-${index}.jpg" srcset="https://media.karousell.com/media/products/card-${index}.jpg 800w, https://media.karousell.com/media/products/card-${index}-small.jpg 400w">
</a>`);
  }
  return cards.join("\n");
}

function buildNoise(kilobytes) {
  const chunk = `<script src="https://www.carousell.sg/_next/static/chunks/webpack-${'a'.repeat(24)}.js" defer=""></script>
<div class="navigation-filler">Sort by Recent Filter search results Buyer Protection Carousell</div>
<style>.filler{color:#333;margin:0;padding:0}.filler-2{display:flex;flex-direction:column}</style>`;
  const repeats = Math.max(1, Math.round((kilobytes * 1024) / chunk.length));
  return chunk.repeat(repeats);
}

function buildFixture({ cards, nextListings, treeNodes, noiseKb }) {
  const cardHtml = buildCards(cards);
  const nextPayload = JSON.stringify(buildNextData(nextListings, treeNodes))
    .replaceAll("&", "&amp;")
    .replaceAll("</", "<\\/");
  const head = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>rtx 3070 | Carousell</title></head><body><main>`;
  return {
    full: `${head}${buildNoise(noiseKb)}<div data-testid="search-grid">${cardHtml}</div></main><script id="__NEXT_DATA__" type="application/json">${nextPayload}</script></body></html>`,
    anchorsOnly: `${head}${buildNoise(noiseKb)}<div data-testid="search-grid">${cardHtml}</div></main></body></html>`,
    nextOnly: `${head}${buildNoise(noiseKb)}<div data-testid="search-grid"></div></main><script id="__NEXT_DATA__" type="application/json">${nextPayload}</script></body></html>`
  };
}

const FIXTURE_SIZES = quick
  ? [{ name: "medium", cards: 120, nextListings: 120, treeNodes: 1000, noiseKb: 200 }]
  : [
      { name: "small", cards: 20, nextListings: 20, treeNodes: 300, noiseKb: 60 },
      { name: "medium", cards: 120, nextListings: 120, treeNodes: 2000, noiseKb: 500 },
      { name: "large", cards: 400, nextListings: 400, treeNodes: 6000, noiseKb: 1200 }
    ];

// ---------------------------------------------------------------------------
// Parser cases
// ---------------------------------------------------------------------------

for (const size of FIXTURE_SIZES) {
  const fixture = buildFixture(size);
  const htmlKb = Math.round(fixture.full.length / 1024);
  const cases = {
    html_kb: htmlKb,
    full_page: await timeIt(() => extractListingsFromHtml(fixture.full, "rtx 3070")),
    next_data_walk: await timeIt(() => extractListingsFromHtml(fixture.nextOnly, "rtx 3070")),
    anchor_fallback: await timeIt(() => extractListingsFromHtml(fixture.anchorsOnly, "rtx 3070")),
    listings_found: extractListingsFromHtml(fixture.full, "rtx 3070").length
  };
  assert.equal(cases.listings_found, size.nextListings * 1.5);
  results.cases[`parser:${size.name}`] = cases;
  console.log(`parser:${size.name} (${htmlKb}KB html, ${cases.listings_found} listings)`);
  printCase(cases, "full_page");
  printCase(cases, "next_data_walk");
  printCase(cases, "anchor_fallback");

  const snapshotInput = {
    requested_url: "https://www.carousell.sg/search/rtx%203070",
    final_url: "https://www.carousell.sg/search/rtx%203070",
    page_title: "rtx 3070 | Carousell",
    body_text: "Sort by Recent Filter search results Buyer Protection",
    anchors_found: size.cards,
    html: fixture.full,
    next_data_found: true
  };
  const snapshotCase = await timeIt(() => buildPageSnapshot(snapshotInput));
  results.cases[`snapshot:${size.name}`] = snapshotCase;
  console.log(`snapshot:${size.name} (${htmlKb}KB html)`);
  printCase(snapshotCase);
}

function printCase(entry, field) {
  const target = field ? entry[field] : entry;
  console.log(`  ${field || "buildPageSnapshot"}: median ${target.median_ms}ms (min ${target.min_ms}ms, max ${target.max_ms}ms)`);
}

// ---------------------------------------------------------------------------
// Store cases
// ---------------------------------------------------------------------------

const db = store.getDatabase();
assert.ok(db, "Node SQLite required");
assert.equal(db.prepare("PRAGMA database_list").get().file, "", "Expected an in-memory database");
db.exec("DELETE FROM listings; DELETE FROM price_history; DELETE FROM search_history; DELETE FROM activity; DELETE FROM alerts; DELETE FROM filters; DELETE FROM sellers; DELETE FROM labels;");

const now = new Date().toISOString();
async function seedListings(count) {
  const seed = Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    carousell_id: `bench-${index + 1}`,
    title: `Nvidia RTX ${index % 2 ? "3070 8GB" : "3080 10GB"} graphics card`,
    category: "graphics card",
    condition: "good",
    current_price: 250 + (index % 100),
    seller_id: `seller-${index + 1}`,
    seller_name: `seller_${index % 97}`,
    location: "Admiralty MRT Station",
    description: "Benchmark fixture listing with condition and test information plus accessories in the original box.",
    scraped_at: now,
    listed_at: now,
    image_urls: [`https://media.karousell.com/media/products/seed-${index}.jpg`],
    carousell_url: `https://www.carousell.sg/p/bench-listing-${index + 1}`
  }));
  store.bulkUpsertListings(seed);
  await store.writeJson("filters", Array.from({ length: 40 }, (_, index) => ({ id: index + 1, type: "blacklist", phrase: `phrase ${index}`, reason: "bench" })));
  await store.writeJson("labels", Array.from({ length: 200 }, (_, index) => ({ listing_id: (index % count) + 1, user_rating: "good_deal", timestamp: now })));
}

for (const count of quick ? [2000] : [2000, 10000]) {
  db.exec("DELETE FROM listings; DELETE FROM price_history; DELETE FROM labels;");
  const seedStart = performance.now();
  await seedListings(count);
  const seedMs = round3(performance.now() - seedStart);
  const readListings = store.readListingSnapshot || (() => store.readJson("listings"));
  assert.equal((await readListings()).length, count);

  const warmRead = await timeIt(readListings, quick ? 15 : 50);
  const warmGetState = await timeIt(() => store.getState({ readonlyListings: true }), quick ? 8 : 25);
  let revision = 0;
  const postWrite = await timeIt(async () => {
    const title = `Updated ${++revision}`;
    store.bulkUpsertListings([{ id: 1, title }]);
    assert.equal((await readListings())[0].title, title);
  }, 7, 1);

  results.cases[`store:${count}`] = {
    rows: count,
    seed_ms: seedMs,
    warm_listing_read: warmRead,
    warm_getstate_median: warmGetState,
    write_and_read: postWrite
  };
  console.log(`store:${count} rows`);
  console.log(`  warm server listing read: median ${warmRead.median_ms}ms (min ${warmRead.min_ms}ms, max ${warmRead.max_ms}ms)`);
  console.log(`  warm getState(): median ${warmGetState.median_ms}ms (min ${warmGetState.min_ms}ms, max ${warmGetState.max_ms}ms)`);
  console.log(`  write and read: ${postWrite.median_ms}ms, seed: ${seedMs}ms`);
}

store.closeDatabase();

if (jsonOut) {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(jsonOut, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  console.log(`results written to ${jsonOut}`);
}
