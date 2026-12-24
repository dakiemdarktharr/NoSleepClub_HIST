import type { IncomingMessage, ServerResponse } from 'node:http';
import { database } from '../server/db.js';
// One ping per instance every ten seconds, however often the endpoint is called.
let ping: Promise<boolean> | undefined, pingedAt = 0;
export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
  if (!ping || Date.now() - pingedAt >= 10000) { pingedAt = Date.now(); ping = database().then(db => db.command({ ping: 1 })).then(() => true, () => false); }
  const ok = await ping;
  res.statusCode = ok ? 200 : 503; res.end(JSON.stringify({ status: ok ? 'ok' : 'unavailable', database: ok ? 'connected' : 'unavailable', mode: 'test' }));
}
