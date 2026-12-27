import { parseMoney } from "./currency.js";
import { normalizeScrapeResult, SCRAPE_STATUSES } from "./scrapeResult.js";
import { buildPageSnapshot, classifyScrapeStatus, parserLabel, validateSearchPage } from "./scrapePageDiagnostics.js";
import { withBrowserSlot } from "./browserLimiter.js";
import {
  createBrowserPage,
  dismissConsent,
  markContextChallenged,
  normalizeAttempts,
  parseRetryAfterMs,
  retryDelayMs,
  waitForSearchOutcome,
  withDetailPageAttempts
} from "./browserSession.js";

const CAROUSELL_BASE_URL = "https://www.carousell.sg";
const EXCLUDED_IMAGE_PATTERN = /(avatar|profile[-_]?(pic|photo|image)|user[-_]?icon|placeholder|sprite|favicon|\blogo\b|blank\.gif|1x1|loading[-_]?spinner|badge|star-rating|verified-icon)/i;
const NEXT_DATA_OPEN_PATTERN = /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>/i;
const DETAIL_STALE_AFTER_MS = 6 * 60 * 60 * 1000;
const PLACEHOLDER_PRICES = new Set([0, 1, 8, 88, 888, 8888, 9999, 12345]);
const SEARCH_RETRY_STATUSES = new Set([
  SCRAPE_STATUSES.BLOCKED,
  SCRAPE_STATUSES.TIMEOUT,
  SCRAPE_STATUSES.NETWORK_ERROR
]);

export async function searchCarousell(query, options = {}) {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const limit = options.limit === "all" ? Infinity : Number(options.limit || 24);
  const baseUrl = String(options.baseUrl || process.env.CAROUSELL_BASE_URL || CAROUSELL_BASE_URL).replace(/\/+$/, "");
  const searchUrl = `${baseUrl}/search/${encodeURIComponent(query)}?addRecent=true&canChangeKeyword=true&includeSuggestions=true&searchId=${Date.now()}`;
  const pageData = await fetchWithBrowser(searchUrl, { ...options, limit, query, startedAt });
  const found = new Map();

  for (const listing of pageData.domListings || []) {
    const normalized = normalizeListing({ ...listing, query });
    if (normalized) found.set(normalized.carousell_id, normalized);
  }

  for (const listing of extractListingsFromHtml(pageData.html, query)) {
    if (!found.has(listing.carousell_id)) found.set(listing.carousell_id, listing);
  }

  const listings = Number.isFinite(limit) ? [...found.values()].slice(0, limit) : [...found.values()];
  const status = classifyScrapeStatus(pageData.snapshot, listings, pageData.error);
  const resultCount = isCountableScrapeStatus(status) ? listings.length : null;
  const validation = validateSearchPage(pageData.snapshot);
  const scrapeResult = normalizeScrapeResult({
    status,
    ok: isCountableScrapeStatus(status),
    query,
    watch_id: options.watch?.id ?? options.watch_id ?? null,
    result_count: resultCount,
    added: 0,
    updated: 0,
    parser: parserLabel(pageData.snapshot),
    anchors_found: pageData.snapshot?.anchors_found ?? null,
    next_data_found: pageData.snapshot?.next_data_found ?? null,
    challenge_detected: validation.challenge_detected,
    consent_page_detected: validation.consent_page_detected,
    duration_ms: Date.now() - startedMs,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    error: pageData.error,
    diagnostic: {
      page_title: pageData.snapshot?.page_title || "",
      final_url: pageData.snapshot?.final_url || searchUrl,
      body_text_sample: pageData.snapshot?.body_text_sample || "",
      html_length: pageData.snapshot?.html_length ?? 0,
      validation_reason: validation.reason,
      attempts: pageData.attempts ?? 1,
      retry_reasons: pageData.retry_reasons || [],
      http_status: pageData.http_status ?? null
    }
  });

  return {
    source: "carousell",
    url: searchUrl,
    status: scrapeResult.status,
    ok: scrapeResult.ok,
    result_count: scrapeResult.result_count,
    parser: scrapeResult.parser,
    anchors_found: scrapeResult.anchors_found,
    next_data_found: scrapeResult.next_data_found,
    challenge_detected: scrapeResult.challenge_detected,
    consent_page_detected: scrapeResult.consent_page_detected,
    duration_ms: scrapeResult.duration_ms,
    started_at: scrapeResult.started_at,
    finished_at: scrapeResult.finished_at,
    error: scrapeResult.error,
    attempts: pageData.attempts ?? 1,
    retry_reasons: pageData.retry_reasons || [],
    diagnostic: scrapeResult.diagnostic,
    scrape_result: scrapeResult,
    results: listings
  };
}

export async function hydrateCarousellListings(listings, options = {}) {
  const candidates = Array.isArray(listings) ? listings.filter((listing) => typeof listing === "object" && listing && normalizeUrl(listing.carousell_url || listing.url)) : [];
  if (candidates.length === 0) return [];
  const concurrency = Math.max(1, Math.min(4, Number(options.concurrency || 3)));
  const jitterMs = Math.max(0, Number(options.jitterMs || 0));
  const skipFreshDetails = options.skipFreshDetails !== false && !options.force;
  const hydrated = Array.from({ length: candidates.length });
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const index = cursor;
      cursor += 1;
      if (jitterMs) await delay(Math.round(Math.random() * jitterMs));
      const candidate = candidates[index];
      if (skipFreshDetails && !needsListingDetailHydration(candidate)) {
        hydrated[index] = candidate;
        continue;
      }
      hydrated[index] = await hydrateStoredListingDetail(candidate, options);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  return hydrated.filter(Boolean);
}

export function needsListingDetailHydration(listing, options = {}) {
  if (!listing || typeof listing !== "object") return false;
  const staleAfterMs = Math.max(0, Number(options.staleAfterMs || DETAIL_STALE_AFTER_MS));
  const scrapedAt = Date.parse(listing.details_scraped_at || "");
  if (!Number.isFinite(scrapedAt) || Date.now() - scrapedAt > staleAfterMs) return true;
  if (!listing.description || String(listing.description).trim().length < 50) return true;
  if (!Array.isArray(listing.image_urls) || listing.image_urls.length === 0) return true;
  const location = cleanLocation(listing.location || "");
  if (!location) return true;
  if (PLACEHOLDER_PRICES.has(Number(listing.current_price || 0))) return true;
  return false;
}

export async function refreshCarousellListingDetails(listing, options = {}) {
  const url = normalizeUrl(listing.carousell_url || listing.url);
  if (!url) throw new Error("listing has no Carousell URL");

  const result = await withDetailPageAttempts(url, options, async (page) => {
    const details = await readDetailPage(page);
    const seller = extractSellerFromDetails(details, listing.seller_name);
    const description = extractDescription(details.bodyText, details.metaDescription, listing.title);
    const location = extractLocation(details.bodyText, details.jsonLd, description, details.locationLinks);
    return {
      description,
      seller_name: seller.name || listing.seller_name,
      seller_id: seller.id || listing.seller_id,
      seller_url: seller.url || listing.seller_url || "",
      location: location || cleanLocation(listing.location) || "",
      current_price: listing.display_price || listing.current_price,
      price_source: "card",
      image_urls: mergeImageUrls(details.imageUrls, listing.image_urls),
      scraped_at: new Date().toISOString()
    };
  });
  if (!result.ok) throw result.error || new Error("Listing detail refresh failed");
  return result.value;
}

async function attemptSearchPage(url, options = {}) {
  const session = await createBrowserPage({
    freshContext: Boolean(options.freshContext),
    blockResources: options.blockResources !== false,
    userAgent: options.userAgent
  });
  const { page, context } = session;
  let navigationError = null;
  let response = null;
  let httpStatus = null;
  let retryAfterMs = 0;

  try {
    response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: Math.max(50, Number(options.searchNavigationTimeoutMs || options.navigationTimeoutMs || 25000))
    }).catch((error) => {
      navigationError = error;
      return null;
    });
    if (response) {
      httpStatus = response.status();
      retryAfterMs = parseRetryAfterMs(response);
    }

    if (!navigationError && (!httpStatus || httpStatus < 400)) {
      await waitForSearchOutcome(page, {
        timeout: Math.max(50, Number(options.searchWaitTimeoutMs || options.waitTimeoutMs || 8000))
      });
      await dismissConsent(page);
    }

    const html = await page.content().catch(() => "");
    const snapshot = await readSearchPageSnapshot(page, html, url, httpStatus);
    let status = classifyScrapeStatus(snapshot, [], navigationError);
    if (!navigationError && response && [401, 403, 429, 503].includes(httpStatus)) {
      if (httpStatus === 503 && !snapshot.anchors_found) status = SCRAPE_STATUSES.NETWORK_ERROR;
      else if (status !== SCRAPE_STATUSES.SUCCESS && status !== SCRAPE_STATUSES.ZERO_RESULTS) status = SCRAPE_STATUSES.BLOCKED;
    }
    if (status === SCRAPE_STATUSES.BLOCKED) await markContextChallenged(context);

    let domListings = [];
    const skipExtraction = [SCRAPE_STATUSES.BLOCKED, SCRAPE_STATUSES.TIMEOUT, SCRAPE_STATUSES.NETWORK_ERROR].includes(status);
    const hasAnchors = snapshot.anchors_found === null || snapshot.anchors_found === undefined || snapshot.anchors_found > 0;
    if (!skipExtraction && hasAnchors) {
      domListings = await extractDomListings(page, options).catch(() => []);
    }

    return {
      pageData: { html, domListings, snapshot, http_status: httpStatus },
      status,
      httpStatus,
      error: navigationError,
      retryAfterMs
    };
  } catch (error) {
    return {
      pageData: {
        html: "",
        domListings: [],
        snapshot: buildPageSnapshot({ requested_url: url, final_url: url }),
        http_status: httpStatus
      },
      status: classifyScrapeStatus({}, [], error),
      httpStatus,
      error,
      retryAfterMs
    };
  } finally {
    await session.close().catch(() => {});
  }
}

async function fetchWithBrowser(url, options = {}) {
  const maxAttempts = normalizeAttempts(options.maxAttempts ?? options.searchAttempts, 3, 5);
  const retryReasons = [];
  let lastResult = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await withBrowserSlot(() => attemptSearchPage(url, {
      ...options,
      freshContext: attempt > 1 || Boolean(options.freshContext),
      attempt
    }));
    lastResult = result;
    if (!SEARCH_RETRY_STATUSES.has(result.status) || attempt === maxAttempts) break;
    retryReasons.push(result.status);
    await delay(retryDelayMs(attempt, {
      ...options,
      retryAfterMs: result.retryAfterMs || 0
    }));
  }

  const finishedAttempts = lastResult ? (retryReasons.length + 1) : 0;
  const pageData = lastResult?.pageData || {
    html: "",
    domListings: [],
    snapshot: buildPageSnapshot({ requested_url: url, final_url: url }),
    http_status: null
  };
  let domListings = pageData.domListings || [];
  const finalStatus = lastResult?.status || classifyScrapeStatus(pageData.snapshot, [], lastResult?.error);
  if (options.hydrateDetails !== false && domListings.length > 0 && !SEARCH_RETRY_STATUSES.has(finalStatus)) {
    domListings = await enrichListingDetails(domListings, options.limit || 24, options);
  }

  let errorMessage = lastResult?.error ? String(lastResult.error.message || lastResult.error) : null;
  if (!errorMessage && finalStatus === SCRAPE_STATUSES.NETWORK_ERROR && lastResult?.httpStatus) {
    errorMessage = `HTTP ${lastResult.httpStatus}`;
  }

  return {
    html: pageData.html,
    domListings,
    snapshot: pageData.snapshot,
    error: errorMessage,
    attempts: finishedAttempts,
    retry_reasons: retryReasons,
    http_status: pageData.http_status ?? null
  };
}

async function extractDomListings(page, options = {}) {
  return page.evaluate((anchorLimit) => {
    const anchors = [...document.querySelectorAll('a[href*="/p/"]')];
    return anchors.slice(0, anchorLimit).map((anchor) => {
      let node = anchor;
      let cardText = anchor.innerText || "";
      let keepReadingCardText = true;
      for (let depth = 0; depth < 5 && node?.parentElement; depth += 1) {
        node = node.parentElement;
        // Parent innerText contains the child's rendered text, so its
        // length grows monotonically while climbing. Once a level reaches
        // the 1200-char cap no ancestor can improve cardText, so skip the
        // (layout-forcing) innerText reads but keep climbing for the image
        // root below.
        if (!keepReadingCardText) continue;
        const text = node.innerText || "";
        if (text.length >= 1200) {
          keepReadingCardText = false;
          continue;
        }
        if (text.length > cardText.length) cardText = text;
      }
      const imageUrls = collectDomImageUrls(node || anchor, anchor);
      return {
        title: anchor.innerText || cardText,
        cardText,
        price: cardText,
        url: anchor.href,
        imageUrls
      };
    });

    function collectDomImageUrls(...roots) {
      const urls = [];
      const add = (value) => {
        if (!value) return;
        for (const candidate of String(value).split(",")) {
          const url = candidate.trim().split(/\s+/)[0].replace(/^["']|["']$/g, "");
          if (url && !urls.includes(url)) urls.push(url);
        }
      };
      for (const root of roots) {
        if (!root) continue;
        root.querySelectorAll?.("img, source").forEach((image) => {
          add(image.currentSrc);
          add(image.src);
          add(image.srcset);
          add(image.getAttribute("data-src"));
          add(image.getAttribute("data-original"));
          add(image.getAttribute("data-lazy-src"));
        });
        root.querySelectorAll?.("[style*='background']").forEach((element) => {
          const match = String(element.getAttribute("style") || "").match(/url\((["']?)(.*?)\1\)/i);
          add(match?.[2]);
        });
      }
      return urls;
    }
  }, resolveAnchorLimit(options)).catch(() => []);
}

async function readSearchPageSnapshot(page, html, requestedUrl, httpStatus = null) {
  const data = await page.evaluate(() => {
    const anchors = [...document.querySelectorAll('a[href*="/p/"]')];
    return {
      final_url: location.href,
      page_title: document.title || "",
      body_text: document.body?.innerText || "",
      anchors_found: anchors.length,
      next_data_found: Boolean(document.querySelector("script#__NEXT_DATA__")),
      expected_search_structure: Boolean(document.querySelector('input[type="search"], form[action*="search"], [data-testid*="search"], [class*="search"], [class*="Search"]')),
      challenge_frame: Boolean(document.querySelector('iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="challenge" i], iframe[title*="challenge" i], iframe[src*="turnstile" i], #challenge-form, #px-captcha, [id*="captcha" i]'))
    };
  }).catch(() => ({}));
  return buildPageSnapshot({ ...data, html, requested_url: requestedUrl, http_status: httpStatus });
}

export function extractListingsFromHtml(html, query) {
  const nextData = extractNextData(html);
  const found = new Map();

  if (nextData) collectListingObjects(nextData, found, query);
  if (found.size === 0) collectListingsFromAnchors(html, found, query);

  return [...found.values()];
}

function extractNextData(html) {
  const source = String(html || "");
  const open = NEXT_DATA_OPEN_PATTERN.exec(source);
  if (!open) return null;
  const payloadStart = open.index + open[0].length;
  const close = /<\/script>/ig;
  close.lastIndex = payloadStart;
  const closeIndex = close.exec(source)?.index;
  if (closeIndex === undefined) return null;
  try {
    return JSON.parse(decodeHtml(source.slice(payloadStart, closeIndex)));
  } catch {
    return null;
  }
}

function collectListingObjects(root, found, query) {
  // Reverse the push order to preserve the first position and last value of duplicates.
  const stack = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;

    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) stack.push(value[index]);
      continue;
    }

    const title = firstNonEmptyString(value.title, value.name, value.heading, value.subject);
    if (title) {
      const priceValue = value.price || value.priceAmount || value.price_value || value.value;
      const url = firstNonEmptyString(value.url, value.webUrl, value.shareUrl, value.canonicalUrl);
      const id = firstNonEmptyString(value.id, value.listingId, value.productId, value.itemId);
      if (url && looksLikeListing(value, url, priceValue)) {
        const normalized = normalizeListing({
          id,
          title,
          description: firstString(value.description, value.body, value.caption) || "",
          price: parsePrice(priceValue),
          sellerName: firstString(value.sellerName, value.seller_name, value.username, value.ownerName),
          sellerId: firstString(value.sellerId, value.seller_id, value.ownerId, value.userId),
          location: extractStructuredLocation(value),
          url,
          query,
          imageUrls: collectImageUrls(value)
        });
        if (normalized) found.set(normalized.carousell_id, normalized);
      }
    }

    const children = Object.values(value);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      if (typeof children[index] === "object" && children[index]) stack.push(children[index]);
    }
  }
}

function collectListingsFromAnchors(html, found, query) {
  const anchorPattern = /<a\b[^>]*href=["']([^"']*\/p\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorPattern.exec(String(html || "")))) {
    const href = decodeHtml(match[1]);
    const text = stripTags(match[2]).replace(/\s+/g, " ").trim();
    const price = parsePrice(text);
    const title = text.replace(/S\$\s?[\d,]+.*/i, "").trim();
    const normalized = normalizeListing({ title, price, url: href, query, imageUrls: extractImageUrlsFromHtml(match[2]) });
    if (normalized) found.set(normalized.carousell_id, normalized);
  }
}

function normalizeListing(input) {
  const cardText = String(input.cardText || "");
  const parsedCard = cardText ? parseCardText(cardText) : {};
  const title = cleanTitle(String(parsedCard.title || input.title || cardText).trim(), cardText);
  const url = normalizeUrl(input.url);
  if (!title || title.length < 3 || !url) return null;
  if (/^(buyer protection|instantbuy|chat|like|share)$/i.test(title)) return null;

  const cardPrice = parsePrice(input.price || cardText);
  const price = cardPrice;
  const listedAgeMinutes = input.listedAgeMinutes ?? parsedCard.listedAgeMinutes ?? null;
  const location = cleanLocation(input.location || extractLocation(input.description || cardText, "", input.description || ""));
  const carousellId = input.id || url.match(/\/p\/[^/]+-(\d+)/)?.[1] || stableId(`${title}-${url}`);

  return {
    carousell_id: `web-${carousellId}`,
    title: title === "Buyer Protection" && parsedCard.title ? parsedCard.title : title,
    description: input.description || "",
    category: inferCategory(input.query || title),
    condition: normalizeCondition(input.condition || parsedCard.condition),
    seller_id: input.sellerId || `web-seller-${stableId(input.sellerName || parsedCard.sellerName || url)}`,
    seller_name: input.sellerName || parsedCard.sellerName || "Carousell seller",
    seller_url: input.sellerUrl || "",
    seller_rating: 0,
    location,
    days_listed: listedAgeMinutes === null ? 0 : Math.max(0, Math.floor(listedAgeMinutes / 1440)),
    listed_age_minutes: listedAgeMinutes,
    listed_at: listedAgeMinutes === null ? null : new Date(Date.now() - listedAgeMinutes * 60 * 1000).toISOString(),
    current_price: price > 99999 ? 0 : price,
    display_price: cardPrice,
    price_source: "card",
    image_urls: mergeImageUrls(input.imageUrls),
    carousell_url: url,
    scraped_at: new Date().toISOString()
  };
}

async function enrichListingDetails(listings, limit, options = {}) {
  const seen = new Set();
  const candidates = listings.slice(0, limit).filter((listing) => {
    if (!listing.url || seen.has(listing.url)) return false;
    seen.add(listing.url);
    return true;
  });
  const concurrency = Math.max(1, Math.min(4, Number(options.detailConcurrency || 3)));
  const jitterMs = Math.max(0, Number(options.detailJitterMs || 0));
  const enriched = Array.from({ length: candidates.length });
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const index = cursor;
      cursor += 1;
      if (jitterMs) await delay(Math.round(Math.random() * jitterMs));
      enriched[index] = await hydrateListingDetail(candidates[index], options);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  return enriched.filter(Boolean);
}

async function hydrateListingDetail(listing, options = {}) {
  const parsed = parseCardText(listing.cardText || "");
  const url = normalizeUrl(listing.url);
  if (!url) return { ...listing, ...parsed };
  const result = await withDetailPageAttempts(url, options, async (page) => {
    const details = await readDetailPage(page);
    const seller = extractSellerFromDetails(details, parsed.sellerName);
    const description = extractDescription(details.bodyText, details.metaDescription, parsed.title);
    return {
      ...listing,
      ...parsed,
      sellerName: seller.name || parsed.sellerName,
      sellerId: seller.id || listing.sellerId,
      sellerUrl: seller.url,
      description,
      location: extractLocation(details.bodyText, details.jsonLd, description, details.locationLinks),
      imageUrls: mergeImageUrls(details.imageUrls, listing.imageUrls),
      price: listing.price
    };
  });
  return result.ok ? result.value : { ...listing, ...parsed };
}

async function hydrateStoredListingDetail(listing, options = {}) {
  const url = normalizeUrl(listing.carousell_url || listing.url);
  if (!url) return { ...listing, hydration_error_at: new Date().toISOString() };
  const result = await withDetailPageAttempts(url, options, async (page) => {
    const details = await readDetailPage(page);
    const seller = extractSellerFromDetails(details, listing.seller_name);
    const description = extractDescription(details.bodyText, details.metaDescription, listing.title);
    return {
      ...listing,
      description: description || listing.description || "",
      seller_name: seller.name || listing.seller_name,
      seller_id: seller.id || listing.seller_id,
      seller_url: seller.url || listing.seller_url || "",
      location: extractLocation(details.bodyText, details.jsonLd, description, details.locationLinks) || listing.location || "",
      current_price: listing.display_price || listing.current_price,
      price_source: "card",
      image_urls: mergeImageUrls(details.imageUrls, listing.image_urls),
      details_scraped_at: new Date().toISOString(),
      scraped_at: new Date().toISOString()
    };
  });
  return result.ok ? result.value : { ...listing, hydration_error_at: new Date().toISOString() };
}

function resolveAnchorLimit(options = {}) {
  const configured = Number(options.anchorLimit || options.cardLimit || 0);
  if (Number.isFinite(configured) && configured > 0) return configured;
  if (options.limit === "all" || options.limit === Infinity) return 500;
  const limit = Number(options.limit || 80);
  return Number.isFinite(limit) && limit > 0 ? Math.max(80, limit) : 500;
}

function extractSellerFromDetails(details, fallbackName = "") {
  const links = details.profileLinks || [];
  const candidate = links.find((link) => {
    const name = cleanSellerName(link.text);
    return name && !/carousell|help|support|login|signup/i.test(name);
  });
  if (candidate) {
    const name = cleanSellerName(candidate.text);
    return { name, id: name ? `carousell-${stableId(name)}` : "", url: candidate.href || "" };
  }
  const text = `${details.jsonLd || ""}\n${details.bodyText || ""}`;
  const usernameMatch = text.match(/"username"\s*:\s*"([^"]+)"/i) || text.match(/"name"\s*:\s*"([^"]+)"/i);
  const name = cleanSellerName(usernameMatch?.[1] || fallbackName);
  return { name, id: name ? `carousell-${stableId(name)}` : "", url: "" };
}

function cleanSellerName(value) {
  return (
    String(value || "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !/^\d/.test(line) && !/followers?|following|reviews?|verified/i.test(line)) || ""
  );
}

export function parseCardText(cardText) {
  const lines = String(cardText)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(buyer protection|instantbuy|chat|like|share|preferred|spotlight|bumped)$/i.test(line));

  const priceIndex = lines.findIndex((line) => /(?:S\$|\$|SGD)\s?[\d,]+/i.test(line));
  const timeIndex = lines.findIndex((line) => parseListedAgeMinutes(line) !== null);
  const sellerName = timeIndex > 0 ? lines[0] : lines[0] && priceIndex > 2 ? lines[0] : "";
  const title = priceIndex > 0 ? lines[priceIndex - 1] : cleanTitle(lines.slice(timeIndex + 1).join("\n"), cardText);
  const condition = priceIndex >= 0 ? lines.slice(priceIndex + 1).find((line) => /new|used|condition|well used|lightly used/i.test(line)) : "";

  return {
    sellerName,
    title,
    condition,
    listedAgeMinutes: timeIndex >= 0 ? parseListedAgeMinutes(lines[timeIndex]) : null
  };
}

function parseListedAgeMinutes(value) {
  const text = String(value || "").toLowerCase();
  if (/just now|seconds? ago|sec ago/.test(text)) return 0;
  const match = text.match(/(\d+)\s*(minute|min|hour|day|week|month|year)s?\s*ago/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit.startsWith("min")) return amount;
  if (unit.startsWith("hour")) return amount * 60;
  if (unit.startsWith("day")) return amount * 1440;
  if (unit.startsWith("week")) return amount * 10080;
  if (unit.startsWith("month")) return amount * 43200;
  if (unit.startsWith("year")) return amount * 525600;
  return null;
}

export function extractDescription(bodyText, metaDescription, title) {
  const lines = String(bodyText || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const descriptionIndex = lines.findIndex((line) => /^description$/i.test(line));
  if (descriptionIndex >= 0) {
    const sectionLines = lines.slice(descriptionIndex + 1);
    const stopIndex = sectionLines.findIndex((line) => /^(meet-up|delivery|payment|seller information|report listing|similar listings|deal method|posted in|description)$/i.test(line));
    const description = cleanDescriptionText((stopIndex >= 0 ? sectionLines.slice(0, stopIndex) : sectionLines).join("\n"), title);
    if (description) return description;
  }

  const titleIndex = lines.findIndex((line) => title && line.toLowerCase() === title.toLowerCase());
  const afterTitle = titleIndex >= 0 ? lines.slice(titleIndex + 1) : lines;
  const stopIndex = afterTitle.findIndex((line) => /^(meet-up|delivery|payment|seller information|report listing|similar listings)$/i.test(line));
  const descriptionLines = (stopIndex >= 0 ? afterTitle.slice(0, stopIndex) : afterTitle)
    .filter((line) => !/^(S\$|\$|SGD)\s?[\d,]+/i.test(line))
    .filter((line) => !/^(brand new|like new|lightly used|well used|heavily used|new)$/i.test(line))
    .filter((line) => !/^\d+ (minute|min|hour|day|week|month|year)s? ago$/i.test(line));
  const fullDescription = cleanDescriptionText(descriptionLines.join("\n"), title);
  if (fullDescription) return fullDescription;

  const meta = String(metaDescription || "").trim();
  return meta && !meta.toLowerCase().includes("carousell") ? cleanDescriptionText(meta, title) : "";
}

export function extractLocation(bodyText = "", jsonText = "", description = "", locationLinks = []) {
  const linkedLocation = extractLocationFromLinks(locationLinks);
  if (linkedLocation) return linkedLocation;

  const jsonLocation = extractLocationFromJson(jsonText);
  if (jsonLocation) return jsonLocation;

  const lines = String(bodyText || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const meetUpIndex = lines.findIndex((line) => /^(meet[-\s]?up|pickup|pick up|self collection)$/i.test(line));
  if (meetUpIndex >= 0) {
    const location = extractLocationAfterHeading(lines, meetUpIndex);
    if (location) return location;
  }

  const dealMethodIndex = lines.findIndex((line) => /^deal method$/i.test(line));
  if (dealMethodIndex >= 0) {
    const meetUpAfterDeal = lines.slice(dealMethodIndex + 1).findIndex((line) => /^meet[-\s]?up$/i.test(line));
    if (meetUpAfterDeal >= 0) {
      const location = extractLocationAfterHeading(lines, dealMethodIndex + 1 + meetUpAfterDeal);
      if (location) return location;
    }
  }

  return extractLocationFromFreeText(description || bodyText);
}

function extractLocationAfterHeading(lines, headingIndex) {
  const stop = /^(delivery|payment|seller information|buyer protection|description|deal method|report listing|similar listings)$/i;
  const locationLines = [];
  for (const line of lines.slice(headingIndex + 1)) {
    if (stop.test(line)) break;
    if (/^(meet[-\s]?up|pickup|pick up|self collection)$/i.test(line)) continue;
    const cleaned = cleanLocation(line);
    if (cleaned) locationLines.push(cleaned);
    if (locationLines.length >= 2) break;
  }
  return cleanLocation(locationLines.join(" "));
}

function extractLocationFromLinks(locationLinks = []) {
  for (const link of locationLinks) {
    if (!/maps|google/i.test(link.href || "")) continue;
    const location = cleanLocation(link.text);
    if (location) return location;
  }
  return "";
}

function extractLocationFromJson(jsonText = "") {
  const text = String(jsonText || "");
  const match = text.match(/"(?:address|location|name)"\s*:\s*"([^"]{3,90})"/i);
  return cleanLocation(match?.[1] || "");
}

function extractLocationFromFreeText(value = "") {
  const source = String(value || "");
  const patterns = [
    /\b(?:self collect|collection|pickup|pick up)\s*(?:at|near|around|from|in)?\s*([^.\n;]{3,90})/i,
    /\b(?:meetup|meet-up|meet up)\s+(?:at|near|around|from|in)?\s*([^.\n;]{3,90})/i,
    /\b(?:deal|dealing)\s+(?:at|near|around|from|in)\s+([^.\n;]{3,90})/i
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    const location = cleanLocation(match?.[1] || "");
    if (location) return location;
  }
  return "";
}

async function readDetailPage(page) {
  return page.evaluate(() => {
    const bodyText = document.body.innerText || "";
    const metaDescription = document.querySelector('meta[name="description"]')?.content || "";
    const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')].map((script) => script.textContent || "").join("\n");
    const profileLinks = [...document.querySelectorAll('a[href^="/u/"], a[href*="/u/"]')].map((anchor) => ({ text: anchor.textContent?.trim() || "", href: anchor.href || "" }));
    const locationLinks = [...document.querySelectorAll('a[href*="google.com/maps"], a[href*="maps.google"], a[href*="/maps/place/"]')].map((anchor) => ({ text: anchor.textContent?.trim() || "", href: anchor.href || "" }));
    const imageUrls = collectPageImageUrls();
    return { bodyText, metaDescription, jsonLd, profileLinks, locationLinks, imageUrls };

    function collectPageImageUrls() {
      const urls = [];
      const add = (value) => {
        if (!value) return;
        for (const candidate of String(value).split(",")) {
          const url = candidate.trim().split(/\s+/)[0].replace(/^["']|["']$/g, "");
          if (url && !urls.includes(url)) urls.push(url);
        }
      };
      document.querySelectorAll("img, source").forEach((image) => {
        add(image.currentSrc);
        add(image.src);
        add(image.srcset);
        add(image.getAttribute("data-src"));
        add(image.getAttribute("data-original"));
        add(image.getAttribute("data-lazy-src"));
      });
      document.querySelectorAll("meta[property='og:image'], meta[name='twitter:image']").forEach((meta) => add(meta.getAttribute("content")));
      document.querySelectorAll("[style*='background']").forEach((element) => {
        const match = String(element.getAttribute("style") || "").match(/url\((["']?)(.*?)\1\)/i);
        add(match?.[2]);
      });
      return urls;
    }
  });
}

function extractImageUrlsFromHtml(html) {
  const source = String(html || "");
  const urls = [];
  const attrPattern = /(?:src|data-src|data-original|data-lazy-src|srcset)=["']([^"']+)["']/gi;
  let match;
  while ((match = attrPattern.exec(source))) {
    const value = decodeHtml(match[1]);
    for (const candidate of value.split(",")) {
      const url = candidate.trim().split(/\s+/)[0];
      if (url) urls.push(url);
    }
  }
  return urls;
}

function mergeImageUrls(...sources) {
  const urls = [];
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    for (const raw of source) {
      const url = normalizeImageUrl(raw);
      if (!url || urls.includes(url)) continue;
      if (EXCLUDED_IMAGE_PATTERN.test(url)) continue;
      urls.push(url);
    }
  }
  return urls.slice(0, 6);
}

function normalizeImageUrl(value) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("/")) return `${CAROUSELL_BASE_URL}${url}`;
  if (/^https?:\/\//i.test(url)) return url;
  return "";
}

function normalizeCondition(value) {
  const text = String(value || "").toLowerCase();
  if (/like new|lightly used/.test(text)) return "like_new";
  if (/brand new|new/.test(text)) return "new";
  if (/well used|used/.test(text)) return "good";
  if (/heavily used|fair/.test(text)) return "fair";
  return "unknown";
}

function cleanDescriptionText(value, title) {
  const escapedTitle = escapeRegExp(title || "");
  return String(value || "")
    .replace(new RegExp(`^Buy\\s+${escapedTitle}\\s+in\\s+Singapore,?\\s*Singapore\\.\\s*`, "i"), "")
    .replace(/^Buy\s+.+?\s+in\s+Singapore,?\s*Singapore\.\s*/i, "")
    .trim();
}

function cleanLocation(value) {
  const text = String(value || "")
    .replace(/\b(?:can deliver|delivery|deliver to|can negotiate|negotiable|chat|dm|pm|read more)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s:,-]+|[\s:,-]+$/g, "")
    .trim();
  if (!text || text.length < 3 || text.length > 90) return "";
  if (/^(singapore|carousell sg|meet-up|delivery|payment|read more)$/i.test(text)) return "";
  if (/^(my place|my convenience|my preferred station)$/i.test(text)) return "";
  return text;
}

function cleanTitle(value, cardText = "") {
  const source = /^(preferred|spotlight|bumped)$/i.test(String(value).trim()) || String(value).trim().length < 8 ? cardText : value || cardText;
  const lines = String(source)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(preferred|spotlight|bumped)$/i.test(line))
    .filter((line) => !/^(buyer protection|instantbuy|chat|like|share)$/i.test(line))
    .filter((line) => !/^S\$\s?[\d,]+/i.test(line))
    .filter((line) => !/^(like new|new|used|well used|brand new)$/i.test(line))
    .filter((line) => !/^\d+ (sec|min|hour|day|week|month)s? ago$/i.test(line));
  return (lines[0] || value).replace(/\s+/g, " ").trim();
}

function inferCategory(value) {
  const text = String(value || "").toLowerCase();
  if (/gpu|rtx|gtx|radeon|graphics/.test(text)) return "graphics card";
  if (/cpu|ryzen|intel|processor/.test(text)) return "processor";
  if (/case|chassis|o11|fractal|lian li/.test(text)) return "pc case";
  if (/keyboard|mouse|monitor|ssd|ram|motherboard|mobo|psu|cooler/.test(text)) return "computers & tech";
  return "general";
}

function looksLikeListing(value, url, priceValue) {
  return Boolean(url?.includes("/p/") || value.listingId || value.itemId || value.sellerId || parsePrice(priceValue));
}

function collectImageUrls(value) {
  const urls = [];
  const visit = (item) => {
    if (!item || urls.length >= 4) return;
    if (typeof item === "string" && /^https?:\/\/.*\.(jpg|jpeg|png|webp)/i.test(item)) urls.push(item);
    if (Array.isArray(item)) item.forEach(visit);
    if (typeof item === "object") Object.values(item).forEach(visit);
  };
  visit(value.images || value.photos || value.media);
  return [...new Set(urls)];
}

function extractStructuredLocation(value) {
  const candidates = [value.location, value.locationName, value.location_name, value.meetupLocation, value.meetup_location, value.areaName, value.area_name, value.address];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const location = cleanLocation(candidate);
      if (location) return location;
    }
    if (candidate && typeof candidate === "object") {
      const location = cleanLocation(firstString(candidate.name, candidate.address, candidate.formattedAddress, candidate.formatted_address, candidate.locationName, candidate.areaName));
      if (location) return location;
    }
  }
  return "";
}

function normalizeUrl(url) {
  if (!url) return "";
  if (url.startsWith("http")) return url;
  if (url.startsWith("/")) return `${CAROUSELL_BASE_URL}${url}`;
  return "";
}

function isCountableScrapeStatus(status) {
  return [SCRAPE_STATUSES.SUCCESS, SCRAPE_STATUSES.PARTIAL, SCRAPE_STATUSES.LOW_RESULTS, SCRAPE_STATUSES.ZERO_RESULTS].includes(status);
}

function parsePrice(value) {
  if (typeof value === "number") return Math.round(value);
  if (!value) return 0;
  return parseMoney(value).sgd;
}

function firstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim())?.trim();
}

// Avoid a rest array and callback for each object in the page.
function firstNonEmptyString(a, b, c, d) {
  if (typeof a === "string" && a.trim()) return a.trim();
  if (typeof b === "string" && b.trim()) return b.trim();
  if (typeof c === "string" && c.trim()) return c.trim();
  if (typeof d === "string" && d.trim()) return d.trim();
  return "";
}

function stableId(value) {
  let hash = 0;
  for (const char of String(value || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTags(value) {
  return decodeHtml(String(value || "").replace(/<[^>]*>/g, " "));
}

function decodeHtml(value) {
  const text = String(value);
  if (!text.includes("&")) return text;
  // Keep the existing order for nested entities.
  const decoded = text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  if (!/&(#x2F|#39|lt|gt);/.test(decoded)) return decoded;
  return decoded.replaceAll("&#x2F;", "/").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}
