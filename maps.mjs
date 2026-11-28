import {place} from './core.mjs';
function fail(status,message){throw new Error(message);}
export function maps(credentials){
async function geo(path, params) {
  const key = credentials.key;
  if (!key) fail(409, 'Add a Geoapify key in Address lookup, or enter miles manually.');
  const url = new URL('https://api.geoapify.com' + path);
  url.search = new URLSearchParams({ ...params, apiKey: key });
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(8000) }); }
  catch { fail(502, 'Geoapify could not be reached. Try again or enter miles manually.'); }
  if (!response.ok) fail(502, 'Geoapify could not complete that lookup. Check your key or try again.');
  return response.json();
}
function googleKey() { return credentials.googleKey; }
async function googleSuggestions(input, key) {
  let response;
  try {
    response = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
      method:'POST', signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,'X-Goog-FieldMask':'suggestions.placePrediction.text,suggestions.placePrediction.placeId'},
      body:JSON.stringify({input, includedRegionCodes:['us'], locationBias:{circle:{center:{latitude:38.63,longitude:-90.2},radius:35000}}})
    });
  } catch { fail(502,'Google Places could not be reached. Please try again.'); }
  if (!response.ok) fail(502, response.status === 429 ? 'Google Places quota exceeded.' : 'Google Places rejected the lookup. Check billing, Places API (New), and the key restrictions.');
  const result = await response.json();
  return (result.suggestions || []).map(s => s.placePrediction).filter(p => p?.text?.text && p.placeId)
    .map(p => ({label:p.text.text, googleId:p.placeId}));
}
async function selectedStreetAddress(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(id)) fail(400,'Select the location again.');
  let response;
  try {
    response = await fetch('https://places.googleapis.com/v1/places/'+id, {
      headers:{'X-Goog-Api-Key':googleKey(),'X-Goog-FieldMask':'formattedAddress'},
      signal:AbortSignal.timeout(8000)
    });
  } catch { fail(502,'Google could not retrieve the street address. Enter it directly.'); }
  if (!response.ok) fail(502,'Google could not retrieve the selected place. Enter its street address.');
  const {formattedAddress} = await response.json();
  if (!formattedAddress) fail(422,'This place has no listed street address. Enter its street address.');
  return formattedAddress;
}
return {verify:key=>googleSuggestions('St Louis Public Library',key),lookup:async(path,data)=>{
    if (path === 'match') {
      const {query,googleId} = data;
      const address = googleId ? await selectedStreetAddress(googleId) : String(query).slice(0,250);
      const number = address.match(/^\s*(\d+[A-Za-z]?)\s/);
      const result = await geo('/v1/geocode/search', {text:address, format:'json',limit:'4',filter:'countrycode:us',bias:'proximity:-90.20,38.63'});
      return ((result.results || []).filter(p => !number || String(p.housenumber).toLowerCase() === number[1].toLowerCase()).filter(p => ['amenity','building','street'].includes(p.result_type) && Number.isFinite(p.lat) && Number.isFinite(p.lon))
        .map(p => place({label:p.formatted,lat:p.lat,lon:p.lon,attribution:p.datasource?.attribution})));
    }
    if (path === 'places') {
      const query = String((data).query || '').trim();
      if (query.length < 3 || query.length > 250) return ( []);
      if (googleKey()) return (await googleSuggestions(query,googleKey()));
      const result = await geo('/v1/geocode/autocomplete', { text: query, format: 'json', limit: '5', filter: 'countrycode:us', bias: 'proximity:-90.20,38.63' });
      const options = (result.results || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(p =>
        place({ label: p.formatted, lat: p.lat, lon: p.lon, attribution: p.datasource?.attribution }));
      return ( options);
    }
    if (path === 'route') {

      const from = place(data.from);
      const to = place(data.to);
      if (from.lat === undefined || to.lat === undefined) fail(400, 'Select a suggestion for each location to calculate miles.');
      if (from.lat === to.lat && from.lon === to.lon) fail(400, 'Select two different locations.');
      const result = await geo('/v1/routing', { waypoints: `${from.lat},${from.lon}|${to.lat},${to.lon}`, mode: 'drive', units: 'metric' });
      const meters = result.features?.[0]?.properties?.distance;
      if (!(meters > 0)) fail(422, 'No driving route was found. You can enter the miles manually.');
      return ( { miles: Math.round(meters / 1609.344 * 100) / 100 });
    }
throw new Error('Unknown lookup');
}};
}
