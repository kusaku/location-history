import {DAY, DEFAULT_OUTLIER_TOLERANCE, MAX_POINTS} from './data.mjs?v=46';
import {resizeWindow} from './timeline.mjs?v=47';

const STORAGE_KEY = 'location-history.settings.v1';
export const RADIUS_MIN = Object.freeze({heat: 8, hex: 2, points: 8, route: 8, places: 25, frequent: 25});
export const radiusLimits = mode => ['places', 'frequent'].includes(mode) ? [25, 500, 25] : [RADIUS_MIN[mode], 60, 1];
const VIEW_DEFAULTS = Object.freeze({metric: 'records', palette: 'ember', radius: 24, intensity: 1, opacity: .85});
const DEFAULTS = Object.freeze({basemap: 'dark', mapGroup: null, settingsOpen: null, selections: null, mode: 'heat', hourStart: 0, hourEnd: 24, accuracy: 0, accuracyMin: 0, accuracyUnknown: true, speedMin: null, speedMax: null, speedUnknown: true, altitudeMin: null, altitudeMax: null, altitudeUnknown: true, excludeOutliers: false, outlierTolerance: DEFAULT_OUTLIER_TOLERANCE, trackMode: 'off', driftWindow: 60, period: 'all', periodDay: null, dateRange: null, timelineCollapsed: false});

function validatedSettings(input, availableMaps) {
  const settings = {...DEFAULTS, views: Object.fromEntries(Object.keys(RADIUS_MIN).map(mode => [mode, {...VIEW_DEFAULTS}])), basemap: availableMaps.includes(DEFAULTS.basemap) ? DEFAULTS.basemap : availableMaps[0]};
  settings.views.route.lineWidth = 1.5;
  settings.views.route.smooth = false;
  settings.views.points.colorBy = settings.views.route.colorBy = 'time';
  settings.views.places.radius = settings.views.frequent.radius = 100;
  settings.views.places.metric = 'time';
  settings.views.places.minStay = 5;
  settings.views.frequent.lineWidth = 6;
  settings.placeView = {allDates: false, tab: 'calendar', calendarView: 'year', calendarMetric: 'count', calendarAnchor: null, stays: {key: 'start', direction: -1}, daily: {key: 'start', direction: -1}};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return settings;
  if (typeof input.timelineCollapsed === 'boolean') settings.timelineCollapsed = input.timelineCollapsed;
  if (typeof input.settingsOpen === 'boolean') settings.settingsOpen = input.settingsOpen;
  if (['roads', 'terrain', 'satellite', 'hybrid', 'dark'].includes(input.mapGroup)) settings.mapGroup = input.mapGroup;
  const selections = input.selections;
  if (selections && typeof selections.context === 'string' && /^[a-f0-9]{64}$/.test(selections.context)) {
    const choice = (value, min, max) => Array.isArray(value) && value.every(id => Number.isInteger(id) && id >= min && id <= max) ? [...new Set(value)].sort((a, b) => a - b) : null;
    settings.selections = {context: selections.context, device: choice(selections.device, 0, MAX_POINTS - 1), source: choice(selections.source, -1, 6)};
  }
  const place = input.placeView;
  if (place && typeof place === 'object' && !Array.isArray(place)) {
    if (typeof place.allDates === 'boolean') settings.placeView.allDates = place.allDates;
    for (const [key, values] of Object.entries({tab: ['calendar', 'visits', 'daily'], calendarView: ['year', 'quarter', 'month', 'week', 'day'], calendarMetric: ['count', 'minutes']})) if (values.includes(place[key])) settings.placeView[key] = place[key];
    if (Number.isInteger(place.calendarAnchor) && Math.abs(place.calendarAnchor) < 8.64e15 && place.calendarAnchor % DAY === 0) settings.placeView.calendarAnchor = place.calendarAnchor;
    for (const [key, columns] of [['stays', ['start', 'end', 'count', 'minutes']], ['daily', ['start', 'count', 'minutes']]]) {
      if (columns.includes(place[key]?.key)) settings.placeView[key].key = place[key].key;
      if ([1, -1].includes(place[key]?.direction)) settings.placeView[key].direction = place[key].direction;
    }
  }
  for (const [key, values] of Object.entries({basemap: availableMaps, mode: Object.keys(RADIUS_MIN), period: ['all', '1', '7', '30', '90', '365', null]})) {
    if (values.includes(input[key])) settings[key] = input[key];
  }
  for (const [minKey, maxKey, lower, upper, unknown] of [['accuracyMin', 'accuracy', 0, 1e6, 'accuracyUnknown'], ['speedMin', 'speedMax', 0, 1000, 'speedUnknown'], ['altitudeMin', 'altitudeMax', -1e6, 1e6, 'altitudeUnknown']]) {
    for (const key of [minKey, maxKey]) if (Number.isFinite(input[key]) && input[key] >= lower && input[key] <= upper) settings[key] = input[key];
    if (settings[maxKey] !== null && !(maxKey === 'accuracy' && settings[maxKey] === 0) && settings[minKey] !== null && settings[minKey] > settings[maxKey]) { settings[minKey] = DEFAULTS[minKey]; settings[maxKey] = DEFAULTS[maxKey]; }
    if (typeof input[unknown] === 'boolean') settings[unknown] = input[unknown];
  }
  for (const [mode, view] of Object.entries(settings.views)) {
    // Older preferences had one shared set; migrate it into independent copies.
    const source = input.views && typeof input.views === 'object' && !Array.isArray(input.views) ? input.views[mode] : ['places', 'frequent'].includes(mode) ? null : input;
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    if (['points', 'route'].includes(mode) && ['time', 'speed', 'altitude'].includes(source.colorBy)) view.colorBy = source.colorBy;
    if (mode === 'route' && typeof source.smooth === 'boolean') view.smooth = source.smooth;
    for (const [key, values] of Object.entries({metric: mode === 'places' ? ['visits', 'time'] : ['records', 'days', 'time'], palette: ['ember', 'ocean', 'spectral', 'viridis', 'lava']})) if (values.includes(source[key])) view[key] = source[key];
    const sliders = [['radius', ...radiusLimits(mode)], ['intensity', .2, 3, .1], ['opacity', .1, 1, .05]];
    if (mode === 'places') sliders.push(['minStay', 1, 120, 1]);
    if (mode === 'route' || mode === 'frequent') sliders.push(['lineWidth', .5, 10, .5]);
    for (const [key, min, max, step] of sliders) {
      const value = source[key];
      if (Number.isFinite(value) && value >= min && value <= max && Math.abs((value - min) / step - Math.round((value - min) / step)) < 1e-8) view[key] = value;
    }
  }
  for (const [key, min, max, step] of [['hourStart', 0, 23, 1], ['hourEnd', 1, 24, 1]]) {
    const value = input[key];
    if (!Number.isFinite(value) || value < min || value > max) continue;
    const steps = (value - min) / step;
    if (Math.abs(steps - Math.round(steps)) < 1e-8) settings[key] = value;
  }
  // Older preferences stored outlier settings as jump settings or a filter mask;
  // keep only the outlier choice, since removed exclusions must never stay active.
  const exclude = input.excludeOutliers ?? input.excludeJumps, tolerance = input.outlierTolerance ?? input.jumpTolerance;
  settings.excludeOutliers = typeof exclude === 'boolean' ? exclude : Number.isInteger(input.exclude) && input.exclude >= 0 && input.exclude <= 15 && Boolean(input.exclude & 2);
  settings.trackMode = ['off', 'outliers', 'drift'].includes(input.trackMode) ? input.trackMode : settings.excludeOutliers ? 'outliers' : 'off';
  settings.excludeOutliers = settings.trackMode !== 'off';
  if (Number.isInteger(input.driftWindow) && input.driftWindow >= 15 && input.driftWindow <= 600) settings.driftWindow = input.driftWindow;
  if (Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= 200) settings.outlierTolerance = tolerance;
  if (settings.hourStart >= settings.hourEnd) { settings.hourStart = 0; settings.hourEnd = 24; }
  const range = input.dateRange;
  if (Array.isArray(range) && range.length === 2 && range.every(value => Number.isInteger(value) && Math.abs(value) < 8.64e15) && range[0] <= range[1] && range[0] % DAY === 0 && (range[1] + 1) % DAY === 0) settings.dateRange = [...range];
  if (settings.period === null && !settings.dateRange) settings.period = 'all';
  if (['30', '90', '365'].includes(settings.period) && Number.isInteger(input.periodDay) && input.periodDay >= 1 && input.periodDay <= 31) settings.periodDay = input.periodDay;
  return settings;
}

export function loadSettings(availableMaps, storage) {
  try {
    return validatedSettings(JSON.parse((storage ?? globalThis.localStorage).getItem(STORAGE_KEY)), availableMaps);
  } catch { return validatedSettings(null, availableMaps); }
}

export function saveSettings(input, availableMaps, storage) {
  // Explicitly allowlist preferences: never serialize history, camera or API keys.
  const settings = validatedSettings(input, availableMaps);
  try { (storage ?? globalThis.localStorage).setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* Storage may be blocked or full; the app still works. */ }
  return settings;
}

export function dateSelection(settings, min, max) {
  min = Math.floor(min / DAY) * DAY;
  max = Math.floor(max / DAY) * DAY + DAY - 1;
  if (settings.dateRange) {
    const start = Math.max(min, settings.dateRange[0]), end = Math.min(max, settings.dateRange[1]);
    if (start <= end) {
      const period = settings.period && settings.period !== 'all' ? settings.period : start === min && end === max ? 'all' : null;
      return {start, end, period, periodDay: start === settings.dateRange[0] ? settings.periodDay : null};
    }
  }
  const period = settings.period ?? 'all';
  return {...resizeWindow(min, period, min, max), period, periodDay: null};
}
