import {MAPS, MAP_GROUPS, MAP_ORDER, PALETTES, createYandexTileLoader, raiseBasemapLabels, paintHistory, fitHistoryBounds, accuracyCircle} from './maps.mjs?v=55';
import {createPlaceHistory} from './place-history.mjs?v=50';
import {createNativeMaps} from './native-maps.mjs?v=3';
import {DAY, SPEED_STOPS, SPEED_UNKNOWN} from './data.mjs?v=46';
import {resizeWindow, shiftWindow, dragWindow, parseDay, formatDay} from './timeline.mjs?v=47';
import {loadSettings, saveSettings, dateSelection, radiusLimits} from './settings.mjs?v=51';
import {createFilters, bindRange, paintRange, bindDateField} from './filters.mjs?v=31';
import {$, h, icon, press, onChoose, bindTabs, selectTab} from './dom.mjs?v=1';

const MAPLIBRE = 'https://cdn.jsdelivr.net/npm/maplibre-gl@6.15.0/dist/maplibre-gl.mjs';
// Selections drawn on the map stay white: legible over every palette and base map.
const MARK = '#fff';
const CALENDAR_PERIODS = ['30', '90', '365'];
const HISTOGRAM_UNITS = {day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year'};
const MODE_HINTS = {
  heat: 'Density of nearby recorded locations.',
  hex: 'Locations grouped into cells. Click a cell for Place history.',
  points: 'Locations coloured by time. Click a point for details.',
  route: 'Tracks coloured by time. Long gaps and excluded hours break paths.',
  places: 'Stationary visits, grouped nearby. Click a place for its history.',
  frequent: 'Observed paths shared by multiple journeys. Width and colour show how often each section was travelled.',
};
const COLOUR_HINTS = {speed: 'Recorded or estimated speed. Grey means unknown.', altitude: 'Recorded altitude in metres. Grey means unknown.'};
const METRICS = {
  records: {unit: 'recorded locations', note: 'Every recorded location contributes equally.'},
  days: {unit: 'distinct UTC days', note: 'One contribution per UTC day in each cell.'},
  time: {unit: 'stationary minutes', note: 'Recorded visits plus short intervals between nearby locations; an estimate.'},
  visits: {unit: 'visits', note: 'Nearby stays are grouped. Overlapping devices count as one visit.'},
};
const RADIUS_LABELS = {heat: 'Spread', hex: 'Cell size', points: 'Point size', places: 'Place radius', frequent: 'Matching distance'};
const SLIDERS = {
  radius: value => ['places', 'frequent'].includes(state.mode) ? `${value} m` : `${state.mode === 'points' ? (value / 8).toFixed(1) : value} px`,
  intensity: value => `${value.toFixed(1)}×`,
  lineWidth: value => `${value} px`,
  minStay: value => `${value} min`,
  opacity: value => `${Math.round(value * 100)}%`,
};

const number = new Intl.NumberFormat('en');
const plural = (count, noun) => `${number.format(count)} ${noun}${count === 1 ? '' : 's'}`;
const isoDay = time => new Date(time).toISOString().slice(0, 10);
const isoTime = time => new Date(time).toISOString().slice(11);
const dayOf = time => Math.floor(time / DAY) * DAY;
const empty = () => ({type: 'FeatureCollection', features: []});
const gradient = colors => `linear-gradient(90deg,${colors.join(',')})`;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)'), desktop = matchMedia('(min-width: 761px)');

let preferences = loadSettings(MAP_ORDER);
const state = {...preferences, report: null, result: null, importing: false, fitNext: false, sample: false, start: 0, end: 0};
let map, mapLibrary, nativeMaps, placeHistory, filters, worker;
let queryTimer, querying = false, queryDirty = false, queryId = 0, histogramWidth = 1024, workerBusy = false;
let styleRequest = 0, attributionRequest = 0, attributionControl, attribution = '';
let popup, selectedPoint, pointPending, pointRequest = 0;
let playback, statusTimer, sampleRequest = 0;

const view = () => state.views[state.mode];
const temporal = () => state.mode === 'points' || state.mode === 'route';
// The imported history as whole UTC days: [first millisecond, last millisecond].
const historyRange = () => ({min: dayOf(state.report.min), max: dayOf(state.report.max) + DAY - 1});

// ── Status ──────────────────────────────────────────────────────────────────
function status(message, error = false, persistent = false) {
  clearTimeout(statusTimer);
  const toast = $('status');
  toast.textContent = message;
  toast.hidden = !message;
  toast.classList.toggle('error', error);
  if (message && !persistent) statusTimer = setTimeout(() => { toast.hidden = true; }, error ? 12000 : 6500);
}
function mapError(message = '') {
  $('map-error').textContent = message;
  $('map-error').hidden = !message;
}
function paintBusy(message) {
  const busy = state.importing || workerBusy;
  if (message || !state.importing) $('worker-message').textContent = message || 'Updating…';
  $('worker-status').hidden = !busy;
  $('app').setAttribute('aria-busy', String(busy));
}
function setImporting(busy, message = 'Loading history…') {
  state.importing = busy;
  for (const id of ['import', 'sample', 'history-file']) $(id).disabled = busy;
  $('draw-area').disabled = busy || !state.report;
  paintBusy(busy ? message : undefined);
}
function setLoaded(loaded) {
  for (const id of ['stats', 'timeline', 'fit', 'draw-area']) $(id).hidden = !loaded;
  $('clear').disabled = $('draw-area').disabled = !loaded;
}
function toggleSettings(open = $('settings').hidden, remember = false) {
  $('settings').hidden = !open;
  $('settings-toggle').setAttribute('aria-expanded', String(open));
  if (remember) { state.settingsOpen = open; rememberSettings(); }
}

// ── Worker queries ──────────────────────────────────────────────────────────
function currentOptions() {
  const {start, end, mode, period} = state, {metric, radius, colorBy, smooth, minStay} = view();
  const bounds = map?.getBounds();
  let viewport = [-180, -90, 180, 90];
  if (bounds) {
    // Pad the viewport so heat kernels and cells remain complete at its edges.
    const padX = Math.max(.01, (bounds.getEast() - bounds.getWest()) * .15), padY = Math.max(.01, (bounds.getNorth() - bounds.getSouth()) * .15);
    viewport = [bounds.getWest() - padX, bounds.getSouth() - padY, bounds.getEast() + padX, bounds.getNorth() + padY];
  }
  return {start, end, mode, period, metric, radius, colorBy, smooth, minStay, ...filters.values(), histogramWidth, zoom: map?.getZoom() ?? 2, viewport};
}
// One query runs at a time; changes made meanwhile collapse into one follow-up.
function requestQuery() {
  if (!worker || !state.report || state.importing) return;
  if (querying) { queryDirty = true; return; }
  clearTimeout(queryTimer);
  querying = true;
  queryDirty = false;
  worker.postMessage({type: 'query', id: ++queryId, options: currentOptions(), known: state.result?.versions});
}
function refresh() {
  clearTimeout(queryTimer);
  queryDirty = true;
  queryTimer = setTimeout(requestQuery, 90);
}
function rememberSettings() {
  const {report, period, periodDay, start, end} = state;
  const full = report && period === 'all' && start <= report.min && end >= report.max;
  const current = filters.values();
  preferences = saveSettings({
    ...state, ...current,
    selections: report ? {context: report.identity, device: current.device, source: current.source} : preferences.selections,
    // An automatic provider fallback must not replace the user's choice.
    basemap: preferences.basemap,
    period: report ? period : preferences.period,
    periodDay: report ? periodDay : preferences.periodDay,
    dateRange: report ? full ? null : [start, end] : preferences.dateRange,
  }, MAP_ORDER);
}

// ── Painting ────────────────────────────────────────────────────────────────
const paintMap = changed => paintHistory(map, {...state, ...view(), altitudeRange: state.result?.altitudeRange}, changed);

function paintSources(changes = state.result) {
  if (!map?.getSource('history-density')) return;
  for (const [source, key] of [['density', 'density'], ['dots', 'dots'], ['route', 'routes']]) {
    if (!changes || key in changes) map.getSource(`history-${source}`).setData(changes?.[key] ?? empty());
  }
}
// The accuracy circle appears once it is larger than the point drawn over it.
function paintAccuracy() {
  if (!map?.getSource('point-accuracy')) return;
  const p = selectedPoint, metresPerPixel = p && 40_075_016.6856 * Math.cos(p.lat * Math.PI / 180) / (512 * 2 ** map.getZoom());
  const visibility = state.mode === 'points' && p && p.accuracy / metresPerPixel > view().radius / 8 ? 'visible' : 'none';
  for (const layer of ['fill', 'line']) map.setLayoutProperty(`point-accuracy-${layer}`, 'visibility', visibility);
}
function paintLegend() {
  const colorBy = temporal() ? view().colorBy : null, range = state.result?.altitudeRange;
  const [low, high, unit, title] =
    colorBy === 'altitude' ? [range ? number.format(Math.floor(range[0])) : '—', `${range ? number.format(Math.ceil(range[1])) : '—'} m`, '', 'Altitude as recorded in the file; reference datum depends on the export. Range follows Date window, not the viewport.']
    : colorBy === 'speed' ? ['0', '1,000 km/h', '', `Speed scale: ${SPEED_STOPS.join(' → ')} km/h. Grey: unknown.`]
    : colorBy ? ['Earlier', 'Later', 'time · UTC', `${formatDay(state.start)}, ${isoTime(state.start)} → ${formatDay(state.end)}, ${isoTime(state.end)} · UTC`]
    : state.mode === 'frequent' ? ['2', number.format(Math.max(2, state.result?.peak ?? 2)), 'journeys per section', 'Doubling count bands: 2–3 → 4–7 → 8–15 → 16–31 → 32–63 → 64–127 → 128–255 → … Counts follow the selected dates and filters.']
    : state.mode === 'places' ? ['0', number.format(Math.ceil(state.result?.peak ?? 0)), METRICS[view().metric].unit, 'Counts follow the selected dates and filters.']
    : ['Less', 'More', METRICS[view().metric].unit, ''];
  $('legend-low').textContent = low;
  $('legend-high').textContent = high;
  $('legend-unit').textContent = unit;
  $('legend-unknown').hidden = Boolean(unit);
  $('legend').title = title;
}
function paintControls() {
  const {mode} = state, current = view();
  for (const node of document.querySelectorAll('[data-modes]')) node.hidden = !node.dataset.modes.split(' ').includes(mode);
  for (const [id, value] of Object.entries({modes: mode, 'color-by': current.colorBy, 'route-shape': current.smooth, metric: current.metric, palettes: current.palette})) press($(id), value);
  [$('radius').min, $('radius').max, $('radius').step] = radiusLimits(mode);
  for (const [id, format] of Object.entries(SLIDERS)) {
    const value = current[id];
    if (value === undefined) continue;
    $(id).value = value;
    $(id).parentNode.nextElementSibling.textContent = format(value);
    $(id).setAttribute('aria-valuetext', format(value));
    paintRange($(id).parentNode);
  }
  $('radius-label').textContent = RADIUS_LABELS[mode] ?? '';
  $('line-width-label').textContent = mode === 'frequent' ? 'Max. line thickness' : 'Line thickness';
  $('mode-description').textContent = COLOUR_HINTS[current.colorBy] ?? MODE_HINTS[mode];
  $('metric-label').textContent = mode === 'places' ? 'Size by' : 'Density of';
  $('metric').querySelector('[data-value="time"]').textContent = mode === 'places' ? 'Time spent' : 'Time';
  $('metric-note').textContent = mode === 'places' && current.metric === 'time' ? 'Estimated time during detected stays, with overlapping recordings counted once.' : METRICS[current.metric].note;
  $('palette-name').textContent = PALETTES[current.palette].name;
  $('legend-ramp').style.background = gradient(PALETTES[current.palette].colors);
}
// `changed` names the one setting that moved; without it everything repaints.
function paint(changed) {
  paintAccuracy();
  paintControls();
  paintLegend();
  paintMap(changed);
}

// ── Base maps ───────────────────────────────────────────────────────────────
function setAttribution(html) {
  if (html === attribution) return;
  attribution = html;
  map.removeControl(attributionControl);
  attributionControl = new mapLibrary.AttributionControl({compact: false, customAttribution: html});
  map.addControl(attributionControl, 'bottom-right');
}
// Google, Yandex and Azure credits depend on the area in view.
async function refreshAttribution() {
  const key = state.basemap, provider = MAPS[key], request = ++attributionRequest, style = styleRequest;
  if (!provider.attribution) return;
  const stale = () => key !== state.basemap || request !== attributionRequest || style !== styleRequest;
  try {
    const credit = await provider.attribution(map);
    if (stale()) return;
    const source = map.getSource('basemap'), tiles = provider.tiles();
    if (source && map.getStyle()?.sources?.basemap?.tiles?.[0] !== tiles[0]) source.setTiles(tiles);
    setAttribution(credit);
  } catch {
    if (stale()) return;
    await selectBasemap('dark');
    status(`${provider.name} attribution could not load. Switched to Midnight.`, true);
  }
}
function showMapGroup(group) {
  const tab = $(`view-${group}`);
  if (!tab) return;
  selectTab($('map-views'), tab);
  for (const panel of $('basemaps').children) panel.hidden = panel.id !== `maps-${group}`;
}
function showBasemap(key) {
  showMapGroup(MAPS[key].group);
  for (const button of document.querySelectorAll('[data-map]')) button.setAttribute('aria-pressed', String(button.dataset.map === key));
}
async function loadStyle({style}) {
  if (typeof style === 'function') return style(map);
  if (typeof style !== 'string') return structuredClone(style);
  const response = await fetch(style, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
async function selectBasemap(key, remember = false) {
  const request = ++styleRequest, provider = MAPS[key];
  showBasemap(key);
  if (remember) { preferences.basemap = key; state.mapGroup = provider.group; rememberSettings(); }
  mapError();
  try {
    const native = provider.native ? await nativeMaps.prepare(provider.native) : null;
    if (request !== styleRequest) return;
    const style = await loadStyle(provider);
    if (request !== styleRequest) return;
    // Fix two names absent from OpenFreeMap's published dark sprite.
    if (key === 'dark') for (const layer of style.layers) {
      if (layer.paint?.['fill-pattern'] === 'wood-pattern') delete layer.paint['fill-pattern'];
      const image = layer.layout?.['icon-image'];
      if (Array.isArray(image) && image[0] === 'step' && image[2] === 'circle-11') image[2] = 'circle_11';
    }
    state.basemap = key;
    closePoint();
    nativeMaps.activate(native);
    $('app').className = `ym-hide-content ${provider.native ? 'native-map' : ''} ${key.split('-')[0]}-map`;
    map.setStyle(style, {diff: false});
    setAttribution(provider.attribution ? style.metadata?.providerAttribution ?? '' : '');
  } catch (error) {
    if (request !== styleRequest) return;
    mapError(`${provider.name} could not load. Try another base map. (${error.message})`);
    showBasemap(state.basemap);
  }
}
// A base-map change replaces its style. Reattach local overlays without reimporting.
function installLayers() {
  const before = raiseBasemapLabels(map);
  map.addSource('point-accuracy', {type: 'geojson', data: empty()});
  map.addLayer({id: 'point-accuracy-fill', type: 'fill', source: 'point-accuracy', paint: {'fill-color': MARK, 'fill-opacity': .12}}, before);
  map.addLayer({id: 'point-accuracy-line', type: 'line', source: 'point-accuracy', paint: {'line-color': MARK, 'line-opacity': .7, 'line-width': 1}}, before);
  for (const name of ['density', 'dots', 'route']) {
    const route = name === 'route';
    map.addSource(`history-${name}`, {type: 'geojson', data: empty(), maxzoom: route ? 20 : 18, tolerance: route ? 0 : .5, buffer: 64});
  }
  map.addLayer({id: 'history-heat', type: 'heatmap', source: 'history-density', paint: {'heatmap-weight': ['get', 'weight']}}, before);
  map.addLayer({id: 'history-hex', type: 'fill', source: 'history-density', paint: {'fill-outline-color': '#ffffff35'}}, before);
  map.addLayer({id: 'history-dots', type: 'circle', source: 'history-dots', paint: {'circle-stroke-width': 0}}, before);
  map.addLayer({id: 'history-route', type: 'line', source: 'history-route', layout: {'line-join': 'round', 'line-cap': 'round'}}, before);
  map.addLayer({id: 'history-places', type: 'circle', source: 'history-density', filter: ['has', 'visits'], paint: {'circle-radius': ['+', 4, ['*', 18, ['sqrt', ['get', 'weight']]]], 'circle-stroke-color': '#ffffff80', 'circle-stroke-width': 1}}, before);
  map.addLayer({id: 'history-frequent', type: 'line', source: 'history-route', filter: ['has', 'frequency'], layout: {'line-join': 'round', 'line-cap': 'round'}}, before);
  placeHistory.install();
  paintSources();
  paint();
  refresh();
}
function buildBasemaps() {
  const preview = new URL('../images/map-previews.svg?v=1', import.meta.url).href;
  for (const group of MAP_GROUPS) {
    const cards = group.maps.map(key => {
      const {name, provider, detail = ''} = MAPS[key];
      const swatch = h('span', {className: `map-swatch provider-${provider.toLowerCase()} style-${key}`, 'aria-hidden': 'true'});
      swatch.innerHTML = `<svg viewBox="0 0 160 80" preserveAspectRatio="xMidYMid slice"><use href="${preview}#${group.id}"/></svg>`;
      return h('button', {
        dataset: {map: key}, 'aria-label': `${name.includes(provider) ? name : `${provider} ${name}`} · ${group.name} base map`,
        onclick: () => selectBasemap(key, true),
      }, swatch, h('span', {}, h('b', {textContent: provider}), h('small', {textContent: detail})));
    });
    $('map-views').append(h('button', {id: `view-${group.id}`, textContent: group.name.split(' ·')[0], role: 'tab', 'aria-controls': `maps-${group.id}`}));
    $('basemaps').append(h('div', {id: `maps-${group.id}`, className: 'basemaps', role: 'tabpanel', 'aria-labelledby': `view-${group.id}`}, ...cards));
  }
  bindTabs($('map-views'), tab => {
    state.mapGroup = tab.id.slice(5);
    showMapGroup(state.mapGroup);
    rememberSettings();
  });
  showBasemap(state.basemap);
  if (state.mapGroup) showMapGroup(state.mapGroup);
}

// ── Date window ─────────────────────────────────────────────────────────────
function sameHistogram(a, b) {
  return a && a.histogramUnit === b.histogramUnit && a.histogram.length === b.histogram.length && b.histogram.every((count, i) => {
    const before = a.histogramRanges[i], after = b.histogramRanges[i];
    return count === a.histogram[i] && before.start === after.start && before.end === after.end;
  });
}
function paintHistogram({histogram, histogramRanges, histogramUnit}, changed) {
  const root = $('histogram'), peak = Math.max(1, ...histogram), unit = HISTOGRAM_UNITS[histogramUnit] ?? histogramUnit;
  if (root.children.length !== histogram.length) root.replaceChildren(...histogram.map((_, i) => h('button', {tabIndex: i ? -1 : 0})));
  [...root.children].forEach((bar, i) => {
    const {start, end} = histogramRanges[i];
    if (changed) {
      const dates = dayOf(start) === dayOf(end) ? formatDay(start) : `${formatDay(start)} — ${formatDay(end)}`;
      bar.style.setProperty('--height', `${Math.max(3, Math.sqrt(histogram[i] / peak) * 100)}%`);
      bar.title = `${unit} · ${dates} · ${plural(histogram[i], 'location')}`;
      bar.setAttribute('aria-label', bar.title);
    }
    bar.classList.toggle('in', end >= state.start && start <= state.end);
    bar.setAttribute('aria-pressed', String(state.start === start && state.end === end));
  });
}
function showResult(result) {
  const previous = state.result;
  state.result = {...previous, ...result};
  if (view().colorBy === 'altitude' && String(previous?.altitudeRange) !== String(result.altitudeRange)) {
    paintLegend();
    paintMap('altitude');
  }
  const {count, days, km, drawn, visible} = result, unit = HISTOGRAM_UNITS[result.histogramUnit] ?? result.histogramUnit;
  $('stat-records').textContent = number.format(count);
  $('stat-days').textContent = number.format(days);
  $('stat-distance').textContent = km.toLocaleString('en', {maximumFractionDigits: km < 1 ? 3 : 1});
  $('render-note').textContent = `${unit} / bar · ${
    state.mode === 'places' ? `${plural(drawn, 'place')} in view`
    : state.mode === 'frequent' ? `${plural(drawn, 'repeated section')} · match within ${number.format(Math.round(result.aggregationRadius ?? view().radius))} m`
    :
    !count && !drawn ? 'No locations match these filters'
    : !count && drawn ? 'Known stay · no new location recordings'
    : state.mode === 'points' && visible > drawn ? `${number.format(drawn)} of ${number.format(visible)} points in view drawn`
    : `${number.format(visible)} locations in view`}`;
  $('fit').disabled = !result.bounds;
  if (state.mode === 'places' || state.mode === 'frequent') paintLegend();
  paintHistogram(result, !sameHistogram(previous, result));
  paintSources(result);
  placeHistory.refresh();
}
function syncDates() {
  if (!state.report) return;
  const {min, max} = historyRange(), lastDay = max + 1 - DAY, [low, high] = [$('range-start'), $('range-end')];
  const fixed = state.period && state.period !== 'all';
  $('date-start').value = isoDay(state.start);
  $('date-end').value = isoDay(state.end);
  low.max = high.max = Math.max(1, Math.round((lastDay - min) / DAY));
  low.value = Math.round((state.start - min) / DAY);
  high.value = lastDay === min ? 1 : Math.round((Math.min(lastDay, dayOf(state.end)) - min) / DAY);
  low.disabled = high.disabled = lastDay === min;
  const first = formatDay(state.start), last = formatDay(state.end);
  $('range-summary').textContent = first === last ? first : `${first} — ${last}`;
  low.setAttribute('aria-valuetext', first);
  high.setAttribute('aria-valuetext', last);
  paintRange($('date-range'));
  $('date-range').title = fixed ? 'Drag either thumb to move the fixed window.' : 'Drag either thumb to resize the range independently.';
  $('period-back').disabled = state.start <= min;
  $('period-forward').disabled = state.end >= max;
  $('play').disabled = !playback && $('period-forward').disabled;
  press($('periods'), state.period);
  if (temporal()) { paintLegend(); paintMap('time'); }
}
// A named period locks the window length; anything else is a free range.
function setDates(start, end, period = null, periodDay = null) {
  closePoint();
  const full = start <= state.report.min && end >= state.report.max;
  Object.assign(state, {start, end, periodDay, period: period && period !== 'all' ? period : full ? 'all' : null});
  syncDates();
  refresh();
}
// Show one day (or one of its hours), as chosen from a point or Place history.
function selectDates(start, end, hour) {
  stopPlayback();
  filters.setHours(hour ?? 0, hour === undefined ? 24 : hour + 1);
  setDates(start, end);
  rememberSettings();
}
function moveWindow(direction) {
  const {min, max} = historyRange(), {start, end, period, periodDay} = state;
  const next = shiftWindow(start, end, min, max, direction, period, periodDay ?? undefined);
  if (next.start === start && next.end === end) return false;
  setDates(next.start, next.end, period, periodDay);
  rememberSettings();
  return true;
}
function setPlaying(playing) {
  $('play').querySelector('use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('play').setAttribute('aria-label', playing ? 'Pause timeline' : 'Play timeline');
  $('play').setAttribute('aria-pressed', String(playing));
}
function stopPlayback() {
  clearTimeout(playback);
  playback = null;
  setPlaying(false);
  $('play').disabled = !state.report || $('period-forward').disabled;
}
function togglePlayback() {
  if (playback) { stopPlayback(); return; }
  // Wait for the map to catch up before taking the next step.
  const tick = () => {
    if (querying) playback = setTimeout(tick, 100);
    else if (moveWindow(1) && !$('period-forward').disabled) playback = setTimeout(tick, 650);
    else stopPlayback();
  };
  setPlaying(true);
  playback = setTimeout(tick, 650);
}
function fitHistory() {
  if (!state.report || state.importing) return;
  // Filters may still be debouncing or running in the worker. Fit their next
  // committed result instead of using the previous date window's bounds.
  if (querying || queryDirty) { state.fitNext = true; requestQuery(); return; }
  if (!state.result?.bounds) return;
  // Unfolded settings beside the map (desktop) reserve their whole column.
  const overlays = {heading: $('bar'), sidebar: !$('settings').hidden && desktop.matches ? $('panel') : null, timeline: $('timeline'), controls: map.getContainer().querySelector('.maplibregl-ctrl-top-right'), margin: state.mode === 'places' ? 34 : 12};
  fitHistoryBounds(map, state.result.bounds, overlays, reducedMotion.matches);
}

// ── Point details ───────────────────────────────────────────────────────────
function closePoint() {
  pointRequest++;
  pointPending = null;
  popup?.remove();
}
function requestPoint(index, longitude, focus) {
  pointPending = {longitude, focus};
  for (const button of popup?.getElement().querySelectorAll('.point-nav button') ?? []) button.disabled = true;
  worker.postMessage({type: 'point', id: ++pointRequest, index, options: currentOptions()});
}
function pointDetails({feature, previous, next}) {
  const p = feature.properties, [lon, lat] = feature.geometry.coordinates;
  const day = dayOf(p.time), hour = new Date(p.time).getUTCHours(), dayLabel = formatDay(p.time);
  const speed = Number.isFinite(p.speed) ? `${p.speed.toLocaleString('en', {maximumFractionDigits: p.speed < 10 ? 1 : 0})} km/h` : 'Unknown';
  const link = (textContent, label, selectedHour) => h('a', {href: '#timeline', textContent, title: label, 'aria-label': label, onclick(event) {
    event.preventDefault();
    event.stopPropagation();
    selectDates(day, day + DAY - 1, selectedHour);
    const target = $(selectedHour === undefined ? 'range-start' : 'filter-hours');
    (target.disabled || !target.getClientRects().length ? $('timeline-toggle') : target).focus({preventScroll: true});
  }});
  const step = (index, name, label) => h('button', {className: 'icon-button', title: label, 'aria-label': label, disabled: index === null, onclick(event) {
    event.stopPropagation();
    requestPoint(index, selectedPoint.lon, document.activeElement === event.currentTarget ? label : undefined);
  }}, icon(name));
  const facts = [
    ['Accuracy', p.accuracy == null ? 'Unknown' : `±${number.format(p.accuracy)} m`],
    [p.speedRecorded ? 'Recorded speed' : 'Est. speed', speed],
    ['Altitude', p.altitude == null ? 'Unknown' : `${number.format(p.altitude)} m`],
    ['Coordinates', `${lat.toFixed(6)}, ${lon.toFixed(6)}`],
    ['Device', p.device], ['Source', p.source],
  ].filter(([, value]) => value);
  return h('div', {className: 'point'},
    h('header', {},
      h('p', {}, link(dayLabel, `Show day ${dayLabel} UTC`), link(isoTime(p.time).slice(0, -1), `Show hour ${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00 UTC on ${dayLabel}`, hour), h('small', {textContent: 'UTC'})),
      h('div', {className: 'point-nav', role: 'group', 'aria-label': 'Point navigation'}, step(previous, 'left', 'Previous point'), step(next, 'right', 'Next point'))),
    h('dl', {}, ...facts.flatMap(([term, value]) => [h('dt', {textContent: term}), h('dd', {textContent: value})])));
}
function showPoint(result, longitude, focus) {
  const {accuracy} = result.feature.properties, [lon, lat] = result.feature.geometry.coordinates;
  // Stay on the world copy that was clicked.
  selectedPoint = {lon: lon + 360 * Math.round((longitude - lon) / 360), lat, accuracy};
  const position = [selectedPoint.lon, lat], details = pointDetails(result);
  map.getSource('point-accuracy').setData(accuracyCircle(position, accuracy));
  paintAccuracy();
  if (!popup) {
    popup = new mapLibrary.Popup({maxWidth: '300px', className: 'point-popup', focusAfterOpen: false});
    popup.on('close', () => {
      pointRequest++;
      pointPending = popup = selectedPoint = null;
      map.getSource('point-accuracy')?.setData(empty());
      paintAccuracy();
    });
  }
  popup.setLngLat(position).setDOMContent(details);
  if (!popup.isOpen()) popup.addTo(map);
  // Bring an off-screen point, or a clipped popup, back into view.
  const frame = map.getContainer().getBoundingClientRect(), pixel = map.project(position), box = popup.getElement().getBoundingClientRect();
  const overflow = Math.min(0, box.left - frame.left - 8) || Math.max(0, box.right - frame.right + 8);
  if (pixel.x < 40 || pixel.x > frame.width - 40 || pixel.y < 40 || pixel.y > frame.height - 40) map.panTo(position, {duration: 300});
  else if (overflow) map.panBy([overflow, 0], {duration: 300});
  if (focus) (details.querySelector(`[aria-label="${focus}"]:enabled`) ?? details.querySelector('button:enabled'))?.focus({preventScroll: true});
}

// ── History ─────────────────────────────────────────────────────────────────
function importFiles(files, sample = false) {
  if (!files.length || state.importing) return;
  stopPlayback();
  closePoint();
  placeHistory.clear();
  setImporting(true);
  status('');
  state.sample = sample;
  worker.postMessage({type: 'import', id: ++queryId, files});
}
async function loadSample() {
  if (state.importing) return;
  const request = ++sampleRequest;
  setImporting(true, 'Loading sample…');
  status('');
  try {
    const response = await fetch(new URL('../data/sample-location-history.json.gz?v=3', import.meta.url), {signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (request !== sampleRequest) return;
    setImporting(false);
    importFiles([new File([blob], 'sample-location-history.json.gz', {lastModified: 0})], true);
  } catch (error) {
    if (request !== sampleRequest) return;
    setImporting(false);
    status(`The sample could not load: ${error.message}. You can still open your own history.`, true);
  }
}
function resetHistory(report = null) {
  placeHistory.clear();
  querying = queryDirty = false;
  state.report = report;
  state.result = null;
  $('histogram').replaceChildren();
  const selected = report?.identity === preferences.selections?.context ? preferences.selections : null;
  if (report && !selected) state.placeView.calendarAnchor = null;
  filters.setDevices(report?.devices ?? [], selected?.device ?? null);
  filters.setSources(report?.sources ?? [], selected?.source ?? null);
  filters.setQualityEffect(null);
  setImporting(false);
  setLoaded(Boolean(report));
}
function clearHistory() {
  sampleRequest++;
  stopPlayback();
  closePoint();
  clearTimeout(queryTimer);
  worker.terminate();
  createWorker();
  resetHistory();
  state.period = 'all';
  paintSources();
  $('source-label').textContent = 'No history loaded';
  $('import-detail').textContent = '';
  status('History cleared from memory.');
}
const workerMessages = {
  busy: ({busy}) => { workerBusy = busy; paintBusy(); },
  progress: ({message}) => paintBusy(message),
  place: data => placeHistory.receive(data),
  'place-hours': data => placeHistory.receive(data),
  error(data) {
    const {operation, message} = data;
    if (operation === 'place' || operation === 'place-hours') { placeHistory.receive(data); return; }
    if (operation === 'point') {
      if (data.id !== pointRequest || !pointPending) return;
      closePoint();
    }
    if (operation === 'import') setImporting(false);
    if (operation === 'query') querying = queryDirty = false;
    status(message, true);
  },
  point({id, result}) {
    if (id !== pointRequest || !pointPending) return;
    const {longitude, focus} = pointPending;
    pointPending = null;
    if (result) showPoint(result, longitude, focus);
    else closePoint();
  },
  imported({report}) {
    const {files, total, duplicates, skipped, min, max} = report;
    resetHistory(report);
    filters.setBounds(report.ranges);
    $('source-label').textContent = state.sample ? 'Bundled sample' : files.length === 1 ? files[0] : `${files.length} files merged`;
    $('source-label').title = files.join(', ');
    $('import-detail').textContent = `${plural(total, 'location')} · ${plural(duplicates, 'duplicate')} removed${skipped ? ` · ${plural(skipped, 'invalid record')} skipped` : ''}`;
    for (const id of ['date-start', 'date-end']) Object.assign($(id), {min: isoDay(min), max: isoDay(max)});
    Object.assign(state, dateSelection(preferences, min, max), {fitNext: true});
    syncDates();
    requestQuery();
  },
  result({result}) {
    querying = false;
    if (queryDirty) { queryDirty = false; requestQuery(); return; }
    filters.setQualityEffect(result.qualityExcluded, result.motionClassified);
    showResult(result);
    if (state.fitNext) { state.fitNext = false; fitHistory(); }
  },
};
function createWorker() {
  workerBusy = false; paintBusy();
  worker = new Worker(new URL('./worker.mjs?v=47', import.meta.url), {type: 'module'});
  worker.onmessage = ({data}) => workerMessages[data.type]?.(data);
  worker.onerror = () => {
    closePoint();
    setImporting(false);
    querying = false;
    workerBusy = false; paintBusy();
    status('The import worker could not run. Reload the page and try a smaller export.', true);
  };
}

// ── Controls ────────────────────────────────────────────────────────────────
function setView(key, value, requery = true) {
  view()[key] = value;
  rememberSettings();
  paint(key);
  if (requery) refresh();
}
function bindSettings() {
  $('palettes').append(...Object.entries(PALETTES).map(([key, {name, colors}]) => h('button', {dataset: {value: key}, title: name, 'aria-label': name, style: {background: gradient(colors)}})));
  $('legend-unknown-swatch').style.background = SPEED_UNKNOWN;
  onChoose($('modes'), mode => {
    state.mode = mode;
    closePoint();
    if (!placeHistory?.drawing) map?.getCanvas().style.removeProperty('cursor');
    rememberSettings();
    paint('mode');
    if (state.report && (mode === 'places' || mode === 'frequent')) $('render-note').textContent = mode === 'places' ? 'Finding places…' : 'Finding repeated routes…';
    refresh();
  });
  onChoose($('metric'), metric => setView('metric', metric));
  onChoose($('route-shape'), smooth => setView('smooth', smooth === 'true'));
  onChoose($('color-by'), colorBy => setView('colorBy', colorBy, state.mode === 'route'));
  onChoose($('palettes'), palette => setView('palette', palette, false));
  for (const id of Object.keys(SLIDERS)) {
    $(id).oninput = () => {
      view()[id] = Number($(id).value);
      paint(id);
      if (id === 'radius' && (state.mode === 'heat' || state.mode === 'hex')) refresh();
    };
    $(id).onchange = () => {
      rememberSettings();
      // Expensive aggregates rebuild once on release, not at every drag step.
      if (id === 'minStay' || id === 'radius' && (state.mode === 'places' || state.mode === 'frequent')) refresh();
    };
  }
  $('settings-toggle').onclick = () => toggleSettings(undefined, true);
  $('help').onclick = () => $('guide').showModal();
  $('close-guide').onclick = () => $('guide').close();
  $('guide').onclick = event => { if (event.target === $('guide')) $('guide').close(); };
  $('import').onclick = () => $('history-file').click();
  $('sample').onclick = loadSample;
  $('clear').onclick = clearHistory;
  $('fit').onclick = fitHistory;
  $('history-file').onchange = ({target}) => {
    const files = [...target.files];
    target.value = '';
    importFiles(files);
  };
  buildBasemaps();
  toggleSettings(state.settingsOpen ?? desktop.matches);
}
function bindTimeline() {
  const toggle = $('timeline-toggle');
  const paintExpanded = () => {
    const expanded = !state.timelineCollapsed;
    for (const id of toggle.getAttribute('aria-controls').split(' ')) $(id).hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = `${expanded ? 'Collapse' : 'Expand'} Date window`;
    toggle.setAttribute('aria-label', toggle.title);
  };
  toggle.onclick = () => { state.timelineCollapsed = !state.timelineCollapsed; paintExpanded(); rememberSettings(); };
  paintExpanded();
  for (const field of document.querySelectorAll('.date-field')) bindDateField(field);
  bindRange($('date-range'));
  filters = createFilters($('window-filters'), preferences, changed => {
    stopPlayback();
    closePoint();
    if (changed === 'track') paint();
    refresh();
  }, rememberSettings);
  for (const id of ['date-start', 'date-end']) $(id).onchange = () => {
    stopPlayback();
    const {min, max} = historyRange(), start = parseDay($('date-start').value), end = parseDay($('date-end').value) + DAY - 1;
    if (start >= min && end <= max && start <= end) { setDates(start, end); rememberSettings(); return; }
    status('Choose an ordered date range within your imported history.', true);
    syncDates();
  };
  for (const edge of ['start', 'end']) {
    const input = $(`range-${edge}`);
    input.oninput = () => {
      stopPlayback();
      const {min, max} = historyRange(), next = dragWindow(state.start, state.end, min, max, min + input.value * DAY, edge, state.period);
      if (next.start === state.start && next.end === state.end) { syncDates(); return; }
      setDates(next.start, next.end, state.period, CALENDAR_PERIODS.includes(state.period) ? new Date(next.start).getUTCDate() : state.periodDay);
    };
    input.onchange = rememberSettings;
  }
  onChoose($('periods'), period => {
    stopPlayback();
    // Clicking the active period again unlocks the window without moving it.
    if (period !== 'all' && period === state.period) setDates(state.start, state.end);
    else {
      const {min, max} = historyRange(), next = resizeWindow(state.start, period, min, max);
      setDates(next.start, next.end, period, CALENDAR_PERIODS.includes(period) ? new Date(next.start).getUTCDate() : null);
    }
    rememberSettings();
  });
  $('period-back').onclick = () => { stopPlayback(); moveWindow(-1); };
  $('period-forward').onclick = () => { stopPlayback(); moveWindow(1); };
  $('play').onclick = togglePlayback;

  const histogram = $('histogram'), bars = histogram.children;
  histogram.onclick = ({target}) => {
    const range = state.result?.histogramRanges[[...bars].indexOf(target)];
    if (!range) return;
    stopPlayback();
    setDates(range.start, range.end);
    rememberSettings();
  };
  histogram.onkeydown = event => {
    const current = [...bars].indexOf(event.target);
    const next = {ArrowLeft: Math.max(0, current - 1), ArrowRight: Math.min(bars.length - 1, current + 1), Home: 0, End: bars.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    bars[next].focus();
  };
  histogram.onfocusin = ({target}) => { for (const bar of bars) bar.tabIndex = bar === target ? 0 : -1; };
  // The worker sizes histogram bins to the pixels available.
  new ResizeObserver(([{contentRect}]) => {
    const width = Math.floor(contentRect.width);
    if (!width || width === histogramWidth) return;
    histogramWidth = width;
    refresh();
  }).observe(histogram);
}
function bindDrop() {
  const overlay = $('drop-overlay'), hasFiles = event => event.dataTransfer.types.includes('Files');
  let depth = 0;
  addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth++;
    overlay.hidden = false;
  });
  addEventListener('dragover', event => { if (hasFiles(event)) event.preventDefault(); });
  addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    overlay.hidden = depth === 0;
  });
  addEventListener('drop', event => {
    event.preventDefault();
    depth = 0;
    overlay.hidden = true;
    importFiles([...event.dataTransfer.files]);
  });
}
function bindMap() {
  const canvas = map.getCanvas(), container = map.getContainer(), actions = $('map-actions');
  map.addControl(new mapLibrary.NavigationControl({visualizePitch: true}), 'top-right');
  map.addControl({onAdd: () => actions, onRemove: () => actions.remove()}, 'top-right');
  attributionControl = new mapLibrary.AttributionControl({compact: false});
  map.addControl(attributionControl, 'bottom-right');
  Object.assign(container.querySelector('.maplibregl-ctrl-compass'), {ariaLabel: 'Reset rotation and tilt', title: 'Reset rotation and tilt'});
  // Panels sit above the provider credit, whatever its height.
  new ResizeObserver(([{contentRect}]) => $('app').style.setProperty('--attribution', `${contentRect.height}px`)).observe(container.querySelector('.maplibregl-ctrl-bottom-right'));

  map.on('style.load', installLayers);
  map.on('moveend', refresh);
  map.on('moveend', refreshAttribution);
  map.on('zoomend', paintAccuracy);
  for (const layer of ['history-dots', 'history-places', 'history-hex']) {
    map.on('mouseenter', layer, () => { if (!state.importing && !placeHistory.drawing) canvas.style.cursor = 'pointer'; });
    map.on('mouseleave', layer, () => { if (!placeHistory.drawing) canvas.style.cursor = ''; });
  }
  let failures = 0;
  map.on('error', ({error}) => {
    if (/source|tile|fetch|network|load/i.test(error?.message ?? '') && ++failures >= 3) mapError('Some map tiles could not load. Your history is still available. Try another base map.');
  });
  map.on('click', event => {
    if (state.importing || !state.report || placeHistory.handleClick(event)) return;
    const layer = {hex: 'history-hex', points: 'history-dots', places: 'history-places'}[state.mode];
    if (!layer || !map.getLayer(layer)) return;
    const [hit] = map.queryRenderedFeatures(event.point, {layers: [layer]});
    closePoint();
    if (!hit) return;
    if (state.mode === 'points') { requestPoint(hit.properties.index, event.lngLat.lng); return; }
    if (state.mode === 'places') {
      if (!String(hit.properties.cell).startsWith('place:') || !Number.isFinite(Number(hit.properties.areaRadius))) return;
      const [lon, lat] = hit.geometry.coordinates;
      const area = accuracyCircle([lon, lat], Number(hit.properties.areaRadius)).features[0];
      placeHistory.select(area, 'Selected place'); return;
    }
    // Rendered polygons may be tile-clipped. Inspect the original cell.
    const cell = state.result?.density?.features.find(({properties}) => properties.cell === hit.properties.cell);
    if (cell) placeHistory.select(cell, 'Selected hexagon');
  });
  $('draw-area').addEventListener('click', closePoint);
}
async function init() {
  bindSettings();
  bindTimeline();
  addEventListener('pagehide', rememberSettings);
  bindDrop();
  paint();
  setImporting(true, 'Loading map…');
  try {
    mapLibrary = await import(MAPLIBRE);
    mapLibrary.addProtocol('yandex-tiles', createYandexTileLoader());
    map = new mapLibrary.Map({
      container: 'map', center: [13.4, 52.5], zoom: 10, maxZoom: 20, attributionControl: false, canvasContextAttributes: {antialias: true},
      style: {version: 8, sources: {}, layers: [{id: 'background', type: 'background', paint: {'background-color': '#15171d'}}]},
    });
    nativeMaps = createNativeMaps(map, $('app'), async message => {
      await selectBasemap('dark');
      status(message, true);
    });
    placeHistory = createPlaceHistory({map, report: () => state.report, options: currentOptions, send: message => worker.postMessage(message), status, selectDates, preferences: state.placeView, changed: rememberSettings});
    bindMap();
    createWorker();
    setImporting(false);
    // Personal imports are never persisted, so every visit starts empty.
    await selectBasemap(state.basemap);
    if (state.mapGroup) showMapGroup(state.mapGroup);
  } catch (error) {
    setImporting(false);
    status(`The map could not start. Check WebGL support and your connection, then reload. ${error.message}`, true, true);
  }
}
init();
