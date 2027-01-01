import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from 'mongodb';
import type { IncomingMessage } from 'node:http';
import { mapsAction } from '../server/maps';
const db={collection:()=>({findOneAndUpdate:async()=>({count:1}),findOne:async()=>null,updateOne:async()=>({})})} as unknown as Db;
const req={headers:{},socket:{remoteAddress:'test'}} as IncomingMessage;
const payload={action:'maps.reverse',point:{lat:10.777,lon:106.695}};
afterEach(()=>vi.unstubAllGlobals());
describe('public reverse-geocoding RPC',()=>{
  it('validates the Photon result and returns a nearby street address',async()=>{
    const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>new Response(JSON.stringify({features:[{properties:{street:'Nam Kỳ Khởi Nghĩa',housenumber:'135',city:'Thành phố Hồ Chí Minh'},geometry:{coordinates:[106.695,10.777]}}]}),{headers:{'Content-Type':'application/json'}}));vi.stubGlobal('fetch',fetcher);
    expect(await mapsAction(db,req,payload)).toEqual({address:'135 Nam Kỳ Khởi Nghĩa, Thành phố Hồ Chí Minh'});
    expect(fetcher.mock.calls[0][0]).toContain('https://photon.komoot.io/reverse?');
  });
  it.each([
    [{ type: 'city' }, null],
    [{ osm_key: 'place', osm_value: 'city' }, null],
    [{ type: 'city', street: '  ' }, null],
    [{ type: 'city', street: 'Test Road' }, 'Test Road, Testland'],
    [{ type: 'house', osm_key: 'amenity', osm_value: 'museum' }, 'Sampleville, Testland'],
    [{}, 'Sampleville, Testland'],
  ] as const)('preserves the provider classification without a redundant city field (%o)', async (extra, address) => {
    const properties = { name: 'Sampleville', country: 'Testland', ...extra };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: [{ properties, geometry: { coordinates: [106.695, 10.777] } }],
    }))));
    expect(await mapsAction(db, req, payload)).toEqual({ address });
  });
  it('bounds coordinates before making a provider request',async()=>{
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    await expect(mapsAction(db,req,{...payload,point:{lat:0,lon:0}})).rejects.toThrow();expect(fetcher).not.toHaveBeenCalled();
  });
  it('returns a service error on provider failure instead of inventing an address',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('private upstream detail');}));
    await expect(mapsAction(db,req,payload)).rejects.toMatchObject({code:503});
  });
  const place={lat:10.777,lon:106.695},requests=[payload,{action:'maps.search',query:'cho ben thanh'},{action:'maps.route',mode:'walk',origin:place,destination:{lat:10.78,lon:106.7}}];
  const broken:[string,()=>unknown][]=[
    ['a service with too many requests',()=>new Response('{}',{status:429})],
    ['a service that is down',()=>new Response('{}',{status:502})],
    ['a web page instead of data',()=>new Response('<html>Bad gateway</html>')],
    ['data of another shape',()=>new Response('{"features":[{}],"trip":{}}')],
    ['a connection that stops halfway',()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"fea'));controller.error(new DOMException('Timed out','TimeoutError'));}}))],
  ];
  it('still asks for another point when there is no road between two points',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"error":"No path could be found for input"}',{status:400})));
    await expect(mapsAction(db,req,requests[2])).rejects.toMatchObject({code:503,message:expect.stringContaining('chọn lại điểm')});
  });
  it.each(['', '??'])('does not serve or cache a leg without two points (%j)', async shape => {
    const write = vi.fn();
    const store = { collection: (name: string) => name === 'maps_cache'
      ? { findOne: async () => null, updateOne: write } : db.collection(name) } as unknown as Db;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      trip: { summary: { length: 1, time: 60 }, legs: [{ shape, maneuvers: [] }] }
    }))));
    await expect.soft(mapsAction(store, req, requests[2])).rejects.toMatchObject({ code: 503, message: expect.stringContaining('bộ tìm đường') });
    expect(write).not.toHaveBeenCalled();
  });
  it('does not call a damaged route line a database outage',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({trip:{summary:{length:1,time:60},legs:[{shape:'_p~i',maneuvers:[]}]}}))));
    await expect(mapsAction(db,req,requests[2])).rejects.toMatchObject({code:503,message:expect.stringContaining('bộ tìm đường')});
  });
  it.each(broken)('blames the map service, not the visitor or the database, for %s',async(_name,answer)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>answer()));
    for(const request of requests)await expect(mapsAction(db,req,request)).rejects.toMatchObject({code:503,message:expect.stringMatching(/dịch vụ địa điểm|bộ tìm đường/)});
  });
});
