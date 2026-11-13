import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaceHistory, createPlaceTable, createPlaceCalendar, placeCalendarPeriod} from '../js/place-history.mjs';
const area = {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]]}};
class Element {
  hidden = false; disabled = false; textContent = ''; style = {setProperty(key, value) { this[key] = String(value); }}; children = []; dataset = {}; attributes = {};
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  focus() { this.focused = true; this.onfocus?.(); }
  click() { this.onclick?.(); }
  addEventListener(key, callback) { this[key] = callback; }
}
function fixture(history = {min: 0, max: 100000}, preferences = {}) {
  const original = globalThis.document, elements = new Map(), sources = new Map(), handlers = new Map(), sent = [], statuses = [], dates = [];
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  globalThis.document = {getElementById: get, createElement: () => new Element(), addEventListener: (name, fn) => handlers.set(`document:${name}`, fn)};
  get('place-scope').children = ['window', 'all'].map(scope => { const button = new Element(); button.dataset.scope = scope; button.setAttribute('aria-pressed', String(scope === 'window')); return button; });
  get('place-views').children = ['calendar', 'visits', 'daily'].map((view, i) => { const button = get(['place-tab-calendar', 'place-visits-label', 'place-daily-label'][i]); button.dataset.view = view; return button; });
  get('place-calendar-view').value = 'year';
  const canvas = new Element(); let zoom = true;
  const map = {
    getSource: key => sources.get(key),
    addSource(key) { sources.set(key, {setData(value) { this.data = value; }}); }, addLayer() {},
    getCanvas: () => canvas, doubleClickZoom: {isEnabled: () => zoom, enable: () => { zoom = true; }, disable: () => { zoom = false; }},
    on: (name, fn) => handlers.set(name, fn), project: coordinates => ({x: coordinates[0] * 100, y: coordinates[1] * 100}), getCenter: () => ({lng: 1, lat: 1})
  };
  const options = {start: 0, end: 1000, hourStart: 0, hourEnd: 24, accuracy: 0, excludeOutliers: true};
  const controller = createPlaceHistory({map, report: () => history, options: () => options, send: message => sent.push(message), status: (...args) => statuses.push(args), preferences, selectDates: (start, end, hour) => { dates.push([start, end]); Object.assign(options, {start, end}, hour === undefined ? {} : {hourStart: hour, hourEnd: hour + 1}); }});
  controller.install();
  return {controller, sent, get, options, canvas, handlers, sources, dates, zoom: () => zoom, statuses, cleanup: () => { globalThis.document = original; }};
}

test('place scope, active tab, calendar and table sorting restore from display preferences', () => {
  const history = {min: Date.UTC(2024, 0, 1), max: Date.UTC(2025, 0, 1)};
  const preferences = {allDates: true, tab: 'daily', calendarView: 'quarter', calendarMetric: 'minutes', calendarAnchor: Date.UTC(2024, 6, 14), stays: {key: 'count', direction: 1}, daily: {key: 'minutes', direction: -1}};
  let f = fixture(history, preferences);
  try {
    assert.equal(f.get('place-view-daily').hidden, false);
    assert.equal(f.get('place-scope').children[1].attributes['aria-pressed'], 'true');
    assert.equal(f.get('place-calendar-view').value, 'quarter');
    assert.equal(f.get('place-calendar-metric').value, 'minutes');
    f.controller.select(area, 'Test');
    f.controller.receive({id: f.sent[0].id, type: 'place', result: {count: 2, days: 1, visits: 1, minutes: 5, km: 0, first: history.min, last: history.min + 60000, stays: [{start: history.min, end: history.min + 60000, count: 2, minutes: 5}], daily: [{start: history.min, count: 2, minutes: 5}]}});
    assert.equal(f.get('place-visits-head').children[2].attributes['aria-sort'], 'ascending');
    assert.equal(f.get('place-daily-head').children[2].attributes['aria-sort'], 'descending');
    f.get('place-calendar-view').value = 'month'; f.get('place-calendar-view').onchange();
    f.get('place-calendar-metric').value = 'count'; f.get('place-calendar-metric').onchange();
    f.get('place-visits-label').click();
    f.get('place-visits-head').children[3].children[0].click();
    f.get('place-scope').children[0].click();
    const restored = JSON.parse(JSON.stringify(preferences));
    f.cleanup(); f = fixture(history, restored);
    assert.equal(f.get('place-view-visits').hidden, false);
    assert.equal(f.get('place-scope').children[0].attributes['aria-pressed'], 'true');
    assert.equal(f.get('place-calendar-view').value, 'month');
    assert.equal(f.get('place-calendar-metric').value, 'count');
    assert.deepEqual(restored.stays, {key: 'minutes', direction: -1});
  } finally { f.cleanup(); }
});

test('backward calendar navigation saves a whole UTC date and restores it after clearing rows', () => {
  const f = fixture(), preferences = {calendarView: 'month', calendarAnchor: Date.UTC(2024, 6, 14)};
  try {
    const calendar = createPlaceCalendar(() => {}, () => {}, undefined, preferences);
    const scope = {start: Date.UTC(2024, 0, 1), end: Date.UTC(2025, 0, 1)};
    calendar.setRows([], scope);
    f.get('place-calendar-previous').click();
    assert.equal(preferences.calendarAnchor, Date.UTC(2024, 5, 30));
    calendar.clear(); calendar.setRows([], scope);
    assert.equal(f.get('place-calendar-anchor').value, '2024-06-30');
  } finally { f.cleanup(); }
});
test('place requests ignore viewport changes, coalesce filter changes and discard stale selection results', () => {
  const f = fixture();
  try {
    f.options.source = 1;
    f.controller.select(area, 'Drawn area');
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].options.excludeOutliers, true);
    assert.equal(f.sent[0].options.source, 1);
    f.options.viewport = [0, 0, 10, 10]; f.controller.refresh(); assert.equal(f.sent.length, 1);
    f.options.end = 2000; f.options.source = 2; f.controller.refresh(); assert.equal(f.sent.length, 1);
    f.controller.receive({type: 'place', id: f.sent[0].id, result: {count: 99}});
    assert.equal(f.sent.length, 2); assert.equal(f.sent[1].options.end, 2000);
    assert.equal(f.sent[1].options.source, 2);
    f.controller.clear();
    f.controller.receive({type: 'place', id: f.sent[1].id, result: {count: 99}});
    assert.equal(f.get('place-history').hidden, true);
    assert.equal(f.sources.get('place-selection').data.features.length, 0);
  } finally { f.cleanup(); }
});
test('drawing supports finish, undo, keyboard input and restoration of map interactions', () => {
  const f = fixture();
  const click = (lng, lat) => ({lngLat: {lng, lat}, point: {x: lng * 100, y: lat * 100}});
  try {
    f.get('draw-area').onclick(); assert.equal(f.zoom(), false); assert.equal(f.canvas.focused, true);
    assert.equal(f.controller.handleClick(click(0, 0)), true);
    f.controller.handleClick(click(2, 0));
    f.canvas.keydown({key: ' ', preventDefault() {}});
    assert.equal(f.get('place-finish').disabled, false);
    f.get('place-undo').onclick(); assert.equal(f.get('place-finish').disabled, true);
    f.controller.handleClick(click(1, 1));
    f.get('place-finish').onclick();
    assert.equal(f.controller.drawing, false); assert.equal(f.zoom(), true); assert.equal(f.sent.length, 1);
    assert.equal(f.sources.get('place-selection').data.features[0].geometry.type, 'Polygon');
    f.get('draw-area').onclick(); f.handlers.get('document:keydown')({key: 'Escape', preventDefault() {}});
    assert.equal(f.zoom(), true); assert.equal(f.get('place-history').hidden, true);
  } finally { f.cleanup(); }
});
test('drawing rejects crossing edges and clears pending state across dataset changes', () => {
  const f = fixture();
  try {
    f.get('draw-area').onclick();
    for (const [lng, lat] of [[0, 0], [2, 2], [0, 2], [2, 0]]) f.controller.handleClick({lngLat: {lng, lat}, point: {x: lng * 100, y: lat * 100}});
    f.get('place-finish').onclick();
    assert.equal(f.sent.length, 0); assert.equal(f.controller.drawing, true); assert.match(f.statuses[0][0], /edges cross/);
    f.controller.clear(); assert.equal(f.controller.drawing, false); assert.equal(f.zoom(), true);
  } finally { f.cleanup(); }
});

test('place tables show stay dates, daily durations and select the corresponding UTC window', () => {
  const f = fixture(), day = 86_400_000;
  try {
    f.controller.select(area, 'Hexagon');
    const result = {count: 3, days: 2, visits: 1, minutes: 40, km: .425, averageSpeed: 12.34, medianSpeed: 10.5, first: day - 600000, last: day + 600000,
      stays: [{start: day - 600000, end: day + 1800000, count: 3, minutes: 40}],
      daily: [{start: day, count: 2, minutes: 30}, {start: 0, count: 1, minutes: 10}]};
    f.controller.receive({type: 'place', id: f.sent[0].id, result});
    assert.equal(f.get('place-visits-label').textContent, 'Stays · 1');
    assert.equal(f.get('place-daily-label').textContent, 'By day · 2');
    assert.equal(f.get('place-distance').textContent, '425 m');
    assert.equal(f.get('place-average-speed').textContent, '12.3 km/h');
    assert.equal(f.get('place-median-speed').textContent, '10.5 km/h');
    assert.equal(f.get('place-first').textContent, 'Thu, 1970-01-01, 23:50');
    assert.equal(f.get('place-last').textContent, 'Fri, 1970-01-02, 00:10');
    const stays = f.get('place-visits').children, daily = f.get('place-daily').children;
    assert.equal(stays.length, 1); assert.equal(stays[0].children[3].textContent, '40 min');
    assert.equal(daily.length, 2); assert.equal(daily[0].children[1].textContent, '2');
    assert.equal(daily[0].children[2].textContent, '30 min');
    stays[0].children[0].children[0].onclick();
    daily[0].children[0].children[0].onclick();
    assert.deepEqual(f.dates, [[0, 2 * day - 1], [day, 2 * day - 1]]);
    f.controller.clear();
    assert.equal(f.get('place-visits').children.length, 0); assert.equal(f.get('place-daily').children.length, 0);
  } finally { f.cleanup(); }
});

test('place metrics format crossings, kilometres and unknown speeds without claiming there is no track', () => {
  const f = fixture();
  try {
    f.controller.select(area, 'Drawn area');
    const result = {count: 0, days: 0, visits: 0, minutes: 0, km: 1.25, averageSpeed: null, medianSpeed: null, first: null, last: null, stays: [], daily: []};
    f.controller.receive({type: 'place', id: f.sent[0].id, result});
    assert.equal(f.get('place-distance').textContent, '1.3 km');
    assert.equal(f.get('place-average-speed').textContent, 'Unknown');
    assert.equal(f.get('place-median-speed').textContent, 'Unknown');
    assert.match(f.get('place-message').textContent, /track crosses/);
    assert.equal(f.get('place-results').hidden, false);
  } finally { f.cleanup(); }
});

test('stay tables sort every column across all pages and expose the oldest rows', () => {
  const f = fixture(), day = 86_400_000;
  try {
    const stays = Array.from({length: 205}, (_, i) => ({start: i * day, end: i * day + 60_000, count: i === 5 ? 5000 : i % 10, minutes: 205 - i}));
    f.controller.select(area, 'Drawn area');
    f.controller.receive({type: 'place', id: f.sent[0].id, result: {count: 205, visits: 205, days: 205, first: 0, last: 204 * day, minutes: 1000, stays, daily: stays.map(({start, count, minutes}) => ({start, count, minutes}))}});
    const cellText = (id, index = 0) => f.get(id).children[index].children[0].children[0].textContent;
    assert.equal(f.get('place-visits').children.length, 100);
    assert.equal(cellText('place-visits'), 'Fri, 1970-07-24, 00:00');
    assert.equal(f.get('place-visits-page').textContent, '1–100 of 205');
    f.get('place-visits-next').onclick(); f.get('place-visits-next').onclick();
    assert.equal(f.get('place-visits').children.length, 5);
    assert.equal(cellText('place-visits', 4), 'Thu, 1970-01-01, 00:00');
    assert.equal(f.get('place-visits-next').disabled, true);
    assert.equal(f.get('place-visits-page').textContent, '201–205 of 205');
    const headers = f.get('place-visits-head').children;
    headers[2].children[0].onclick(); // Locations: the largest count was on the last page.
    assert.equal(cellText('place-visits'), 'Tue, 1970-01-06, 00:00');
    assert.equal(headers[2].attributes['aria-sort'], 'descending');
    headers[3].children[0].onclick();
    assert.equal(cellText('place-visits'), 'Thu, 1970-01-01, 00:00');
    headers[3].children[0].onclick();
    assert.equal(cellText('place-visits'), 'Fri, 1970-07-24, 00:00');
    assert.equal(headers[3].attributes['aria-sort'], 'ascending');
    headers[1].children[0].onclick();
    assert.equal(headers[1].attributes['aria-sort'], 'descending');
    headers[0].children[0].onclick(); headers[0].children[0].onclick();
    assert.equal(cellText('place-visits'), 'Thu, 1970-01-01, 00:00');
    f.get('place-daily-head').children[1].children[0].onclick();
    assert.equal(cellText('place-daily'), 'Tue, 1970-01-06');
    f.get('place-daily-head').children[2].children[0].onclick();
    assert.equal(cellText('place-daily'), 'Thu, 1970-01-01');
    f.get('place-daily-next').onclick(); f.get('place-daily-previous').onclick();
    assert.equal(f.get('place-daily-page').textContent, '1–100 of 205');
  } finally { f.cleanup(); }
});

test('large table results format and render only the visible page', () => {
  const f = fixture(); let formatted = 0;
  try {
    const format = value => { formatted++; return String(value); };
    const table = createPlaceTable('large', [{key: 'start', label: 'Date', format}, {key: 'count', label: 'Locations', format}], () => {});
    table.setRows(Array.from({length: 10000}, (_, i) => ({start: i, count: i})));
    assert.equal(formatted, 200); assert.equal(f.get('large').children.length, 100);
    f.get('large-next').onclick(); assert.equal(formatted, 400);
    assert.equal(f.get('large-page').textContent, '101–200 of 10,000');
    table.setRows([]); assert.equal(f.get('large').children.length, 0);
    assert.equal(f.get('large-pagination').hidden, true);
  } finally { f.cleanup(); }
});

test('place calendar lays out leap days and 54-week years in UTC, preserving exact daily totals', () => {
  const f = fixture(), selected = [], day = 86_400_000;
  try {
    const calendar = createPlaceCalendar(entry => selected.push(entry), () => {}, () => leap);
    const leap = Date.UTC(2024, 1, 29);
    const rows = [{start: Date.UTC(2023, 11, 31), count: 2, minutes: 30}, {start: leap, count: 4, minutes: .5}, {start: Date.UTC(2024, 2, 1), count: 1, minutes: 10}];
    calendar.setRows(rows, {start: Date.UTC(2023, 0, 1), end: Date.UTC(2024, 11, 31)});
    assert.equal(f.get('place-calendar-year').value, 2024);
    const cells = f.get('place-calendar-days').children;
    assert.equal(cells.length, 366);
    const february = cells.find(cell => cell.dataset.date === '2024-02-29');
    assert.equal(february.style.gridRow, 5); assert.equal(february.dataset.level, 4);
    assert.match(february.title, /Thu, 2024-02-29 · 4 locations · <1 min/);
    february.onclick(); assert.deepEqual(selected, [{start: leap, end: leap + day}]);
    assert.equal(cells[0].disabled, true);
    assert.match(f.get('place-calendar-summary').textContent, /2 recorded days · 11 min/);
    f.get('place-calendar-previous').onclick();
    assert.equal(f.get('place-calendar-days').children.length, 365);
    assert.equal(f.get('place-calendar-year').value, 2023);
    assert.equal(f.get('place-calendar-previous').disabled, true);
    calendar.setRows([{start: Date.UTC(2000, 0, 1), count: 1, minutes: 1}], {start: Date.UTC(2000, 0, 1), end: Date.UTC(2000, 11, 31)});
    f.get('place-calendar-year').value = '2000'; f.get('place-calendar-year').onchange();
    assert.equal(f.get('place-calendar-chart').style['--weeks'], '54');
    assert.equal(f.get('place-calendar-months').children.length, 12);
    assert.equal(f.get('place-calendar-next').disabled, true);
    assert.deepEqual(rows.map(row => row.count), [2, 4, 1]);
  } finally { f.cleanup(); }
});

test('calendar metric, year and keyboard navigation stay bounded and never request point queries', () => {
  const f = fixture(), day = 86_400_000;
  try {
    const calendar = createPlaceCalendar(() => {});
    const rows = Array.from({length: 10000}, (_, i) => ({start: Date.UTC(2000, 0, 1) + i * day, count: i % 4 + 1, minutes: i % 8}));
    calendar.setRows(rows, {start: rows[0].start, end: rows.at(-1).start});
    assert.ok(f.get('place-calendar-days').children.length <= 366);
    f.get('place-calendar-year').value = '2000'; f.get('place-calendar-year').onchange();
    const cells = f.get('place-calendar-days').children;
    cells[0].onkeydown({key: 'ArrowRight', preventDefault() {}});
    assert.equal(cells[7].focused, true); assert.equal(cells[7].tabIndex, 0); assert.equal(cells[0].tabIndex, -1);
    f.get('place-calendar-metric').value = 'minutes'; f.get('place-calendar-metric').onchange();
    assert.equal(f.get('place-calendar-days').children[0].dataset.level, 0);
    assert.match(f.get('place-calendar-scale').title, /7 min/);
    f.get('place-calendar-year').value = '9999'; f.get('place-calendar-year').onchange();
    assert.equal(f.get('place-calendar-year').value, new Date(rows.at(-1).start).getUTCFullYear());
    assert.equal(f.get('place-calendar-next').disabled, true);
    calendar.setRows(rows.slice(0, 3), {start: rows[1].start, end: rows[2].start});
    f.get('place-calendar-year').value = '2000'; f.get('place-calendar-year').onchange();
    assert.equal(f.get('place-calendar-days').children[0].disabled, true);
    assert.match(f.get('place-calendar-days').children[0].title, /outside selected dates/);
    calendar.clear(); assert.equal(f.get('place-calendar-days').children.length, 0);
    assert.equal(f.sent.length, 0);
  } finally { f.cleanup(); }
});

test('place views switch with tabs and keyboard without recomputing the selection', () => {
  const f = fixture();
  try {
    f.controller.select(area, 'Drawn area');
    const tabs = f.get('place-views').children;
    tabs[1].onclick();
    assert.equal(f.get('place-view-calendar').hidden, true);
    assert.equal(f.get('place-view-visits').hidden, false);
    assert.equal(tabs[1].attributes['aria-selected'], 'true'); assert.equal(tabs[1].tabIndex, 0);
    tabs[1].onkeydown({key: 'ArrowRight', preventDefault() {}});
    assert.equal(f.get('place-view-visits').hidden, true); assert.equal(f.get('place-view-daily').hidden, false);
    assert.equal(tabs[2].focused, true);
    tabs[2].onkeydown({key: 'Home', preventDefault() {}});
    assert.equal(f.get('place-view-calendar').hidden, false);
    assert.equal(f.sent.length, 1);
  } finally { f.cleanup(); }
});

test('calendar periods use UTC calendar boundaries including leap quarters and year rollover', () => {
  const anchor = Date.UTC(2024, 1, 29, 18);
  assert.deepEqual(placeCalendarPeriod(anchor, 'year'), {start: Date.UTC(2024, 0, 1), end: Date.UTC(2025, 0, 1) - 1});
  assert.deepEqual(placeCalendarPeriod(anchor, 'quarter'), {start: Date.UTC(2024, 0, 1), end: Date.UTC(2024, 3, 1) - 1});
  assert.deepEqual(placeCalendarPeriod(Date.UTC(2024, 11, 31), 'quarter'), {start: Date.UTC(2024, 9, 1), end: Date.UTC(2025, 0, 1) - 1});
  assert.deepEqual(placeCalendarPeriod(anchor, 'month'), {start: Date.UTC(2024, 1, 1), end: Date.UTC(2024, 2, 1) - 1});
  assert.deepEqual(placeCalendarPeriod(anchor, 'week'), {start: Date.UTC(2024, 1, 26), end: Date.UTC(2024, 2, 4) - 1});
  assert.deepEqual(placeCalendarPeriod(anchor, 'day'), {start: Date.UTC(2024, 1, 29), end: Date.UTC(2024, 2, 1) - 1});
});

test('hourly calendar coalesces requests, ignores stale replies, and selects a UTC hour', () => {
  const f = fixture(), requests = [], selected = [], day = 86_400_000;
  try {
    f.get('place-calendar-view').value = 'day';
    const calendar = createPlaceCalendar(entry => selected.push(entry), request => requests.push(request));
    calendar.setRows([{start: 0, count: 1, minutes: 10}], {start: 0, end: day - 1, period: '1'});
    assert.equal(requests.length, 1); assert.equal(requests[0].end, day - 1);
    calendar.setRows([{start: day, count: 2, minutes: 20}], {start: day, end: 2 * day - 1, period: '1'});
    f.get('place-calendar-anchor').value = '1970-01-02'; f.get('place-calendar-anchor').onchange();
    calendar.receive({id: requests[0].id, hours: [{start: 0, count: 1, minutes: 10}]});
    assert.equal(requests.length, 2); assert.equal(requests[1].start, day);
    calendar.receive({id: requests[0].id, hours: [{start: 0, count: 99, minutes: 999}]});
    calendar.receive({id: requests[1].id, hours: [{start: day + 9 * day / 24, count: 2, minutes: 20}]});
    const cell = f.get('place-calendar-hours').children.find(element => element.dataset.hour === 9);
    assert.match(cell.title, /09:00–10:00 UTC · 2 locations · 20 min/);
    cell.onclick(); assert.deepEqual(selected, [{start: day, end: 2 * day, hour: 9}]);
    f.get('place-calendar-metric').value = 'minutes'; f.get('place-calendar-metric').onchange();
    assert.equal(requests.length, 2);
    f.get('place-calendar-view').value = 'month'; f.get('place-calendar-view').onchange();
    assert.match(f.get('place-calendar-chart').className, /is-month/);
    assert.equal(f.get('place-calendar-months').children.length, 7);
    assert.equal(f.get('place-calendar-days').children.length, 31);
    calendar.clear(); calendar.receive({id: requests[1].id, hours: []});
    assert.equal(f.get('place-calendar-hours').children.length, 0);
  } finally { f.cleanup(); }
});

test('quarter keeps Month available, shows all three months, and steps across year boundaries', () => {
  const f = fixture(), day = 86_400_000, requests = [];
  try {
    f.get('place-calendar-view').value = 'quarter';
    const calendar = createPlaceCalendar(() => {}, request => requests.push(request), () => leap);
    const leap = Date.UTC(2024, 1, 29);
    calendar.setRows([{start: leap, count: 3, minutes: 12}], {start: Date.UTC(2023, 0, 1), end: Date.UTC(2024, 11, 31)});
    const months = f.get('place-calendar-days').children;
    assert.deepEqual(months.map(month => month.children[0].textContent), ['Jan 2024', 'Feb 2024', 'Mar 2024']);
    const cells = months.flatMap(month => month.children[1].children.filter(cell => cell.dataset.date));
    assert.equal(cells.length, 91);
    const february = cells.find(cell => cell.dataset.date === '2024-02-29');
    assert.equal(february.style.gridColumn, 4); assert.equal(february.style.gridRow, 6);
    assert.match(february.title, /3 locations · 12 min/);
    f.get('place-calendar-previous').click();
    assert.equal(f.get('place-calendar-caption').textContent, 'Q4 · 2023');
    assert.equal(f.get('place-calendar-anchor').value, '2023-12-31');
    f.get('place-calendar-next').click();
    assert.equal(f.get('place-calendar-caption').textContent, 'Q1 · 2024');
    f.get('place-calendar-view').value = 'month'; f.get('place-calendar-view').onchange();
    assert.equal(f.get('place-calendar-caption').textContent, 'Feb 2024');
    assert.equal(f.get('place-calendar-days').children.length, 29);
    assert.equal(requests.length, 0);
    assert.equal(placeCalendarPeriod(leap, 'quarter').end - placeCalendarPeriod(leap, 'quarter').start + 1, 91 * day);
  } finally { f.cleanup(); }
});

test('week has day rows, hour columns and matching keyboard navigation without scroll state', () => {
  const f = fixture(), day = 86_400_000, requests = [], selected = [], start = Date.UTC(2024, 1, 26);
  try {
    f.get('place-calendar-view').value = 'week';
    const calendar = createPlaceCalendar(entry => selected.push(entry), request => requests.push(request));
    calendar.setRows([{start, count: 168, minutes: 168}], {start, end: start + 7 * day - 1});
    assert.equal(requests[0].start, start); assert.equal(requests[0].end, start + 7 * day - 1);
    calendar.receive({id: requests[0].id, hours: Array.from({length: 168}, (_, i) => ({start: start + i * day / 24, count: 1, minutes: 1}))});
    const nodes = f.get('place-calendar-hours').children, cells = nodes.filter(node => node.dataset.date);
    assert.equal(cells.length, 168);
    assert.equal(cells[57].style.gridColumn, 11); assert.equal(cells[57].style.gridRow, 4);
    assert.equal(nodes[0].style.gridColumn, 1); assert.equal(nodes[0].style.gridRow, 2);
    assert.equal(nodes[6].style.gridRow, 8);
    assert.equal(nodes[7].style.gridColumn, 2); assert.equal(nodes[7].style.gridRow, 1); assert.equal(nodes[7].textContent, '00');
    cells[0].onkeydown({key: 'ArrowRight', preventDefault() {}}); assert.equal(cells[1].focused, true);
    cells[1].onkeydown({key: 'ArrowDown', preventDefault() {}}); assert.equal(cells[25].focused, true);
    nodes[2].click(); assert.deepEqual(selected, [{start: start + 2 * day, end: start + 3 * day}]);
    assert.equal(f.get('place-calendar-scroll').scrollTop, undefined);
  } finally { f.cleanup(); }
});

test('calendar dates and table rows update Date window without changing view, anchor, tab or scope', () => {
  const day = 86_400_000, start = Date.UTC(2024, 0, 1), end = Date.UTC(2024, 11, 31) + day - 1;
  const f = fixture({min: start, max: end});
  try {
    Object.assign(f.options, {start: Date.UTC(2024, 3, 1), end});
    f.get('place-calendar-view').value = 'quarter';
    f.controller.select(area, 'Drawn area');
    const daily = [{start: Date.UTC(2024, 3, 3), count: 2, minutes: 10}, {start: Date.UTC(2024, 5, 20), count: 1, minutes: 1}];
    const result = {count: 3, visits: 2, days: 2, first: daily[0].start, last: daily[1].start, minutes: 11, stays: daily.map(row => ({...row, end: row.start + 60000})), daily};
    f.controller.receive({type: 'place', id: f.sent[0].id, result});
    const caption = f.get('place-calendar-caption').textContent, anchor = f.get('place-calendar-anchor').value;
    const first = f.get('place-calendar-days').children[0].children[1].children.find(cell => cell.dataset.date === '2024-04-03');
    first.click();
    assert.deepEqual(f.dates, [[Date.UTC(2024, 3, 3), Date.UTC(2024, 3, 4) - 1]]);
    f.controller.receive({type: 'place', id: f.sent.at(-1).id, result: {...result, daily: daily.slice(0, 1)}});
    assert.equal(f.get('place-calendar-view').value, 'quarter');
    assert.equal(f.get('place-calendar-caption').textContent, caption); assert.equal(f.get('place-calendar-anchor').value, anchor);
    assert.equal(f.get('place-scope').children[0].attributes['aria-pressed'], 'true');
    f.get('place-scope').children[1].click();
    f.controller.receive({type: 'place', id: f.sent.at(-1).id, result});
    const requests = f.sent.length;
    f.get('place-daily-label').click(); f.get('place-daily').children[0].children[0].children[0].click();
    assert.equal(f.sent.length, requests); // All dates remains independent of the map window.
    assert.equal(f.get('place-scope').children[1].attributes['aria-pressed'], 'true');
    assert.equal(f.get('place-view-calendar').hidden, true); assert.equal(f.get('place-view-daily').hidden, false);
    f.get('place-tab-calendar').click();
    assert.equal(f.get('place-calendar-caption').textContent, caption); assert.equal(f.get('place-calendar-anchor').value, anchor);
  } finally { f.cleanup(); }
});

test('switching from Year to smaller views opens the clicked day, including under All dates without a new result', () => {
  const day = 86_400_000, start = Date.UTC(2024, 0, 1), end = Date.UTC(2024, 11, 31) + day - 1, clicked = Date.UTC(2024, 8, 19);
  const f = fixture({min: start, max: end});
  try {
    Object.assign(f.options, {start: Date.UTC(2024, 5, 1), end});
    f.controller.select(area, 'Drawn area');
    f.controller.receive({type: 'place', id: f.sent[0].id, result: {count: 1, visits: 1, days: 1, minutes: 10, first: clicked, last: clicked, stays: [], daily: [{start: clicked, count: 1, minutes: 10}]}});
    assert.equal(f.get('place-calendar-anchor').value, '2024-06-01');
    f.get('place-scope').children[1].click();
    f.controller.receive({type: 'place', id: f.sent.at(-1).id, result: {count: 1, visits: 1, days: 1, minutes: 10, first: clicked, last: clicked, stays: [], daily: [{start: clicked, count: 1, minutes: 10}]}});
    const requests = f.sent.length;
    f.get('place-calendar-days').children.find(cell => cell.dataset.date === '2024-09-19').click();
    assert.equal(f.sent.length, requests); // No day-result refresh in All dates.
    assert.deepEqual(f.dates, [[clicked, clicked + day - 1]]);
    for (const [view, caption] of [['week', 'Mon, 2024-09-16 — Sun, 2024-09-22'], ['day', 'Thu, 2024-09-19'], ['quarter', 'Q3 · 2024'], ['month', 'Sep 2024'], ['year', '2024']]) {
      f.get('place-calendar-view').value = view; f.get('place-calendar-view').onchange();
      assert.equal(f.get('place-calendar-anchor').value, '2024-09-19');
      assert.equal(f.get('place-calendar-caption').textContent, caption);
    }
    f.options.start = Date.UTC(2024, 10, 5); // Date window changed outside Place history.
    f.get('place-calendar-view').value = 'day'; f.get('place-calendar-view').onchange();
    assert.equal(f.get('place-calendar-anchor').value, '2024-11-05');
  } finally { f.cleanup(); }
});

test('browsing an hourly period outside Current window does not send an invalid query', () => {
  const f = fixture(), requests = [], start = Date.UTC(2024, 1, 29), day = 86_400_000;
  try {
    f.get('place-calendar-view').value = 'day';
    const calendar = createPlaceCalendar(() => {}, request => requests.push(request));
    calendar.setRows([{start, count: 1, minutes: 1}], {start, end: start + day - 1, historyStart: Date.UTC(2024, 0, 1), historyEnd: Date.UTC(2024, 11, 31)});
    f.get('place-calendar-next').click();
    calendar.receive({id: requests[0].id, hours: [{start, count: 1, minutes: 1}]});
    assert.equal(requests.length, 1); assert.equal(f.get('place-calendar-hours').attributes['aria-busy'], 'false');
    assert.ok(f.get('place-calendar-hours').children.filter(node => node.dataset.date).every(cell => cell.disabled));
    assert.equal(f.get('place-calendar-anchor').value, '2024-03-01');
    f.get('place-calendar-view').value = 'year'; f.get('place-calendar-view').onchange();
    assert.equal(f.get('place-calendar-days').children.length, 366);
  } finally { f.cleanup(); }
});

test('empty place results retain calendar and navigation instead of trapping the user', () => {
  const f = fixture();
  try {
    f.controller.select(area, 'Drawn area');
    f.controller.receive({type: 'place', id: f.sent[0].id, result: {count: 0, visits: 0, days: 0, first: null, last: null, minutes: 0, stays: [], daily: []}});
    assert.equal(f.get('place-results').hidden, false);
    assert.equal(f.get('place-first').textContent, '—'); assert.equal(f.get('place-records').textContent, '0');
    assert.equal(f.get('place-visits').children.length, 0);
    assert.match(f.get('place-message').textContent, /No locations/);
  } finally { f.cleanup(); }
});

test('calendar days with visit time remain selectable without new GPS observations', () => {
  const f = fixture(), day = 86400000;
  try {
    f.controller.select(area, 'Drawn area');
    f.controller.receive({type: 'place', id: f.sent[0].id, result: {count: 0, days: 1, visits: 1, minutes: 1440, first: 0, last: day - 1, stays: [{start: 0, end: day, count: 0, minutes: 1440}], daily: [{start: 0, count: 0, minutes: 1440}]}});
    assert.equal(f.get('place-message').textContent, '');
    const button = f.get('place-calendar-days').children.find(cell => cell.dataset.date === '1970-01-01');
    assert.equal(button.disabled, false); button.click();
    assert.deepEqual(f.dates, [[0, day - 1]]);
    assert.match(f.get('place-calendar-summary').textContent, /1 recorded day/);
  } finally { f.cleanup(); }
});
