import { describe, expect, it } from 'vitest';
import { parseRoute, routePath } from '../src/route';
import vercel from '../vercel.json';

const room = '?room=00000000-0000-4000-8000-000000000001';
describe('addresses', () => {
  it('reads back every address the app writes', () => {
    for (const route of [{ view: 'walk', stop: null }, { view: 'walk', stop: 'post-office' }, { view: 'walk', stop: 'cathedral' }, { view: 'walk', stop: 'palace' }, { view: 'walk', stop: 'end' }, { view: 'camera', stop: null }, { view: 'maps', stop: null }, { view: 'studio', stop: null }] as const) expect(parseRoute(routePath(route))).toEqual(route);
  });
  it('keeps links shared before the redesign working', () => {
    expect(parseRoute('/', '?tour=central-architecture-v1')).toEqual({ view: 'walk', stop: null });
    expect(parseRoute('/', room)).toEqual({ view: 'camera', stop: null });
    expect(parseRoute('/teach', room)).toEqual({ view: 'studio', stop: null });
  });
  it('opens the cover for a stop that does not exist', () => {
    for (const path of ['/walk', '/walk/', '/walk/nowhere', '/walk/<script>', '/elsewhere']) expect(parseRoute(path)).toEqual({ view: 'walk', stop: null });
  });
  it('is served by the host for every address the app writes', () => {
    const sources = vercel.rewrites.map(rule => new RegExp('^' + rule.source.replace(/:\w+(\([^)]+\))/g, '$1') + '$'));
    for (const path of ['/camera', '/map', '/teach', '/walk/post-office', '/walk/cathedral', '/walk/palace', '/walk/end']) expect(sources.some(source => source.test(path)), path).toBe(true);
    for (const path of ['/api/rpc', '/api/health', '/assets/index.js', '/models/sites/a.glb']) expect(sources.some(source => source.test(path)), path).toBe(false);
  });
});
