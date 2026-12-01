import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSettings, saveSettings, dateSelection, RADIUS_MIN} from '../js/settings.mjs';
import {DAY} from '../js/data.mjs';

const maps = ['google', 'dark', 'yandex', 'google-satellite'];
function memoryStorage(value = null) {
  return {key: null, value, getItem(key) { this.key = key; return this.value; }, setItem(key, value) { this.key = key; this.value = value; }};
}

test('new visitors default to OpenFreeMap Midnight, with an available-provider fallback', () => {
  assert.equal(loadSettings(maps, memoryStorage()).basemap, 'dark');
  assert.equal(loadSettings(['dark', 'osm'], memoryStorage()).basemap, 'dark');
  assert.equal(loadSettings(['google', 'osm'], memoryStorage()).basemap, 'google');
  assert.equal(loadSettings(['osm'], memoryStorage()).basemap, 'osm');
  const saved = loadSettings(maps, memoryStorage(JSON.stringify({basemap: 'azure-hybrid', mapGroup: 'hybrid', mode: 'points'})));
  assert.equal(saved.basemap, 'dark');
  assert.equal(saved.mode, 'points');
});

test('track quality migrates the old toggle, persists its allowance and rejects invalid thresholds', () => {
  const storage = memoryStorage();
  for (const outlierTolerance of [0, 5, 15, 35.5, 200]) {
    saveSettings({excludeOutliers: true, outlierTolerance}, maps, storage);
    const result = loadSettings(maps, storage);
    assert.equal(result.excludeOutliers, true); assert.equal(result.outlierTolerance, outlierTolerance);
  }
  for (const outlierTolerance of [-1, 201, '15', null, Infinity, NaN]) assert.equal(saveSettings({outlierTolerance}, maps, storage).outlierTolerance, 15);
  assert.equal(saveSettings({excludeOutliers: true}, maps, storage).outlierTolerance, 15);
});

test('display, map and filter preferences survive a storage round trip', () => {
  const storage = memoryStorage();
  const input = {...loadSettings(maps, storage), basemap: 'google-satellite', mode: 'hex', hourStart: 8, hourEnd: 19, accuracy: 500, period: '1', periodDay: null, dateRange: [4 * DAY, 5 * DAY - 1], timelineCollapsed: true};
  input.views.heat = {metric: 'time', palette: 'spectral', radius: 39, intensity: 1.7, opacity: .65};
  input.views.hex = {metric: 'days', palette: 'ocean', radius: 2, intensity: 2, opacity: .5};
  input.views.points.radius = 32;
  input.views.route.opacity = .6;
  saveSettings(input, maps, storage);
  assert.equal(storage.key, 'location-history.settings.v1');
  assert.deepEqual(loadSettings(maps, storage), input);
});

test('all six views, measurement filters, panels and place display settings survive reload', () => {
  const storage = memoryStorage(), input = loadSettings(maps, storage);
  Object.assign(input, {mode: 'places', basemap: 'google-satellite', mapGroup: 'terrain', settingsOpen: false,
    hourStart: 2, hourEnd: 20, accuracyMin: 10, accuracy: 500, accuracyUnknown: false,
    speedMin: 3, speedMax: 100, speedUnknown: false, altitudeMin: -10, altitudeMax: 2500, altitudeUnknown: false,
    trackMode: 'drift', excludeOutliers: true, driftWindow: 120, outlierTolerance: 25.5,
    period: '90', periodDay: 29, dateRange: [4 * DAY, 94 * DAY - 1], timelineCollapsed: true,
    selections: {context: 'a'.repeat(64), device: [0, 2], source: [-1, 1, 4]},
    placeView: {allDates: true, tab: 'visits', calendarView: 'quarter', calendarMetric: 'minutes', calendarAnchor: Date.UTC(2024, 6, 14), stays: {key: 'count', direction: 1}, daily: {key: 'minutes', direction: -1}},
  });
  for (const [mode, values] of Object.entries({
    heat: {metric: 'days', radius: 30, intensity: 2, opacity: .5, palette: 'spectral'},
    hex: {metric: 'time', radius: 2, intensity: 1.5, opacity: .6, palette: 'ocean'},
    points: {radius: 32, colorBy: 'altitude', opacity: .7, palette: 'viridis'},
    route: {colorBy: 'speed', smooth: true, lineWidth: 2.5, opacity: .8, palette: 'lava'},
    places: {radius: 125, minStay: 17, metric: 'visits', opacity: .9, palette: 'ocean'},
    frequent: {radius: 200, lineWidth: 7, opacity: .4, palette: 'spectral'},
  })) Object.assign(input.views[mode], values);
  saveSettings(input, maps, storage);
  assert.deepEqual(loadSettings(maps, storage), input);
});

test('saved selection profiles preserve none and validate ids without retaining dataset details', () => {
  const storage = memoryStorage(), context = 'b'.repeat(64);
  const saved = saveSettings({selections: {context, device: [], source: [], files: ['private.json'], points: [[13, 52]]}}, maps, storage);
  assert.deepEqual(saved.selections, {context, device: [], source: []});
  assert.deepEqual(loadSettings(maps, storage).selections, saved.selections);
  assert.ok(!storage.value.includes('private.json'));
  assert.deepEqual(saveSettings({selections: {context, device: [2, 0, 2], source: [4, -1, 1, -1]}}, maps, storage).selections, {context, device: [0, 2], source: [-1, 1, 4]});
  assert.deepEqual(saveSettings({selections: {context, device: [-1], source: [7]}}, maps, storage).selections, {context, device: null, source: null});
  for (const context of ['', 'wrong', {}, {toString: null}, null]) assert.equal(saveSettings({selections: {context}}, maps, storage).selections, null);
});

test('invalid place preferences fall back independently and exclude selected coordinates', () => {
  const saved = saveSettings({settingsOpen: 'true', mapGroup: 'unknown', placeView: {
    allDates: true, tab: 'unknown', calendarView: 'week', calendarMetric: 'unknown', calendarAnchor: DAY + 1,
    stays: {key: 'minutes', direction: 0}, daily: {key: 'unknown', direction: 1}, area: {coordinates: [[13, 52]]},
  }}, maps, memoryStorage());
  assert.equal(saved.settingsOpen, null); assert.equal(saved.mapGroup, null);
  assert.deepEqual(saved.placeView, {allDates: true, tab: 'calendar', calendarView: 'week', calendarMetric: 'count', calendarAnchor: null, stays: {key: 'minutes', direction: -1}, daily: {key: 'start', direction: 1}});
});

test('storage excludes imported history, map position, credentials and unknown fields', () => {
  const storage = memoryStorage();
  const defaults = loadSettings(maps, storage);
  saveSettings({...defaults, report: {files: ['private.json']}, result: {points: [[13, 52]]}, start: 1, end: 2, center: [13, 52], zoom: 12, bearing: 10, pitch: 20, apiKey: 'private-key', views: {...defaults.views, heat: {...defaults.views.heat, points: [[13, 52]], apiKey: 'private-key'}}}, maps, storage);
  assert.deepEqual(JSON.parse(storage.value), defaults);
});

test('invalid and obsolete values fall back independently without losing valid preferences', () => {
  const storage = memoryStorage(JSON.stringify({basemap: 'removed-provider', mode: 'unknown', metric: 'days', palette: '__proto__', radius: 1e9, intensity: '2', opacity: .64, accuracy: -25, period: '999', dateRange: [0, 4], hourStart: 23, hourEnd: 2, timelineCollapsed: 'true'}));
  const expected = loadSettings(maps, memoryStorage());
  for (const mode of ['heat', 'hex', 'points', 'route']) expected.views[mode].metric = 'days';
  assert.deepEqual(loadSettings(maps, storage), expected);
  const invalidRange = saveSettings({period: null, dateRange: [DAY, 0], radius: NaN, intensity: Infinity}, maps, storage);
  assert.equal(invalidRange.dateRange, null);
  assert.equal(invalidRange.period, 'all');
  assert.equal(saveSettings({metric: 'time', radius: {valueOf: null, toString: null}}, maps, storage).views.heat.metric, 'time');
});

test('legacy shared preferences migrate to independent mode settings', () => {
  const legacy = {metric: 'days', palette: 'ocean', radius: 39, intensity: 1.7, opacity: .65};
  const settings = loadSettings(maps, memoryStorage(JSON.stringify(legacy)));
  for (const mode of ['heat', 'hex', 'points', 'route']) assert.deepEqual(settings.views[mode], {...legacy, ...(['points', 'route'].includes(mode) ? {colorBy: 'time'} : {}), ...(mode === 'route' ? {lineWidth: 1.5, smooth: false} : {})});
  assert.deepEqual(settings.views.places, loadSettings(maps, memoryStorage()).views.places);
  assert.deepEqual(settings.views.frequent, loadSettings(maps, memoryStorage()).views.frequent);
  settings.views.heat.radius = 50;
  assert.equal(settings.views.hex.radius, 39);
  assert.equal(settings.views.points.radius, 39);
  assert.equal(loadSettings(maps, memoryStorage()).views.heat.radius, 24);
});

test('places and frequent routes retain independent metre ranges, visit sizing and line thickness', () => {
  const storage = memoryStorage(), settings = loadSettings(maps, storage);
  settings.mode = 'places'; settings.views.places.radius = 150; settings.views.places.metric = 'visits'; settings.views.places.minStay = 15;
  settings.views.frequent.radius = 75; settings.views.frequent.lineWidth = 3;
  saveSettings(settings, maps, storage);
  assert.deepEqual(loadSettings(maps, storage), settings);
  assert.equal(saveSettings({views: {places: {radius: 26, metric: 'days'}}}, maps, storage).views.places.radius, 100);
  assert.equal(saveSettings({views: {places: {metric: 'days'}}}, maps, storage).views.places.metric, 'time');
  assert.equal(settings.views.heat.radius, 24); assert.equal(settings.views.route.lineWidth, 1.5);
  for (const minStay of [1, 5, 120]) assert.equal(saveSettings({views: {places: {minStay}}}, maps, storage).views.places.minStay, minStay);
  for (const minStay of [0, -1, 121, 1.5, '15', null, NaN]) assert.equal(saveSettings({views: {places: {minStay}}}, maps, storage).views.places.minStay, 5);
  assert.ok(!('minStay' in settings.views.frequent));
});

test('each mode validates its own fields and hexagons support smaller cells', () => {
  const settings = saveSettings({views: {
    heat: {radius: 2, opacity: .6, intensity: 1.05},
    hex: {radius: 2, opacity: .64, palette: 'ocean', metric: 'time'},
    points: {radius: 2, intensity: 1.5},
    route: ['invalid']
  }}, maps, memoryStorage());
  assert.equal(settings.views.heat.radius, 24);
  assert.equal(settings.views.points.radius, 24);
  assert.equal(settings.views.hex.radius, RADIUS_MIN.hex);
  assert.equal(settings.views.heat.opacity, .6);
  assert.equal(settings.views.hex.opacity, .85);
  assert.equal(settings.views.heat.intensity, 1);
  assert.equal(settings.views.points.intensity, 1.5);
  assert.equal(settings.views.hex.palette, 'ocean');
  assert.equal(settings.views.hex.metric, 'time');
  assert.deepEqual(settings.views.route, loadSettings(maps, memoryStorage()).views.route);
});

test('journey smoothing is opt-in, persisted and isolated from other modes', () => {
  const storage = memoryStorage(), input = loadSettings(maps, storage);
  assert.equal(input.views.route.smooth, false);
  input.views.route.smooth = true;
  saveSettings(input, maps, storage);
  assert.equal(loadSettings(maps, storage).views.route.smooth, true);
  for (const smooth of [1, 'true', null, {}, []]) assert.equal(saveSettings({views: {route: {smooth}}}, maps, storage).views.route.smooth, false);
  const result = saveSettings({views: {points: {smooth: true}, heat: {smooth: true}}}, maps, storage);
  assert.equal(result.views.points.smooth, undefined); assert.equal(result.views.heat.smooth, undefined);
});

test('Points and Journeys remember independent validated colour choices, defaulting to time', () => {
  const storage = memoryStorage(), input = loadSettings(maps, storage);
  input.views.points.colorBy = 'speed';
  saveSettings(input, maps, storage);
  const saved = loadSettings(maps, storage);
  assert.equal(saved.views.points.colorBy, 'speed'); assert.equal(saved.views.route.colorBy, 'time');
  assert.equal(saved.views.heat.colorBy, undefined);
  saved.views.route.colorBy = 'speed'; saved.views.points.colorBy = 'invalid';
  saveSettings(saved, maps, storage);
  assert.equal(loadSettings(maps, storage).views.route.colorBy, 'speed');
  assert.equal(loadSettings(maps, storage).views.points.colorBy, 'time');
  saved.views.points.colorBy = 'altitude'; saveSettings(saved, maps, storage);
  assert.equal(loadSettings(maps, storage).views.points.colorBy, 'altitude');
});

test('malformed storage and storage failures never prevent loading or changing settings', () => {
  const defaults = loadSettings(maps, memoryStorage());
  for (const value of ['{broken', 'null', '[]', 'false', '42', '"text"']) assert.deepEqual(loadSettings(maps, memoryStorage(value)), defaults);
  const blocked = {getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); }};
  assert.deepEqual(loadSettings(maps, blocked), defaults);
  assert.equal(saveSettings({mode: 'route'}, maps, blocked).mode, 'route');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, get() { throw new Error('SecurityError'); }});
    assert.deepEqual(loadSettings(maps), defaults);
    assert.equal(saveSettings({palette: 'spectral'}, maps).views.heat.palette, 'spectral');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('date filters restore after import, bounded to the newly opened history', () => {
  const storage = memoryStorage();
  const settings = saveSettings({period: null, dateRange: [4 * DAY, 9 * DAY - 1]}, maps, storage);
  assert.deepEqual(dateSelection(settings, 2 * DAY + 5000, 12 * DAY), {start: 4 * DAY, end: 9 * DAY - 1, period: null, periodDay: null});
  assert.deepEqual(dateSelection(settings, 6 * DAY, 10 * DAY), {start: 6 * DAY, end: 9 * DAY - 1, period: null, periodDay: null});
  assert.deepEqual(dateSelection(settings, 20 * DAY, 25 * DAY), {start: 20 * DAY, end: 26 * DAY - 1, period: 'all', periodDay: null});
  assert.deepEqual(dateSelection(saveSettings({period: '1', dateRange: [4 * DAY, 5 * DAY - 1]}, maps, storage), 20 * DAY, 25 * DAY), {start: 20 * DAY, end: 21 * DAY - 1, period: '1', periodDay: null});
  assert.deepEqual(dateSelection(saveSettings({period: '30'}, maps, storage), 20 * DAY, 25 * DAY), {start: 20 * DAY, end: 26 * DAY - 1, period: '30', periodDay: null});
  assert.deepEqual(dateSelection(saveSettings({period: 'all', dateRange: [4 * DAY, 5 * DAY - 1]}, maps, storage), 2 * DAY, 12 * DAY), {start: 4 * DAY, end: 5 * DAY - 1, period: null, periodDay: null});
  assert.deepEqual(dateSelection(settings, 5 * DAY, 7 * DAY), {start: 5 * DAY, end: 8 * DAY - 1, period: 'all', periodDay: null});
  assert.deepEqual(dateSelection(saveSettings({period: 'all', dateRange: null}, maps, storage), 2 * DAY, 12 * DAY), {start: 2 * DAY, end: 13 * DAY - 1, period: 'all', periodDay: null});
});

test('calendar navigation retains its preferred day across reloads and validates stored anchors', () => {
  const storage = memoryStorage();
  const min = Date.parse('2024-01-01T00:00:00Z'), max = Date.parse('2025-01-01T00:00:00Z');
  const settings = saveSettings({period: '30', periodDay: 31, dateRange: [Date.parse('2024-02-29T00:00:00Z'), Date.parse('2024-03-31T00:00:00Z') - 1]}, maps, storage);
  assert.equal(loadSettings(maps, storage).periodDay, 31);
  assert.equal(dateSelection(settings, min, max).periodDay, 31);
  for (const periodDay of [0, 32, '31', Infinity, 1.5]) assert.equal(saveSettings({...settings, periodDay}, maps, storage).periodDay, null);
  assert.equal(saveSettings({...settings, period: 'all'}, maps, storage).periodDay, null);
});

test('outlier preference migrates old jump settings and masks without retaining removed exclusions', () => {
  const storage = memoryStorage();
  for (let exclude = 0; exclude < 16; exclude++) {
    const saved = saveSettings({exclude, area: {coordinates: [[13, 52]]}, place: {first: 123}}, maps, storage);
    assert.equal(loadSettings(maps, storage).excludeOutliers, Boolean(exclude & 2));
    assert.equal('exclude' in saved, false);
    assert.equal('area' in saved, false); assert.equal('place' in saved, false);
  }
  for (const exclude of [-1, 16, 1.5, '3', null]) assert.equal(saveSettings({exclude}, maps, storage).excludeOutliers, false);
  for (const excludeOutliers of [true, false]) assert.equal(saveSettings({exclude: 15, excludeOutliers}, maps, storage).excludeOutliers, excludeOutliers);
  for (const excludeOutliers of ['true', 1, null]) assert.equal(saveSettings({excludeOutliers}, maps, storage).excludeOutliers, false);
  const legacy = saveSettings({excludeJumps: true, jumpTolerance: 40}, maps, storage);
  assert.equal(legacy.trackMode, 'outliers'); assert.equal(legacy.outlierTolerance, 40);
  assert.equal('excludeJumps' in legacy, false); assert.equal('jumpTolerance' in legacy, false);
});

test('journey thickness is independent, bounded and persisted with quarter windows', () => {
  const storage = memoryStorage();
  const settings = loadSettings(maps, storage);
  settings.views.route.lineWidth = 4.5;
  settings.views.heat.intensity = 2;
  Object.assign(settings, {period: '90', periodDay: 31, excludeOutliers: true, trackMode: 'outliers'});
  saveSettings(settings, maps, storage);
  assert.deepEqual(loadSettings(maps, storage), settings);
  assert.equal(settings.views.hex.intensity, 1);
  for (const lineWidth of [0, 10.5, 1.1, '3', null, Infinity]) {
    assert.equal(saveSettings({views: {route: {lineWidth}}}, maps, storage).views.route.lineWidth, 1.5);
  }
  assert.equal(saveSettings({views: {route: {lineWidth: .5}}}, maps, storage).views.route.lineWidth, .5);
  assert.equal(saveSettings({views: {route: {lineWidth: 10}}}, maps, storage).views.route.lineWidth, 10);
});

test('all six accuracy choices and Week windows survive reloads', () => {
  const storage = memoryStorage();
  for (const accuracy of [0, 10, 50, 100, 500, 1000]) {
    saveSettings({accuracy, period: '7', dateRange: [DAY, 8 * DAY - 1]}, maps, storage);
    const saved = loadSettings(maps, storage);
    assert.equal(saved.accuracy, accuracy); assert.equal(saved.period, '7');
    assert.deepEqual(saved.dateRange, [DAY, 8 * DAY - 1]);
  }
});
