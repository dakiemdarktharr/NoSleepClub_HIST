// A room whose database goes away and comes back, in a real browser with the real recognition model.
// The browser talks to the real server code over an in-memory database. Nothing leaves this computer:
// no real room, database or map service is contacted. Needs `npm run build` and `npm run preview`.
//   node --import tsx scripts/audit-room-outage.mts
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { dispatch } from '../server/rpc.js';
import { memoryDb } from '../tests/memory-db.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173', db = memoryDb(), checks: string[] = [];
const GONE = 'Chưa kết nối được kho dữ liệu. Hãy thử lại sau.';
// What the network and the database do to a call. `reply` means the server finished but the browser never heard.
type Fault = '503' | 'offline' | 'reply' | undefined;
let fault: (action: string) => Fault = () => undefined;
const outage = (kind: Fault) => { fault = () => kind; }, recovered = () => { fault = () => undefined; };
const serve = (ip: string) => async (route: any) => {
  const body = JSON.parse(route.request().postData()), kind = fault(body.action);
  if (kind === 'offline') return route.abort('connectionfailed');
  if (kind === '503') return route.fulfill({ status: 503, json: { error: GONE } });
  let status = 200, json: any;
  try { json = await dispatch(db, { headers: { 'x-vercel-forwarded-for': ip }, socket: {} } as any, body); }
  catch (error: any) { if (!error.code) throw error; status = error.code; json = { error: error.message }; }
  return kind === 'reply' ? route.abort('connectionfailed') : route.fulfill({ status, json });
};
const stored = async () => (await db.collection('footages').find({}).toArray()).map(item => `${item.label}:${item.status}`).sort();
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
const errors: string[] = [];
async function visitor(ip: string) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route('**/api/rpc', serve(ip));
  const page = await context.newPage(); page.setDefaultTimeout(20000); page.on('pageerror', (error: Error) => errors.push(error.message));
  await page.addInitScript('globalThis.__name = value => value'); // tsx names inner functions with a helper the page does not have
  // A camera that shows a published photo of the guide.
  await page.addInitScript(() => Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
    const image = new Image(); image.src = '/guide/' + ((window as any).scene || 'post-office') + '.jpg'; await image.decode();
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!; canvas.width = 960; canvas.height = 640;
    const stream = canvas.captureStream(12), track = stream.getVideoTracks()[0];
    const draw = () => { if (track.readyState === 'ended') return; context.drawImage(image, 0, 0, 960, 640); requestAnimationFrame(draw); }; draw(); return stream;
  } }));
  return page;
}
const settled = (page: any, path: string) => page.waitForFunction((path: string) => location.pathname === path && getComputedStyle(document.querySelector('.fold-screen')!).visibility === 'hidden', path);
const menu = async (page: any) => { await page.locator('.menu-button').click(); return page.getByRole('dialog'); };
const close = (page: any) => page.getByRole('dialog').locator('.modal-heading button').click();
async function record(page: any, scene: string, name: string) {
  await page.evaluate((scene: string) => { (window as any).scene = scene; }, scene);
  await page.locator('.camera-start').click(); await page.locator('.capture-button').click();
  await page.locator('#place-name').fill(name, { timeout: 30000 });
}
const save = (page: any) => page.locator('.draft-form .primary').click();
const refused = async (page: any, message: RegExp) => { await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('.draft-form .primary')?.disabled && !!document.querySelector('[role=dialog] p.warning[role=alert]'), null, { timeout: 90000 }); assert.match(await page.getByRole('dialog').locator('p.warning[role=alert]').innerText(), message); };
const accepted = (page: any) => page.locator('#place-name').waitFor({ state: 'detached', timeout: 90000 });
const DOWN = /Cannot connect to the server/;
try {
  const owner = await visitor('203.0.113.1');
  // 1. The public walk does not need the database at all.
  outage('503'); await owner.goto(base + '/'); await owner.locator('.cover-foot .primary').click();
  await owner.waitForFunction(() => location.pathname === '/walk/post-office'); assert.equal(await owner.locator('.error-toast').count(), 0);
  checks.push('outage: the published walk opens without an error');

  // 2. Teaching during an outage: no room is announced, and the recording stays.
  await owner.goto(base + '/teach'); await record(owner, 'post-office', 'Desk'); await save(owner); await refused(owner, DOWN);
  assert.equal(await owner.locator('#place-name').inputValue(), 'Desk'); assert.equal(new URL(owner.url()).search, '');
  assert.equal(await owner.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('nosleepclub-hist-room')).length), 0);
  const [download] = await Promise.all([owner.waitForEvent('download'), owner.getByRole('dialog').locator('.modal-actions button').first().click()]);
  assert.ok(statSync(await download.path()).size > 1000); assert.deepEqual(await stored(), []);
  checks.push('outage: saving is refused in words, no room appears, the draft stays and can be downloaded');
  recovered(); await save(owner); await accepted(owner); assert.deepEqual(await stored(), ['Desk:ready']);
  checks.push('recovered: the same draft is saved once');

  // 3. The upload breaks halfway, then only the last reply is lost.
  let chunks = 0; fault = action => action === 'footage.chunk' && chunks++ === 0 ? undefined : chunks ? 'offline' : undefined;
  await owner.reload(); await settled(owner, '/teach'); await record(owner, 'cathedral', 'Church'); await save(owner); await refused(owner, DOWN);
  assert.deepEqual(await stored(), ['Church:pending', 'Desk:ready']);
  const room = await owner.evaluate(() => JSON.parse(localStorage.getItem('nosleepclub-hist-room-v1:' + localStorage.getItem('nosleepclub-hist-room-v1'))!));
  recovered(); const guest = await visitor('203.0.113.2');
  await guest.goto(`${base}/camera?room=${room.id}#view=${room.readKey}`); await guest.locator('.camera-start-page p', { hasText: '1' }).waitFor();
  let list = await menu(guest); assert.deepEqual(await list.locator('.footage h3').allInnerTexts(), ['Desk']); await close(guest);
  checks.push('partial upload: a second visitor with the read link sees only the finished clip');
  let finished = false; fault = action => finished ? 'offline' : action === 'footage.complete' ? (finished = true, 'reply') : undefined;
  await save(owner); await refused(owner, DOWN); assert.deepEqual(await stored(), ['Church:ready', 'Desk:ready']);
  const form = owner.locator('.draft-form');
  await form.locator('.draft-options summary').click();
  const locked = await form.locator('#place-name, #linked-site, #footage-kind, input[type=checkbox]').evaluateAll((inputs: HTMLInputElement[]) => inputs.map(input => input.disabled));
  await close(owner);
  const warning = await owner.locator('.leaving p').innerText();
  assert.match(warning, /may already be saved/i);
  assert.deepEqual(locked, [true, true, true, true]);
  await owner.locator('.leaving button').first().click();
  await form.locator('.draft-options summary').click();
  assert.match(await form.innerText(), /may already be saved/i);
  checks.push('lost reply: the original metadata is locked and closing the draft explains the uncertainty');
  const finishedId = (await db.collection('footages').findOne({ label: 'Church' }))!.footageId;
  recovered(); await save(owner); await accepted(owner); assert.deepEqual(await stored(), ['Church:ready', 'Desk:ready']);
  assert.equal((await db.collection('footages').findOne({ label: 'Church' }))!.footageId, finishedId, 'a retry replaced the completed upload');
  checks.push('lost reply: saving again leaves one copy, no half clip');

  // 4. A room that cannot be loaded never looks empty.
  for (const kind of ['503', 'offline'] as const) {
    outage(kind); await guest.goto(base + '/camera'); const start = guest.locator('.camera-start-page');
    await start.locator('.room-failed').waitFor(); assert.ok(await start.locator('.room-failed button').evaluate((button: Element) => { const { color, backgroundColor } = getComputedStyle(button); return color !== backgroundColor; }), 'Retry has no visible words'); assert.doesNotMatch(await start.innerText(), /\b0\b/);
    if (process.env.OUT) await guest.screenshot({ path: `${process.env.OUT}/room-${kind}.png` });
    await guest.locator('.error-toast button').click(); list = await menu(guest); await list.locator('.room-failed').waitFor();
    assert.equal(await list.getByText('No places yet').count(), 0);
    if (process.env.OUT) await guest.screenshot({ path: `${process.env.OUT}/menu-${kind}.png` });
    await list.locator('.room-failed button').click(); await list.locator('.warning[role=alert]').waitFor(); assert.match(await list.locator('.warning[role=alert]').innerText(), DOWN); await list.locator('.room-failed').waitFor();
    recovered(); await list.locator('.room-failed button').click(); await list.locator('.footage').nth(1).waitFor();
    assert.equal(await list.locator('.room-failed').count(), 0); await close(guest);
    checks.push(`${kind}: the room says that it could not be loaded, and Retry brings its 2 places back`);
  }
  // 5. Another room's key opens nothing.
  const stranger = await visitor('203.0.113.3'); await stranger.goto(`${base}/camera?room=${room.id}#view=${'a'.repeat(64)}`);
  await stranger.locator('.room-failed').waitFor(); assert.match(await stranger.locator('.error-toast').innerText(), /lacks permission/);
  assert.equal((await (await menu(stranger)).locator('.footage').count()), 0);
  checks.push('a wrong key is refused and shows no places');
  assert.deepEqual(errors, []); console.log(JSON.stringify({ checks, stored: await stored(), errors }, null, 2));
} finally { await browser.close(); }
