import {DAY, placePolygon} from './data.mjs?v=46';
import {parseDay, formatDay, formatDateTime} from './timeline.mjs?v=47';
import {$, h, bindTabs, selectTab} from './dom.mjs?v=1';

const HOUR = DAY / 24, WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const empty = () => ({type: 'FeatureCollection', features: []});
const feature = (type, coordinates) => ({type: 'Feature', properties: {}, geometry: {type, coordinates}});
const number = new Intl.NumberFormat('en');
const decimal = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
const monthName = new Intl.DateTimeFormat('en', {month: 'short', timeZone: 'UTC'});
const weekDate = new Intl.DateTimeFormat('en', {weekday: 'short', day: 'numeric', timeZone: 'UTC'});
const count = value => number.format(value);
const speed = value => value == null ? 'Unknown' : `${decimal.format(value)} km/h`;
const distance = km => km == null ? '—' : km < 1 ? `${count(Math.round(km * 1000))} m` : `${decimal.format(km)} km`;
const time = value => value === null ? '—' : formatDateTime(value);
const clock = hour => `${String(hour).padStart(2, '0')}:00`;
const dayOf = value => Math.floor(value / DAY) * DAY;
const utcDate = value => new Date(value).toISOString().slice(0, 10);
const utcYear = value => new Date(value).getUTCFullYear();
function duration(minutes) {
  const rounded = Math.round(minutes);
  if (minutes === 0) return '0 min';
  if (minutes < 1) return '<1 min';
  return rounded < 60 ? `${rounded} min` : `${count(Math.floor(rounded / 60))} h ${rounded % 60} min`;
}

// Calendar arithmetic stays in UTC, including leap years and Monday-first weeks.
function stepPeriod(date, view, amount) {
  if (view === 'year') date.setUTCFullYear(date.getUTCFullYear() + amount);
  else if (view === 'quarter' || view === 'month') date.setUTCMonth(date.getUTCMonth() + amount * (view === 'quarter' ? 3 : 1));
  else date.setUTCDate(date.getUTCDate() + amount * (view === 'week' ? 7 : 1));
  return date;
}
export function placeCalendarPeriod(anchor, view) {
  const date = new Date(anchor);
  date.setUTCHours(0, 0, 0, 0);
  if (view === 'year') date.setUTCMonth(0, 1);
  if (view === 'quarter') date.setUTCMonth(Math.floor(date.getUTCMonth() / 3) * 3, 1);
  if (view === 'month') date.setUTCDate(1);
  if (view === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return {start: +date, end: stepPeriod(date, view, 1) - 1};
}

// Daily views reuse aggregate totals. Hourly views ask the indexed worker for
// only the visible day/week, with one pending request and stale-result checks.
export function createPlaceCalendar(select, requestHours = () => {}, windowStart, preferences = {}, changed = () => {}) {
  let days = new Map(), scope = null, anchor = null, active = true, revision = 0;
  let hourId = 0, hourPending = null, hourWanted = null, hourKey = null, hours = [], hourError = '';
  const detail = text => { $('place-calendar-detail').textContent = text; };
  const kind = () => $('place-calendar-view').value || 'year';
  const hourly = () => kind() === 'day' || kind() === 'week';
  const clamp = value => Math.max(scope.historyStart, Math.min(scope.historyEnd, value));
  const firstDay = () => clamp(dayOf(windowStart?.() ?? scope.start));
  const outside = day => day < scope.start || day > scope.end;
  if (preferences.calendarView) $('place-calendar-view').value = preferences.calendarView;
  if (preferences.calendarMetric) $('place-calendar-metric').value = preferences.calendarMetric;

  function navigate(direction) {
    const view = kind(), next = +stepPeriod(new Date(placeCalendarPeriod(anchor, view).start), view, direction);
    anchor = clamp(direction < 0 ? placeCalendarPeriod(next, view).end : next);
    render();
    changed();
  }
  // One tab stop per grid; arrows skip disabled cells.
  function keyboard(cells, right, down = 1) {
    let focused = cells.findIndex(cell => !cell.disabled);
    if (focused >= 0) cells[focused].tabIndex = 0;
    cells.forEach((button, i) => {
      button.onfocus = () => {
        if (focused >= 0) cells[focused].tabIndex = -1;
        focused = i;
        button.tabIndex = 0;
        detail(button.title);
      };
      button.onkeydown = event => {
        const step = {ArrowLeft: -right, ArrowRight: right, ArrowUp: -down, ArrowDown: down, Home: 1, End: -1}[event.key];
        if (step === undefined) return;
        event.preventDefault();
        let next = event.key === 'Home' ? 0 : event.key === 'End' ? cells.length - 1 : i + step;
        while (cells[next]?.disabled) next += step;
        cells[next]?.focus();
      };
    });
  }
  function cell(at, entry, peak, metric, isHour = false) {
    const day = dayOf(at), hour = new Date(at).getUTCHours(), value = entry?.[metric] ?? 0, share = Math.sqrt(value / peak);
    const title = [
      formatDay(at), ...(isHour ? [`${clock(hour)}–${clock(hour + 1)} UTC`] : []),
      `${count(entry?.count ?? 0)} locations`, duration(entry?.minutes ?? 0), ...(outside(day) ? ['outside selected dates'] : []),
    ].join(' · ');
    return h('button', {
      dataset: {date: utcDate(at), level: value > 0 ? Math.ceil(share * 4) : 0, ...(isHour && {hour})},
      style: {'--activity': value > 0 ? `${Math.max(3, share * 100)}%` : '0%'},
      disabled: !entry?.count && !entry?.minutes || outside(day), tabIndex: -1, title, 'aria-label': title,
      onclick: () => select({start: day, end: day + DAY, ...(isHour && {hour})}),
      onpointerenter: () => detail(title),
    });
  }
  // Returns the peak value that the shading is relative to.
  function summary(rows, metric) {
    const unit = hourly() ? 'hour' : 'day', recorded = rows.filter(row => row.count || row.minutes).length;
    const minutes = rows.reduce((sum, row) => sum + row.minutes, 0), peak = rows.reduce((max, row) => Math.max(max, row[metric]), 0);
    $('place-calendar-summary').textContent = `${count(recorded)} recorded ${unit}${recorded === 1 ? '' : 's'} · ${duration(minutes)}`;
    $('place-calendar-scale').title = `Maximum per ${unit}: ${metric === 'minutes' ? duration(peak) : `${count(peak)} locations`}`;
    return peak;
  }
  function renderQuarter(period, peak, metric) {
    const cells = [];
    const months = [0, 1, 2].map(month => {
      const first = stepPeriod(new Date(period.start), 'month', month), start = +first, end = placeCalendarPeriod(start, 'month').end;
      const name = `${monthName.format(start)} ${first.getUTCFullYear()}`, offset = (first.getUTCDay() + 6) % 7;
      const grid = h('div', {className: 'quarter-days', role: 'group', 'aria-label': name}, ...WEEKDAYS.map(textContent => h('span', {textContent})));
      for (let day = start, i = 0; day <= end; day += DAY, i++) {
        const button = cell(day, days.get(day), peak, metric);
        button.textContent = i + 1;
        Object.assign(button.style, {gridColumn: (offset + i) % 7 + 1, gridRow: Math.floor((offset + i) / 7) + 2});
        grid.append(button);
        cells.push(button);
      }
      return h('section', {}, h('h3', {textContent: name}), grid);
    });
    $('place-calendar-months').replaceChildren();
    $('place-calendar-days').replaceChildren(...months);
    keyboard(cells, 1, 7);
  }
  function renderDaily(view, period, metric) {
    const dates = [];
    for (let at = period.start; at <= period.end; at += DAY) dates.push(at);
    const peak = summary(dates.map(at => days.get(at)).filter(Boolean), metric);
    $('place-calendar-chart').className = `calendar-chart is-${view}`;
    if (view === 'quarter') { renderQuarter(period, peak, metric); return; }
    // Year: Sunday-first week columns. Month: Monday-first week rows.
    const year = view === 'year', offset = (new Date(period.start).getUTCDay() + (year ? 0 : 6)) % 7;
    const weeks = Math.ceil((offset + dates.length) / 7), column = i => Math.floor((offset + i) / 7);
    $('place-calendar-chart').style.setProperty('--weeks', weeks);
    const labels = year
      ? dates.flatMap((at, i) => {
        if (i && new Date(at).getUTCDate() !== 1) return [];
        const nextMonth = +stepPeriod(new Date(new Date(at).setUTCDate(1)), 'month', 1);
        const span = Math.min(weeks, column((nextMonth - period.start) / DAY)) - column(i);
        return h('span', {textContent: monthName.format(at), style: {gridColumn: `${column(i) + 1} / span ${Math.max(1, Math.min(3, span))}`, gridRow: 1}});
      })
      : WEEKDAYS.map(textContent => h('span', {textContent}));
    const cells = dates.map((at, i) => {
      const entry = days.get(at), button = cell(at, entry, peak, metric), across = column(i) + 1, along = (offset + i) % 7 + 1;
      Object.assign(button.style, {gridColumn: year ? across : along, gridRow: year ? along : across});
      if (!year) {
        button.textContent = new Date(at).getUTCDate();
        if (entry) button.append(h('small', {textContent: metric === 'count' ? count(entry.count) : entry.minutes >= 60 ? `${Math.floor(entry.minutes / 60)} h` : duration(entry.minutes)}));
      }
      return button;
    });
    keyboard(cells, year ? 7 : 1, year ? 1 : 7);
    $('place-calendar-months').replaceChildren(...labels);
    $('place-calendar-days').replaceChildren(...cells);
  }
  function renderHourly(view, period, metric) {
    const week = view === 'week', range = {start: Math.max(period.start, scope.start), end: Math.min(period.end, scope.end + DAY - 1)};
    const intersects = range.start <= range.end, key = JSON.stringify([revision, range.start, range.end]);
    hourWanted = intersects ? {key, ...range} : null;
    if (intersects && hourKey !== key && !hourPending) {
      hourPending = {key, id: ++hourId};
      hourError = '';
      requestHours({id: hourId, ...range});
    }
    const loaded = intersects && hourKey === key, data = new Map((loaded ? hours : []).map(row => [row.start, row]));
    const peak = summary([...data.values()], metric), nodes = [], cells = [];
    if (week) for (let d = 0; d < 7; d++) {
      const at = period.start + d * DAY;
      nodes.push(h('button', {
        className: 'calendar-day', textContent: weekDate.format(at), title: `Select ${formatDay(at)}`, disabled: outside(at),
        style: {gridColumn: 1, gridRow: d + 2}, onclick: () => select({start: at, end: at + DAY}),
      }));
    }
    for (let i = 0; i < (week ? 168 : 24); i++) {
      const at = period.start + i * HOUR, button = cell(at, data.get(at), peak, metric, true);
      Object.assign(button.style, week ? {gridColumn: i % 24 + 2, gridRow: Math.floor(i / 24) + 2} : {gridColumn: i + 1, gridRow: 1});
      cells.push(button);
      if (i % 3 === 0 && i < 24) nodes.push(h('span', {textContent: String(i).padStart(2, '0'), style: week ? {gridColumn: i + 2, gridRow: 1} : {gridColumn: i + 1, gridRow: 2}}));
    }
    keyboard(cells, 1, week ? 24 : 1);
    $('place-calendar-hours').className = `calendar-hours is-${view}`;
    $('place-calendar-hours').setAttribute('aria-busy', String(intersects && !loaded));
    $('place-calendar-hours').replaceChildren(...nodes, ...cells);
    if (intersects && (!loaded || hourError)) detail(hourError || 'Calculating hourly activity…');
  }
  function caption(view, period) {
    const year = utcYear(anchor);
    if (view === 'week') return `${formatDay(period.start)} — ${formatDay(period.end)}`;
    if (view === 'year') return String(year);
    if (view === 'quarter') return `Q${Math.floor(new Date(anchor).getUTCMonth() / 3) + 1} · ${year}`;
    return view === 'month' ? `${monthName.format(anchor)} ${year}` : formatDay(anchor);
  }
  function render() {
    if (!scope || !active) return;
    preferences.calendarAnchor = dayOf(anchor);
    const view = kind(), period = placeCalendarPeriod(anchor, view);
    const metric = $('place-calendar-metric').value === 'minutes' ? 'minutes' : 'count';
    detail('Select a day/hour to filter the map · UTC. Arrow keys navigate.');
    Object.assign($('place-calendar-year'), {hidden: view !== 'year', value: utcYear(anchor), min: utcYear(scope.historyStart), max: utcYear(scope.historyEnd)});
    Object.assign($('place-calendar-anchor'), {hidden: view === 'year', value: utcDate(anchor), min: utcDate(scope.historyStart), max: utcDate(scope.historyEnd)});
    $('place-calendar-previous').disabled = period.start <= scope.historyStart;
    $('place-calendar-next').disabled = period.end >= scope.historyEnd;
    $('place-calendar-previous').setAttribute('aria-label', `Previous calendar ${view}`);
    $('place-calendar-next').setAttribute('aria-label', `Next calendar ${view}`);
    $('place-calendar-caption').textContent = caption(view, period);
    $('place-calendar-chart').hidden = hourly();
    $('place-calendar-hours').hidden = !hourly();
    if (hourly()) {
      $('place-calendar-days').replaceChildren();
      $('place-calendar-months').replaceChildren();
      renderHourly(view, period, metric);
    } else {
      hourWanted = null;
      $('place-calendar-hours').replaceChildren();
      renderDaily(view, period, metric);
    }
  }
  // Typing follows valid years live; committing clamps anything else.
  function enterYear(commit) {
    if (!scope) return;
    const raw = $('place-calendar-year').value, value = Number(raw);
    const min = utcYear(scope.historyStart), max = utcYear(scope.historyEnd);
    if (raw !== '' && Number.isInteger(value) && (commit || value >= min && value <= max)) {
      anchor = clamp(Date.UTC(Math.max(min, Math.min(max, value)), 0, 1));
      $('place-calendar-view').value = 'year';
      preferences.calendarView = 'year';
      render();
    } else if (commit) render();
    if (commit) changed();
  }
  $('place-calendar-previous').onclick = () => navigate(-1);
  $('place-calendar-next').onclick = () => navigate(1);
  $('place-calendar-year').oninput = () => enterYear(false);
  $('place-calendar-year').onchange = () => enterYear(true);
  $('place-calendar-anchor').onchange = () => {
    const at = parseDay($('place-calendar-anchor').value);
    if (Number.isFinite(at)) anchor = clamp(at);
    render();
    changed();
  };
  $('place-calendar-view').onchange = () => {
    preferences.calendarView = kind();
    if (scope) anchor = firstDay();
    render();
    changed();
  };
  $('place-calendar-metric').onchange = () => { preferences.calendarMetric = $('place-calendar-metric').value; render(); changed(); };
  return {
    setRows(rows, {start, end, historyStart = start, historyEnd = end}) {
      days = new Map(rows.map(entry => [entry.start, entry]));
      scope = {start: dayOf(start), end: dayOf(end), historyStart: dayOf(historyStart), historyEnd: dayOf(historyEnd)};
      revision++;
      anchor = clamp(anchor ?? preferences.calendarAnchor ?? firstDay());
      render();
    },
    setActive(value) { active = value; render(); },
    receive(message) {
      if (!hourPending || message.id !== hourPending.id) return;
      const {key} = hourPending;
      hourPending = null;
      if (hourWanted?.key === key) {
        hourKey = key;
        hours = message.hours ?? [];
        hourError = message.type === 'error' ? message.message : '';
      }
      render();
    },
    clear() {
      days.clear();
      scope = anchor = hourPending = hourWanted = hourKey = null;
      hourId++;
      hours = [];
      for (const id of ['days', 'months', 'hours']) $(`place-calendar-${id}`).replaceChildren();
    },
  };
}

// Keep every result available, while rendering at most 100 rows per table.
// Sorting applies to the complete numeric data, never the formatted page.
export function createPlaceTable(id, columns, select, preferences = {}, changed = () => {}) {
  const pageSize = 100;
  let rows = [], page = 0, key = preferences.key ?? 'start', direction = preferences.direction ?? -1;
  const headings = columns.map(column => h('th', {scope: 'col'}, h('button', {textContent: column.label, onclick() {
    direction = key === column.key ? -direction : -1;
    key = column.key;
    Object.assign(preferences, {key, direction});
    show(0);
    changed();
  }})));
  function render() {
    columns.forEach((column, i) => {
      const sorted = column.key === key;
      headings[i].setAttribute('aria-sort', sorted ? direction < 0 ? 'descending' : 'ascending' : 'none');
      headings[i].children[0].setAttribute('aria-label', `Sort by ${column.label}, ${sorted && direction < 0 ? 'ascending' : 'descending'}`);
    });
    const from = page * pageSize, to = Math.min(from + pageSize, rows.length);
    $(id).replaceChildren(...rows.slice(from, to).map(entry => h('tr', {}, ...columns.map((column, i) => {
      const textContent = column.format(entry[column.key]);
      return i ? h('td', {textContent}) : h('td', {}, h('button', {className: 'link', textContent, title: 'Select these dates', onclick: () => select(entry)}));
    }))));
    $(`${id}-pagination`).hidden = rows.length <= pageSize;
    $(`${id}-page`).textContent = rows.length ? `${count(from + 1)}–${count(to)} of ${count(rows.length)}` : '0 rows';
    $(`${id}-previous`).disabled = page === 0;
    $(`${id}-next`).disabled = to >= rows.length;
  }
  function show(next) {
    page = next;
    rows.sort((a, b) => direction * (a[key] - b[key]) || b.start - a.start);
    render();
  }
  $(`${id}-head`).replaceChildren(...headings);
  $(`${id}-previous`).onclick = () => { if (page > 0) { page--; render(); } };
  $(`${id}-next`).onclick = () => { if ((page + 1) * pageSize < rows.length) { page++; render(); } };
  return {setRows(value) { rows = value; show(0); }};
}

const FILTER_KEYS = ['device', 'source', 'trackMode', 'driftWindow', 'hourStart', 'hourEnd', 'accuracy', 'accuracyMin', 'accuracyUnknown', 'speedMin', 'speedMax', 'speedUnknown', 'altitudeMin', 'altitudeMax', 'altitudeUnknown', 'excludeOutliers', 'outlierTolerance'];
const MAX_CORNERS = 64;
const MARK = '#fff';

// Drawing and the optional panel share one source. Personal selections stay in
// memory; only their aggregate statistics cross back from the data worker.
export function createPlaceHistory({map, report, options, send, selectDates, status, preferences = {}, changed = () => {}}) {
  let area = null, corners = [], drawing = false, allDates = preferences.allDates ?? false, zoomEnabled = false;
  let requestId = 0, pending = false, dirty = false, lastKey = null, ignoreClickUntil = 0;
  const panel = $('place-history');
  // "All dates" covers the whole history; otherwise follow the map's date window.
  const dates = () => {
    const {min, max} = report(), {start, end} = options();
    return allDates ? {start: dayOf(min), end: dayOf(max) + DAY - 1} : {start, end};
  };
  function selectRow(entry) {
    const last = Math.max(entry.start, (entry.end ?? entry.start + DAY) - 1);
    selectDates(dayOf(entry.start), dayOf(last) + DAY - 1, entry.hour);
    refresh();
  }
  const calendar = createPlaceCalendar(selectRow, ({id, start, end}) => send({type: 'place-hours', id, area, options: {...options(), start, end}}), () => options().start, preferences, changed);
  const stays = createPlaceTable('place-visits', [
    {key: 'start', label: 'From (UTC)', format: formatDateTime}, {key: 'end', label: 'To (UTC)', format: formatDateTime},
    {key: 'count', label: 'Locations', format: count}, {key: 'minutes', label: 'Duration', format: duration},
  ], selectRow, preferences.stays, changed);
  const daily = createPlaceTable('place-daily', [
    {key: 'start', label: 'Date (UTC)', format: formatDay}, {key: 'count', label: 'Locations', format: count},
    {key: 'minutes', label: 'Duration', format: duration},
  ], selectRow, preferences.daily, changed);

  function paintArea() {
    const source = map.getSource('place-selection');
    if (!source) return;
    const features = !drawing ? area ? [area] : [] : [
      ...(corners.length >= 3 ? [feature('Polygon', [[...corners, corners[0]]])] : []),
      ...(corners.length >= 2 ? [feature('LineString', corners)] : []),
      ...corners.map(corner => feature('Point', corner)),
    ];
    source.setData({type: 'FeatureCollection', features});
    $('place-finish').disabled = corners.length < 3;
    $('place-undo').disabled = !corners.length;
    $('place-instruction').textContent = `${corners.length}/${MAX_CORNERS} corners · Click corners, then Finish. Enter finishes; Esc cancels.`;
  }
  function stopDrawing() {
    if (!drawing) return;
    drawing = false;
    corners = [];
    map.getCanvas().style.cursor = '';
    if (zoomEnabled) map.doubleClickZoom.enable();
    $('draw-area').setAttribute('aria-pressed', 'false');
    $('place-drawing').hidden = true;
  }
  function clear() {
    stopDrawing();
    area = lastKey = null;
    requestId++;
    pending = dirty = false;
    panel.hidden = true;
    panel.setAttribute('aria-busy', 'false');
    $('place-results').hidden = true;
    stays.setRows([]);
    daily.setRows([]);
    calendar.clear();
    paintArea();
  }
  // Viewport changes never re-query; only the area, filters and dates matter.
  function refresh() {
    if (!area || !report() || drawing) return;
    const current = options(), filters = {...Object.fromEntries(FILTER_KEYS.map(key => [key, current[key]])), ...dates()};
    const key = JSON.stringify([area, filters]);
    if (key === lastKey) return;
    if (pending) { dirty = true; return; }
    lastKey = key;
    pending = true;
    dirty = false;
    panel.setAttribute('aria-busy', 'true');
    $('place-message').textContent = 'Calculating place history…';
    $('place-results').hidden = true;
    send({type: 'place', id: ++requestId, area, options: filters});
  }
  function select(selected, label) {
    stopDrawing();
    area = selected;
    lastKey = null;
    $('place-kind').textContent = label;
    panel.hidden = false;
    $('place-scope').hidden = false;
    $('place-drawing').hidden = true;
    paintArea();
    refresh();
  }
  function addCorner([lng, lat]) {
    if (corners.length >= MAX_CORNERS) { status(`An area can have at most ${MAX_CORNERS} corners. Finish it or undo a corner.`, true); return; }
    const last = corners.at(-1);
    // Keep consecutive corners on the same world copy across the dateline.
    if (last) lng += 360 * Math.round((last[0] - lng) / 360);
    if (!last || lng !== last[0] || lat !== last[1]) corners.push([lng, lat]);
    paintArea();
  }
  function undoCorner() {
    corners.pop();
    paintArea();
  }
  function finish() {
    if (corners.length < 3) return;
    try {
      select({type: 'Feature', properties: {}, geometry: placePolygon(corners)}, 'Drawn area');
      ignoreClickUntil = Date.now() + 300;
    } catch (error) { status(error.message, true); }
  }
  function startDrawing() {
    if (!report()) return;
    clear();
    drawing = true;
    zoomEnabled = map.doubleClickZoom.isEnabled();
    map.doubleClickZoom.disable();
    map.getCanvas().style.cursor = 'crosshair';
    $('draw-area').setAttribute('aria-pressed', 'true');
    $('place-kind').textContent = 'Draw an area';
    $('place-message').textContent = '';
    panel.hidden = false;
    $('place-drawing').hidden = false;
    $('place-scope').hidden = true;
    paintArea();
    map.getCanvas().focus();
  }
  function close() {
    clear();
    $('draw-area').focus();
  }
  function receive(message) {
    if (message.type === 'place-hours' || message.operation === 'place-hours') { calendar.receive(message); return; }
    if (message.id !== requestId || !pending) return;
    pending = false;
    if (dirty) { lastKey = null; refresh(); return; }
    panel.setAttribute('aria-busy', 'false');
    if (message.type === 'error') { $('place-message').textContent = message.message; return; }
    const {result} = message, history = report();
    $('place-message').textContent = result.count || result.minutes ? ''
      : result.km > 0 ? 'A track crosses this area without a location recorded inside.' : 'No locations in this area match the current filters.';
    $('place-results').hidden = false;
    const facts = {
      distance: distance(result.km), 'average-speed': speed(result.averageSpeed), 'median-speed': speed(result.medianSpeed),
      records: count(result.count), days: count(result.days), 'total-visits': count(result.visits),
      time: duration(result.minutes), first: time(result.first), last: time(result.last),
    };
    for (const [id, text] of Object.entries(facts)) $(`place-${id}`).textContent = text;
    $('place-visits-label').textContent = `Stays · ${count(result.visits)}`;
    $('place-daily-label').textContent = `By day · ${count(result.days)}`;
    calendar.setRows(result.daily, {...dates(), historyStart: history.min, historyEnd: history.max});
    stays.setRows(result.stays);
    daily.setRows(result.daily);
  }
  // A click belongs to the drawing while it is active, and shortly after it ends.
  function handleClick({point, lngLat}) {
    if (!drawing) return Date.now() < ignoreClickUntil;
    const first = corners.length >= 3 && map.project(corners[0]);
    if (first && Math.hypot(first.x - point.x, first.y - point.y) <= 10) finish();
    else addCorner([lngLat.lng, lngLat.lat]);
    return true;
  }

  $('draw-area').onclick = () => drawing ? clear() : startDrawing();
  $('place-close').onclick = close;
  $('place-finish').onclick = finish;
  $('place-undo').onclick = undoCorner;
  for (const button of $('place-scope').children) {
    button.setAttribute('aria-pressed', String((button.dataset.scope === 'all') === allDates));
    button.onclick = () => {
      allDates = button.dataset.scope === 'all';
      preferences.allDates = allDates;
      for (const other of $('place-scope').children) other.setAttribute('aria-pressed', String(other === button));
      refresh();
      changed();
    };
  }
  const showTab = tab => {
    selectTab($('place-views'), tab);
    for (const {dataset: {view}} of $('place-views').children) $(`place-view-${view}`).hidden = view !== tab.dataset.view;
    calendar.setActive(tab.dataset.view === 'calendar');
  };
  bindTabs($('place-views'), tab => {
    preferences.tab = tab.dataset.view;
    showTab(tab);
    changed();
  });
  showTab([...$('place-views').children].find(tab => tab.dataset.view === preferences.tab) ?? $('place-views').children[0]);
  map.on('dblclick', event => {
    if (!drawing && Date.now() >= ignoreClickUntil) return;
    event.preventDefault();
    if (drawing) finish();
  });
  map.getCanvas().addEventListener('keydown', event => {
    const addCentre = () => { const {lng, lat} = map.getCenter(); addCorner([lng, lat]); };
    const action = drawing && {' ': addCentre, Enter: finish, Backspace: undoCorner, Delete: undoCorner}[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden || $('guide').open) return;
    event.preventDefault();
    close();
  });
  return {
    get drawing() { return drawing; }, clear, refresh, receive, select, handleClick,
    install() {
      map.addSource('place-selection', {type: 'geojson', data: empty(), tolerance: 0});
      map.addLayer({id: 'place-fill', type: 'fill', source: 'place-selection', filter: ['==', '$type', 'Polygon'], paint: {'fill-color': MARK, 'fill-opacity': .1}});
      map.addLayer({id: 'place-border', type: 'line', source: 'place-selection', paint: {'line-color': MARK, 'line-width': 2, 'line-dasharray': [3, 2]}});
      map.addLayer({id: 'place-corners', type: 'circle', source: 'place-selection', filter: ['==', '$type', 'Point'], paint: {'circle-color': MARK, 'circle-radius': 4, 'circle-stroke-color': '#0d0f14', 'circle-stroke-width': 1}});
      paintArea();
    },
  };
}
