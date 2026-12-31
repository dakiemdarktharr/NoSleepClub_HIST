// The smallest phones, in all six languages: nothing runs off the screen and the main button of each view can be used.
// WebGL stays off: the book shows its still pictures and the map its notice, with the same layout around them.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173', { hostname } = new URL(base);
const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--disable-software-rasterizer'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
const MAIN = { '/': '.cover-foot .primary', '/walk/end': '.last-actions .primary', '/camera': '.camera-start', '/teach': '.camera-start', '/map': '.map-submit' };
const jobs = [[320, 568], [360, 640]].flatMap(size => ['en', 'ko', 'zh', 'ja', 'ru', 'vi'].map(locale => [size, locale])), failures = []; let checked = 0;
async function visit([width, height], locale) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route(url => url.hostname !== hostname, route => route.abort());
  await context.route('**/api/rpc', route => route.fulfill({ status: 503, json: { error: 'No room in this check' } }));
  await context.addInitScript(value => localStorage.setItem('hist-locale-v1', value), locale);
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  for (const [path, main] of Object.entries(MAIN)) try {
    await page.goto(base + path, { waitUntil: 'domcontentloaded' }); await page.locator(main).waitFor(); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(300);
    const found = await page.evaluate(main => {
      const button = document.querySelector('.menu-button').getBoundingClientRect(), target = document.querySelector(main);
      const first = target.getBoundingClientRect(), box = document.querySelector('.map-search-sheet')?.getBoundingClientRect();
      if (!box) target.scrollIntoView({ block: 'center', behavior: 'instant' });
      const at = target.getBoundingClientRect(), top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      return { page: document.documentElement.scrollWidth, menu: [button.width, button.height, button.right], whole: !box || first.bottom <= box.bottom, onTop: target.contains(top) };
    }, main);
    assert.ok(found.page <= width, `the page is ${found.page} px wide`); assert.ok(found.menu[2] <= width - 8, `the menu button ends at ${Math.round(found.menu[2])} px`);
    assert.ok(found.menu[0] >= 44 && found.menu[1] >= 44, `the menu button is ${found.menu.slice(0, 2).map(Math.round)} px`);
    assert.ok(found.whole && found.onTop, 'the main button is hidden'); assert.ok((await page.locator('.menu-button').ariaSnapshot()).match(/button "\S/), 'the menu button has no name'); checked++;
  } catch (error) { failures.push(`${width} px, ${locale}, ${path}: ${error.message.split('\n')[0]}`); }
  await context.close();
}
await Promise.all(Array.from({ length: 3 }, async () => { while (jobs.length) await visit(...jobs.shift()); }));
await browser.close(); console.log(JSON.stringify({ checked, failures }, null, 2)); if (failures.length) process.exitCode = 1;
