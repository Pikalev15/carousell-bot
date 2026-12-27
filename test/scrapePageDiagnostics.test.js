import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPageSnapshot,
  classifyScrapeStatus,
  detectChallengePage,
  detectConsentPage,
  detectLayoutChange,
  parserLabel,
  validateSearchPage
} from "../src/scrapePageDiagnostics.js";
import { SCRAPE_STATUSES } from "../src/scrapeResult.js";

test("detects challenge pages with multiple signals", () => {
  const snapshot = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "Security check",
    body_text: "Please verify that you are not a robot. Unusual traffic detected.",
    anchors_found: 0,
    next_data_found: false,
    html: "<html><body>captcha</body></html>"
  });

  assert.equal(detectChallengePage(snapshot), true);
  assert.equal(validateSearchPage(snapshot).challenge_detected, true);
  assert.equal(classifyScrapeStatus(snapshot, []), SCRAPE_STATUSES.BLOCKED);
});

test("detects consent and login interstitial pages", () => {
  const snapshot = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/ssd",
    final_url: "https://www.carousell.sg/login",
    page_title: "Log in",
    body_text: "Log in to continue. Continue with Google.",
    anchors_found: 0,
    next_data_found: false,
    html: "<html><body>login</body></html>"
  });

  assert.equal(detectConsentPage(snapshot), true);
  assert.equal(classifyScrapeStatus(snapshot, []), SCRAPE_STATUSES.BLOCKED);
});

test("detects layout change when search structure is missing", () => {
  const snapshot = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/rtx%203070",
    final_url: "https://www.carousell.sg/search/rtx%203070",
    page_title: "Carousell",
    body_text: "Welcome",
    anchors_found: 0,
    next_data_found: false,
    expected_search_structure: false,
    html: "<html><body>Welcome to a new shell</body></html>"
  });

  assert.equal(detectLayoutChange(snapshot), true);
  assert.equal(classifyScrapeStatus(snapshot, []), SCRAPE_STATUSES.LAYOUT_CHANGED);
});

test("distinguishes a valid zero-result page from scraper failure", () => {
  const snapshot = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/nonexistent-keyword",
    final_url: "https://www.carousell.sg/search/nonexistent-keyword",
    page_title: "Search results",
    body_text: "No results found. Try a different search keyword.",
    anchors_found: 0,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script><main>No results found</main>'
  });

  const validation = validateSearchPage(snapshot);
  assert.equal(validation.valid, true);
  assert.equal(classifyScrapeStatus(snapshot, []), SCRAPE_STATUSES.ZERO_RESULTS);
});

test("classifies normal pages and parser label", () => {
  const snapshot = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/ssd",
    final_url: "https://www.carousell.sg/search/ssd",
    page_title: "SSD listings",
    body_text: "Sort by Recent Filter Buyer Protection",
    anchors_found: 3,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script><a href="/p/test-123">SSD</a>'
  });

  assert.equal(validateSearchPage(snapshot).valid, true);
  assert.equal(classifyScrapeStatus(snapshot, [{ title: "SSD" }]), SCRAPE_STATUSES.SUCCESS);
  assert.equal(parserLabel(snapshot), "DOM + Next data");
});

test("detects newer challenge interstitials without flagging challenge words in real listings", () => {
  const interstitial = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "Just a moment...",
    body_text: "Checking your browser before accessing. Press & hold to verify you are human.",
    anchors_found: 0,
    next_data_found: false,
    html: "<html><body>Just a moment...</body></html>"
  });
  assert.equal(detectChallengePage(interstitial), true);
  assert.equal(classifyScrapeStatus(interstitial, []), SCRAPE_STATUSES.BLOCKED);

  const challengeFrame = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "Carousell",
    body_text: "Carousell",
    anchors_found: 0,
    next_data_found: true,
    challenge_frame: true,
    html: '<script id="__NEXT_DATA__">{}</script>'
  });
  assert.equal(detectChallengePage(challengeFrame), true);

  const blockedBlank = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "",
    body_text: "Blocked",
    anchors_found: 0,
    next_data_found: false,
    html: "<html><body>Blocked</body></html>"
  });
  assert.equal(detectChallengePage(blockedBlank), true);

  const realListings = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/robot%20vacuum",
    final_url: "https://www.carousell.sg/search/robot%20vacuum",
    page_title: "Search results",
    body_text: "Sort by Recent Filter Buyer Protection Robot vacuum cleaner S$99",
    anchors_found: 2,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script><a href="/p/robot-123">Robot vacuum S$99</a>'
  });
  assert.equal(detectChallengePage(realListings), false);
  assert.equal(validateSearchPage(realListings).valid, true);
  assert.equal(classifyScrapeStatus(realListings, [{ title: "Robot vacuum" }]), SCRAPE_STATUSES.SUCCESS);
});

test("ignores cookie footer links on valid searches but blocks login and consent interstitials", () => {
  const footerWithResults = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/ssd",
    final_url: "https://www.carousell.sg/search/ssd",
    page_title: "SSD listings",
    body_text: "Sort by Recent Filter Buyer Protection SSD S$80 Cookie Policy Privacy Settings",
    anchors_found: 2,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script><a href="/p/ssd-1">SSD S$80</a>'
  });
  assert.equal(detectConsentPage(footerWithResults), false);
  assert.equal(classifyScrapeStatus(footerWithResults, [{ title: "SSD" }]), SCRAPE_STATUSES.SUCCESS);

  const zeroResultsWithCookieBanner = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/none",
    final_url: "https://www.carousell.sg/search/none",
    page_title: "Search results",
    body_text: "We use cookies. Accept all cookies. No results found. Try a different search keyword.",
    anchors_found: 0,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script><main>No results found</main>'
  });
  assert.equal(detectConsentPage(zeroResultsWithCookieBanner), false);
  assert.equal(classifyScrapeStatus(zeroResultsWithCookieBanner, []), SCRAPE_STATUSES.ZERO_RESULTS);

  const loginInterstitial = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/ssd",
    final_url: "https://www.carousell.sg/search/ssd",
    page_title: "Carousell",
    body_text: "Carousell Log in to continue. Continue with Google. Filter",
    anchors_found: 0,
    next_data_found: true,
    html: '<script id="__NEXT_DATA__">{}</script>'
  });
  assert.equal(detectConsentPage(loginInterstitial), true);
  assert.equal(classifyScrapeStatus(loginInterstitial, []), SCRAPE_STATUSES.BLOCKED);
});

test("classifies HTTP challenge and server-error snapshots", () => {
  const forbidden = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "",
    body_text: "",
    anchors_found: 0,
    next_data_found: false,
    http_status: 403,
    html: "<html></html>"
  });
  assert.equal(detectChallengePage(forbidden), true);
  assert.equal(classifyScrapeStatus(forbidden, []), SCRAPE_STATUSES.BLOCKED);

  const serverError = buildPageSnapshot({
    requested_url: "https://www.carousell.sg/search/gpu",
    final_url: "https://www.carousell.sg/search/gpu",
    page_title: "",
    body_text: "",
    anchors_found: 0,
    next_data_found: false,
    http_status: 503,
    html: "<html><body></body></html>"
  });
  assert.equal(classifyScrapeStatus(serverError, []), SCRAPE_STATUSES.NETWORK_ERROR);
});
