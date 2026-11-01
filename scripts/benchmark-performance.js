import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { performance } from "node:perf_hooks";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { pathToFileURL } from "node:url";

const evidenceDir = process.env.BENCHMARK_OUTPUT_DIR || "/home/pehNAS/AI/Runtime/orchestration-team/carousell-speed-20261101";
const sourceRoot = path.resolve(process.env.BENCHMARK_SOURCE_ROOT || path.resolve(new URL("..", import.meta.url).pathname));
const assetRoot = path.resolve(process.env.BENCHMARK_ASSET_ROOT || process.env.DASHBOARD_BUILD_DIR || path.join(sourceRoot, "dist"));
await mkdir(evidenceDir, { recursive: true });
process.env.CAROUSELL_DB_PATH = path.join(evidenceDir, `benchmark-${path.basename(sourceRoot)}.db`);
const { buildListings } = await import(pathToFileURL(path.join(sourceRoot, "src/server.js")));
const { closeDatabase, getState, writeJson } = await import(pathToFileURL(path.join(sourceRoot, "src/store.js")));
const { installPlusRuntime } = await import(pathToFileURL(path.join(sourceRoot, "src/plusRuntime.js")));
const results = { created_at: new Date().toISOString(), host: os.hostname(), fixtures: [], assets: {} };
const fixtureTime = new Date().toISOString();

for (const count of [1000, 10000]) {
  const listings = Array.from({ length: count }, (_, index) => ({
    id: index + 1, carousell_id: `bench-${index + 1}`, title: `Nvidia RTX ${index % 2 ? "3070 8GB" : "3080 10GB"} graphics card`,
    category: "graphics card", condition: "good", current_price: 250 + index % 100, seller_id: `seller-${index + 1}`,
    description: "Benchmark fixture only. Fully working graphics card listing with condition and test information.",
    scraped_at: fixtureTime, image_urls: [], carousell_url: `https://example.invalid/listing/${index + 1}`
  }));
  await writeJson("listings", listings);
  const state = await getState();
  const directStart = performance.now();
  const built = buildListings(state, "", { includeFiltered: true });
  const directMs = performance.now() - directStart;
  const legacyPayload = Buffer.from(JSON.stringify(built));
  const lightPayload = Buffer.from(JSON.stringify(built.slice(0, 100).map((listing) => Object.fromEntries(["id", "title", "current_price", "category", "condition", "location", "seller_name", "image_urls", "score", "classification", "market_insight"].filter((key) => listing[key] !== undefined).map((key) => [key, listing[key]])))));
  const rssBeforeApiBytes = process.memoryUsage().rss;
  const server = http.createServer();
  const runtime = installPlusRuntime({ server, originalHandler: (_, res) => res.writeHead(404).end(), coreHandleTelegramCommand: async () => "", buildListings: (currentState, query, options) => buildListings(currentState, query, options) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const sampleRequests = async (url, samples = 20) => {
    const coldStart = performance.now();
    const coldResponse = await fetch(url);
    const coldBody = await coldResponse.arrayBuffer();
    const coldMs = Number((performance.now() - coldStart).toFixed(2));
    const cold = { ms: coldMs, body_bytes: coldBody.byteLength, transfer_bytes: Number(coldResponse.headers.get("content-length") || coldBody.byteLength), content_encoding: coldResponse.headers.get("content-encoding") };
    for (let index = 0; index < 3; index += 1) await fetch(url).then((response) => response.arrayBuffer());
    const values = [];
    for (let index = 0; index < samples; index += 1) {
      const start = performance.now();
      const response = await fetch(url);
      const body = await response.arrayBuffer();
      values.push({ ms: performance.now() - start, body_bytes: body.byteLength, transfer_bytes: Number(response.headers.get("content-length") || body.byteLength), content_encoding: response.headers.get("content-encoding") });
    }
    const sorted = values.map((item) => item.ms).sort((a, b) => a - b);
    const percentile = (p) => Number(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(2));
    return { cold, samples: values.length, p50_ms: percentile(0.5), p95_ms: percentile(0.95), min_ms: Number(sorted[0].toFixed(2)), max_ms: Number(sorted.at(-1).toFixed(2)), body_bytes: values[0].body_bytes, transfer_bytes: values[0].transfer_bytes, content_encoding: values[0].content_encoding };
  };
  const fullApi = await sampleRequests(`${base}/api/listings?include_filtered=true`);
  const pageApi = await sampleRequests(`${base}/api/listings?paginated=true&lightweight=true&limit=100&include_filtered=true`);
  const rssAfterApiBytes = process.memoryUsage().rss;
  const cacheStats = runtime.cacheStats?.() || null;
  await new Promise((resolve) => server.close(resolve));
  results.fixtures.push({ count, build_ms: Number(directMs.toFixed(2)), listing_count: built.length,
    rss_before_api_bytes: rssBeforeApiBytes, rss_after_api_bytes: rssAfterApiBytes, representation_cache: cacheStats,
    legacy_json_bytes: legacyPayload.length, legacy_json_gzip_bytes: gzipSync(legacyPayload).length,
    page_100_json_bytes: lightPayload.length, page_100_json_gzip_bytes: gzipSync(lightPayload).length,
    full_api: fullApi, page_100_api: pageApi });
}

for (const dirName of ["public", "dist"]) {
  const dir = dirName === "dist" ? assetRoot : path.join(sourceRoot, "public");
  const names = dirName === "public"
    ? ["app.js", "duplicate-ui.js", "likes-ui.js", "notification-detail.js", "refined-feedback.js", "dashboard-auth.js", "dashboard-auth-core.js"].map((name) => path.join(dir, name))
    : await readdir(path.join(dir, "assets", "dist"), { recursive: true }).catch(() => []).then((items) => items.filter((name) => name.endsWith(".js")).map((name) => path.join(dir, "assets", "dist", name)));
  const bytes = [];
  for (const file of names) {
    try { bytes.push(await readFile(file)); } catch {}
  }
  const raw = Buffer.concat(bytes);
  const filesWithSize = names.map((file, index) => ({ name: path.basename(file), raw: bytes[index], gzip: gzipSync(bytes[index]).length })).filter((item) => item.raw);
  const html = await readFile(path.join(dir, "index.html"), "utf8").catch(() => "");
  const initialNames = new Set([...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((match) => path.basename(match[1])));
  const initial = filesWithSize.filter((item) => initialNames.has(item.name));
  const deferred = filesWithSize.filter((item) => !initialNames.has(item.name));
  results.assets[dirName] = { raw_bytes: raw.length, gzip_bytes: gzipSync(raw).length,
    sum_file_gzip_bytes: bytes.reduce((sum, item) => sum + gzipSync(item).length, 0),
    initial_transfer_gzip_bytes: initial.reduce((sum, item) => sum + item.gzip, 0),
    deferred_transfer_gzip_bytes: deferred.reduce((sum, item) => sum + item.gzip, 0), files: bytes.length };
}
const output = path.join(evidenceDir, `${path.basename(sourceRoot)}-performance-benchmark.json`);
await writeFile(output, `${JSON.stringify(results, null, 2)}\n`);
closeDatabase();
console.log(output);
console.log(JSON.stringify(results, null, 2));
