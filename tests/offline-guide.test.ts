import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

// Builds the worker from a small made-up site and runs it against an in-memory cache and network.
const ORIGIN = 'https://guide.test', STILLS = ['', 'n'].flatMap(size => [0, 1, 2, 3, 4].map(page => `/book/${size}${page}.webp`));
const folders: string[] = [];
async function build(change: Record<string, string | null> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nep-pho-offline-')); folders.push(folder);
  const files: Record<string, string | null> = {
    '/index.html': '<script src="/assets/index-a.js"></script><link href="/assets/index-a.css">', '/assets/index-a.js': 'js', '/assets/index-a.css': 'css', '/assets/stage-a.js': 'stage', '/icon.svg': 'icon',
    '/art/indochine-tiles.svg': 'tiles', '/art/dragon.svg': 'dragon', '/guide/post-office.jpg': 'p', '/guide/cathedral.jpg': 'c', '/guide/palace.jpg': 'q', ...Object.fromEntries(STILLS.map(file => [file, 'still ' + file])), ...change
  };
  for (const [file, body] of Object.entries(files)) if (body !== null) { const path = join(folder, 'dist', file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, body); }
  await promisify(execFile)(process.execPath, [resolve('scripts/build-offline.mjs')], { cwd: folder });
  return readFileSync(join(folder, 'dist/offline-guide.js'), 'utf8');
}
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function run(source: string) {
  const stores = new Map<string, Map<string, Response>>(), handlers: Record<string, (event: any) => void> = {}; let online = true, full = false; const background: Promise<unknown>[] = [];
  const path = (request: any) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).pathname;
  const open = async (name: string) => {
    const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
    return { addAll: async (list: string[]) => { for (const file of list) store.set(file, new Response(file)); }, match: async (request: any) => store.get(path(request))?.clone(), put: async (request: any, response: Response) => { if (full) throw new DOMException('No space left', 'QuotaExceededError'); store.set(path(request), response); }, keys: async () => [...store.keys()], delete: async (key: string) => store.delete(key) };
  };
  const network = async (request: any) => { if (!online) throw new TypeError('offline'); return new Response('network ' + path(request)); };
  new Function('self', 'caches', 'fetch', source)({ location: { origin: ORIGIN }, addEventListener: (type: string, handler: (event: any) => void) => { handlers[type] = handler; } }, { open, keys: async () => [...stores.keys()], delete: async (key: string) => stores.delete(key) }, network);
  const get = async (url: string, mode = 'no-cors') => { let answer: Promise<Response> | undefined; handlers.fetch({ request: { url: ORIGIN + url, method: 'GET', mode }, respondWith: (value: Promise<Response>) => { answer = value; }, waitUntil: (work: Promise<unknown>) => void background.push(work) }); return answer; };
  return { stores, get, offline: () => { online = false; }, fillStorage: () => { full = true; }, settled: () => Promise.all(background), install: async () => { let work: Promise<unknown> | undefined; handlers.install({ waitUntil: (value: Promise<unknown>) => { work = value; } }); await work; } };
}

// Every build is a process of its own, which can take seconds to start on a busy computer.
describe('the offline guide', { timeout: 30000 }, () => {
  it('has every still picture, narrow and wide, without opening one online', async () => {
    const worker = run(await build()); await worker.install(); worker.offline();
    expect(await (await worker.get('/walk/cathedral', 'navigate'))!.text()).toBe('/');
    for (const file of STILLS) expect(await (await worker.get(file))!.text()).toBe(file);
  });
  it('stores no API reply, room, map tile or model file', async () => {
    const worker = run(await build()); await worker.install();
    for (const url of ['/api/health', '/api/room?room=a', '/models/vision.onnx', '/tiles/1/2/3.pbf', '/book/0.webp?room=a']) expect(await worker.get(url)).toBeUndefined();
    const kept = [...worker.stores.values()].flatMap(store => [...store.keys()]);
    expect(kept.filter(file => !/^\/($|assets\/|book\/n?[0-4]\.webp$|guide\/|art\/|icon\.svg$)/.test(file))).toEqual([]);
  });
  it('passes on what it downloaded when the storage of the device is full, and keeps it otherwise', async () => {
    const worker = run(await build()); await worker.install(); const map = '/assets/MapsPanel-a.js'; worker.fillStorage();
    expect(await (await worker.get(map))!.text()).toBe('network ' + map); await worker.settled();
    const roomy = run(await build()); await roomy.install(); await (await roomy.get(map))!.text(); await roomy.settled(); roomy.offline();
    expect(await (await roomy.get(map))!.text()).toBe('network ' + map);
  });
  it('gets a new version when only a still picture changes', async () => {
    const [first, again, redrawn] = (await Promise.all([build(), build(), build({ '/book/n2.webp': 'redrawn' })])).map(source => source.match(/shell-([0-9a-f]{16})/)![1]);
    expect(again).toBe(first); expect(redrawn).not.toBe(first);
  });
  it('stops the build when a still picture is missing or the set is too large', async () => {
    await Promise.all([expect(build({ '/book/3.webp': null })).rejects.toThrow(), expect(build({ '/book/3.webp': 'x'.repeat(1_200_000) })).rejects.toThrow(/offline budget/)]);
  });
});
