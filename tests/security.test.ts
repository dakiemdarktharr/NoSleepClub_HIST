import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Db } from 'mongodb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFootage, loadCatalog, saveFootage } from '../src/client';
import { CHUNK_SIZE, CLASSIFIER_VERSION, MAX_VIDEO_BYTES, MODEL, type Footage, type Room } from '../src/shared';
import { database } from '../server/db';
import { clientAddress } from '../server/limits';
import { dispatch } from '../server/rpc';
import { memoryDb } from './memory-db';

const MiB = 1024 * 1024, real = process.env.TEST_MONGODB_URI;
if (real) { process.env.MONGODB_URI = real; process.env.MONGODB_DB = 'np_security_test'; }
let db: Db;
beforeEach(async () => {
  if (!real) { db = memoryDb(); return; }
  db = await database();
  for (const name of ['workspaces', 'footages', 'chunks', 'frames', 'limits', 'quota', 'maps_cache']) await db.collection(name).deleteMany({});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const request = (ip: string) => ({ headers: { 'x-vercel-forwarded-for': ip, 'x-forwarded-for': ip }, socket: { remoteAddress: ip } }) as unknown as IncomingMessage;
const call = <T = any>(ip: string, action: string, data: Record<string, unknown> = {}) => dispatch(db, request(ip), { action, ...data }) as Promise<T>;
const later = (ms: number) => { const now = Date.now(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now + ms); };
const minutes = (count: number) => count * 60000;
type Owner = { ip: string; roomId: string; key: string; readKey: string };
async function room(ip: string): Promise<Owner> {
  const created = await call(ip, 'workspace.create');
  return { ip, roomId: created.id, key: created.writeKey, readKey: created.readKey };
}
const feature = { t: 0, embedding: [1, ...Array(383).fill(0)], points: [], descriptors: '', width: 320, height: 240, sharpness: 100, brightness: 120 };
const meta = (size: number) => ({ label: 'Place', background: false, kind: 'reference', duration: 5, size, chunks: Math.ceil(size / CHUNK_SIZE), mime: 'video/webm', cover: 'data:image/jpeg;base64,AAAA', model: MODEL, frameCount: 1 });
const as = (owner: Owner) => ({ roomId: owner.roomId, key: owner.key });
const create = (owner: Owner, size: number, ip = owner.ip) => call<{ id: string }>(ip, 'footage.create', { ...as(owner), data: meta(size) }).then(result => result.id);
async function upload(owner: Owner, footageId: string, size: number, ip = owner.ip) {
  for (let n = 0; n < Math.ceil(size / CHUNK_SIZE); n++) await call(ip, 'footage.chunk', { ...as(owner), footageId, n, data: Buffer.alloc(Math.min(CHUNK_SIZE, size - n * CHUNK_SIZE), 7).toString('base64') });
  await call(ip, 'footage.frames', { ...as(owner), footageId, offset: 0, frames: [feature] });
}
async function save(owner: Owner, size: number) {
  const id = await create(owner, size); await upload(owner, id, size);
  await call(owner.ip, 'footage.complete', { ...as(owner), footageId: id }); return id;
}
// Every counter equals the documents it counts, and no upload data outlives its footage.
async function consistent() {
  const footages = await db.collection('footages').find({}).toArray();
  const total = (items: typeof footages) => items.reduce((sum, item) => sum + item.reservation, 0);
  expect((await db.collection('quota').findOne({ key: 'app' }))?.reserved || 0).toBe(total(footages));
  for (const space of await db.collection('workspaces').find({}).toArray()) expect(space.reserved).toBe(total(footages.filter(item => item.roomId === space.roomId)));
  const ids = new Set(footages.map(item => item.footageId));
  for (const name of ['chunks', 'frames']) for (const item of await db.collection(name).find({}).toArray()) expect(ids.has(item.footageId)).toBe(true);
}
// Reserves as much as the server lets these addresses take, without uploading a byte.
async function hoard(addresses: string[]) {
  for (const ip of addresses) for (let r = 0; r < 5; r++) {
    const owner = await room(ip).catch(() => null); if (!owner) break;
    for (const size of [MAX_VIDEO_BYTES, 10 * MiB, 4 * MiB, MiB, 1]) for (let i = 0; i < 12; i++) if (!await create(owner, size).catch(() => null)) break;
  }
}
const hoarders = ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4', '203.0.113.5', '203.0.113.6', '203.0.113.7', '203.0.113.8', '203.0.113.9', '203.0.113.10', '203.0.113.11', '203.0.113.12'];

describe('storage lockout', () => {
  it('one address reserving without uploading cannot lock other people out', async () => {
    await hoard(['203.0.113.1']);
    const user = await room('198.51.100.7');
    await expect(save(user, 3 * MiB)).resolves.toBeTruthy();
  });
  it('releases abandoned reservations from many addresses, exactly once', async () => {
    await hoard(hoarders);
    const user = await room('198.51.100.7');
    await expect(create(user, MAX_VIDEO_BYTES)).rejects.toThrow('Kho test đã đầy');
    later(minutes(6));
    await save(user, MAX_VIDEO_BYTES);
    expect(await db.collection('footages').countDocuments({})).toBe(1);
    await consistent();
  });
  it('keeps a moving upload, then ends it at the maximum age', async () => {
    const user = await room('198.51.100.7'), other = await room('198.51.100.8');
    const id = await create(user, 2 * CHUNK_SIZE);
    const chunk = () => call(user.ip, 'footage.chunk', { ...as(user), footageId: id, n: 0, data: Buffer.alloc(CHUNK_SIZE).toString('base64') });
    for (let i = 0; i < 5; i++) { later(minutes(4)); await chunk(); }
    await create(other, 1);
    expect(await db.collection('footages').countDocuments({ footageId: id })).toBe(1);
    later(minutes(41));
    await expect(chunk()).rejects.toThrow('Không tìm thấy footage');
    await create(other, 1);
    expect(await db.collection('footages').countDocuments({ footageId: id })).toBe(0);
    await consistent();
  });
  it('gives each reservation back once when complete, delete and reclaim race', async () => {
    for (let round = 0; round < 4; round++) {
      const owners = await Promise.all([1, 2, 3, 4].map(n => room(`198.51.${round}.${n}`)));
      const done = await save(owners[0], CHUNK_SIZE);
      const ids: string[][] = [];
      for (const owner of owners) {
        ids.push([await create(owner, 100), await create(owner, 200)]);
        await upload(owner, ids.at(-1)![0], 100);
      }
      later(minutes(6));
      const completed = new Set<string>();
      await Promise.allSettled([
        ...owners.map((owner, i) => call(owner.ip, 'footage.complete', { ...as(owner), footageId: ids[i][0] }).then(() => completed.add(ids[i][0]))),
        ...owners.map((owner, i) => create(owner, 300)),
        ...owners.slice(0, 2).flatMap((owner, i) => [1, 2].map(() => call(owner.ip, 'footage.delete', { ...as(owner), footageId: ids[i][1] }))),
        call(owners[2].ip, 'footage.chunk', { ...as(owners[2]), footageId: ids[2][1], n: 0, data: Buffer.alloc(200).toString('base64') }),
      ]);
      for (const id of [done, ...completed]) {
        expect((await db.collection('footages').findOne({ footageId: id }))?.status).toBe('ready');
        expect(await db.collection('chunks').countDocuments({ footageId: id })).toBeGreaterThan(0);
      }
      await consistent();
    }
  });
  it('rejects chunks for a reclaimed upload and leaves nothing behind', async () => {
    const user = await room('198.51.100.7'), other = await room('198.51.100.8');
    const id = await create(user, 100);
    later(minutes(6));
    await create(other, 1);
    await expect(call(user.ip, 'footage.chunk', { ...as(user), footageId: id, n: 0, data: Buffer.alloc(100).toString('base64') })).rejects.toThrow('Không tìm thấy footage');
    expect(await db.collection('chunks').countDocuments({})).toBe(0);
  });
  it('completes only when the stored bytes add up to the declared size', async () => {
    const user = await room('198.51.100.7'), id = await create(user, 100);
    await upload(user, id, 100);
    await db.collection('chunks').updateOne({ footageId: id, n: 0 }, { $set: { data: Buffer.alloc(99) } });
    await expect(call(user.ip, 'footage.complete', { ...as(user), footageId: id })).rejects.toThrow('chưa được tải lên đầy đủ');
  });
  it('counts concurrent completions once and keeps the trained model on retry', async () => {
    const owner = await room('198.51.100.7'), id = await create(owner, 100);
    await upload(owner, id, 100);
    const complete = () => call(owner.ip, 'footage.complete', { ...as(owner), footageId: id });
    await Promise.all([complete(), complete()]);
    expect.soft((await db.collection('workspaces').findOne({ roomId: owner.roomId }))?.datasetVersion).toBe(1);
    const model = { version: CLASSIFIER_VERSION, featureModel: MODEL, sourceIds: [id], trainedAt: new Date().toISOString(), classes: [], supports: [] };
    await call(owner.ip, 'model.save', { ...as(owner), model });
    await complete();
    expect.soft((await call(owner.ip, 'model.get', as(owner))).model).toEqual(model);
    expect((await db.collection('workspaces').findOne({ roomId: owner.roomId }))?.datasetVersion).toBe(1);
    await consistent();
  });
  it('keeps a trained model when discarding a pending upload or saving a validation clip', async () => {
    const owner = await room('198.51.100.7'), id = await save(owner, 100);
    const model = { version: CLASSIFIER_VERSION, featureModel: MODEL, sourceIds: [id], trainedAt: new Date().toISOString(), classes: [], supports: [] };
    await call(owner.ip, 'model.save', { ...as(owner), model });
    const discard = (footageId: string) => call(owner.ip, 'footage.delete', { ...as(owner), footageId });
    await discard(await create(owner, 100));
    expect.soft((await call(owner.ip, 'model.get', as(owner))).model).toEqual(model);
    await call(owner.ip, 'model.save', { ...as(owner), model });
    const { id: footageId } = await call(owner.ip, 'footage.create', { ...as(owner), data: { ...meta(100), kind: 'validation' } });
    await upload(owner, footageId, 100);
    await call(owner.ip, 'footage.complete', { ...as(owner), footageId });
    expect.soft((await call(owner.ip, 'model.get', as(owner))).model).toEqual(model);
    await call(owner.ip, 'model.save', { ...as(owner), model });
    await discard(footageId);
    expect.soft((await call(owner.ip, 'model.get', as(owner))).model).toEqual(model);
    await Promise.allSettled([call(owner.ip, 'model.save', { ...as(owner), model }), discard(id)]);
    expect((await call(owner.ip, 'model.get', as(owner))).model).toBeNull();
    await consistent();
  });
  it('does not complete a pending upload past its maximum age', async () => {
    const owner = await room('198.51.100.7'), footageId = await create(owner, 100);
    await upload(owner, footageId, 100);
    later(minutes(61));
    await expect(call(owner.ip, 'footage.complete', { ...as(owner), footageId })).rejects.toMatchObject({ code: 404 });
    await create(owner, 100);
    expect(await db.collection('footages').countDocuments({ footageId })).toBe(0);
    await consistent();
  });
  it('recounts a drifted counter only once it has been quiet', async () => {
    const user = await room('198.51.100.7');
    await db.collection('quota').updateOne({ key: 'app' }, { $set: { reserved: 360 * MiB, touchedAt: new Date() } }, { upsert: true });
    await expect(create(user, 100)).rejects.toThrow('Kho test đã đầy');
    later(minutes(2));
    await create(user, 100);
    await consistent();
  });
});

describe('saved data', () => {
  it('keeps ready footage and documents written by the old server, however old', async () => {
    const roomId = randomUUID(), readKey = 'a'.repeat(64), writeKey = 'b'.repeat(64), saved = randomUUID(), stuck = randomUUID();
    const digest = (key: string) => createHash('sha256').update(key).digest('hex');
    const old = new Date(Date.now() - 400 * 86400000), reservation = 2 * MiB + 100;
    await db.collection('workspaces').insertOne({ roomId, readHash: digest(readKey), writeHash: digest(writeKey), reserved: 2 * reservation, createdAt: old });
    await db.collection('quota').insertOne({ key: 'app', reserved: 2 * reservation });
    for (const [footageId, status] of [[saved, 'ready'], [stuck, 'pending']]) await db.collection('footages').insertOne({ ...meta(100), roomId, footageId, reservation, status, createdAt: old });
    await db.collection('chunks').insertOne({ footageId: saved, n: 0, data: Buffer.alloc(100, 3) });
    await db.collection('frames').insertOne({ footageId: saved, n: 0, feature });
    const other = await room('198.51.100.9');
    await create(other, 100);
    later(400 * 86400000);
    await create(other, 100);
    const viewer = { roomId, key: readKey };
    expect((await call('198.51.100.1', 'workspace.get', viewer)).footages.map((item: Footage) => item.id)).toEqual([saved]);
    expect((await call('198.51.100.1', 'media.get', { ...viewer, footageId: saved, n: 0 })).data).toBe(Buffer.alloc(100, 3).toString('base64'));
    expect((await call('198.51.100.1', 'frames.get', { ...viewer, footageId: saved })).frames).toHaveLength(1);
    expect(await db.collection('footages').countDocuments({ footageId: stuck })).toBe(0);
    await consistent();
  });
  it('lets the unchanged client save, train, download and delete a full-size clip', async () => {
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      requests++;
      try { return new Response(JSON.stringify(await dispatch(db, request('198.51.100.7'), JSON.parse(init.body as string)))); }
      catch (error) { return new Response(JSON.stringify({ error: (error as Error).message }), { status: 429 }); }
    }));
    const owner = await room('198.51.100.7'), client: Room = { id: owner.roomId, readKey: owner.readKey, writeKey: owner.key };
    const video = new Blob([new Uint8Array(MAX_VIDEO_BYTES).fill(5)], { type: 'video/webm' });
    const id = await saveFootage(client, video, Array(80).fill(feature), { label: 'Place', background: false, kind: 'reference', duration: 5, cover: 'data:image/jpeg;base64,AAAA' }, () => {});
    const listed = (await call(owner.ip, 'workspace.get', as(owner))).footages as Footage[];
    expect(listed).toMatchObject([{ id, status: 'ready' }]);
    expect(await loadCatalog(client, listed)).toHaveLength(80);
    const model = { version: CLASSIFIER_VERSION, featureModel: MODEL, sourceIds: [id], trainedAt: new Date().toISOString(), classes: [], supports: [] };
    await call(owner.ip, 'model.save', { ...as(owner), model });
    expect((await call(owner.ip, 'model.get', as(owner))).model.sourceIds).toEqual([id]);
    expect((await downloadFootage(client, listed[0], () => {})).size).toBe(MAX_VIDEO_BYTES);
    await call(owner.ip, 'footage.delete', { ...as(owner), footageId: id });
    expect(requests).toBeGreaterThan(200);
    await consistent();
  }, 60000);
  it('does not load the trained model or the cover for every part of an upload', async () => {
    const user = await room('198.51.100.7'), model = { trained: 'x'.repeat(500_000) }, cover = 'data:image/jpeg;base64,' + 'A'.repeat(50_000);
    await db.collection('workspaces').updateOne({ roomId: user.roomId }, { $set: { modelArtifact: model } });
    const { id } = await call<{ id: string }>(user.ip, 'footage.create', { ...as(user), data: { ...meta(3 * MiB), cover } });
    let bytes = 0; const plain = db, count = (answer: any) => { bytes += JSON.stringify(answer ?? null).length; return answer; };
    db = { collection: (name: string) => { const rows: any = plain.collection(name); return new Proxy(rows, { get: (_, key) => ['findOne', 'findOneAndUpdate'].includes(key as string) ? async (...values: unknown[]) => count(await rows[key](...values)) : rows[key].bind(rows) }); } } as unknown as Db;
    await upload(user, id, 3 * MiB);
    expect(bytes).toBeLessThan(20_000); // 13 requests; it was 7 MB when each one loaded both
    expect((await call(user.ip, 'model.get', as(user))).model).toEqual(model);
    expect((await call(user.ip, 'workspace.get', as(user))).footages[0].cover).toBe(cover);
  });
  it('does not store a model for a room with no clips', async () => {
    const user = await room('198.51.100.7');
    const model = { version: CLASSIFIER_VERSION, featureModel: MODEL, sourceIds: [], trainedAt: new Date().toISOString(), classes: [], supports: [] };
    await expect(call(user.ip, 'model.save', { ...as(user), model })).rejects.toThrow('Bộ mẫu đã thay đổi');
  });
});

describe('per-client limits', () => {
  it('stops an address after its daily bytes, even if it deletes in between', async () => {
    const user = await room('198.51.100.7');
    const use = async () => call(user.ip, 'footage.delete', { ...as(user), footageId: await create(user, MAX_VIDEO_BYTES) });
    for (let i = 0; i < 4; i++) await use();
    await expect(use()).rejects.toThrow('Quá nhiều yêu cầu');
    await expect(create(user, 100, '198.51.100.8')).resolves.toBeTruthy();
    later(86400000);
    await use();
  });
  it('limits footage.create per hour', async () => {
    const user = await room('198.51.100.7');
    for (let i = 0; i < 30; i++) await call(user.ip, 'footage.delete', { ...as(user), footageId: await create(user, 1) });
    await expect(create(user, 1)).rejects.toThrow('Quá nhiều yêu cầu');
  });
  it('does not charge the daily allowance for a refused upload', async () => {
    const user = await room('198.51.100.7');
    await db.collection('quota').updateOne({ key: 'app' }, { $set: { reserved: 360 * MiB, touchedAt: new Date() } }, { upsert: true });
    for (let i = 0; i < 6; i++) await expect(create(user, MAX_VIDEO_BYTES)).rejects.toThrow('Kho test đã đầy');
  });
  it('holds at most three unfinished uploads per room, also in parallel', async () => {
    const user = await room('198.51.100.7');
    await Promise.allSettled(Array.from({ length: 8 }, () => create(user, 100)));
    expect(await db.collection('footages').countDocuments({ status: 'pending' })).toBeLessThanOrEqual(3);
    await consistent();
    for (let i = await db.collection('footages').countDocuments({}); i < 3; i++) await create(user, 100);
    await expect(create(user, 100)).rejects.toThrow('Phòng test đã đầy');
  });
  it('bounds reads, including wrong keys', async () => {
    const bad = { roomId: randomUUID(), key: 'c'.repeat(64) };
    for (let i = 0; i < 900; i += 100) await Promise.allSettled(Array.from({ length: 100 }, () => call('198.51.100.7', 'workspace.get', bad)));
    await expect(call('198.51.100.7', 'workspace.get', bad)).rejects.toThrow('Quá nhiều yêu cầu');
    await expect(call('198.51.100.8', 'workspace.get', bad)).rejects.toThrow('Mã phòng không hợp lệ');
  }, 30000);
  it('frees room slots held by empty rooms without deleting them', async () => {
    const all: Owner[] = [];
    for (let i = 0; i < 40; i++) for (let j = 0; j < 5; j++) all.push(await room(`192.0.2.${i}`));
    await expect(room('198.51.100.7')).rejects.toThrow('giới hạn phòng');
    later(minutes(61));
    await expect(room('198.51.100.7')).resolves.toBeTruthy();
    await expect(call(all[0].ip, 'workspace.get', as(all[0]))).resolves.toMatchObject({ footages: [] });
  }, 30000);
  it('uses only the platform address and groups IPv6 by /64', () => {
    const from = (headers: Record<string, string>, remoteAddress = '10.0.0.1') => clientAddress({ headers, socket: { remoteAddress } } as unknown as IncomingMessage);
    expect(from({ 'x-forwarded-for': '1.2.3.4' })).toBe('10.0.0.1');
    expect(from({ 'x-vercel-forwarded-for': '198.51.100.7', 'x-forwarded-for': '1.2.3.4' })).toBe('198.51.100.7');
    expect(from({ 'x-real-ip': '198.51.100.7' })).toBe('198.51.100.7');
    expect(from({}, '::ffff:198.51.100.7')).toBe('198.51.100.7');
    const home = from({ 'x-real-ip': '2001:db8:1:2:aaaa:bbbb:cccc:dddd' });
    expect(home).toBe('2001:db8:1:2::/64');
    expect(from({ 'x-real-ip': '2001:0DB8:0001:0002::1' })).toBe(home);
    expect(from({ 'x-real-ip': '2001:db8::1' })).toBe('2001:db8:0:0::/64');
    expect(from({ 'x-real-ip': '2001:db8:1:3::1' })).not.toBe(home);
  });
});

describe('shared map service', () => {
  it.each([['maps-upstream:', 500], ['maps-dispatch:', 900], ['maps-dispatch:', 2600], ['maps-dispatch:', 7000]] as const)('still spaces provider calls when %s is delivered %i ms late', async (bucket, delay) => {
    const starts: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => {
      starts.push(Date.now());
      return new Response(JSON.stringify({ features: [] }));
    }));
    // The first caller learns about the reservation or dispatch grant late.
    const store = db;
    let delayed = false;
    db = { collection(name: string) {
      const rows = store.collection(name);
      if (name !== 'limits') return rows;
      return new Proxy(rows, { get(target, key) {
        if (key !== 'findOneAndUpdate') {
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async (...args: Parameters<typeof rows.findOneAndUpdate>) => {
          const result = await rows.findOneAndUpdate(...args);
          if (!delayed && String(args[0].bucket).startsWith(bucket)) {
            delayed = true;
            if (delay === 7000) later(delay);
            else await new Promise(done => setTimeout(done, delay));
          }
          return result;
        };
      } });
    } } as unknown as Db;
    const first = call('203.0.113.1', 'maps.search', { query: 'first' });
    if (delay === 7000) {
      await expect(first).rejects.toMatchObject({ code: 429 });
      expect(starts).toHaveLength(0);
      return;
    }
    if (delay > 1200) {
      await vi.waitFor(() => expect(delayed).toBe(true));
      await new Promise(done => setTimeout(done, delay - 300));
    } else await first;
    await Promise.all([first, call('203.0.113.2', 'maps.search', { query: 'second' })]);
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1100);
  }, 15000);
  it('serves waiting clients in the order they asked', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { order.push(new URL(url).searchParams.get('q')!); return new Response(JSON.stringify({ features: [] })); }));
    const ask = async (delay: number, ip: string, query: string) => { await new Promise(resolve => setTimeout(resolve, delay)); await call(ip, 'maps.search', { query }); };
    await Promise.all([ask(0, '203.0.113.1', 'first'), ask(100, '203.0.113.2', 'second'), ask(280, '203.0.113.3', 'third')]);
    expect(order).toEqual(['first', 'second', 'third']);
  }, 15000);
  it('refuses at once when the queue is longer than a client should wait', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: [] }))));
    const answers = await Promise.allSettled(Array.from({ length: 8 }, (_, client) => call(`203.0.113.${client}`, 'maps.search', { query: 'crowd ' + client })));
    const refused = answers.filter(answer => answer.status === 'rejected');
    expect(refused.length).toBeGreaterThan(0); expect(refused.length).toBeLessThan(5);
    for (const answer of refused) expect(answer.reason).toMatchObject({ code: 429 });
  }, 15000);
  it('lets another client through while one floods, within one upstream request per second', async () => {
    const started: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => { started.push(Date.now()); return new Response(JSON.stringify({ features: [] })); }));
    const search = (ip: string, query: string) => call(ip, 'maps.search', { query });
    let flooding = true;
    const heavy = Array.from({ length: 12 }, async (_, stream) => { for (let i = 0; flooding; i++) await search('203.0.113.1', `flood ${stream} ${i}`).catch(() => new Promise(resolve => setTimeout(resolve, 50))); });
    await new Promise(resolve => setTimeout(resolve, 2500));
    for (let i = 0; i < 3; i++) {
      const asked = Date.now();
      await expect(search('198.51.100.7', 'light ' + i)).resolves.toEqual({ places: [] });
      expect(Date.now() - asked).toBeLessThan(3500);
    }
    flooding = false; await Promise.all(heavy);
    for (let i = 1; i < started.length; i++) expect(started[i] - started[i - 1]).toBeGreaterThanOrEqual(1100);
  }, 40000);
});
