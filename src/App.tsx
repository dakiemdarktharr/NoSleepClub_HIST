import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { awaitingConfirmation, canJoinRoom, confirmOfferedKey, deleteFootage, downloadFootage, loadCatalog, ownRoom, rememberRoom, restoreRoom, rpc, saveFootage, shareLink, Vision, VISION_OUTDATED } from './client';
import { predictionFreshness, quality, TemporalGate } from './recognition';
import { currentModel, selectTrainingFrames, sourceIdsFor } from './fewshot';
import { readModelCache, writeModelCache } from './model-cache';
import { CAPTURE_SECONDS, MAX_COVER_LENGTH, MAX_VIDEO_BYTES, type CapturedFrame, type Feature, type Footage, type Mode, type Prediction, type Room, type TrainedClassifier } from './shared';
import Icon from './ui/Icon';
import { LanguageChoices, LanguageSelect, useLocale } from './i18n';
import Modal from './ui/Modal';
import { useFold } from './ui/Fold';
import { routePath, useRoute, type Route } from './route';
import { BRAND, BRAND_FILE } from './brand';
import { useViewSwipe } from './ui/useViewSwipe';
import Book from './tour/Book';
import { useTour } from './tour/useTour';
import { roomSite, siteById, TOUR_SITES, TOUR_ID, tourPlace, type TourSite } from './tour/content';
import { tourText } from './tour/copy';
import { publicReferenceModel } from './tour/publicModel';
import type { TourRouteRequest } from './maps/MapsPanel';
// The map code is not kept for offline use, so opening /map without a connection says so instead of failing.
const MapsPanel = lazy(() => import('./maps/MapsPanel').catch(() => ({ default: MapsMissing })));
function MapsMissing(_: { tourRequest: TourRouteRequest | null }) {
  const { t, locale } = useLocale();
  return <div className="map-loading"><p role="alert">{navigator.onLine ? t('mapTilesFailed') : tourText(locale, 'offline')}</p><button className="primary" onClick={() => location.reload()}>{t('retry')}</button></div>;
}

type Draft = { blob: Blob; frames: Feature[]; captured: CapturedFrame[]; duration: number; cover: string; savedId?: string; unconfirmed?: boolean };
const emptyPrediction: Prediction = { label: null, reason: 'Chờ camera và mẫu tham chiếu', similarity: 0, inliers: 0 };
const seconds = (value: number) => `${Math.floor(value / 60).toString().padStart(2, '0')}:${Math.floor(value % 60).toString().padStart(2, '0')}`;
const sizeText = (value: number) => `${(value / 1024 / 1024).toFixed(1)} MB`;
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export default function App() {
  const { t, m, locale } = useLocale();
  const tour = useTour(locale === 'vi' ? 'vi' : 'en');
  const { route, go } = useRoute(), view = route.view, mode: Mode = view === 'studio' ? 'dev' : 'user';
  const [room, setRoom] = useState<Room | null>(() => restoreRoom());
  const [footages, setFootages] = useState<Footage[]>([]);
  // What is known about the room's places. An empty list means nothing until the room has answered.
  const [roomState, setRoomState] = useState<'loading' | 'ready' | 'failed'>(room ? 'loading' : 'ready');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [camera, setCamera] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [working, setBusy] = useState(false);
  const [openingCamera, setOpeningCamera] = useState(false);
  const busy = working || openingCamera;
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [sampleCount, setSampleCount] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [qualityLabel, setQualityLabel] = useState('Camera chưa bật');
  const [prediction, setPrediction] = useState<Prediction>(emptyPrediction);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [label, setLabel] = useState('');
  const [siteId, setSiteId] = useState('');
  const [useRoom, setUseRoom] = useState(() => !!room && !new URLSearchParams(location.search).has('tour'));
  const [tourRoute, setTourRoute] = useState<TourRouteRequest | null>(null);
  const [background, setBackground] = useState(false);
  const [kind, setKind] = useState<'reference' | 'validation'>('reference');
  const [showQR, setShowQR] = useState(false);
  const [qrTarget, setQrTarget] = useState<'room' | 'tour'>('room');
  const [linkCopied, setLinkCopied] = useState(false);
  const [qrImage, setQrImage] = useState('');
  const [joinLink, setJoinLink] = useState('');
  const [report, setReport] = useState<{ clips: string; text: string } | null>(null);
  const [learnedCount, setLearnedCount] = useState(0);
  const [mapsVisited, setMapsVisited] = useState(view === 'maps');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const appRoot = useRef<HTMLDivElement>(null);
  const { fold, folding, waiting, screen } = useFold();
  const video = useRef<HTMLVideoElement>(null);
  const viewfinder = useRef<HTMLDivElement>(null);
  const canvas = useRef(document.createElement('canvas'));
  const stream = useRef<MediaStream | null>(null);
  const facing = useRef<'environment' | 'user'>('environment');
  const vision = useRef<Vision | null>(null);
  const initialization = useRef<Promise<void> | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recordingNow = useRef(false);
  const recognitionRequested = useRef(false);
  const recognizing = useRef(false);
  const [runningModel, setRunningModel] = useState<TrainedClassifier | null>(null);
  const generation = useRef(0);
  const cameraGeneration = useRef(0);
  const captures = useRef<CapturedFrame[]>([]);
  const captureTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preparation = useRef<Promise<TrainedClassifier | null> | null>(null);
  // A request can be abandoned without losing the last verified model for this room.
  const readyModel = useRef<TrainedClassifier | null>(null);
  // The room in use right now, the one whose places were asked for last, and somebody else's room set aside while teaching in one's own.
  const roomNow = useRef(room), asked = useRef<Room | null>(null), visited = useRef<Room | null>(null);
  const sourceIsRoom = useRef(useRoom); sourceIsRoom.current = useRoom;
  const activeRole = useRef(mode); activeRole.current = mode;
  const startedAt = useRef(0);
  const temporal = useRef(new TemporalGate());
  const lastPredictionAt = useRef(0);
  const freshnessMs = useRef(2500);
  const link = qrTarget === 'tour' ? location.origin + '/?tour=' + TOUR_ID : shareLink(room);
  const readyClips = footages.filter(item => item.status === 'ready');
  const evaluationClips = JSON.stringify([room?.id, ...readyClips.map(item => item.id).sort()]);
  const referenceClips = readyClips.filter(item => item.kind === 'reference');
  const labels = new Set(referenceClips.filter(item => !item.background).map(item => item.label.toLocaleLowerCase('vi')));
  // The library can change before the worker accepts a replacement model.
  const matchedSite = useRoom
    ? prediction.label && currentModel(runningModel, sourceIdsFor(footages)) ? roomSite(prediction.label, referenceClips.filter(clip => clip.frameCount > 0)) : undefined
    : prediction.label?.startsWith('tour:') ? siteById(prediction.label.slice(5)) : undefined;

  const fail = (value: unknown) => { setError(value instanceof Error ? value.message : String(value)); };
  // Each view, room and source selection owns its own asynchronous work.
  // The same Room object can become current again after Back.
  const roomEpoch = useRef(0);
  function inContext(target = roomNow.current) {
    const epoch = roomEpoch.current;
    return () => epoch === roomEpoch.current && target === roomNow.current;
  }
  function changeContext() {
    roomEpoch.current++;
    preparation.current = null;
    asked.current = null;
    latestList.current = null;
  }
  const sessionOwner = useRef<Room | null>(null);
  function openRoom(next: Room) {
    changeContext();
    roomNow.current = next; readyModel.current = null;
    setRoom(next); setReport(null); setFootages([]); setRoomState('loading'); setLearnedCount(0);
  }
  const latestList = useRef<{ target: Room; result: Promise<Footage[]> } | null>(null);
  async function refresh(target = roomNow.current): Promise<Footage[]> {
    if (!target) return [];
    if (target !== roomNow.current) return (await rpc<{ footages: Footage[] }>('workspace.get', {}, target)).footages;
    const current = inContext(target);
    asked.current = target; setRoomState('loading');
    // A background read can finish after a save. Its callers also need the newer list.
    const result: Promise<Footage[]> = rpc<{ footages: Footage[] }>('workspace.get', {}, target).then(data => {
      const latest = latestList.current;
      if (latest?.target === target && latest.result !== result) return latest.result;
      if (current()) {
        if (readyModel.current && !currentModel(readyModel.current, sourceIdsFor(data.footages))) readyModel.current = null;
        setFootages(data.footages); setRoomState('ready');
      }
      return data.footages;
    }, error => {
      const latest = latestList.current;
      if (latest?.target === target && latest.result !== result) return latest.result;
      if (current()) setRoomState('failed');
      throw error;
    });
    latestList.current = { target, result };
    return result;
  }
  async function ensureVision() {
    if (!initialization.current) {
      vision.current = new Vision(setStatus);
      initialization.current = vision.current.request<void>('init').then(() => { setModelReady(true); setStatus('Bộ nhận diện đã sẵn sàng.'); }).catch(error => { initialization.current = null; vision.current?.close(); vision.current = null; console.error(error); throw navigator.onLine && error.message === VISION_OUTDATED ? error : new Error('Chưa tải được bộ nhận diện. Kiểm tra kết nối rồi thử lại.'); });
    }
    return initialization.current;
  }
  async function prepareClassifier(target: Room, clips: Footage[], forceTrain = false, current = inContext(target)) {
    const ids = sourceIdsFor(clips);
    let model = forceTrain ? null : await readModelCache(target.id);
    if (!forceTrain && !current()) return null;
    if (!forceTrain && !currentModel(model, ids)) {
      const remote = await rpc<{ model: TrainedClassifier | null }>('model.get', {}, target);
      if (!current()) return null;
      model = remote.model;
    }
    if (!currentModel(model, ids) || forceTrain) {
      if (current()) setStatus('Đang huấn luyện bộ phân loại từ footage đã lưu…');
      const frames = await loadCatalog(target, clips);
      if (!forceTrain && !current()) return null;
      model = await vision.current!.request<TrainedClassifier>('train', { frames, sourceIds: ids });
      // An explicit save may finish for its original room after Back.
      if (target.writeKey && model.sourceIds.length && (forceTrain || current())) await rpc('model.save', { model }, target, true);
    }
    if (!current()) return null;
    await writeModelCache(target.id, model!, current);
    if (!current()) return null;
    readyModel.current = model;
    setLearnedCount(model!.classes.filter(item => !item.background).length);
    return model!;
  }
  function prewarm(target: Room, clips: Footage[]) {
    const active = inContext(target);
    // A successful refresh supersedes even an older model.get in the same camera.
    const current = (): boolean => active() && preparation.current === pending;
    const pending: Promise<TrainedClassifier | null> = Promise.all([ensureVision(), prepareClassifier(target, clips, false, current)]).then(([, model]) => {
      if (!model || !current()) return null;
      setStatus(model.classes.length ? 'Bộ mẫu đã học và sẵn sàng nhận diện.' : 'Quay một video 5 giây để dạy khu vực đầu tiên.');
      return model;
    }).catch(error => {
      if (!current()) return null;
      preparation.current = null;
      throw error;
    });
    preparation.current = pending;
    return pending;
  }
  // The camera waits for the room's present places, so a deleted clip is not recognized. Without a connection the last ready model stays in use.
  function loadRoomModel(target: Room) {
    const current = inContext(target);
    const pending: Promise<TrainedClassifier | null> = refresh(target).then(clips => {
      if (!current() || preparation.current !== pending) return null; // Loaded again, or another set was chosen meanwhile.
      if (activeRole.current === 'user' && sourceIsRoom.current) return prewarm(target, clips);
      preparation.current = null; return null;
    }, error => {
      if (!current() || preparation.current !== pending) return null;
      const last = readyModel.current;
      if (!last) { preparation.current = null; throw error; }
      fail(error); return last;
    });
    preparation.current = pending;
    return pending;
  }
  function snapshot() {
    const element = video.current;
    if (!element?.videoWidth) throw new Error('Chờ camera hiện hình rồi thử lại.');
    // Match object-fit: cover exactly: the classifier must see the scene visible to the user.
    const bounds = viewfinder.current?.getBoundingClientRect();
    const targetAspect = bounds?.height ? bounds.width / bounds.height : element.videoWidth / element.videoHeight;
    const cropWidth = Math.min(element.videoWidth, element.videoHeight * targetAspect);
    const cropHeight = Math.min(element.videoHeight, element.videoWidth / targetAspect);
    const scale = Math.min(1, 512 / Math.max(cropWidth, cropHeight));
    canvas.current.width = Math.round(cropWidth * scale); canvas.current.height = Math.round(cropHeight * scale);
    const context = canvas.current.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(element, (element.videoWidth - cropWidth) / 2, (element.videoHeight - cropHeight) / 2, cropWidth, cropHeight, 0, 0, canvas.current.width, canvas.current.height);
    return context.getImageData(0, 0, canvas.current.width, canvas.current.height);
  }
  function coverImage() {
    snapshot();
    const small = document.createElement('canvas');
    // The server counts the complete data URL. Shrink only the cover, always
    // resampling the original snapshot rather than recompressing a JPEG.
    const aspect = canvas.current.height / canvas.current.width;
    for (let width = 240; width >= 1; width = Math.floor(width * .8)) {
      small.width = width; small.height = Math.max(1, Math.round(aspect * width));
      small.getContext('2d')!.drawImage(canvas.current, 0, 0, small.width, small.height);
      const cover = small.toDataURL('image/jpeg', .7);
      if (cover.startsWith('data:image/jpeg;base64,') && cover.length <= MAX_COVER_LENGTH) return cover;
    }
    throw new Error('Chờ camera hiện hình rồi thử lại.');
  }
  function stopCamera() {
    setOpeningCamera(false); recognitionRequested.current = false; setRunningModel(null);
    cameraGeneration.current++; generation.current++; recognizing.current = false;
    if (captureTimer.current) clearInterval(captureTimer.current);
    if (stopTimer.current) clearTimeout(stopTimer.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
    recordingNow.current = false; setRecording(false);
    stream.current?.getTracks().forEach(track => track.stop()); stream.current = null;
    if (video.current) video.current.srcObject = null;
    setCamera(false); setPrediction(emptyPrediction); setQualityLabel('Camera đã tắt');
  }
  const lastStop = useRef(route.stop); if (view === 'walk') lastStop.current = route.stop;
  const locked = busy || recording || !!draft;
  const changeView = useCallback((next: Route, directions?: TourRouteRequest) => {
    if (locked || libraryOpen && next.view === view) return;
    if (next.view === view) { if (waiting.current) void fold(() => go(next)); else go(next); return; } // Staying takes back a choice that is still on its way.
    if (next.view === 'maps' && !mapsVisited && !navigator.onLine) { setError(tourText(locale, 'offline')); return; }
    setLibraryOpen(false);
    void fold(() => {
      if (directions) setTourRoute(directions);
      go(next);
    });
  }, [view, locked, libraryOpen, mapsVisited, locale, go, fold]);
  // The browser's Back button changes the view too, so everything a view needs hangs on the route itself.
  useEffect(() => {
    changeContext();
    setError(''); setLibraryOpen(false); setShowQR(false); stopCamera();
    if (view === 'maps') setMapsVisited(true);
    if (view !== 'studio' && visited.current) { openRoom(visited.current); rememberRoom(visited.current); visited.current = null; }
    const room = roomNow.current;
    if (view === 'studio') {
      const own = room?.writeKey ? null : sessionOwner.current || ownRoom(); if (own) { visited.current = room; openRoom(own); }
      sourceIsRoom.current = !!(own || room); setUseRoom(sourceIsRoom.current); setStatus('Quay một video 5 giây để dạy khu vực.');
      const target = own || room, current = inContext(target);
      if (target) void refresh(target).catch(error => { if (current()) fail(error); });
    }
    if (view === 'camera') {
      setStatus(sourceIsRoom.current && !room ? 'Mở QR phòng để nạp bộ mẫu.' : '');
      const current = inContext(room);
      if (room && sourceIsRoom.current) void loadRoomModel(room).catch(error => { if (current()) fail(error); });
    }
  }, [view]);
  async function takeOfferedKey() {
    const next = await confirmOfferedKey(); if (!next) return false;
    if (visited.current?.id === next.id) visited.current = next;
    if (roomNow.current?.id !== next.id) return false;
    openRoom(next); return true;
  }
  useEffect(() => { void takeOfferedKey().then(taken => { if (taken) reloadRoom(); }); }, []);
  // The walk and the map do not load the room, so its places are asked for when the menu that lists them opens.
  useEffect(() => { if (libraryOpen && sourceIsRoom.current && roomNow.current && asked.current !== roomNow.current) void refresh().catch(() => { /* The menu shows it, with a Retry button. */ }); }, [libraryOpen]);
  const swipe = useCallback((next: 'camera' | 'maps') => { if (next === 'maps') changeView({ view: 'maps', stop: null }); }, [changeView]);
  useViewSwipe(appRoot, view === 'camera' && !locked && !libraryOpen && !showQR && !folding, swipe);
  useEffect(() => { document.documentElement.dataset.view = view; }, [view]);
  const onStop = useCallback((stop: string | null) => go({ view: 'walk', stop }, true), [go]);
  function mapStop(site: TourSite | null) {
    if (!site) { changeView({ view: 'maps', stop: null }); return; }
    const index = TOUR_SITES.indexOf(site);
    changeView({ view: 'maps', stop: null }, {
      id: Date.now(), destination: tourPlace(site, tour.state.language),
      origin: index > 0 ? tourPlace(TOUR_SITES[index - 1], tour.state.language) : null,
    });
  }
  function openMatchedSite() {
    if (!matchedSite) return;
    tour.dispatch({ type: 'open', siteId: matchedSite.id }); changeView({ view: 'walk', stop: matchedSite.id });
  }
  useEffect(() => {
    const hidden = () => { if (document.hidden) stopCamera(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); stopCamera(); vision.current?.close(); };
  }, []);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsed((performance.now() - startedAt.current) / 1000), 250);
    return () => clearInterval(timer);
  }, [recording]);
  useEffect(() => {
    if (view !== 'camera') return;
    const timer = setInterval(() => {
      if (performance.now() - lastPredictionAt.current > freshnessMs.current) setPrediction(previous => previous.label ? { ...emptyPrediction, reason: 'Đang chờ khung hình xác nhận mới' } : previous);
    }, 250);
    return () => clearInterval(timer);
  }, [view]);
  useEffect(() => {
    if (!showQR) return;
    let active = true;
    QRCode.toDataURL(link, { width: 640, margin: 3, errorCorrectionLevel: 'M', color: { dark: '#172c42', light: '#ffffff' } }).then(value => { if (active) setQrImage(value); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [showQR, link]);

  async function ensureDeveloperRoom() {
    // The Back button may have brought somebody else's room back while a clip was being recorded or named.
    const current = inContext();
    const own = roomNow.current?.writeKey ? roomNow.current : sessionOwner.current || ownRoom();
    // Sharing the room already open for teaching must not discard the guest camera.
    if (own && own === roomNow.current) return own;
    const target = own || await rpc<Room>('workspace.create');
    sessionOwner.current = target;
    // Keep the new room for the next teaching session, even when Back won
    // the race with workspace.create or the user saved an outstanding draft.
    const teaching = current() && activeRole.current === 'dev';
    rememberRoom(target, teaching);
    if (!teaching) return target;
    visited.current = roomNow.current;
    openRoom(target);
    if (!own) setRoomState('ready');
    setUseRoom(true);
    history.replaceState(null, '', location.pathname + '?room=' + target.id);
    return target;
  }
  async function openQR() {
    setLibraryOpen(false); setBusy(true); setError(''); setLinkCopied(false); setQrImage(''); setQrTarget('room');
    const current = inContext();
    try {
      const target = await ensureDeveloperRoom();
      if (activeRole.current === 'dev' && roomNow.current === target) setShowQR(true);
    } catch (error) { if (current()) fail(error); } finally { setBusy(false); }
  }
  function shareWalk() { setLibraryOpen(false); setQrTarget('tour'); setQrImage(''); setLinkCopied(false); setError(''); setShowQR(true); }
  async function openCamera() {
    stopCamera(); setOpeningCamera(true); setError(''); const current = cameraGeneration.current;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera cần HTTPS và trình duyệt hỗ trợ. Hãy mở link Vercel bằng Safari hoặc Chrome.');
      const next = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing.current }, width: { ideal: 960 }, height: { ideal: 540 } } });
      if (current !== cameraGeneration.current) { next.getTracks().forEach(track => track.stop()); return; }
      stream.current = next; video.current!.srcObject = next;
      // Unplugged, taken by another app, or permission withdrawn: a frozen picture must not look like a live one.
      next.getVideoTracks()[0]?.addEventListener('ended', () => { if (stream.current === next) { stopCamera(); fail(new Error('Camera đã dừng. Bật lại camera để tiếp tục.')); } });
      await video.current!.play();
      if (current !== cameraGeneration.current) return;
      setCamera(true); setQualityLabel('Camera trực tiếp');
      setStatus(mode === 'dev' ? 'Quay 5 giây, rồi đặt tên khu vực.' : 'Đang chuẩn bị nhận diện…');
      if (mode === 'dev') {
        void ensureVision().catch(error => { if (current === cameraGeneration.current) fail(error); });
        return;
      }
      // Camera permission/playback finishes independently of a cold model download.
      // A stale preparation must never restart recognition after switching to Maps.
      void ensureVision().then(async () => {
        if (current !== cameraGeneration.current) return;
        recognitionRequested.current = true;
        // A replacement key may have been confirmed while permission or playback was pending.
        await startRecognition(false, roomNow.current);
      }).catch(error => { if (current === cameraGeneration.current) { stopCamera(); fail(error); } });
    } catch (error) {
      if (current !== cameraGeneration.current) return; // The visitor has already left the camera.
      stopCamera();
      const named = error as Error;
      fail(named.name === 'NotAllowedError' ? new Error('Chưa được cấp quyền camera. Mở quyền Camera của trang rồi thử lại.') : named.name === 'NotReadableError' ? new Error('Camera đang được app khác sử dụng. Đóng app đó rồi thử lại.') : named.name === 'NotFoundError' ? new Error('Không tìm thấy camera trên thiết bị này.') : error);
    } finally { if (current === cameraGeneration.current) setOpeningCamera(false); }
  }
  async function loop() {
    const current = ++generation.current; let misses = 0, lastGood = performance.now();
    while (current === generation.current && stream.current && recognizing.current) {
      try {
          const next = await vision.current!.request<Prediction>('predict', { image: snapshot() });
          if (current !== generation.current || !recognizing.current) break;
          misses = 0; lastGood = lastPredictionAt.current = performance.now();
          freshnessMs.current = predictionFreshness(next.latencyMs || 0);
          setPrediction(temporal.current.push(next));
      } catch (error) {
          if (current !== generation.current || !recognizing.current) break;
          // One unreadable image is skipped. If it keeps failing, the next start gets a new worker.
          if (++misses >= 3 || performance.now() - lastGood > 10000) {
            stopCamera(); vision.current?.close(); vision.current = null; initialization.current = null; setModelReady(false); fail(error); break;
          }
      }
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }
  async function startRecognition(update = false, target = room) {
    const currentCamera = cameraGeneration.current, roomSource = sourceIsRoom.current;
    // Confirming a room key does not replace a public model being loaded or restored.
    const current = roomSource ? inContext(target) : () => !sourceIsRoom.current && currentCamera === cameraGeneration.current;
    const pause = () => { setPrediction(emptyPrediction); recognizing.current = false; generation.current++; };
    if (!update) pause(); // An update keeps recognizing with the old model until the new one is there.
    let model: TrainedClassifier | null;
    if (roomSource && target) {
      if (update) {
        try {
          const clips = await refresh(target);
          if (!current()) return;
          model = await prewarm(target, clips);
        } catch (error) {
          if (!current() || currentCamera !== cameraGeneration.current) return;
          // A failed update may have superseded the first start, leaving no loop to fall back to.
          if (recognitionRequested.current && !recognizing.current) stopCamera();
          throw error;
        }
      } else model = await (preparation.current || loadRoomModel(target));
    } else {
      await ensureVision(); model = await publicReferenceModel();
      if (!stream.current || cameraGeneration.current !== currentCamera) return;
      setLearnedCount(model.classes.length);
    }
    if (!model || !current() || !stream.current || cameraGeneration.current !== currentCamera) return;
    pause();
    const restoring = generation.current;
    try { await vision.current!.request('restore', { model }); }
    catch (error) {
      if (!current() || generation.current !== restoring) return;
      if (update) stopCamera();
      throw error;
    }
    if (!current() || generation.current !== restoring || !stream.current || cameraGeneration.current !== currentCamera) return;
    temporal.current = new TemporalGate(); recognizing.current = true;
    setRunningModel(roomSource ? model : null);
    setStatus(!roomSource ? '' : model.classes.length ? 'Đã nạp bộ phân loại đã học. Hướng camera vào khu vực đã quay.' : 'Phòng chưa có mẫu. Vào Dạy một nơi để quay video trước.');
    void loop();
  }
  function startRecording() {
    if (!stream.current) return;
    setError('');
    if (!window.MediaRecorder) { setError('Trình duyệt chưa hỗ trợ quay video. Hãy cập nhật Chrome hoặc Safari.'); return; }
    const mime = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find(value => MediaRecorder.isTypeSupported(value));
    if (!mime) { setError('Không tìm thấy định dạng quay được trên thiết bị này.'); return; }
    try {
      const recorderInstance = new MediaRecorder(stream.current, { mimeType: mime, videoBitsPerSecond: 450000 });
      const chunks: Blob[] = []; const initialCover = coverImage();
      recorder.current = recorderInstance; captures.current = []; setSampleCount(0); setSkipped(0); setElapsed(0); startedAt.current = performance.now();
      recorderInstance.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorderInstance.onerror = () => { fail(new Error('Quay video bị gián đoạn. Hãy kiểm tra video trước khi lưu.')); };
      recorderInstance.onstop = () => {
        if (captureTimer.current) clearInterval(captureTimer.current);
        if (stopTimer.current) clearTimeout(stopTimer.current);
        recordingNow.current = false; setRecording(false); generation.current++;
        const blob = new Blob(chunks, { type: recorderInstance.mimeType });
        setDraft({ blob, frames: [], captured: [...captures.current], duration: (performance.now() - startedAt.current) / 1000, cover: initialCover });
        captures.current = [];
        setLabel(''); setSiteId(''); setBackground(false); setKind('reference'); setStatus('Đã dừng quay. Đặt tên khu vực để lưu footage.');
      };
      recorderInstance.start(1000); recordingNow.current = true; setRecording(true);
      const capture = () => {
        if (!recordingNow.current || captures.current.length >= 30) return;
        try {
          const image = snapshot(), check = quality(image.data, image.width, image.height);
          setQualityLabel(check.reason);
          if (check.accepted) { captures.current.push({ image, t: (performance.now() - startedAt.current) / 1000, sharpness: check.sharpness }); setSampleCount(captures.current.length); }
          else setSkipped(value => value + 1);
        } catch { /* The next scheduled camera frame can recover. */ }
      };
      capture(); captureTimer.current = setInterval(capture, 200);
      stopTimer.current = setTimeout(stopRecording, CAPTURE_SECONDS * 1000);
    } catch (error) { fail(error); }
  }
  function stopRecording() {
    if (captureTimer.current) clearInterval(captureTimer.current);
    if (stopTimer.current) clearTimeout(stopTimer.current);
    recordingNow.current = false; generation.current++;
    if (recorder.current?.state === 'recording') recorder.current.stop(); // Its stop event brings up the clip; until then the button must not start a new one.
  }
  async function submitFootage(event: React.FormEvent) {
    event.preventDefault(); if (busy || !draft || !label.trim()) return;
    setLeaving(false); setBusy(true); setError('');
    let target: Room | null = null;
    try {
      if (draft.blob.size > MAX_VIDEO_BYTES) throw new Error('Video vượt 24 MB của bản test. Tải video về để giữ lại, rồi quay đoạn ngắn hơn.');
      if (!draft.captured.length) throw new Error('Video chưa có frame rõ. Hãy giữ máy ổn định và quay lại 5 giây.');
      await ensureVision();
      let frames = draft.frames;
      if (!frames.length) {
        const selected = selectTrainingFrames(draft.captured);
        frames = [];
        for (let index = 0; index < selected.length; index++) {
          setStatus(`Đang học hình ảnh ${index + 1}/${selected.length}…`);
          const extracted = await vision.current!.request<{ feature: Feature | null }>('extract', { image: selected[index].image, t: selected[index].t });
          if (extracted.feature) frames.push(extracted.feature);
        }
        if (!frames.length) throw new Error('Không đọc được frame rõ từ video. Hãy quay lại nơi có ánh sáng tốt hơn.');
        setDraft(previous => previous ? { ...previous, frames } : previous);
      }
      target = await ensureDeveloperRoom();
      if (!draft.savedId) {
        const savedId = await saveFootage(target, draft.blob, frames, { label: label.trim(), ...(siteId && !background ? { siteId } : {}), kind, background, duration: draft.duration, cover: draft.cover }, setStatus);
        setDraft(previous => previous ? { ...previous, frames, savedId, unconfirmed: false } : previous);
      }
      const clips = await refresh(target);
      const trained = await prepareClassifier(target, clips, true);
      if (trained && roomNow.current === target) preparation.current = Promise.resolve(trained);
      setError('');
      setDraft(null); setLeaving(false);
      if (!trained) return;
      setStatus(`Đã huấn luyện ${trained.classes.filter(item => !item.background).length} khu vực. Mở Camera để thử ngay.`);
    } catch (error) {
      const unconfirmed = target ? awaitingConfirmation(draft.blob, target) : draft.unconfirmed;
      setDraft(previous => previous?.blob === draft.blob ? { ...previous, unconfirmed } : previous);
      fail(error);
    } finally { setBusy(false); }
  }
  function reloadRoom() {
    setError(''); setRoomState('loading');
    let current = inContext();
    void takeOfferedKey().then(async taken => {
      if (!taken && !current()) return;
      const target = roomNow.current;
      current = inContext(target);
      if (!target) return;
      if (activeRole.current !== 'user' || !sourceIsRoom.current) await refresh(target);
      else if (recognitionRequested.current) await startRecognition(true, target);
      else await loadRoomModel(target);
    }).catch(error => { if (current()) fail(error); });
  }
  async function removeFootage(item: Footage) {
    if (!room) return;
    setBusy(true); setError('');
    const current = inContext(room);
    try {
      await deleteFootage(room, item.id);
      if (!current()) return;
      preparation.current = null; readyModel.current = null; setFootages(list => list.filter(other => other.id !== item.id));
      setStatus('Đã xóa footage và các mẫu liên quan.'); await refresh(room);
    } catch (error) { if (current()) fail(error); } finally { setBusy(false); }
  }
  async function download(item: Footage) {
    if (!room) return; setBusy(true); setError('');
    const current = inContext(room);
    try {
      const blob = await downloadFootage(room, item, message => { if (current()) setStatus(message); });
      if (!current()) return;
      saveBlob(blob, `${item.label}.${item.mime.includes('mp4') ? 'mp4' : 'webm'}`);
      setStatus('Đã chuẩn bị video gốc để tải xuống.');
    } catch (error) { if (current()) fail(error); } finally { setBusy(false); }
  }
  async function evaluate() {
    if (!room) return; setBusy(true); setError(''); stopCamera();
    const current = inContext(room);
    try {
      await ensureVision();
      if (!current()) return;
      const model = await prepareClassifier(room, footages);
      if (!model || !current()) return;
      await vision.current!.request('restore', { model });
      let correct = 0, wrong = 0, uncertain = 0, falseAccept = 0, total = 0;
      for (const clip of readyClips.filter(item => item.kind === 'validation')) {
        let offset: number | null = 0;
        while (offset !== null) {
          if (!current()) return;
          const page: { frames: Feature[]; next: number | null } = await rpc('frames.get', { footageId: clip.id, offset }, room);
          for (const feature of page.frames) {
            if (!current()) return;
            const output = await vision.current!.request<Prediction>('evaluate', { feature }); total++;
            if (!current()) return;
            if (clip.background) { if (output.label) { wrong++; falseAccept++; } else correct++; }
            else if (!output.label) uncertain++;
            else if (output.label.toLocaleLowerCase('vi') === clip.label.toLocaleLowerCase('vi')) correct++;
            else wrong++;
            setStatus(`Đang kiểm thử frame ${total}…`);
          }
          offset = page.next;
        }
      }
      if (!current()) return;
      setReport({ clips: evaluationClips, text: `${total} frame kiểm thử riêng: ${correct} đúng, ${wrong} nhầm, ${uncertain} chưa chắc. Cảnh lạ bị nhận nhầm: ${falseAccept}. Kết quả chỉ áp dụng cho bộ kiểm thử này; frame cùng một clip có tương quan.` });
      setStatus('Đã kiểm thử. Footage kiểm thử không được đưa vào mẫu tham chiếu.');
    } catch (error) { if (current()) fail(error); } finally { setBusy(false); }
  }
  async function trainSaved() {
    if (!room) return;
    setBusy(true); setError('');
    const current = inContext(room);
    try {
      await ensureVision();
      if (!current()) return;
      const clips = await refresh(room);
      if (!current()) return;
      const model = await prepareClassifier(room, clips, true);
      if (!model || !current()) return;
      preparation.current = Promise.resolve(model);
      setStatus(`Đã huấn luyện lại ${model.classes.filter(item => !item.background).length} khu vực từ footage đã lưu.`);
    } catch (error) { if (current()) fail(error); } finally { setBusy(false); }
  }
  function join(event: React.FormEvent) {
    event.preventDefault();
    try { const value = new URL(joinLink); if (value.origin !== location.origin || !canJoinRoom(value)) throw new Error('Hãy dán link phòng được tạo bởi app này.'); location.assign(value.href); }
    catch (error) { fail(error); }
  }

  const metadataLocked = busy || !!draft?.savedId || !!draft?.unconfirmed;
  function dropDraft() { setDraft(null); setLeaving(false); setError(''); setStatus('Quay 5 giây, rồi đặt tên khu vực.'); }

  const links: { to: Route; label: string; icon: 'book' | 'camera' | 'map' }[] = [
    { to: { view: 'walk', stop: null }, label: tourText(locale, 'tour'), icon: 'book' }, { to: { view: 'camera', stop: null }, label: t('camera'), icon: 'camera' }, { to: { view: 'maps', stop: null }, label: t('maps'), icon: 'map' },
  ];
  const nav = (place: string) => <nav className={place} aria-label={tourText(locale, 'mainNav')}>{links.map(link => <a key={link.to.view} href={routePath(link.to)} aria-current={view === link.to.view ? 'page' : undefined} aria-disabled={locked || undefined} onClick={event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault(); changeView(link.to.view === 'walk' && (view !== 'walk' || waiting.current) ? { view: 'walk', stop: lastStop.current } : link.to);
  }}><Icon name={link.icon} size={20}/><span>{link.label}</span></a>)}</nav>;
  const publicCamera = mode === 'user' && !useRoom;
  const preparing = !modelReady || prediction.reason === emptyPrediction.reason;
  const roomNotice = roomState === 'loading' ? <p role="status">{t('roomLoading')}</p> : <div className="room-failed"><p>{t('roomFailed')}</p><button disabled={busy} onClick={reloadRoom}>{t('retry')}</button></div>;
  const cameraNote = !camera || mode === 'user' ? '' : !modelReady ? m(status) : m(qualityLabel);
  return <>
    <div ref={appRoot} className={`app-shell view-${view}`}>
      <header className="app-header">
        <a className="wordmark brand-name" lang="vi" href="/" onClick={event => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); changeView({ view: 'walk', stop: null }); }}>{BRAND}</a>
        {mode === 'dev' ? <button className="leave-studio" aria-label={tourText(locale, 'leaveTeach')} disabled={locked} onClick={() => changeView({ view: 'walk', stop: null })}><Icon name="back" size={20}/><span>{tourText(locale, 'tour')}</span></button> : nav('main-nav')}
        <div className="header-end"><LanguageSelect onChange={value => tour.dispatch({ type: 'interfaceLanguage', language: value === 'vi' ? 'vi' : 'en' })}/><button className="menu-button" disabled={locked} aria-haspopup="dialog" onClick={() => setLibraryOpen(true)}><Icon name="menu" size={20}/><span>{mode === 'dev' ? t('library') : tourText(locale, 'menu')}</span></button></div>
      </header>
      <main>
        <section className="walk-view" hidden={view !== 'walk'}><Book state={tour.state} dispatch={tour.dispatch} persisted={tour.persisted} active={view === 'walk'} stop={route.stop} scrolled={!!route.scrolled} onStop={onStop} onMap={mapStop} onShare={shareWalk} onCamera={() => { sourceIsRoom.current = false; setUseRoom(false); changeView({ view: 'camera', stop: null }); }}/></section>
        <section className="camera-view" hidden={view !== 'camera' && view !== 'studio'} aria-label={t('cameraRegion')}>
          <div ref={viewfinder} className={`viewfinder ${recording ? 'recording' : ''}`}>
            <video ref={video} autoPlay muted playsInline hidden={!camera}/>
            {!camera && <div className={`camera-start-page ${publicCamera ? '' : 'is-plain'}`}>
              <h1>{mode === 'dev' ? t('captureTitle') : publicCamera ? tourText(locale, 'recognizes') : t('recognizeTitle')}</h1>
              {publicCamera ? <ul className="targets">{TOUR_SITES.map(site => <li key={site.id}><button onClick={() => changeView({ view: 'walk', stop: site.id })}><img loading="lazy" src={site.image} alt="" width="960" height="640"/><span lang={tour.state.language}>{site[tour.state.language].name}</span></button></li>)}</ul>
                : mode === 'user' && room && roomState !== 'ready' ? roomNotice : <p>{mode === 'dev' ? tourText(locale, 'clipNotice') : room ? t('learnedPlaces', {n: learnedCount || labels.size}) : t('joinHint')}</p>}
              <button className="primary camera-start" disabled={busy} onClick={() => void openCamera()}><Icon name="camera" size={20}/><span>{t('startCamera')}</span></button>
            </div>}
            {camera && <div className="camera-topline"><span className="camera-state" role="status">{recording ? `${seconds(elapsed)} / 00:05` : cameraNote}</span><div className="camera-actions"><button aria-label={t('switchCamera')} disabled={locked} onClick={() => { facing.current = facing.current === 'environment' ? 'user' : 'environment'; void openCamera(); }}><Icon name="flip"/></button><button aria-label={t('stopCamera')} disabled={recording || busy} onClick={stopCamera}><Icon name="close"/></button></div></div>}
            {mode === 'user' && camera && <div className={`recognition-result ${prediction.label ? 'matched' : ''}`} role="status" aria-live="polite" aria-atomic="true">{!prediction.label && preparing ? <strong className="finding"><i className="spinner"/>{m('Đang chuẩn bị nhận diện…')}</strong> : <><strong>{matchedSite ? matchedSite[tour.state.language].name : prediction.label || '...'}</strong><span>{prediction.label ? t('locatedAt') : m(prediction.reason)}</span></>}{matchedSite && <button className="primary recognized-story" onClick={openMatchedSite}><Icon name="book" size={20}/><span>{tourText(locale, 'openStory')}</span></button>}</div>}
            {mode === 'dev' && camera && <div className="capture-controls"><button className={`capture-button ${recording ? 'is-recording' : ''}`} aria-label={recording ? t('stopRecording') : t('recordFive')} disabled={busy || !!draft} onClick={recording ? stopRecording : startRecording}><span/></button><span>{recording ? t('clearFrames', {n: sampleCount}) : t('recordFive')}</span></div>}
          </div>
        </section>
        <section className="map-view" hidden={view !== 'maps'}>{mapsVisited && <Suspense fallback={<div className="map-loading" role="status">{t('openingMaps')}</div>}><MapsPanel tourRequest={tourRoute}/></Suspense>}</section>
      </main>
      {nav('bottom-nav')}
      {error && !libraryOpen && !draft && !showQR && <div className={`error-toast ${view === 'camera' || view === 'studio' ? camera ? 'over-camera' : 'over-start' : ''}`} role="alert"><span>{m(error)}</span><button className="icon-button" aria-label={t('closeError')} onClick={() => setError('')}><Icon name="close"/></button></div>}
    </div>
    {libraryOpen && <Modal title={mode === 'dev' ? t('library') : tourText(locale, 'menu')} drawer onClose={() => setLibraryOpen(false)} locked={busy}>
      {mode === 'user' && <div className="menu-links"><button onClick={shareWalk}><Icon name="qr"/><span>{tourText(locale, 'share')}</span></button><button onClick={() => changeView({ view: 'studio', stop: null })}><Icon name="record"/><span>{tourText(locale, 'teach')}</span></button></div>}
      {mode === 'dev' ? <button className="wide" disabled={busy} onClick={() => void openQR()}><Icon name="qr"/><span>{t('roomQR')}</span></button> : <h3>{t('language')}</h3>}
      {mode === 'user' && <LanguageChoices onChoose={value => tour.dispatch({ type: 'interfaceLanguage', language: value === 'vi' ? 'vi' : 'en' })}/>}
      {mode === 'user' && room && <label className="tour-source-choice"><span>{tourText(locale, 'cameraSet')}</span><select value={useRoom ? 'room' : 'public'} onChange={event => { stopCamera(); changeContext(); const current = inContext(room); readyModel.current = null; sourceIsRoom.current = event.target.value === 'room'; setUseRoom(sourceIsRoom.current); setLearnedCount(0); setStatus(''); if (sourceIsRoom.current) void refresh(room).catch(error => { if (current()) fail(error); }); }}><option value="public">{tourText(locale, 'publicSet')}</option><option value="room">{tourText(locale, 'roomSet')}</option></select></label>}
      {!room && <form className="join-form" onSubmit={join}><label htmlFor="join-link">{t('roomLink')}</label><div className="input-action"><input id="join-link" type="url" onInvalid={event=>event.currentTarget.setCustomValidity(t('validRoomLink'))} value={joinLink} onChange={event => {event.currentTarget.setCustomValidity('');setJoinLink(event.target.value);}} placeholder={t('pasteLink')} required/><button type="submit" aria-label={t('openRoom')}><Icon name="chevron"/></button></div></form>}
      {room && roomState !== 'ready' && (mode === 'dev' || useRoom) && <div className="empty-library">{roomNotice}</div>}
      {!footages.length && (!room || roomState === 'ready') && (mode === 'dev' || useRoom) && <div className="empty-library"><h3>{t('noPlaces')}</h3><p>{mode === 'dev' ? t('noPlacesDev') : t('noPlacesUser')}</p></div>}
      {(mode === 'dev' || useRoom) && <div className="footage-list">{footages.map(item => <article className="footage" key={item.id}><img src={item.cover} alt={t('coverAlt', {name: item.label})}/><div className="footage-copy"><h3>{item.label}</h3><p>{seconds(item.duration)} / {t('frames', {n: item.frameCount})}</p><small>{item.status === 'pending' ? t('pendingUpload') : item.kind === 'validation' ? t('validation') : item.background ? t('background') : t('reference')}</small>{(mode === 'dev' || (room && !room.writeKey && item.status === 'ready')) && <div className="footage-actions">{item.status === 'ready' && <button disabled={busy} onClick={() => void download(item)}>{t('downloadVideo')}</button>}{room?.writeKey && <button disabled={busy} onClick={() => void removeFootage(item)}>{t('delete')}</button>}</div>}</div></article>)}</div>}
      {mode === 'user' && room && useRoom && <button className="wide" disabled={busy} onClick={() => { setBusy(true); const current = inContext(); startRecognition(true).catch(error => { if (current()) fail(error); }).finally(() => setBusy(false)); }}>{t('refreshReferences')}</button>}
      {mode === 'dev' && <details className="advanced-tools"><summary>{t('trainTest')}</summary><p>{t('trainTestHint')}</p><button className="wide" disabled={busy || !referenceClips.some(item => item.frameCount > 0)} onClick={() => void trainSaved()}>{t('retrain')}</button><button className="wide" disabled={busy || !readyClips.some(item => item.kind === 'validation')} onClick={() => void evaluate()}>{t('evaluate')}</button>{report?.clips === evaluationClips && <p className="evaluation-report">{m(report.text)}</p>}<p>{t('lastCapture', {clear: sampleCount, skipped})}</p></details>}
      {(busy || mode === 'dev') && status && <p className="drawer-status" role="status">{m(status)}</p>}
      {error && <p className="warning" role="alert">{m(error)}</p>}
      <a className="source-link" href="https://github.com/dakiemdarktharr/NoSleepClub_HIST" target="_blank" rel="noreferrer">{t('sourceCode')}</a>
    </Modal>}
    {draft && <Modal title={t('namePlace')} onClose={() => { if (draft.savedId) dropDraft(); else setLeaving(true); }} locked={busy}>
      {leaving && <div className="warning leaving" role="alert"><p>{tourText(locale, draft.unconfirmed ? 'saveUnknown' : 'unsaved')}</p><div className="modal-actions"><button autoFocus onClick={() => setLeaving(false)}>{tourText(locale, 'keepEditing')}</button><button onClick={dropDraft}>{draft.unconfirmed ? t('close') : t('discardVideo')}</button></div></div>}
      <p className="draft-meta">{seconds(draft.duration)} / {sizeText(draft.blob.size)} / {t('clearFrames', {n: draft.captured.length})}</p>
      <form onSubmit={event => void submitFootage(event)} className="draft-form"><label htmlFor="place-name">{t('placeName')}</label><input autoFocus id="place-name" onInvalid={event=>event.currentTarget.setCustomValidity(t('requiredName'))} placeholder={t('deskExample')} maxLength={80} value={label} onChange={event => {event.currentTarget.setCustomValidity('');setLabel(event.target.value);}} required disabled={metadataLocked}/>
        <label htmlFor="linked-site">{tourText(locale, 'bindSite')}</label><select id="linked-site" value={siteId} disabled={metadataLocked || background} onChange={event => setSiteId(event.target.value)}><option value="">{tourText(locale, 'none')}</option>{TOUR_SITES.map(site => <option key={site.id} value={site.id}>{site[tour.state.language].name}</option>)}</select>
        <details className="draft-options"><summary>{t('footageOptions')}</summary><label htmlFor="footage-kind">{t('useFor')}</label><select id="footage-kind" value={kind} onChange={event => setKind(event.target.value as typeof kind)} disabled={metadataLocked}><option value="reference">{t('reference')}</option><option value="validation">{t('validation')}</option></select><label className="checkbox-label"><input type="checkbox" checked={background} onChange={event => setBackground(event.target.checked)} disabled={metadataLocked}/>{t('backgroundCheck')}</label></details>
        {draft.unconfirmed && !leaving && <p className="warning" role="status">{tourText(locale, 'saveUnknown')}</p>}
        <p className="clip-notice">{tourText(locale, 'clipNotice')}</p>
        {!draft.captured.length && <p className="warning">{t('noClearFrames')}</p>}
        <button className="primary wide" disabled={busy || !label.trim() || !draft.captured.length || draft.blob.size > MAX_VIDEO_BYTES}>{busy ? <><i className="spinner"/>{t('learning')}</> : draft.savedId ? t('retryTrain') : draft.unconfirmed ? t('retry') : t('saveTrain')}</button>
      </form>
      <div className="modal-actions"><button disabled={busy} onClick={() => saveBlob(draft.blob, `footage.${draft.blob.type.includes('mp4') ? 'mp4' : 'webm'}`)}>{t('downloadVideo')}</button><button disabled={busy} onClick={() => { if (draft.savedId) dropDraft(); else setLeaving(true); }}>{draft.savedId || draft.unconfirmed ? t('close') : t('discardVideo')}</button></div>
      {busy && <p className="training-status" role="status">{m(status)}</p>}{error && <p className="warning" role="alert">{m(error)}</p>}
    </Modal>}
    {showQR && <Modal title={qrTarget === 'tour' ? tourText(locale, 'share') : room ? t('shareReferences') : t('openApp')} onClose={() => setShowQR(false)}><p>{qrTarget === 'tour' ? tourText(locale, 'intro') : t('qrHint')}</p>{qrImage && <img className="qr-image" src={qrImage} alt={t('qrAlt')}/>}<input aria-label={qrTarget === 'tour' ? tourText(locale, 'share') : t('roomLink')} readOnly value={link} onFocus={event => event.currentTarget.select()}/><div className="qr-actions"><button disabled={!navigator.clipboard} onClick={() => { navigator.clipboard?.writeText(link).then(() => setLinkCopied(true)).catch(fail); }}>{t('copyLink')}</button><button disabled={!qrImage} onClick={() => { const a = document.createElement('a'); a.href = qrImage; a.download = BRAND_FILE + '-QR.png'; a.click(); }}>{t('downloadQR')}</button></div>{linkCopied && <p role="status">{m('Đã sao chép link.')}</p>}{error && <p className="warning" role="alert">{m(error)}</p>}</Modal>}
    {screen}
  </>;
}
