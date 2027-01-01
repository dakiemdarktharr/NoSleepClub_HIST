import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('drops withdrawn timings on a service-only refresh without losing the route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nep-pho-service-'));
  try {
    for (const dir of ['scripts', 'src/maps', 'public/data', '.tmp/transit']) mkdirSync(join(root, dir), { recursive: true });
    for (const file of ['scripts/fetch-transit.mjs', 'src/maps/service.ts']) copyFileSync(file, join(root, file));
    const file = join(root, 'public/data/hcm-transit.json');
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
