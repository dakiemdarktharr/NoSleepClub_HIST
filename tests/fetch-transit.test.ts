import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nep-pho-service-'));
  for (const dir of ['scripts', 'src/maps', 'public/data', '.tmp/transit']) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ['scripts/fetch-transit.mjs', 'src/maps/service.ts']) copyFileSync(file, join(root, file));
  const file = join(root, 'public/data/hcm-transit.json');
  return { root, file };
}

it('preserves the prior network when every route fails to load', async () => {
  const { root, file } = fixture();
  try {
    const prior = JSON.stringify({ lines: [{ id: 'b1-2' }], stops: [{ id: 'a' }, { id: 'b' }] });
    writeFileSync(file, prior);
    writeFileSync(join(root, '.tmp/transit/_businfo_getallroute.json'), '[{"RouteId":1,"RouteNo":"01"}]');
    const run = promisify(execFile)(process.execPath, ['--input-type=module', '-e', "globalThis.fetch = async () => { throw Error('offline') }; await import('./scripts/fetch-transit.mjs')"], { cwd: root });
    await expect.soft(run).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe(prior);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

it('keeps an unmatched direction untimed and refreshes the remaining directions offline', async () => {
  const { root, file } = fixture();
  try {
    const missing = { id: 'b1-2', code: '01', stops: ['a', 'b'] };
    writeFileSync(file, JSON.stringify({ sources: [], stops: [{ id: 'a' }, { id: 'b' }], lines: [
      { ...missing, runningMinutes: 55, headwayMinutes: [2, 5], timingSource: 'old' },
      { ...missing, id: 'b1-3', stops: ['b', 'a'] }
    ] }));
    writeFileSync(join(root, '.tmp/transit/_businfo_getvarsbyroute_1.json'), '[{"RouteVarId":3}]');
    writeFileSync(join(root, '.tmp/transit/_businfo_gettimetablebyroute_1.json'), '[{"RouteVarId":3,"IsCurrent":true,"RunningTime":"34"}]');
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', "globalThis.fetch = undefined; await import('./scripts/fetch-transit.mjs')", '--', '--service-only'], { cwd: root });
    const { lines } = JSON.parse(readFileSync(file, 'utf8'));
    expect(lines[0]).toEqual(missing);
    expect(lines[1]).toMatchObject({ id: 'b1-3', runningMinutes: 34 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

it('drops withdrawn timings on a service-only refresh without losing the route', async () => {
  const { root, file } = fixture();
  try {
    const line = { id: 'b1-2', code: '01', stops: ['a', 'b'] };
    writeFileSync(file, JSON.stringify({ sources: [], stops: [{ id: 'a' }, { id: 'b' }], lines: [
      { ...line, runningMinutes: 45, headwayMinutes: [5, 10], serviceHours: '6-18', serviceDays: 'Daily' }
    ] }));
    writeFileSync(join(root, '.tmp/transit/_businfo_getvarsbyroute_1.json'), '[{"RouteVarId":2}]');
    writeFileSync(join(root, '.tmp/transit/_businfo_gettimetablebyroute_1.json'), '[{"RouteVarId":2,"IsCurrent":false}]');
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', "globalThis.fetch = undefined; await import('./scripts/fetch-transit.mjs')", '--', '--service-only'], { cwd: root });
    const data = JSON.parse(readFileSync(file, 'utf8'));
    expect(data.lines).toEqual([{ ...line, timingSource: 'https://apicms.ebms.vn/businfo/gettimetablebyroute/1' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
