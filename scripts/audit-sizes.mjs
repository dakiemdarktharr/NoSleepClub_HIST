// Tablets, phones on their side and windows that change their height: every control stays in reach and the reader keeps their place.
// Needs `npm run build` and `npm run preview`. Map answers are made up; no map service and no room is contacted.
//   AUDIT_URL=http://127.0.0.1:4173 node scripts/audit-sizes.mjs [part of a check's name]
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173', checks = [], failures = [], jobs = [];
const LOCALES = ['en', 'ko', 'zh', 'ja', 'ru', 'vi'], SITES = ['post-office', 'cathedral', 'palace'];
const check = (name, size, run, { locale = 'en', motion = 'reduce', slowFonts = false, webgl = false, touch = false } = {}) => { if (!process.argv[2] || name.includes(process.argv[2])) jobs.push({ name, size, run, locale, motion, slowFonts, webgl, touch }); };
// Everything named must lie on the screen and take the tap at its centre.
const reach = async (page, selectors) => assert.deepEqual(await page.evaluate(selectors => selectors.flatMap(selector => { const found = [...document.querySelectorAll(selector)]; return found.length ? found.flatMap(element => {
  const box = element.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2, top = document.elementFromPoint(x, y);
  return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && top && element.contains(top) ? [] : [`${selector} "${element.textContent}" at ${Math.round(x)},${Math.round(y)}`];
}) : [selector + ' is missing']; }), selectors), []);
const drawn = page => page.waitForFunction(() => document.querySelector('.book').dataset.drawn !== 'waiting');
const ready = async page => { await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(400); };
// How far the page lies from the place a stop opens at.
const away = (page, index) => page.evaluate(index => { const turn = document.querySelectorAll('.turn')[index - 1]; return Math.round(scrollY - turn.offsetTop - turn.offsetHeight - 2); }, index);
const directions = async (page, site) => { await page.goto(base + '/walk/' + site); await ready(page); await page.locator(`.leaflet[data-site="${site}"] .look-actions button`).first().click(); await page.locator('.map-pin.destination').waitFor(); await page.waitForTimeout(700); };

for (const width of [760, 768, 844]) for (const locale of LOCALES) check(`the header fits on one line (${width} px, ${locale})`, [width, 700], async page => {
  await page.goto(base + '/'); await ready(page); await reach(page, ['.wordmark', '.main-nav a', '.language-select', '.menu-button']);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.main-nav a span,.menu-button span')].filter(label => label.getBoundingClientRect().height > 30).map(label => label.textContent)), []);
}, { locale });
for (const [width, height] of [[768, 1024], [820, 1180], [1024, 1366]]) for (const locale of ['en', 'vi']) check(`an upright tablet shows all three stops on the cover (${width} px, ${locale})`, [width, height], async page => { await page.goto(base + '/'); await drawn(page); await ready(page); await page.waitForTimeout(600); await reach(page, ['.tags button', '.cover-foot .primary']); }, { locale, webgl: true });
for (const size of [[844, 390], [820, 1180], [390, 844]]) for (const [stop, index] of [['palace', 3], ['end', 4]]) check(`a stop opened by its address is the page on show after the fonts arrive (${size[0]} px, ${stop})`, size, async page => {
  await page.goto(base + '/walk/' + stop); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(900);
  assert.ok(Math.abs(await away(page, index)) <= 4, `${await away(page, index)} px away`); assert.equal(new URL(page.url()).pathname, '/walk/' + stop);
}, { slowFonts: true });
check('a turn to a later stop arrives although the fonts come in the middle of it', [844, 390], async page => {
  await page.goto(base + '/'); await page.locator('.tags button').nth(2).click(); await page.waitForFunction(() => document.fonts.status === 'loaded' && location.pathname === '/walk/palace'); await page.waitForTimeout(1500);
  assert.ok(Math.abs(await away(page, 3)) <= 4, `${await away(page, 3)} px away`);
}, { slowFonts: true, motion: 'no-preference' });
check('a window that only changes its height keeps the line being read', [1280, 900], async page => {
  await page.goto(base + '/walk/palace'); await ready(page);
  const line = () => page.evaluate(() => { const sheet = document.querySelectorAll('.leaflet')[2], box = sheet.getBoundingClientRect(), stage = document.querySelector('.stage').getBoundingClientRect(); return (stage.top + stage.height / 2 - box.top) / box.height; });
  await page.evaluate(() => { const box = document.querySelectorAll('.leaflet')[2].getBoundingClientRect(); scrollBy({ top: box.top + box.height * .7 - innerHeight / 2, behavior: 'instant' }); }); await page.waitForTimeout(200);
  const before = await line(); assert.ok(before > .5 && before < .9);
  for (const height of [1080, 900, 600, 900]) { await page.setViewportSize({ width: 1280, height }); await page.waitForTimeout(250); assert.ok(Math.abs(await line() - before) < .03, `${height} px: ${(await line()).toFixed(2)} instead of ${before.toFixed(2)}`); assert.equal(new URL(page.url()).pathname, '/walk/palace'); }
});
for (const size of [[568, 320], [667, 375], [740, 360], [760, 360], [844, 390]]) for (const locale of LOCALES) check(`a phone on its side can use the first and the last page (${size.join('x')}, ${locale})`, size, async page => {
  await page.goto(base + '/'); await ready(page); await reach(page, ['.tags button', '.cover-foot .primary']);
  const cut = await page.evaluate(() => { const title = document.querySelector('.cover h1').getBoundingClientRect(), tags = Math.min(...[...document.querySelectorAll('.tags button')].map(tag => tag.getBoundingClientRect().top)), foot = document.querySelector('.cover-foot').getBoundingClientRect(); const range = document.createRange(), widest = Math.max(...[...document.querySelectorAll('.cover h1 span')].map(span => { range.selectNodeContents(span); return range.getBoundingClientRect().right; })); return [title.bottom <= tags + 4, widest <= foot.left || title.bottom <= foot.top]; });
  assert.deepEqual(cut, [true, true], 'The title runs into the buttons');
  for (const site of SITES) { await page.locator(`.leaflet[data-site="${site}"] .done`).evaluate(button => button.click()); await page.waitForTimeout(150); }
  await page.goto(base + '/walk/end'); await ready(page); await reach(page, ['.stop-list button', '.last-actions button', '.menu-button']);
}, { locale });
for (const size of [[568, 320], [667, 375], [740, 360], [844, 390]]) for (const locale of ['en', 'ru']) check(`a phone on its side shows the route, the map's buttons and the ways to travel (${size.join('x')}, ${locale})`, size, async page => { await directions(page, 'cathedral'); await reach(page, ['.map-pin:not(.destination)', '.map-pin.destination', '.map-view-controls button', '.transport-tabs button', '.collapsed-route button']); assert.ok(await page.evaluate(() => { const tabs = document.querySelector('.transport-tabs'); return tabs.scrollWidth <= tabs.clientWidth + 1; }), 'The ways to travel are cut off'); }, { locale, webgl: true });
for (const size of [[320, 568], [360, 640], [390, 664], [390, 844], [768, 1024], [667, 375], [1280, 800]]) check(`directions to the first stop show its pin beside the search (${size.join('x')})`, size, async page => { await directions(page, 'post-office'); await reach(page, ['.map-pin.destination']); }, { webgl: true });
for (const size of [[568, 320], [667, 375], [740, 360], [390, 664]]) check(`a route can be changed while it is on show (${size.join('x')})`, size, async page => {
  await directions(page, 'cathedral'); await page.locator('.collapsed-route button').click(); await page.waitForTimeout(300);
  for (const selector of ['.transport-tabs', '.map-submit']) { await page.locator(selector).evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' })); await reach(page, [selector === '.map-submit' ? selector : selector + ' button']); }
}, { webgl: true });
for (const size of [[390, 844], [667, 375]]) check(`a pin tap waits for a separate map tap (${size.join('x')})`, size, async page => {
  await page.goto(base + '/map'); await page.waitForFunction(() => document.querySelector('.map-view-controls button')?.disabled === false);
  await page.locator('.pin-handle.destination').tap(); await page.waitForTimeout(250);
  assert.equal(await page.locator('.pin-prompt').count(), 1);
  assert.equal(await page.locator('.map-pin').count(), 0);
  await page.touchscreen.tap(Math.round(size[0] / 2), Math.round(size[1] * .65));
  await page.locator('.map-pin.destination').waitFor();
  assert.equal(await page.locator('.pin-prompt').count(), 0);
}, { webgl: true, touch: true });
for (const size of [[320, 568], [375, 667], [390, 664]]) check(`a long bus route keeps its pins in view when editing (${size.join('x')})`, size, async page => {
  await longBus(page);
  await reach(page, ['.map-pin']);
  await page.locator('.collapsed-route button').click(); await page.waitForTimeout(500);
  await reach(page, ['.map-pin']);
}, { webgl: true });
check('a long bus route keeps a manual zoom through the steps', [320, 568], async page => {
  await longBus(page);
  const pins = () => page.locator('.map-pin').evaluateAll(elements => elements.map(pin => {
    const { x, y } = pin.getBoundingClientRect(); return [x, y];
  }));
  const before = await pins();
  await page.locator('.map-view-controls button').nth(2).click(); await page.waitForTimeout(350);
  const zoomed = await pins(); assert.notDeepEqual(zoomed, before);
  for (let i = 0; i < 2; i++) { await page.locator('.journey-expand').click(); await page.waitForTimeout(400); }
  assert.deepEqual(await pins(), zoomed);
}, { webgl: true });
check('a long bus route stays in view after rotating the phone', [390, 844], async page => {
  await longBus(page);
  for (const [width, height] of [[667, 375], [390, 844]]) {
    await page.setViewportSize({ width, height }); await page.waitForTimeout(700);
    await reach(page, ['.map-pin']);
  }
}, { webgl: true });
check('a single pin stays in view after rotating a small phone', [320, 568], async page => {
  await directions(page, 'post-office');
  for (const [width, height] of [[568, 320], [320, 568]]) {
    await page.setViewportSize({ width, height }); await page.waitForTimeout(700);
    await reach(page, ['.map-pin.destination']);
  }
}, { webgl: true });
const longBus = async page => {
  await page.goto(base + '/map'); await page.waitForFunction(() => document.querySelector('.map-view-controls button')?.disabled === false); await page.locator('.transport-tabs button').nth(2).click();
  for (const [field, place] of [['#map-origin', '10.8790, 106.8140'], ['#map-destination', '10.7535, 106.6612']]) { await page.locator(field).fill(place); await page.keyboard.press('Enter'); await page.waitForTimeout(150); }
  await page.locator('.map-submit').click(); await page.locator('.route-sheet').waitFor(); await page.waitForTimeout(700);
  if (await page.locator('.journey-expand').getAttribute('aria-expanded') === 'true') { await page.locator('.journey-expand').click(); await page.waitForTimeout(700); }
};
for (const size of [[568, 320], [667, 375], [740, 360]]) check(`the transfer summary fits on a sideways phone (${size.join('x')})`, size, async page => {
  await longBus(page);
  const [available, needed] = await page.locator('.route-sheet.has-transfers').evaluate(sheet => {
    const summary = sheet.querySelector('.route-summary');
    return [sheet.clientHeight, summary.offsetTop + summary.offsetHeight];
  });
  assert.ok(available >= needed, `the summary needs ${needed} px but has ${available}`);
}, { webgl: true });
for (const size of [[390, 844], [390, 664], [768, 1024], [820, 1180], [1280, 800]]) check(`a long bus route can be seen once its steps are closed (${size.join('x')})`, size, async page => {
  await longBus(page);
  await reach(page, ['.map-pin']); const apart = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll('.map-pin')].map(pin => pin.getBoundingClientRect()); return Math.round(Math.hypot(a.x - b.x, a.y - b.y)); }); assert.ok(apart >= 90, `the pins are ${apart} px apart`);
}, { webgl: true });
check('Back while the page still folds is not overtaken by the older choice', [390, 844], async page => {
  await page.goto(base + '/walk/cathedral'); await ready(page); await page.locator('.bottom-nav a[href="/camera"]').click(); await page.waitForFunction(() => location.pathname === '/camera'); await page.waitForTimeout(1200);
  await page.evaluate(() => { document.querySelector('.bottom-nav a[href="/map"]').click(); setTimeout(() => history.back(), 120); }); await page.waitForTimeout(1600);
  assert.equal(new URL(page.url()).pathname, '/walk/cathedral'); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fold-screen')).visibility), 'hidden');
  await page.locator('.bottom-nav a[href="/camera"]').click(); await page.waitForFunction(() => location.pathname === '/camera');
}, { motion: 'no-preference' });
check('a choice taken back while the page still folds is not carried out', [390, 844], async page => {
  await page.goto(base + '/walk/cathedral'); await ready(page); await page.evaluate(() => { const link = name => document.querySelector(`.bottom-nav a[href="${name}"]`); link('/camera').click(); setTimeout(() => link('/').click(), 120); });
  await page.waitForTimeout(1600); assert.equal(new URL(page.url()).pathname, '/walk/cathedral'); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fold-screen')).visibility), 'hidden');
}, { motion: 'no-preference' });

async function work() {
  const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
  while (jobs.length) {
    const { name, size: [width, height], run, locale, motion, slowFonts, webgl, touch } = jobs.shift(), context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, reducedMotion: motion, serviceWorkers: 'block' }), page = await context.newPage(), errors = []; page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
    await context.route(url => url.origin !== new URL(base).origin, route => route.request().url().includes('styles/positron') ? route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'paper', type: 'background', paint: { 'background-color': '#e8e5d9' } }] } }) : route.abort());
    await context.route('**/api/rpc', route => { const { action, origin, destination } = route.request().postDataJSON(); return action === 'maps.route' ? route.fulfill({ json: { route: { coordinates: [[origin.lat, origin.lon], [destination.lat, destination.lon]], meters: 420, seconds: 330, instructions: [], provider: 'audit' } } }) : route.fulfill({ status: 503, json: { error: 'No room in this check' } }); });
    if (slowFonts) await context.route('**/*.woff2', async route => { await new Promise(done => setTimeout(done, 500)); await route.continue().catch(() => {}); });
    // Most of these look at the layout only; the still pictures stand in for the drawing.
    if (!webgl) await context.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind.startsWith('webgl') ? null : get.call(this, kind, ...rest); }; });
    await context.addInitScript(value => localStorage.setItem('hist-locale-v1', value), locale);
    try { await run(page); assert.deepEqual(errors, []); checks.push(name); } catch (error) { failures.push(name + ': ' + error.message.replace(/\s+/g, ' ').slice(0, 400)); }
    await context.close();
  }
  await browser.close();
}
await Promise.all([work(), work(), work()]);
console.log(JSON.stringify({ checks, failures }, null, 2)); if (failures.length) process.exitCode = 1;
