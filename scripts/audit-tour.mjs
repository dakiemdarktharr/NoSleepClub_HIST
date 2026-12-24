// Browser acceptance tests. Install Playwright, or point PLAYWRIGHT_MODULE at an existing installation.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:5173';
const report = { matrix: [], checks: [], failures: [] };
const publicLink = base + '/?tour=central-architecture-v1';
const phone = { viewport: { width:390,height:844 }, isMobile:true, hasTouch:true };
const roomId = '00000000-0000-4000-8000-000000000001';
const path = page => new URL(page.url()).pathname;
// The fold screen is gone and the scroll has come to rest.
async function settled(page) {
  await page.evaluate(() => { window.lastY = null; });
  await page.waitForFunction(() => { const same = window.lastY === scrollY; window.lastY = scrollY; return same && getComputedStyle(document.querySelector('.fold-screen')).visibility === 'hidden'; }, null, { polling: 200 });
}
async function view(page, wanted) {
  await page.waitForFunction(wanted => location.pathname === wanted, wanted);
  await settled(page);
}
// stop: a site id, 'end', or null for the cover. The address and the page on show must agree.
async function atStop(page, stop) {
  const wanted = stop ? '/walk/' + stop : '/', face = stop === 'end' ? '.last-face' : stop ? '.stop-' + stop : '.cover';
  await page.waitForFunction(([wanted, face]) => location.pathname === wanted && document.querySelector(face)?.inert === false, [wanted, face]);
  await settled(page);
  assert.equal(path(page), wanted, 'The scroll came to rest away from ' + wanted);
}
async function nav(page, href, wanted = href) {
  await page.locator(`${page.viewportSize().width < 760 ? '.bottom-nav' : '.main-nav'} a[href="${href}"]`).click();
  await view(page, wanted);
}
async function open(page, locale = 'en', deep = false) {
  await page.goto(deep ? publicLink : base + '/');
  assert.equal(await page.locator('.language-select').inputValue(), 'en');
  if (locale !== 'en') await page.locator('.language-select').selectOption(locale);
  await settled(page);
}
const leaflet = (page, site) => page.locator(`.leaflet[data-site="${site}"]`);
const progress = page => page.evaluate(() => JSON.parse(localStorage.getItem('nep-pho-tour-v1')));
// Layout with the folding transforms taken off, so a half-open pleat cannot hide or fake an overflow.
async function noSidewaysOverflow(page, label) {
  const problems = await page.evaluate(() => {
    const found = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) found.push('document ' + document.documentElement.scrollWidth);
    for (const sheet of document.querySelectorAll('.leaflet')) {
      const pleats = [...sheet.children], folded = pleats.map(pleat => pleat.style.transform);
      pleats.forEach(pleat => { pleat.style.transform = 'none'; });
      for (const pleat of pleats) {
        if (pleat.scrollWidth > pleat.clientWidth + 1) found.push(`${sheet.dataset.site} .${pleat.className.replace(' ', '.')} content ${pleat.scrollWidth} > ${pleat.clientWidth}`);
        for (const element of [pleat, ...pleat.querySelectorAll('*')]) { const box = element.getBoundingClientRect(); if (box.width && (box.left < -1 || box.right > innerWidth + 1)) found.push(`${sheet.dataset.site} ${element.tagName} ${Math.round(box.left)}..${Math.round(box.right)}`); }
      }
      pleats.forEach((pleat, i) => { pleat.style.transform = folded[i]; });
    }
    return found;
  });
  assert.deepEqual(problems, [], 'Horizontal overflow ' + label);
}
// Four contexts at a time. Each worker has its own browser: one software GL process would otherwise draw every context in turn.
async function pool(tasks, size = 4) {
  const queue = [...tasks];
  await Promise.all(Array.from({ length: size }, async () => {
    const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
    // A failure does not stop the other scenarios; all of them are listed at the end.
    try { while (queue.length) await queue.shift()(browser).catch(error => { process.exitCode = 1; report.failures.push(error.message.split('\nCall log:')[0].trim() + ' [' + (error.stack.match(/audit-tour\.mjs:\d+/g) || []).join(' < ') + ']'); }); } finally { await browser.close(); }
  }));
}
async function syntheticSpeech(page) {
  await page.addInitScript(() => {
    window.audioCalls = { speak: 0, cancel: 0 };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(text) { this.text = text; } }, configurable: true });
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ lang: 'en-US', localService: true }, { lang: 'vi-VN', localService: true }], cancel: () => { window.audioCalls.cancel++; }, speak: item => { window.audioCalls.speak++; } }, configurable: true });
  });
}
async function deniedPermissions(page) {
  await page.addInitScript(() => {
    window.permissionCalls = { camera:0, location:0 };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { window.permissionCalls.camera++; throw new DOMException('Denied', 'NotAllowedError'); } });
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', { value: (ok, fail) => { window.permissionCalls.location++; fail({ code:1 }); } });
  });
}
const permissions = page => page.evaluate(() => window.permissionCalls);
// Exercise real MapLibre UI with a deterministic basemap.
const fixedBasemap = page => page.route('https://tiles.openfreemap.org/styles/positron', route => route.fulfill({ json: { version:8, sources:{}, layers:[{id:'paper',type:'background',paint:{'background-color':'#e8e5d9'}}] } }));
const savedRoom = page => page.addInitScript(id => {
  localStorage.setItem('nosleepclub-hist-room-v1', id);
  localStorage.setItem('nosleepclub-hist-room-v1:' + id, JSON.stringify({ id, readKey:'a'.repeat(64), writeKey:'b'.repeat(64) }));
}, roomId);
function watch(page) {
  const errors = [], rpc = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().includes('/api/rpc')) rpc.push(request.postDataJSON()); });
  return { errors, rpc };
}
const cells = ['en','vi','ko','zh','ja','ru'].flatMap(locale => [[320,740],[390,844],[844,390],[1440,1000]].map(([width,height]) => ({ locale, width, height })));
const matrix = cells.map(({ locale, width, height }) => async browser => {
  const label = `${locale} ${width}x${height}`, context = await browser.newContext({ viewport: { width,height }, isMobile: width < 900, hasTouch: width < 900 });
  try {
    const page = await context.newPage(), { errors, rpc } = watch(page), guide = locale === 'vi' ? 'vi' : 'en';
    await open(page, locale);
    assert.equal(await page.locator('#guide-language-post-office').inputValue(), guide);
    assert.equal(rpc.length, 0, 'Public walk unexpectedly needs room API');
    await noSidewaysOverflow(page, 'cover');
    const bar = await page.locator(width < 760 ? '.bottom-nav' : '.main-nav').boundingBox(); assert.ok(bar.x >= 0 && bar.x + bar.width <= width + 1);
    assert.ok(await page.locator(width < 760 ? '.main-nav' : '.bottom-nav').isHidden());
    await page.locator('.cover-foot .primary').click(); await atStop(page, 'post-office');
    assert.equal(await page.locator('#stop-post-office').getAttribute('lang'), guide);
    assert.equal(await page.locator('#stop-post-office').innerText(), locale === 'vi' ? 'Bưu điện Trung tâm' : 'Central Post Office');
    assert.equal(await leaflet(page, 'post-office').locator('.citation').count(), 2);
    await leaflet(page, 'post-office').evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' })); await settled(page);
    await noSidewaysOverflow(page, 'stop');
    assert.deepEqual(errors, []);
    if (locale === 'vi' && width === 390) await page.screenshot({ path: '.tmp/tour-mobile-story.png', fullPage: false });
    if (locale === 'en' && width === 1440) await page.screenshot({ path: '.tmp/tour-desktop-story.png', fullPage: false });
    report.matrix.push({ locale, width, height });
  } catch (error) { error.message = label + ': ' + error.message; throw error; }
  finally { await context.close(); }
});
let loaded = 0, joined = 0;
const deepLinks = ['/','/walk/post-office','/walk/cathedral','/walk/palace','/walk/end','/camera','/map','/teach'].map(address => async browser => {
  const context = await browser.newContext(phone);
  try {
    const page = await context.newPage(), { errors, rpc } = watch(page);
    await deniedPermissions(page); await fixedBasemap(page);
    await page.goto(base + address);
    for (const visit of ['load', 'reload']) {
      if (visit === 'reload') await page.reload();
      if (address === '/' || address.startsWith('/walk/')) await atStop(page, address.split('/')[2] || null);
      else {
        await page.locator({ '/camera':'.camera-view .camera-start', '/map':'#map-destination', '/teach':'.leave-studio' }[address]).waitFor(); await settled(page);
        assert.equal(path(page), address);
      }
      assert.deepEqual(await permissions(page), {camera:0,location:0});
    }
    if (address === '/walk/end') {
      assert.equal(await page.locator('.last-face h2').innerText(), 'Still to see');
      assert.equal(await page.locator('.last-face .stop-list button[aria-label$=". Not completed"]').count(), 3);
    }
    assert.equal(rpc.length, 0, address + ' unexpectedly needs room API'); assert.deepEqual(errors, []); loaded++;
  } catch (error) { error.message = address + ': ' + error.message; throw error; }
  finally { await context.close(); }
});
const fullWalk = async browser => {
  const context = await browser.newContext(phone), page = await context.newPage();
  const errors = [], requests = []; page.on('pageerror', error => errors.push(error.message));
  await syntheticSpeech(page); await deniedPermissions(page); await fixedBasemap(page);
  // A deterministic road service.
  await page.route('**/api/rpc', async route => {
    const data = route.request().postDataJSON(); requests.push(data);
    if (data.action === 'maps.route') return route.fulfill({ json: { route: { coordinates:[[data.origin.lat,data.origin.lon],[data.destination.lat,data.destination.lon]], meters:420, seconds:330, instructions:[{text:'Follow the public pavement.',meters:420,type:1}], provider:'acceptance-fixture' } } });
    throw Error('Unexpected RPC ' + data.action);
  });
  await open(page, 'vi', true);
  assert.deepEqual(await permissions(page), {camera:0,location:0});
  await page.locator('.cover-foot .primary').click(); await atStop(page, 'post-office');
  assert.deepEqual(await permissions(page), {camera:0,location:0});
  const audio = leaflet(page, 'post-office').locator('.tour-audio button');
  await audio.click(); assert.equal((await page.evaluate(() => window.audioCalls)).speak, 1);
  const directions = site => leaflet(page, site).locator('.look-actions button').first();
  await directions('post-office').scrollIntoViewIfNeeded(); await settled(page);
  assert.equal(await audio.getAttribute('aria-pressed'), 'true');
  const before = (await page.evaluate(() => window.audioCalls)).cancel;
  await directions('post-office').click(); await view(page, '/map');
  assert.ok((await page.evaluate(() => window.audioCalls)).cancel > before, 'Audio continued into Maps');
  assert.equal(await audio.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#map-origin').inputValue(), '');
  assert.equal(await page.locator('#map-destination').inputValue(), 'Bưu điện Trung tâm');
  assert.equal(requests.length, 0, 'First stop fabricated an origin');
  assert.deepEqual(await permissions(page), {camera:0,location:0});
  await page.locator('.place-search-actions button').first().click();
  await page.locator('.map-error').waitFor();
  assert.equal((await permissions(page)).location, 1);
  assert.equal(await page.locator('#map-destination').inputValue(), 'Bưu điện Trung tâm');
  await nav(page, '/', '/walk/post-office'); await atStop(page, 'post-office');
  await leaflet(page, 'post-office').locator('.done').click(); await atStop(page, 'cathedral');
  assert.equal(await page.locator('#stop-cathedral').innerText(), 'Nhà thờ Đức Bà');
  await page.reload(); await atStop(page, 'cathedral');
  assert.equal(await page.locator('.language-select').inputValue(), 'vi');
  assert.deepEqual((await progress(page)).completed, ['post-office']);
  await page.goto(base + '/'); await atStop(page, null);
  assert.equal(await page.locator('.cover-foot .primary').innerText(), 'Tiếp tục chuyến đi');
  await page.locator('.cover-foot .primary').click(); await atStop(page, 'cathedral');
  await directions('cathedral').click(); await view(page, '/map');
  await page.locator('.route-summary').waitFor();
  const firstLeg = requests.find(request => request.action === 'maps.route');
  assert.equal(firstLeg.origin.id, 'tour:post-office'); assert.equal(firstLeg.destination.id, 'tour:cathedral'); assert.equal(firstLeg.mode, 'walk');
  assert.match(await page.locator('.collapsed-route').innerText(), /Bưu điện Trung tâm[^]*Nhà thờ Đức Bà/, 'The planned start is not named');
  assert.match(await page.locator('.route-footnote').innerText(), /OpenStreetMap/);
  await page.goBack(); await atStop(page, 'cathedral');
  await page.goForward(); await view(page, '/map');
  assert.ok(await page.locator('.route-summary').isVisible());
  assert.ok((await page.locator('.collapsed-route p').innerText()).includes('Nhà thờ Đức Bà'));
  await page.goBack(); await atStop(page, 'cathedral');
  await leaflet(page, 'cathedral').locator('.look-actions button').last().click(); await view(page, '/camera');
  assert.equal((await permissions(page)).camera, 0, 'Camera permission asked before a tap');
  await page.locator('.camera-start').click(); await page.locator('.error-toast').waitFor();
  assert.equal((await permissions(page)).camera, 1);
  await nav(page, '/', '/walk/cathedral'); await atStop(page, 'cathedral');
  await leaflet(page, 'cathedral').locator('.done').click(); await atStop(page, 'palace');
  const lastLeg = page.waitForRequest(request => request.url().includes('/api/rpc') && request.postDataJSON().destination?.id === 'tour:palace');
  await directions('palace').click(); await view(page, '/map');
  const last = (await lastLeg).postDataJSON(); await page.locator('.route-summary').waitFor();
  assert.equal(last.origin.id, 'tour:cathedral'); assert.equal(last.destination.id, 'tour:palace');
  await nav(page, '/', '/walk/palace'); await atStop(page, 'palace');
  await leaflet(page, 'palace').locator('.done').click(); await atStop(page, 'end');
  assert.equal(await page.locator('.last-face h2').innerText(), 'Chuyến đi theo nhịp của bạn');
  assert.equal(await page.locator('.last-face .stop-list button[aria-label$=". Đã xong"]').count(), 3);
  assert.deepEqual((await progress(page)).completed, ['post-office','cathedral','palace']);
  await page.locator('.last-actions button').filter({ hasText: 'Chia sẻ tuyến' }).click(); await page.locator('.qr-image').waitFor();
  assert.equal(await page.getByRole('dialog').locator('input').inputValue(), publicLink);
  await page.getByRole('dialog').locator('.modal-heading button').click();
  await page.locator('.last-actions button').filter({ hasText: 'Bắt đầu chuyến mới' }).click();
  await page.getByRole('dialog').getByRole('button',{name:'Bắt đầu chuyến mới',exact:true}).click(); await atStop(page, null);
  assert.deepEqual((await progress(page)).completed, []);
  assert.equal(await page.locator('.cover-foot .primary').innerText(), 'Bắt đầu dạo phố');
  assert.deepEqual(errors, []); report.checks.push('Full bilingual walk, sources, spoken text lifecycle, denied permissions, saved progress, Back/Forward, both map legs, completion, sharing and restart');
  await context.close();
};
const savedPrivateRoom = async browser => {
  const context = await browser.newContext(phone), page = await context.newPage(), { errors, rpc } = watch(page);
  await savedRoom(page);
  await open(page,'en',true);
  await page.locator('.menu-button').click(); await page.locator('.menu-links button').first().click(); await page.locator('.qr-image').waitFor();
  const link = await page.getByRole('dialog').locator('input').inputValue();
  assert.equal(link, publicLink); assert.ok(!link.includes('room=') && !link.includes('#'));
  assert.equal(rpc.length,0,'Public deep link loaded saved private room');
  await page.getByRole('dialog').locator('.modal-heading button').click();
  await nav(page, '/camera');
  assert.equal(await page.locator('.camera-start-page h1').innerText(), 'Point your camera at one of these');
  assert.equal(await page.locator('.targets li').count(), 3);
  assert.ok(!(await page.locator('.camera-view').innerText()).toLowerCase().includes('room'));
  await page.goto(base + '/walk/cathedral'); await atStop(page, 'cathedral');
  await leaflet(page, 'cathedral').locator('.look-actions button').last().click(); await view(page, '/camera');
  assert.equal(await page.locator('.targets li').count(), 3);
  assert.equal(rpc.length,0,'Public walk loaded saved private room'); assert.deepEqual(errors, []);
  report.checks.push('Public links, QR and stop camera stay independent of saved private capabilities');await context.close();
};
const roomLinks = [['/?room=' + roomId + '#view=' + 'c'.repeat(64), 'c'.repeat(64)], ['/?room=' + roomId, 'b'.repeat(64)]].map(([link, readKey]) => async browser => {
  const context = await browser.newContext(phone), page = await context.newPage(), { errors, rpc } = watch(page);
  if (!link.includes('#')) await savedRoom(page);
  await context.route('https://huggingface.co/**', route => route.abort());
  await page.route('**/api/rpc', route => route.fulfill({ json: { footages:[], model:null } }));
  await page.goto(base + link); await view(page, '/camera');
  assert.equal(page.url(), base + '/camera?room=' + roomId);
  await page.locator('.camera-view .camera-start').waitFor();
  assert.equal(await page.locator('.targets').count(), 0, 'Room link opened the public set');
  for (let i = 0; i < 50 && !rpc.length; i++) await page.waitForTimeout(100);
  assert.equal(rpc[0].action, 'workspace.get'); assert.equal(rpc[0].roomId, roomId); assert.equal(rpc[0].key, readKey);
  assert.deepEqual(errors, []); joined++; await context.close();
});
const blockedStorage = async browser => {
  const context = await browser.newContext(phone), page = await context.newPage(), { errors, rpc } = watch(page);
  await page.addInitScript(() => { Storage.prototype.getItem = () => { throw Error('blocked'); }; Storage.prototype.setItem = () => { throw Error('blocked'); }; });
  await open(page);
  assert.ok((await page.locator('.last-foot p').textContent()).includes('session only'));
  await page.locator('.cover-foot .primary').click(); await atStop(page, 'post-office');
  await leaflet(page, 'post-office').locator('.done').click(); await atStop(page, 'cathedral');
  assert.equal(await page.locator('#stop-cathedral').innerText(), 'Notre Dame Cathedral');
  await nav(page, '/camera'); await nav(page, '/', '/walk/cathedral'); await atStop(page, 'cathedral');
  await page.locator('.wordmark').click(); await atStop(page, null);
  assert.equal(await page.locator('.cover-foot .primary').innerText(), 'Continue walk');
  await page.locator('.cover-foot .primary').click(); await atStop(page, 'cathedral');
  assert.equal(rpc.length, 0); assert.deepEqual(errors, []);
  report.checks.push('Blocked persistent storage keeps the walk for the session without a room'); await context.close();
};
// A tag on the cover must arrive at its own stop, however many pages the scroll passes on the way.
const coverTags = [[390,844],[1440,1000]].map(([width,height]) => async browser => {
  const context = await browser.newContext({ viewport: { width,height }, isMobile: width < 900, hasTouch: width < 900 });
  try {
    const page = await context.newPage(), { errors } = watch(page);
    await open(page);
    await page.locator('.tags button').nth(2).click(); await page.waitForTimeout(300); await settled(page);
    assert.equal(path(page), '/walk/palace', `Cover tag 3 at ${width}x${height} did not arrive at the palace`);
    assert.deepEqual(errors, []); report.checks.push(`Cover tag arrives at its stop ${width}x${height}`);
  } finally { await context.close(); }
});
// What has opened stays open: scrolling back up must not fold a leaflet or bring a page back shut.
const staysOpen = [[390,844],[1440,1000]].map(([width,height]) => async browser => {
  const context = await browser.newContext({ viewport: { width,height } });
  try {
    const page = await context.newPage(), { errors } = watch(page); await open(page);
    const shape = () => leaflet(page, 'post-office').evaluate(sheet => [...sheet.children].map(pleat => pleat.style.transform).join('|'));
    const start = await page.evaluate(() => { const turn = document.querySelector('.turn'); return turn.offsetTop + turn.offsetHeight; });
    const to = async y => { await page.evaluate(y => scrollTo({ top: y, behavior: 'instant' }), y); await settled(page); };
    await to(start); assert.match(await shape(), /rotate/, 'The leaflet does not start folded');
    const end = await page.evaluate(() => { const sheet = document.querySelector('.leaflet').getBoundingClientRect(); return scrollY + sheet.bottom - innerHeight; });
    await to(end); assert.equal(await shape(), '|||', 'The leaflet did not open');
    await to(start); assert.equal(await shape(), '|||', 'The leaflet folded back on the way up');
    assert.deepEqual(errors, []); report.checks.push(`Opened pages stay open in both directions ${width}x${height}`);
  } finally { await context.close(); }
});
await pool([fullWalk, ...staysOpen, ...matrix, ...deepLinks, savedPrivateRoom, ...roomLinks, blockedStorage, ...coverTags]);
if (loaded === deepLinks.length) report.checks.push('Every address loads and reloads directly without room API or permission prompts');
if (joined === roomLinks.length) report.checks.push('Old room links, with and without a key in the fragment, open the camera with that room');
if (!report.failures.length) assert.equal(report.matrix.length, 24);
report.matrix = report.matrix.map(({ locale, width, height }) => `${locale} ${width}x${height}`).sort();
console.log(JSON.stringify(report,null,2));
