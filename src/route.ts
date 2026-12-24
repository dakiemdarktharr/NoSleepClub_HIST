import { useCallback, useEffect, useState } from 'react';
import { siteById } from './tour/content';
export type View = 'walk' | 'camera' | 'maps' | 'studio';
/** `scrolled` marks a stop reached by scrolling, which the page must not scroll to again. */
export type Route = { view: View; stop: string | null; scrolled?: boolean };
const PATHS: Record<View, string> = { walk: '/', camera: '/camera', maps: '/map', studio: '/teach' };
export const WALK_END = 'end';
/** Room and tour links keep working: a room link opens the camera that uses it, a tour link opens the walk. */
export function parseRoute(path: string, search = ''): Route {
  const [, first, second] = path.split('/');
  if (first === 'camera') return { view: 'camera', stop: null };
  if (first === 'map') return { view: 'maps', stop: null };
  if (first === 'teach') return { view: 'studio', stop: null };
  if (first === 'walk') return { view: 'walk', stop: second === WALK_END || siteById(second) ? second : null };
  return { view: new URLSearchParams(search).has('room') ? 'camera' : 'walk', stop: null };
}
export function routePath({ view, stop }: Route) { return view === 'walk' && stop ? '/walk/' + stop : PATHS[view]; }
const read = () => parseRoute(location.pathname, location.search);
export function useRoute() {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    // A room link's address is rewritten once, so later visits to "/" open the walk; an unknown address becomes the page it shows.
    const now = read(); if (location.pathname !== routePath(now)) history.replaceState(null, '', routePath(now) + location.search);
    const back = () => setRoute(read());
    addEventListener('popstate', back); return () => removeEventListener('popstate', back);
  }, []);
  const go = useCallback((target: Route, scrolled = false) => {
    const next = { ...target, scrolled }, path = routePath(next);
    if (path !== location.pathname) history[scrolled ? 'replaceState' : 'pushState'](null, '', path);
    setRoute(previous => previous.view === next.view && previous.stop === next.stop ? previous : next);
  }, []);
  return { route, go };
}
