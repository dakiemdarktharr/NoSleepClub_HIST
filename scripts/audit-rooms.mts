// Own rooms, other people's rooms and the camera that uses them, in a real browser. Needs `npm run build` and `npm run preview`.
// The browser talks to the real server code over an in-memory database; a stand-in for the recognition worker names the model it was given.
// No real room, database or map service is contacted.
//   node --import tsx scripts/audit-rooms.mts
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dispatch } from '../server/rpc.js';
import { trainFewShot } from '../src/fewshot.js';
import { PUBLIC_MODEL_URL, PUBLIC_REFERENCE_IDS } from '../src/tour/publicModel.js';
import { memoryDb } from '../tests/memory-db.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173', db = memoryDb(), checks: string[] = [], failures: string[] = [], errors: string[] = [];
type Options = { portrait?: boolean; slowTraining?: number; modelRefused?: boolean; storageBlocked?: boolean; workerGone?: boolean };
const worker = ({ slowTraining = 20, modelRefused = false }: Options) => `let clips = 0; self.onmessage = ({ data: { id, action, model, sourceIds, t } }) => { if (action === 'restore') clips = model.sourceIds.length;
  const result = action === 'evaluate' ? { label: 'Word' } : action === 'predict' ? { label: 'model of ' + clips, reason: '', similarity: .9, inliers: 40, immediate: true, latencyMs: 5 } : action === 'extract' ? { feature: { t, embedding: Array.from({ length: 384 }, (_, i) => i ? 0 : 1), points: [], descriptors: '', width: 288, height: 512, sharpness: 99, brightness: 99 } }
    : action === 'train' ? { version: 'fewshot-dinov2-v3', featureModel: 'dinov2-small-q8-orb-v1', sourceIds, trainedAt: '2027-01-01T00:00:00Z', classes: [], supports: [] } : true;
  setTimeout(() => self.postMessage(${modelRefused} && action === 'restore' ? { id, error: 'refused' } : { id, result }), action === 'train' ? ${slowTraining} : 20); };`;
const request = (ip: string) => ({ headers: { 'x-vercel-forwarded-for': ip }, socket: {} }) as any;
async function addClip(roomId: string, label: string, kind = 'reference') {
  const footageId = randomUUID(); await db.collection('frames').insertOne({ footageId, n: 0, feature: {} } as any);
  await db.collection('footages').insertOne({ roomId, footageId, label, background: false, kind, status: 'ready', frameCount: 1, duration: 5, size: 10, chunks: 1, mime: 'video/webm', cover: 'data:image/jpeg;base64,AA==', createdAt: new Date(), reservation: 0 } as any);
}
let owners = 10; // Every owner has an address of their own.
async function makeRoom(...labels: string[]) {
  const room = await dispatch(db, request('203.0.113.' + ++owners), { action: 'workspace.create' }) as any;
  for (const label of labels) await addClip(room.id, label);
  return room as { id: string; readKey: string; writeKey: string };
}
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
type Net = { delay?: (action: string) => Promise<void>; coverSize?: number; created?: boolean; afterList?: () => Promise<void>; calls: string[]; down: boolean; slow: number };
async function step(name: string, stored: object | null, run: (page: any, net: Net, context: any) => Promise<void>, options: Options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block' }), net: Net = { calls: [], down: false, slow: 0 };
  await context.route((url: URL) => url.origin !== new URL(base).origin, (route: any) => route.abort());
  await context.route(/vision\.worker/, (route: any) => options.workerGone ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ contentType: 'text/javascript', body: worker(options) }));
  await context.route('**/api/rpc', async (route: any) => {
    const body = JSON.parse(route.request().postData()); net.calls.push(body.action); if (net.down) return route.abort('connectionfailed');
    if (net.slow && body.action === 'workspace.get') await new Promise(resolve => setTimeout(resolve, net.slow));
    if (body.action === 'footage.create') net.coverSize = body.data.cover.length;
    try {
      const json = await dispatch(db, request('203.0.113.8'), body);
      if (body.action === 'footage.create') net.created = true;
      if (body.action === 'workspace.get') await net.afterList?.();
      await net.delay?.(body.action);
      await route.fulfill({ json });
    } catch (error: any) { await route.fulfill({ status: error.code || 500, json: { error: error.message } }).catch(() => {}); }
  });
  await context.addInitScript('globalThis.__name = value => value'); // tsx names inner functions with a helper the page does not have
  await context.addInitScript(({ room, storageBlocked, portrait }: any) => {
    if (location.protocol === 'about:') return;
    if (storageBlocked) for (const name of ['localStorage', 'indexedDB']) Object.defineProperty(window, name, { get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } });
    else if (room && !localStorage.length) { localStorage.setItem('nosleepclub-hist-room-v1:' + room.id, JSON.stringify(room)); localStorage.setItem('nosleepclub-hist-room-v1', room.id); }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!; canvas.width = portrait ? 240 : 640; canvas.height = portrait ? 512 : 480; const stream = canvas.captureStream(12);
      if ((window as any).gate) {
        (window as any).lateTrack ||= stream.getVideoTracks()[0];
        await (window as any).gate();
      }
      if (portrait) {
        const pixels = context.createImageData(canvas.width, canvas.height);
        let seed = 42;
        for (let i = 0; i < pixels.data.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          pixels.data[i] = i % 4 === 3 ? 255 : seed >>> 24;
        }
        const draw = () => {
          if (stream.getVideoTracks()[0].readyState === 'ended') return;
          context.putImageData(pixels, 0, 0); setTimeout(draw, 80);
        };
        draw(); return stream;
      }
      const draw = () => { if (stream.getVideoTracks()[0].readyState === 'ended') return; for (let x = 0; x < 640; x += 16) for (let y = 0; y < 480; y += 16) { context.fillStyle = Math.random() > .5 ? '#eee' : '#222'; context.fillRect(x, y, 16, 16); } setTimeout(draw, 60); }; draw(); return stream;
    } });
  }, { room: stored, portrait: options.portrait, storageBlocked: !!options.storageBlocked });
  context.setDefaultTimeout(8000); const page = await context.newPage(); page.on('pageerror', (error: Error) => errors.push(error.message));
  try { await run(page, net, context); checks.push(name); } catch (error) { process.exitCode = 1; failures.push(name + ': ' + (error as Error).message.split('\n').slice(0, 3).join(' ')); }
  finally { await context.close(); }
}
const menu = async (page: any) => { await page.locator('.menu-button').click(); return page.getByRole('dialog'); };
const close = (page: any) => page.locator('.modal-heading button').click();
const places = (page: any, ...names: string[]) => page.waitForFunction((names: string[]) => JSON.stringify([...document.querySelectorAll('[role=dialog] .footage h3')].map(item => item.textContent)) === JSON.stringify(names), names);
const result = (page: any, text: string) => page.locator('.recognition-result strong', { hasText: text }).waitFor();
const teach = async (page: any) => { await menu(page); await page.locator('.menu-links button').nth(1).click(); await page.waitForFunction(() => location.pathname === '/teach'); };
const focused = (page: any) => page.evaluate(() => document.activeElement!.className.split(' ')[0] || document.activeElement!.tagName);
const link = (room: { id: string; readKey: string }) => `${base}/?room=${room.id}#view=${room.readKey}`;
const own = await makeRoom('My clip'), friend = await makeRoom('Friend clip'), two = await makeRoom('One', 'Two'), pair = await makeRoom('One', 'Two'), mine = await makeRoom('Old clip'), tabs = await makeRoom('One', 'Two'), keys = await makeRoom('One', 'Two');
const retryRoom = await makeRoom('One', 'Two'), delayed = await makeRoom('First');
const evaluated = await makeRoom('Word'), edited = await makeRoom('Word');
for (const room of [evaluated, edited]) await addClip(room.id, 'Word', 'validation');
async function evaluateClips(page: any) {
  await menu(page); await places(page, 'Word', 'Word');
  await page.locator('.advanced-tools summary').click();
  await page.locator('.advanced-tools button').last().click();
  await page.locator('.evaluation-report').waitFor();
}
const portraitRoom = await makeRoom(), shared = await makeRoom('Guest clip');
const clip = await db.collection('footages').findOne({ roomId: shared.id });
await db.collection('chunks').insertOne({ footageId: clip!.footageId, n: 0, data: Buffer.alloc(10) });
// Hold a reply after the in-memory server has completed the action, without
// blocking later requests from the same page.
function holdReply(net: Net, action: string, reject = false) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  net.delay = async name => {
    if (name !== action) return;
    net.delay = undefined;
    await held;
    if (reject) throw Object.assign(new Error('Offline'), { code: 503 });
  };
  return async (page: any) => {
    assert.equal(net.delay, undefined, action + ' was not held');
    const reply = page.waitForResponse((response: any) => response.url().endsWith('/api/rpc') && response.request().postDataJSON().action === action);
    release(); await (await reply).finished(); await page.waitForTimeout(450);
  };
}
async function waitUntilHeld(page: any, net: Net) {
  for (let i = 0; net.delay && i < 100; i++) await page.waitForTimeout(50);
  assert.equal(net.delay, undefined, 'the simulated server did not capture the request');
}
async function publishModel(roomId: string) {
  const clips = await db.collection('footages').find({ roomId }).toArray();
  const modelArtifact = trainFewShot(clips.map((item, i) => ({
    footageId: item.footageId, label: item.label, background: false, embedding: i ? [0, 1] : [1, 0],
  })) as any, clips.map(item => item.footageId).sort());
  await db.collection('workspaces').updateOne({ roomId }, { $set: { modelArtifact } });
}
const racing = await makeRoom('Keep', 'Remove'), failing = await makeRoom('Keep', 'Remove'), guest = await makeRoom('Guest');
const changing = await makeRoom('Own');
const saved = await makeRoom(), failedSave = await makeRoom();
const steps = [
  () => step('a late room confirmation does not interrupt loading the public model', { id: guest.id, readKey: 'f'.repeat(64) }, async (page, net) => {
    const confirm = holdReply(net, 'workspace.get');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const model = trainFewShot(PUBLIC_REFERENCE_IDS.map((id, i) => ({
      footageId: id, label: 'tour:' + id.split(':')[1], background: false,
      embedding: PUBLIC_REFERENCE_IDS.map((_, j) => i === j ? 1 : 0),
    })) as any, [...PUBLIC_REFERENCE_IDS].sort());
    await page.route('**' + PUBLIC_MODEL_URL, async (route: any) => {
      await pending; await route.fulfill({ json: model });
    });
    await page.goto(link(guest)); await waitUntilHeld(page, net);
    await menu(page); await page.locator('.tour-source-choice select').selectOption('public'); await close(page);
    const loading = page.waitForRequest('**' + PUBLIC_MODEL_URL);
    await page.locator('.camera-start').click(); await loading;
    await confirm(page); release();
    await result(page, 'model of ' + PUBLIC_REFERENCE_IDS.length);
    assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  () => step('a failed refresh during initial model loading lets the visitor restart', null, async (page, net) => {
    const release = holdReply(net, 'model.get');
    await page.goto(link(guest)); await waitUntilHeld(page, net);
    await page.locator('.camera-start').click(); await page.locator('.recognition-result').waitFor();
    await page.route('**/api/rpc', async (route: any) => route.request().postDataJSON().action === 'model.get'
      ? route.fulfill({ status: 503, json: { error: 'Offline' } }) : route.fallback());
    await menu(page); await page.locator('[role=dialog] button.wide').last().click();
    await page.locator('[role=dialog] .warning').waitFor(); await close(page); await release(page);
    assert.equal(await page.locator('.camera-start').count(), 1, 'stuck preparing after a manual refresh');
  }),
  () => step('a failed model refresh never points the running label to a replacement clip', null, async (page, net) => {
    const target = await makeRoom('model of 1');
    const bind = async (siteId: string) => db.collection('footages').updateOne({ roomId: target.id }, { $set: { siteId } });
    await bind('post-office');
    await page.goto(link(target)); await page.locator('.camera-start').click();
    const story = page.locator('.recognized-story');
    await story.waitFor();
    const first = await page.locator('.recognition-result strong').innerText();
    await db.collection('footages').deleteOne({ roomId: target.id });
    await addClip(target.id, 'model of 1'); await bind('palace');
    const release = holdReply(net, 'model.get', true);
    const refresh = page.locator('[role=dialog] button.wide').last();
    await menu(page); await refresh.click(); await waitUntilHeld(page, net);
    await release(page); await page.locator('[role=dialog] .warning').waitFor(); await close(page);
    await page.waitForTimeout(300);
    const label = await page.locator('.recognition-result strong').innerText();
    assert.ok(label === first || label === 'model of 1' && await story.count() === 0, 'old model linked to ' + label);
    await menu(page); await refresh.click(); await close(page);
    await result(page, 'Independence Palace'); await story.click();
    await page.waitForFunction(() => location.pathname === '/walk/palace');
  }),
  ...['permission', 'previous room request', 'failed model'].map(phase => () => step('a confirmed room key resumes recognition during ' + phase, { id: guest.id, readKey: 'f'.repeat(64) }, async (page, net, context) => {
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    if (phase !== 'permission') await context.route('**/api/rpc', async (route: any) => {
      if (phase === 'failed model' && route.request().postDataJSON().action === 'model.get') return route.fulfill({ status: 503, json: { error: 'Offline' } });
      if (route.request().postDataJSON().key === 'f'.repeat(64)) await held;
      await route.fallback();
    });
    const release = holdReply(net, 'workspace.get');
    await page.goto(link(guest)); await waitUntilHeld(page, net);
    if (phase === 'permission') await page.evaluate(() => {
      (window as any).gate = () => new Promise<void>(resolve => { (window as any).allow = resolve; });
    });
    await page.locator('.camera-start').click();
    if (phase === 'permission') await page.waitForFunction(() => !!(window as any).allow);
    else await page.locator('.recognition-result').waitFor();
    const model = page.waitForResponse((r: any) => r.url().endsWith('/api/rpc') && r.request().postDataJSON().action === 'model.get');
    await release(page); await model;
    if (phase === 'permission') await page.evaluate(() => (window as any).allow());
    finish();
    if (phase === 'failed model') {
      await page.locator('.error-toast').waitFor();
      assert.equal(await page.locator('.camera-start').count(), 1, 'failed key refresh left the camera preparing');
      return;
    }
    await result(page, 'model of 1');
    assert.equal(await page.locator('.error-toast').count(), 0);
  })),
  ...[false, true].map(fail => () => step('saving closes the discard prompt even if the upload ' + (fail ? 'fails' : 'succeeds'), fail ? failedSave : saved, async (page, net, context) => {
    let resume!: () => void;
    const held = new Promise<void>(resolve => { resume = resolve; });
    await context.route('**/api/rpc', async (route: any) => {
      if (route.request().postDataJSON().action === 'footage.create') {
        await held;
        if (fail) return route.abort('connectionfailed');
      }
      await route.fallback();
    });
    await page.goto(base + '/teach'); await page.locator('.camera-start').click();
    await page.locator('.capture-button').click(); await page.waitForTimeout(1500); await page.locator('.capture-button').click();
    await page.locator('#place-name').fill('Pending'); await close(page); await page.locator('.leaving').waitFor();
    const uploading = page.waitForRequest((r: any) => r.url().endsWith('/api/rpc') && r.postDataJSON().action === 'footage.create');
    await page.locator('.draft-form .primary').click(); await uploading;
    const discard = page.locator('.leaving button').last();
    const accepted = await discard.count() && await discard.isEnabled();
    if (accepted) await discard.click();
    resume();
    if (fail) {
      await page.waitForFunction(() => !document.querySelector('#place-name') || document.querySelector('.draft-form .primary:enabled'));
      assert.equal(await page.locator('#place-name').count(), 1, 'lost the draft after a failed save');
      assert.equal(await page.locator('#place-name').inputValue(), 'Pending');
      await close(page); await discard.click(); await page.locator('#place-name').waitFor({ state: 'detached' });
    } else {
      await page.waitForFunction(() => !document.querySelector('#place-name') && !document.querySelector('.menu-button:disabled'));
      assert.equal(net.created, true);
      assert.ok(!accepted, 'accepted Discard and still saved the video');
      await menu(page); await places(page, 'Pending');
    }
  })),
  ...['Back', 'hidden'].map(reason => () => step('cancel pending camera permission on ' + reason, guest, async page => {
    await page.goto(base + '/'); await page.locator('.bottom-nav a').nth(1).click(); await page.locator('.camera-start').waitFor();
    await page.evaluate(() => {
      const w = window as any;
      w.pending = [];
      w.gate = () => new Promise<void>(resolve => w.pending.push(resolve));
    });
    await page.locator('.camera-start').click(); await page.waitForFunction(() => (window as any).pending.length === 1);
    if (reason === 'Back') {
      await page.goBack(); await page.locator('.cover-foot .primary').waitFor();
    } else {
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange')); Reflect.deleteProperty(document, 'hidden');
      });
    }
    await page.waitForTimeout(200);
    assert.ok(await page.locator('.menu-button').isEnabled(), 'navigation still locked');
    if (reason === 'Back') await page.locator('.bottom-nav a').nth(1).click();
    await page.locator('.camera-start').click(); await page.waitForFunction(() => (window as any).pending.length === 2);
    await page.evaluate(() => (window as any).pending[0]());
    await page.waitForFunction(() => (window as any).lateTrack?.readyState === 'ended');
    assert.ok(await page.locator('.camera-start').isDisabled(), 'old reply unlocked the newer request');
    await page.evaluate(() => (window as any).pending[1]()); await result(page, 'model of 1');
  })),
  () => step('a cancelled room refresh does not lose the last ready model during an outage', guest, async (page, net) => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await result(page, 'model of 1');
    const walk = page.locator('.bottom-nav a').first(), camera = page.locator('.bottom-nav a').nth(1);
    await walk.click(); await page.locator('.cover-foot .primary').waitFor();
    const release = holdReply(net, 'workspace.get', true);
    await camera.click(); await waitUntilHeld(page, net);
    await walk.click(); await page.locator('.cover-foot .primary').waitFor(); await release(page);
    net.down = true; await camera.click(); await page.locator('.room-failed').waitFor();
    await page.locator('.camera-start').click(); await result(page, 'model of 1');
  }),
  () => step('a teaching worker failure after Back does not interrupt the walk', null, async (page, _net, context) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await context.route(/vision\.worker/, async (route: any) => {
      await held;
      await route.fulfill({ status: 404, body: '' });
    });
    await page.goto(base + '/'); await teach(page);
    const request = page.waitForRequest(/vision\.worker/);
    await page.locator('.camera-start').click(); await request;
    await page.goBack(); await page.locator('.cover-foot .primary').waitFor();
    const failed = page.waitForEvent('console', (message: any) => message.text().includes('Vision worker initialization'));
    release(); await failed; await page.waitForTimeout(200);
    assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  () => step('a late delete error stays in the room that requested it', changing, async (page, net) => {
    await page.goto(link(guest)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
    await teach(page); await menu(page); await places(page, 'Own');
    const release = holdReply(net, 'footage.delete', true);
    const sent = page.waitForRequest((request: any) => request.url().endsWith('/api/rpc') && request.postDataJSON().action === 'footage.delete');
    await page.locator('.footage-actions button', { hasText: 'Delete' }).click(); await sent; await waitUntilHeld(page, net);
    await page.goBack(); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
    await release(page);
    assert.equal(await page.locator('.error-toast').count(), 0);
    await menu(page); await places(page, 'Guest');
  }),
  () => step('a late list error after switching to public is ignored', null, async (page, net) => {
    const release = holdReply(net, 'workspace.get', true);
    await page.goto(link(guest)); await waitUntilHeld(page, net); await menu(page);
    await page.locator('.tour-source-choice select').selectOption('public'); await close(page); await release(page);
    assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  ...[racing, failing].map(target => () => step('a newer model survives a late ' + (target === failing ? 'error' : 'model'), null, async (page, net) => {
    await publishModel(target.id);
    const release = holdReply(net, 'model.get', target === failing);
    await page.goto(link(target)); await page.locator('.camera-start-page p', { hasText: '2' }).waitFor();
    await waitUntilHeld(page, net);
    await page.locator('.camera-start').click(); await page.locator('.recognition-result').waitFor(); await menu(page);
    await db.collection('footages').deleteOne({ roomId: target.id, label: 'Remove' }); await publishModel(target.id);
    await page.locator('[role=dialog] button.wide').last().click(); await places(page, 'Keep'); await close(page);
    await result(page, 'model of 1'); await release(page);
    const count = await page.evaluate((id: string) => new Promise(resolve => {
      const open = indexedDB.open('hist-trained-models', 1);
      open.onsuccess = () => {
        const request = open.result.transaction('models').objectStore('models').get(id);
        request.onsuccess = () => { open.result.close(); resolve(request.result.sourceIds.length); };
      };
    }), target.id);
    const model = await page.locator('.recognition-result strong').allTextContents();
    assert.deepEqual([count, model], [1, ['model of 1']], 'cache ' + count + ', camera ' + model);
    await page.locator('.camera-actions button').last().click();
    await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
  })),
  () => step('a late room failure does not interrupt the public camera', null, async (page, net) => {
    const release = holdReply(net, 'model.get', true);
    await page.goto(link(guest)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
    await waitUntilHeld(page, net); await menu(page); await page.locator('.tour-source-choice select').selectOption('public'); await close(page);
    await page.locator('.targets').waitFor(); await release(page);
    assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  () => step('Back after creating my first QR returns to the guest and keeps the new room writable', null, async (page, net) => {
    await page.goto(link(guest)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
    await teach(page); await menu(page); await page.locator('[role=dialog] button.wide').first().click();
    await page.locator('.qr-image').waitFor();
    const created = new URL(await page.locator('[role=dialog] input[readonly]').inputValue()).searchParams.get('room');
    assert.ok(created && created !== guest.id);
    await close(page); await page.goBack(); await page.waitForFunction(() => location.pathname === '/camera');
    assert.equal(new URL(page.url()).searchParams.get('room'), guest.id);
    await page.locator('.camera-start').click(); await page.locator('.recognition-result strong', { hasText: 'model of' }).waitFor();
    const model = await page.locator('.recognition-result strong').innerText();
    assert.equal(model, 'model of 1', 'restored ' + model);
    await teach(page); await menu(page); await page.locator('[role=dialog] button.wide').first().click();
    await page.locator('.qr-image').waitFor();
    assert.equal(new URL(await page.locator('[role=dialog] input[readonly]').inputValue()).searchParams.get('room'), created);
    assert.equal(net.calls.filter(name => name === 'workspace.create').length, 1);
  }),
  () => step('creating a QR that finishes after Back does not replace the current camera', null, async (page, net) => {
    await page.goto(link(guest)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
    await teach(page); await menu(page); const release = holdReply(net, 'workspace.create');
    const response = page.waitForRequest((request: any) => request.url().endsWith('/api/rpc') && request.postDataJSON().action === 'workspace.create');
    await page.locator('[role=dialog] button.wide').first().click(); await response; await waitUntilHeld(page, net);
    await page.goBack(); await page.waitForFunction(() => location.pathname === '/camera');
    await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await release(page);
    assert.equal(new URL(page.url()).searchParams.get('room'), guest.id);
    assert.equal(await page.locator('[role=dialog]').count(), 0);
    await menu(page); await places(page, 'Guest');
  }),
  () => step('a detailed portrait cover fits the upload contract and saves', portraitRoom, async (page, net) => {
    await page.goto(base + '/teach'); await page.locator('.camera-start').click();
    await page.locator('.capture-button').click(); await page.locator('#place-name').fill('Portrait', { timeout: 18000 });
    await page.locator('.draft-form .primary').click();
    await page.waitForFunction(() => !document.querySelector('#place-name') || document.querySelector('[role=dialog] .warning'));
    assert.ok(net.coverSize && net.coverSize <= 60000 && net.created, 'cover length ' + net.coverSize + ', created ' + !!net.created);
    await menu(page); await places(page, 'Portrait');
    assert.ok(net.calls.includes('footage.complete'));
  }, { portrait: true }),
  () => step('Back after sharing my QR restores the guest camera', own, async page => {
    await page.goto(link(two)); await page.locator('.camera-start-page p', { hasText: '2' }).waitFor();
    await teach(page); await menu(page); await places(page, 'My clip');
    await page.locator('[role=dialog] button.wide').first().click(); await page.locator('.qr-image').waitFor();
    assert.ok((await page.locator('[role=dialog] input[readonly]').inputValue()).includes(own.id));
    await close(page); await page.goBack(); await page.waitForFunction(() => location.pathname === '/camera');
    assert.equal(new URL(page.url()).searchParams.get('room'), two.id);
    await page.locator('.camera-start').click(); await page.locator('.recognition-result strong', { hasText: 'model of' }).waitFor();
    const model = await page.locator('.recognition-result strong').innerText();
    assert.equal(model, 'model of 2', 'restored ' + model);
  }),
  () => step('a guest can download the shared recording even with a separate writable room', own, async (page, net) => {
    await page.goto(link(shared)); await menu(page); await places(page, 'Guest clip');
    assert.equal(await page.locator('.footage-actions button', { hasText: 'Delete' }).count(), 0);
    const button = page.locator('.footage-actions button', { hasText: 'Download video' });
    assert.equal(await button.count(), 1);
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
    assert.equal(file.suggestedFilename(), 'Guest clip.webm');
    assert.ok(net.calls.includes('media.get'));
  }),
  () => step('an active walk resumes at a selected stop without completing it', null, async page => {
    await page.goto(base + '/'); await page.locator('.tags button').nth(2).click();
    await page.waitForFunction(() => location.pathname === '/walk/palace');
    await page.locator('.wordmark').click(); await page.locator('.cover-foot .primary').waitFor();
    assert.equal(await page.locator('.cover-foot .primary').innerText(), 'Start walk');
    await page.locator('.cover-foot .primary').click();
    await page.waitForFunction(() => location.pathname === '/walk/post-office');
    await page.locator('.wordmark').click(); await page.locator('.cover-foot .primary').waitFor();
    await page.locator('.tags button').nth(2).click();
    await page.waitForFunction(() => location.pathname === '/walk/palace');
    await page.locator('.wordmark').click(); await page.locator('.cover-foot .primary').waitFor();
    const action = await page.locator('.cover-foot .primary').innerText();
    assert.equal(action, 'Continue walk', 'cover offers ' + action);
    await page.reload(); await page.locator('.cover-foot .primary').click();
    await page.waitForFunction(() => location.pathname.startsWith('/walk/'));
    const resumed = new URL(page.url()).pathname;
    assert.equal(resumed, '/walk/palace', 'resumed at ' + resumed);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('nep-pho-tour-v1')!).completed), []);
  }),
  () => step('evaluation does not follow a guest into a new room', null, async page => {
    await page.goto(link(evaluated)); await teach(page); await evaluateClips(page);
    await page.locator('[role=dialog] button.wide').first().click(); await page.locator('.qr-image').waitFor();
    await close(page); await menu(page); await page.locator('.advanced-tools summary').click();
    assert.equal(await page.locator('.footage').count(), 0);
    assert.equal(await page.locator('.evaluation-report').count(), 0);
  }),
  () => step('deleting an evaluated clip invalidates its report', edited, async page => {
    await page.goto(base + '/teach'); await evaluateClips(page);
    await page.locator('.footage-actions button', { hasText: 'Delete' }).first().click();
    await places(page, 'Word');
    assert.equal(await page.locator('.evaluation-report').count(), 0);
  }),
  () => step('invalid pasted links stay editable and a corrected room link opens', null, async page => {
    await page.goto(base + '/'); await menu(page);
    const input = page.locator('#join-link'), go = page.locator('.join-form button');
    for (const bad of ['abc', friend.id, friend.id + '#view=bad']) {
      await input.fill(base + '/?room=' + bad); await go.click();
      await page.locator('[role=dialog] .warning').waitFor({ timeout: 2500 });
      assert.equal(await input.inputValue(), base + '/?room=' + bad);
    }
    await input.fill(link(friend)); await go.click(); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
  }),
  () => step('explicit guide language survives changes in the header and menu', null, async page => {
    await page.goto(base + '/walk/post-office');
    const guide = page.locator('#guide-language-post-office');
    await guide.selectOption('vi'); await page.locator('.language-select').selectOption('ja');
    assert.equal(await guide.inputValue(), 'vi');
    await page.reload(); await menu(page); await page.locator('.language-ko').click(); await close(page);
    assert.equal(await guide.inputValue(), 'vi');
  }),
  () => step('leaving teaching without a room keeps the public camera', null, async page => {
    await page.goto(base + '/'); await teach(page);
    await page.locator('.leave-studio').click(); await page.waitForFunction(() => location.pathname === '/');
    await page.locator('.bottom-nav a[href="/camera"]').click(); await page.locator('.camera-start').waitFor();
    assert.equal(await page.locator('.targets li').count(), 3);
  }),
  () => step('Retry replaces a running model after a failed refresh', retryRoom, async (page, net) => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await result(page, 'model of 2');
    net.down = true; await menu(page); await page.locator('[role=dialog] button.wide').last().click();
    await page.locator('[role=dialog] .warning[role=alert]').waitFor();
    await db.collection('footages').deleteOne({ roomId: retryRoom.id, label: 'Two' });
    net.down = false; await page.locator('[role=dialog] .room-failed button').click();
    await places(page, 'One'); await close(page); await result(page, 'model of 1');
  }),
  () => step('an old room list cannot undo a later save', delayed, async (page, net) => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const captured = new Promise<void>(done => {
      net.afterList = () => { net.afterList = undefined; done(); return held; };
    });
    await page.goto(base + '/teach'); await captured;
    await page.locator('.camera-start').click(); await page.locator('.capture-button').click();
    await page.locator('#place-name').fill('Second', { timeout: 20000 });
    await page.locator('.draft-form .primary').click(); await page.locator('#place-name').waitFor({ state: 'detached' });
    await menu(page); await places(page, 'Second', 'First');
    release(); await page.waitForTimeout(500);
    assert.deepEqual(await page.locator('[role=dialog] .footage h3').allTextContents(), ['Second', 'First']);
  }),
  () => step('after opening a friend\'s room, teaching and its QR code go back to the own room, the camera keeps the friend\'s', own, async (page, net) => {
    await page.goto(link(friend)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await menu(page); await places(page, 'Friend clip');
    await page.locator('.menu-links button').nth(1).click(); await page.waitForFunction(() => location.pathname === '/teach'); await menu(page); await places(page, 'My clip');
    await close(page); await page.locator('.bottom-nav a').nth(1).click(); await page.waitForFunction(() => location.pathname === '/camera'); await menu(page); await places(page, 'Friend clip');
    await page.goto(base + '/teach'); await menu(page); await places(page, 'My clip'); await page.locator('[role=dialog] button.wide').first().click();
    const shared = await page.locator('[role=dialog] input[readonly]').inputValue(); assert.ok(shared.includes(own.id) && shared.endsWith(own.readKey)); assert.ok(!net.calls.includes('workspace.create'));
  }),
  () => step('a visitor who can only read a room is not offered Delete, its owner is', null, async page => {
    await page.goto(link(friend)); await page.goto(base + '/teach'); await menu(page); await places(page, 'Friend clip'); assert.equal(await page.locator('.footage-actions button', { hasText: 'Delete' }).count(), 0);
    await page.evaluate((room: any) => { localStorage.clear(); localStorage.setItem('nosleepclub-hist-room-v1:' + room.id, JSON.stringify(room)); localStorage.setItem('nosleepclub-hist-room-v1', room.id); }, own);
    await page.goto(base + '/teach'); await menu(page); await places(page, 'My clip'); assert.equal(await page.locator('.footage-actions button', { hasText: 'Delete' }).count(), 1);
  }),
  () => step('a link with a wrong key leaves the stored key alone, a good link repairs a wrong one', own, async page => {
    await page.goto(link({ id: own.id, readKey: 'f'.repeat(64) })); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await page.waitForTimeout(500);
    const key = () => page.evaluate((id: string) => JSON.parse(localStorage.getItem('nosleepclub-hist-room-v1:' + id)!).readKey, own.id); assert.equal(await key(), own.readKey);
    await page.evaluate((room: any) => localStorage.setItem('nosleepclub-hist-room-v1:' + room.id, JSON.stringify({ id: room.id, readKey: 'f'.repeat(64) })), own);
    await page.goto('about:blank'); await page.goto(link(own)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); assert.equal(await key(), own.readKey); assert.equal(await page.locator('.error-toast').count(), 0);
  }),
  () => step('the menu on the walk lists the room\'s places', own, async (page, net) => {
    await page.goto(base + '/'); await page.locator('.cover-foot').waitFor(); assert.deepEqual(net.calls, []); await menu(page); await places(page, 'My clip');
  }),
  () => step('a refresh that fails leaves the running recognition alone, the next one loads the new places', two, async (page, net) => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await result(page, 'model of 2');
    net.down = true; await menu(page); await page.locator('[role=dialog] button.wide').last().click(); await page.locator('[role=dialog] .warning[role=alert]').waitFor(); await close(page);
    await page.waitForTimeout(500); await result(page, 'model of 2'); await page.waitForTimeout(3000); assert.equal(await page.locator('.recognition-result .spinner').count(), 0);
    net.down = false; await addClip(two.id, 'Three'); await menu(page); await page.locator('[role=dialog] button.wide').last().click(); await close(page); await result(page, 'model of 3');
  }),
  () => step('a deleted clip is no longer recognized, also when the camera starts before the room has answered', pair, async (page, net) => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await result(page, 'model of 2');
    await page.goto(base + '/camera'); await page.locator('.camera-start-page p', { hasText: '2' }).waitFor(); await page.waitForTimeout(500);
    await menu(page); await page.locator('.menu-links button').nth(1).click(); await page.waitForFunction(() => location.pathname === '/teach'); await menu(page);
    await page.locator('.footage-actions button', { hasText: 'Delete' }).first().click(); await page.waitForFunction(() => document.querySelectorAll('[role=dialog] .footage').length === 1); await close(page);
    net.slow = 1500; await page.locator('.bottom-nav a').nth(1).click(); await page.locator('.camera-start').click(); await page.locator('.recognition-result strong', { hasText: 'model of' }).waitFor();
    assert.equal(await page.locator('.recognition-result strong').innerText(), 'model of 1');
  }),
  () => step('a room camera that was ready still starts while the database is away', own, async (page, net) => {
    await page.goto(base + '/camera'); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await page.waitForTimeout(500); await page.locator('.bottom-nav a').first().click(); await page.waitForFunction(() => location.pathname === '/');
    net.down = true; await page.locator('.bottom-nav a').nth(1).click(); await page.waitForFunction(() => location.pathname === '/camera'); await page.locator('.camera-start').click(); await result(page, 'model of 1');
  }),
  () => step('a clip saved after the Back button goes to the own room, not to a new one', mine, async (page, net) => {
    await page.goto(link(friend)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await teach(page);
    await page.locator('.camera-start').click(); await page.waitForTimeout(500); await page.locator('.capture-button').click(); await page.waitForTimeout(1500); await page.goBack();
    await page.locator('#place-name').fill('New clip'); await page.locator('.draft-form .primary').click(); await page.locator('#place-name').waitFor({ state: 'detached' });
    assert.ok(!net.calls.includes('workspace.create'), 'a new room was made');
    assert.equal(new URL(page.url()).searchParams.get('room'), friend.id, 'saving a draft switched the guest camera');
    await menu(page); await places(page, 'Friend clip'); await close(page);
    await page.goto(base + '/teach'); await menu(page); await places(page, 'New clip', 'Old clip');
  }),
  () => step('retraining the own room does not change the camera of the friend\'s room', two, async (page) => {
    await page.goto(link(friend)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); await teach(page); await menu(page); await page.locator('.footage').first().waitFor();
    await page.locator('.advanced-tools summary').click(); await page.locator('.advanced-tools button').first().click(); await page.waitForTimeout(400); await page.goBack(); await page.waitForFunction(() => location.pathname === '/camera');
    await page.waitForTimeout(1800); await page.locator('.camera-start').click(); await result(page, 'model of 1');
  }, { slowTraining: 1200 }),
  () => step('a camera that cannot load its places says so', own, async page => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await page.locator('.error-toast').waitFor(); await page.locator('.camera-start').waitFor();
  }, { modelRefused: true }),
  () => step('a room link works while the browser blocks storage', null, async page => { await page.goto(link(friend)); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor(); }, { storageBlocked: true }),
  () => step('a good link opened during an outage repairs a wrong key on Retry', { id: friend.id, readKey: 'f'.repeat(64) }, async (page, net) => {
    net.down = true; await page.goto(link(friend)); await page.locator('.room-failed button').waitFor(); net.down = false; await page.locator('.room-failed button').click(); await page.locator('.camera-start-page p', { hasText: '1' }).waitFor();
  }),
  () => step('a clip deleted in another tab leaves the list', tabs, async (page, _net, context) => {
    const other = await context.newPage(); for (const tab of [page, other]) { await tab.goto(base + '/teach'); await menu(tab); await tab.locator('.footage').nth(1).waitFor(); }
    const gone = await page.locator('.footage h3').first().innerText(), remove = (tab: any) => tab.locator('.footage', { hasText: gone }).locator('button', { hasText: 'Delete' }).click();
    for (const tab of [page, other]) { await remove(tab); await tab.locator('.footage', { hasText: gone }).waitFor({ state: 'detached' }); assert.equal(await tab.locator('[role=dialog] .warning').count(), 0); }
  }),
  () => step('pressing Stop twice or too late does not lose the clip', own, async page => {
    await page.addInitScript(() => { const start = MediaRecorder.prototype.start; (window as any).recordings = 0; MediaRecorder.prototype.start = function (...values: any) { (window as any).recordings++; return start.apply(this, values); }; });
    await page.goto(base + '/teach'); await page.locator('.camera-start').click(); await page.locator('.capture-button').waitFor(); await page.waitForTimeout(500);
    const box = await page.locator('.capture-button').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2; await page.touchscreen.tap(x, y); await page.waitForTimeout(1500);
    await page.evaluate(async () => { const button = document.querySelector<HTMLElement>('.capture-button')!; button.click(); await new Promise(resolve => setTimeout(resolve)); button.click(); });
    await page.locator('#place-name').waitFor(); await page.waitForTimeout(300); await page.touchscreen.tap(x, y); await page.waitForTimeout(300); assert.equal(await page.evaluate(() => (window as any).recordings), 1, 'recorded again behind the dialog');
    assert.equal(await page.locator('#place-name').count(), 1, 'the clip is gone'); await page.locator('.modal-actions button', { hasText: 'Discard' }).last().click(); await page.locator('.leaving').waitFor();
    await page.locator('.leaving button').last().click(); await page.locator('#place-name').waitFor({ state: 'detached' });
  }),
  () => step('the keyboard goes back to the page after each dialog', keys, async page => {
    await page.goto(base + '/teach'); await page.locator('.menu-button').focus(); await page.keyboard.press('Enter'); await page.locator('.footage').nth(1).waitFor();
    await page.locator('[role=dialog] button.wide').first().focus(); await page.keyboard.press('Enter'); await page.locator('.qr-image').waitFor(); await page.keyboard.press('Escape'); await page.waitForTimeout(200); assert.equal(await focused(page), 'menu-button', 'after the QR code');
    await page.keyboard.press('Enter'); await page.locator('.footage-actions button', { hasText: 'Delete' }).first().focus(); await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelectorAll('.footage').length === 1); await page.waitForTimeout(300);
    assert.equal(await focused(page), 'modal', 'after deleting'); await page.keyboard.press('Escape'); await page.waitForTimeout(200); assert.equal(await focused(page), 'menu-button', 'after the library');
    await page.locator('.camera-start').click(); await page.locator('.capture-button').waitFor(); await page.waitForTimeout(500); await page.locator('.capture-button').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); await page.keyboard.press('Enter');
    await page.locator('#place-name').fill('Three'); await page.keyboard.press('Enter'); await page.locator('#place-name').waitFor({ state: 'detached' }); await page.waitForTimeout(200); assert.notEqual(await focused(page), 'BODY', 'after saving');
  }),
  () => step('a page older than the site asks for a reload instead of blaming the connection', own, async page => {
    await page.goto(base + '/camera'); await page.locator('.camera-start').click(); await page.locator('.error-toast').waitFor(); assert.match(await page.locator('.error-toast').innerText(), /Reload the page/);
  }, { workerGone: true }),
  () => step('the Back button closes the question about a new walk', null, async page => {
    await page.goto(base + '/camera'); await page.locator('.bottom-nav a').first().click(); await page.locator('.cover-foot .primary').click(); await page.waitForFunction(() => location.pathname === '/walk/post-office'); await page.waitForTimeout(400);
    await page.locator('.leaflet .done').first().click(); await page.waitForTimeout(600); await page.evaluate(() => scrollTo(0, document.body.scrollHeight)); await page.waitForFunction(() => location.pathname === '/walk/end'); await page.waitForTimeout(300);
    await page.locator('.last-actions button').last().click(); await page.locator('[role=dialog]').waitFor(); await page.goBack(); await page.waitForFunction(() => location.pathname === '/camera'); await page.locator('[role=dialog]').waitFor({ state: 'detached' });
  }),
];
// Three at a time: they all draw on the processor.
try { await Promise.all([0, 1, 2].map(async () => { for (let run = steps.shift(); run; run = steps.shift()) await run(); })); assert.deepEqual(errors, []); }
finally { await browser.close(); console.log(JSON.stringify({ checks, failures, errors }, null, 2)); }
