import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch } from 'react';
import { useLocale } from '../i18n';
import Icon from '../ui/Icon';
import Modal from '../ui/Modal';
import { REVIEWED_AT, TOUR_SITES, type GuideLanguage, type TourSite } from './content';
import { tourText } from './copy';
import { nextStop, type TourAction, type TourState } from './state';
import ReadAloud from './ReadAloud';
import { WALK_END } from '../route';
import type { PaperBook, Pose } from '../book/stage';

const ENDS = TOUR_SITES.length + 1; // cover, one spread per stop, last page
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const spreadOf = (stop: string | null) => stop === WALK_END ? ENDS : stop ? TOUR_SITES.findIndex(site => site.id === stop) + 1 : 0;
const stopOf = (index: number) => index === 0 ? null : index === ENDS ? WALK_END : TOUR_SITES[index - 1].id;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const CREASE = .62;

type Props = { state: TourState; dispatch: Dispatch<TourAction>; persisted: boolean; active: boolean; stop: string | null; scrolled: boolean; onStop: (stop: string | null) => void; onMap: (site: TourSite | null) => void; onCamera: () => void; onShare: () => void };
export default function Book({ state, dispatch, persisted, active, stop, scrolled, onStop, onMap, onCamera, onShare }: Props) {
  const { t, locale } = useLocale(), text = (key: Parameters<typeof tourText>[1]) => tourText(locale, key);
  const root = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), book = useRef<PaperBook | null>(null);
  const turns = useRef<(HTMLDivElement | null)[]>([]), leaflets = useRef<(HTMLElement | null)[]>([]), faces = useRef<(HTMLElement | null)[]>([]), tags = useRef<(HTMLButtonElement | null)[]>([]);
  const [spread, setSpread] = useState(() => spreadOf(stop)), [drawn, setDrawn] = useState<'waiting' | 'live' | 'still'>('waiting'), [restart, setRestart] = useState(false), [online, setOnline] = useState(navigator.onLine);
  const spreadNow = useRef(spread), activeNow = useRef(active), saved = useRef<number | null>(null), pointer = useRef({ lean: 0, look: 0 }), arriving = useRef<number | null>(null), place = useRef({ size: '', index: 0, part: 0, from: 0, line: null as number | null, offset: 0 }), heading = useRef<{ index: number; top: number } | null>(null); activeNow.current = active;
  const complete = state.phase === 'complete', begun = state.phase !== 'overview' || state.completed.length > 0;
  useEffect(() => { const update = () => setOnline(navigator.onLine); addEventListener('online', update); addEventListener('offline', update); return () => { removeEventListener('online', update); removeEventListener('offline', update); }; }, []);

  // The pages pass like sheets: each face moves with the drawing on it.
  const lay = useCallback(({ progress, creases }: Pick<Pose, 'progress' | 'creases'>) => faces.current.forEach((face, i) => {
    if (!face) return;
    const away = i - progress, seen = Math.abs(away) < .999; face.style.visibility = seen ? 'visible' : 'hidden'; if (!seen) return;
    face.style.top = away * 100 + '%'; face.style.setProperty('--crease', String(creases[i])); face.style.setProperty('--lift', String(creases[i] - CREASE));
  }), []);
  const topOf = (index: number) => { const turn = index > 0 ? turns.current[index - 1] : null; return turn ? turn.offsetTop + turn.offsetHeight + 2 : 0; };
  const sizeOf = () => stage.current!.offsetWidth + 'x' + stage.current!.offsetHeight; // Of the layout: zooming in with two fingers does not count.
  const turnTo = useCallback((index: number, jump = false) => {
    const top = topOf(index), smooth = !jump && !calm(); arriving.current = jump ? null : index; heading.current = smooth ? { index, top } : null;
    if (jump) place.current = { size: sizeOf(), index, part: 0, from: Math.max(0, top - 2), line: null, offset: Math.min(top, 2) };
    scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
  }, []);
  // Scrolling moves the pages and opens what comes into view. Nothing that has opened folds back.
  const measure = useCallback(() => {
    if (!activeNow.current || !root.current) return;
    const starts = [0, ...turns.current.map(turn => turn ? turn.offsetTop + turn.offsetHeight : 0)], end = root.current.offsetHeight;
    const was = place.current, size = sizeOf(), from = starts[was.index], middle = stage.current!.offsetHeight / 2, going = heading.current;
    if (going) {
      // A turn on its way: late fonts and pictures may have moved the page it goes to.
      if (Math.abs(scrollY - going.top) < 3) heading.current = null;
      else if (topOf(going.index) !== going.top) { const focus = arriving.current; turnTo(going.index, size !== was.size); arriving.current = focus; }
    } else if (was.size && size !== was.size) {
      // Turning the phone or resizing changes every length: keep the reader at the same line, or at the same part of the same page.
      const sheet = was.line === null ? null : leaflets.current[was.index - 1];
      scrollTo({ top: sheet ? sheet.offsetTop + was.line! * sheet.offsetHeight - middle : from + was.part * ((starts[was.index + 1] ?? end) - from), behavior: 'instant' });
    } else if (from !== was.from) scrollTo({ top: from + was.offset, behavior: 'instant' }); // The pages above grew when their fonts arrived.
    const y = scrollY, view = innerHeight; let progress = 0; saved.current = y;
    const at = starts.filter(start => y >= start).length - 1, read = at > 0 && at < ENDS ? leaflets.current[at - 1] : null, line = read ? (y + middle - read.offsetTop) / read.offsetHeight : -1;
    place.current = { size, index: at, part: (y - starts[at]) / Math.max(1, (starts[at + 1] ?? end) - starts[at]), from: starts[at], line: line >= 0 && line <= 1 ? line : null, offset: y - starts[at] };
    for (const turn of turns.current) if (turn) progress += clamp((y - turn.offsetTop) / turn.offsetHeight);
    const nearest = Math.round(progress), narrow = innerWidth < 760;
    const creases = starts.map((_, i) => {
      const sheet = i > 0 && i < ENDS ? leaflets.current[i - 1] : null; if (!sheet) return CREASE;
      unfold(sheet); return mix(CREASE, narrow ? .3 : .4, clamp((y - starts[i] - 4) / (view * .45)));
    });
    if (book.current) book.current.set({ progress, creases, rides: starts.map(start => (y - start) / view), ...pointer.current }); else lay({ progress, creases });
    if (nearest !== spreadNow.current) { spreadNow.current = nearest; setSpread(nearest); onStop(stopOf(nearest)); }
  }, [onStop, lay]);

  // Somebody who opens the map or the camera first does not pay for drawing the book behind it.
  const [wanted, setWanted] = useState(active); useEffect(() => { if (active) setWanted(true); }, [active]);
  useEffect(() => {
    if (!wanted) return;
    let dead = false, instance: PaperBook | null = null; const host = canvas.current!;
    if (!host) return;
    const fallback = () => {
      instance?.dispose(); instance = null;
      if (!dead) { book.current = null; setDrawn('still'); measure(); }
    };
    void import('../book/stage').then(async ({ PaperBook }) => {
      if (dead) return;
      instance = new PaperBook(host, calm());
      instance.onReady = () => { if (!dead) setDrawn('live'); };
      instance.onFailure = fallback;
      instance.onFrame = pose => { lay(pose); if (pose.progress < .02) placeTags(instance!, tags.current); };
      book.current = instance; measure(); await instance.start();
    }).catch(fallback);
    const lost = (event: Event) => { event.preventDefault(); if (!dead) setDrawn('still'); };
    const found = () => { if (!dead && instance) setDrawn('live'); };
    host.addEventListener('webglcontextlost', lost); host.addEventListener('webglcontextrestored', found);
    return () => { dead = true; host.removeEventListener('webglcontextlost', lost); host.removeEventListener('webglcontextrestored', found); instance?.dispose(); book.current = null; };
  }, [wanted]);
  useEffect(() => {
    const resize = () => { book.current?.resize(); measure(); };
    const move = (event: PointerEvent) => { if (event.pointerType !== 'mouse' || calm()) return; pointer.current = { look: event.clientX / innerWidth * 2 - 1, lean: clamp(event.clientY / innerHeight) }; if (activeNow.current) book.current?.set(pointer.current); };
    const hidden = () => book.current?.show(activeNow.current && !document.hidden);
    const rest = () => { heading.current = null; }, takeOver = ['scrollend', 'wheel', 'touchstart', 'keydown'] as const; // The turn has ended, or the reader scrolls on their own.
    for (const name of takeOver) addEventListener(name, rest, { passive: true });
    addEventListener('scroll', measure, { passive: true }); addEventListener('resize', resize); addEventListener('pointermove', move, { passive: true }); document.addEventListener('visibilitychange', hidden);
    const observer = new ResizeObserver(measure); observer.observe(root.current!);
    return () => { for (const name of takeOver) removeEventListener(name, rest); removeEventListener('scroll', measure); removeEventListener('resize', resize); removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', hidden); observer.disconnect(); };
  }, [measure]);

  // Leaving the walk hides it; coming back restores the exact place unless a stop was asked for.
  useLayoutEffect(() => {
    if (!active) { book.current?.show(false); return; }
    const wanted = spreadOf(stop), left = saved.current;
    heading.current = null;
    if (left === null || wanted !== spreadNow.current) turnTo(wanted, true); else if (place.current.size === sizeOf()) scrollTo({ top: left, behavior: 'instant' });
    book.current?.resize(); book.current?.show(true); measure();
  }, [active]);
  useEffect(() => { if (!active) setRestart(false); }, [active]);
  useEffect(() => { if (active && !scrolled && spreadOf(stop) !== spreadNow.current) turnTo(spreadOf(stop)); }, [stop, scrolled]);
  // A button that turned pages leaves the keyboard on the page it opened.
  useEffect(() => {
    if (arriving.current !== spread) return; arriving.current = null;
    (spread === 0 ? root.current!.querySelector<HTMLElement>('.cover-foot .primary') : spread === ENDS ? root.current!.querySelector<HTMLElement>('.last-face h2') : leaflets.current[spread - 1])?.focus({ preventScroll: true });
  }, [spread]);

  useEffect(() => {
    if (active && spread === 0) dispatch({ type: 'pause' });
  }, [active, spread, dispatch]);
  function selectStop(site: TourSite, index: number) {
    // A preview before starting is not progress. During a walk, remember
    // the stop explicitly chosen, not intermediate pages crossed by scrolling.
    if (begun && !complete) dispatch({ type: 'open', siteId: site.id });
    turnTo(index + 1);
  }
  function begin() {
    const next = complete ? TOUR_SITES[0].id : state.current; dispatch({ type: 'open', siteId: next }); turnTo(spreadOf(next));
  }
  function finish(site: TourSite) {
    dispatch({ type: 'open', siteId: site.id }); dispatch({ type: 'completeStop' });
    const next = nextStop(site.id, state.completed);
    turnTo(next ? spreadOf(next.id) : ENDS);
  }
  const names = useMemo(() => TOUR_SITES.map(site => site[state.language].name), [state.language]);
  const face = (index: number) => ({ ref: (node: HTMLElement | null) => { faces.current[index] = node; }, inert: spread !== index });
  const still = (index: number) => drawn === 'still' && <picture><source media="not all and (min-aspect-ratio: 41/50)" srcSet={`/book/n${index}.webp`}/><img className="still" src={`/book/${index}.webp`} alt=""/></picture>;
  return <div className="book" ref={root} data-drawn={drawn}>
    <div className="stage" ref={stage}>
      <header className="face cover" {...face(0)}>{still(0)}
        <h1><span>{t('titleLead')}</span> <span>{t('city')}</span></h1>
        <ol className="tags">{TOUR_SITES.map((site, i) => <li key={site.id}><button ref={node => { tags.current[i] = node; }} onClick={() => selectStop(site, i)}><b>{state.completed.includes(site.id) ? <Icon name="check" size={16}/> : i + 1}</b><span lang={state.language}>{names[i]}</span></button></li>)}</ol>
        <div className="cover-foot"><p>{text('pitch')}</p><button className="primary" onClick={begin}>{text(begun && !complete ? 'resume' : 'start')}</button><span className="walk-length">{text('length')}</span></div>
      </header>
      {TOUR_SITES.map((site, i) => <div className={`face stop-face stop-${site.id}`} key={site.id} {...face(i + 1)}>{still(i + 1)}<h2 id={'stop-' + site.id} lang={state.language}>{names[i]}</h2></div>)}
      <div className="face last-face" {...face(ENDS)}>{still(ENDS)}
        <h2 tabIndex={-1}>{complete ? text('summary') : text('left')}</h2>
        <ul className="stop-list">{TOUR_SITES.map((site, i) => { const done = state.completed.includes(site.id); return <li key={site.id}><button aria-label={`${names[i]}. ${text(done ? 'completed' : 'remaining')}`} onClick={() => selectStop(site, i)}><b>{done ? <Icon name="check" size={16}/> : i + 1}</b><span lang={state.language}>{names[i]}</span></button></li>; })}</ul>
        <div className="last-foot">
          <div className="last-actions"><button className="primary" onClick={() => onMap(null)}><Icon name="map" size={20}/><span>{text('openMap')}</span></button><button onClick={onShare}><Icon name="qr" size={20}/><span>{text('share')}</span></button>{state.completed.length > 0 && <button onClick={() => setRestart(true)}><span>{text('restart')}</span></button>}</div>
          <p role="status">{text(persisted ? 'saved' : 'notSaved')}</p>
        </div>
      </div>
      <canvas ref={canvas} aria-hidden="true"/>
      {!online && <p className="offline-note" role="status">{text('offline')}</p>}
    </div>
    <div className="flow">
      {TOUR_SITES.map((site, i) => <div key={site.id}>
        <div className="turn" ref={node => { turns.current[i] = node; }}/>
        <div className="stop-flow"><Leaflet site={site} index={i} state={state} dispatch={dispatch} active={active && spread === i + 1} bind={node => { leaflets.current[i] = node; }} onMap={onMap} onCamera={onCamera} onDone={() => finish(site)}/></div>
      </div>)}
      <div className="turn" ref={node => { turns.current[TOUR_SITES.length] = node; }}/><div className="last-flow"/>
    </div>
    {restart && <Modal title={text('restart')} onClose={() => setRestart(false)}><p>{text('confirm')}</p><button className="primary wide" onClick={() => { dispatch({ type: 'restart' }); setRestart(false); turnTo(0); }}>{text('restart')}</button></Modal>}
  </div>;
}
function Leaflet({ site, index, state, dispatch, active, bind, onMap, onCamera, onDone }: { site: TourSite; index: number; state: TourState; dispatch: Dispatch<TourAction>; active: boolean; bind: (node: HTMLElement | null) => void; onMap: (site: TourSite) => void; onCamera: () => void; onDone: () => void }) {
  const { locale } = useLocale(), text = (key: Parameters<typeof tourText>[1]) => tourText(locale, key), copy = site[state.language], lang = state.language, done = state.completed.includes(site.id);
  return <article className="leaflet" ref={bind} tabIndex={-1} aria-labelledby={'stop-' + site.id} data-site={site.id} style={{ '--n': index } as CSSProperties}>
    <figure className="pleat photo"><img src={site.image} alt={copy.name} width="960" height="640" loading="lazy" decoding="async"/><figcaption>{text('credit')}, {site.photo.year}. {site.photo.author}, <a href={site.photo.licenseUrl} target="_blank" rel="noreferrer">{site.photo.license}</a>, <a href={site.photo.url} target="_blank" rel="noreferrer">Wikimedia Commons</a>.</figcaption></figure>
    <section className="pleat look"><h3>{text('look')}</h3><p lang={lang}>{copy.look}</p>
      <div className="look-actions"><button onClick={() => onMap(site)}><Icon name="walk" size={20}/><span>{text('directions')}</span></button><button onClick={onCamera}><Icon name="camera" size={20}/><span>{text('scan')}</span></button></div></section>
    <section className="pleat story"><h3 lang={lang}>{copy.subtitle}</h3>
      <div lang={lang}>{copy.paragraphs.map((paragraph, i) => <p key={i}>{paragraph} <a className="citation" href={site.sources[Math.min(i, site.sources.length - 1)].url} target="_blank" rel="noreferrer" aria-label={`${text('sources')} ${i + 1}`}>[{i + 1}]</a></p>)}</div>
      <ReadAloud text={copy.paragraphs.join(' ')} language={lang} active={active}/></section>
    <section className="pleat notes">
      <div className="guide-language"><label htmlFor={'guide-language-' + site.id}>{text('guideLanguage')}</label><select id={'guide-language-' + site.id} value={lang} onChange={event => dispatch({ type: 'language', language: event.target.value as GuideLanguage })}><option value="en">English</option><option value="vi">Tiếng Việt</option></select></div>
      <p lang={lang}>{copy.access}</p>
      <details><summary>{text('sources')}</summary><ul>{site.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>)}</ul><p>{text('reviewed')}: <time dateTime={REVIEWED_AT}>{REVIEWED_AT}</time></p></details>
      <button className="primary done" onClick={onDone}>{done && <Icon name="check" size={20}/>}<span>{text('done')}</span></button></section>
  </article>;
}
/** Zigzag a strip of pleats open as it arrives, like a folded map. Each pleat keeps its widest opening. */
const opened = new WeakMap<HTMLElement, number>();
const widest = (element: HTMLElement, open: number) => { const most = Math.max(open, opened.get(element) || 0); opened.set(element, most); return most; };
function unfold(sheet: HTMLElement) {
  const pleats = [...sheet.children] as HTMLElement[], { top, height } = sheet.getBoundingClientRect(), view = innerHeight;
  const flat = (pleat: HTMLElement) => { pleat.style.transform = ''; pleat.style.setProperty('--shade', '0'); };
  const open = widest(sheet, clamp((view - top) / Math.min(view * .62, height * .8)));
  if (calm()) { pleats.forEach(flat); return; }
  if (innerWidth < 760) {
    // One pleat below the other: each opens from its own crease as it arrives.
    pleats.forEach((pleat, i) => { const shut = 1 - widest(pleat, clamp((view - top - pleat.offsetTop) / (view * .34))); if (!shut) { flat(pleat); return; } pleat.style.transformOrigin = '50% 0'; pleat.style.transform = `rotateX(${(i % 2 ? 1 : -1) * shut * 42}deg)`; pleat.style.setProperty('--shade', String(shut * .3)); });
    return;
  }
  if (open >= .999) { pleats.forEach(flat); return; }
  const eased = 1 - Math.pow(1 - open, 2.2), angle = (1 - eased) * 1.16;
  let x = 0, z = 0;
  pleats.forEach((pleat, i) => {
    const way = i % 2 ? 1 : -1; pleat.style.setProperty('--shade', String((i % 2 ? .34 : .1) * (1 - eased)));
    pleat.style.transformOrigin = '0 50%'; pleat.style.transform = `translate3d(${x - pleat.offsetLeft}px,0,${z}px) rotateY(${way * angle}rad)`;
    x += pleat.offsetWidth * Math.cos(angle); z -= way * pleat.offsetWidth * Math.sin(angle);
  });
}
const TAG_AT = [[-5.35, 5.35], [.1, 5.35], [5.6, 5.35]];
function placeTags(book: PaperBook, tags: (HTMLElement | null)[]) {
  if (innerWidth < 760 || innerHeight <= 520) { tags.forEach(tag => { if (tag) tag.style.left = ''; }); return; }
  tags.forEach((tag, i) => { if (tag) tag.style.left = book.project(TAG_AT[i][0], 0, TAG_AT[i][1]).x + 'px'; });
}
