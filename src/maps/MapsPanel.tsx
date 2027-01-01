import { useEffect, useRef, useState } from 'react';
import { rpc } from '../client';
import Icon from '../ui/Icon';
import { distance } from './geo';
import MapCanvas, { type MapHandle } from './MapCanvas';
import { verifyJourney } from './verifyJourney';
import TransitSteps from './TransitSteps';
import TransferGuide, { lineStyle } from './TransferGuide';
import { journeyPresentation } from './journeyPresentation';
import type { Journey, Place, RoadRoute, TransitSearchOptions, TravelMode } from './types';
import { useLocale } from '../i18n';
import DestinationInput from './DestinationInput';
import PinButton, { type Field } from './PinButton';
import { maneuverText } from './maneuvers';
import { LANDMARKS, landmarkPlace } from './landmarks';
export type TourRouteRequest = { id: number; origin: Place | null; destination: Place };
const modes = [{ id: 'walk', text: 'walk', icon: 'walk' }, { id: 'motorbike', text: 'motorbike', icon: 'bike' }, { id: 'transit', text: 'publicTransport', icon: 'transit' }] as const;
const metersText = (meters: number) => meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
const inside = (point: Place) => point.lat >= 10.25 && point.lat <= 11.4 && point.lon >= 106.15 && point.lon <= 107.4;
export default function MapsPanel({ tourRequest }: { tourRequest?: TourRouteRequest | null } = {}) {
  const {t,m,locale}=useLocale();
  const locationName = useRef(t('myLocation'));
  locationName.current = t('myLocation');
  const [pickField,setPickField]=useState<Field|null>(null),[pickByKey,setPickByKey]=useState(false),[drag,setDrag]=useState<{x:number;y:number;field:Field}|null>(null);
  const [origin, setOrigin] = useState<Place | null>(null), [destination, setDestination] = useState<Place | null>(null);
  const [originText, setOriginText] = useState(''), [destinationText, setDestinationText] = useState('');
  const [mode, setMode] = useState<TravelMode>('walk'), [busy, setBusy] = useState(false), [progress, setProgress] = useState('');
  const [error, setError] = useState(''), [results, setResults] = useState<Place[]>([]), [searchingFor, setSearchingFor] = useState<'origin' | 'destination'>('origin');
  const [road, setRoad] = useState<RoadRoute | null>(null), [journey, setJourney] = useState<Journey | null>(null), [collapsed, setCollapsed] = useState(false), [expanded, setExpanded] = useState(false);
  const map = useRef<MapHandle | null>(null), pinSequence = useRef(0);
  const points = useRef({ origin, destination }); points.current = { origin, destination };
  const worker = useRef<Worker | null>(null), sequence = useRef(0), generation = useRef(0), mounted = useRef(true);
  const pending = useRef(new Map<number, { resolve: (journey: Journey | null) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>());
  // Controls are switched off while a search runs, which drops the keyboard focus. It goes on at the result, or where it was if there is none.
  const panel = useRef<HTMLElement>(null), lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy || !lastFocus.current || document.activeElement !== document.body) return;
    const found = panel.current?.querySelector<HTMLElement>('.place-results') || panel.current?.querySelector<HTMLElement>('.route-sheet');
    (found || lastFocus.current).focus({ preventScroll: true });
  }, [busy]);
  // While a point is picked the search sheet is hidden. The keyboard moves to the map and afterwards back to the pin.
  const picking = useRef<Field | null>(null);
  useEffect(() => {
    if (!pickField) { const field = picking.current; picking.current = null; if (field) panel.current?.querySelector<HTMLElement>('.pin-handle.' + field)?.focus({ preventScroll: true }); return; }
    picking.current = pickField; if (pickByKey) map.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.repeat && event.key === 'Enter') return; // Still the press that started picking.
      if (event.key === 'Escape') setPickField(null);
      const point = event.key === 'Enter' && (event.target as HTMLElement).tagName === 'CANVAS' && map.current?.center(); if (point) { event.preventDefault(); pinAt(point.lat, point.lon, pickField); } // Otherwise the same key presses the pin button, which has the focus next.
    };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  }, [pickField]);
  function displayPlace(point:Place):Place {
    const preset=LANDMARKS.find(item=>item.id===point.id);
    const pinned = point.id.startsWith('pin:') ? Object.values(points.current).find(value => value?.id === point.id) : null;
    return preset ? { ...point, name: landmarkPlace(preset, locale).name } : pinned || (point.id==='current'?{...point,name:t('myLocation')}:point);
  }
  useEffect(()=>{
    if(origin){const next=displayPlace(origin);if(next.name!==origin.name){setOrigin(next);if(originText===origin.name)setOriginText(next.name);}}
    if(destination){const next=displayPlace(destination);if(next.name!==destination.name){setDestination(next);if(destinationText===destination.name)setDestinationText(next.name);}}
  },[locale]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; worker.current?.terminate(); pending.current.forEach(item => { clearTimeout(item.timer); item.reject(new Error('Đã đóng bản đồ.')); }); pending.current.clear(); };
  }, []);
  useEffect(() => {
    if (!tourRequest) return;
    invalidate(); setMode('walk'); setCollapsed(false);
    points.current = { origin: tourRequest.origin, destination: tourRequest.destination };
    setPickField(null); setOrigin(tourRequest.origin); setDestination(tourRequest.destination);
    setOriginText(tourRequest.origin?.name || ''); setDestinationText(tourRequest.destination.name);

    if (tourRequest.origin) void plan('walk', { origin: tourRequest.origin, destination: tourRequest.destination });
  }, [tourRequest?.id]);
  function pinAt(lat: number, lon: number, field: Field) {
    const coordinate = lat.toFixed(6) + ', ' + lon.toFixed(6);
    const point: Place = { id: `pin:${field}:${++pinSequence.current}`, name: coordinate, address: coordinate, lat, lon, addressStatus: 'pending' };
    if (!inside(point)) { setError('Bản đồ thử nghiệm hiện hỗ trợ khu vực TP.HCM.'); return; }
    choose(point, field); setPickField(null); setCollapsed(false);
    void rpc<{ address: string | null }>('maps.reverse', { point: { lat, lon } }).then(result => finish(result.address)).catch(() => finish(null));
    function finish(address: string | null) {
      if (!mounted.current) return;
      for (const activeField of ['origin', 'destination'] as const) {
        if (points.current[activeField]?.id !== point.id) continue;
        const next: Place = { ...point, name: address || coordinate, address: address || coordinate, addressStatus: address ? 'resolved' : 'unavailable' };
        points.current[activeField] = next;
        if (activeField === 'origin') { setOrigin(next); setOriginText(next.name); } else { setDestination(next); setDestinationText(next.name); }
      }
    }
  }
  function dropPin(x: number, y: number, field: Field) {
    const point = map.current?.unprojectScreen(x, y); if (point) pinAt(point.lat, point.lon, field);
  }
  // Whatever is still running belongs to the old points, so it no longer holds the controls either.
  function invalidate() { generation.current++; setBusy(false); setRoad(null); setJourney(null); setResults([]); setError(''); }
  async function search(field: 'origin' | 'destination') {
    setResults([]);
    const query = (field === 'origin' ? originText : destinationText).trim(); if (query.length < 2) { setError('Nhập tên địa điểm hoặc địa chỉ để tìm.'); return; }
    const coordinate = query.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (coordinate) {
      const place = { id: 'coordinate:' + query, name: query, lat: +coordinate[1], lon: +coordinate[2] };
      if (!inside(place)) { setError('Bản đồ thử nghiệm hiện hỗ trợ khu vực TP.HCM.'); return; }
      choose(place, field); return;
    }
    setBusy(true); setError(''); setProgress('Đang tìm địa điểm…'); const current = generation.current;
    try { const result = await rpc<{ places: Place[] }>('maps.search', { query }); if (!mounted.current || current !== generation.current) return; setSearchingFor(field); setResults(result.places); if (!result.places.length) setError('Chưa tìm thấy. Thêm tên đường, quận hoặc nhập tọa độ.'); }
    catch (error) { if (mounted.current && current === generation.current) setError((error as Error).message); }
    finally { if (mounted.current && current === generation.current) setBusy(false); }
  }
  function choose(place: Place, field = searchingFor) {
    points.current[field] = place;
    invalidate(); if (field === 'origin') { setOrigin(place); setOriginText(place.name); } else { setDestination(place); setDestinationText(place.name); }
  }
  function locate() {
    if (!navigator.geolocation) { setError('Thiết bị chưa hỗ trợ vị trí. Hãy nhập điểm đi.'); return; }
    setBusy(true); setProgress('Đang lấy vị trí…'); setError(''); const current = generation.current;
    navigator.geolocation.getCurrentPosition(position => {
      if (!mounted.current || current !== generation.current) return;
      const point = { id: 'current', name: locationName.current, lat: position.coords.latitude, lon: position.coords.longitude };
      if (inside(point)) choose(point, 'origin'); else setError('Vị trí hiện tại ngoài khu vực TP.HCM. Bạn có thể nhập điểm đi.');
      setBusy(false);
    }, () => { if (mounted.current && current === generation.current) { setError('Chưa lấy được vị trí. Cấp quyền hoặc nhập điểm đi.'); setBusy(false); } }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  }
  function resetPlanner(message: string) {
    worker.current?.terminate(); worker.current = null;
    pending.current.forEach(item => { clearTimeout(item.timer); item.reject(new Error(message)); });
    pending.current.clear();
  }
  function transitPlan(from: Place, to: Place, options: TransitSearchOptions) {
    if (!worker.current) {
      worker.current = new Worker(new URL('./transit.worker.ts', import.meta.url), { type: 'module' });
      worker.current.onmessage = ({ data }) => { const request = pending.current.get(data.id); if (!request) return; clearTimeout(request.timer); pending.current.delete(data.id); data.error ? request.reject(new Error(data.error)) : request.resolve(data.journey); };
      // A worker that could not start never answers, so the next search gets a new one.
      worker.current.onerror = () => resetPlanner('Không mở được bộ tìm tuyến. Hãy tải lại trang.');
    }
    const id = ++sequence.current;
    return new Promise<Journey | null>((resolve, reject) => {
      // A stalled network download is shared by every request in this worker.
      const timer = setTimeout(() => resetPlanner('Tìm tuyến quá lâu. Vui lòng thử lại.'), 20000);
      pending.current.set(id, { resolve, reject, timer });
      worker.current!.postMessage({ id, origin: from, destination: to, options });
    });
  }
  async function plan(nextMode = mode, endpoints?: { origin: Place; destination: Place }) {
    const from = endpoints?.origin || origin, to = endpoints?.destination || destination;
    if (!from) { await search('origin'); return; } if (!to) { await search('destination'); return; }
    if (distance(from, to) < 20) { setError('Hai điểm quá gần nhau. Hãy chọn lại nơi đến.'); return; }
    setBusy(true); setError(''); setRoad(null); setJourney(null); setExpanded(false); const current = ++generation.current;
    try {
      if (nextMode !== 'transit') {
        setProgress('Đang tìm đường ngắn nhất…'); const data = await rpc<{ route: RoadRoute }>('maps.route', { origin: from, destination: to, mode: nextMode });
        if (current === generation.current && mounted.current) setRoad(data.route);
      } else {
        const active = () => { if (!mounted.current || current !== generation.current) throw new Error('Đã đóng bản đồ.'); };
        const result = await verifyJourney(async options => {
          active(); setProgress('Đang tìm tuyến và trạm chuyển…'); return transitPlan(from, to, options);
        }, async (from, to) => {
          active(); return (await rpc<{ route: RoadRoute }>('maps.route', { origin: from, destination: to, mode: 'walk' })).route;
        }, from, to, (i, count) => { active(); setProgress(`Đang kiểm tra đường đi bộ ${i}/${count}…`); });
        if (current === generation.current && mounted.current) { setJourney(result); setExpanded(true); }
      }
      if (mounted.current && current === generation.current) { setCollapsed(true); setError(''); }
    } catch (error) { if (mounted.current && current === generation.current) setError((error as Error).message); }
    finally { if (mounted.current && current === generation.current) setBusy(false); }
  }
  const hasRoute = !!road || !!journey;
  const transitLook = journey ? journeyPresentation(journey) : null;
  const pinProps=(field:Field)=>({field,disabled:busy,active:pickField===field,onPick:(byKey:boolean)=>{setPickByKey(byKey);setPickField(pickField===field?null:field);setResults([]);setError('');},onDrag:setDrag,onDrop:(x:number,y:number)=>dropPin(x,y,field)});
  return <section ref={panel} onFocus={event => { lastFocus.current = event.target; }} className={`maps-panel ${pickField?'is-picking':''} ${drag?'is-dragging':''}`} aria-label={t('mapRegion')}>
    <MapCanvas ref={map} origin={origin} destination={destination} road={road} journey={journey} collapsed={collapsed} expanded={expanded} pickField={pickField} onPin={pinAt}/>
    <p className="sr-only" id="map-pin-help">{t('pinHelp')}</p>
    {drag&&<div className={`drag-pin ${drag.field}`} style={{left:drag.x,top:drag.y}} aria-hidden="true">{drag.field==='origin'?'A':'B'}</div>}
    {pickField&&pickByKey&&<div className="pick-cross" aria-hidden="true"/>}
    {pickField&&<div className={`pin-prompt ${pickByKey?'by-key':''}`} role="status"><span>{t(pickField==='origin'?'pickOrigin':'pickDestination')}{pickByKey&&' '+t('pickByKey')}{error&&<strong>{m(error)}</strong>}</span><button onClick={()=>setPickField(null)}>{t('cancel')}</button></div>}
    <section className="map-search-sheet" aria-label={t('directions')}><h1>{t('whereNext')}</h1>
      {collapsed && hasRoute ? <div className="collapsed-route"><p><strong>{origin?.name}</strong><br/>{destination?.name}</p><button onClick={() => setCollapsed(false)}>{t('edit')}</button></div> : <>
        <div className="route-fields">
          <div className="place-input-row"><PinButton {...pinProps('origin')}/><label className="sr-only" htmlFor="map-origin">{t('origin')}</label><input id="map-origin" autoComplete="off" value={originText} placeholder={t('originPlaceholder')} disabled={busy} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();void search('origin');}}} onChange={event=>{invalidate();setOrigin(null);setOriginText(event.target.value);}}/><button className="icon-button" aria-label={t('searchOrigin')} disabled={busy} onClick={()=>void search('origin')}><Icon name="search" size={18}/></button></div>
          <div className="place-input-row destination-row"><PinButton {...pinProps('destination')}/><DestinationInput value={destinationText} disabled={busy} onChange={value=>{invalidate();setDestination(null);setDestinationText(value);}} onSearch={()=>void search('destination')} onChoose={place=>choose(place,'destination')}/></div>
        </div>
        {[origin,destination].some(point=>point?.addressStatus)&&<p className="pin-address-status" role="status">{t([origin,destination].some(point=>point?.addressStatus==='pending')?'findingAddress':[origin,destination].some(point=>point?.addressStatus==='unavailable')?'addressUnavailable':'nearPinnedAddress')}</p>}
        <div className="place-search-actions"><button disabled={busy} onClick={locate}><Icon name="locate" size={16}/>{t('myLocation')}</button><button disabled={busy} onClick={() => { invalidate(); setOrigin(destination); setDestination(origin); setOriginText(destinationText); setDestinationText(originText); }}><Icon name="swap" size={16}/>{t('swap')}</button></div>
      </>}
      {results.length>0&&<ul className="place-results" tabIndex={-1} aria-label={t(searchingFor==='origin'?'originResults':'destinationResults')}>{results.map(place=><li key={place.id}><button onClick={()=>{choose(place);panel.current?.querySelector<HTMLElement>('.map-submit')?.focus({preventScroll:true});}}><span>{place.name}</span><small>{place.address}</small></button></li>)}</ul>}
      <div className="transport-tabs" aria-label={t('transport')}>{modes.map(item=><button key={item.id} disabled={busy} aria-pressed={mode===item.id} onClick={()=>{setMode(item.id);setRoad(null);setJourney(null);setError('');if(origin&&destination)void plan(item.id);}}><Icon name={item.icon}/>{t(item.text)}</button>)}</div>
      {(!collapsed||!hasRoute||busy)&&<button className="primary wide map-submit" disabled={busy} onClick={()=>void plan()}>{busy?<><i className="spinner"/>{m(progress)}</>:t('findRoute')}</button>}
      {error&&<p className="map-error" role="alert">{m(error)}</p>}
      {!hasRoute&&!busy&&<p className="map-hint">{t('mapHint')}</p>}
    </section>
    {hasRoute&&<section tabIndex={-1} className={`route-sheet ${expanded?'is-expanded':''} ${transitLook?.transfers.length?'has-transfers':''}`} aria-label={t('journey')}><div className="route-summary"><strong>{road?metersText(road.meters):t('estimatedMinutes',{n:Math.max(1,Math.round(journey!.seconds/60))})}</strong><span>{road?t('minutes',{n:Math.max(1,Math.round(road.seconds/60))}):<>{metersText(journey!.meters)}<br/>{t('transfers',{lines:journey!.boardings,changes:Math.max(0,journey!.boardings-1)})}</>}</span></div>
      {road&&<details onToggle={event=>setExpanded(event.currentTarget.open)}><summary>{t('routeSteps')}</summary><ol className="road-instructions">{road.instructions.map((instruction,i)=><li key={i}>{maneuverText(instruction,locale)}{instruction.meters>0&&<small> ({metersText(instruction.meters)})</small>}</li>)}</ol></details>}
      {journey&&<><div className="route-line-chips">{transitLook!.rides.map((leg,i)=><span className={`line-code ${leg.kind}`} key={i} style={lineStyle(transitLook!.styles.get(leg)!.color)}>{transitLook!.styles.get(leg)!.number} · {t(leg.kind==='metro'?'metroLine':'busLine',{code:leg.line!.code})}</span>)}</div><TransferGuide journey={journey} displayPlace={displayPlace}/><p className="route-description">{t(journey.optimality==='model'?'fastestEstimate':'bestChecked')}</p><button className="journey-expand" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{t(expanded?'collapseJourney':'expandJourney')}</button>{expanded&&<TransitSteps journey={journey} displayPlace={displayPlace}/>}</>}
      <p className="route-footnote">{road?'Valhalla / OpenStreetMap':t('transitFootnote',{date:new Intl.DateTimeFormat(locale,{dateStyle:'medium'}).format(new Date(journey!.updatedAt))})}</p>
    </section>}
  </section>;
}
