import http from "node:http";
import { existsSync } from "node:fs";
import { Readable } from "node:stream";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifyListing, scoreDeal } from "./filterEngine.js";
import { buildValuationIndex } from "./valuation.js";
import { scoreListingRisk } from "./services/riskScorer.js";
import { applyScopedDuplicateInfo } from "./duplicateGroups.js";
import { getDuplicateOverrides } from "./batchFeatures.js";
import { extractLocation, hydrateCarousellListings, refreshCarousellListingDetails, searchCarousell } from "./carousellSearch.js";
import { lookupMsrpFromGoogle } from "./msrpSearch.js";
import { getCachedImage, proxiedImageUrl } from "./imageCache.js";
import { authorizeDashboardRequest, dashboardAuthHeaders, warnIfDashboardUnauthenticated } from "./dashboardAuth.js";
import { createDailyDigestJob } from "./jobs/dailyDigest.js";
import { getDigestEmailConfig, maskDigestEmailConfig, sendDigestTestEmail } from "./services/emailService.js";
import { maskTelegramConfig, notifyAlert, parseTelegramCommand, sendTelegramTestMessage, startTelegramCommandPolling, updateTelegramConfig } from "./notifier.js";
import { analyzeListingRelevance, analyzeQueryMatch, inferPreciseCategory, parseSearchQuery } from "./relevanceClassifier.js";
import { buildSearchAccuracyBenchmark } from "./searchBenchmark.js";
import { SearchScheduler } from "./scheduler.js";
import {
  addActivity,
  bulkUpsertListings,
  deleteWatchedSearch,
  getActivity,
  getAlerts,
  getDatabase,
  getPriceHistory,
  getPriceHistories,
  getState,
  getWatchedSearch,
  getWatchedSearches,
  markAlertsRead,
  readJson,
  readListingSnapshot,
  updateWatchedSearchRun,
  upsertListing,
  upsertWatchedSearch,
  writeJson
} from "./store.js";
import { applyTrainingOverrides, predictPreference, trainModel } from "./trainingModel.js";
import { installPlusRuntime } from "./plusRuntime.js";
import { aggregateWatchedSearchDiagnostics, attachScrapeMetadataToSearchSummary } from "./serverSearchDiagnostics.js";
import { isQueuedTelegramAlert, shouldRealertPriceDrop, telegramAlertSettings } from "./telegramNotificationPolicy.js";
import { validateInputLengths } from "./inputLimits.js";
import { isBadImageUrl } from "./listingDataQuality.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "..", existsSync(path.resolve(__dirname, "..", "dist")) ? "dist" : "public");
const port = Number(process.env.PORT || 3000);
const scheduler = new SearchScheduler(runWatchedSearch);
const dailyDigest = createDailyDigestJob();
const searchJobs = new Map();

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (url.pathname.startsWith("/api/")) {
      if (!authorizeDashboardRequest(request, response, url)) return;
      await handleApi(request, response, url);
      return;
    }

    await serveStatic(url.pathname, request, response);
  } catch (error) {
    sendJson(response, error.statusCode || 500, { error: error.message });
  }
});

const [originalHandler] = server.listeners("request");
const plusRuntime = installPlusRuntime({
  server,
  originalHandler,
  buildListings,
  coreHandleTelegramCommand: handleCoreTelegramCommand
});
const handleTelegramCommand = plusRuntime.handleTelegramCommand;
let started = false;

export { server, dailyDigest, buildListings, buildDuplicateGroups, buildMarketInsights, handleTelegramCommand, rankTelegramSearchResults, runWatchedSearch, shouldSuppressAlert, evaluateLearnedAlertGate, evaluateListingAlertGate, listingAlertPayload };

export function startServer() {
  if (started) return server;
  started = true;
  warnIfDashboardUnauthenticated();
  server.listen(port, () => {
    console.log(`Carousell Bot running at http://localhost:${port}`);
    console.log("Unified routes enabled: core API, Plus dashboard API, exports, start URLs, scoped listings, and Telegram training");
  });
  startOriginalScheduler().catch((error) => console.warn(`Scheduler failed to start: ${error.message}`));
  dailyDigest.start();
  startTelegramCommandPolling(handleTelegramCommand, { onSettingsChanged: handleTelegramSettingsChanged }).catch((error) => console.warn(`Telegram command polling failed: ${error.message}`));
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  startServer();
}

async function startOriginalScheduler() {
  const config = await readJson("config");
  if (!config.scheduler?.enabled) return;
  await configureOriginalScheduler(config);
}

async function handleTelegramSettingsChanged(config, previousConfig, change = {}) {
  if (!change.scheduler) return;
  await configureOriginalScheduler(config).catch((error) => {
    console.warn(`Scheduler settings update failed: ${error.message}`);
  });
}

async function configureOriginalScheduler(config) {
  const schedulerConfig = config.scheduler || {};
  await callOriginalJson("POST", "/api/scheduler", {
    enabled: Boolean(schedulerConfig.enabled),
    intervalMinutes: schedulerConfig.intervalMinutes || 30,
    jitterSeconds: schedulerConfig.jitterSeconds || 45,
    interWatchDelaySeconds: schedulerConfig.interWatchDelaySeconds || 0,
    maxRunMinutes: schedulerConfig.maxRunMinutes || 30
  });
}

async function callOriginalJson(method, url, body) {
  return await new Promise((resolve, reject) => {
    const chunks = [];
    const request = Readable.from([Buffer.from(JSON.stringify(body || {}))]);
    request.method = method;
    request.url = url;
    request.headers = { host: `localhost:${port}`, "content-type": "application/json", ...dashboardAuthHeaders() };

    const response = {
      headersSent: false,
      statusCode: 200,
      writeHead(status) {
        this.headersSent = true;
        this.statusCode = status;
        return this;
      },
      write(chunk) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      },
      end(chunk) {
        try {
          if (chunk) this.write(chunk);
          const raw = Buffer.concat(chunks).toString("utf8");
          if (this.statusCode >= 400) return reject(new Error(raw || `Original handler failed (${this.statusCode})`));
          resolve(raw ? JSON.parse(raw) : {});
        } catch (error) {
          reject(error);
        }
      },
      on(event, handler) {
        if (event === "error") this._onError = handler;
        return this;
      }
    };

    Promise.resolve(originalHandler(request, response)).catch(reject);
  });
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/system/health") {
    sendJson(response, 200, await systemHealthSnapshot());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/search/diagnostics") {
    sendJson(response, 200, await searchDiagnosticsSnapshot());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/images") {
    const config = await readJson("config");
    const image = await getCachedImage(url.searchParams.get("url"), config.imageCache);
    response.writeHead(200, {
      "content-type": image.contentType,
      "cache-control": "public, max-age=86400",
      "x-image-source": image.source
    });
    response.end(image.body);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/listings") {
    const state = await getState({ readonlyListings: true });
    const listings = buildListings(state, url.searchParams.get("q"), {
      minPrice: url.searchParams.get("min_price"),
      maxPrice: url.searchParams.get("max_price"),
      maxAgeHours: url.searchParams.get("max_age_hours"),
      location: url.searchParams.get("location"),
      includeFiltered: url.searchParams.get("include_filtered") === "true"
    });
    sendJson(response, 200, listings);
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/listings/")) {
    if (url.pathname.endsWith("/price-history")) {
      const id = Number(url.pathname.split("/")[3]);
      sendJson(response, 200, getPriceHistory(id));
      return;
    }
    const id = Number(url.pathname.split("/").pop());
    const state = await getState({ readonlyListings: true });
    const listing = buildListings(state, "", { includeFiltered: true }).find((item) => item.id === id);
    if (!listing) {
      sendJson(response, 404, { error: "Listing not found" });
      return;
    }
    sendJson(response, 200, listing);
    return;
  }

  if (request.method === "POST" && url.pathname.match(/^\/api\/listings\/\d+\/refresh-details$/)) {
    const id = Number(url.pathname.split("/")[3]);
    const listings = await readListingSnapshot();
    const index = listings.findIndex((item) => Number(item.id) === id);
    if (index < 0) {
      sendJson(response, 404, { error: "Listing not found" });
      return;
    }

    const refreshed = await refreshCarousellListingDetails(listings[index]);
    listings[index] = {
      ...listings[index],
      ...refreshed
    };
    upsertListing(listings[index]);

    const state = await getState({ readonlyListings: true });
    const listing = buildListings(state, "", { includeFiltered: true }).find((item) => item.id === id);
    sendJson(response, 200, listing);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/deals") {
    const state = await getState({ readonlyListings: true });
    const deals = buildListings(state)
      .filter((listing) => !listing.classification.is_filtered)
      .filter((listing) => listing.score.is_deal);
    sendJson(response, 200, deals);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/search") {
    const body = await readBody(request);
    validateInputLengths(body);
    const query = String(body.query || "").trim();
    const parsedQuery = parseSearchQuery(query, { intent: body.intent });
    const mode = body.mode === "more" ? "more" : body.mode === "local" ? "local" : "web";
    if (!query || !parsedQuery.search_text) {
      sendJson(response, 400, { error: "query is required" });
      return;
    }

    await recordSearch(query, mode);
    const webSearch = mode !== "local" ? await searchAndStoreWebResults(parsedQuery.search_text, mode, { alert: true, sourceQuery: query }) : null;

    const state = await getState({ readonlyListings: true });
    sendJson(response, 200, {
      query,
      mode,
      source: webSearch?.source || "local",
      source_url: webSearch?.url || null,
      added: webSearch?.added || 0,
      updated: webSearch?.updated || 0,
      hydration_job: webSearch?.job || null,
      warning: webSearch?.warning || null,
      parsed_query: parsedQuery,
      status: webSearch?.status ?? null,
      ok: webSearch?.ok ?? null,
      result_count: webSearch?.result_count ?? null,
      result_count_valid: webSearch?.result_count_valid ?? false,
      parser: webSearch?.parser ?? null,
      anchors_found: webSearch?.anchors_found ?? null,
      next_data_found: webSearch?.next_data_found ?? null,
      challenge_detected: webSearch?.challenge_detected ?? false,
      consent_page_detected: webSearch?.consent_page_detected ?? false,
      diagnostic: webSearch?.diagnostic ?? null,
      scrape_result: webSearch?.scrape_result ?? null,
      scrape_results: webSearch?.scrape_results || [],
      results: buildListings(state, query, {
        minPrice: body.min_price ?? 1,
        maxPrice: body.max_price,
        maxAgeHours: body.max_age_hours,
        location: body.location,
        intent: parsedQuery.intent,
        includeFiltered: Boolean(body.include_filtered)
      }),
      history: await readJson("searches")
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/search/history") {
    sendJson(response, 200, await readJson("searches"));
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/search/jobs/")) {
    const id = url.pathname.split("/").pop();
    sendJson(response, searchJobs.has(id) ? 200 : 404, searchJobs.get(id) || { error: "Search job not found" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/activity") {
    sendJson(response, 200, getActivity(80));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/alerts") {
    sendJson(response, 200, {
      unread: getAlerts({ unreadOnly: true, limit: 200 }).length,
      alerts: getAlerts({ limit: 80 })
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/alerts/mark-read") {
    sendJson(response, 200, markAlertsRead());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/filters/blacklist") {
    sendJson(response, 200, await readJson("filters"));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/filters/blacklist") {
    const body = await readBody(request);
    validateInputLengths(body);
    const filters = await readJson("filters");
    const nextId = Math.max(0, ...filters.map((filter) => filter.id)) + 1;
    const next = {
      id: nextId,
      type: body.type || "blacklist",
      phrase: String(body.phrase || "").trim(),
      reason: String(body.reason || "User preference").trim()
    };
    if (!next.phrase) {
      sendJson(response, 400, { error: "phrase is required" });
      return;
    }
    filters.push(next);
    await writeJson("filters", filters);
    sendJson(response, 201, next);
    return;
  }

  if (request.method === "DELETE" && url.pathname.startsWith("/api/filters/blacklist/")) {
    const id = Number(url.pathname.split("/").pop());
    const filters = await readJson("filters");
    const next = filters.filter((filter) => filter.id !== id);
    await writeJson("filters", next);
    sendJson(response, 200, { removed: filters.length - next.length });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/sellers/blacklist") {
    sendJson(response, 200, await readJson("sellers"));
    return;
  }

  if (request.method === "GET" && url.pathname.match(/^\/api\/sellers\/[^/]+\/reputation$/)) {
    const sellerId = decodeURIComponent(url.pathname.split("/")[3]);
    const state = await getState({ readonlyListings: true });
    sendJson(response, 200, sellerReputation(sellerId, state.trainingModel));
    return;
  }

  if (request.method === "POST" && url.pathname.startsWith("/api/sellers/blacklist/")) {
    const sellerId = decodeURIComponent(url.pathname.split("/").pop());
    const body = await readBody(request);
    validateInputLengths(body);
    const sellers = await readJson("sellers");
    if (!sellers.some((seller) => seller.seller_id === sellerId)) {
      sellers.push({
        seller_id: sellerId,
        seller_name: body.seller_name || sellerId,
        reason: body.reason || "User preference",
        blocked_at: new Date().toISOString()
      });
      await writeJson("sellers", sellers);
    }
    sendJson(response, 201, { seller_id: sellerId });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/feedback/label") {
    const body = await readBody(request);
    const listingId = Number(body.listing_id);
    const rating = String(body.rating || "");
    if (!listingId || !["good", "skip", "bought", "spam", "not_spam", "bad_pricer", "bad_deal", "unmarked"].includes(rating)) {
      sendJson(response, 400, { error: "listing_id and valid rating are required" });
      return;
    }
    sendJson(response, 200, await saveListingLabel(listingId, rating, body));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/feedback/labels") {
    sendJson(response, 200, await readJson("labels"));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/training/model") {
    sendJson(response, 200, await readJson("trainingModel"));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/training/retrain") {
    sendJson(response, 200, await retrainPreferenceModel());
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/msrp/lookup") {
    const body = await readBody(request);
    const title = String(body.title || "listing");
    const price = Number(body.price || 0);
    const estimate = await lookupMsrpFromGoogle(title).catch((error) => ({
      msrp: 0,
      source: "Google search unavailable",
      evidence: error.message,
      currency: "SGD"
    }));
    sendJson(response, 200, {
      title,
      msrp: estimate.msrp,
      discount_percent: estimate.msrp ? Math.round(((estimate.msrp - price) / estimate.msrp) * 100) : 0,
      source: estimate.source,
      evidence: estimate.evidence,
      currency: estimate.currency
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/watchlist") {
    sendJson(response, 200, await getWatchedSearches());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/training/benchmark") {
    const state = await getState({ readonlyListings: true });
    sendJson(response, 200, buildSearchAccuracyBenchmark(state.listings, state.labels));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/price-targets") {
    sendJson(response, 200, listPriceTargets(await readJson("config")));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/price-targets") {
    const body = await readBody(request);
    const target = await upsertPriceTarget(body);
    if (body.watch !== false) {
      upsertWatchedSearch({
        query: target.query,
        price_ceiling: target.target_price,
        category: "price target",
        kind: "query",
        active: target.active
      });
    }
    sendJson(response, 201, target);
    return;
  }

  if (request.method === "PATCH" && url.pathname.startsWith("/api/price-targets/")) {
    const id = url.pathname.split("/").pop();
    sendJson(response, 200, await upsertPriceTarget({ ...(await readBody(request)), id }));
    return;
  }

  if (request.method === "DELETE" && url.pathname.startsWith("/api/price-targets/")) {
    const id = url.pathname.split("/").pop();
    const config = await readJson("config");
    const targets = listPriceTargets(config);
    const next = targets.filter((target) => String(target.id) !== String(id));
    await writeJson("config", { ...config, priceTargets: next });
    sendJson(response, 200, { removed: targets.length - next.length });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/watchlist") {
    const body = await readBody(request);
    const preset = await categoryPreset(body.query || body.category);
    sendJson(response, 201, upsertWatchedSearch(preset ? { ...body, query: preset.label, category: "category monitor", kind: "category", terms: preset.terms } : body));
    return;
  }

  if (request.method === "PATCH" && url.pathname.startsWith("/api/watchlist/")) {
    const id = Number(url.pathname.split("/").pop());
    const existing = getWatchedSearch(id);
    if (!existing) {
      sendJson(response, 404, { error: "Watched search not found" });
      return;
    }
    sendJson(response, 200, upsertWatchedSearch({ ...existing, ...(await readBody(request)), id }));
    return;
  }

  if (request.method === "DELETE" && url.pathname.startsWith("/api/watchlist/")) {
    const id = Number(url.pathname.split("/").pop());
    sendJson(response, 200, { removed: deleteWatchedSearch(id) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/scheduler") {
    sendJson(response, 200, scheduler.status(await readJson("config")));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/scheduler") {
    sendJson(response, 200, await scheduler.configure(await readBody(request)));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/scheduler/run") {
    sendJson(response, 200, await scheduler.runNow());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/config") {
    const config = await readJson("config");
    sendJson(response, 200, {
      ...config,
      telegram: maskTelegramConfig(config.telegram),
      digestEmail: maskDigestEmailConfig(config.digestEmail)
    });
    return;
  }

  if (request.method === "PATCH" && url.pathname === "/api/config/category-presets") {
    const body = await readBody(request);
    const config = await readJson("config");
    const name = String(body.name || "Computers & Tech").trim();
    const terms = normalizeTermList(body.terms);
    if (!name || terms.length === 0) {
      sendJson(response, 400, { error: "Preset name and at least one term are required" });
      return;
    }
    const next = { ...config, categoryPresets: { ...config.categoryPresets, [name]: terms } };
    await writeJson("config", next);
    sendJson(response, 200, next.categoryPresets);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/config/telegram") {
    sendJson(response, 200, await updateTelegramConfig(await readBody(request)));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/config/digest-email") {
    sendJson(response, 200, await updateDigestEmailConfig(await readBody(request)));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/digest/test") {
    sendJson(response, 200, await sendDigestTestMessage());
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/telegram/test") {
    const result = await sendTelegramTestMessage();
    sendJson(response, 200, result);
    return;
  }

  if (request.method === "DELETE" && url.pathname.startsWith("/api/sellers/blacklist/")) {
    const sellerId = decodeURIComponent(url.pathname.split("/").pop());
    const sellers = await readJson("sellers");
    const next = sellers.filter((seller) => seller.seller_id !== sellerId);
    await writeJson("sellers", next);
    sendJson(response, 200, { removed: sellers.length - next.length });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/filters/stats") {
    const state = await getState({ readonlyListings: true });
    const classifications = state.listings.map((listing) => classifyListing(listing, state.filters, state.sellers, state.config));
    sendJson(response, 200, {
      total_listings: state.listings.length,
      filtered: classifications.filter((item) => item.is_filtered).length,
      bad_pricers: classifications.filter((item) => item.post_type === "BAD_PRICER").length,
      spam_blocked: classifications.filter((item) => item.post_type === "SPAM").length,
      sellers_blocked: classifications.filter((item) => item.post_type === "SELLER_BLOCKED").length,
      phrase_rules: state.filters.length
    });
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

async function systemHealthSnapshot() {
  const state = await getState({ readonlyListings: true });
  const db = getDatabase();
  const alerts = getAlerts({ limit: 300 });
  const watches = await getWatchedSearches();
  const activity = getActivity(60);
  const schedulerStatus = scheduler.status(state.config);
  let database = { mode: db ? "sqlite" : "json", ok: true, error: "" };
  if (db) {
    try {
      db.prepare("PRAGMA database_list").all();
    } catch (error) {
      database = { ...database, ok: false, error: error.message };
    }
  }

  return {
    ok: database.ok,
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.round(process.uptime()),
    database,
    scheduler: schedulerStatus,
    telegram: {
      enabled: Boolean(state.config.telegram?.enabled),
      configured: Boolean(state.config.telegram?.botToken && state.config.telegram?.chatId),
      status: state.config.telegram?.status || "missing",
      verified_at: state.config.telegram?.verifiedAt || null,
      last_error: state.config.telegram?.lastError || ""
    },
    counts: {
      listings: state.listings.length,
      deals: buildListings(state, "", { includeFiltered: false }).filter((listing) => listing.score?.is_deal).length,
      watches: watches.length,
      active_watches: watches.filter((watch) => watch.active).length,
      price_targets: listPriceTargets(state.config).length,
      unread_alerts: alerts.filter((alert) => !alert.read_at).length,
      queued_alerts: alerts.filter(isQueuedTelegramAlert).length,
      failed_alerts: alerts.filter((alert) => alert.error).length
    },
    recent_issues: activity
      .filter((item) => /error|failed|readonly|limit|challenge/i.test(`${item.type || ""} ${item.title || ""} ${item.detail || ""}`))
      .slice(0, 6)
  };
}

async function searchDiagnosticsSnapshot() {
  const state = await getState({ readonlyListings: true });
  const activity = getActivity(120);
  const watches = await getWatchedSearches();
  const scrapeEvents = activity.filter((item) => /search|scrape|hydrate|scheduler|price_drop|notification/i.test(`${item.type || ""} ${item.title || ""}`));
  const lastSearch = state.searches?.[0] || null;
  return {
    last_search: lastSearch,
    recent_searches: (state.searches || []).slice(0, 8),
    hydration_jobs: [...searchJobs.values()].slice(-8).reverse(),
    scheduler: scheduler.status(state.config),
    watches: watches.map((watch) => ({
      id: watch.id,
      query: watch.query,
      active: watch.active,
      kind: watch.kind || "query",
      terms: watchTerms(watch, state.config),
      last_run_at: watch.last_run_at || null,
      last_result_count: watch.last_result_count ?? null,
      muted_until: watch.muted_until || null
    })),
    recent_events: scrapeEvents.slice(0, 12),
    recent_errors: activity
      .filter((item) => /error|failed|challenge|limit|zero_results|low_results/i.test(`${item.type || ""} ${item.title || ""} ${item.detail || ""}`))
      .slice(0, 8)
  };
}

function buildListings(state, query = "", options = {}) {
  const parsedQuery = parseSearchQuery(query, { intent: options.intent });
  const hasQueryRules = Boolean(parsedQuery.tokens.length || parsedQuery.exclusions.length || parsedQuery.category || parsedQuery.intent !== "any");
  const effectiveQuery = [parsedQuery.raw || parsedQuery.search_text, options.intent && options.intent !== "any" && !/\b(?:type|intent):/i.test(parsedQuery.raw) ? `type:${options.intent}` : ""].filter(Boolean).join(" ");
  const minPrice = options.minPrice === null || options.minPrice === undefined || options.minPrice === "" ? null : Number(options.minPrice);
  const maxPrice = options.maxPrice === null || options.maxPrice === undefined || options.maxPrice === "" ? null : Number(options.maxPrice);
  const maxAgeHours = options.maxAgeHours === null || options.maxAgeHours === undefined || options.maxAgeHours === "" ? null : Number(options.maxAgeHours);
  const locationNeedle = String(options.location || "").trim().toLowerCase();
  const labelsByListing = new Map((state.labels || []).map((label) => [Number(label.listing_id), label]));
  const priceHistories = getPriceHistories((state.listings || []).map((listing) => listing.id));
  const groupedListings = applyScopedDuplicateInfo(state.listings || [], { overrides: getDuplicateOverrides() });
  const valuations = buildValuationIndex(groupedListings, {
    resaleCosts: state.config?.valuation?.resaleCosts ?? 10,
    minProfit: state.config?.valuation?.minProfit ?? 30,
    minReturn: state.config?.valuation?.minReturn ?? 0.15,
    priceFeedback: state.trainingModel?.price_feedback || {}
  });
  const valuationEnabled = state.config?.valuation?.mode !== "shadow";
  const duplicateGroups = new Map(groupedListings.map((item) => [Number(item.id), item]));
  return groupedListings
    .map((listing) => ({ listing, queryMatch: hasQueryRules ? analyzeQueryMatch(listing, effectiveQuery) : null }))
    .filter(({ queryMatch }) => !hasQueryRules || queryMatch.score >= 22)
    .map(({ listing, queryMatch }) => {
      const baseListing = {
        ...listing,
        location: resolveListingLocation(listing),
        market_median: null
      };
      const relevance = analyzeListingRelevance(baseListing, effectiveQuery);
      const normalizedListing = {
        ...baseListing,
        relevance_analysis: relevance,
        relevance_score: relevance.score,
        relevance_flags: relevance.flags
      };
      const explicitLabel = labelsByListing.get(Number(listing.id));
      const prediction = predictPreference(normalizedListing, state.trainingModel);
      const classification = applyTrainingOverrides(classifyListing(normalizedListing, state.filters, state.sellers, state.config), explicitLabel, prediction, state.trainingModel);
      const valuation = valuations.forListing(normalizedListing);
      const duplicateInfo = duplicateGroups.get(Number(normalizedListing.id)) || singleDuplicateInfo(normalizedListing);
      normalizedListing.duplicate_group_id = duplicateInfo.duplicate_group_id;
      normalizedListing.duplicate_count = duplicateInfo.duplicate_count;
      normalizedListing.duplicate_role = duplicateInfo.duplicate_role;
      const marketMedian = valuation.supported ? valuation.asking_price_estimate : 0;
      const currentPrice = Number(normalizedListing.current_price || 0);
      const listingRisk = scoreListingRisk(normalizedListing, {
        market: { median: marketMedian, priceRatio: marketMedian && currentPrice ? currentPrice / marketMedian : null,
          priceDeltaPercent: marketMedian && currentPrice ? ((currentPrice - marketMedian) / marketMedian) * 100 : null },
        duplicate: { count: duplicateInfo.duplicate_count, role: duplicateInfo.duplicate_role }, filters: state.filters
      });
      if (classification.is_filtered) {
        valuation.risk_flags.push("classification_filtered");
        valuation.buying_eligible = false;
        valuation.resale.eligible = false;
      }
      if (listingRisk.riskLevel === "high") {
        valuation.risk_flags.push("high_listing_risk");
        valuation.buying_eligible = false;
        valuation.resale.eligible = false;
      }
      normalizedListing.market_median = valuation.supported ? valuation.asking_price_estimate : null;
      const delta = valuation.asking_price_estimate && Number(normalizedListing.current_price)
        ? Math.round(((Number(normalizedListing.current_price) - valuation.asking_price_estimate) / valuation.asking_price_estimate) * 100) : null;
      const marketInsight = { ...valuation, rating: !valuation.supported ? "unknown" : delta <= -20 ? "great" : delta >= 35 ? "overpriced" : "fair",
        median_price: valuation.supported ? valuation.asking_price_estimate : null, sample_size: valuation.comparable_count, price_delta_percent: delta,
        risk_level: listingRisk.riskLevel, risk_reasons: listingRisk.riskReasons };
      normalizedListing.market_insight = marketInsight;
      const score = classification.is_filtered ? null : scoreDeal({ ...normalizedListing, training: prediction }, state.config);
      if (score) {
        score.training_preference = prediction.preference_score;
        score.market_adjustment = 0;
        score.risk_level = listingRisk.riskLevel;
        score.risk_reasons = listingRisk.riskReasons;
        score.valuation = valuation;
        score.buying_eligible = valuation.buying_eligible;
        score.is_deal = !classification.is_filtered && listingRisk.riskLevel !== "high" && valuation.risk_flags.length === 0 &&
          Boolean(score.is_deal) &&
          !String(score.risk_flags || []).includes("duplicate_repost") &&
          (valuationEnabled ? valuation.buying_eligible : true);
        score.explanation = buildScoreExplanation(score, classification, prediction, marketInsight);
      }
      return {
        ...normalizedListing,
        image_urls: proxiedListingImages(normalizedListing),
        original_image_urls: Array.isArray(normalizedListing.image_urls) ? normalizedListing.image_urls : [],
        market_insight: normalizedListing.market_insight,
        duplicate_group_id: duplicateInfo.duplicate_group_id,
        duplicate_count: duplicateInfo.duplicate_count,
        duplicate_role: duplicateInfo.duplicate_role,
        classification,
        training: prediction,
        seller_reputation: sellerReputation(normalizedListing.seller_id, state.trainingModel),
        price_history: priceHistories.get(Number(normalizedListing.id)) || [],
        search_relevance: queryMatch,
        relevance_analysis: relevance,
        score
      };
    })
    .filter((listing) => {
      if (!options.includeFiltered && listing.classification.is_filtered) return false;
      if (minPrice !== null && Number(listing.current_price || 0) < minPrice) return false;
      if (maxPrice !== null && Number(listing.current_price || 0) > maxPrice) return false;
      if (maxAgeHours !== null && getListingAgeHours(listing) > maxAgeHours) return false;
      if (locationNeedle && !String(listing.location || "").toLowerCase().includes(locationNeedle)) return false;
      return true;
    })
    .sort((a, b) => hasQueryRules
      ? Number(b.search_relevance?.score || 0) - Number(a.search_relevance?.score || 0) || Number(b.score?.deal_score || 0) - Number(a.score?.deal_score || 0)
      : 0);
}

function buildScoreExplanation(score, classification, prediction, marketInsight) {
  const components = {
    price: Number(score.price_score || 0),
    seller: Number(score.seller_score || 0),
    age: Number(score.age_score || 0),
    preference: Number(score.training_preference ?? score.preference_score ?? 0),
    detail: Number(score.detail_score || 0),
    penalty: Number(score.penalty || 0),
    market: Number(score.market_adjustment || 0),
    condition: Number(score.condition_score ?? 0),
    image: Number(score.image_score ?? 0),
    economics: Number(score.economics_score ?? 0),
    confidence: Number(score.confidence_score ?? 0),
    market_confidence: Number(score.market_confidence_score ?? 0)
  };
  const riskFlags = [...new Set([...(score.risk_flags || []), ...(marketInsight.risk_reasons || [])])];
  const reasons = [
    ...(score.reasons || []).slice(0, 4),
    ...(classification.reasons || []),
    ...(prediction.reasons || []),
    marketInsight.rating !== "unknown" ? `Market comps: ${marketInsight.rating.replaceAll("_", " ")}` : ""
  ].filter(Boolean);
  return {
    summary: explanationSummary(score, marketInsight),
    price_vs_median: score.price_vs_median ?? marketInsight.price_delta_percent,
    components,
    breakdown: score.breakdown || null,
    classification_reasons: classification.reasons || [],
    training_reasons: prediction.reasons || [],
    valuation_reasons: score.reasons || [],
    risk_flags: riskFlags,
    market_reference: {
      median: score.market_reference_median ?? marketInsight.median_price ?? null,
      source: score.market_reference_source || marketInsight.comparable_tier || "none",
      tier: score.market_evidence_tier || marketInsight.comparable_tier || "none",
      confidence: Number(score.market_confidence_score ?? marketInsight.confidence_score ?? 0)
    },
    reasons: [...new Set(reasons)].slice(0, 8),
    estimated_negotiation_price: score.estimated_negotiation_price || null
  };
}

function explanationSummary(score, marketInsight) {
  const parts = [`price ${score.price_score}/100`, `seller ${score.seller_score}/100`, `age ${score.age_score}/100`];
  if (score.economics_score !== undefined) parts.push(`economics ${score.economics_score}/100`);
  if (score.confidence_score !== undefined) parts.push(`confidence ${score.confidence_score}/100`);
  if (Number(score.market_adjustment || 0) !== 0) parts.push(`market ${score.market_adjustment > 0 ? "+" : ""}${score.market_adjustment}`);
  if (marketInsight.rating !== "unknown") parts.push(`${marketInsight.rating.replaceAll("_", " ")} vs ${marketInsight.sample_size} comps`);
  else if (Number(marketInsight.comparable_count || 0) > 0) parts.push(`low-confidence market (${marketInsight.comparable_count} comps)`);
  else parts.push("no reliable market reference");
  return parts.join(", ");
}

function buildMarketInsights(listings = []) {
  const buckets = new Map();
  for (const listing of listings) {
    const price = Number(listing.current_price || 0);
    if (price <= 1 || price > 100000) continue;
    const keys = marketKeys(listing);
    for (const key of keys) {
      if (!buckets.has(key)) buckets.set(key, { prices: [], categories: new Set() });
      const bucket = buckets.get(key);
      bucket.prices.push(price);
      bucket.categories.add(keys[0]);
    }
  }
  const bucketPrices = new Map([...buckets].map(([key, bucket]) => [key, uniquePrices(bucket.prices)]));
  const summaries = new Map();
  const insights = new Map();
  for (const listing of listings) {
    const price = Number(listing.current_price || 0);
    const keys = marketKeys(listing);
    const titleBucket = buckets.get(keys[2]);
    const crossCategory = titleBucket && (titleBucket.categories.size > 1 || !titleBucket.categories.has(keys[0]));
    // The category already contains its narrower title buckets. Only a
    // cross-category prefix can add prices; reuse each resulting median.
    const summaryKey = JSON.stringify([keys[0], crossCategory ? keys[2] : null]);
    if (!summaries.has(summaryKey)) {
      const prices = crossCategory
        ? uniquePrices([...(bucketPrices.get(keys[0]) || []), ...bucketPrices.get(keys[2])])
        : bucketPrices.get(keys[0]) || [];
      summaries.set(summaryKey, { median: medianPrice(prices), sampleSize: prices.length });
    }
    const { median, sampleSize } = summaries.get(summaryKey);
    if (!median || sampleSize < 3 || price <= 1) {
      insights.set(Number(listing.id), unknownMarketInsight());
      continue;
    }
    const delta = Math.round(((price - median) / median) * 100);
    let rating = "fair";
    if (delta <= -55) rating = "suspicious_low";
    else if (delta <= -20) rating = "great";
    else if (delta >= 35) rating = "overpriced";
    insights.set(Number(listing.id), {
      rating,
      median_price: median,
      sample_size: sampleSize,
      price_delta_percent: delta
    });
  }
  return insights;
}

function buildDuplicateGroups(listings = []) {
  const buckets = new Map();
  for (const listing of listings) {
    for (const key of duplicateKeys(listing)) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(listing);
    }
  }
  const groups = new Map();
  let groupIndex = 1;
  for (const items of buckets.values()) {
    const unique = dedupeListings(items).sort((a, b) => getListingAgeHours(a) - getListingAgeHours(b));
    if (unique.length < 2) continue;
    const groupId = `dup-${groupIndex}`;
    groupIndex += 1;
    unique.forEach((listing, index) => {
      const current = groups.get(Number(listing.id));
      if (current && current.duplicate_count >= unique.length) return;
      groups.set(Number(listing.id), {
        duplicate_group_id: groupId,
        duplicate_count: unique.length,
        duplicate_role: index === 0 ? "primary" : "secondary"
      });
    });
  }
  for (const listing of listings) {
    if (!groups.has(Number(listing.id))) groups.set(Number(listing.id), singleDuplicateInfo(listing));
  }
  return groups;
}

function marketKeys(listing) {
  const category = normalizeText(listing.category || "electronics");
  const tokens = titleTokens(listing.title).slice(0, 4);
  const keys = [category];
  if (tokens.length >= 2) keys.push(`${category}:${tokens.slice(0, 2).join("-")}`);
  if (tokens.length >= 3) keys.push(tokens.slice(0, 3).join("-"));
  return keys;
}

function duplicateKeys(listing) {
  const title = titleTokens(listing.title).slice(0, 5).join("-");
  const seller = normalizeText(listing.seller_id || listing.seller_name || "");
  const priceBand = Math.round(Number(listing.current_price || 0) / 25) * 25;
  const keys = [];
  if (listing.carousell_id) keys.push(`id:${listing.carousell_id}`);
  if (title && seller) keys.push(`seller:${seller}:${title}:${priceBand}`);
  for (const image of (listing.image_urls || []).filter((url) => !isBadImageUrl(url)).slice(0, 2)) {
    if (image) keys.push(`img:${normalizeText(image).slice(-80)}`);
  }
  return keys;
}

function titleTokens(title) {
  return normalizeText(title)
    .split(" ")
    .filter((token) => token.length > 1 && !["with", "and", "for", "the", "only", "brand", "new"].includes(token));
}

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeTermList(value) {
  if (Array.isArray(value)) return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
  return [...new Set(String(value || "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}

function uniquePrices(prices) {
  return [...new Set(prices.map((price) => Number(price || 0)).filter((price) => price > 1 && price < 100000))];
}

function medianPrice(prices) {
  if (!prices.length) return 0;
  const sorted = [...prices].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function unknownMarketInsight() {
  return { rating: "unknown", median_price: null, sample_size: 0, price_delta_percent: null };
}

function singleDuplicateInfo(listing) {
  return { duplicate_group_id: `single-${listing.id}`, duplicate_count: 1, duplicate_role: "primary" };
}

function proxiedListingImages(listing) {
  return (Array.isArray(listing.image_urls) ? listing.image_urls : [])
    .filter(Boolean)
    .filter((url) => !isBadImageUrl(url))
    .map((url) => proxiedImageUrl(url));
}

function resolveListingLocation(listing) {
  const existing = String(listing.location || "").trim();
  if (existing && !/^carousell sg$/i.test(existing)) return existing;
  return extractLocation("", "", listing.description || "");
}

function getListingAgeHours(listing) {
  if (listing.listed_age_minutes !== null && listing.listed_age_minutes !== undefined) {
    return Number(listing.listed_age_minutes) / 60;
  }
  if (listing.listed_at) {
    return Math.max(0, (Date.now() - new Date(listing.listed_at).getTime()) / 3600000);
  }
  if (listing.days_listed !== null && listing.days_listed !== undefined) {
    return Number(listing.days_listed) * 24;
  }
  return 0;
}

async function retrainPreferenceModel() {
  const [listings, labels] = await Promise.all([readListingSnapshot(), readJson("labels")]);
  const model = trainModel(listings, labels);
  await writeJson("trainingModel", model);
  return model;
}

async function updateDigestEmailConfig(input) {
  const config = await readJson("config");
  const current = config.digestEmail || {};
  const passwordInput = input.gmailAppPassword ?? input.gmail_app_password;
  const next = {
    ...config,
    digestEmail: {
      ...current,
      enabled: input.enabled === undefined ? current.enabled ?? false : Boolean(input.enabled),
      gmailUser: String(input.gmailUser ?? input.gmail_user ?? current.gmailUser ?? "").trim(),
      gmailAppPassword: String(passwordInput ?? "").trim() || current.gmailAppPassword || "",
      emailTo: String(input.emailTo ?? input.email_to ?? current.emailTo ?? "").trim(),
      sendTime: normalizeDigestTime(input.sendTime ?? input.send_time ?? current.sendTime)
    }
  };
  await writeJson("config", next);
  dailyDigest.start();
  return maskDigestEmailConfig(next.digestEmail);
}

async function sendDigestTestMessage() {
  const config = await readJson("config");
  const digestConfig = getDigestEmailConfig(process.env, config.digestEmail);
  if (!digestConfig.configured) {
    return { ok: false, skipped: true, reason: `Digest email is not configured. Missing: ${digestConfig.missing.join(", ")}` };
  }
  const result = await sendDigestTestEmail({ config: digestConfig }).then((payload) => ({ ok: true, payload })).catch((error) => ({ ok: false, error: error.message }));
  return result;
}

function normalizeDigestTime(value) {
  const text = String(value || "08:00").trim();
  const match = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "08:00";
}

async function recordSearch(query, mode) {
  const timestamp = new Date().toISOString();
  const searches = await readJson("searches");
  searches.unshift({
    id: Date.now(),
    query,
    mode,
    timestamp
  });
  await writeJson("searches", searches.slice(0, 50));
  addActivity({ type: "search", title: `Search: ${query}`, detail: mode, timestamp });
}

async function searchAndStoreWebResults(query, mode, options = {}) {
  try {
    const sourceQuery = String(options.sourceQuery || query || "").trim();
    const webSearch = await searchCarousell(query, { limit: "all", anchorLimit: mode === "more" ? 500 : 240, hydrateDetails: false });
    const listings = await readListingSnapshot();
    const existing = new Map(listings.map((listing, index) => [listing.carousell_id, { listing, index }]));
    const additions = [];
    const hydrationCandidates = [];
    const priceDrops = [];
    let updated = 0;
    let nextId = Math.max(0, ...listings.map((item) => item.id || 0)) + 1;

    for (const listing of webSearch.results) {
      const match = existing.get(listing.carousell_id);
      if (match) {
        const oldPrice = Number(match.listing.current_price || 0);
        listings[match.index] = mergeListingDetails(match.listing, listing);
        const newPrice = Number(listings[match.index].current_price || 0);
        if (oldPrice > 0 && newPrice > 0 && newPrice < oldPrice) {
          priceDrops.push({ listing: listings[match.index], oldPrice, newPrice });
        }
        hydrationCandidates.push({ listing: listings[match.index], isNew: false });
        updated += 1;
        continue;
      }
      const added = {
        id: nextId,
        ...listing
      };
      additions.push(added);
      hydrationCandidates.push({ listing: added, isNew: true });
      nextId += 1;
    }

    if (additions.length > 0) {
      listings.push(...additions);
    }

    if (additions.length > 0 || updated > 0) {
      bulkUpsertListings(listings);
    }

    let job = null;
    if (options.awaitHydration) {
      job = await hydrateCandidatesNow(hydrationCandidates, { query: sourceQuery, mode, options, initialPriceDrops: priceDrops });
    } else {
      await handleSearchAlerts({ additions: [], priceDrops, query: sourceQuery, options });
      job = startHydrationJob(hydrationCandidates, { query: sourceQuery, mode, options });
    }

    return attachScrapeMetadataToSearchSummary({
      source: "carousell-web",
      url: webSearch.url,
      added: additions.length,
      updated,
      price_drops: priceDrops.length,
      job,
      scrape_results: Array.isArray(webSearch.scrape_results) ? webSearch.scrape_results : []
    }, webSearch, { query: sourceQuery });
  } catch (error) {
    error.message = `Web search failed: ${error.message}`;
    throw error;
  }
}

async function runWatchedSearch(watch) {
  const config = await readJson("config");
  const terms = watchTerms(watch, config);
  const seen = new Set();
  const results = [];
  for (const term of terms) {
    const result = await searchAndStoreWebResults(term, "web", { watch, alert: true, categoryQuery: watch.query, awaitHydration: true });
    results.push(result);
    for (const listing of await readListingSnapshot()) {
      if (seen.has(listing.carousell_id)) continue;
      seen.add(listing.carousell_id);
    }
  }
  updateWatchedSearchRun(watch.id);
  const diagnostics = aggregateWatchedSearchDiagnostics(results, {
    query: watch.query,
    watch_id: watch.id,
    terms
  });
  return {
    watch_id: watch.id,
    query: watch.query,
    terms,
    source: "carousell-web",
    added: results.reduce((total, item) => total + Number(item.added || 0), 0),
    updated: results.reduce((total, item) => total + Number(item.updated || 0), 0),
    price_drops: results.reduce((total, item) => total + Number(item.price_drops || 0), 0),
    ...diagnostics,
    scrape_results: diagnostics.scrape_results,
    jobs: results.map((item) => item.job).filter(Boolean)
  };
}

function startHydrationJob(candidates, context = {}) {
  const items = prioritizeHydration(candidates.map((item) => ({ ...item.listing, __hydrate_is_new: Boolean(item.isNew) })));
  if (items.length === 0) return null;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const job = {
    id,
    query: context.query || "",
    mode: context.mode || "web",
    status: "queued",
    total: items.length,
    completed: 0,
    failed: 0,
    started_at: new Date().toISOString(),
    finished_at: null,
    error: "",
    listing_ids: items.map((listing) => listing.id)
  };
  searchJobs.set(id, job);
  addActivity({ type: "hydrate_start", title: `Hydrating ${items.length} listings`, detail: context.query || "search details", timestamp: job.started_at });
  runHydrationJob(job, items, context).catch((error) => {
    job.status = "error";
    job.error = error.message;
    job.finished_at = new Date().toISOString();
    addActivity({ type: "scrape_error", title: "Hydration failed", detail: error.message });
  });
  return { id: job.id, status: job.status, total: job.total, completed: job.completed };
}

async function hydrateCandidatesNow(candidates, context = {}) {
  const items = prioritizeHydration(candidates.map((item) => ({ ...item.listing, __hydrate_is_new: Boolean(item.isNew) })));
  if (items.length === 0) {
    await handleSearchAlerts({ additions: candidates.filter((item) => item.isNew).map((item) => item.listing), priceDrops: [], query: context.query || "", options: context.options || {} });
    return null;
  }
  const job = {
    id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    status: "running",
    total: items.length,
    completed: 0,
    failed: 0
  };
  await runHydrationJob(job, items, context);
  return { id: job.id, status: job.status, total: job.total, completed: job.completed, failed: job.failed };
}

async function runHydrationJob(job, items, context = {}) {
  job.status = "running";
  const hydrated = await hydrateCarousellListings(items, { concurrency: 4, jitterMs: 500 });
  const byId = new Map(hydrated.map((listing) => [Number(listing.id), listing]));
  const listings = await readListingSnapshot();
  const additions = [];
  const priceDrops = [...(context.initialPriceDrops || [])];
  let updated = 0;

  for (let index = 0; index < listings.length; index += 1) {
    const hydratedListing = byId.get(Number(listings[index].id));
    if (!hydratedListing) continue;
    const oldPrice = Number(listings[index].current_price || 0);
    listings[index] = mergeListingDetails(listings[index], hydratedListing);
    const newPrice = Number(listings[index].current_price || 0);
    if (oldPrice > 0 && newPrice > 0 && newPrice < oldPrice) {
      priceDrops.push({ listing: listings[index], oldPrice, newPrice });
    }
    if (hydratedListing.__hydrate_is_new) additions.push(listings[index]);
    updated += 1;
    job.completed = updated;
  }

  if (updated > 0) bulkUpsertListings(listings);
  await handleSearchAlerts({ additions, priceDrops, query: context.query || "", options: context.options || {} });
  job.status = "complete";
  job.completed = updated;
  job.failed = Math.max(0, job.total - updated);
  job.finished_at = new Date().toISOString();
  addActivity({ type: "hydrate_finish", title: "Hydration finished", detail: `${updated}/${job.total} listings enriched`, timestamp: job.finished_at });
}

function prioritizeHydration(listings) {
  const staleAfterMs = 6 * 60 * 60 * 1000;
  return [...dedupeListings(listings)]
    .map((listing) => ({ listing, priority: hydrationPriority(listing, staleAfterMs) }))
    .filter((item) => item.priority > 0)
    .sort((a, b) => b.priority - a.priority)
    .map((item) => item.listing);
}

function hydrationPriority(listing, staleAfterMs) {
  let priority = 0;
  if (!listing.details_scraped_at) priority += 60;
  if ([0, 1, 8, 88, 888, 8888, 9999, 12345].includes(Number(listing.current_price || 0))) priority += 45;
  if (!listing.description || String(listing.description).length < 50) priority += 25;
  if (!Array.isArray(listing.image_urls) || listing.image_urls.length === 0) priority += 20;
  if (!listing.location || /^carousell sg$/i.test(String(listing.location))) priority += 15;
  if (Number(listing.current_price || 0) > 1) priority += 5;
  if (listing.details_scraped_at && Date.now() - new Date(listing.details_scraped_at).getTime() > staleAfterMs) priority += 20;
  return priority;
}

function dedupeListings(listings) {
  const seen = new Set();
  return listings.filter((listing) => {
    const key = listing.carousell_id || listing.carousell_url || listing.id;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function watchTerms(watch, config = {}) {
  if (Array.isArray(watch.terms) && watch.terms.length > 0) return watch.terms;
  const key = String(watch.query || "").trim().toLowerCase();
  const preset = categoryPresetFromConfig(key, config);
  if (preset) return preset.terms;
  return [watch.query].filter(Boolean);
}

async function handleSearchAlerts({ additions, priceDrops, query, options }) {
  const state = await getState({ readonlyListings: true });
  const threshold = Number(state.config.dealThreshold || 70);
  const watch = options.watch || null;
  const additionIds = new Set(additions.map((item) => Number(item.id)));
  const additionsById = new Map(additions.map((item) => [Number(item.id), item]));
  const fullListings = state.listings.map((item) => additionsById.get(Number(item.id)) || item);
  const knownIds = new Set(fullListings.map((item) => Number(item.id)));
  for (const item of additions) if (!knownIds.has(Number(item.id))) fullListings.push(item);
  const addedBuilt = buildListings({ ...state, listings: fullListings }, query, { includeFiltered: false })
    .filter((item) => additionIds.has(Number(item.id)));
  const targets = listPriceTargets(state.config);

  for (const listing of addedBuilt) {
    const gate = evaluateLearnedAlertGate(listing, state.trainingModel);
    if (!gate.allowed) {
      addActivity({ type: "alert_feedback_suppressed", title: "Learned alert suppression", detail: `${listing.title}: ${gate.reasons.join(", ")}`, listing_id: listing.id, watch_id: watch?.id || null });
      continue;
    }
    for (const target of matchingPriceTargets(listing, targets)) {
      if (getListingAgeHours(listing) > 72) continue;
      await emitAlert(listingAlertPayload(listing, {
        type: "price_target",
        watch_id: watch?.id || null,
        search_query: query,
        alert_key: alertKey({ type: "price_target", listing_id: listing.id, watch_id: `target-${target.id}` }),
        reason: `Price target hit: ${target.query} under ${formatMoney(target.target_price)}`
      }));
    }
    const alertState = evaluateListingAlertGate(listing, state.config, watch);
    if (!alertState.allowed) continue;
    if (Number(listing.score?.deal_score || 0) < threshold) continue;
    if (watch?.price_ceiling && Number(listing.current_price || 0) > Number(watch.price_ceiling)) continue;
    if (getListingAgeHours(listing) > 48) continue;
    await emitAlert(listingAlertPayload(listing, {
      type: watch ? "restock" : "new_deal",
      watch_id: watch?.id || null,
      search_query: query,
      alert_key: alertKey({ type: watch ? "restock" : "new_deal", listing_id: listing.id, watch_id: watch?.id || null }),
      reason: watch ? `New match from ${watch.query}` : `New deal from ${query}`
    }));
  }

  for (const drop of priceDrops) {
    const builtDrop = buildPriceDropListing(state, drop, query);
    if (!builtDrop) continue;
    if (builtDrop.market_insight?.risk_level === "high" || builtDrop.score?.risk_level === "high") continue;
    if (Number(builtDrop.duplicate_count || 1) > 1 && builtDrop.duplicate_role === "secondary") continue;
    const gate = evaluateLearnedAlertGate(builtDrop, state.trainingModel, { allowLowPreference: true });
    if (!gate.allowed) continue;
    for (const target of matchingPriceTargets(builtDrop, targets)) {
      if (Number(drop.newPrice || 0) <= Number(target.target_price || 0)) {
        await emitAlert(listingAlertPayload(builtDrop, {
          type: "price_target",
          message: `${formatMoney(drop.oldPrice)} -> ${formatMoney(drop.newPrice)} hit ${target.query}`,
          watch_id: watch?.id || null,
          search_query: query,
          alert_key: alertKey({ type: "price_target", listing_id: builtDrop.id, watch_id: `target-${target.id}`, price: drop.newPrice }),
          reason: `Price target hit after drop from ${formatMoney(drop.oldPrice)}`
        }));
      }
    }
    await emitAlert(listingAlertPayload(builtDrop, {
      type: "price_drop",
      message: `${formatMoney(drop.oldPrice)} -> ${formatMoney(drop.newPrice)} from ${query}`,
      watch_id: watch?.id || null,
      search_query: query,
      alert_key: alertKey({ type: "price_drop", listing_id: drop.listing.id, watch_id: watch?.id || null, price: drop.newPrice }),
      reason: `Price dropped from ${formatMoney(drop.oldPrice)}`
    }));
  }
}

export function buildPriceDropListing(state, drop, query = "") {
  const changedListings = (state.listings || []).map((item) => Number(item.id) === Number(drop.listing.id)
    ? { ...item, ...drop.listing, current_price: drop.newPrice }
    : item);
  return buildListings({ ...state, listings: changedListings }, query, { includeFiltered: false })
    .find((item) => Number(item.id) === Number(drop.listing.id)) || null;
}

function evaluateListingAlertGate(listing = {}, config = {}, watch = null) {
  const score = listing.score || {};
  const valuation = score.valuation || listing.market_insight || {};
  const riskLevel = listing.market_insight?.risk_level || score.risk_level || "unknown";
  const valuationEnabled = config?.valuation?.mode !== "shadow";
  const eligible = Boolean(valuation.buying_eligible || valuation.resale?.eligible);
  const riskFlags = new Set([...(valuation.risk_flags || []), ...(score.risk_flags || [])]);
  const criticalRisk = ["accessory_or_upgrade_part", "service_or_incompatible_bundle", "invalid_or_placeholder_price", "wtb_or_service_language", "too_far_below_market_verify", "deposit_requested", "duplicate_repost"];
  if (watch?.price_ceiling && Number(listing.current_price || 0) > Number(watch.price_ceiling)) return { allowed: false, reason: "above_watch_ceiling" };
  if (!score.is_deal) return { allowed: false, reason: "not_a_deal" };
  if (listing.classification?.is_filtered) return { allowed: false, reason: "classification_filtered" };
  if (riskLevel === "high") return { allowed: false, reason: "high_risk" };
  if (criticalRisk.some((flag) => riskFlags.has(flag))) return { allowed: false, reason: "critical_risk_flag" };
  if (Number(listing.duplicate_count || 1) > 1 && listing.duplicate_role === "secondary") return { allowed: false, reason: "secondary_duplicate" };
  if (Number(score.confidence_score || 0) < 50 || Number(score.market_confidence_score || 0) < 40) return { allowed: false, reason: "low_confidence" };
  if (valuationEnabled && !eligible) return { allowed: false, reason: "not_value_eligible" };
  return { allowed: true, eligible };
}

function listingAlertPayload(listing, extra = {}) {
  const score = listing.score || {};
  const riskFlags = [...new Set([
    ...(score.valuation?.risk_flags || []),
    ...(listing.market_insight?.risk_level === "high" ? ["high_listing_risk"] : []),
    ...(listing.classification?.is_filtered ? ["classification_filtered"] : []),
    ...(Number(listing.duplicate_count || 1) > 1 && listing.duplicate_role === "secondary" ? ["duplicate_repost"] : [])
  ])];
  return {
    ...extra,
    title: listing.title,
    message: extra.message || `${formatMoney(listing.current_price)} | score ${score.deal_score || "n/a"} | ${listing.location || "location not listed"}`,
    listing_id: listing.id,
    duplicate_group_id: listing.duplicate_group_id || null,
    listing_url: listing.carousell_url,
    price: listing.current_price,
    score: score.deal_score,
    is_deal: Boolean(score.is_deal),
    confidence_score: score.confidence_score ?? null,
    market_confidence_score: score.market_confidence_score ?? listing.market_insight?.confidence_score ?? null,
    economics_score: score.economics_score ?? null,
    buying_eligible: Boolean(score.valuation?.buying_eligible && listing.market_insight?.risk_level !== "high" && !listing.classification?.is_filtered),
    resale_eligible: Boolean(score.valuation?.resale?.eligible && listing.market_insight?.risk_level !== "high" && !listing.classification?.is_filtered),
    comparable_range: score.valuation?.comparable_range || null,
    comparable_count: score.valuation?.comparable_count || 0,
    asking_price_estimate: score.valuation?.asking_price_estimate ?? null,
    independent_seller_count: score.valuation?.independent_seller_count || 0,
    oldest_comparable_days: score.valuation?.oldest_comparable_days ?? null,
    value_savings_ratio: score.valuation?.buying_savings_ratio ?? null,
    valuation_confidence: score.valuation?.confidence || "none",
    valuation_confidence_score: score.valuation?.confidence_score ?? null,
    risk_flags: riskFlags,
    risk_level: listing.market_insight?.risk_level || "unknown",
    details_sufficient: !(score.valuation?.risk_flags || []).includes("insufficient_details"),
    estimated_resale_profit: score.valuation?.resale?.estimated_profit ?? null,
    estimated_resale_asking_price: score.valuation?.resale?.estimated_asking_price ?? null,
    estimated_resale_return: score.valuation?.resale?.return_on_total_cost ?? null,
    score_breakdown: score.deal_score ? `price ${score.price_score}/100, economics ${score.economics_score ?? "n/a"}/100, confidence ${score.confidence_score ?? "n/a"}/100, preference ${score.training_preference ?? score.preference_score}/100` : "",
    location: listing.location || "location not listed",
    seller_name: listing.seller_name || "",
    seller_rating: listing.seller_rating || 0,
    condition: listing.condition || "",
    explanation: score.explanation?.summary || "",
    relevance: listing.search_relevance?.summary || listing.relevance_analysis?.reasons?.join(", ") || "",
    market_rating: listing.market_insight?.rating || "",
    description: listing.description || ""
  };
}

async function emitAlert(alert) {
  if (shouldSuppressAlert(alert)) {
    addActivity({ type: "alert_suppressed", title: "Duplicate alert skipped", detail: alert.title, listing_id: alert.listing_id, watch_id: alert.watch_id });
    return null;
  }
  const { alert: saved, result } = await notifyAlert(alert);
  addActivity({
    type: result.ok ? saved.type : "notification_error",
    title: result.ok ? saved.title : "Telegram notification failed",
    detail: result.ok ? saved.message : saved.error,
    listing_id: saved.listing_id,
    watch_id: saved.watch_id
  });
  return saved;
}

function shouldSuppressAlert(alert) {
  const key = alert.alert_key || alertKey(alert);
  const existing = getAlerts({ limit: 1000 });
  if (alert.type === "price_drop") {
    const sameListingDrops = existing.filter((item) => (Number(item.listing_id) === Number(alert.listing_id) || (alert.duplicate_group_id && item.duplicate_group_id === alert.duplicate_group_id)) && item.type === "price_drop");
    const currentPrice = Number(alert.price || 0);
    if (sameListingDrops.some((item) => Number(item.price || 0) === currentPrice && (item.sent_at || item.delivery_status === "queued"))) return true;
    const lastDelivered = sameListingDrops.filter((item) => item.sent_at && !item.error).sort((a, b) => new Date(b.sent_at).getTime() - new Date(a.sent_at).getTime())[0];
    if (lastDelivered) {
      const previousPrice = Number(lastDelivered.price || 0);
      if (!shouldRealertPriceDrop(previousPrice, currentPrice)) return true;
      return false;
    }
  }
  return existing.some((item) => {
    if ((!item.sent_at && item.delivery_status !== "queued") || item.error) return false;
    if ((item.alert_key || alertKey(item)) === key) return true;
    if (alert.type === "price_drop") return false;
    return (Number(item.listing_id || 0) === Number(alert.listing_id || -1) || Boolean(alert.duplicate_group_id && item.duplicate_group_id === alert.duplicate_group_id))
      && String(item.type || "") === String(alert.type || "");
  });
}

function alertKey(input = {}) {
  return [
    input.type || "deal",
    input.watch_id || "manual",
    input.listing_id || "listing",
    input.type === "price_drop" ? Number(input.price || input.price_to || 0) : "once"
  ].join(":");
}

async function handleCoreTelegramCommand(text) {
  if (typeof text === "object" && text?.type === "callback") {
    return handleTelegramCallback(text);
  }
  const { command, args } = parseTelegramCommand(text);
  if (command === "/help" || !command) {
    return [
      "Carousell Bot commands:",
      "/search <query> - fast search and show top results",
      "/watch <category-or-query> - monitor every 30 minutes",
      "/unwatch <name> - pause a monitor",
      "/target <query> under <price> - alert when a matching listing is cheap",
      "/targets - list price targets",
      "/status - scheduler and monitor status",
      "/deals - current top deal candidates"
    ].join("\n");
  }

  if (command === "/search") {
    if (!args) return "Usage: /search gpu";
    const parsedQuery = parseSearchQuery(args);
    if (!parsedQuery.search_text) return "Search needs at least one positive term.";
    await recordSearch(args, "telegram");
    const result = await searchAndStoreWebResults(parsedQuery.search_text, "web", { alert: false, sourceQuery: args });
    const state = await getState({ readonlyListings: true });
    const listings = rankTelegramSearchResults(buildListings(state, args, { includeFiltered: false, minPrice: 1 }), args).slice(0, 5);
    return [`Search: ${args}`, `Added ${result.added}, updated ${result.updated}. Hydration job ${result.job?.id || "none"}.`, formatListingLines(listings)].filter(Boolean).join("\n");
  }

  if (command === "/watch") {
    if (!args) return "Usage: /watch Computers & Tech";
    const preset = await categoryPreset(args);
    const watch = upsertWatchedSearch({
      query: preset?.label || args,
      category: preset ? "category monitor" : "telegram",
      kind: preset ? "category" : "query",
      terms: preset?.terms || [],
      active: true
    });
    const config = await readJson("config");
    await scheduler.configure({ enabled: true, intervalMinutes: config.scheduler?.intervalMinutes || 30, jitterSeconds: config.scheduler?.jitterSeconds || 45 });
    return `Watching ${watch.query}. Terms: ${watchTerms(watch, config).join(", ")}. Scheduler is active every ${config.scheduler?.intervalMinutes || 30} minutes.`;
  }

  if (command === "/unwatch") {
    if (!args) return "Usage: /unwatch Computers & Tech";
    const watches = await getWatchedSearches();
    const watch = watches.find((item) => String(item.query || "").toLowerCase() === args.toLowerCase() || String(item.category || "").toLowerCase() === args.toLowerCase());
    if (!watch) return `No monitor found for ${args}.`;
    upsertWatchedSearch({ ...watch, active: false });
    return `Paused monitor: ${watch.query}`;
  }

  if (command === "/target") {
    const parsed = parseTelegramTargetArgs(args);
    if (!parsed) return "Usage: /target gpu under 300";
    const target = await upsertPriceTarget({ query: parsed.query, target_price: parsed.target_price, active: true });
    upsertWatchedSearch({ query: target.query, price_ceiling: target.target_price, category: "price target", kind: "query", active: true });
    const config = await readJson("config");
    await scheduler.configure({ enabled: true, intervalMinutes: config.scheduler?.intervalMinutes || 30, jitterSeconds: config.scheduler?.jitterSeconds || 45 });
    return `Price target saved: ${target.query} under ${formatMoney(target.target_price)}. Scheduler is active.`;
  }

  if (command === "/targets") {
    const targets = listPriceTargets(await readJson("config"));
    return targets.length
      ? ["Price targets:", ...targets.slice(0, 12).map((target) => `- ${target.active ? "on" : "paused"} ${target.query} under ${formatMoney(target.target_price)}`)].join("\n")
      : "No price targets yet. Use /target gpu under 300.";
  }

  if (command === "/status") {
    return telegramStatusMessage(await getState({ readonlyListings: true }));
  }

  if (command === "/deals") {
    const state = await getState({ readonlyListings: true });
    const deals = buildListings(state, "", { includeFiltered: false }).filter((listing) => listing.score?.is_deal).slice(0, 5);
    return deals.length ? `Top deals:\n${formatListingLines(deals)}` : "No deal candidates right now.";
  }

  return `Unknown command: ${command}. Try /help.`;
}

function evaluateLearnedAlertGate(listing = {}, model = {}, options = {}) {
  const reasons = [];
  const preference = Number(listing.training?.preference_score ?? listing.score?.training_preference ?? 50);
  const relevance = Number(listing.search_relevance?.score ?? listing.relevance_score ?? listing.relevance_analysis?.score ?? 70);
  const minimumPreference = Number(model.alert_feedback?.min_preference ?? 30);
  const flags = new Set([...(listing.search_relevance?.flags || []), ...(listing.relevance_flags || []), ...(listing.relevance_analysis?.flags || [])]);
  if (!options.allowLowPreference && preference < minimumPreference) reasons.push(`preference ${preference} below learned minimum ${minimumPreference}`);
  if (relevance < 42) reasons.push(`relevance ${relevance}/100`);
  for (const flag of ["excluded_term_match", "intent_mismatch", "query_wtb_or_service", "wtb_or_service", "irrelevant_school_book"]) {
    if (flags.has(flag)) reasons.push(flag.replaceAll("_", " "));
  }
  return { allowed: reasons.length === 0, preference, relevance, minimum_preference: minimumPreference, reasons };
}

async function telegramStatusMessage(state) {
  const config = state.config || {};
  const status = scheduler.status(config);
  const watches = await getWatchedSearches();
  const activeWatches = watches.filter((watch) => watch.active);
  const mutedWatches = activeWatches.filter((watch) => isWatchMutedNow(watch));
  const runnableWatches = activeWatches.filter((watch) => !isWatchMutedNow(watch));
  const alerts = getAlerts({ limit: 250 });
  const unread = getAlerts({ unreadOnly: true, limit: 250 }).length;
  const queued = alerts.filter(isQueuedTelegramAlert);
  const failedAlerts = alerts.filter((alert) => alert.error).slice(0, 3);
  const recentErrors = getActivity(30).filter((item) => /error|failed|limit/i.test(`${item.type || ""} ${item.title || ""}`)).slice(0, 3);
  const telegram = config.telegram || {};
  const alertSettings = telegramAlertSettings(config);
  const priceTargets = listPriceTargets(config);
  const deals = buildListings(state, "", { includeFiltered: false }).filter((listing) => listing.score?.is_deal);
  const cleanListings = buildListings(state, "", { includeFiltered: false });
  const benchmark = buildSearchAccuracyBenchmark(state.listings, state.labels);
  const alertFeedback = state.trainingModel?.alert_feedback || {};

  return [
    "Carousell Bot Status",
    "",
    "Runtime",
    `- Dashboard: ${telegram.enabled ? "Telegram enabled" : "Telegram disabled"}${telegram.botToken ? " / token saved" : " / no token"}${telegram.chatId ? ` / chat ${telegram.chatId}` : " / no chat"}`,
    `- Scheduler: ${status.enabled ? "active" : "paused"}${status.running ? " (running now)" : ""}`,
    `- Last run: ${formatStatusTime(status.lastRunAt)}`,
    `- Next run: ${status.enabled ? formatStatusTime(status.nextRunAt) : "not scheduled"}`,
    `- Interval: ${status.intervalMinutes} min, jitter ${status.jitterSeconds}s, between watches ${status.interWatchDelaySeconds}s, max run ${status.maxRunMinutes} min`,
    status.activeRun ? `- Active run: ${status.activeRun.id || "running"} since ${formatStatusTime(status.activeRun.started_at)}` : "",
    "",
    "Monitors",
    `- Active: ${activeWatches.length} (${runnableWatches.length} runnable, ${mutedWatches.length} muted)`,
    `- Total saved: ${watches.length}`,
    formatWatchStatusLines(runnableWatches, config),
    priceTargets.length ? `- Price targets: ${priceTargets.filter((target) => target.active).length}/${priceTargets.length} active (${priceTargets.slice(0, 4).map((target) => `${target.query} < ${formatMoney(target.target_price)}`).join(", ")})` : "- Price targets: none",
    mutedWatches.length ? `- Muted: ${mutedWatches.map((watch) => watch.query).slice(0, 5).join(", ")}` : "",
    "",
    "Alerts",
    `- Mode: ${alertSettings.enabled ? alertSettings.mode.replace("_", " ") : "off"}`,
    `- Instant: score ${alertSettings.minInstantScore}+, max ${alertSettings.maxInstantPerHour === 0 ? "unlimited" : `${alertSettings.maxInstantPerHour}/hour`}`,
    `- Quiet hours: ${alertSettings.quietHours.enabled ? `${alertSettings.quietHours.start}-${alertSettings.quietHours.end}` : "off"}`,
    `- Digest: ${alertSettings.digest.enabled ? `${alertSettings.digest.time}, top ${alertSettings.digest.maxItems}, score ${alertSettings.digest.minScore}+` : "off"}`,
    `- Queued: ${queued.length}, unread dashboard alerts: ${unread}`,
    `- Learned preference floor: ${Number(alertFeedback.min_preference ?? 30)}/100 from ${Number(alertFeedback.total || 0)} decisions`,
    failedAlerts.length ? `- Recent alert failures: ${failedAlerts.map((alert) => alert.title || alert.error).join("; ")}` : "",
    "",
    "Listings",
    `- Stored: ${state.listings?.length || 0}, clean visible: ${cleanListings.length}, deal candidates: ${deals.length}`,
    `- Recent searches: ${state.searches?.length || 0}`,
    `- Search benchmark: ${benchmark.accuracy === null ? "needs labels" : `${benchmark.accuracy}% accuracy, ${benchmark.precision}% precision`} (${benchmark.query_sample_size} query-linked labels)`,
    "",
    recentErrors.length ? ["Recent Issues", ...recentErrors.map((item) => `- ${item.title || item.type}: ${item.detail || "no details"}`)].join("\n") : "Recent Issues\n- none"
  ].flat().filter(Boolean).join("\n").slice(0, 3900);
}

function formatWatchStatusLines(watches, config) {
  if (!watches.length) return "- No runnable monitors";
  return watches.slice(0, 8).map((watch) => {
    const terms = watchTerms(watch, config);
    const ceiling = watch.price_ceiling ? `, max S$${Number(watch.price_ceiling).toLocaleString()}` : "";
    const lastCount = watch.last_result_count === undefined || watch.last_result_count === null ? "" : `, last ${watch.last_result_count} results`;
    return `- ${watch.query} (${terms.length} term${terms.length === 1 ? "" : "s"}${ceiling}${lastCount}, last ${formatStatusTime(watch.last_run_at)})`;
  }).join("\n") + (watches.length > 8 ? `\n- ...and ${watches.length - 8} more` : "");
}

function formatStatusTime(value) {
  if (!value) return "never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const ageMs = Date.now() - date.getTime();
  const absAgeMs = Math.abs(ageMs);
  const minutes = Math.round(absAgeMs / 60000);
  const suffix = ageMs >= 0 ? "ago" : "from now";
  const relative = minutes < 1
    ? "just now"
    : minutes < 60
      ? `${minutes} min ${suffix}`
      : minutes < 1440
        ? `${Math.round(minutes / 60)} hr ${suffix}`
        : `${Math.round(minutes / 1440)} day ${suffix}`;
  return `${date.toLocaleString("en-SG", { timeZone: "Asia/Singapore", hour12: false })} (${relative})`;
}

function isWatchMutedNow(watch) {
  return Boolean(watch?.muted_until && new Date(watch.muted_until).getTime() > Date.now());
}

function formatListingLines(listings) {
  return listings
    .map((listing, index) => {
      const score = listing.score?.deal_score ?? "n/a";
      const why = listing.score?.explanation?.summary ? ` | ${listing.score.explanation.summary}` : "";
      const match = listing.search_relevance?.summary ? ` | Match ${listing.search_relevance.summary}` : "";
      return `${index + 1}. ${listing.title} - ${formatMoney(listing.current_price)} | Score ${score} | ${listing.location || "location not listed"}${match}${why}\n${listing.carousell_url}`;
    })
    .join("\n");
}

function parseTelegramTargetArgs(args = "") {
  const text = String(args || "").trim();
  const match = text.match(/^(.+?)\s+(?:under|below|<=|<|at)\s*S?\$?(\d+(?:\.\d+)?)$/i) || text.match(/^(.+?)\s+S?\$?(\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  const query = match[1].trim();
  const targetPrice = Number(match[2]);
  if (!query || !Number.isFinite(targetPrice) || targetPrice <= 0) return null;
  return { query, target_price: Math.round(targetPrice) };
}

function rankTelegramSearchResults(listings = [], query = "") {
  const ranked = listings
    .map((listing) => ({ listing, relevance: telegramSearchRelevance(listing, query) }))
    .sort((a, b) => b.relevance - a.relevance || Number(b.listing.score?.deal_score || 0) - Number(a.listing.score?.deal_score || 0));
  const focused = ranked.filter((item) => item.relevance >= 55);
  return (focused.length ? focused : ranked).map((item) => item.listing);
}

function telegramSearchRelevance(listing, query) {
  const text = `${listing.title || ""} ${listing.description || ""} ${listing.category || ""}`.toLowerCase();
  const title = String(listing.title || "").toLowerCase();
  const queryText = String(query || "").toLowerCase();
  const relevance = analyzeListingRelevance(listing, query);
  const category = inferPreciseCategory(listing, listing.category || "");
  const queryMatch = analyzeQueryMatch(listing, query);
  let score = Number(queryMatch.score || 0) * 0.8 + Number(relevance.score || 0) * 0.2 + Number(listing.score?.deal_score || 0) * 0.15;

  if (/\b(?:gpu|graphics card|rtx|gtx|geforce|radeon)\b/i.test(queryText)) {
    if (category === "graphics card") score += 55;
    if (/\b(?:rtx|gtx|geforce|radeon|graphics card|gpu)\b/i.test(title)) score += 28;
    if (/\b(?:pc case|case accessory|vertical gpu kit|riser|bracket|mount|casing|chassis|lian li|phanteks)\b/i.test(`${category} ${title}`)) score -= 70;
    if (/\b(?:wtb|buyback|trade-in|trade in|we buy|looking to buy)\b/i.test(text)) score -= 90;
  }

  if (relevance.flags?.includes("wtb_or_service")) score -= 70;
  if (relevance.flags?.includes("accessory_only")) score -= 45;
  if (relevance.flags?.includes("irrelevant_school_book")) score -= 80;
  return Math.max(0, Math.round(score));
}

async function categoryPreset(value) {
  return categoryPresetFromConfig(value, await readJson("config"));
}

function listPriceTargets(config = {}) {
  return (Array.isArray(config.priceTargets) ? config.priceTargets : [])
    .map(normalizePriceTarget)
    .filter((target) => target.query && Number(target.target_price || 0) > 0);
}

async function upsertPriceTarget(input = {}) {
  const config = await readJson("config");
  const targets = listPriceTargets(config);
  const existing = targets.find((target) => String(target.id) === String(input.id));
  validateInputLengths(input, existing || {});
  const incoming = normalizePriceTarget({ ...existing, ...input });
  if (!incoming.query || Number(incoming.target_price || 0) <= 0) {
    throw new Error("query and target_price are required");
  }
  const id = incoming.id || `pt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const nextTarget = {
    ...existing,
    ...incoming,
    id,
    active: input.active === undefined ? existing?.active ?? true : Boolean(input.active),
    created_at: existing?.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  const nextTargets = targets.filter((target) => String(target.id) !== String(id));
  nextTargets.unshift(nextTarget);
  await writeJson("config", { ...config, priceTargets: nextTargets });
  return nextTarget;
}

function normalizePriceTarget(input = {}) {
  return {
    id: input.id || "",
    query: String(input.query || "").trim(),
    target_price: Number(input.target_price ?? input.price ?? input.price_ceiling ?? 0),
    active: input.active === undefined ? true : Boolean(input.active),
    notes: String(input.notes || "").trim(),
    created_at: input.created_at || null,
    updated_at: input.updated_at || null
  };
}

function matchingPriceTargets(listing, targets = []) {
  const price = Number(listing.current_price || 0);
  if (price <= 0) return [];
  return targets.filter((target) => target.active && price <= Number(target.target_price || 0) && listingMatchesTarget(listing, target));
}

function listingMatchesTarget(listing, target) {
  const tokens = normalizeText(target.query).split(/\s+/).filter((token) => token.length > 1);
  if (!tokens.length) return false;
  const text = normalizeText(`${listing.title || ""} ${listing.description || ""} ${listing.category || ""}`);
  return tokens.every((token) => text.includes(token));
}

function categoryPresetFromConfig(value, config = {}) {
  const key = String(value || "").trim().toLowerCase();
  const presets = config.categoryPresets || {};
  for (const [label, terms] of Object.entries(presets)) {
    const aliases = [label.toLowerCase(), label.toLowerCase().replace("&", "and"), ...String(label).toLowerCase().split(/[&/]/).map((item) => item.trim())];
    if (aliases.includes(key)) return { label, terms: normalizeTermList(terms) };
  }
  return null;
}

async function handleTelegramCallback(callback) {
  const listingId = Number(callback.listingId || 0);
  if (!listingId) return "Listing not found";
  const listings = await readListingSnapshot();
  const listing = listings.find((item) => Number(item.id) === listingId);
  if (!listing) return "Listing not found";

  const ratingAliases = {
    good: "good",
    worth: "good",
    worth_viewing: "good",
    bad_deal: "bad_deal",
    too_expensive: "bad_deal",
    not_relevant: "skip",
    spam: "spam"
  };
  if (ratingAliases[callback.action]) {
    const rating = ratingAliases[callback.action];
    const sourceAlert = getAlerts({ limit: 500 }).find((alert) => Number(alert.listing_id) === listingId);
    await saveListingLabel(listingId, rating, { asked_price: listing.current_price, search_query: sourceAlert?.search_query || "" });
    return `Marked ${rating.replace("_", " ")}`;
  }

  if (callback.action === "block") {
    await blockSellerFromListing(listing);
    return `Blocked ${listing.seller_name || listing.seller_id || "seller"}`;
  }

  if (callback.action === "watch") {
    const query = watchSimilarQuery(listing);
    const watch = upsertWatchedSearch({ query, category: listing.category || "telegram", kind: "query", active: true });
    return `Watching similar: ${watch.query}`;
  }

  return "Unknown action";
}

async function saveListingLabel(listingId, rating, body = {}) {
  const labels = await readJson("labels");
  const next = labels.filter((label) => Number(label.listing_id) !== Number(listingId));
  next.push({
    listing_id: Number(listingId),
    user_rating: rating,
    asked_price: body.asked_price || null,
    negotiated_price: body.negotiated_price || null,
    search_query: String(body.search_query || body.query || "").trim().slice(0, 200),
    search_intent: String(body.search_intent || "any").trim().slice(0, 40),
    timestamp: new Date().toISOString()
  });
  await writeJson("labels", next);
  await retrainPreferenceModel();
  return next.find((label) => Number(label.listing_id) === Number(listingId));
}

async function blockSellerFromListing(listing) {
  const sellerId = listing.seller_id || listing.seller_name;
  if (!sellerId) return null;
  const sellers = await readJson("sellers");
  if (!sellers.some((seller) => seller.seller_id === sellerId)) {
    sellers.push({
      seller_id: sellerId,
      seller_name: listing.seller_name || sellerId,
      reason: "Blocked from Telegram",
      blocked_at: new Date().toISOString()
    });
    await writeJson("sellers", sellers);
  }
  return sellerId;
}

function watchSimilarQuery(listing) {
  const tokens = titleTokens(listing.title).slice(0, 4);
  return tokens.length ? tokens.join(" ") : listing.category || listing.title || "Carousell deal";
}

function sellerReputation(sellerId, model) {
  const stats = model?.seller_stats?.[sellerId] || { good: 0, bad: 0 };
  const weight = Number(model?.seller_weights?.[sellerId] || 0);
  const total = Number(stats.good || 0) + Number(stats.bad || 0);
  const ratio = total ? Number(stats.good || 0) / total : 0.5;
  const tone = total === 0 ? "neutral" : ratio >= 0.67 ? "good" : ratio <= 0.34 ? "bad" : "mixed";
  return {
    seller_id: sellerId,
    good: Number(stats.good || 0),
    bad: Number(stats.bad || 0),
    total,
    ratio,
    weight,
    tone
  };
}


function mergeListingDetails(existing, incoming) {
  const { __hydrate_is_new, ...cleanIncoming } = incoming || {};
  return {
    ...existing,
    ...cleanIncoming,
    id: existing.id,
    description: cleanIncoming.description || existing.description || "",
    seller_name: cleanIncoming.seller_name && cleanIncoming.seller_name !== "Carousell seller" ? cleanIncoming.seller_name : existing.seller_name,
    seller_id: cleanIncoming.seller_id || existing.seller_id,
    seller_url: cleanIncoming.seller_url || existing.seller_url || "",
    location: cleanIncoming.location || resolveListingLocation(existing),
    current_price: cleanIncoming.current_price || existing.current_price,
    image_urls: cleanIncoming.image_urls?.length ? cleanIncoming.image_urls : existing.image_urls || []
  };
}

function formatMoney(value) {
  return `S$${Number(value || 0).toLocaleString()}`;
}

async function serveStatic(urlPath, request, response) {
  const safePath = urlPath === "/" ? "/index.html" : urlPath;
  const filePath = path.join(publicDir, safePath);
  const relativePath = path.relative(publicDir, filePath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    sendText(response, 403, "Forbidden");
    return;
  }
  let content;
  try {
    content = await readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      sendText(response, 404, "Not found");
      return;
    }
    throw error;
  }
  const type = contentType(filePath);
  const headers = { "content-type": type, "cache-control": /\.[a-f0-9]{8,}\./i.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache" };
  const acceptsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] || ""));
  if (acceptsGzip) {
    try {
      const compressed = await readFile(`${filePath}.gz`);
      response.writeHead(200, { ...headers, "content-encoding": "gzip", vary: "Accept-Encoding", "content-length": compressed.length });
      response.end(compressed);
      return;
    } catch {}
  }
  if (acceptsGzip && content.length > 512 && /javascript|css|html|json/.test(type)) {
    const compressed = gzipSync(content);
    headers["content-encoding"] = "gzip";
    headers.vary = "Accept-Encoding";
    response.writeHead(200, { ...headers, "content-length": compressed.length });
    response.end(compressed);
  } else {
    response.writeHead(200, { ...headers, "content-length": content.length });
    response.end(content);
  }
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  const headers = { "content-type": "application/json", "cache-control": "private, no-store" };
  if (body.length > 1024 && /\bgzip\b/.test(String(response.req?.headers?.["accept-encoding"] || ""))) {
    const compressed = gzipSync(body);
    response.writeHead(status, { ...headers, "content-encoding": "gzip", vary: "Accept-Encoding", "content-length": compressed.length });
    response.end(compressed);
    return;
  }
  response.writeHead(status, { ...headers, "content-length": body.length });
  response.end(body);
}

function sendText(response, status, value) {
  response.writeHead(status, { "content-type": "text/plain" });
  response.end(value);
}

function contentType(filePath) {
  if (filePath.endsWith(".css")) return "text/css";
  if (filePath.endsWith(".js")) return "text/javascript";
  if (filePath.endsWith(".html")) return "text/html";
  return "application/octet-stream";
}
