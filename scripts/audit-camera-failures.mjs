// What the camera page does when the camera goes away, is missing, or an image cannot be read.
// The recognition worker is replaced by a stand-in, so no model is downloaded: this is about the page, not about recognition.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const target = process.env.AUDIT_URL || 'http://127.0.0.1:5173', { hostname } = new URL(target);
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
const checks = [], failures = [];
async function step(name, run, { camera = 'works', failures: broken = 0 } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route(url => url.hostname !== hostname, route => route.abort());
  await context.route('**/api/rpc', route => route.fulfill({ status: 503, json: { error: 'No room in this check' } }));
  await context.addInitScript(({ camera, broken }) => {
    window.audit = { tracks: [], predictions: 0, camera };
    window.Worker = class { postMessage({ id, action }) { setTimeout(() => {
      if (action !== 'predict') { this.onmessage?.({ data: { id, result: 1 } }); return; }
      window.audit.predictions++;
      this.onmessage?.({ data: broken-- > 0 ? { id, error: 'Không xử lý được hình ảnh.' } : { id, result: { label: null, reason: 'Khung cảnh chưa có trong bộ mẫu', similarity: 0, inliers: 0, latencyMs: 5 } } });
    }, 20); } terminate() {} addEventListener() {} };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      if (window.audit.camera === 'missing') throw new DOMException('Requested device not found', 'NotFoundError');
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480; const context = canvas.getContext('2d');
      const stream = canvas.captureStream(12), track = stream.getVideoTracks()[0]; window.audit.tracks.push(track);
      const draw = () => { if (track.readyState === 'ended') return; context.fillStyle = `hsl(${performance.now() / 20 % 360} 60% 50%)`; context.fillRect(0, 0, 640, 480); requestAnimationFrame(draw); }; draw(); return stream;
    } });
  }, { camera, broken });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  try {
    await page.goto(target + '/camera', { waitUntil: 'domcontentloaded' }); await page.locator('.camera-start').waitFor({ timeout: 30000 });
    await run(page); checks.push(name);
  } catch (error) { failures.push(`${name}: ${error.message.split('\n')[0]}`); }
  finally { await context.close(); }
}
const live = page => page.locator('.camera-topline').waitFor();
const start = async page => { await page.locator('.camera-start').click(); await live(page); await page.waitForFunction(() => window.audit.predictions > 1); };
const steps = [
  () => step('a camera that is taken away gives the start page back, with a reason', async page => {
    await start(page); await page.evaluate(() => { const track = window.audit.tracks.at(-1); track.stop(); track.dispatchEvent(new Event('ended')); });
    await page.locator('.camera-start').waitFor(); assert.match(await page.locator('.error-toast').innerText(), /camera stopped/i);
    await page.locator('.error-toast button').click(); await start(page); assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  () => step('stopping the camera oneself shows no error', async page => {
    await start(page); await page.locator('.camera-actions button').nth(1).click(); await page.locator('.camera-start').waitFor(); await page.waitForTimeout(300);
    assert.equal(await page.locator('.error-toast').count(), 0); assert.ok(await page.evaluate(() => window.audit.tracks.every(track => track.readyState === 'ended')));
  }),
  () => step('a device without a camera says so in the chosen language', async page => {
    await page.locator('.camera-start').click(); assert.match(await page.locator('.error-toast').innerText(), /No camera was found/); assert.ok(await page.locator('.camera-start').isEnabled());
  }, { camera: 'missing' }),
  () => step('one image that cannot be read does not end recognition', async page => {
    await page.locator('.camera-start').click(); await live(page); await page.waitForFunction(() => window.audit.predictions > 4);
    assert.equal(await page.locator('.error-toast').count(), 0); assert.equal(await page.locator('.finding').count(), 0);
  }, { failures: 1 }),
  () => step('recognition that keeps failing turns the camera off and says why', async page => {
    await page.locator('.camera-start').click(); await page.locator('.error-toast').waitFor(); await page.locator('.camera-start').waitFor();
    assert.ok(await page.evaluate(() => window.audit.tracks.every(track => track.readyState === 'ended')));
  }, { failures: 1e9 }),
  () => step('a left swipe over the camera opens Maps, a short one does not', async page => {
    await start(page); const client = await page.context().newCDPSession(page);
    const swipe = async distance => { const at = x => [{ x, y: 400, id: 1 }]; await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(320) }); for (let i = 1; i <= 6; i++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(320 - distance * i / 6) }); await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); };
    await swipe(30); await page.waitForTimeout(300); assert.equal(new URL(page.url()).pathname, '/camera');
    await swipe(200); await page.waitForFunction(() => location.pathname === '/map');
  }),
];
await Promise.all(Array.from({ length: 2 }, async () => { while (steps.length) await steps.shift()(); }));
await browser.close();
console.log(JSON.stringify({ checks, failures }, null, 2)); if (failures.length) process.exitCode = 1;
