// The walk offline on a device that cannot draw the pop-up book. Use a production build
// (npm run build; npm run preview). Nothing opens the still pictures while online.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173';
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
const NARROW = { width: 390, height: 844 }, WIDE = { width: 1280, height: 800 };
const checks = [], failed = [];
// Every check starts in a new, empty browser profile.
async function check(name, viewport, run) {
  const context = await browser.newContext({ viewport }), page = await context.newPage(), errors = [];
  page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  try {
    // First visit with a working book, then one reload so that the worker controls the page.
    await page.goto(base + '/'); await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await page.locator('.book[data-drawn="live"]').waitFor();
    await page.locator('.cover-foot .primary').click(); await at(page, 'post-office');
    await page.locator('.leaflet[data-site="post-office"] .done').click(); await at(page, 'cathedral');
    const primed = await page.evaluate(async () => { const urls = []; for (const key of (await caches.keys()).filter(key => key.includes('runtime'))) for (const request of await (await caches.open(key)).keys()) urls.push(new URL(request.url).pathname); return urls.filter(url => url.startsWith('/book/')); });
    assert.deepEqual(primed, [], 'the still pictures must not be cached by this visit');
    await context.setOffline(true); await run(page); assert.deepEqual(errors, []); checks.push(name);
  } catch (error) { failed.push(name); console.error('FAIL ' + name + '\n  ' + String(error.message).split('\n').slice(0, 4).join('\n  ')); } finally { await context.close(); }
}
const at = async (page, stop) => { await page.waitForFunction(stop => location.pathname === '/walk/' + stop && document.querySelector('.stop-' + stop)?.inert === false, stop); await page.waitForTimeout(500); };
const noWebgl = page => page.addInitScript(() => {
  for (const type of [HTMLCanvasElement, globalThis.OffscreenCanvas].filter(Boolean)) { const get = type.prototype.getContext; type.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); }; }
});
// The picture of the open page is really decoded, not only an element in the page.
async function still(page, name) {
  await page.locator('.book[data-drawn="still"]').waitFor();
  const found = await page.waitForFunction(() => { const image = document.querySelector('.stop-cathedral .still'); return image?.complete && { path: new URL(image.currentSrc || image.src).pathname, width: image.naturalWidth }; }).then(handle => handle.jsonValue());
  assert.equal(found.path, '/book/' + name); assert.ok(found.width > 0, found.path + ' did not load offline');
}
async function usable(page) {
  assert.equal(await page.locator('#stop-cathedral').innerText(), 'Notre Dame Cathedral');
  const leaflet = page.locator('.leaflet[data-site="cathedral"]'); await leaflet.locator('.photo img').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.leaflet[data-site="cathedral"] .photo img')?.naturalWidth > 0);
  assert.equal(await leaflet.locator('.citation').count(), 2);
}
const done = page => page.locator('.tags button').evaluateAll(tags => tags.map(tag => !!tag.querySelector('b svg')));
for (const [size, viewport, name] of [['narrow', NARROW, 'n2.webp'], ['wide', WIDE, '2.webp']]) await check(`${size}: offline reload without WebGL`, viewport, async page => {
  await noWebgl(page); await page.goto(base + '/walk/cathedral'); await at(page, 'cathedral'); await still(page, name); await usable(page);
  assert.deepEqual(await done(page), [true, false, false]);
  await page.locator('.leaflet[data-site="cathedral"] .done').click(); await at(page, 'palace');
  await page.reload(); await at(page, 'palace'); await page.locator('.book[data-drawn="still"]').waitFor(); assert.deepEqual(await done(page), [true, true, false]);
});
await check('narrow visit, then a wide window', NARROW, async page => {
  await page.setViewportSize(WIDE); await noWebgl(page); await page.goto(base + '/walk/cathedral'); await at(page, 'cathedral'); await still(page, '2.webp');
});
await check('turned while the still picture shows', NARROW, async page => {
  await noWebgl(page); await page.goto(base + '/walk/cathedral'); await at(page, 'cathedral'); await still(page, 'n2.webp');
  await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(500); await still(page, '2.webp');
  await page.setViewportSize(NARROW); await page.waitForTimeout(500); await still(page, 'n2.webp');
});
await check('the graphics card is lost while offline', WIDE, async page => {
  await page.evaluate(() => { const canvas = document.querySelector('.stage canvas'); (canvas.getContext('webgl2') || canvas.getContext('webgl')).getExtension('WEBGL_lose_context').loseContext(); }); await still(page, '2.webp');
});
await check('what the caches hold', NARROW, async page => {
  const cached = await page.evaluate(async () => { const urls = []; for (const key of await caches.keys()) for (const request of await (await caches.open(key)).keys()) urls.push(request.url); return urls; });
  for (let i = 0; i < 5; i++) for (const size of ['', 'n']) assert.ok(cached.includes(`${base}/book/${size}${i}.webp`), `${size}${i}.webp`);
  assert.deepEqual(cached.filter(url => !url.startsWith(base + '/') || /\/api\/|room=|huggingface|\.onnx|tile/.test(url.replace('indochine-tiles', ''))), []);
});
// A background load can fail before the reader ever sees the last page.
for (const recovers of [true, false]) {
  const name = recovers ? 'retry the last illustration on demand' : 'show a still if the last illustration stays unavailable';
  const context = await browser.newContext({ viewport: WIDE, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let attempts = 0;
  try {
    await page.route('**/art/dragon.svg', route => {
      if (route.request().resourceType() !== 'fetch') return route.fallback();
      if (++attempts === 1 || !recovers) return route.fulfill({ status: 503, body: 'Unavailable' });
      return route.fallback();
    });
    await page.addInitScript(() => { window.requestIdleCallback = callback => setTimeout(callback, 0); });
    const first = page.waitForResponse(response => response.url().endsWith('/art/dragon.svg') && response.status() === 503);
    await page.goto(base + '/'); await page.locator('.book[data-drawn="live"]').waitFor();
    await first; await page.waitForTimeout(300);
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction(() => location.pathname === '/walk/end');
    for (let i = 0; i < 50 && attempts < 2; i++) await page.waitForTimeout(100);
    assert.equal(attempts, 2, 'the failed preload was not retried on demand');
    if (recovers) {
      await page.waitForTimeout(500);
      assert.ok(await page.locator('.book[data-drawn="live"] .last-face').isVisible());
    } else {
      await page.waitForFunction(() => document.querySelector('.last-face .still')?.naturalWidth > 0);
      assert.equal(await page.locator('.book').getAttribute('data-drawn'), 'still');
    }
    assert.deepEqual(errors, []); checks.push(name);
  } catch (error) { failed.push(name); console.error('FAIL ' + name + ' ' + error.message.split('\n')[0]); }
  finally { await context.close(); }
}
await browser.close(); console.log(JSON.stringify({ passed: checks, failed }, null, 2)); if (failed.length) process.exitCode = 1;
