import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Map, Marker, Popup, type GeoJSONSource, type StyleSpecification, setWorkerCount, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useLocale } from '../i18n';
import { CompassSeal } from '../ui/Ornament';
import Icon from '../ui/Icon';
import type { Field } from './PinButton';
import type { Journey, Place, RoadRoute } from './types';
import { attachSiteModel, createSiteModelLayer, PALACE_CAMERA, SITE_MODELS } from './siteModels';
import { LANDMARKS, landmarkPlace } from './landmarks';
import { journeyPresentation } from './journeyPresentation';

setWorkerUrl(new URL(workerUrl, location.href).href);
setWorkerCount(1);
const vectorStyle = 'https://tiles.openfreemap.org/styles/positron';
/** The largest part of the map that the sheets leave free, as distances from its edges. Each sheet takes either its side or, if that is better, its top or bottom. */
function freeArea(map: HTMLElement) {
  const width = map.clientWidth, height = map.clientHeight;
  // Offsets, not the boxes on the screen: a sheet is still unfolding when the route arrives.
  const sheets = [...map.parentElement!.querySelectorAll<HTMLElement>('.map-search-sheet,.route-sheet')].filter(sheet => sheet.offsetWidth);
  const ways = [[false, false], [true, false], [false, true], [true, true]].map(across => {
    const free = { top: 45, bottom: 50, left: 25, right: 25 };
    sheets.forEach((sheet, i) => {
      const left = sheet.offsetLeft, right = left + sheet.offsetWidth;
      if (across[i] || sheet.offsetWidth > width * .6) {
        if (sheet.matches('.route-sheet')) free.bottom = Math.max(free.bottom, height - sheet.offsetTop + 26);
        else {
          // On an upright phone the perspective and zoom buttons sit just below the search.
          const controls = width < 760 && sheet.offsetWidth > width * .6 ? map.parentElement!.querySelector<HTMLElement>('.map-view-controls') : null;
          free.top = Math.max(free.top, sheet.offsetTop + sheet.offsetHeight + (controls ? controls.offsetHeight + 10 : 26));
        }
      }
      else if (left + right > width) free.right = Math.max(free.right, width - left + 26); else free.left = Math.max(free.left, right + 26);
    });
    return { ...free, room: Math.min(width - free.left - free.right, height - free.top - free.bottom) };
  });
  const best = ways[0].room >= 160 ? ways[0] : ways.reduce((a, b) => b.room > a.room ? b : a);
  // Pins and a short way between them always need some room.
  const tall = Math.min(1, Math.max(0, height - 60) / (best.top + best.bottom)), wide = Math.min(1, Math.max(0, width - 60) / (best.left + best.right));
  return { padding: { top: best.top * tall, bottom: best.bottom * tall, left: best.left * wide, right: best.right * wide }, cramped: best.room < 100 };
}
const motionDuration = (milliseconds: number) => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : milliseconds;
const rasterTiles = ['https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', 'https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png'];
const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> / <a href="https://www.hotosm.org/" target="_blank" rel="noreferrer">HOT</a> / <a href="https://www.openstreetmap.fr/" target="_blank" rel="noreferrer">OSM France</a>';
const routeLayers = (): StyleSpecification['layers'] => [
  { id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fffaf0', 'line-width': 9, 'line-offset': ['get', 'offset'] } },
  { id: 'route-rides', type: 'line', source: 'route', filter: ['!=', ['get', 'kind'], 'walk'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5, 'line-offset': ['get', 'offset'] } },
  { id: 'route-walking', type: 'line', source: 'route', filter: ['==', ['get', 'kind'], 'walk'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#6b715d', 'line-width': 3, 'line-dasharray': [1, 2] } },
];
const fallbackStyle = (): StyleSpecification => ({ version: 8, sources: { basemap: { type: 'raster', tiles: rasterTiles, tileSize: 256, maxzoom: 19, attribution } }, layers: [
  { id: 'paper', type: 'background', paint: { 'background-color': '#e5e3d4' } },
  { id: 'streets', type: 'raster', source: 'basemap', paint: { 'raster-fade-duration': 0 } },
] });
export interface MapHandle { unprojectScreen: (x: number, y: number) => { lat: number; lon: number } | null; center: () => { lat: number; lon: number } | null; focus: () => void }
type Props = { origin: Place | null; destination: Place | null; road: RoadRoute | null; journey: Journey | null; collapsed: boolean; expanded: boolean; pickField: Field | null; onPin: (lat: number, lon: number, field: Field) => void };

export default forwardRef<MapHandle, Props>(function MapCanvas(props, ref) {
  const { t, locale } = useLocale(), container = useRef<HTMLDivElement>(null), map = useRef<Map | null>(null);
  const current = useRef(props); current.current = props;
  const [epoch, setEpoch] = useState(0), [styleEpoch, setStyleEpoch] = useState(0), [loaded, setLoaded] = useState(false), [tilted, setTilted] = useState(true), [bearing, setBearing] = useState(PALACE_CAMERA.bearing);
  const [health, setHealth] = useState<'loading' | 'ready' | 'recovering' | 'failed' | 'unsupported'>('loading');
  const markers = useRef<Marker[]>([]), pins = useRef<Partial<Record<Field, { marker: Marker; lat: number; lon: number }>>>({}), cameraSignature = useRef(''), unframed = useRef(false), frame = useRef<(() => void) | null>(null), cramped = useRef(false), healthRef = useRef(health); healthRef.current = health;
  useImperativeHandle(ref, () => ({ unprojectScreen(x, y) {
    const bounds = container.current?.getBoundingClientRect(), instance = map.current;
    if (!bounds || !instance || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
    const point = instance.unproject([x - bounds.left, y - bounds.top]); return { lat: point.lat, lon: point.lng };
  }, center() { const point = map.current?.getCenter(); return point ? { lat: point.lat, lon: point.lng } : null; }, focus() { map.current?.getCanvas().focus({ preventScroll: true }); } }), []);
  useEffect(() => {
    let instance: Map, alive = true, fallback = false, retries = 0, retryScheduled = false, hadTileError = false, hasBaseContent = false, recoveryExhausted = false, initialFramed = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => { const timer = setTimeout(() => { timers.delete(timer); if (alive) fn(); }, ms); timers.add(timer); return timer; };
    setLoaded(false); setHealth('loading'); cameraSignature.current = '';
    try {
      instance = new Map({ container: container.current!, style: vectorStyle, ...PALACE_CAMERA, maxPitch: 60, maxZoom: 20, renderWorldCopies: false, attributionControl: { compact: true }, scrollZoom: false, canvasContextAttributes: { antialias: true }, transformRequest: url => ({ url, referrerPolicy: 'strict-origin-when-cross-origin' }) });
    } catch { setHealth('unsupported'); return; }
    map.current = instance; setTilted(true); frame.current = null;
    instance.on('movestart', event => { if (event.originalEvent) frame.current = null; });
    // Pins and camera controls must work even while an upstream tile request is stalled.
    instance.on('style.load', () => {
      if (!alive) return;
      if (!instance.getSource('route')) {
        instance.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        for (const layer of routeLayers()) instance.addLayer(layer);
      }
      for (const layer of instance.getStyle().layers) {
        // Foreign road shields have no data here and only log warnings.
        if (/shield/.test(layer.id)) { instance.removeLayer(layer.id); continue; }
        if (layer.type === 'background') instance.setPaintProperty(layer.id, 'background-color', '#e8e5d9');
        else if (layer.type === 'fill' && /water/.test(layer.id)) instance.setPaintProperty(layer.id, 'fill-color', '#bbcfc6');
      }
      attachSiteModel(instance, createSiteModelLayer(stats => {
        if (!alive || !container.current) return;
        const data = container.current.dataset;
        data.siteModels = stats.state; data.modelsLoaded = String(stats.loaded); data.modelsDrawn = String(stats.drawn); data.modelTriangles = String(stats.triangles);
      }));
      if (instance.getStyle().glyphs) {
        instance.addSource('hist-site-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        instance.addLayer({ id: 'hist-site-labels', type: 'symbol', source: 'hist-site-labels', minzoom: 14.8, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-max-width': 18 }, paint: { 'text-color': '#37433d', 'text-halo-color': '#f3efe3', 'text-halo-width': 2 } });
      }
      if (!initialFramed) {
        initialFramed = true;
        const element = container.current!, mobile = element.clientWidth <= 760;
        const sheet = element.parentElement?.querySelector<HTMLElement>('.map-search-sheet');
        const beside = mobile && !!sheet && sheet.offsetWidth < element.clientWidth * .6; // A phone on its side.
        const top = Math.min(element.clientHeight * .46, (sheet?.getBoundingClientRect().height || 280) + 24);
        const shortPhone = mobile && element.clientHeight < 720;
        instance.easeTo({ ...PALACE_CAMERA, zoom: shortPhone ? 17.1 : PALACE_CAMERA.zoom, offset: [beside ? (sheet.offsetLeft + sheet.offsetWidth) / 2 : mobile ? 0 : 180, mobile && !beside ? top / 2 - (shortPhone ? 20 : 0) : 0], duration: 0 });
      }
      setLoaded(true); setStyleEpoch(value => value + 1);
    });
    // A touch on a pin hides the sheet on pointerup. Its compatibility click can land on the canvas.
    let pressed: Field | null = null;
    const press = () => { pressed = current.current.pickField; };
    instance.getContainer().addEventListener('pointerdown', press, true);
    instance.on('click', event => {
      const field = pressed; pressed = null;
      if (field && field === current.current.pickField) current.current.onPin(event.lngLat.lat, event.lngLat.lng, field);
    });
    instance.on('pitchend', () => { if (alive) setTilted(instance.getPitch() > 5); });
    instance.on('rotateend', () => { if (alive) setBearing(instance.getBearing()); });
    const baseSource = () => fallback ? 'basemap' : 'openmaptiles';
    const switchToFallback = () => { fallback = true; hadTileError = false; hasBaseContent = false; setLoaded(false); instance.setStyle(fallbackStyle(), { diff: false }); }; // A diff leaves the buildings below the new tiles.
    let loadingTimer: ReturnType<typeof setTimeout> | undefined, stallTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTileWatch = () => { for (const timer of [loadingTimer, stallTimer]) if (timer) { clearTimeout(timer); timers.delete(timer); } loadingTimer = undefined; stallTimer = undefined; };
    instance.on('sourcedataloading', event => {
      if (!alive || event.sourceId !== baseSource() || stallTimer || recoveryExhausted) return;
      loadingTimer = later(() => { if (!instance.areTilesLoaded()) setHealth('loading'); }, 900);
      stallTimer = later(() => {
        clearTileWatch();
        if (!instance.areTilesLoaded()) { setHealth('recovering'); if (!fallback) switchToFallback(); else { recoveryExhausted = true; setHealth('failed'); } }
      }, 14000);
    });
    instance.on('sourcedata', event => { if (event.sourceId === baseSource() && event.sourceDataType === 'content') hasBaseContent = true; });
    instance.on('idle', () => { clearTileWatch(); if (alive && hasBaseContent && !hadTileError) setHealth('ready'); });
    instance.on('error', event => {
      if (!alive || ('sourceId' in event && event.sourceId === 'route')) return;
      if (recoveryExhausted) { setHealth('failed'); return; }
      hadTileError = true; setHealth('recovering');
      if (retryScheduled) return;
      retryScheduled = true;
      if (!fallback) {
        later(() => { retryScheduled = false; switchToFallback(); }, 1200);
      } else if (retries++ < 2) later(() => { retryScheduled = false; hadTileError = false; instance.refreshTiles(baseSource()); }, retries * 2500);
      else { recoveryExhausted = true; setHealth('failed'); }
    });
    const canvas = instance.getCanvas();
    const lost = (event: Event) => { event.preventDefault(); if (alive) setHealth('recovering'); later(() => setHealth(previous => previous === 'ready' ? previous : 'failed'), 6000); };
    const restored = () => { if (alive) { instance.resize(); instance.triggerRepaint(); setHealth('loading'); } };
    canvas.addEventListener('webglcontextlost', lost); canvas.addEventListener('webglcontextrestored', restored);
    let lastWidth = container.current!.clientWidth;
    const resize = () => {
      if (!alive) return;
      instance.resize(); instance.triggerRepaint();
      if (unframed.current && container.current!.clientWidth) { unframed.current = false; setStyleEpoch(value => value + 1); }
      const element = container.current!, sheet = element.parentElement?.querySelector('.map-search-sheet');
      if (element.clientWidth && element.clientWidth !== lastWidth) {
        lastWidth = element.clientWidth;
        frame.current?.();
      }
      if (sheet) element.parentElement!.style.setProperty('--map-controls-top', Math.max(12, sheet.getBoundingClientRect().bottom - element.getBoundingClientRect().top + 10) + 'px');
    };
    const observer = new ResizeObserver(resize); observer.observe(container.current!);
    const sheet = container.current!.parentElement?.querySelector('.map-search-sheet'); if (sheet) observer.observe(sheet);
    const visible = () => { if (document.visibilityState === 'visible') { resize(); if (healthRef.current !== 'ready' && instance.getSource(baseSource())) { hadTileError = false; instance.refreshTiles(baseSource()); } } };
    document.addEventListener('visibilitychange', visible); window.addEventListener('pageshow', resize);
    later(() => {
      if (healthRef.current === 'loading' && !fallback && !hasBaseContent) {
        setHealth('recovering'); switchToFallback();
      }
    }, 8000);
    later(() => { if (healthRef.current === 'loading' || healthRef.current === 'recovering') { recoveryExhausted = true; setHealth('failed'); } }, 18000);
    return () => {
      alive = false; timers.forEach(clearTimeout); observer.disconnect(); document.removeEventListener('visibilitychange', visible); window.removeEventListener('pageshow', resize);
      instance.getContainer().removeEventListener('pointerdown', press, true);
      canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', restored);
      for (const marker of [...markers.current, ...Object.values(pins.current).map(pin => pin.marker)]) marker.remove(); markers.current = []; pins.current = {}; instance.remove(); map.current = null;
    };
  }, [epoch]);
  useEffect(() => {
    const source = map.current?.getSource('hist-site-labels') as GeoJSONSource | undefined;
    if (!loaded || !source) return;
    source.setData({ type: 'FeatureCollection', features: SITE_MODELS.map(site => {
      const landmark = LANDMARKS.find(item => item.id === site.id)!, angle = site.frontBearing * Math.PI / 180;
      const front = site.dimensionsMeters[1] / 2;
      return { type: 'Feature', properties: { name: landmarkPlace(landmark, locale).name }, geometry: { type: 'Point', coordinates: [site.center[0] + Math.sin(angle) * front / (111319.49 * Math.cos(site.center[1] * Math.PI / 180)), site.center[1] + Math.cos(angle) * front / 111319.49] } };
    }) });
  }, [locale, loaded, styleEpoch]);
  useEffect(() => {
    const instance = map.current; if (!instance || !loaded || !instance.getSource('route')) return; // The backup style is on its way; it draws everything again.
    markers.current.forEach(marker => marker.remove()); markers.current = [];
    const bounds: [number, number][] = [];
    for (const [point, field, letter] of [[props.origin, 'origin', 'A'], [props.destination, 'destination', 'B']] as const) {
      let pin = pins.current[field];
      if (!point) { pin?.marker.remove(); delete pins.current[field]; continue; }
      // The same pin stays on the map: its address may arrive while the visitor is already dragging it again.
      if (!pin) {
        const element = document.createElement('button'); element.className = `map-pin ${field === 'destination' ? 'destination' : ''}`; element.textContent = letter;
        const marker = new Marker({ element, draggable: true, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat([point.lon, point.lat]).addTo(instance), made = pin = pins.current[field] = { marker, lat: point.lat, lon: point.lon };
        // Back to its place first. If the new one is accepted, it arrives as the new origin or destination.
        marker.on('dragend', () => { const p = marker.getLngLat(); marker.setLngLat([made.lon, made.lat]); current.current.onPin(p.lat, p.lng, field); });
      } else if (pin.lat !== point.lat || pin.lon !== point.lon) { pin.marker.setLngLat([point.lon, point.lat]); pin.lat = point.lat; pin.lon = point.lon; }
      const element = pin.marker.getElement(); element.title = point.address || point.name; element.setAttribute('aria-label', t(field === 'origin' ? 'originPin' : 'destinationPin') + ': ' + point.name);
      bounds.push([point.lon, point.lat]);
    }
    const look = props.journey ? journeyPresentation(props.journey) : null;
    const paths = props.road ? [{ kind: 'road', color: '#284e40', offset: 0, coordinates: props.road.coordinates }] : (props.journey?.legs || []).map(leg => { const style = look?.styles.get(leg); return { kind: leg.kind, color: style?.color || '#6b715d', offset: style ? (style.number - (look!.rides.length + 1) / 2) * 3 : 0, coordinates: leg.coordinates }; });
    const features = paths.map(path => {
      const coordinates = path.coordinates.map(([lat, lon]) => [lon, lat] as [number, number]); bounds.push(...coordinates);
      return { type: 'Feature' as const, properties: { kind: path.kind, color: path.color, offset: path.offset }, geometry: { type: 'LineString' as const, coordinates } };
    });
    (instance.getSource('route') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    const stopGroups = new globalThis.Map<string, { point: Place; actions: { color: string; number: number; title: string; line: string }[] }>();
    for (const leg of look?.rides || []) for (const [point, action] of [[leg.from, 'boardAt'], [leg.to, 'alightAt']] as const) {
      const style = look!.styles.get(leg)!, key = `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`, line = t(leg.kind === 'metro' ? 'metroLine' : 'busLine', { code: leg.line!.code });
      if (!stopGroups.has(key)) stopGroups.set(key, { point, actions: [] });
      stopGroups.get(key)!.actions.push({ ...style, title: t(action, { place: point.name }), line });
    }
    for (const { point, actions } of stopGroups.values()) {
      const element = document.createElement('button'); element.className = 'map-stop'; element.type = 'button';
      element.setAttribute('aria-label', actions.map(a => `${a.number} · ${a.line}: ${a.title}`).join('; ')); element.title = element.getAttribute('aria-label')!;
      const popup = document.createElement('div'); popup.className = 'stop-popup';
      for (const action of actions) {
        const dot = document.createElement('span'); dot.style.background = action.color; dot.textContent = String(action.number); element.append(dot);
        const row = document.createElement('div'), chip = document.createElement('b'), name = document.createElement('strong'); chip.style.color = action.color; chip.textContent = `${action.number} · ${action.line}`; name.textContent = action.title; row.append(chip, name);
        if (point.address) { const address = document.createElement('small'); address.textContent = point.address; row.append(address); } popup.append(row);
      }
      const detail = new Popup({ offset: 18, maxWidth: '280px', closeButton: true }).setDOMContent(popup);
      detail.on('open', () => {
        // The floating search/route sheets are siblings of the canvas. Place the
        // popup on that same plane so its stop name and close control stay usable.
        const popupElement = detail.getElement();
        if (popupElement) { instance.getContainer().parentElement?.append(popupElement); popupElement.style.zIndex = '9'; }
        const close = popupElement?.querySelector<HTMLButtonElement>('.maplibregl-popup-close-button');
        close?.setAttribute('aria-label', t('close')); close?.focus({ preventScroll: true });
      });
      markers.current.push(new Marker({ element }).setLngLat([point.lon, point.lat]).setPopup(detail).addTo(instance));
    }
    const signature = JSON.stringify([props.origin?.lat, props.origin?.lon, props.destination?.lat, props.destination?.lon, props.road?.meters, props.journey?.seconds, props.collapsed]);
    // While the page still turns, the map has no size to fit the route into.
    if (!bounds.length) { frame.current = null; cameraSignature.current = ''; }
    else if (!container.current!.clientWidth) unframed.current = true;
    else if (signature !== cameraSignature.current) {
      cameraSignature.current = signature;
      frame.current = () => {
        const { padding, cramped: tight } = freeArea(container.current!); cramped.current = tight && current.current.expanded;
        const offset: [number, number] = [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
        if (bounds.length === 1) instance.easeTo({ center: bounds[0], zoom: 16, offset, duration: 0 });
        else {
          const west = Math.min(...bounds.map(p => p[0])), east = Math.max(...bounds.map(p => p[0])), south = Math.min(...bounds.map(p => p[1])), north = Math.max(...bounds.map(p => p[1]));
          // Fit the available size, then offset in screen pixels. fitBounds alone shifts
          // the centre on the ground plane and loses the top pin on a tilted map.
          const x = (padding.left + padding.right) / 2, y = (padding.top + padding.bottom) / 2;
          const camera = instance.cameraForBounds([[west, south], [east, north]], { padding: { top: y, bottom: y, left: x, right: x }, maxZoom: 17, bearing: instance.getBearing() });
          if (camera) instance.easeTo({ ...camera, offset, duration: motionDuration(550) });
        }
      };
      frame.current();
    }
  }, [props.origin, props.destination, props.road, props.journey, props.collapsed, loaded, styleEpoch, locale]);
  // Steps that were open left no room for the route. Once they are closed it is fitted again; otherwise the visitor's own view stays.
  useEffect(() => { if (!props.expanded && cramped.current && map.current?.getSource('route')) frame.current?.(); }, [props.expanded]);
  function retry() { setEpoch(value => value + 1); }
  return <>
    <div className="map-canvas" ref={container} role="region" aria-label={t('cityMap')} data-map-health={health}/>
    <div className="map-view-controls" onClickCapture={() => { frame.current = null; }}>
      <button className="map-perspective" disabled={!loaded} onClick={() => map.current?.easeTo({ pitch: tilted ? 0 : PALACE_CAMERA.pitch, duration: motionDuration(650) })} aria-label={t(tilted ? 'flatMap' : 'tiltedMap')}>{tilted ? '2D' : '3D'}</button>
      <button className="map-north" disabled={!loaded} aria-label={t('resetNorth')} onClick={() => map.current?.easeTo({ bearing: 0, duration: motionDuration(550) })}><span style={{transform:`rotate(${-bearing}deg)`}}><CompassSeal/></span></button>
      <button disabled={!loaded} aria-label={t('zoomIn')} onClick={() => map.current?.zoomIn({ duration: motionDuration(300) })}><Icon name="plus" size={20}/></button>
      <button disabled={!loaded} aria-label={t('zoomOut')} onClick={() => map.current?.zoomOut({ duration: motionDuration(300) })}><Icon name="minus" size={20}/></button>
    </div>
    {health !== 'ready' && <div className={`map-load-status ${health}`} role="status"><span>{t(health === 'unsupported' ? 'mapUnsupported' : health === 'failed' ? 'mapTilesFailed' : health === 'recovering' ? 'mapRecovering' : 'mapTilesLoading')}</span>{(health === 'failed' || health === 'unsupported') && <button onClick={retry}>{t('retry')}</button>}</div>}
  </>;
});
