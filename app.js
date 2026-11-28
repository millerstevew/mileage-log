import { api, chooseFolder, restoreFolder, folderName } from './local.js';
const $ = id => document.getElementById(id);
const money = cents => (cents / 100).toLocaleString('en-US', {style:'currency', currency:'USD'});
const mileage = entry => Math.floor((entry.miles100 * entry.rate + 500) / 1000);
const miles = value => (value / 100).toFixed(2);
const rateLabel = rate => '$' + (rate / 1000).toFixed(3);
const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Chicago'}).format(new Date());
let rates, entries = [], connected = false, editing, busy = false;
let googleReady = false, shortcuts = {}, stopCount = 1;
const fields = ['from','to','stop2','stop3','stop4'];
const selectionVersion = Object.fromEntries(fields.map(f => [f,0]));
const selected = {};
const sources = {};
let tripId = crypto.randomUUID();
const suffix = n => n === 1 ? '' : String(n);
for (let n = 1; n <= 4; n++) {
  const field = fields[n], id = suffix(n);
  const stop = document.createElement('fieldset');
  stop.id = 'section'+n;
  stop.hidden = stop.disabled = n > 1;
  stop.innerHTML = `<legend>Stop ${n}</legend><div class="grid">
    <div class="field"><label for="${field}">Destination</label><input id="${field}" data-1p-ignore maxlength="250" autocomplete="off" aria-controls="${field}-list" placeholder="Address or place name" required><div id="${field}-list" class="suggestions" hidden></div></div>
    <label>Business purpose <input id="purpose${id}" maxlength="300" placeholder="e.g. Pastoral visit" required></label>
    <label>Miles to stop ${n} <input id="miles${id}" type="number" min=".01" max="10000" step=".01" placeholder="Calculated on save"></label>
    <label>Parking at stop ${n} ($) <input id="parking${id}" type="number" min="0" max="10000" step=".01" placeholder="Optional"></label></div>`;
  $('stops').append(stop);
}
function legs() {
  const result = [];
  for (let n=1;n<=stopCount;n++) result.push({from:fields[n-1],to:fields[n],input:'miles'+suffix(n)});
  if ($('round').checked) result.push({from:fields[stopCount],to:'from',input:'back'});
  return result;
}
function verifiedRate(date) {
  if (!rates || !date || date > rates.verifiedThrough) return;
  const start = Object.keys(rates.business).reverse().find(start => start <= date);
  return rates.business[start];
}
function estimate() {
  const rate = verifiedRate($('date').value);
  $('return-label').textContent = 'Return to '+($('from').value.trim() || 'starting location');
  const route = legs();
  const parking = route.reduce((sum,leg) => sum + (leg.input === 'back' ? 0 : Math.round(Number($(leg.input.replace('miles','parking')).value)*100)),0);
  const total = route.reduce((sum,leg) => sum + mileage({miles100:Math.round(Number($(leg.input).value)*100),rate}),parking);
  $('estimate').textContent = rate === undefined ? 'No verified IRS business rate for this date.' :
    'IRS business rate '+rateLabel(rate)+'/mi'+(route.every(leg => Number($(leg.input).value)>0) ? ' · Trip total '+money(total) : '');
}
function keyStatus() { $('key-state').textContent = connected ? '· Key saved' : '· Set up'; }
function setPlace(field, place) {
  selectionVersion[field]++;
  selected[field] = place;
  $(field).value = place?.label || '';
  $(field + '-list').hidden = true;
  $(field).parentElement.querySelector('.lookup-hint').textContent = '';
}
function clearRoute(field) {
  for (const leg of legs()) if (leg.from === field || leg.to === field) {
    $(leg.input).value = '';
    delete sources[leg.input];
  }
  estimate();
}
function optionList(field, options) {
  const list = $(field + '-list');
  list.replaceChildren();
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = option.label;
    // Keep the field focused until the click selects the result in Safari.
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', async () => {
      if (option.shortcutName) {
        const version = selectionVersion[field];
        const name = option.shortcutName;
        try {
          shortcuts = await api('shortcut','POST',{name,location:{...option,label:option.shortcutAddress}});
          if (version === selectionVersion[field]) choosePoint(field,shortcuts[name]);
        } catch(error) { $('feedback').textContent = error.message; }
        return;
      }
      if (option.googleId) {
        setPlace(field, option);
        clearRoute(field);
        $(field).focus();
        const version = selectionVersion[field];
        const hint = $(field).parentElement.querySelector('.lookup-hint');
        list.hidden = true;
        hint.textContent = 'Matching the selected address for mileage…';
        try {
          const matches = await api('match','POST',{query:option.label,googleId:option.googleId});
          if (version !== selectionVersion[field]) return;
          const exact = matches.length === 1 ? matches[0] : matches.find(m => m.label.toLowerCase() === option.label.toLowerCase());
          if (exact) { choosePoint(field,exact,false); return; }
          optionList(field,matches);
          hint.textContent = matches.length ? 'Confirm the Geoapify address for this leg.' : 'Address selected. Enter miles manually or search by street number and city.';
        } catch (error) { if (version === selectionVersion[field]) hint.textContent = error.message; }
        return;
      }
      choosePoint(field,option);
    });
    list.append(button);
  }
  if (options.some(p => p.googleId)) {
    const attribution = document.createElement('small');
    attribution.textContent = 'Google Maps';
    attribution.translate = false;
    list.append(attribution);
  }
  list.hidden = options.length === 0;
}
async function previewLeg(leg) {
  const from = selected[leg.from], to = selected[leg.to];
  if (busy || !connected || from?.lat === undefined || to?.lat === undefined || $(leg.input).value) return;
  try {
    const {miles} = await api('route','POST',{from,to});
    if (busy || selected[leg.from] !== from || selected[leg.to] !== to || $(leg.input).value ||
        !legs().some(l => l.input===leg.input && l.from===leg.from && l.to===leg.to)) return;
    $(leg.input).value=miles;
    sources[leg.input]='Geoapify';
    estimate();
  } catch { /* Save or Calculate retries the lookup and reports any error. */ }
}
function choosePoint(field,option,focus = true) {
  setPlace(field,option);
  clearRoute(field);
  if (focus) $(field).focus();
  legs().filter(leg => leg.from===field || leg.to===field).forEach(previewLeg);
}
function recentPlaces(term) {
  const unique = new Map();
  for (const entry of [...entries].reverse()) {
    for (const place of [entry.to, entry.from]) {
      const key = place.label.toLowerCase();
      if (key.includes(term) && (!unique.has(key) || (unique.get(key).lat === undefined && place.lat !== undefined))) {
        unique.set(key, place);
      }
    }
  }
  return [...unique.values()].slice(0, 5);
}
for (const field of fields) {
  const input = $(field);
  const list = $(field + '-list');
  const hint = document.createElement('small');
  hint.className = 'lookup-hint';
  hint.setAttribute('role', 'status');
  input.after(hint);
  function showHint(text) { hint.textContent = text; }
  input.addEventListener('focus', () => {
    if (!input.value) showHint(connected ? 'Type at least 3 characters, then choose a suggestion.' : 'Set up Address lookup for suggestions.');
  });
  let timer, sequence = 0;
  input.addEventListener('input', () => {
    const ticket = ++sequence;
    clearTimeout(timer);
    selectionVersion[field]++;
    selected[field] = null;
    clearRoute(field);
    $('feedback').textContent = '';
    const term = input.value.trim();
    const alias = Object.keys(shortcuts).find(name => name.toLowerCase() === term.toLowerCase());
    if (alias) { optionList(field,[shortcuts[alias]]); showHint('Saved location'); return; }
    const recent = term ? recentPlaces(term.toLowerCase()) : [];
    optionList(field, recent);
    if (!connected || term.length < 3) {
      showHint(connected ? 'Type at least 3 characters for suggestions.' : 'Set up Address lookup for suggestions.');
      return;
    }
    showHint('Looking up addresses…');
    timer = setTimeout(async () => {
      try {
        const currentSelection = selectionVersion[field];
        const options = await api('places', 'POST', {query:term});
        if (currentSelection !== selectionVersion[field] || selected[field] || ticket !== sequence || input.value.trim() !== term || document.activeElement !== input) return;
        const seen = new Set();
        optionList(field, (options.some(p => p.googleId) ? options : [...recent.filter(p => p.lat !== undefined), ...options, ...recent]).filter(p => {
          const label = p.label.toLowerCase();
          if (seen.has(label)) return false;
          seen.add(label);
          return true;
        }).slice(0, 7));
        showHint(list.hidden ? 'No matches. Try the street address or include the city.' : 'Choose a location below.');
      } catch (error) {
        if (ticket === sequence && input.value.trim() === term && document.activeElement === input) showHint(error.message);
      }
    }, 160);
  });
  function dismiss() {
    clearTimeout(timer);
    sequence++;
    selectionVersion[field]++;
    list.hidden = true;
    showHint('');
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !list.hidden) {
      event.preventDefault();
      list.querySelector('button')?.focus();
    }
    if (event.key === 'Escape') dismiss();
  });
  list.addEventListener('keydown', event => {
    if (event.key === 'Escape') { input.focus(); dismiss(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = [...list.querySelectorAll('button')];
      const next = buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) input.focus(); else buttons[next]?.focus();
    }
  });
  input.parentElement.addEventListener('focusout', event => {
    if (!input.parentElement.contains(event.relatedTarget)) {
      dismiss();
    }
  });
}
function updateStops() {
  for (let n=1;n<=4;n++) $('section'+n).disabled = $('section'+n).hidden = n>stopCount;
  $('add-stop').hidden = !!editing || stopCount===4;
  $('remove-stop').hidden = !!editing || stopCount===1;
  $('round').disabled = !!editing;
  $('back-box').hidden = !$('round').checked;
  estimate();
}
function clearStop(n) {
  setPlace(fields[n],null);
  for (const key of ['purpose','miles','parking']) $(key+suffix(n)).value = '';
  delete sources['miles'+suffix(n)];
}
function clearReturn() { $('back').value=''; delete sources.back; }
$('add-stop').onclick = () => { if (stopCount < 4) { stopCount++; clearReturn(); updateStops(); $(fields[stopCount]).focus(); } };
$('remove-stop').onclick = () => {
  if (stopCount <= 1) return;
  if ($(fields[stopCount]).value && !confirm('Remove the last stop from this trip?')) return;
  clearStop(stopCount--); clearReturn(); updateStops();
};
$('round').onchange = () => { clearReturn(); updateStops(); if ($('round').checked) previewLeg(legs().at(-1)); };
async function resolvePoint(field) {
  const label = $(field).value.trim();
  const name = ['Home','Church'].find(n => n.toLowerCase() === label.toLowerCase());
  const point = selected[field]?.lat !== undefined ? selected[field] : name ? shortcuts[name] : selected[field];
  if (point?.lat !== undefined) { setPlace(field,point); return point; }
  if (name && !point?.address) throw new Error('Set the '+name+' address in Address lookup → Set Church and Home.');
  const query = point?.address || label;
  if (!query) throw new Error('Enter the '+field+' address.');
  const matches = await api('match','POST',{query,googleId:point?.googleId});
  const exact = matches.filter(m => m.label.toLowerCase() === query.toLowerCase());
  const match = matches.length === 1 ? matches[0] : exact.length === 1 ? exact[0] : null;
  if (!match) {
    if (!matches.length) throw new Error('No routing address found for '+field+'. Try a full street address or enter the miles.');
    optionList(field,name ? matches.map(m=>({...m,shortcutName:name,shortcutAddress:query})) : matches);
    throw Object.assign(new Error('Choose the matching '+field+' address, then try again.'), {focusField:field});
  }
  if (name) shortcuts = await api('shortcut','POST',{name,location:{...match,label:query}});
  const resolved = name ? shortcuts[name] : match;
  setPlace(field,resolved);
  return resolved;
}
async function fillRoute(force) {
  const needed = legs().filter(leg => force || !$(leg.input).value);
  if (!needed.length) return;
  if (!connected) throw new Error('Connect Geoapify in Address lookup or enter miles manually.');
  $('feedback').textContent = 'Finding the route and calculating mileage…';
  const points = {};
  for (const field of new Set(needed.flatMap(leg => [leg.from,leg.to]))) {
    selectionVersion[field]++;
    try { points[field] = await resolvePoint(field); }
    catch (error) {
      const label = field === 'from' ? 'Starting location' : 'Stop '+fields.indexOf(field);
      throw Object.assign(new Error(label+' — '+error.message),{focusField:field});
    }
  }
  const distances = await Promise.all(needed.map(leg => api('route','POST',{from:points[leg.from],to:points[leg.to]})));
  needed.forEach((leg,i) => { $(leg.input).value=distances[i].miles; sources[leg.input]='Geoapify'; });
  estimate();
}
$('calculate').onclick = async () => {
  if (busy) return;
  busy = true;
  $('entry').inert = true;
  try { await fillRoute(true); $('feedback').textContent = 'Driving miles calculated.'; }
  catch (error) { $('entry').inert = false; if (error.focusField) $(error.focusField).focus(); $('feedback').textContent = error.message; }
  finally { busy = false; $('entry').inert = false; }
};
for (const input of ['miles','miles2','miles3','miles4','back']) $(input).oninput = () => { delete sources[input]; estimate(); };
for (const id of ['date','parking','parking2','parking3','parking4']) $(id).addEventListener('input', estimate);
$('key-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    ({connected} = await api('key','POST',{key:$('key').value}));
    $('key').value = '';
    $('key-message').textContent = 'Key saved. Start typing an address to try it.';
    keyStatus();
  } catch (error) { $('key-message').textContent = error.message; }
});
$('google-form').onsubmit = async event => {
  event.preventDefault();
  $('google-status').textContent = 'Verifying key…';
  try {
    ({googleReady} = await api('google-key','POST',{key:$('google-key').value}));
    $('google-key').value = '';
    $('google-status').textContent = 'Google Places connected.';
  } catch (error) { $('google-status').textContent = error.message; }
};
async function saveShortcut(field,name) {
  const location = selected[field] || {label:$(field).value.trim()};
  if (!location.label || ['church','home'].includes(location.label.toLowerCase())) {
    $('feedback').textContent = 'Enter the address in '+field+' first.';
    $(field).focus();
    return;
  }
  if (shortcuts[name] && shortcuts[name].address !== location.label &&
      !confirm('Replace the saved '+name+' address with '+location.label+'?')) return;
  try {
    shortcuts = await api('shortcut','POST',{name,location});
    $('feedback').textContent = $('shortcut-msg').textContent = name+' saved.';
    if ($(field).value.trim() === location.label) {
      setPlace(field,shortcuts[name]);
      if (location.lat === undefined) { $(field).focus(); await matchShortcut(field,name); }
    }
  } catch(error) { $('feedback').textContent = $('shortcut-msg').textContent = error.message; }
}
async function matchShortcut(field,name) {
  const place = shortcuts[name];
  const version = selectionVersion[field];
  const hint = $(field).parentElement.querySelector('.lookup-hint');
  hint.textContent = name+' saved. Looking up its address for driving mileage…';
  try {
    const matches = await api('match','POST',{query:place.address});
    if (version !== selectionVersion[field]) return;
    if (!matches.length) { hint.textContent = name+' is saved. Enter miles manually or save a more specific street address.'; return; }
    hint.textContent = 'Select the routing address for '+name+'.';
    const options = matches.map(match => ({...match,shortcutName:name,shortcutAddress:place.address}));
    optionList(field,options);
  } catch(error) { if (version === selectionVersion[field]) hint.textContent = name+' is saved. '+error.message; }
}
for (const name of ['Church','Home']) {
  const settings = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = name;
  settings.append(title);
  for (const field of fields) {
    const shortcut = document.createElement('button');
    shortcut.type = 'button';
    shortcut.className = 'place-shortcut';
    shortcut.textContent = name;
    $(field).parentElement.querySelector('label').after(shortcut);
    shortcut.onclick = async () => {
      if (!shortcuts[name]) { $('setup').open = $('shortcuts').open = true; $('shortcut-msg').textContent = 'Enter an address in '+field+' and choose Use '+field+' beside '+name+'.'; return; }
      choosePoint(field,shortcuts[name]);
      // Calculate or Save resolves any remaining ambiguity in the saved address.
    };
    shortcut.tabIndex = -1; // Keyboard users can type the same shortcut in the address field.
    if (fields.indexOf(field)>1) continue;
    const setting = document.createElement('button');
    setting.type = 'button';
    setting.textContent = field === 'from' ? 'Use starting location' : 'Use stop 1';
    setting.onclick = () => saveShortcut(field,name);
    settings.append(setting);
  }
  $('shortcut-settings').append(settings);
}
function reset() {
  tripId = crypto.randomUUID();
  editing = undefined;
  $('round').checked = false;
  for (let n=1;n<=4;n++) clearStop(n);
  clearReturn();
  setPlace('from',null);
  stopCount = 1;
  $('entry-title').textContent = 'Log a trip';
  $('save').textContent = 'Save trip';
  $('cancel').hidden = true;
  $('purpose').maxLength = 300;
  updateStops();
}
$('cancel').onclick = () => { reset(); $('feedback').textContent=''; };
function pointValue(field) { return selected[field] || {label:$(field).value.trim()}; }
$('entry').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  $('entry').inert = true;
  try {
    await fillRoute(false);
    const date = $('date').value;
    const stops = fields.slice(1,stopCount+1).map((field,i) => {
      const id = suffix(i+1);
      return {to:pointValue(field),purpose:$('purpose'+id).value,parking:Number($('parking'+id).value),
        miles:Number($('miles'+id).value),source:sources['miles'+id] || 'Manual'};
    });
    const trip = {tripId,date,from:pointValue('from'),stops};
    if ($('round').checked) trip.returnLeg = {miles:Number($('back').value),source:sources.back || 'Manual'};
    const count = legs().length;
    entries = editing ? await api('entry','POST',{...stops[0],id:editing,date,from:trip.from}) : await api('trip','POST',trip);
    const message = editing ? 'Changes saved.' : 'Trip saved · '+count+(count===1?' leg.':' legs.');
    reset();
    $('feedback').textContent = message + (dateInPeriod(date)?'':' Choose All dates to see it in the log.');
    render();
  } catch(error) {
    $('entry').inert = false;
    if (error.focusField) $(error.focusField).focus();
    $('feedback').textContent = error.message;
  } finally { busy=false; $('entry').inert=false; }
};
function edit(entry) {
  reset();
  editing=entry.id;
  $('entry-title').textContent='Edit saved leg';
  $('save').textContent='Save changes';
  $('cancel').hidden=false;
  $('purpose').maxLength=Math.max(300,reportPurpose(entry).length);
  $('purpose').value=reportPurpose(entry);
  $('date').value=entry.date;
  setPlace('from',entry.from); setPlace('to',entry.to);
  $('miles').value=miles(entry.miles100); sources.miles=entry.source;
  $('parking').value=(entry.parking/100).toFixed(2);
  $('feedback').textContent='';
  updateStops(); $('date').focus();
}
const start = $('period-start'), end = $('period-end');
function dateInPeriod(date) {
  return (!start.value || date >= start.value) && (!end.value || date <= end.value);
}
function inPeriod() {
  return entries.filter(e => dateInPeriod(e.date)).sort((a,b) => a.date.localeCompare(b.date));
}
function reportPurpose(entry) {
  return entry.purpose.startsWith('Return · ') ? 'Return trip ('+entry.purpose.slice('Return · '.length)+')' : entry.purpose;
}
function render() {
  const period = inPeriod();
  const sums = period.reduce((total,e) => ({
    miles:total.miles + e.miles100, mileage:total.mileage + mileage(e), parking:total.parking + e.parking
  }), {miles:0,mileage:0,parking:0});
  $('total').textContent = money(sums.mileage + sums.parking);
  $('subtotal').textContent = `${miles(sums.miles)} miles · Mileage ${money(sums.mileage)} · Parking ${money(sums.parking)}`;
  const reportStart = start.value || period[0]?.date;
  const reportEnd = end.value || period.at(-1)?.date;
  $('print-period').textContent = [$('name').value.trim(), reportStart && reportEnd ? `${reportStart} to ${reportEnd}` : 'All dates'].filter(Boolean).join(' · ');
  $('empty').hidden = period.length > 0;
  $('empty').textContent = start.value && end.value && start.value > end.value ? 'Choose an end date on or after the start date.' : 'No entries in this period.';
  $('print').disabled = $('csv').disabled = !period.length;
  $('csv-all').disabled = !entries.length;
  const body = $('rows');
  body.replaceChildren();
  for (const entry of period) {
    const row = body.insertRow();
    function cell(value, className = '') {
      const element = row.insertCell();
      element.className = className;
      element.textContent = value;
      return element;
    }
    cell(entry.date);
    const route = cell('From ' + entry.from.label);
    const destination = document.createElement('small');
    destination.textContent = 'To ' + entry.to.label;
    route.append(destination);
    cell(reportPurpose(entry));
    cell(miles(entry.miles100),'num');
    cell(rateLabel(entry.rate),'num');
    cell(entry.parking ? money(entry.parking) : '','num');
    cell(money(mileage(entry) + entry.parking),'num');
    const actions = cell('','row-actions');
    const editButton = document.createElement('button');
    editButton.className = 'quiet';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', () => edit(entry));
    const remove = document.createElement('button');
    remove.className = 'quiet';
    remove.textContent = 'Delete';
    remove.addEventListener('click', async () => {
      if (!confirm('Delete this driving leg?')) return;
      try {
        entries = await api('entry','DELETE',{id:entry.id});
        if (editing === entry.id) reset();
        render();
      } catch (error) { $('feedback').textContent = error.message; }
    });
    actions.append(editButton,remove);
  }
}
function csvValue(value) {
  let str = String(value ?? '');
  if (/^[\s]*[=+@-]|^[\t\r\n]/.test(str)) str = "'" + str;
  return '"' + str.replaceAll('"','""') + '"';
}
function exportCSV(all) {
  const records = all ? [...entries].sort((a,b) => a.date.localeCompare(b.date)) : inPeriod();
  const rows = [['ID','Date','From','To','Purpose','Miles','IRS business rate USD per mile','Mileage USD','Parking USD','Reimbursement USD','Distance source','Location data attribution']];
  for (const entry of records) rows.push([
    entry.id,entry.date,entry.from.label,entry.to.label,reportPurpose(entry),miles(entry.miles100),
    (entry.rate / 1000).toFixed(3),(mileage(entry) / 100).toFixed(2),(entry.parking / 100).toFixed(2),
    ((mileage(entry) + entry.parking) / 100).toFixed(2),entry.source,
    [entry.from.attribution,entry.to.attribution,entry.source === 'Geoapify' ? 'Geoapify / OpenStreetMap contributors' : ''].filter((x,i,a) => x && a.indexOf(x) === i).join(' | ')
  ]);
  const blob = new Blob(['\uFEFF',rows.map(row => row.map(csvValue).join(',')).join('\r\n') + '\r\n'],{type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'),{href:url,download:all ? 'mileage-log-all.csv' : 'mileage-report.csv'});
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}
for (const id of ['period-start','period-end','name']) $(id).addEventListener('input',render);
$('all').addEventListener('click',() => { start.value = end.value = ''; render(); });
$('print').addEventListener('click', () => window.print());
$('csv').addEventListener('click',() => exportCSV(false));
$('csv-all').addEventListener('click',() => exportCSV(true));
$('date').value = today;
start.value = today.slice(0,8) + '01';
const [year, month] = today.split('-').map(Number);
end.value = today.slice(0,8) + new Date(year,month,0).getDate();
render();
async function refreshRecords() {
  const state = await api('state');
  ({rates,entries,connected,googleReady,shortcuts} = state);
  $('save').disabled = !folderName();
  $('folder-status').textContent = folderName() ? 'Records folder · '+folderName() : 'Choose your mileage records folder.';
  $('google-status').textContent = googleReady ? 'Google Places connected.' : 'Google key optional for place suggestions.';
  keyStatus(); estimate(); render();
}
$('folder').onclick = async () => {
  try { await chooseFolder(); await refreshRecords(); }
  catch(error) { if(error.name!=='AbortError') $('folder-status').textContent=error.message; }
};
let installPrompt;
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault(); installPrompt=event; $('install').hidden=false;
});
$('install').onclick=async()=>{ if(installPrompt) await installPrompt.prompt(); installPrompt=null; $('install').hidden=true; };
document.addEventListener('visibilitychange',()=>{ if(!document.hidden && !busy) refreshRecords().catch(e=>$('folder-status').textContent=e.message); });
try {
  await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  $('offline-status').textContent = 'Ready for offline use.';
  await restoreFolder();
  await refreshRecords();
} catch(error) { $('folder-status').textContent=error.message; }
