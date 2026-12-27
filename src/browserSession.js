import { withBrowserSlot } from "./browserLimiter.js";
import { CHALLENGE_PATTERN_SOURCE, CHALLENGE_WEAK_PATTERN_SOURCE, LOGIN_INTERSTITIAL_PATTERN_SOURCE, classifyScrapeError } from "./scrapePageDiagnostics.js";
import { SCRAPE_STATUSES } from "./scrapeResult.js";

const DEFAULT_LOCALE = "en-SG";
const DEFAULT_TIMEZONE = "Asia/Singapore";
const DEFAULT_VIEWPORT = Object.freeze({ width: 1366, height: 768 });
const BLOCKED_RESOURCE_PATTERN = /\.(?:woff2?|ttf|otf|mp4|m4v|webm|mov)(?:\?|$)|(?:google-analytics|googletagmanager|doubleclick|facebook\.net|hotjar|clarity\.ms|segment\.(?:io|com)|mixpanel|amplitude|sentry\.io|bugsnag|newrelic|nr-data)/i;

const BROWSER_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--disable-dev-shm-usage",
  "--disable-features=Translate,MediaRouter,OptimizationHints",
  "--blink-settings=imagesEnabled=false",
  "--no-first-run",
  "--no-default-browser-check",
  "--lang=en-SG",
  "--no-sandbox"
];

export const STEALTH_INIT_SCRIPT = `(() => {
  const define = (target, prop, getter) => {
    try {
      Object.defineProperty(target, prop, { configurable: true, enumerable: true, get: getter });
    } catch {}
  };
  const WEBGL_VENDOR = "Google Inc. (Intel)";
  const WEBGL_RENDERER = "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)";

  define(Navigator.prototype, "webdriver", () => undefined);
  define(Navigator.prototype, "platform", () => "Win32");
  define(Navigator.prototype, "language", () => "en-SG");
  define(Navigator.prototype, "languages", () => Object.freeze(["en-SG", "en-US", "en"]));
  define(Navigator.prototype, "vendor", () => "Google Inc.");
  define(Navigator.prototype, "hardwareConcurrency", () => 8);
  define(Navigator.prototype, "deviceMemory", () => 8);

  try {
    if (navigator.userAgentData) {
      define(navigator.userAgentData, "platform", () => "Windows");
      define(navigator.userAgentData, "mobile", () => false);
    }
  } catch {}

  try {
    if (!navigator.plugins || navigator.plugins.length === 0) {
      const pluginNames = ["PDF Viewer", "Chrome PDF Viewer", "Chromium PDF Viewer", "Microsoft Edge PDF Viewer", "WebKit built-in PDF"];
      const plugins = pluginNames.map((name) => ({ name, filename: "internal-pdf-viewer", description: "Portable Document Format" }));
      define(Navigator.prototype, "plugins", () => plugins);
      define(Navigator.prototype, "mimeTypes", () => [{ type: "application/pdf", suffixes: "pdf", description: "Portable Document Format" }]);
    }
  } catch {}

  try {
    if (navigator.permissions && typeof navigator.permissions.query === "function") {
      const originalQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (parameters) => {
        if (parameters && parameters.name === "notifications") {
          return Promise.resolve({ state: Notification.permission, onchange: null });
        }
        return originalQuery(parameters);
      };
    }
  } catch {}

  try {
    if (!window.chrome) window.chrome = {};
    if (!window.chrome.runtime) window.chrome.runtime = {};
    if (!window.chrome.csi) window.chrome.csi = () => ({});
    if (!window.chrome.loadTimes) window.chrome.loadTimes = () => ({});
    if (!window.chrome.app) window.chrome.app = { isInstalled: false };
  } catch {}

  try {
    const patchWebGL = (proto) => {
      if (!proto || typeof proto.getParameter !== "function") return;
      const originalGetParameter = proto.getParameter;
      proto.getParameter = function getParameter(parameter) {
        if (parameter === 37445) return WEBGL_VENDOR;
        if (parameter === 37446) return WEBGL_RENDERER;
        return originalGetParameter.apply(this, arguments);
      };
    };
    patchWebGL(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
    patchWebGL(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
  } catch {}

  try {
    const originalHasFocus = document.hasFocus.bind(document);
    document.hasFocus = () => true || originalHasFocus();
  } catch {}
})();`;

let sharedBrowser = null;
let sharedBrowserPromise = null;
let sharedContext = null;
let sharedContextPromise = null;
let sharedContextUsers = 0;
let rotateSharedContextWhenIdle = false;
let cleanupHooksInstalled = false;

export function buildUserAgent(browserVersion = "") {
  const major = Number(String(browserVersion || "").split(".")[0]) || 149;
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function contextOptions(browser, options = {}) {
  const userAgent = options.userAgent || buildUserAgent(browser.version?.());
  return {
    userAgent,
    locale: options.locale || DEFAULT_LOCALE,
    timezoneId: options.timezoneId || DEFAULT_TIMEZONE,
    viewport: options.viewport || DEFAULT_VIEWPORT,
    screen: options.viewport || DEFAULT_VIEWPORT,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    colorScheme: "light",
    reducedMotion: "no-preference",
    extraHTTPHeaders: {
      "Accept-Language": "en-SG,en-US;q=0.9,en;q=0.8",
      "Upgrade-Insecure-Requests": "1",
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": "\"Windows\""
    }
  };
}

async function importPlaywright() {
  try {
    return await import("playwright");
  } catch {
    throw new Error("playwright is not installed. Run npm install.");
  }
}

export async function getSharedBrowser() {
  if (sharedBrowser?.isConnected?.()) return sharedBrowser;
  if (sharedBrowserPromise) return sharedBrowserPromise;

  sharedBrowserPromise = launchSharedBrowser();
  return sharedBrowserPromise;
}

async function launchSharedBrowser() {
  try {
    const { chromium } = await importPlaywright();
    let browser;
    try {
      browser = await chromium.launch({ headless: true, channel: "chromium", args: BROWSER_ARGS });
    } catch {
      browser = await chromium.launch({ headless: true, args: BROWSER_ARGS });
    }
    sharedBrowser = browser;
    installCleanupHooks();
    browser.on?.("disconnected", () => {
      if (sharedBrowser === browser) {
        sharedBrowser = null;
        sharedBrowserPromise = null;
      }
      sharedContext = null;
      sharedContextPromise = null;
      sharedContextUsers = 0;
      rotateSharedContextWhenIdle = false;
    });
    return browser;
  } catch (error) {
    sharedBrowser = null;
    sharedBrowserPromise = null;
    throw error;
  }
}

async function createStealthContext(browser, options = {}) {
  const context = await browser.newContext(contextOptions(browser, options));
  await context.addInitScript({ content: STEALTH_INIT_SCRIPT });
  return context;
}

async function getSharedContext(options = {}) {
  const browser = await getSharedBrowser();
  if (sharedContext) return { browser, context: sharedContext };
  if (sharedContextPromise) return sharedContextPromise;

  sharedContextPromise = (async () => {
    const context = await createStealthContext(browser, options);
    sharedContext = context;
    context.on?.("close", () => {
      if (sharedContext === context) {
        sharedContext = null;
        sharedContextPromise = null;
      }
    });
    return { browser, context };
  })();
  try {
    return await sharedContextPromise;
  } catch (error) {
    sharedContextPromise = null;
    throw error;
  }
}

async function resetSharedContext() {
  const context = sharedContext;
  sharedContext = null;
  sharedContextPromise = null;
  rotateSharedContextWhenIdle = false;
  if (context) await context.close().catch(() => {});
}

async function releaseSharedContext() {
  sharedContextUsers = Math.max(0, sharedContextUsers - 1);
  if (sharedContextUsers === 0 && rotateSharedContextWhenIdle) {
    await resetSharedContext();
  }
}

export async function markContextChallenged(context) {
  if (!context || context !== sharedContext) return;
  rotateSharedContextWhenIdle = true;
  if (sharedContextUsers === 0) await resetSharedContext();
}

export async function createBrowserPage(options = {}) {
  const freshContext = Boolean(options.freshContext);
  const browser = await getSharedBrowser();
  let context;
  let sharedLease = false;

  if (freshContext) {
    context = await createStealthContext(browser, options);
  } else {
    ({ context } = await getSharedContext(options));
    sharedContextUsers += 1;
    sharedLease = true;
  }

  let page;
  try {
    page = await context.newPage();
  } catch (error) {
    if (sharedLease) await releaseSharedContext().catch(() => {});
    else await context.close().catch(() => {});
    throw error;
  }

  if (options.blockResources !== false) {
    const pattern = options.blockedResourcePattern || BLOCKED_RESOURCE_PATTERN;
    await page.route(pattern, (route) => route.abort()).catch(() => {});
  }

  let closed = false;
  return {
    browser,
    context,
    page,
    freshContext,
    async close() {
      if (closed) return;
      closed = true;
      await page.close().catch(() => {});
      if (sharedLease) await releaseSharedContext().catch(() => {});
      else await context.close().catch(() => {});
    }
  };
}

export async function withBrowserPage(options = {}, task) {
  if (typeof options === "function") {
    task = options;
    options = {};
  }
  if (typeof task !== "function") throw new TypeError("task must be a function");
  const session = await createBrowserPage(options);
  try {
    return await task(session.page, session);
  } finally {
    await session.close();
  }
}

export async function closeSharedBrowser() {
  const browserPromise = sharedBrowserPromise;
  const browser = sharedBrowser || await browserPromise?.catch(() => null);
  sharedBrowser = null;
  sharedBrowserPromise = null;
  sharedContext = null;
  sharedContextPromise = null;
  sharedContextUsers = 0;
  rotateSharedContextWhenIdle = false;
  if (browser?.isConnected?.()) await browser.close().catch(() => {});
}

function installCleanupHooks() {
  if (cleanupHooksInstalled) return;
  cleanupHooksInstalled = true;
  process.once("beforeExit", () => {
    closeSharedBrowser().catch(() => {});
  });
  process.once("SIGINT", () => {
    closeSharedBrowser().finally(() => process.exit(130));
  });
  process.once("SIGTERM", () => {
    closeSharedBrowser().finally(() => process.exit(143));
  });
}

export function normalizeAttempts(value, fallback = 2, max = 5) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return fallback;
  return Math.min(max, Math.round(number));
}

function optionNumber(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function retryDelayMs(attempt, options = {}) {
  const base = Math.max(0, optionNumber(options.retryBaseDelayMs ?? options.retryDelayMs, optionNumber(process.env.CAROUSELL_RETRY_BASE_DELAY_MS, 500)));
  const jitter = Math.max(0, optionNumber(options.retryJitterMs, optionNumber(process.env.CAROUSELL_RETRY_JITTER_MS, 120)));
  const cap = Math.max(0, optionNumber(options.maxRetryDelayMs, 15000));
  const exponential = base * 2 ** Math.max(0, attempt - 1);
  const retryAfter = Math.max(0, optionNumber(options.retryAfterMs, 0));
  const delay = Math.max(exponential + Math.random() * jitter, retryAfter);
  return Math.round(Math.min(cap, delay));
}

export function parseRetryAfterMs(response) {
  try {
    const value = response?.headers?.()?.["retry-after"];
    if (!value) return 0;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, Math.min(30000, Math.round(seconds * 1000)));
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return 0;
    return Math.max(0, Math.min(30000, timestamp - Date.now()));
  } catch {
    return 0;
  }
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export async function dismissConsent(page) {
  if (!page) return false;
  try {
    return await page.evaluate(() => {
      const labelPattern = /^(?:accept(?:\s+all)?(?:\s+cookies)?|allow(?:\s+all)?(?:\s+cookies)?|i\s+agree|agree(?:\s+to)?(?:\s+all)?|got\s+it|ok(?:ay)?)$/i;
      const isVisible = (element) => {
        if (!element) return false;
        const style = window.getComputedStyle(element);
        if (!style || style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const buttonText = (element) => String(element.innerText || element.textContent || element.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      const preferredSelectors = [
        "#onetrust-accept-btn-handler",
        '[data-testid*="cookie" i] button',
        '[id*="cookie" i] button',
        '[class*="cookie" i] button',
        'button[aria-label*="accept" i]',
        'button[title*="accept" i]'
      ];
      for (const selector of preferredSelectors) {
        for (const element of document.querySelectorAll(selector)) {
          if (!isVisible(element)) continue;
          const text = buttonText(element);
          if (text && !labelPattern.test(text) && !/accept|allow|agree/i.test(text)) continue;
          element.click();
          return true;
        }
      }
      for (const element of document.querySelectorAll('button, [role="button"], a')) {
        if (!isVisible(element)) continue;
        if (labelPattern.test(buttonText(element))) {
          element.click();
          return true;
        }
      }
      return false;
    });
  } catch {
    return false;
  }
}

function pageStatePredicate({ challengeSource, weakChallengeSource, loginSource, requireContent, minTextLength, contentMode }) {
  const challengePattern = new RegExp(challengeSource, "i");
  const weakChallengePattern = new RegExp(weakChallengeSource, "i");
  const loginPattern = new RegExp(loginSource, "i");
  const bodyText = ((document.body && document.body.innerText) || "").trim();
  const text = `${document.title || ""}\n${bodyText}`.trim();
  const challengeFrame = Boolean(document.querySelector('iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="challenge" i], iframe[title*="challenge" i], iframe[src*="turnstile" i], #challenge-form, #px-captcha, [id*="captcha" i]'));
  if (challengeFrame) return "challenge";
  if (challengePattern.test(text)) return "challenge";
  if (loginPattern.test(text)) return "login";

  const contentReady = contentMode === "search"
    ? Boolean(document.querySelector('a[href*="/p/"], script#__NEXT_DATA__'))
    : bodyText.length >= minTextLength || Boolean(document.querySelector('script[type="application/ld+json"], h1'));
  if (contentReady) return "content";
  if (weakChallengePattern.test(text)) return "challenge";

  const labels = /^(?:accept(?:\s+all)?(?:\s+cookies)?|allow(?:\s+all)?(?:\s+cookies)?|i\s+agree|agree(?:\s+to)?(?:\s+all)?|got\s+it|ok(?:ay)?)$/i;
  const consentTarget = Array.from(document.querySelectorAll('button, [role="button"], a')).find((element) => {
    if (!labels.test(String(element.innerText || element.textContent || element.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim())) return false;
    const style = window.getComputedStyle(element);
    if (!style || style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  if (consentTarget || document.querySelector("#onetrust-accept-btn-handler")) return "consent";
  if (!requireContent && document.readyState === "complete" && bodyText.length > 80) return "settled";
  return false;
}

export async function waitForPageOutcome(page, options = {}) {
  const timeout = Math.max(50, optionNumber(options.timeout, 8000));
  const deadline = Date.now() + timeout;
  const requireContent = Boolean(options.requireContent);
  const minTextLength = Math.max(0, optionNumber(options.minTextLength, 0));
  const contentMode = options.contentMode === "search" ? "search" : "detail";

  for (let pass = 0; pass < 3; pass += 1) {
    const remaining = Math.max(0, deadline - Date.now());
    if (remaining <= 0) return "timeout";
    const state = await page.waitForFunction(pageStatePredicate, {
      challengeSource: CHALLENGE_PATTERN_SOURCE,
      weakChallengeSource: CHALLENGE_WEAK_PATTERN_SOURCE,
      loginSource: LOGIN_INTERSTITIAL_PATTERN_SOURCE,
      requireContent,
      minTextLength,
      contentMode
    }, { timeout: remaining, polling: 100 }).then((handle) => handle.jsonValue()).catch(() => "timeout");
    if (state === "consent" && pass === 0) {
      const dismissed = await dismissConsent(page);
      if (dismissed) continue;
    }
    return state;
  }
  return "timeout";
}

export async function waitForSearchOutcome(page, options = {}) {
  return waitForPageOutcome(page, {
    timeout: optionNumber(options.timeout, 8000),
    requireContent: false,
    minTextLength: 0,
    contentMode: "search"
  });
}

export async function waitForDetailOutcome(page, options = {}) {
  return waitForPageOutcome(page, {
    timeout: optionNumber(options.timeout, 6000),
    requireContent: false,
    minTextLength: 250,
    contentMode: "detail"
  });
}

export async function pageHasChallenge(page) {
  try {
    return await page.evaluate(({ challengeSource, weakChallengeSource, loginSource }) => {
      const challengePattern = new RegExp(challengeSource, "i");
      const weakChallengePattern = new RegExp(weakChallengeSource, "i");
      const loginPattern = new RegExp(loginSource, "i");
      const text = `${document.title || ""}\n${document.body?.innerText || ""}\n${location.href}`;
      if (challengePattern.test(text)) return true;
      if (loginPattern.test(text)) return true;
      if (document.querySelector('iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="challenge" i], iframe[title*="challenge" i], iframe[src*="turnstile" i], #challenge-form, #px-captcha, [id*="captcha" i]')) return true;
      const hasContent = Boolean(document.querySelector('a[href*="/p/"], script#__NEXT_DATA__, script[type="application/ld+json"], h1'));
      return !hasContent && weakChallengePattern.test(text);
    }, {
      challengeSource: CHALLENGE_PATTERN_SOURCE,
      weakChallengeSource: CHALLENGE_WEAK_PATTERN_SOURCE,
      loginSource: LOGIN_INTERSTITIAL_PATTERN_SOURCE
    });
  } catch {
    return false;
  }
}

export async function expandReadMoreSections(page, options = {}) {
  const maxSections = Math.max(1, Math.min(12, optionNumber(options.limit, 6)));
  const readMore = page.getByText(/^Read more$/i);
  const count = await readMore.count().catch(() => 0);
  const total = Math.min(count, maxSections);
  for (let index = 0; index < total; index += 1) {
    const target = readMore.nth(index);
    if (!(await target.isVisible().catch(() => false))) continue;
    const before = await page.evaluate(() => (document.body?.innerText || "").length).catch(() => 0);
    const clicked = await target.click({ timeout: 1500 }).then(() => true).catch(() => false);
    if (!clicked) continue;
    await page.waitForFunction((baseline) => (document.body?.innerText || "").length > baseline, before, { timeout: 300, polling: 50 }).catch(() => {});
  }
}

const DETAIL_RETRY_STATUSES = new Set([
  SCRAPE_STATUSES.BLOCKED,
  SCRAPE_STATUSES.TIMEOUT,
  SCRAPE_STATUSES.NETWORK_ERROR
]);

async function attemptDetailPage(url, options, handler) {
  const session = await createBrowserPage({
    freshContext: Boolean(options.freshContext),
    blockResources: options.blockResources !== false,
    userAgent: options.userAgent
  });
  const { page, context } = session;
  try {
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: Math.max(50, optionNumber(options.detailNavigationTimeoutMs ?? options.navigationTimeoutMs, 18000))
    });
    const httpStatus = response?.status?.() ?? null;
    const retryAfterMs = parseRetryAfterMs(response);
    if (httpStatus && [403, 429].includes(httpStatus)) {
      await markContextChallenged(context);
      return { ok: false, retryable: true, error: new Error(`Bot challenge detected (HTTP ${httpStatus})`), retryAfterMs, httpStatus };
    }
    if (httpStatus && httpStatus >= 500) {
      return { ok: false, retryable: true, error: new Error(`HTTP ${httpStatus}`), retryAfterMs, httpStatus };
    }

    const outcome = await waitForDetailOutcome(page, {
      timeout: Math.max(50, optionNumber(options.detailWaitTimeoutMs ?? options.waitTimeoutMs, 6000))
    });
    if (outcome === "consent" || outcome === "login") {
      await markContextChallenged(context);
      return { ok: false, retryable: true, error: new Error("Consent or login page detected"), retryAfterMs, httpStatus };
    }
    if (outcome === "challenge" || await pageHasChallenge(page)) {
      await markContextChallenged(context);
      return { ok: false, retryable: true, error: new Error("Bot challenge detected"), retryAfterMs, httpStatus };
    }

    await dismissConsent(page);
    await expandReadMoreSections(page);

    if (await pageHasChallenge(page)) {
      await markContextChallenged(context);
      return { ok: false, retryable: true, error: new Error("Bot challenge detected"), retryAfterMs, httpStatus };
    }

    const value = await handler(page, { response, httpStatus });
    return { ok: true, value, httpStatus };
  } catch (error) {
    const status = classifyScrapeError(error);
    const retryable = DETAIL_RETRY_STATUSES.has(status);
    if (status === SCRAPE_STATUSES.BLOCKED) await markContextChallenged(context);
    return { ok: false, retryable, error, retryAfterMs: 0 };
  } finally {
    await session.close().catch(() => {});
  }
}

export async function withDetailPageAttempts(url, options = {}, handler) {
  if (typeof handler !== "function") throw new TypeError("handler must be a function");
  const maxAttempts = normalizeAttempts(options.maxAttempts ?? options.detailMaxAttempts, 2, 5);
  let lastResult = { ok: false, retryable: false, error: new Error("Listing detail scrape failed"), attempts: 0 };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await withBrowserSlot(() => attemptDetailPage(url, {
      ...options,
      freshContext: attempt > 1 || Boolean(options.freshContext),
      attempt
    }, handler));
    lastResult = { ...result, attempts: attempt };
    if (result.ok) return lastResult;
    if (!result.retryable || attempt === maxAttempts) break;
    await delay(retryDelayMs(attempt, {
      ...options,
      retryAfterMs: result.retryAfterMs || 0
    }));
  }
  return lastResult;
}
