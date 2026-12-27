import { SCRAPE_STATUSES } from "./scrapeResult.js";

const CHALLENGE_STRONG_PATTERNS = [
  /captcha/i,
  /security\s+check/i,
  /unusual\s+(?:traffic|activity)/i,
  /verify\s+(?:you|yourself|that\s+you|you(?:'re| are)\s+human|to\s+continue)/i,
  /access\s+(?:to\s+this\s+page\s+)?(?:has\s+been\s+)?denied/i,
  /you\s+(?:have\s+been|are)\s+blocked/i,
  /automated\s+(?:traffic|requests|activity)/i,
  /cloudflare/i,
  /checking\s+(?:your\s+browser|if\s+the\s+site\s+connection\s+is\s+secure)/i,
  /too\s+many\s+requests/i,
  /just\s+a\s+moment/i,
  /press\s*(?:&|and)\s*hold/i,
  /hold\s+to\s+(?:verify|continue|confirm)/i,
  /hcaptcha|recaptcha|turnstile|perimeterx|px-captcha|datadome|kasada|incapsula|imperva/i,
  /human\s+verification/i,
  /suspicious\s+(?:activity|traffic|requests?)/i,
  /request\s+(?:blocked|rejected)/i,
  /rate\s+limit(?:ed)?/i,
  /bot\s+(?:detection|protection|check)/i,
  /enable\s+javascript\s+and\s+cookies/i,
  /ddos\s+(?:protection|guard)/i,
  /challenge\s+(?:required|failed|detected)/i,
  /please\s+try\s+again\s+later/i
];

const CHALLENGE_WEAK_PATTERNS = [
  /blocked/i,
  /robot/i
];

const LOGIN_INTERSTITIAL_PATTERNS = [
  /log\s*in\s+to\s+continue/i,
  /sign\s*in\s+to\s+continue/i,
  /sign\s*up\s+to\s+continue/i,
  /continue\s+with\s+(?:google|facebook|apple|email)/i,
  /create\s+(?:an\s+)?account\s+to\s+continue/i
];

const CONSENT_BANNER_PATTERNS = [
  /accept\s+(?:all\s+)?cookies/i,
  /allow\s+(?:all\s+)?cookies/i,
  /we\s+use\s+cookies/i,
  /cookie\s+(?:settings|preferences|policy|banner|notice|consent)/i,
  /manage\s+(?:cookies|preferences|consent)/i,
  /privacy\s+(?:settings|preferences|consent)/i,
  /consent/i,
  /by\s+continuing.*(?:agree|accept)/i,
  /agree\s+to\s+(?:our\s+)?(?:terms|privacy|cookies)/i
];

export const CHALLENGE_PATTERN_SOURCE = CHALLENGE_STRONG_PATTERNS.map((pattern) => pattern.source).join("|");
export const CHALLENGE_WEAK_PATTERN_SOURCE = CHALLENGE_WEAK_PATTERNS.map((pattern) => pattern.source).join("|");
export const LOGIN_INTERSTITIAL_PATTERN_SOURCE = LOGIN_INTERSTITIAL_PATTERNS.map((pattern) => pattern.source).join("|");

const CHALLENGE_HTML_MARKER_PATTERN = /id=["'](?:challenge-form|px-captcha|cf-chl-widget)[^"']*["']|cf_chl_opt|incapsula-incident/i;
const AUTH_URL_PATTERN = /\/login|\/signup|\/signin|\/users\/sign|\/auth\/|\/oauth|\/account\/login/i;

const VALID_ZERO_PATTERNS = [
  /no\s+(?:results|listings|items)\s+(?:found|yet)?/i,
  /we\s+could(?:n['’]?t| not)\s+find/i,
  /try\s+(?:another|a different)\s+(?:keyword|search)/i,
  /change\s+your\s+search/i
];

const SEARCH_STRUCTURE_PATTERNS = [
  /sort\s+by/i,
  /filter/i,
  /recent/i,
  /search\s+results/i,
  /buyer\s+protection/i,
  /carousell/i
];

export function buildPageSnapshot(input = {}) {
  const html = String(input.html || "");
  const bodyText = compactText(input.body_text ?? input.bodyText ?? "");
  const title = String(input.page_title ?? input.title ?? "").trim();
  const finalUrl = String(input.final_url ?? input.finalUrl ?? input.url ?? "").trim();
  const requestedUrl = String(input.requested_url ?? input.requestedUrl ?? "").trim();
  const anchorsFound = nullableCount(input.anchors_found ?? input.anchorsFound);
  const nextDataFound = input.next_data_found ?? input.nextDataFound;
  const resolvedNextDataFound = nextDataFound === null || nextDataFound === undefined ? htmlHasNextData(html) : Boolean(nextDataFound);
  const expectedSearchStructure = input.expected_search_structure === undefined
    ? hasExpectedSearchStructure({ html, bodyText })
    : Boolean(input.expected_search_structure);
  const validZeroResultHint = VALID_ZERO_PATTERNS.some((pattern) => pattern.test(`${title}\n${bodyText}`));

  return {
    requested_url: requestedUrl,
    final_url: finalUrl,
    page_title: title,
    body_text_sample: bodyText.slice(0, 1000),
    html_length: nullableCount(input.html_length ?? input.htmlLength) ?? html.length,
    anchors_found: anchorsFound,
    next_data_found: resolvedNextDataFound,
    expected_search_structure: expectedSearchStructure,
    redirected_away_from_search: detectSearchRedirect(requestedUrl, finalUrl),
    suspiciously_empty: isSuspiciouslyEmpty({ html, bodyText }) && !(anchorsFound > 0) && !expectedSearchStructure && !validZeroResultHint && !resolvedNextDataFound,
    valid_zero_result_hint: validZeroResultHint,
    challenge_frame: Boolean(input.challenge_frame ?? input.challengeFrame ?? input.challenge_marker ?? input.challengeMarker),
    challenge_marker: Boolean(input.challenge_marker ?? input.challengeMarker ?? CHALLENGE_HTML_MARKER_PATTERN.test(html)),
    http_status: nullableCount(input.http_status ?? input.httpStatus)
  };
}

export function detectChallengePage(snapshot = {}) {
  const httpStatus = Number(snapshot.http_status || 0);
  if ([403, 429].includes(httpStatus)) return true;
  if (snapshot.challenge_frame || snapshot.challenge_marker) return true;
  const text = snapshotText(snapshot);
  if (CHALLENGE_STRONG_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (!CHALLENGE_WEAK_PATTERNS.some((pattern) => pattern.test(text))) return false;
  const anchors = nullableCount(snapshot.anchors_found);
  if (anchors !== null && anchors > 0) return false;
  if (snapshot.valid_zero_result_hint) return false;
  if (snapshot.next_data_found === true && snapshot.expected_search_structure) return false;
  return true;
}

export function detectConsentPage(snapshot = {}) {
  const finalUrl = String(snapshot.final_url || "");
  if (AUTH_URL_PATTERN.test(finalUrl)) return true;
  if ([401, 407].includes(Number(snapshot.http_status || 0))) return true;
  const text = snapshotText(snapshot);
  if (LOGIN_INTERSTITIAL_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (!CONSENT_BANNER_PATTERNS.some((pattern) => pattern.test(text))) return false;

  const anchors = nullableCount(snapshot.anchors_found);
  if (anchors !== null && anchors > 0) return false;
  if (snapshot.valid_zero_result_hint) return false;
  if (snapshot.next_data_found === true && snapshot.expected_search_structure) return false;
  return true;
}

export function detectLayoutChange(snapshot = {}) {
  if (detectChallengePage(snapshot) || detectConsentPage(snapshot)) return false;
  const anchors = nullableCount(snapshot.anchors_found);
  const nextData = snapshot.next_data_found === null || snapshot.next_data_found === undefined ? null : Boolean(snapshot.next_data_found);
  if (snapshot.redirected_away_from_search) return true;
  if (snapshot.suspiciously_empty) return true;
  if (anchors === 0 && nextData === false && !snapshot.expected_search_structure && !snapshot.valid_zero_result_hint) return true;
  return false;
}

export function validateSearchPage(snapshot = {}) {
  const challengeDetected = detectChallengePage(snapshot);
  const consentPageDetected = detectConsentPage(snapshot);
  const layoutChanged = detectLayoutChange(snapshot);
  const anchors = nullableCount(snapshot.anchors_found);
  const hasListings = anchors !== null && anchors > 0;
  const hasExpectedStructure = Boolean(snapshot.expected_search_structure || snapshot.next_data_found || snapshot.valid_zero_result_hint);
  const onSearchRoute = isSearchRoute(snapshot.final_url || snapshot.requested_url);
  const valid = !challengeDetected && !consentPageDetected && !layoutChanged && (hasListings || (onSearchRoute && hasExpectedStructure));

  return {
    valid,
    challenge_detected: challengeDetected,
    consent_page_detected: consentPageDetected,
    layout_changed: layoutChanged,
    reason: challengeDetected ? "challenge" : consentPageDetected ? "consent" : layoutChanged ? "layout_changed" : valid ? "valid_search_page" : "unknown"
  };
}

export function classifyScrapeStatus(snapshot = {}, listings = [], error = null) {
  const validation = validateSearchPage(snapshot);
  const count = Array.isArray(listings) ? listings.length : 0;
  if (validation.challenge_detected) return SCRAPE_STATUSES.BLOCKED;
  if (validation.consent_page_detected) return SCRAPE_STATUSES.BLOCKED;
  if (error && !validation.valid) return classifyScrapeError(error);
  const httpStatus = Number(snapshot.http_status || 0);
  if (httpStatus >= 500 && !validation.valid) return SCRAPE_STATUSES.NETWORK_ERROR;
  if (validation.layout_changed) return SCRAPE_STATUSES.LAYOUT_CHANGED;
  if (!validation.valid) return SCRAPE_STATUSES.LAYOUT_CHANGED;
  if (count === 0) return SCRAPE_STATUSES.ZERO_RESULTS;
  return SCRAPE_STATUSES.SUCCESS;
}

export function classifyScrapeError(error) {
  const text = String(error?.message || error || "").toLowerCase();
  if (/timeout|timed out|navigation timeout/.test(text)) return SCRAPE_STATUSES.TIMEOUT;
  if (/net::|network|econn|enotfound|socket|dns|fetch failed|connection|tls|ssl|http\s*5\d\d|status\s*5\d\d/.test(text)) return SCRAPE_STATUSES.NETWORK_ERROR;
  if (/captcha|challenge|blocked|unusual traffic|access denied|verify|security check|http\s*(?:401|403|429)|too many requests/.test(text)) return SCRAPE_STATUSES.BLOCKED;
  return SCRAPE_STATUSES.FAILED;
}

export function parserLabel(snapshot = {}) {
  const parts = [];
  if (Number(snapshot.anchors_found || 0) > 0) parts.push("DOM");
  if (snapshot.next_data_found) parts.push("Next data");
  return parts.length ? parts.join(" + ") : null;
}

function snapshotText(snapshot = {}) {
  return `${snapshot.page_title || ""}\n${snapshot.body_text_sample || snapshot.body_text || ""}\n${snapshot.final_url || ""}`;
}

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function nullableCount(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number);
}

function htmlHasNextData(html) {
  return /<script[^>]+id=["']__NEXT_DATA__["']/i.test(String(html || ""));
}

function hasExpectedSearchStructure({ html = "", bodyText = "" } = {}) {
  if (SEARCH_STRUCTURE_PATTERNS.some((pattern) => pattern.test(bodyText)) ||
      VALID_ZERO_PATTERNS.some((pattern) => pattern.test(bodyText))) return true;
  // Stop after 5,000 visible characters. A script or style counts as one space.
  const tags = /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]*>/gi;
  let prefix = "";
  let start = 0;
  while (prefix.length < 5000) {
    const match = tags.exec(html);
    prefix += html.slice(start, Math.min(match?.index ?? html.length, start + 5000 - prefix.length));
    if (!match || prefix.length >= 5000) break;
    prefix += " ";
    start = tags.lastIndex;
  }
  const text = `${prefix}\n${bodyText}`;
  return SEARCH_STRUCTURE_PATTERNS.some((pattern) => pattern.test(text)) || VALID_ZERO_PATTERNS.some((pattern) => pattern.test(text));
}

function detectSearchRedirect(requestedUrl, finalUrl) {
  if (!requestedUrl || !finalUrl) return false;
  if (!isSearchRoute(requestedUrl)) return false;
  if (isSearchRoute(finalUrl)) return false;
  try {
    const requested = new URL(requestedUrl);
    const final = new URL(finalUrl);
    return requested.hostname !== final.hostname || !/\/search\//i.test(final.pathname);
  } catch {
    return false;
  }
}

function isSearchRoute(value) {
  try {
    const url = new URL(String(value || ""));
    return /\/search\//i.test(url.pathname) || url.searchParams.has("searchId");
  } catch {
    return /\/search\//i.test(String(value || ""));
  }
}

function isSuspiciouslyEmpty({ html = "", bodyText = "" } = {}) {
  const length = String(html || "").length;
  const textLength = compactText(bodyText).length;
  return length > 0 && length < 1200 && textLength < 80;
}
