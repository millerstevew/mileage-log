import {rowsForTrip,place} from './core.mjs';
import {maps} from './maps.mjs';
const rates=await (await fetch('./rates.json')).json();
const credentials=JSON.parse(localStorage.getItem('map-credentials') || '{}');
const provider=maps(credentials);
let folder, remembered;
const db=await new Promise((resolve,reject)=>{
  const request=indexedDB.open('mileage-folder',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('handles');
  request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error);
});
async function handleStore(value) {
  const tx=db.transaction('handles',value?'readwrite':'readonly');
  const store=tx.objectStore('handles');
  const req=value?store.put(value,'records'):store.get('records');
  return new Promise((ok,fail)=>{tx.oncomplete=()=>ok(req.result);tx.onabort=()=>fail(tx.error);});
}
export const folderName=()=>folder?.name;
export async function restoreFolder() {
  remembered=await handleStore();
  if(remembered && await remembered.queryPermission({mode:'readwrite'})==='granted') folder=remembered;
}
export async function chooseFolder() {
  if(!window.showDirectoryPicker) throw new Error('Open this app in Chrome on your Mac to choose a records folder.');
  const dir=!folder && remembered && await remembered.requestPermission({mode:'readwrite'})==='granted' ? remembered :
    await window.showDirectoryPicker({id:'mileage-records',mode:'readwrite'});
  await handleStore(dir);folder=remembered=dir;
}
async function readFile(name,fallback) {
  try {return JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text());}
  catch(e){if(e.name==='NotFoundError')return fallback;throw e;}
}
async function writeFile(name,data) {
  const handle=await folder.getFileHandle(name,{create:true});
  const writer=await handle.createWritable();
  await writer.write(JSON.stringify(data,null,2)+'\n');
  await writer.close();
}
const tripFile=/^trip-[a-f0-9-]{36}\.json$/i;
async function records() {
  const entries=[];
  if(folder) for await(const name of folder.keys()) {
    if(!tripFile.test(name))continue;
    const rows=await readFile(name,[]);
    if(!Array.isArray(rows))throw new Error('Invalid trip file: '+name);
    entries.push(...rows);
  }
  return entries.sort((a,b)=>a.date.localeCompare(b.date)||(a.logOrder??0)-(b.logOrder??0));
}
export async function api(path,method='GET',data={}) {
  if(path==='state') return {rates,entries:await records(),connected:!!credentials.key,googleReady:!!credentials.googleKey,shortcuts:folder?await readFile('shortcuts.json',{}):{}};
  if(path==='key'||path==='google-key'){
    if(path==='google-key')await provider.verify(data.key);
    credentials[path==='key'?'key':'googleKey']=data.key;
    localStorage.setItem('map-credentials',JSON.stringify(credentials));
    return {connected:!!credentials.key,googleReady:!!credentials.googleKey};
  }
  if(['places','match','route'].includes(path))return provider.lookup(path,data);
  if(!folder)throw new Error('Open your mileage folder first.');
  return navigator.locks.request('mileage-local-write',async()=>{
    if(path==='shortcut') {
      const shortcuts=await readFile('shortcuts.json',{});
      const point=place(data.location);
      shortcuts[data.name]={...point,label:data.name,address:point.label};
      await writeFile('shortcuts.json',shortcuts);return shortcuts;
    }
    if(path==='trip'){
      const name='trip-'+data.tripId+'.json';
      if(!tripFile.test(name))throw new Error('Invalid trip ID.');
      if(!await readFile(name,null))await writeFile(name,rowsForTrip(data,rates));
    }else if(path==='entry'){
      const original=(await records()).find(e=>e.id===data.id);
      if(!original)throw new Error('This leg no longer exists.');
      const name='trip-'+original.tripId+'.json';
      if(!tripFile.test(name))throw new Error('Invalid trip ID.');
      let rows=await readFile(name,[]);
      if(method==='DELETE')rows=rows.filter(e=>e.id!==data.id);
      else {
        const [updated]=rowsForTrip({...data,tripId:original.tripId,stops:[data]},rates,true);
        rows=rows.map(e=>e.id===data.id?{...updated,id:e.id,logOrder:e.logOrder}:e);
      }
      if(rows.length)await writeFile(name,rows);else await folder.removeEntry(name);
    }else throw new Error('Unknown action.');
    return records();
  });
}
