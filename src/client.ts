import { CHUNK_SIZE, MODEL, type Room, type Footage, type Feature, type CatalogFrame } from './shared';
export async function rpc<T>(action: string, data: Record<string, unknown> = {}, room?: Room, write = false): Promise<T> {
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('/api/rpc', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...data, ...(room ? { roomId: room.id, key: write ? room.writeKey : room.writeKey || room.readKey } : {}) }) });
    const result = await response.json().catch(() => { throw new Error('Không kết nối được máy chủ.'); });
    if (!response.ok) throw Object.assign(new Error(result.error || 'Không kết nối được máy chủ.'), { status: response.status });
    return result as T;
  } catch (error) { if (controller.signal.aborted || error instanceof TypeError) throw new Error('Không kết nối được máy chủ.'); throw error; }
  finally { clearTimeout(timeout); }
}
export async function loadCatalog(room: Room, footages: Footage[]) {
  const frames: CatalogFrame[] = [];
  for (const footage of footages.filter(item => item.status === 'ready' && item.kind === 'reference')) {
    let offset: number | null = 0;
    while (offset !== null) {
      const page: { frames: Feature[]; next: number | null } = await rpc('frames.get', { footageId: footage.id, offset }, room);
      frames.push(...page.frames.map(frame => ({ ...frame, label: footage.label, background: footage.background, footageId: footage.id })));
      offset = page.next;
    }
  }
  return frames;
}
function toBase64(buffer: ArrayBuffer) { let text = ''; for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte); return btoa(text); }
/** Deletes a clip; one that is gone already, for example deleted in another tab, counts as deleted. */
export async function deleteFootage(room: Room, footageId: string) {
  try { await rpc('footage.delete', { footageId }, room, true); }
  catch (error) { if ((error as Error).message !== 'Không tìm thấy footage trong phòng này.') throw error; }
}
// Clips whose upload broke off while the server could not be told to drop them.
const abandoned = new Map<string, string>();
// A lost final reply can mean the server already published this recording.
// Keep only the IDs needed for a retry while the draft itself is still alive.
type PendingClip = { id: string; draft: string };
const unconfirmed = new WeakMap<Blob, Map<string, PendingClip>>();
export function awaitingConfirmation(video: Blob, room: Room) { return !!unconfirmed.get(video)?.has(room.id); }
export async function saveFootage(room: Room, video: Blob, frames: Feature[], metadata: { label: string; siteId?: string; background: boolean; kind: 'reference' | 'validation'; duration: number; cover: string }, progress: (value: string) => void) {
  const chunks = Math.ceil(video.size / CHUNK_SIZE);
  const draft = JSON.stringify([metadata.label, metadata.siteId, metadata.kind, metadata.background, metadata.duration, metadata.cover, frames.length]);
  const attempts = unconfirmed.get(video) ?? new Map<string, PendingClip>();
  const previous = attempts.get(room.id);
  async function complete(footageId: string) {
    // Completion is idempotent for both pending and already-ready clips.
    await rpc('footage.complete', { footageId }, room, true);
    attempts.delete(room.id);
    return footageId;
  }
  if (previous) {
    // Never publish the same recording as a second training or validation clip.
    if (previous.draft !== draft) throw new Error('Hãy xác nhận lần lưu trước với thông tin ban đầu của video.');
    try { return await complete(previous.id); }
    catch (error) {
      if ((error as { status?: number }).status !== 404 || (error as Error).message !== 'Không tìm thấy footage trong phòng này.') throw error;
      attempts.delete(room.id); // The server reclaimed the unfinished upload or it was removed.
    }
  }
  for (const [id, roomId] of abandoned) if (roomId === room.id) {
    await deleteFootage(room, id); abandoned.delete(id);
  }
  const created = await rpc<{ id: string }>('footage.create', { data: { ...metadata, model: MODEL, size: video.size, chunks, frameCount: frames.length, mime: video.type.startsWith('video/mp4') ? 'video/mp4' : 'video/webm' } }, room, true);
  try {
    for (let n = 0; n < chunks; n++) {
      progress(`Đang lưu video ${n + 1}/${chunks}`);
      await rpc('footage.chunk', { footageId: created.id, n, data: toBase64(await video.slice(n * CHUNK_SIZE, (n + 1) * CHUNK_SIZE).arrayBuffer()) }, room, true);
    }
    for (let offset = 0; offset < frames.length; offset += 6) {
      progress(`Đang lưu frame ${Math.min(offset + 6, frames.length)}/${frames.length}`);
      await rpc('footage.frames', { footageId: created.id, offset, frames: frames.slice(offset, offset + 6) }, room, true);
    }
  } catch (error) {
    // A failed upload must not become a partial recognition source or consume quota forever.
    try { await rpc('footage.delete', { footageId: created.id }, room, true); } catch { abandoned.set(created.id, room.id); /* Dropped before the next save, so a retry never stores the clip twice. */ }
    throw error;
  }
  // After this point automatic deletion could erase a completed clip.
  attempts.set(room.id, { id: created.id, draft });
  unconfirmed.set(video, attempts);
  return complete(created.id);
}
export async function downloadFootage(room: Room, footage: Footage, progress: (value: string) => void) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let n = 0; n < footage.chunks; n++) {
    progress(`Đang tải video ${n + 1}/${footage.chunks}`);
    const result = await rpc<{ data: string }>('media.get', { footageId: footage.id, n }, room);
    parts.push(Uint8Array.from(atob(result.data), character => character.charCodeAt(0)));
  }
  return new Blob(parts, { type: footage.mime });
}
const STORAGE = 'nosleepclub-hist-room-v1', OWN = 'nosleepclub-hist-own-room-v1';
const storedRoom = (id: string | null) => {
  try { const room = id && JSON.parse(localStorage.getItem(STORAGE + ':' + id) || 'null') as Room | null; return room && room.id === id ? room : null; }
  catch { return null; } // Blocked storage knows no rooms; the key in a link still works.
};
export function rememberRoom(room: Room, select = true) {
  try { localStorage.setItem(STORAGE + ':' + room.id, JSON.stringify(room)); if (select) localStorage.setItem(STORAGE, room.id); if (room.writeKey) localStorage.setItem(OWN, room.id); }
  catch { /* The current session still works when persistent browser storage is unavailable. */ }
}
/** The room this device may write to, also after somebody else's room was opened on it. */
export function ownRoom(): Room | null {
  try {
    const last = storedRoom(localStorage.getItem(OWN)); if (last?.writeKey) return last;
    for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i)!; if (key.startsWith(STORAGE + ':')) { const room = storedRoom(key.slice(STORAGE.length + 1)); if (room?.writeKey) return room; } }
  } catch { /* Without storage there is nothing to come back to. */ }
  return null;
}
let offered: Room | null = null;
/** A link whose key differs from the stored one replaces it only after the server accepted that key. */
export async function confirmOfferedKey(): Promise<Room | null> {
  const candidate = offered; if (!candidate) return null;
  try { await rpc('workspace.get', {}, candidate); }
  catch (error) { if ((error as { status?: number }).status === 403) offered = null; return null; } // Unanswered is not refused: Retry asks again.
  offered = null; const room = { ...storedRoom(candidate.id), ...candidate }; rememberRoom(room); return room;
}
const roomIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const viewKeyPattern = /^[a-f0-9]{64}$/;
export function canJoinRoom(url: URL) {
  const id = url.searchParams.get('room');
  if (!id || !roomIdPattern.test(id)) return false;
  const key = new URLSearchParams(url.hash.slice(1)).get('view');
  return key === null ? !!storedRoom(id) : viewKeyPattern.test(key);
}
export function restoreRoom(): Room | null {
  try {
    const url = new URL(location.href), id = url.searchParams.get('room') || localStorage.getItem(STORAGE);
    if (!id || !roomIdPattern.test(id)) return null;
    const previous = storedRoom(id);
    const key = new URLSearchParams(url.hash.slice(1)).get('view');
    if (key && viewKeyPattern.test(key)) {
      history.replaceState(null, '', '?room=' + id);
      if (previous && previous.readKey !== key) offered = { id, readKey: key };
      const room = previous || { id, readKey: key }; rememberRoom(room); return room;
    }
    return previous;
  } catch { return null; }
}
export function shareLink(room?: Room | null) { return room ? `${location.origin}/?room=${room.id}#view=${room.readKey}` : location.origin + '/'; }
/** The recognition file itself did not arrive, for example because a newer version of the site replaced it. */
export const VISION_OUTDATED = 'Không mở được bộ nhận diện. Hãy tải lại trang.';
export class Vision {
  private worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
  private sequence = 0;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(progress: (message: string) => void) {
    this.worker.onmessage = ({ data }) => {
      if (data.event === 'progress') { progress(data.message); return; }
      const waiting = this.pending.get(data.id); if (!waiting) return;
      clearTimeout(waiting.timer);
      this.pending.delete(data.id); data.error ? waiting.reject(new Error(data.error)) : waiting.resolve(data.result);
    };
    this.worker.onerror = event => { console.error('Vision worker initialization:', event.message); for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error(event.message ? 'Không mở được bộ nhận diện trên thiết bị này. Hãy thử Chrome hoặc Safari phiên bản mới.' : VISION_OUTDATED)); } this.pending.clear(); };
  }
  request<T>(action: string, data: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(action === 'init' ? 'Tải model quá lâu. Kiểm tra mạng và thử bật camera lại.' : 'Xử lý ảnh quá lâu. Hãy thử lại trên Chrome hoặc Safari mới.')); }, action === 'init' ? 180000 : 30000);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer }); this.worker.postMessage({ id, action, ...data });
    });
  }
  close() { this.worker.terminate(); for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Đã đóng bộ nhận diện.')); } this.pending.clear(); }
}
