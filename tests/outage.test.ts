// The database is unavailable, then comes back. Everything here is synthetic and stays in memory.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFootage } from '../src/client';
import { CHUNK_SIZE, MODEL, type Room } from '../src/shared';
import { memoryDb } from './memory-db';

const SECRET = 'mongodb+srv://someone:hunter2@cluster.example.net';
const server = vi.hoisted(() => ({ up: true, indexes: true, opened: 0, closed: 0, db: undefined as any }));
vi.mock('mongodb', () => ({
  MongoClient: class {
    constructor() { server.opened++; }
    async connect() { if (!server.up) throw new Error('getaddrinfo ENOTFOUND ' + SECRET); }
    async close() { server.closed++; }
    db() {
      const down = () => { throw new Error('connection to ' + SECRET + ' closed'); };
      return {
        command: async () => server.up ? { ok: 1 } : down(),
        collection: (name: string) => new Proxy(server.db.collection(name), { get: (target, key) => {
          if (key === 'createIndex') return async () => { if (!server.indexes) down(); return 'index'; };
          return (...values: unknown[]) => server.up ? target[key](...values) : down();
        } }),
      };
    }
  },
}));
type Handler = (req: IncomingMessage & { body?: unknown }, res: ServerResponse) => Promise<void>;
let health: Handler, rpc: Handler;
beforeEach(async () => {
  Object.assign(server, { up: true, indexes: true, opened: 0, closed: 0, db: memoryDb() });
  vi.stubEnv('MONGODB_URI', SECRET); vi.stubEnv('TEST_MONGODB_URI', ''); vi.resetModules();
  health = (await import('../api/health')).default; rpc = (await import('../api/rpc')).default as Handler;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function send(handler: Handler, body?: unknown) {
  let text = ''; const res = { statusCode: 0, setHeader() {}, end(value: string) { text = value; } };
  await handler({ method: body ? 'POST' : 'GET', body, headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '203.0.113.9' }, socket: {} } as any, res as any);
  expect(text).not.toMatch(/hunter2|cluster|ENOTFOUND/);
  return { status: res.statusCode, body: JSON.parse(text) };
}
const later = (ms: number) => { const now = Date.now(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now + ms); };

describe('health', () => {
  it('tells a database that was never set up from one that does not answer', async () => {
    vi.stubEnv('MONGODB_URI', '');
    expect(await send(health)).toEqual({ status: 503, body: { status: 'unavailable', database: 'unavailable', reason: 'not_configured', mode: 'test' } });
    vi.stubEnv('MONGODB_URI', SECRET); server.up = false; later(10000);
    expect(await send(health)).toEqual({ status: 503, body: { status: 'unavailable', database: 'unavailable', reason: 'unreachable', mode: 'test' } });
  });
  it('recovers by itself once the database answers again', async () => {
    server.up = false; expect((await send(health)).status).toBe(503);
    server.up = true; expect((await send(health)).status).toBe(503); // one ping per ten seconds
    later(10000); expect(await send(health)).toEqual({ status: 200, body: { status: 'ok', database: 'connected', mode: 'test' } });
  });
});
describe('connection', () => {
  it('closes every client that could not be used', async () => {
    server.up = false;
    for (let i = 0; i < 3; i++) expect((await send(rpc, { action: 'workspace.create' })).status).toBe(503);
    expect([server.opened, server.closed]).toEqual([3, 3]);
    server.up = true; server.indexes = false; expect((await send(rpc, { action: 'workspace.create' })).status).toBe(503);
    expect([server.opened, server.closed]).toEqual([4, 4]);
    server.indexes = true; expect((await send(rpc, { action: 'workspace.create' })).status).toBe(200);
    expect([server.opened, server.closed]).toEqual([5, 4]);
  });
});
describe('a request read from the network', () => {
  const post = async (parts: Uint8Array[]) => {
    let text = ''; const res = { statusCode: 0, setHeader() {}, end(value: string) { text = value; } };
    await rpc(Object.assign(Readable.from(parts), { method: 'POST', headers: { 'content-type': 'application/json' }, socket: {} }) as any, res as any);
    return { status: res.statusCode, body: JSON.parse(text) };
  };
  it('keeps Vietnamese letters that arrive in two pieces', async () => {
    const room = (await send(rpc, { action: 'workspace.create' })).body, label = 'Chợ Bến Thành';
    const body = Buffer.from(JSON.stringify({ action: 'footage.create', roomId: room.id, key: room.writeKey, data: { label, background: false, kind: 'reference', duration: 5, size: 1, chunks: 1, mime: 'video/webm', cover: 'data:image/jpeg;base64,AAAA', model: MODEL, frameCount: 0 } }));
    expect((await post([...body].map(byte => Buffer.from([byte])))).status).toBe(200);
    expect((await send(rpc, { action: 'workspace.get', roomId: room.id, key: room.writeKey })).body.footages[0].label).toBe(label);
  });
  it('stops reading a body that is too large', async () => {
    expect((await post(Array.from({ length: 20 }, () => Buffer.alloc(50_000, 32)))).status).toBe(413);
  });
});
describe('a clip saved while the connection breaks', () => {
  const video = new Blob([new Uint8Array(CHUNK_SIZE * 3)], { type: 'video/webm' });
  const feature = { t: 0, embedding: [1, ...Array(383).fill(0)], points: [], descriptors: '', width: 320, height: 240, sharpness: 100, brightness: 120 };
  const save = (room: Room, recording = video) => saveFootage(room, recording, [feature], { label: 'Desk', background: false, kind: 'reference', duration: 5, cover: 'data:image/jpeg;base64,AAAA' }, () => {});
  // The browser's fetch, answered by the real server code. `cut` decides what the network loses.
  let cut: (action: string) => 'request' | 'reply' | undefined;
  const clips = async (room: Room, key = room.readKey) => (await send(rpc, { action: 'workspace.get', roomId: room.id, key })).body.footages as { id: string; status: string }[];
  let room: Room;
  beforeEach(async () => {
    cut = () => undefined; room = (await send(rpc, { action: 'workspace.create' })).body;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string), lost = cut(body.action);
      if (lost === 'request') throw new TypeError('Failed to fetch');
      const answer = await send(rpc, body);
      if (lost === 'reply') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    });
  });
  it('is not in the catalog, and the same clip can be saved again', async () => {
    let chunks = 0; cut = action => action === 'footage.chunk' && ++chunks > 1 || chunks > 1 ? 'request' : undefined;
    await expect(save(room)).rejects.toThrow('Không kết nối được máy chủ.');
    expect(await clips(room)).toEqual([]);
    cut = () => undefined; await save(room);
    expect((await clips(room, room.writeKey)).map(item => item.status)).toEqual(['ready']); // the half clip is gone too
  });
  it('is stored once when only the last reply was lost', async () => {
    let done = false; cut = action => { if (done) return 'request'; if (action === 'footage.complete') { done = true; return 'reply'; } };
    await expect(save(room)).rejects.toThrow('Không kết nối được máy chủ.');
    cut = () => undefined; await save(room);
    expect(await clips(room)).toHaveLength(1);
  });
  it('preserves a completed clip and retries its ID at the hourly creation limit', async () => {
    const auth = { roomId: room.id, key: room.writeKey };
    for (let i = 0; i < 29; i++) {
      const created = await send(rpc, { ...auth, action: 'footage.create', data: {
        label: 'Quota', kind: 'reference', background: false, size: 1, chunks: 1, frameCount: 0,
        cover: 'data:image/jpeg;base64,AAAA', mime: 'video/webm', duration: 5, model: MODEL,
      } });
      expect(created.status).toBe(200);
      expect((await send(rpc, { ...auth, action: 'footage.delete', footageId: created.body.id })).status).toBe(200);
    }
    let done = false;
    cut = action => done ? 'request' : action === 'footage.complete' ? (done = true, 'reply') : undefined;
    await expect(save(room)).rejects.toThrow();
    const [original] = await clips(room);
    expect(original.status).toBe('ready');
    cut = () => undefined;
    await expect.soft(save(room)).resolves.toBe(original.id);
    expect(await clips(room)).toEqual([original]);
  }, 15000);
  it('never cleans up a finished upload, even if only its acknowledgement is lost', async () => {
    cut = action => action === 'footage.complete' ? 'reply' : undefined;
    await expect(save(room)).rejects.toThrow();
    expect(await clips(room)).toHaveLength(1);
    const [original] = await clips(room);
    await expect(save(room)).rejects.toThrow();
    cut = () => undefined;
    expect(await save(room)).toBe(original.id);
    expect(await clips(room)).toEqual([original]);
  });
  it('keeps a different recording saved after a lost reply, even with identical metadata', async () => {
    let done = false;
    cut = action => done ? 'request' : action === 'footage.complete' ? (done = true, 'reply') : undefined;
    await expect(save(room)).rejects.toThrow();
    const [original] = await clips(room);
    cut = () => undefined;
    const other = await save(room, new Blob([video], { type: video.type }));
    expect((await clips(room)).map(item => item.id).sort()).toEqual([original.id, other].sort());
  });
  it('resumes a pending final request without starting a duplicate upload', async () => {
    let done = false;
    cut = action => done || action === 'footage.complete' ? (done = true, 'request') : undefined;
    await expect(save(room)).rejects.toThrow();
    const [pending] = await clips(room, room.writeKey);
    expect(pending.status).toBe('pending');
    cut = () => undefined;
    expect(await save(room)).toBe(pending.id);
    expect(await clips(room)).toHaveLength(1);
  });
  it('starts a fresh upload if the unfinished clip has already been removed', async () => {
    let done = false;
    cut = action => done || action === 'footage.complete' ? (done = true, 'request') : undefined;
    await expect(save(room)).rejects.toThrow();
    const [pending] = await clips(room, room.writeKey);
    await send(rpc, { action: 'footage.delete', footageId: pending.id, roomId: room.id, key: room.writeKey });
    cut = () => undefined;
    expect(await save(room)).not.toBe(pending.id);
    expect(await clips(room)).toHaveLength(1);
  });
  it.each([
    { kind: 'validation' as const }, { label: 'Renamed' }, { siteId: 'palace' }, { background: true },
  ])('refuses changed metadata %o after a lost reply without replacing the original', async patch => {
    cut = action => action === 'footage.complete' ? 'reply' : undefined;
    await expect(save(room)).rejects.toThrow();
    const [original] = await clips(room);
    const calls: string[] = [];
    cut = action => { calls.push(action); return undefined; };
    const edited = { label: 'Desk', kind: 'reference' as const, background: false, duration: 5, cover: 'data:image/jpeg;base64,AAAA', ...patch };
    await expect.soft(saveFootage(room, video, [feature], edited, () => {})).rejects.toThrow();
    expect.soft(calls).toEqual([]);
    expect.soft(await clips(room, room.writeKey)).toEqual([original]);
    expect(await save(room)).toBe(original.id);
    expect(await clips(room)).toEqual([original]);
  });
  it('does not publish an unconfirmed pending clip with different metadata', async () => {
    cut = action => action === 'footage.complete' ? 'request' : undefined;
    await expect(save(room)).rejects.toThrow();
    const [pending] = await clips(room, room.writeKey);
    cut = () => undefined;
    await expect.soft(saveFootage(room, video, [feature], {
      label: 'Desk', background: false, kind: 'validation', duration: 5, cover: 'data:image/jpeg;base64,AAAA',
    }, () => {})).rejects.toThrow();
    expect(await clips(room)).toHaveLength(0);
    expect(await save(room)).toBe(pending.id);
  });
  it('tracks the same recording independently in separate rooms', async () => {
    const other = (await send(rpc, { action: 'workspace.create' })).body;
    cut = action => action === 'footage.complete' ? 'reply' : undefined;
    await expect(save(room)).rejects.toThrow();
    const [original] = await clips(room);
    cut = () => undefined;
    const separate = await save(other);
    expect(separate).not.toBe(original.id);
    expect(await save(room)).toBe(original.id);
    expect(await clips(room)).toEqual([original]);
    expect(await clips(other)).toHaveLength(1);
  });
  it('stays closed to another room', async () => {
    await save(room); const other = (await send(rpc, { action: 'workspace.create' })).body;
    expect((await send(rpc, { action: 'workspace.get', roomId: room.id, key: other.writeKey })).status).toBe(403);
  });
});
