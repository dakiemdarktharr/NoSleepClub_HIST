// Directions while the visitor keeps changing their mind, in a real browser. Needs `npm run dev`, or `npm run build` and `npm run preview`.
// Roads, addresses and the visitor's position are made up here; no map service is contacted.
//   AUDIT_URL=http://127.0.0.1:4173 node scripts/audit-map-panel.mjs [part of a check's name]
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:5173', checks = [], failures = [];
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
const blank = await browser.newPage(), MAGENTA = Buffer.from((await blank.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256; const context = canvas.getContext('2d'); context.fillStyle = '#ff00ff'; context.fillRect(0, 0, 256, 256); return canvas.toDataURL(); })).split(',')[1], 'base64'); await blank.close();
const step = async (name, run, { lostModels = 0, lostPlanner = 0, lostPanel = false, lostStreets = false, holdBackup = false, ...options } = {}) => {
  if (process.argv[2] && !name.includes(process.argv[2])) return;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', ...options }), page = await context.newPage(); page.setDefaultTimeout(20000);
  const errors = [], held = []; page.on('pageerror', error => errors.push(error.message));
  // A plain sheet of paper instead of the streets, and nothing else from the internet.
  await context.route(url => new URL(url).origin !== new URL(base).origin, route => route.request().url().includes('styles/positron') ? route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'paper', type: 'background', paint: { 'background-color': '#e8e5d9' } }] } }) : route.abort());
  // The street style arrives but its tiles do not; the backup tiles are plain magenta.
  if (lostStreets) await context.route(url => new URL(url).origin !== new URL(base).origin, route => { const url = route.request().url(), headers = { 'access-control-allow-origin': '*' };
    return url.includes('styles/positron') ? route.fulfill({ headers, json: { version: 8, sources: { openmaptiles: { type: 'vector', tiles: ['https://tiles.openfreemap.org/audit/{z}/{x}/{y}.pbf'], maxzoom: 14 } }, layers: [{ id: 'paper', type: 'background', paint: { 'background-color': '#e8e5d9' } }, { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': '#0000ff' } }] } })
      : /openstreetmap\.fr/.test(url) ? route.fulfill({ headers, contentType: 'image/png', body: MAGENTA }) : route.abort(); });
  if (lostModels) await context.route('**/models/sites/*.glb', route => lostModels-- > 0 ? route.abort() : route.continue());
  if (lostPlanner) await context.route(url => /transit\.worker/.test(url.pathname), route => lostPlanner-- > 0 ? route.abort() : route.continue());
  if (lostPanel) await context.route(url => /MapsPanel/.test(url.pathname), route => route.abort());
  const calls = []; let slow = null; const net = { asked: action => calls.filter(call => call === action).length, hold: action => { slow = action; }, release: async () => { slow = null; await Promise.all(held.splice(0).map(answer => answer())); } };
  await context.route('**/api/rpc', async route => {
    const data = route.request().postDataJSON(); calls.push(data.action); const json = { 'maps.route': { route: { coordinates: [[data.origin?.lat, data.origin?.lon], [data.destination?.lat, data.destination?.lon]], meters: 420, seconds: 330, instructions: [], provider: 'audit' } }, 'maps.reverse': { address: '1 Audit Street' }, 'maps.search': { places: data.query === 'Ben Thanh' ? [{ id: 'W1', name: 'Ben Thanh', address: '1 Audit Street', lat: 10.7725, lon: 106.698 }] : [] } }[data.action];
    const answer = () => route.fulfill({ json }).catch(() => {});
    if (data.action === slow) held.push(answer); else await answer();
  });
  await page.addInitScript(() => { window.positions = []; Object.defineProperty(navigator.geolocation, 'getCurrentPosition', { value: found => { window.positions.push(() => found({ coords: { latitude: 10.7731, longitude: 106.7032 } })); } }); });
  // The change to the backup tiles waits for the check instead of the clock.
  if (holdBackup) await page.addInitScript(() => { const wait = window.setTimeout; window.setTimeout = (run, time, ...values) => time === 8000 ? (window.useBackup = run, 0) : wait(run, time, ...values); });
  try { await page.goto(base + '/map'); if (!lostPanel) { await page.locator('#map-destination').waitFor(); await page.locator('.maplibregl-canvas').waitFor(); } await run(page, net); assert.deepEqual(errors, []); checks.push(name); }
  catch (error) { process.exitCode = 1; failures.push(name + ': ' + error.message.split('\n')[0]); }
  finally { await context.close(); }
};
// How much of the map is not the plain backup tile.
const drawnOver = async page => { const shot = (await page.locator('.map-canvas').screenshot()).toString('base64'); return page.evaluate(async shot => {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), c => c.charCodeAt(0))])), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height), count = {}; for (let i = 0; i < data.length; i += 16) { const key = [data[i] >> 4, data[i + 1] >> 4, data[i + 2] >> 4].join(); count[key] = (count[key] || 0) + 1; }
  return 1 - Math.max(...Object.values(count)) / (data.length / 16); }, shot); };
const focused = page => page.evaluate(() => { const item = document.activeElement; return item.id ? '#' + item.id : '.' + item.className.split(' ')[0]; });
const focusOn = (page, selector) => page.waitForFunction(selector => document.activeElement.matches(selector), selector, { timeout: 3000 });
const submit = page => page.locator('.map-submit'), idle = page => page.waitForFunction(() => { const button = document.querySelector('.map-submit'); return button && !button.disabled; }, null, { timeout: 5000 });
const type = async (page, id, value) => { await page.locator('#map-' + id).fill(value); await page.locator('#map-' + id).press('Enter'); };
const ends = async page => { await type(page, 'origin', '10.7798, 106.6999'); await type(page, 'destination', '10.7770, 106.6953'); };
// Pulls the pin that is already on the map a little to the side.
const center = async (page, pin = '.map-pin:not(.destination)') => { const box = await page.locator(pin).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const dragStart = async (page, dx = 45, dy = 30, halfway, pin) => { const { x, y } = await center(page, pin); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 }); await halfway?.(); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up(); };
// The map moves to show both pins; wait until they rest and the buildings are drawn.
const still = async page => { for (let last, same = 0; same < 2;) { const now = JSON.stringify([await center(page), await center(page, '.map-pin.destination')]); same = now === last ? same + 1 : 0; last = now; await page.waitForTimeout(250); } };
const pinned = async page => { await page.locator('.map-pin.destination').waitFor(); await page.waitForFunction(() => document.querySelector('.map-canvas').dataset.siteModels === 'ready'); await still(page); };
const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 6;
const moved = page => page.waitForFunction(() => document.querySelector('#map-origin')?.value === '1 Audit Street');
const desk = { reducedMotion: 'reduce', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
// Three at a time: they all draw on the processor.
const steps = [
  () => step('late transit progress cannot overwrite a new road search', async (page, net) => {
    let resume;
    const held = new Promise(resolve => { resume = resolve; });
    await page.route(/transit\.worker/, async route => {
      await held;
      await route.fulfill({ contentType: 'text/javascript', body: `
        self.onmessage = ({data: {id, origin, destination}}) => {
          const stop = {...origin, id: 'stop'};
          self.postMessage({id, journey: {legs: [
            {kind:'walk', from:origin, to:stop}, {kind:'bus'}, {kind:'walk', from:stop, to:destination}
          ]}});
          console.log('sent delayed plan');
        };` });
    });
    await ends(page); await pinned(page);
    const transit = page.waitForRequest(/transit\.worker/);
    await page.locator('.transport-tabs button').nth(2).click(); await transit;
    await dragStart(page); await moved(page); await idle(page);
    net.hold('maps.route');
    const road = page.waitForRequest(r => r.url().endsWith('/api/rpc') && r.postDataJSON().action === 'maps.route');
    await page.locator('.transport-tabs button').first().click(); await road;
    const text = await submit(page).innerText();
    const sent = page.waitForEvent('console', message => message.text() === 'sent delayed plan');
    resume(); await sent; await page.waitForTimeout(300);
    const after = await submit(page).innerText();
    assert.equal(after, text, 'progress changed from ' + text + ' to ' + after);
    assert.equal(net.asked('maps.route'), 1);
    await net.release(); await page.locator('.route-summary').waitFor();
  }, desk),
  () => step('changing language keeps the selected route coordinates despite a matching landmark ID', async page => {
    const place = { id: 'W39598493', name: 'Alternate', lat: 10.7771, lon: 106.6954 }, requests = [];
    await page.route('**/api/rpc', route => {
      const data = route.request().postDataJSON();
      if (data.action === 'maps.search') return route.fulfill({ json: { places: [place] } });
      if (data.action === 'maps.route') requests.push([data.destination.lat, data.destination.lon]);
      return route.fallback();
    });
    await type(page, 'origin', '10.7798, 106.6999'); await type(page, 'destination', 'Alternate');
    await page.locator('.place-results button').click(); await submit(page).click(); await page.locator('.route-sheet').waitFor();
    await page.locator('.language-select').selectOption('vi'); await page.locator('.transport-tabs button').nth(1).click();
    await page.locator('.route-sheet').waitFor();
    assert.deepEqual(requests, [[place.lat, place.lon], [place.lat, place.lon]], 'coordinates ' + JSON.stringify(requests));
  }, desk),
  () => step('cancelling tour directions leaves the selected route untouched', async (page, net) => {
    await ends(page); await submit(page).click(); await page.locator('.route-sheet').waitFor();
    await page.locator('.main-nav a').first().click(); await page.waitForFunction(() => location.pathname === '/');
    await page.locator('.tags button').nth(1).click(); await page.waitForFunction(() => location.pathname === '/walk/cathedral');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      document.querySelectorAll('.leaflet')[1].querySelector('.look-actions button').click();
      if (getComputedStyle(document.querySelector('.fold-screen')).visibility !== 'visible') throw new Error('Transition did not start');
      setTimeout(() => document.querySelector('.main-nav a').click(), 120);
    });
    await page.waitForTimeout(1600); assert.equal(new URL(page.url()).pathname, '/walk/cathedral');
    await page.locator('.main-nav a[href="/map"]').click(); await page.locator('.route-sheet').waitFor();
    assert.equal(net.asked('maps.route'), 1, 'routes requested ' + net.asked('maps.route'));
    await page.locator('.collapsed-route button').click();
    assert.equal(await page.locator('#map-origin').inputValue(), '10.7798, 106.6999');
    assert.equal(await page.locator('#map-destination').inputValue(), '10.7770, 106.6953');
  }, desk),
  () => step('a failed destination search clears unrelated origin results', async page => {
    await page.locator('#map-destination').fill('Bravo');
    await type(page, 'origin', 'Ben Thanh'); await page.locator('.place-results button').waitFor();
    await page.route('**/api/rpc', route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }));
    await page.locator('.destination-controls button').last().click(); await page.locator('.map-error').waitFor();
    assert.equal(await page.locator('.place-results button').count(), 0);
  }, desk),
  () => step('late position uses the current interface language', async page => {
    await page.locator('.place-search-actions button').first().tap();
    await page.waitForFunction(() => window.positions.length === 1);
    await page.locator('.language-select').selectOption('vi');
    await page.evaluate(() => window.positions[0]()); await page.waitForFunction(() => document.querySelector('#map-origin')?.value);
    assert.equal(await page.locator('#map-origin').inputValue(), 'Vị trí của tôi');
  }),
  () => step('the buildings stand on the backup tiles too', async page => {
    await page.waitForFunction(() => +document.querySelector('.map-canvas').dataset.modelsDrawn > 0, null, { timeout: 20000 }); await page.waitForTimeout(6000);
    await page.addStyleTag({ content: '.maps-panel>:not(.map-canvas,:has(.map-canvas)),.maplibregl-control-container,.map-canvas~*{display:none!important}' }); await page.waitForTimeout(300);
    const share = await drawnOver(page); assert.ok(share > .01, share.toFixed(4) + ' of the map shows anything but tiles');
  }, { ...desk, lostStreets: true }),
  () => step('the keyboard goes on from the results of a search', async page => {
    await type(page, 'origin', 'Ben Thanh'); await page.locator('.place-results').waitFor(); assert.equal(await focused(page), '.place-results');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.locator('.place-results').waitFor({ state: 'detached' }); assert.equal(await focused(page), '.primary');
    await type(page, 'destination', 'nowhere'); await page.locator('.map-error').waitFor(); assert.equal(await focused(page), '#map-destination');
    await type(page, 'destination', '10.7770, 106.6953'); await submit(page).focus(); await page.keyboard.press('Enter'); await page.locator('.route-sheet').waitFor(); assert.equal(await focused(page), '.route-sheet');
  }, desk),
  () => step('a route that arrives while the map changes to its backup tiles does not empty the page', async page => {
    await ends(page); await page.locator('.map-pin.destination').waitFor(); await page.waitForFunction(() => window.useBackup);
    // Exactly between the drawing of the panel and that of the map, where a timer can fire on a slow phone.
    await page.evaluate(() => { for (const name of ['appendChild', 'insertBefore']) { const add = Node.prototype[name]; Node.prototype[name] = function (node, ...rest) { const added = add.call(this, node, ...rest); if (window.useBackup && node.matches?.('.route-sheet')) { const use = window.useBackup; window.useBackup = null; use(); } return added; }; } });
    await submit(page).click(); await page.waitForTimeout(1500); await page.locator('.route-sheet').waitFor({ timeout: 3000 }); await page.locator('.map-pin.destination').waitFor({ timeout: 3000 });
  }, { ...desk, holdBackup: true }),
  () => step('directions asked for on the walk show both pins beside the search sheet', async page => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); await page.locator('.bottom-nav a').first().tap(); await page.waitForFunction(() => location.pathname === '/'); await page.waitForTimeout(1200);
    await page.locator('.tags button').nth(1).tap(); await page.waitForFunction(() => location.pathname === '/walk/cathedral'); await page.waitForTimeout(2000); await page.locator('.leaflet').nth(1).locator('.look-actions button').first().tap();
    await page.locator('.route-sheet').waitFor(); await page.waitForTimeout(1500); await still(page);
    const top = await page.evaluate(() => document.querySelector('.map-search-sheet').getBoundingClientRect().bottom), bottom = await page.evaluate(() => document.querySelector('.route-sheet').getBoundingClientRect().top);
    for (const pin of ['.map-pin:not(.destination)', '.map-pin.destination']) { const { y } = await center(page, pin); assert.ok(y > top && y < bottom, `${pin} at ${Math.round(y)}, free from ${Math.round(top)} to ${Math.round(bottom)}`); }
  }),
  () => step('a point outside the area is refused where the visitor can read it', async page => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); for (let i = 0; i < 9; i++) { await page.locator('.map-view-controls button').nth(3).tap(); await page.waitForTimeout(150); }
    await page.locator('.pin-handle.origin').tap(); await page.locator('.pin-prompt').waitFor(); await page.touchscreen.tap(30, 700); await page.locator('.pin-prompt strong').waitFor({ timeout: 3000 });
  }, { reducedMotion: 'reduce' }),
  () => step('a point is picked on the map with the keyboard alone', async page => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); await page.locator('.pin-handle.origin').focus(); await page.keyboard.press('Enter'); await page.locator('.pick-cross').waitFor({ timeout: 3000 }); await focusOn(page, '.maplibregl-canvas');
    await page.keyboard.press('Escape'); await page.locator('.pin-prompt').waitFor({ state: 'detached' }); await focusOn(page, '.pin-handle.origin');
    await page.keyboard.press('Enter'); await page.locator('.pick-cross').waitFor(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500); await page.keyboard.press('Enter'); await moved(page); await focusOn(page, '.pin-handle.origin'); assert.equal(await page.locator('.pin-prompt').count(), 0, 'Picking started again');
    const pin = await center(page, '.map-pin'), map = await page.locator('.map-canvas').boundingBox(); assert.ok(pin.x > map.x && pin.x < map.x + map.width);
  }, desk),
  () => step('the first press after typing a destination reaches its button', async (page, net) => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); const field = page.locator('#map-destination');
    for (const [text, press] of [['Ben', point => page.mouse.click(point.x, point.y)], ['qqq', point => page.touchscreen.tap(point.x, point.y)]]) {
      await field.fill(text); await page.locator('.landmark-menu').waitFor(); await press(await center(page, '.transport-tabs button:nth-child(2)'));
      await page.waitForFunction(() => document.querySelector('.transport-tabs button:nth-child(2)').getAttribute('aria-pressed') === 'true', null, { timeout: 3000 }); await page.locator('.landmark-menu').waitFor({ state: 'detached', timeout: 3000 });
      await page.locator('.transport-tabs button').first().click();
    }
    await field.fill('Ben'); await page.locator('.landmark-menu').waitFor(); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.locator('.landmark-menu').waitFor({ state: 'detached', timeout: 3000 });
  }),
  () => step('a key held down on a pin starts picking once and picks nothing', async page => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); await page.locator('.pin-handle.origin').focus();
    for (let i = 0; i < 6; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(40); } await page.keyboard.up('Enter'); await page.waitForTimeout(400);
    assert.equal(await page.locator('.map-pin').count(), 0, 'A point was picked'); assert.equal(await page.locator('.pin-prompt').count(), 1);
  }, desk),
  () => step('directions asked for while a pin is being picked end the picking', async page => {
    await page.waitForFunction(() => !document.querySelector('.map-view-controls button').disabled); await page.locator('.pin-handle.origin').click(); await page.locator('.pin-prompt').waitFor();
    await page.locator('.main-nav a').first().click(); await page.waitForFunction(() => location.pathname === '/'); await page.waitForTimeout(600); await page.locator('.tags button').nth(1).click(); await page.waitForFunction(() => location.pathname === '/walk/cathedral'); await page.waitForTimeout(600);
    await page.locator('.leaflet').nth(1).locator('.look-actions button').first().click(); await page.locator('.route-sheet').waitFor(); assert.equal(await page.locator('.pin-prompt').count(), 0); assert.ok(await page.locator('.map-search-sheet').isVisible());
    await page.mouse.click(640, 700); await page.waitForTimeout(500); assert.equal(await page.locator('.route-sheet').count(), 1, 'A tap on the map removed the route');
  }, desk),
  () => step('a press on a pin that slips a little is still a press', async page => {
    await page.locator('#map-origin').fill('Ben Thanh'); const { x, y } = await center(page, '.pin-handle.origin'); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 6, y + 7, { steps: 3 }); await page.mouse.up();
    await page.locator('.pin-prompt').waitFor({ timeout: 3000 }); assert.equal(await page.locator('#map-origin').inputValue(), 'Ben Thanh');
  }, desk),
  () => step('a map that cannot load while online does not say that the visitor is offline', async page => {
    const notice = page.locator('.map-loading [role=alert]'); await notice.waitFor(); assert.match(await notice.innerText(), /Street map unavailable/); await page.locator('.map-loading button').waitFor();
  }, { lostPanel: true }),
  () => step('a transit planner that did not load is loaded again on the next search', async page => {
    await type(page, 'origin', '10.7722, 106.6983'); await type(page, 'destination', '10.8020, 106.7415'); await page.locator('.transport-tabs button').nth(2).click();
    await page.locator('.map-error').waitFor(); assert.match(await page.locator('.map-error').innerText(), /unavailable/);
    await submit(page).click(); await page.locator('.route-line-chips').waitFor({ timeout: 15000 });
  }, { lostPlanner: 1 }),
  () => step('a stalled transit download is retried after the planner times out', async page => {
    let downloads = 0;
    await page.context().route('**/data/hcm-transit.json', route => {
      if (++downloads > 1) return route.continue(); // Leave the first download unanswered.
    });
    await type(page, 'origin', '10.7722, 106.6983'); await type(page, 'destination', '10.8020, 106.7415');
    await page.locator('.transport-tabs button').nth(2).click();
    await page.locator('.map-error').waitFor({ timeout: 30000 });
    assert.equal(downloads, 1);
    await submit(page).click();
    await page.locator('.route-line-chips,.map-error').first().waitFor({ timeout: 30000 });
    assert.equal(downloads, 2);
    assert.ok(await page.locator('.route-line-chips').isVisible());
  }),
  () => step('a pin moved during a search ends that search', async (page, net) => {
    await ends(page); await pinned(page);
    net.hold('maps.route'); await submit(page).click(); await page.waitForFunction(() => document.querySelector('.map-submit')?.disabled);
    await dragStart(page); await moved(page); await idle(page);
    await net.release(); await page.waitForTimeout(300); assert.equal(await page.locator('.route-summary').count(), 0, 'The old route came back');
    await submit(page).click(); await page.locator('.route-summary').waitFor();
  }, desk),
  () => step('a late position does not replace the start chosen meanwhile', async page => {
    await ends(page); await pinned(page);
    await page.locator('.place-search-actions button').first().click(); await page.waitForFunction(() => window.positions.length === 1);
    await dragStart(page); await moved(page); await page.evaluate(() => window.positions[0]()); await page.waitForTimeout(300);
    assert.equal(await page.locator('#map-origin').inputValue(), '1 Audit Street'); await idle(page);
  }, desk),
  () => step('a pin keeps following the pointer when the address of its last place arrives', async (page, net) => {
    await ends(page); await pinned(page);
    net.hold('maps.reverse'); await dragStart(page); await page.waitForFunction(() => /^10\./.test(document.querySelector('#map-origin').value) && document.querySelector('#map-origin').value !== '10.7798, 106.6999'); await still(page);
    await dragStart(page, 60, -40, async () => { const before = await center(page); await net.release(); await moved(page); assert.ok(near(before, await center(page)), 'The pin left the pointer'); });
    await page.waitForTimeout(300); assert.equal(net.asked('maps.reverse'), 2, 'The second move was lost');
  }, desk),
  () => step('a pin dropped outside the area goes back to its place', async page => {
    await ends(page); await pinned(page);
    for (let i = 0; i < 9; i++) { await page.locator('.map-view-controls button').nth(3).click(); await page.waitForTimeout(150); }
    // Both pins now stand on one spot; the second one is on top.
    const pin = '.map-pin.destination', before = await center(page, pin); await dragStart(page, 380, 200, undefined, pin); await page.locator('.map-error').waitFor(); await page.waitForTimeout(300);
    assert.ok(near(before, await center(page, pin)), 'The pin stands where no route can end'); assert.equal(await page.locator('#map-destination').inputValue(), '10.7770, 106.6953');
  }, desk),
  () => step('a building that failed to load is tried again after the next move', async page => {
    await page.waitForFunction(() => document.querySelector('.map-canvas').dataset.siteModels === 'partial');
    await page.locator('.map-view-controls button').nth(2).click(); await page.waitForFunction(() => { const { siteModels, modelsDrawn } = document.querySelector('.map-canvas').dataset; return siteModels === 'ready' && +modelsDrawn > 0; });
  }, { ...desk, lostModels: 2 }),
  ...[['en', 'My location'], ['ko', '내 위치'], ['vi', 'Vị trí của tôi']].map(([locale, name]) => () => step('my location is named in the chosen language: ' + locale, async page => {
    await page.locator('.language-select').selectOption(locale); await page.locator('.place-search-actions button').first().tap(); await page.waitForFunction(() => window.positions.length === 1);
    await page.evaluate(() => window.positions[0]()); await page.waitForFunction(() => document.querySelector('#map-origin')?.value); assert.equal(await page.locator('#map-origin').inputValue(), name);
  })),
  () => step('landmarks are found without Vietnamese marks', async page => {
    for (const [query, name] of [['duc ba', 'Notre'], ['doc lap', 'Independence']]) { await page.locator('#map-destination').fill(query); await page.locator('.landmark-menu').waitFor(); assert.match((await page.locator('#landmark-options').innerText()), new RegExp(name)); }
  }),
];
await Promise.all(Array.from({ length: 3 }, async () => { while (steps.length) await steps.shift()(); }));
await browser.close(); console.log(JSON.stringify({ checks, failures }, null, 2));
