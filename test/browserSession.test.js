import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  closeSharedBrowser,
  createBrowserPage,
  dismissConsent,
  retryDelayMs,
  withBrowserPage
} from "../src/browserSession.js";

after(async () => {
  await closeSharedBrowser();
});

test("retry backoff grows exponentially, respects retry-after, and is capped", () => {
  assert.equal(retryDelayMs(1, { retryBaseDelayMs: 100, retryJitterMs: 0 }), 100);
  assert.equal(retryDelayMs(2, { retryBaseDelayMs: 100, retryJitterMs: 0 }), 200);
  assert.equal(retryDelayMs(3, { retryBaseDelayMs: 100, retryJitterMs: 0 }), 400);
  assert.equal(retryDelayMs(1, { retryBaseDelayMs: 100, retryJitterMs: 0, retryAfterMs: 1000 }), 1000);
  assert.equal(retryDelayMs(5, { retryBaseDelayMs: 100, retryJitterMs: 0, maxRetryDelayMs: 500 }), 500);
  assert.equal(retryDelayMs(1, { retryBaseDelayMs: 0, retryJitterMs: 0 }), 0);
});

test("shared browser context applies stealth defaults and isolates retry contexts", async () => {
  await closeSharedBrowser();
  const first = await createBrowserPage({ blockResources: false });
  const second = await createBrowserPage({ blockResources: false });
  const fresh = await createBrowserPage({ freshContext: true, blockResources: false });
  try {
    assert.equal(first.context, second.context);
    assert.notEqual(fresh.context, first.context);
    await first.page.setContent("<html><body><h1>Stealth check</h1></body></html>");
    const fingerprint = await first.page.evaluate(() => {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl");
      const debugInfo = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        webdriver: navigator.webdriver,
        platform: navigator.platform,
        language: navigator.language,
        languages: [...navigator.languages],
        userAgent: navigator.userAgent,
        chrome: typeof window.chrome,
        vendor: navigator.vendor,
        renderer: gl && debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : ""
      };
    });
    assert.equal(fingerprint.webdriver, undefined);
    assert.equal(fingerprint.platform, "Win32");
    assert.equal(fingerprint.language, "en-SG");
    assert.deepEqual(fingerprint.languages, ["en-SG", "en-US", "en"]);
    assert.match(fingerprint.userAgent, /Chrome\/\d+\.0\.0\.0/);
    assert.doesNotMatch(fingerprint.userAgent, /HeadlessChrome/);
    assert.equal(fingerprint.chrome, "object");
    assert.equal(fingerprint.vendor, "Google Inc.");
    assert.match(fingerprint.renderer, /ANGLE \(Intel/);
  } finally {
    await first.close();
    await second.close();
    await fresh.close();
  }
});

test("dismisses a visible cookie consent banner", async () => {
  const dismissed = await withBrowserPage({ blockResources: false }, async (page) => {
    await page.setContent(`
      <html><body>
        <div id="cookie-banner">We use cookies <button onclick="document.getElementById('cookie-banner').remove()">Accept all</button></div>
        <main><h1>Search results</h1></main>
      </body></html>
    `);
    const clicked = await dismissConsent(page);
    await page.waitForFunction(() => !document.getElementById("cookie-banner"));
    return clicked;
  });
  assert.equal(dismissed, true);
});
