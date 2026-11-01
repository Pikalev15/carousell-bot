// Repeatable browser audit of the isolated prototype, no production backend.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const output = process.env.UI_STRESS_OUTPUT || '/home/pehNAS/AI/Runtime/carousell-bot/ui-stress';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const results = [];
const measure = () => {
  const visible = el => el.checkVisibility({ checkVisibilityCSS: true });
  const active = document.querySelector('.view.active');
  const overflow = [...active.querySelectorAll('*')].filter(visible).filter(el => {
    const r = el.getBoundingClientRect();
    return r.right > innerWidth + 2 || r.left < -2;
  }).slice(0, 15).map(el => ({ tag: el.tagName, class: el.className, text: el.textContent.trim().slice(0, 85), left: Math.round(el.getBoundingClientRect().left), right: Math.round(el.getBoundingClientRect().right) }));
  const clips = [...active.querySelectorAll('strong,.title,.price,a,h3')].filter(visible).filter(el => el.scrollWidth > el.clientWidth + 2).slice(0, 10).map(el => ({ class: el.className, text: el.textContent.slice(0, 100), width: el.clientWidth, scroll: el.scrollWidth, overflow: getComputedStyle(el).overflow, title: el.title }));
  return { documentWidth: document.documentElement.scrollWidth, width: innerWidth, overflow, clips, cards: active.querySelectorAll('.card').length, text: active.innerText.slice(0, 220) };
};
for (const mode of ['demo', 'worst', 'empty', 'one', 'huge', 'error', 'partial-error']) {
  for (const width of [320, 1280, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`http://127.0.0.1:43719/?data=${mode}`);
    await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
    for (const view of ['dashboard', 'search', 'listings', 'watchlist', 'activity', 'settings']) {
      await page.locator(`.nav-button[data-view="${view}"]`).click();
      await page.waitForTimeout(70);
      if (view === 'search' && !['error', 'partial-error'].includes(mode)) {
        await page.locator('#search-input').fill('RTX');
        await page.locator('#search-form button[type=submit]').click();
        await page.waitForFunction(() => !document.querySelector('#search-form button[type=submit]').disabled);
      }
      results.push({ mode, width, view, ...await page.evaluate(measure) });
      if (['demo', 'worst'].includes(mode)) await page.screenshot({ path: `${output}/${mode}-${width}-${view}.png` });
    }
  }
}
// Focused checks include the live extension scripts, not just the base app renderer.
await page.setViewportSize({ width: 320, height: 900 });
await page.goto('http://127.0.0.1:43719/?data=worst');
await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
await page.locator('.nav-button[data-view="listings"]').click();
await page.locator('#listing-list [data-view-listing="1"]').click();
await page.locator('#details-modal').waitFor({ state: 'visible' });
const modal = await page.locator('#details-modal').evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, title: document.querySelector('#details-title').textContent, close: document.querySelector('#details-close').getBoundingClientRect().toJSON(), rows: [...el.querySelectorAll('.detail-grid p')].map(p => ({ text: p.textContent.trim().slice(0, 150), width: p.clientWidth, scroll: p.scrollWidth })) }));
await page.screenshot({ path: `${output}/worst-320-details.png` });
await page.locator('#details-close').click({ force: true });
const fallbacks = await page.locator('#listing-list .listing-visual.empty').allTextContents();
const bodyText = await page.locator('#listing-list').innerText();
assert(bodyText.includes('<b>RTX 3080</b> &amp; original box'), 'User markup must render as text');
assert.equal(await page.locator('#listing-list .listing-main b').count(), 0);
await page.locator('.nav-button[data-view="settings"]').click();
const mobileDisplayControlsVisible = await page.locator('#settings-theme-toggle').isVisible() && await page.locator('#settings-density-toggle').isVisible();
assert(mobileDisplayControlsVisible);
await page.locator('.nav-button[data-view="listings"]').click();
await page.setViewportSize({ width: 1280, height: 900 });
await page.locator('#theme-toggle').click();
await page.setViewportSize({ width: 320, height: 900 });
results.push({ mode: 'worst-light', view: 'listings', width: 320, ...await page.evaluate(measure) });
await page.screenshot({ path: `${output}/worst-320-light.png` });
for (const width of [320, 1280, 2560]) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  for (const view of ['dashboard', 'search', 'listings', 'watchlist', 'activity', 'settings']) {
    await page.locator(`.nav-button[data-view="${view}"]`).click();
    await page.waitForTimeout(70);
    results.push({ mode: 'worst-large-text-light', view, width, ...await page.evaluate(measure) });
  }
}
for (const mode of ['demo', 'worst']) {
  for (const width of [320, 1280, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`http://127.0.0.1:43719/?data=${mode}&view=settings`);
    await page.waitForFunction(() => !document.body.classList.contains('is-loading'));
    await page.locator(width <= 800 ? '#settings-density-toggle' : '#density-toggle').click();
    assert(await page.locator('body').evaluate(el => el.classList.contains('compact-density')));
    for (const view of ['dashboard', 'search', 'listings', 'watchlist', 'activity', 'settings']) {
      await page.locator(`.nav-button[data-view="${view}"]`).click();
      await page.waitForTimeout(70);
      results.push({ mode: `${mode}-compact-light`, view, width, ...await page.evaluate(measure) });
      if (view === 'listings') await page.screenshot({ path: `${output}/${mode}-${width}-compact.png` });
    }
    await page.locator(width <= 800 ? '#settings-density-toggle' : '#density-toggle').click();
  }
}
await page.goto('http://127.0.0.1:43719/?data=huge&view=listings');
await page.waitForFunction(() => document.querySelectorAll('#listing-list .card').length === 48);
assert.equal(await page.locator('#listing-list .card').count(), 48);
await page.locator('[data-render-more="listings"]').click();
assert.equal(await page.locator('#listing-list .card').count(), 96);
await writeFile(`${output}/measurements.json`, JSON.stringify({ results, modal, fallbacks, errors, mobileDisplayControlsVisible, batching: '48 initially, 96 after Show 48 more' }, null, 2));
console.log(JSON.stringify({ cases: results.length, errors, modal, fallbacks, overflowing: results.filter(r => r.overflow.length).map(r => ({ mode: r.mode, width: r.width, view: r.view, first: r.overflow[0] })), clipped: results.filter(r => r.clips.length).map(r => ({ mode: r.mode, width: r.width, view: r.view, clips: r.clips })) }, null, 2));
await browser.close();
assert.deepEqual(errors, []);
assert(modal.scroll <= modal.width + 1, 'Listing details must fit the dialog');
assert.deepEqual(results.filter(r => r.overflow.length).map(r => `${r.mode}/${r.width}/${r.view}`), [], 'Views must have no horizontal overflow');
