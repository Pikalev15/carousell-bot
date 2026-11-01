import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:390,height:844}});
const errors=[];page.on('pageerror',error=>errors.push(error.message));
try {
  await page.goto('http://127.0.0.1:43719/?data=demo');
  await page.waitForFunction(()=>!document.body.classList.contains('is-loading'));
  await page.evaluate(()=>document.fonts.ready);
  assert(await page.evaluate(()=>[...document.fonts].some(font=>font.family==='Inter'&&font.status==='loaded')));
  const ids=await page.locator('#dashboard-pipeline [data-view-listing]').evaluateAll(elements=>elements.map(element=>element.dataset.viewListing));
  assert.equal(new Set(ids).size,ids.length,'Review queue should not repeat the shortlist');
  await page.locator('#browse-listings').focus();await page.keyboard.press('Enter');
  await page.waitForSelector('#listing-list .card');
  assert.equal(await page.locator('.nav-button[aria-current=page]').getAttribute('data-view'),'listings');
  assert(await page.locator('#listings h2').evaluate(element=>document.activeElement===element),'Keyboard route changes should retain a useful focus target');
  await page.locator('.nav-button[data-view=settings]').click();
  const theme=await page.locator('html').getAttribute('data-theme');
  await page.locator('#settings-theme-toggle').click();await page.reload();
  assert.notEqual(await page.locator('html').getAttribute('data-theme'),theme);
  const contrast=await page.locator('#dashboard-search-form button').evaluate(element=>{
    const luminance=color=>{const channels=color.match(/[\d.]+/g).slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;});return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;};
    const style=getComputedStyle(element),a=luminance(style.color),b=luminance(style.backgroundColor);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  assert(contrast>=4.5,`Primary control contrast ${contrast}`);
  await page.emulateMedia({reducedMotion:'reduce'});await page.reload();
  await page.waitForFunction(()=>!document.body.classList.contains('is-loading'));
  assert.equal(await page.evaluate(()=>document.getAnimations().filter(animation=>animation.playState==='running').length),0);
  await page.goto('http://127.0.0.1:43719/?data=huge');
  await page.waitForFunction(()=>!document.body.classList.contains('is-loading'));
  assert.equal(await page.locator('#stats strong').first().innerText(),'1,284');
  assert.deepEqual(errors,[]);
  console.log('PASS: local font, unique review queue, keyboard navigation/focus, persistent theme, reduced motion, grouped counts, no browser errors.');
} finally {await browser.close();}
