import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db, Document, Filter } from 'mongodb';
import { z } from 'zod';
import { CHUNK_SIZE } from '../src/shared.js';
import { database } from './db.js';
import { createFootageSchema, framesSchema, classifierSchema, idSchema, keySchema } from './validation.js';
import { mapsAction, MapsError } from './maps.js';
import { clientAddress, spend, refund, MINUTE, HOUR, DAY } from './limits.js';

type Request = IncomingMessage & { body?: unknown };
class HttpError extends Error { constructor(public code: number, message: string) { super(message); } }
const MiB = 1024 * 1024, GLOBAL_BYTES = 360 * MiB, ROOM_BYTES = 96 * MiB, ROOM_FOOTAGES = 12;
// An upload keeps its reservation only while it moves: the client abandons any single request after 25 s.
const PENDING_IDLE = 5 * MINUTE, PENDING_MAX = HOUR, PENDING_PER_ROOM = 3;
// Rooms without a finished clip stop counting toward the cap after the grace period. Nothing is deleted.
// Each stored clip costs over 2 MiB, so the storage quota fills before clips can occupy this many rooms.
const ROOM_CAP = 200, ROOM_GRACE = HOUR;
// Per client address.
const ROOMS_PER_HOUR = 5, CREATES_PER_HOUR = 30, BYTES_PER_DAY = 120 * MiB, READS_PER_MINUTE = 900, WRITES_PER_MINUTE = 600;
const RECOUNT_QUIET = MINUTE; // longer than any request can run (maxDuration is 30 s)
const BUSY = 'Quá nhiều yêu cầu. Vui lòng thử lại sau.';
const NO_FOOTAGE = 'Không tìm thấy footage trong phòng này.';
const STORE_FULL = 'Kho test đã đầy. Xóa footage không dùng trước khi thêm.';
const ROOM_FULL = 'Phòng test đã đầy. Xóa footage cũ trước khi thêm.';
const TOO_MANY_CLIPS = 'Mỗi phòng test tối đa 12 footage. Xóa footage cũ trước khi thêm.';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function equalKey(value: string, digest: unknown) {
  if (typeof digest !== 'string' || digest.length !== 64) return false;
  return timingSafeEqual(Buffer.from(hash(value), 'hex'), Buffer.from(digest, 'hex'));
}
async function readBody(req: Request) {
  if (Number(req.headers['content-length'] || 0) > 700000) throw new HttpError(413, 'Dữ liệu gửi lên quá lớn.');
  let parsed: unknown;
  try { parsed = req.body; } catch { throw new HttpError(400, 'Dữ liệu không hợp lệ.'); } // Vercel parses lazily and throws here
  if (parsed !== undefined) return typeof parsed === 'string' ? JSON.parse(parsed) : parsed;
  // Joined as bytes: a letter can be split between two chunks.
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { chunks.push(chunk); if ((size += chunk.length) > 700000) throw new HttpError(413, 'Dữ liệu gửi lên quá lớn.'); }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
async function authorize(db: Db, payload: Record<string, unknown>, write = false) {
  const roomId = idSchema.parse(payload.roomId);
  const key = keySchema.parse(payload.key);
  const workspace = await db.collection('workspaces').findOne({ roomId }, { projection: { modelArtifact: 0 } }); // up to several hundred kB, and only model.get needs it
  if (!workspace || !(equalKey(key, workspace.writeHash) || (!write && equalKey(key, workspace.readHash)))) throw new HttpError(403, 'Mã phòng không hợp lệ hoặc không có quyền thao tác.');
  return workspace;
}
function publicFootage(item: Document) {
  return { id: item.footageId, label: item.label, ...(item.siteId ? { siteId: item.siteId } : {}), background: item.background, kind: item.kind,
    status: item.status, frameCount: item.frameCount, duration: item.duration, size: item.size,
    chunks: item.chunks, mime: item.mime, cover: item.cover, createdAt: item.createdAt };
}
async function footageFor(db: Db, roomId: string, value: unknown) {
  const footageId = idSchema.parse(value);
  const footage = await db.collection('footages').findOne({ roomId, footageId }, { projection: { cover: 0 } });
  if (!footage) throw new HttpError(404, NO_FOOTAGE);
  return footage;
}
// Every counter write bumps rev and touchedAt, so a recount can tell whether anything moved.
const move = (bytes: number) => ({ $inc: { reserved: bytes, rev: 1 }, $set: { touchedAt: new Date() } });
async function adjust(db: Db, roomId: string, bytes: number) {
  await Promise.all([db.collection('workspaces').updateOne({ roomId }, move(bytes)), db.collection('quota').updateOne({ key: 'app' }, move(bytes))]);
}
// The only way a reservation is returned: whoever atomically removes the document gives it back, once.
async function removeFootage(db: Db, roomId: string, filter: Filter<Document>) {
  await adjust(db, roomId, 0); // announce first, so a recount never trusts a half-released counter
  const removed = await db.collection('footages').findOneAndDelete(filter);
  if (!removed) return null;
  const { footageId } = removed;
  await Promise.all([db.collection('frames').deleteMany({ footageId }), db.collection('chunks').deleteMany({ footageId }), adjust(db, roomId, -(removed.reservation || 0))]);
  return removed;
}
// No cron: abandoned uploads are released when someone next asks for space. Ready clips never match.
async function reclaimPending(db: Db) {
  const idle = new Date(Date.now() - PENDING_IDLE), oldest = new Date(Date.now() - PENDING_MAX);
  const stale = { status: 'pending', $or: [{ createdAt: { $lt: oldest } }, { createdAt: { $lt: idle }, activeAt: { $not: { $gte: idle } } }] };
  for (const item of await db.collection('footages').find(stale).project({ roomId: 1, footageId: 1 }).limit(200).toArray())
    await removeFootage(db, item.roomId, { ...stale, footageId: item.footageId });
}
// Counters drift if a function dies between a document write and its counter write. Recount only a quiet
// counter, and store the result only if nothing touched it meanwhile.
async function recount(db: Db, collection: string, counter: Filter<Document>, footages: Filter<Document>) {
  const row = await db.collection(collection).findOne(counter);
  if (!row || row.touchedAt > new Date(Date.now() - RECOUNT_QUIET)) return false;
  const [sum] = await db.collection('footages').aggregate([{ $match: footages }, { $group: { _id: null, bytes: { $sum: '$reservation' } } }]).toArray();
  const fixed = await db.collection(collection).updateOne({ ...counter, rev: row.rev ?? { $exists: false } }, { $set: { reserved: sum?.bytes || 0, touchedAt: new Date() }, $inc: { rev: 1 } });
  return fixed.matchedCount > 0;
}
async function reserve(db: Db, collection: string, counter: Filter<Document>, footages: Filter<Document>, cap: number, bytes: number) {
  const take = () => db.collection(collection).findOneAndUpdate({ ...counter, reserved: { $lte: cap - bytes } }, move(bytes), { projection: { _id: 1 } });
  return await take() || (await recount(db, collection, counter, footages) ? await take() : null);
}
// Refreshes the idle clock, and refuses uploads that are finished, reclaimed or too old.
async function keepUploading(db: Db, roomId: string, footageId: string) {
  const live = await db.collection('footages').updateOne({ roomId, footageId, status: 'pending', createdAt: { $gt: new Date(Date.now() - PENDING_MAX) } }, { $set: { activeAt: new Date() } });
  if (!live.matchedCount) throw new HttpError(404, NO_FOOTAGE);
}
// A delete or reclaim may have run during our write; never leave unaccounted bytes behind.
async function dropIfRemoved(db: Db, collection: 'chunks' | 'frames', footageId: string) {
  if (await db.collection('footages').countDocuments({ footageId })) return;
  await db.collection(collection).deleteMany({ footageId });
  throw new HttpError(404, NO_FOOTAGE);
}
async function referencesChanged(db: Db, roomId: string) {
  await db.collection('workspaces').updateOne({ roomId }, { $inc: { datasetVersion: 1 }, $unset: { modelArtifact: '' } });
}
export async function dispatch(db: Db, req: Request, input: unknown): Promise<unknown> {
  const payload = z.record(z.string(), z.unknown()).parse(input);
  const action = z.string().max(40).parse(payload.action);
  if (action === 'maps.search' || action === 'maps.reverse' || action === 'maps.route') return mapsAction(db, req, payload);
  const address = clientAddress(req);
  if (action === 'workspace.create') {
    if ((await spend(db, 'room', address, HOUR)).count > ROOMS_PER_HOUR) throw new HttpError(429, 'Đã tạo nhiều phòng test. Hãy dùng lại phòng hiện tại hoặc thử sau.');
    const kept = await db.collection('footages').distinct('roomId', { status: 'ready' });
    const recent = await db.collection('workspaces').countDocuments({ roomId: { $nin: kept }, createdAt: { $gt: new Date(Date.now() - ROOM_GRACE) } });
    if (kept.length + recent >= ROOM_CAP) throw new HttpError(429, 'Bản test đã đạt giới hạn phòng.');
    const roomId = randomUUID(), readKey = randomBytes(32).toString('hex'), writeKey = randomBytes(32).toString('hex');
    await db.collection('workspaces').insertOne({ roomId, readHash: hash(readKey), writeHash: hash(writeKey), reserved: 0, datasetVersion: 0, createdAt: new Date() });
    return { id: roomId, readKey, writeKey };
  }
  const write = ['footage.create', 'footage.chunk', 'footage.frames', 'footage.complete', 'footage.delete', 'model.save'].includes(action);
  const upload = ['footage.chunk', 'footage.frames', 'footage.complete', 'model.save'].includes(action);
  // Counted before the key check, so guessing and flooding are limited too.
  if ((await spend(db, upload ? 'write' : 'read', address, MINUTE)).count > (upload ? WRITES_PER_MINUTE : READS_PER_MINUTE)) throw new HttpError(429, BUSY);
  const workspace = await authorize(db, payload, write);
  const roomId = workspace.roomId as string;
  if (action === 'model.get') return { model: (await db.collection('workspaces').findOne({ roomId }, { projection: { modelArtifact: 1 } }))?.modelArtifact || null };
  if (action === 'model.save') {
    const model = classifierSchema.parse(payload.model);
    const references = await db.collection('footages').find({ roomId, status: 'ready', kind: 'reference', frameCount: { $gt: 0 } }).project({ footageId: 1, label: 1, background: 1 }).toArray();
    const ids = references.map(item => item.footageId).sort();
    if (!ids.length || JSON.stringify(ids) !== JSON.stringify([...model.sourceIds].sort()) || model.supports.some(frame => !references.some(item => item.footageId === frame.footageId && item.label === frame.label && item.background === frame.background))) throw new HttpError(409, 'Bộ mẫu đã thay đổi. Hãy huấn luyện lại.');
    const saved = await db.collection('workspaces').updateOne({ roomId, datasetVersion: workspace.datasetVersion ?? { $exists: false } }, { $set: { modelArtifact: model } });
    if (!saved.matchedCount) throw new HttpError(409, 'Bộ mẫu vừa thay đổi. Hãy huấn luyện lại.');
    return { trained: true, classes: model.classes.length, version: model.version };
  }
  if (action === 'workspace.get') {
    const items = await db.collection('footages').find({ roomId, ...(equalKey(payload.key as string, workspace.writeHash) ? {} : { status: 'ready' }) }).sort({ createdAt: -1 }).limit(12).toArray();
    return { id: roomId, footages: items.map(publicFootage) };
  }
  if (action === 'footage.create') {
    const data = createFootageSchema.parse(payload.data);
    if (data.chunks !== Math.ceil(data.size / CHUNK_SIZE)) throw new HttpError(400, 'Số phần video không hợp lệ.');
    if ((await spend(db, 'create', address, HOUR)).count > CREATES_PER_HOUR) throw new HttpError(429, BUSY);
    await reclaimPending(db);
    const clips = db.collection('footages');
    if (await clips.countDocuments({ roomId }) >= ROOM_FOOTAGES) throw new HttpError(409, TOO_MANY_CLIPS);
    const reservation = data.size + 2 * MiB, footageId = randomUUID();
    const daily = await spend(db, 'bytes', address, DAY, reservation);
    try {
      if (daily.count > BYTES_PER_DAY) throw new HttpError(429, BUSY);
      await db.collection('quota').updateOne({ key: 'app' }, { $setOnInsert: { reserved: 0 } }, { upsert: true });
      if (!await reserve(db, 'quota', { key: 'app' }, {}, GLOBAL_BYTES, reservation)) throw new HttpError(409, STORE_FULL);
      if (!await reserve(db, 'workspaces', { roomId }, { roomId }, ROOM_BYTES, reservation)) {
        await db.collection('quota').updateOne({ key: 'app' }, move(-reservation)); throw new HttpError(409, ROOM_FULL);
      }
      try { await clips.insertOne({ ...data, roomId, footageId, reservation, status: 'pending', createdAt: new Date() }); }
      catch (error) { await clips.deleteOne({ roomId, footageId }); await adjust(db, roomId, -reservation); throw error; }
      // Checked after the insert, so parallel creates cannot all slip under a cap.
      const [pending, total] = await Promise.all([clips.countDocuments({ roomId, status: 'pending' }), clips.countDocuments({ roomId })]);
      if (pending > PENDING_PER_ROOM || total > ROOM_FOOTAGES) {
        await removeFootage(db, roomId, { roomId, footageId });
        throw new HttpError(409, total > ROOM_FOOTAGES ? TOO_MANY_CLIPS : ROOM_FULL);
      }
    } catch (error) { await refund(db, daily.bucket, reservation); throw error; }
    return { id: footageId };
  }
  const footage = await footageFor(db, roomId, payload.footageId);
  const footageId = footage.footageId;
  if (action === 'footage.delete') {
    const removed = await removeFootage(db, roomId, { roomId, footageId });
    if (removed?.status === 'ready' && removed.kind === 'reference' && removed.frameCount > 0) await referencesChanged(db, roomId);
    return { deleted: true };
  }
  if (action === 'footage.chunk') {
    if (footage.status !== 'pending') throw new HttpError(409, 'Footage đã được hoàn tất.');
    const n = z.number().int().min(0).max(footage.chunks - 1).parse(payload.n);
    const base64 = z.string().max(350000).regex(/^[A-Za-z0-9+/]+={0,2}$/).parse(payload.data);
    const data = Buffer.from(base64, 'base64');
    const expected = n === footage.chunks - 1 ? footage.size - n * CHUNK_SIZE : CHUNK_SIZE;
    if (data.length !== expected) throw new HttpError(400, 'Kích thước phần video không khớp.');
    await keepUploading(db, roomId, footageId);
    await db.collection('chunks').updateOne({ footageId, n }, { $set: { data } }, { upsert: true });
    await dropIfRemoved(db, 'chunks', footageId);
    return { received: n };
  }
  if (action === 'footage.frames') {
    if (footage.status !== 'pending') throw new HttpError(409, 'Footage đã được hoàn tất.');
    const data = framesSchema.parse(payload);
    if (data.offset + data.frames.length > footage.frameCount) throw new HttpError(400, 'Quá số frame đã khai báo.');
    await keepUploading(db, roomId, footageId);
    await db.collection('frames').bulkWrite(data.frames.map((feature, index) => ({ updateOne: { filter: { footageId, n: data.offset + index }, update: { $set: { feature } }, upsert: true } })));
    await dropIfRemoved(db, 'frames', footageId);
    return { received: data.frames.length };
  }
  if (action === 'footage.complete') {
    const [[stored], frames] = await Promise.all([
      db.collection('chunks').aggregate([{ $match: { footageId } }, { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: { $binarySize: '$data' } } } }]).toArray(),
      db.collection('frames').countDocuments({ footageId }),
    ]);
    if (stored?.count !== footage.chunks || stored.bytes !== footage.size || frames !== footage.frameCount) throw new HttpError(409, 'Footage chưa được tải lên đầy đủ. Hãy thử lưu lại.');
    // Only the request that changes pending to ready can change the training set.
    const clips = db.collection('footages');
    const done = await clips.updateOne({ roomId, footageId, status: 'pending', createdAt: { $gt: new Date(Date.now() - PENDING_MAX) } }, { $set: { status: 'ready' } });
    if (!done.matchedCount) {
      if (!await clips.countDocuments({ roomId, footageId, status: 'ready' })) throw new HttpError(404, NO_FOOTAGE);
    } else if (footage.kind === 'reference' && footage.frameCount > 0) await referencesChanged(db, roomId);
    return { saved: true };
  }
  if (footage.status !== 'ready') throw new HttpError(409, 'Footage chưa sẵn sàng.');
  if (action === 'frames.get') {
    const offset = z.number().int().min(0).max(80).parse(payload.offset ?? 0);
    const items = await db.collection('frames').find({ footageId, n: { $gte: offset } }).sort({ n: 1 }).limit(8).toArray();
    return { frames: items.map(item => item.feature), next: offset + items.length < footage.frameCount ? offset + items.length : null };
  }
  if (action === 'media.get') {
    const n = z.number().int().min(0).max(footage.chunks - 1).parse(payload.n);
    const chunk = await db.collection('chunks').findOne({ footageId, n });
    if (!chunk) throw new HttpError(404, 'Không tìm thấy phần video.');
    return { data: Buffer.from(chunk.data.buffer).toString('base64') };
  }
  throw new HttpError(400, 'Thao tác không được hỗ trợ.');
}
export default async function handler(req: Request, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Chỉ hỗ trợ POST.');
    if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'Yêu cầu JSON.');
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Nguồn yêu cầu không hợp lệ.');
    const output = await dispatch(await database(), req, await readBody(req));
    res.statusCode = 200; res.end(JSON.stringify(output));
  } catch (error) {
    const known = error instanceof HttpError || error instanceof MapsError;
    const invalid = error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError;
    res.statusCode = known ? error.code : invalid ? 400 : 503;
    // Never return driver errors: MongoDB errors can contain connection details.
    res.end(JSON.stringify({ error: known ? error.message : invalid ? 'Dữ liệu không hợp lệ.' : 'Chưa kết nối được kho dữ liệu. Hãy thử lại sau.' }));
  }
}
