const cacheName = 'mileage-local-shell-v2';
const assets = ['./','./index.html','./app.js','./core.mjs','./maps.mjs','./local.js','./style.css','./rates.json','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(c=>c.addAll(assets)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET'||new URL(event.request.url).origin!==self.location.origin) return;
  event.respondWith(caches.open(cacheName).then(async cache=>(await cache.match(event.request)) ||
    (event.request.mode==='navigate' && await cache.match('./')) || fetch(event.request)));
});
