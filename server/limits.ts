import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';
import type { Db } from 'mongodb';

export const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
// Vercel sets both headers itself and discards whatever the client sent; off Vercel only the socket remains.
export function clientAddress(req: IncomingMessage) {
  const header = req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'];
  const address = String(header || req.socket.remoteAddress || 'local').split(',')[0].trim().toLowerCase();
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!isIPv6(address)) return address;
  // One subscriber usually holds a whole /64, so it counts as one client.
  const [head, tail] = address.split('%')[0].split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : [];
    const width = [...groups, ...rest].reduce((sum, group) => sum + (group.includes('.') ? 2 : 1), 0);
    groups.push(...Array<string>(8 - width).fill('0'), ...rest);
  }
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64';
}
// Fixed-window counter shared by all function instances; the TTL index removes old buckets.
export async function spend(db: Db, name: string, address: string, window: number, amount = 1) {
  const bucket = createHash('sha256').update(name + ':' + address + ':' + Math.floor(Date.now() / window)).digest('hex');
  const row = await db.collection('limits').findOneAndUpdate({ bucket }, { $inc: { count: amount }, $setOnInsert: { expiresAt: new Date(Date.now() + 2 * window) } }, { upsert: true, returnDocument: 'after' });
  return { bucket, count: Number(row?.count || 0) };
}
export async function refund(db: Db, bucket: string, amount: number) {
  await db.collection('limits').updateOne({ bucket }, { $inc: { count: -amount } });
}
