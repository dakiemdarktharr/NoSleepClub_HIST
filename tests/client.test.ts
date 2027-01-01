import { afterEach, describe, expect, it, vi } from 'vitest';
import { confirmOfferedKey, deleteFootage, ownRoom, rememberRoom, canJoinRoom, restoreRoom, rpc } from '../src/client';
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('RPC failure recovery',()=>{
  it('aborts stalled requests and returns the registered retryable message',async()=>{
    vi.useFakeTimers();let signal:AbortSignal|undefined;
    vi.stubGlobal('fetch',vi.fn((_url:string,init:RequestInit)=>new Promise((_resolve,reject)=>{signal=init.signal!;signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));}))); 
    const result=rpc('workspace.create');const assertion=expect(result).rejects.toThrow('Không kết nối được máy chủ.');
    await vi.advanceTimersByTimeAsync(25000);await assertion;expect(signal?.aborted).toBe(true);expect(vi.getTimerCount()).toBe(0);
  });
  it('clears the timeout after a successful response',async()=>{
    vi.useFakeTimers();vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"ok":true}')));
    expect(await rpc('workspace.get')).toEqual({ok:true});expect(vi.getTimerCount()).toBe(0);
  });
  it('preserves actionable server errors',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"error":"Storage unavailable"}',{status:503})));
    await expect(rpc('workspace.create')).rejects.toThrow('Storage unavailable');
  });
  it('reports a hosting error page as a retryable connection error',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('A server error has occurred',{status:500})));
    await expect(rpc('workspace.create')).rejects.toThrow('Không kết nối được máy chủ.');
  });
  it('does not prevent the current session when private storage refuses writes',()=>{
    vi.stubGlobal('localStorage',{setItem:()=>{throw new DOMException('Blocked','QuotaExceededError');}});
    expect(()=>rememberRoom({id:'00000000-0000-4000-8000-000000000001',readKey:'test-read',writeKey:'test-write'})).not.toThrow();
  });
});
describe('room links and keys',()=>{
  const A='00000000-0000-4000-8000-00000000000a',B='00000000-0000-4000-8000-00000000000b',good='a'.repeat(64),other='b'.repeat(64),write='c'.repeat(64);
  const device=()=>{const data=new Map<string,string>();vi.stubGlobal('localStorage',{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>void data.set(key,value),key:(n:number)=>[...data.keys()][n]??null,get length(){return data.size;}});return data;};
  it('only accepts a pasted keyless room link for a room already remembered here', () => {
    device(); rememberRoom({id:A,readKey:good});
    const link = (id: string, hash = '') => new URL('https://guide.test/?room=' + id + hash);
    expect(canJoinRoom(link(A))).toBe(true);
    expect(canJoinRoom(link(B))).toBe(false);
    expect(canJoinRoom(link(B, '#view=' + other))).toBe(true);
    expect(canJoinRoom(link(A, '#view=bad'))).toBe(false);
    expect(canJoinRoom(link('-'.repeat(36), '#view=' + other))).toBe(false);
    expect(canJoinRoom(link('abc'))).toBe(false);
    expect(canJoinRoom(link('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '#view=' + other))).toBe(false);
  });
  const open=(address:string)=>{vi.stubGlobal('location',{href:'https://guide.test'+address});vi.stubGlobal('history',{replaceState:vi.fn()});return restoreRoom();};
  const server=(accepted:string)=>vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{const {key}=JSON.parse(init.body as string);return new Response(key===accepted?'{"footages":[]}':'{"error":"no"}',{status:key===accepted?200:403});}));
  it('keeps the own room findable after somebody else\'s link was opened',()=>{
    device();rememberRoom({id:A,readKey:good,writeKey:write});
    expect(open(`/?room=${B}#view=${other}`)).toEqual({id:B,readKey:other});
    expect(ownRoom()).toEqual({id:A,readKey:good,writeKey:write});expect(open('/')?.id).toBe(B);
  });
  it('finds an own room stored before it was remembered separately',()=>{
    device().set('nosleepclub-hist-room-v1:'+A,JSON.stringify({id:A,readKey:good,writeKey:write}));expect(ownRoom()?.id).toBe(A);
  });
  it('does not let a link with a wrong key replace a stored key',async()=>{
    for(const room of [{id:A,readKey:good,writeKey:write},{id:A,readKey:good}]){
      device();rememberRoom(room);server(good);
      expect(open(`/?room=${A}#view=${other}`)).toEqual(room);expect(await confirmOfferedKey()).toBeNull();expect(open('/')).toEqual(room);
    }
  });
  it('takes the key of a good link when the stored key was wrong',async()=>{
    device();rememberRoom({id:A,readKey:other,writeKey:write});server(good);open(`/?room=${A}#view=${good}`);
    expect(await confirmOfferedKey()).toEqual({id:A,readKey:good,writeKey:write});expect(open('/')?.readKey).toBe(good);
  });
  it('keeps the key of a good link until the server has answered',async()=>{
    device();rememberRoom({id:A,readKey:other});open(`/?room=${A}#view=${good}`);
    vi.stubGlobal('fetch',vi.fn(async()=>{throw new TypeError('Failed to fetch');}));expect(await confirmOfferedKey()).toBeNull();
    server(good);expect(await confirmOfferedKey()).toEqual({id:A,readKey:good});expect(open('/')?.readKey).toBe(good);
  });
  it('opens a room link while the browser blocks storage',()=>{
    device();const blocked=()=>{throw new DOMException('Access is denied','SecurityError');};vi.stubGlobal('localStorage',{getItem:blocked,setItem:blocked});
    expect(open(`/?room=${A}#view=${good}`)).toEqual({id:A,readKey:good});
  });
  it('counts a clip that is already gone as deleted, and nothing else',async()=>{
    const reply=(error:string,status:number)=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error}),{status}))),room={id:A,readKey:good,writeKey:write};
    reply('Không tìm thấy footage trong phòng này.',404);await deleteFootage(room,'clip');
    reply('Mã phòng không hợp lệ hoặc không có quyền.',403);await expect(deleteFootage(room,'clip')).rejects.toThrow('Mã phòng');
  });
});
