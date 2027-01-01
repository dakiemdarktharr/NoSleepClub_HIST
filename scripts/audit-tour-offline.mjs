// Use a production build (npm run build; npm run preview) to exercise the real service worker.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.AUDIT_URL || 'http://127.0.0.1:4173';
const browser = await chromium.launch({ headless:true, args:['--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_EXECUTABLE ? {executablePath:process.env.CHROMIUM_EXECUTABLE} : {}) });
try {
 // Opening the map first must not load or draw the walk behind it; the walk is drawn as soon as it is opened.
 const direct = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'}),map=await direct.newPage(),walkFiles=[];
 map.on('request',request=>{const path=new URL(request.url()).pathname;if(/^\/assets\/stage-|^\/guide\/.+\.jpg$/.test(path))walkFiles.push(path);});
 await map.goto(base+'/map',{waitUntil:'domcontentloaded'});await map.locator('#map-destination').waitFor();await map.waitForTimeout(1500);assert.deepEqual(walkFiles,[]);
 await map.locator('.bottom-nav a[href="/"]').click();await map.locator('.book[data-drawn="live"]').waitFor();assert.ok(walkFiles.some(path=>path.startsWith('/assets/stage-')));await direct.close();
 const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('requestfailed',request=>console.error('Request failed: '+request.url()));
 await page.addInitScript(()=>{Object.defineProperty(window,'speechSynthesis',{value:{getVoices:()=>[],cancel:()=>{}},configurable:true});});
 // The stop is on show, its address matches and the scroll has come to rest.
 const atStop=async stop=>{
  await page.waitForFunction(stop=>location.pathname==='/walk/'+stop&&document.querySelector('.stop-'+stop)?.inert===false,stop);
  await page.evaluate(()=>{window.lastY=null;});
  await page.waitForFunction(()=>{const same=window.lastY===scrollY;window.lastY=scrollY;return same;},null,{polling:200});
  assert.equal(new URL(page.url()).pathname,'/walk/'+stop);
 };
 const leaflet=site=>page.locator(`.leaflet[data-site="${site}"]`);
 await page.goto(base+'/?tour=central-architecture-v1');assert.equal(await page.locator('.language-select').inputValue(),'en');
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.locator('.cover-foot .primary').click();await atStop('post-office');
 await leaflet('post-office').locator('.done').click();await atStop('cathedral');
 await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await atStop('cathedral');
 assert.equal(await page.locator('#stop-cathedral').innerText(),'Notre Dame Cathedral');assert.ok(await page.locator('.offline-note').isVisible());
 await page.locator('.book[data-drawn="live"]').waitFor();
 await leaflet('cathedral').locator('.photo img').scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelector('.leaflet[data-site="cathedral"] .photo img')?.naturalWidth>0);
 assert.equal(await leaflet('cathedral').locator('.citation').count(),2);
 await page.locator('.bottom-nav a[href="/map"]').click();await page.locator('.error-toast').waitFor();
 assert.match(await page.locator('.error-toast').innerText(), /You are offline/);
 assert.equal(new URL(page.url()).pathname,'/walk/cathedral');assert.equal(await page.locator('.bottom-nav a[href="/"]').getAttribute('aria-current'),'page');await page.locator('.error-toast button').click();
 await leaflet('cathedral').locator('.done').click();await atStop('palace');
 await leaflet('palace').locator('.tour-audio button').click();await leaflet('palace').locator('.tour-audio p').waitFor();
 await page.locator('.menu-button').click();await page.locator('.menu-links button').first().click();await page.locator('.qr-image').waitFor();
 const link=await page.getByRole('dialog').locator('input').inputValue();assert.equal(link,base+'/?tour=central-architecture-v1');assert.ok(!link.includes('room=')&&!link.includes('#'));
 await page.getByRole('dialog').locator('.modal-heading button').click();
 const cached=await page.evaluate(async()=>{const keys=await caches.keys(),urls=[];for(const key of keys.filter(key=>key.startsWith('nep-pho-guide-'))){const cache=await caches.open(key);urls.push(...(await cache.keys()).map(item=>item.url));}return urls;});
 assert.ok(cached.length>5);assert.ok(cached.every(url=>!url.includes('/api/')&&!url.includes('room=')&&!url.includes('huggingface')));assert.deepEqual(errors,[]);
 console.log(JSON.stringify({offlineGuide:true,offlineReload:'/walk/cathedral',book:true,photos:true,sources:true,voiceUnavailableFallback:true,cacheEntries:cached.length,privateCacheEntries:0,shareLink:link,errors},null,2));
}finally{await browser.close();}
