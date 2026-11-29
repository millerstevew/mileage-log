function fail(status,message) { throw new Error(message); }
export function rateFor(date,rates) {
  const rateDates=Object.keys(rates.business).sort().reverse();
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > rates.verifiedThrough) return;
  const parsed = new Date(date);
  if (Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date) return;
  return rates.business[rateDates.find(key => key <= date)];
}
export function place(value) {
  const label = String(value?.label ?? '').trim().slice(0, 250);
  if (!label) fail(400, 'Enter a start and a destination.');
  const { lat, lon } = value;
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    return { label, lat, lon, attribution: String(value.attribution || '').slice(0, 180) };
  }
  return { label };
}
function makeLeg(date,rate,from,to,leg,allowReturnLabel) {
  const purpose = String(leg.purpose || '').trim();
  const limit = allowReturnLabel ? 314 : 300;
  if (!purpose || purpose.length > limit) fail(400,'Enter a business purpose for each stop.');
  const miles100 = Math.round(leg.miles * 100);
  const parking = Math.round(leg.parking * 100);
  if (typeof leg.miles !== 'number' || !(miles100 > 0 && miles100 <= 1000000)) fail(400,'Enter valid driving mileage for each leg.');
  if (typeof leg.parking !== 'number' || !(parking >= 0 && parking <= 1000000)) fail(400,'Enter a valid parking amount.');
  return {id:crypto.randomUUID(),date,from,to,purpose,miles100,rate,parking,source:leg.source==='Geoapify'?'Geoapify':'Manual'};
}

export function rowsForTrip(data,rates,editing=false) {
  const rate=rateFor(data.date,rates);
  if(rate===undefined) throw new Error('No verified IRS rate for this date.');
  if(!Array.isArray(data.stops)||data.stops.length<1||data.stops.length>4) throw new Error('Enter one to four stops.');
  const start=place(data.from);
  let from=start;
  const rows=data.stops.map(stop=>{
    const to=place(stop.to);
    const row=makeLeg(data.date,rate,from,to,stop,editing);
    from=to;
    return {...row,tripId:data.tripId};
  });
  if(data.returnLeg) rows.push({...makeLeg(data.date,rate,from,start,{...data.returnLeg,parking:0,purpose:'Return trip ('+rows.at(-1).purpose+')'},true),tripId:data.tripId});
  const loggedAt = Date.now();
  return rows.map(row => ({...row, logOrder:loggedAt}));
}

export const legacyTripFile = /^trip-[a-f0-9-]{36}\.json$/i;
export const dailyTripFile = /^(\d{4}-\d{2}-\d{2}) — Mileage Log (\d{2,})\.json$/;
export function isTripFile(name) {
  return legacyTripFile.test(name) || dailyTripFile.test(name);
}
export function nextTripName(date, trips) {
  let highest = 0;
  let legacy = 0;
  for (const {name, rows} of trips) {
    const match = dailyTripFile.exec(name);
    if (match?.[1] === date) highest = Math.max(highest, Number(match[2]));
    if (legacyTripFile.test(name) && rows[0]?.date === date) legacy++;
  }
  return date+' — Mileage Log '+String(Math.max(highest,legacy)+1).padStart(2,'0')+'.json';
}
