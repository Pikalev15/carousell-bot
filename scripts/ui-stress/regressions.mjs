import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
page.setDefaultTimeout(3000);
const failures = [];
async function check(name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message}`); }
}
async function open(data, view, width = 320) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`http://127.0.0.1:43719/?data=${data}&view=${view}`);
  await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
  await page.waitForTimeout(100);
}
const card = id => page.locator('#listing-list .card').filter({ has: page.locator(`[data-view-listing="${id}"]`) });
try {
  await check('1: partial API failure keeps successful dashboard data', async () => {
    await open('partial-error', 'dashboard');
    assert.match(await page.locator('#stats').innerText(), /Listings\s+7/);
    assert.match(await page.locator('#load-status').innerText(), /benchmark/i);
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (url, options) => String(url).includes('/api/training/benchmark')
        ? Promise.resolve(Response.json({ precision: 95 })) : original(url, options);
    });
    await page.locator('#refresh').click();
    await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
    assert.equal(await page.locator('#load-status').isVisible(), false, 'Successful refresh clears the failure notice');
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (url, options) => String(url).includes('/api/filters/stats')
        ? Promise.resolve(Response.json({ error: 'Stats unavailable' }, { status: 503 })) : original(url, options);
    });
    await page.locator('#refresh').click();
    await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
    assert.match(await page.locator('#stats').innerText(), /Listings\s+7/, 'Failed refresh keeps previous successful data');
  });
  await check('2: desktop search controls fit before focus or horizontal scrolling', async () => {
    await open('demo', 'search', 1280);
    const fits = await page.locator('#search-form').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && [...el.children].every(child => child.getBoundingClientRect().right <= innerWidth));
    assert(fits);
  });
  await check('3: long listing text and actions fit mobile cards', async () => {
    await open('worst', 'listings');
    const spill = await card(1).evaluate(el => [...el.querySelectorAll('.card-header,.listing-main,.listing-meta span,.price-row,.score-strip,.card-actions > button')].filter(e => e.getClientRects().length).filter(e => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).map(e => e.className));
    assert.deepEqual(spill, []);
  });
  await check('4: detail dialog has no horizontal overflow', async () => {
    await card(1).locator('[data-view-listing]').click();
    await page.locator('#details-modal').waitFor({ state: 'visible' });
    const size = await page.locator('#details-modal').evaluate(el => [el.scrollWidth, el.clientWidth]);
    assert(size[0] <= size[1] + 1, size.join(' > '));
  });
  await check('5: email settings fit both ordinary and long addresses', async () => {
    for (const mode of ['demo', 'worst']) {
      await open(mode, 'settings');
      const fits = await page.locator('#digest-email-status').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth);
      assert(fits, mode);
    }
  });
  await check('6: mobile display controls work and stay synchronized', async () => {
    await open('worst', 'settings');
    const before = await page.locator('html').getAttribute('data-theme');
    await page.locator('#settings-theme-toggle').click();
    assert.notEqual(await page.locator('html').getAttribute('data-theme'), before);
    const pressed = await page.locator('[data-theme-toggle]').evaluateAll(elements => elements.map(e => e.getAttribute('aria-pressed')));
    assert.equal(new Set(pressed).size, 1);
    await page.locator('#settings-density-toggle').click();
    assert(await page.locator('body').evaluate(el => el.classList.contains('compact-density')));
    await page.locator('#settings-density-toggle').click();
  });
  await check('7: missing photos keep a stable image track', async () => {
    for (const width of [320, 1280]) {
      await open('worst', 'listings', width);
      assert.equal(await card(4).locator('.listing-visual.empty').count(), 1);
      assert(await card(4).evaluate(el => el.querySelector('.listing-main').clientWidth >= el.querySelector('.listing-visual').clientWidth));
    }
  });
  await check('8: missing condition has useful detail copy', async () => {
    await open('worst', 'listings');
    await card(4).locator('[data-view-listing]').click();
    await page.locator('#details-modal').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#details-body .detail-grid p').filter({ hasText: /^Condition/ }).locator('span').innerText(), 'Not listed');
  });
  await check('9: broken photos preserve the whole emoji initial', async () => {
    await open('worst', 'listings');
    await card(3).scrollIntoViewIfNeeded();
    await card(3).locator('.listing-visual.empty').waitFor();
    assert.equal((await card(3).locator('.listing-visual.empty').innerText()).trim(), '🦊');
  });
  await check('10: exactly one day uses the singular', async () => {
    assert.match(await card(1).locator('.listing-meta').innerText(), /\b1 day\b/);
    assert.doesNotMatch(await card(1).locator('.listing-meta').innerText(), /1 days/);
  });
  await check('11: local input forms expose matching length budgets', async () => {
    await open('worst', 'settings');
    for (const [selector, max] of [['#filter-form [name=phrase]', 200], ['#filter-form [name=reason]', 500], ['#watchlist-form [name=query]', 200], ['#watchlist-form [name=category]', 120], ['#price-target-form [name=query]', 200]]) {
      assert.equal(await page.locator(selector).getAttribute('maxlength'), String(max), selector);
    }
  });
} finally { await browser.close(); }
assert.deepEqual(failures, [], `Unfixed findings: ${failures.join(', ')}`);
