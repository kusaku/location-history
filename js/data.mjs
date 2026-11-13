// Pure import and geospatial functions shared by the worker and Node tests.
import {createDeviceIndex, deviceKey, SOURCE_NAMES} from './devices.mjs?v=2';
export const DAY = 86_400_000;
export const SPEED_STOPS = Object.freeze([0, 5, 20, 50, 130, 1000]);
export const SPEED_UNKNOWN = '#8b929a';
export const DEFAULT_OUTLIER_TOLERANCE = 15;
// Date windows have inclusive endpoints. Keep their width when reaching a data boundary.
export function shiftPeriod(start, end, min, max, direction) {
  const shift = Math.max(min - start, Math.min(max - end, direction * (end - start + 1)));
  return {start: start + shift, end: end + shift};
}
export const MAX_POINTS = 5_000_000;
const rad = Math.PI / 180;
const SOURCE_CODES = Object.freeze({GPS: 1, WIFI: 2, CELL: 3, NETWORK: 4, FUSED: 5});
const qualityOptions = options => options.trackMode ? {...options, excludeOutliers: options.trackMode !== 'off', driftWindow: Number.isFinite(options.driftWindow) ? Math.max(15, Math.min(600, Math.round(options.driftWindow))) : 60} : options;
const streamRank = p => p.stream?.source === -1 ? 0 : p.stream?.source === 6 ? 1 : p.stream?.source ? 3 : 2;
const number = value => (typeof value === 'number' || (typeof value === 'string' && value.trim())) ? Number(value) : NaN;
export function timestamp(value) {
  if (value === undefined || value === null || value === '') return NaN;
  const n = number(value);
  return Number.isFinite(n) ? n : Date.parse(value);
}
function coordinate(value) {
  if (typeof value === 'string') {
    const match = value.match(/^(?:geo:)?\s*([-+\d.e]+)\s*°,?\s*,\s*([-+\d.e]+)\s*°?$/i)
      || value.match(/^(?:geo:)?\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)$/i);
    return match ? [Number(match[2]), Number(match[1])] : [NaN, NaN];
  }
  if (value?.latLng ?? value?.LatLng) return coordinate(value.latLng ?? value.LatLng);
  if (value?.latitudeE7 !== undefined || value?.latE7 !== undefined) return [number(value.longitudeE7 ?? value.lngE7) / 1e7, number(value.latitudeE7 ?? value.latE7) / 1e7];
  return [number(value?.longitude ?? value?.lng), number(value?.latitude ?? value?.lat)];
}
export function parseHistory(data, {allowEmpty = false, streams = new Map()} = {}) {
  const points = [];
  let skipped = 0;
  const identity = (value, prefix = 'google:') => (typeof value === 'string' && value.trim() && value.length <= 128 || Number.isSafeInteger(value)) ? prefix + String(value).trim() : '';
  const stream = (device = '', source = 0) => {
    if (!device && !source) return undefined;
    let sources = streams.get(device); if (!sources) { sources = new Map(); streams.set(device, sources); }
    if (!sources.has(source)) sources.set(source, {device, source});
    return sources.get(source);
  };
  const sourceCode = value => SOURCE_CODES[typeof value === 'string' ? value.toUpperCase() : ''] ?? 0;
  const add = (coords, time, accuracy, duration = 0, altitude, recordedSpeed, origin) => {
    const [lon, lat, z] = Array.isArray(coords) ? coords : [NaN, NaN], t = timestamp(time), a = number(accuracy), h = number(altitude ?? z), speed = number(recordedSpeed);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(t) || Math.abs(t) > 8.64e15) { skipped++; return; }
    if (points.length >= MAX_POINTS) throw new Error(`The import exceeds ${MAX_POINTS.toLocaleString('en')} locations. Export a shorter date range.`);
    points.push({lon, lat, t, accuracy: Number.isFinite(a) && a >= 0 ? a : null, duration: Math.max(0, Math.min(duration, 8.64e15 - t)) || 0, ...(Number.isFinite(h) ? {altitude: h} : {}), ...(Number.isFinite(speed) && speed >= 0 && speed <= 1000 ? {recordedSpeed: speed} : {}), ...(origin ? {stream: origin} : {})});
  };
  const segment = entry => {
    if (!entry || typeof entry !== 'object') { skipped++; return; }
    const visit = entry.visit ?? entry.placeVisit;
    const duration = entry.duration ?? visit?.duration ?? entry.activitySegment?.duration;
    const start = timestamp(entry.startTime ?? duration?.startTimestamp ?? duration?.startTimestampMs);
    const end = timestamp(entry.endTime ?? duration?.endTimestamp ?? duration?.endTimestampMs);
    const device = identity(entry.deviceTag);
    if (visit) add(coordinate(visit.topCandidate?.placeLocation ?? visit.location), start, undefined, Number.isFinite(end) ? end - start : 0, undefined, undefined, stream(device, -1));
    const activity = entry.activity ?? entry.activitySegment;
    const path = entry.timelinePath ?? activity?.simplifiedRawPath?.points ?? activity?.waypointPath?.waypoints;
    if (Array.isArray(path) && path.length) {
      for (const p of path) {
        if (!p || typeof p !== 'object') { skipped++; continue; }
        let t = p.time ?? p.timestamp ?? p.timestampMs;
        if (t === undefined && p.durationMinutesOffsetFromStartTime !== undefined) t = start + number(p.durationMinutesOffsetFromStartTime) * 60_000;
        // Untimed waypoints cannot be used as timestamped observations.
        add(coordinate(p.point ?? p), t, p.accuracyMeters ?? p.accuracy, 0, p.altitudeMeters ?? p.altitude, p.speedMetersPerSecond === undefined ? undefined : number(p.speedMetersPerSecond) * 3.6, stream(device, 6));
      }
    }
    if (activity) {
      add(coordinate(activity.start ?? activity.startLocation), start, undefined, 0, undefined, undefined, stream(device, -1));
      add(coordinate(activity.end ?? activity.endLocation), end, undefined, 0, undefined, undefined, stream(device, -1));
    }
  };
  if (data?.format === 'delta-compressed') {
    const invalid = () => { throw new Error('Invalid delta-compressed history.'); };
    if ((data.version !== undefined && data.version !== 2) || !Array.isArray(data.base) || data.base.length !== 3 || !Array.isArray(data.data) || data.data.length !== 3 || !data.data.every(Array.isArray) || !data.data.every(a => a.length === data.data[0].length)) invalid();
    const count = data.data[0].length + 1;
    if (count > MAX_POINTS) throw new Error(`The import exceeds ${MAX_POINTS.toLocaleString('en')} locations. Export a shorter date range.`);
    for (const key of ['accuracy', 'duration', 'altitude', 'recordedSpeed']) {
      const values = data[key];
      if (values !== undefined && (!Array.isArray(values) || values.length !== count || values.some(v => !(key !== 'duration' && v === null) && (typeof v !== 'number' || !Number.isFinite(v) || key !== 'altitude' && v < 0 || key === 'recordedSpeed' && v > 1000)))) invalid();
    }
    if (data.streams !== undefined || data.stream !== undefined) {
      if (!Array.isArray(data.streams) || data.streams.length > count || !Array.isArray(data.stream) || data.stream.length !== count) invalid();
      for (const entry of data.streams) if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Number.isInteger(entry.source) || entry.source < -1 || entry.source > 6 || typeof entry.device !== 'string' || entry.device.length > 128) invalid();
      if (data.stream.some(v => !Number.isInteger(v) || v < 0 || v > data.streams.length)) invalid();
    }
    let [lat, lon, t] = data.base.map(number);
    const append = i => {
      const before = points.length;
      const origin = data.stream?.[i] ? data.streams[data.stream[i] - 1] : null;
      add([lon / 1e7, lat / 1e7], t, data.accuracy?.[i], data.duration?.[i], data.altitude?.[i], data.recordedSpeed?.[i], origin ? stream(origin.device, origin.source) : undefined);
      if (points.length === before) invalid(); // A corrupt delta cannot be skipped safely.
    };
    append(0);
    for (let i = 0; i < data.data[0].length; i++) {
      lat += number(data.data[0][i]); lon += number(data.data[1][i]); t += number(data.data[2][i]);
      append(i + 1);
    }
  } else if (Array.isArray(data?.locations)) {
    for (const p of data.locations) {
      if (!p || typeof p !== 'object') { skipped++; continue; }
      add(coordinate(p), p.timestamp ?? p.timestampMs, p.accuracy, 0, p.altitudeMeters ?? p.altitude, p.speedMetersPerSecond === undefined ? undefined : number(p.speedMetersPerSecond) * 3.6, stream(identity(p.deviceTag), sourceCode(p.source)));
    }
  } else if (Array.isArray(data?.semanticSegments) || Array.isArray(data?.rawSignals)) {
    for (const key of ['semanticSegments', 'rawSignals']) if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error('Invalid Timeline collection.');
    for (const p of data.semanticSegments ?? []) segment(p);
    for (const entry of data.rawSignals ?? []) if (entry?.position) {
      const p = entry.position;
      add(coordinate(p), p.timestamp, p.accuracyMeters, 0, p.altitudeMeters, p.speedMetersPerSecond === undefined ? undefined : number(p.speedMetersPerSecond) * 3.6, stream(identity(p.deviceTag ?? entry.deviceTag), sourceCode(p.provider ?? p.source)));
    }
  } else if (Array.isArray(data?.semanticSegments ?? data?.timelineObjects ?? data)) {
    for (const p of data.semanticSegments ?? data.timelineObjects ?? data) segment(p);
  } else if (data?.type === 'FeatureCollection' && Array.isArray(data.features)) {
    for (const f of data.features) {
      if (f?.geometry?.type !== 'Point') { skipped++; continue; }
      const p = f.properties ?? {}, android = typeof p.provider === 'string' && Number.isFinite(p.time_long);
      const speed = p.speedMetersPerSecond ?? (android ? p.speed : undefined);
      add(f.geometry.coordinates, p.timestamp ?? p.time ?? p.time_long, p.accuracy, 0, p.altitudeMeters ?? p.altitude ?? p.elevation ?? p.ele, speed === undefined ? undefined : number(speed) * 3.6, stream(p.deviceTag !== undefined ? identity(p.deviceTag) : identity(p.deviceId, 'id:'), sourceCode(p.provider)));
    }
  } else throw new Error('Unsupported JSON. Use Google Records, Timeline, semantic history, delta-compressed history, or timestamped GeoJSON points.');
  if (!points.length && !allowEmpty) throw new Error('No valid timestamped locations were found in this file.');
  return {points, skipped};
}
export function preparePoints(points, {inferStationary = true} = {}) {
  points.sort((a, b) => a.t - b.t || a.lat - b.lat || a.lon - b.lon || (deviceKey(a) < deviceKey(b) ? -1 : deviceKey(a) > deviceKey(b) ? 1 : 0));
  // Compact the sorted array in place rather than cloning millions of objects.
  const unique = points;
  let duplicates = 0, length = 0, multipleDevices = false;
  for (const p of points) {
    const last = unique[length - 1];
    if (length && deviceKey(p) !== deviceKey(unique[0])) multipleDevices = true;
    if (last && last.t === p.t && last.lat === p.lat && last.lon === p.lon && deviceKey(last) === deviceKey(p)) {
      last.duration = Math.max(last.duration, p.duration);
      if (p.accuracy !== null && (last.accuracy === null || p.accuracy < last.accuracy)) {
        last.accuracy = p.accuracy;
        for (const key of ['altitude', 'recordedSpeed']) if (p[key] != null) last[key] = p[key];
      }
      for (const key of ['altitude', 'recordedSpeed']) if (last[key] == null && p[key] != null) last[key] = p[key];
      if (streamRank(p) > streamRank(last)) last.stream = p.stream;
      if (last.stream === undefined) delete last.stream;
      duplicates++; continue;
    }
    unique[length++] = p;
  }
  unique.length = length;
  // Stationary density excludes travel. Place history estimates area time separately.
  if (inferStationary) {
    const previous = multipleDevices ? new Map() : null;
    for (let i = 0; i < unique.length; i++) {
      const next = unique[i], p = previous ? previous.get(deviceKey(next)) : unique[i - 1];
      if (p) { const dt = next.t - p.t; if (!p.duration && dt > 0 && dt <= 30 * 60_000 && distance(p, next) <= 0.2) p.duration = dt; }
      previous?.set(deviceKey(next), next);
    }
  }
  return {points: unique, duplicates};
}
export function distance(a, b) {
  const lat = (b.lat - a.lat) * rad, lon = (b.lon - a.lon) * rad;
  const h = Math.sin(lat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(lon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}
// Accuracy filters visibility, not speed. Keep interval and implausible-speed safeguards;
// device speed, when present, is already normalized to km/h during import.
export function intervalSpeed(a, b) {
  if (deviceKey(a) !== deviceKey(b) || (a.stream?.source ?? 0) !== (b.stream?.source ?? 0) || a.stream?.source === -1) return null;
  const elapsed = b.t - a.t;
  if (elapsed <= 0 || elapsed > 15 * 60_000) return null;
  const km = distance(a, b), speed = km * 3_600_000 / elapsed;
  if (speed > 1000) return null;
  return a.recordedSpeed != null && b.recordedSpeed != null ? (a.recordedSpeed + b.recordedSpeed) / 2 : speed;
}
// Device measurements are independent of display filters. Estimate missing speed
// from temporal neighbours, skipping quality outliers without a per-point column.
export function pointSpeed(points, i, excluded, devices) {
  const p = points[i];
  if (p.stream?.source === -1) return null;
  if (p.recordedSpeed != null) return p.recordedSpeed;
  const neighbor = direction => {
    let next = devices ? devices.neighbor(i, direction) : i + direction;
    while (next >= 0 && next < points.length) {
      if (Math.abs(points[next].t - p.t) > 15 * 60_000) return -1;
      if (!excluded?.[next] && deviceKey(points[next]) === deviceKey(p) && (points[next].stream?.source ?? 0) === (p.stream?.source ?? 0)) return next;
      next = devices ? devices.neighbor(next, direction) : next + direction;
    }
    return -1;
  };
  const left = neighbor(-1), right = neighbor(1);
  const before = left >= 0 ? intervalSpeed(points[left], p) : null;
  const after = right >= 0 ? intervalSpeed(p, points[right]) : null;
  const dt1 = before === null ? 0 : p.t - points[left].t, dt2 = after === null ? 0 : points[right].t - p.t;
  return dt1 + dt2 ? ((before ?? 0) * dt1 + (after ?? 0) * dt2) / (dt1 + dt2) : null;
}
function projectY(lat) {
  const s = Math.sin(Math.max(-85.051129, Math.min(85.051129, lat)) * rad);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
export function project(lon, lat) { return [(lon + 180) / 360, projectY(lat)]; }
function unproject(x, y) { return [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / rad]; }
function inRing(x, y, ring) {
  let inside = false;
  for (let j = 0; j < ring.length - 1; j++) {
    const [ax, ay] = ring[j], [bx, by] = ring[j + 1];
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (Math.abs(cross) < 1e-12 * (Math.abs(bx - ax) + Math.abs(by - ay)) && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}
export function wrappedBounds(points, indices = null, runs = null) {
  const length = runs ? runs.reduce((n, [a, b]) => n + b - a, 0) : indices?.length ?? points.length;
  if (!length) return null;
  const lons = new Float64Array(length);
  let cursor = 0, south = 90, north = -90;
  for (const [a, b] of runs ?? [[0, length]]) for (let i = a; i < b; i++) {
    const p = points[indices ? indices[i] : i];
    lons[cursor++] = (p.lon + 360) % 360;
    south = Math.min(south, p.lat); north = Math.max(north, p.lat);
  }
  lons.sort();
  let gap = -1, index = 0;
  for (let i = 0; i < lons.length; i++) {
    const size = (i === lons.length - 1 ? lons[0] + 360 : lons[i + 1]) - lons[i];
    if (size > gap) { gap = size; index = i; }
  }
  let west = lons[(index + 1) % lons.length], east = lons[index];
  if (east < west) east += 360;
  if (west > 180) { west -= 360; east -= 360; }
  return [[west, Math.max(-85, Math.min(85, south))], [east, Math.min(85, Math.max(-85, north))]];
}

function lowerBound(points, time, inclusive = false) {
  let lo = 0, hi = points.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (points[m].t < time || (inclusive && points[m].t === time)) lo = m + 1; else hi = m; }
  return lo;
}

// Exact one-dimensional bounds of a cubic Bézier, including interior extrema.
function cubicRange(p0, p1, p2, p3) {
  let low = Math.min(p0, p3), high = Math.max(p0, p3);
  const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0;
  const include = t => {
    if (t > 0 && t < 1) {
      const u = 1 - t, value = u ** 3 * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t ** 3 * p3;
      low = Math.min(low, value); high = Math.max(high, value);
    }
  };
  if (Math.abs(a) < Number.EPSILON) { if (b) include(-c / b); }
  else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant >= 0) { const root = Math.sqrt(discriminant); include((-b - root) / (2 * a)); include((-b + root) / (2 * a)); }
  }
  return [low, high];
}

// Calendar-aligned overview bins. Keep roughly 10px per bar; unusually long
// histories fall back to years rather than allocating unbounded quarter bins.
function histogramPlan(min, max, budget) {
  const firstDay = Math.floor(min / DAY), lastDay = Math.floor(max / DAY);
  const month = t => { const d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const monthStart = m => { const d = new Date(0); d.setUTCFullYear(Math.floor(m / 12), (m % 12 + 12) % 12, 1); return d.getTime(); };
  const firstMonth = month(min), lastMonth = month(max);
  const periods = [
    ['day', firstDay, lastDay, i => i * DAY],
    ['week', Math.floor((firstDay + 3) / 7), Math.floor((lastDay + 3) / 7), i => (i * 7 - 3) * DAY],
    ['month', firstMonth, lastMonth, monthStart],
    ['quarter', Math.floor(firstMonth / 3), Math.floor(lastMonth / 3), i => monthStart(i * 3)],
  ];
  let period = periods.find(([, first, last]) => last - first + 1 <= budget);
  if (!period) {
    const firstYear = Math.floor(firstMonth / 12), lastYear = Math.floor(lastMonth / 12);
    // 1, 2, 5, 10… calendar years, including histories with widely separated dates.
    let step;
    for (let power = 1; !step; power *= 10) step = [1, 2, 5].map(n => n * power).find(n => Math.floor(lastYear / n) - Math.floor(firstYear / n) + 1 <= budget);
    period = [step === 1 ? 'year' : `${step} years`, Math.floor(firstYear / step), Math.floor(lastYear / step), i => monthStart(i * step * 12)];
  }
  const [unit, first, last, boundary] = period, ranges = [];
  for (let i = first; i <= last; i++) {
    // Clip only the outer bins to the imported UTC dates, preserving empty bins.
    const start = i === first ? firstDay * DAY : boundary(i);
    const end = i === last ? lastDay * DAY + DAY - 1 : boundary(i + 1) - 1;
    ranges.push({start, end});
  }
  return {unit, ranges};
}
function hexRound(q, r) {
  const s = -q - r;
  let x = Math.round(q), y = Math.round(r), z = Math.round(s);
  const dx = Math.abs(x - q), dy = Math.abs(y - r), dz = Math.abs(z - s);
  if (dx > dy && dx > dz) x = -y - z;
  else if (dy > dz) y = -x - z;
  return [x, y];
}
const collection = features => ({type: 'FeatureCollection', features});
const EMPTY = collection([]);
const hour = t => Math.floor(((t % DAY) + DAY) % DAY / 3_600_000);
function selectedMillis(from, until, {start = -Infinity, end = Infinity, hourStart = 0, hourEnd = 24}) {
  from = Math.max(from, start); until = Math.min(until, end + 1);
  if (until <= from) return 0;
  if (hourStart === 0 && hourEnd === 24) return until - from;
  const span = (hourEnd - hourStart) * 3_600_000;
  const elapsed = t => Math.floor(t / DAY) * span + Math.max(0, Math.min(span, t - Math.floor(t / DAY) * DAY - hourStart * 3_600_000));
  return elapsed(until) - elapsed(from);
}
function accepts(p, accuracy, hourStart, hourEnd, accuracyMin = 0, accuracyUnknown = true) {
  if (p.accuracy == null ? !accuracyUnknown : p.accuracy < accuracyMin || accuracy && !(p.accuracy < accuracy)) return false;
  if (hourStart === 0 && hourEnd === 24) return true;
  const h = hour(p.t);
  return h >= hourStart && h < hourEnd;
}

const uncertainty = (a, b) => Math.max(.006, ((a.accuracy ?? 0) + (b.accuracy ?? 0)) / 1000);
const impossible = (a, b, km = distance(a, b)) => b.t >= a.t && b.t - a.t <= 6 * 3_600_000 && km - ((a.stream?.source ?? 0) === (b.stream?.source ?? 0) ? 1 : 3) * uncertainty(a, b) > (b.t - a.t) / 3_600_000 * 1000;
// A source handover alone does not establish a spike. Mixed-source evidence
// needs a less precise candidate bracketed by more precise observations; its
// own accuracy then decides, without a cliff at a fixed precision ratio.
function comparable(a, b, c) {
  const source = b.stream?.source ?? 0, left = a.stream?.source ?? 0, right = c.stream?.source ?? 0;
  return source === left && source === right || source !== left && source !== right
    && a.accuracy != null && c.accuracy != null && (b.accuracy == null || b.accuracy > Math.max(a.accuracy, c.accuracy));
}
// One byte per observation. First identify isolated spikes, preserving their
// neighbours. Unresolvable same-source conflicts are conservatively excluded.
export function outlierFlags(points, options = {}, devices) {
  const firstDevice = points.length ? deviceKey(points[0]) : '', firstSource = points[0]?.stream?.source ?? 0;
  const stationary = (at, length, flags, record) => {
    if (!(options.stationaryWindow > 0)) return;
    markStationarySpikes(at, length, flags, options.stationaryWindow);
    if (record) classifyMotion(at, length, flags, options.stationaryWindow, record);
  };
  if (points.every(p => deviceKey(p) === firstDevice && (p.stream?.source ?? 0) === firstSource)) {
    const flags = firstSource === -1 ? new Uint8Array(points.length) : detectOutliers(points, options);
    if (firstSource !== -1) stationary(i => points[i], points.length, flags, options.motionState);
    return flags;
  }
  // Outliers use all positional sources of a device, before display filters.
  // Reuse the existing device order; only semantic event boundaries are omitted.
  devices ??= createDeviceIndex(points);
  const semantic = points.some(p => p.stream?.source === -1), globalAt = i => devices.order ? devices.order[i] : i;
  let flags;
  if (devices.groups.length === 1 && !semantic) flags = detectOutliers(points, options);
  else {
    flags = new Uint8Array(points.length);
    for (const [from, to] of devices.ranges(0, points.length)) {
      const positions = semantic ? new Uint32Array(to - from) : null;
      let length = to - from;
      if (positions) {
        length = 0;
        for (let at = from; at < to; at++) { const i = globalAt(at); if (points[i].stream?.source !== -1) positions[length++] = i; }
      }
      const index = i => positions ? positions[i] : globalAt(from + i);
      const local = detectOutliers(points, options, i => points[index(i)], length);
      for (let i = 0; i < length; i++) flags[index(i)] = local[i];
    }
  }
  if (!(options.stationaryWindow > 0)) return flags;
  // Stationary-motion estimates retain each source's own cadence and accuracy.
  const byDevice = new Map(), groups = [];
  const groupFor = p => {
    const device = deviceKey(p), source = p.stream?.source ?? 0;
    if (source === -1) return null;
    let sources = byDevice.get(device); if (!sources) { sources = new Map(); byDevice.set(device, sources); }
    let group = sources.get(source);
    if (!group) { group = {count: 0}; sources.set(source, group); groups.push(group); }
    return group;
  };
  for (const p of points) { const group = groupFor(p); if (group) group.count++; }
  let size = 0; for (const group of groups) { group.from = group.cursor = size; size += group.count; }
  const indices = new Uint32Array(size);
  for (let i = 0; i < points.length; i++) { const group = groupFor(points[i]); if (group) indices[group.cursor++] = i; }
  for (const group of groups) {
    const local = new Uint8Array(group.count);
    for (let i = 0; i < group.count; i++) local[i] = flags[indices[group.from + i]];
    const record = options.motionState ? (i, state) => options.motionState(indices[group.from + i], state) : undefined;
    stationary(i => points[indices[group.from + i]], group.count, local, record);
    for (let i = 0; i < group.count; i++) flags[indices[group.from + i]] = local[i];
  }
  return flags;
}

// Classify local motion, not the net direction over a long trip. Adjacent-step
// alignment preserves bends/circles; a compact noisy cloud is not fast travel.
// Only a packed state is retained: original speed, stationary, or insufficient evidence.
function classifyMotion(at, length, excluded, seconds, record) {
  const half = Math.max(15, Math.min(600, seconds)) * 500, errors = new Float64Array(9);
  let lo = 0, hi = 0;
  for (let i = 0; i < length; i++) {
    const p = at(i);
    while (p.t - at(lo).t > half) lo++;
    while (hi + 1 < length && at(hi + 1).t - p.t <= half) hi++;
    if (excluded[i] || p.recordedSpeed != null || lo === i && hi === i) continue;
    const scaleX = 111195 * Math.cos(p.lat * rad);
    let count = 0, steps = 0, left = 0, right = 0, top = 0, bottom = 0;
    let firstTime, lastTime, previousTime, previousX, previousY, oldX, oldY, oldLength, dot = 0, weight = 0, travelled = 0, maxSpeed = 0;
    // Up to four fixes per side span the whole window, so dense recordings use
    // the selected context. Sparse windows still use every fix.
    for (let step = -4, previous = -1; step <= 4; step++) {
      const k = i + Math.round(step * (step < 0 ? i - lo : hi - i) / 4);
      if (k === previous) continue;
      previous = k;
      const q = at(k);
      if (excluded[k]) continue;
      const lon = q.lon - p.lon, x = (lon - 360 * Math.round(lon / 360)) * scaleX, y = (q.lat - p.lat) * 111195;
      errors[count] = q.accuracy ?? 0;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      // Neither stationary rule can accept a cloud wider than 100 metres.
      // Stop examining an obviously moving neighbourhood immediately.
      if ((right - left) ** 2 + (bottom - top) ** 2 > 10000) { count = 0; break; }
      firstTime ??= q.t; lastTime = q.t;
      if (count) {
        const dx = x - previousX, dy = y - previousY, step = Math.hypot(dx, dy); travelled += step;
        if (q.t > previousTime) maxSpeed = Math.max(maxSpeed, step * 3600 / (q.t - previousTime));
        if (oldLength && step) { dot += oldX * dx + oldY * dy; weight += oldLength * step; }
        if (step) { oldX = dx; oldY = dy; oldLength = step; steps++; }
      }
      previousX = x; previousY = y; previousTime = q.t; count++;
    }
    if (count < 2 || lastTime <= firstTime) continue;
    const extent = Math.hypot(right - left, bottom - top), alignment = weight ? dot / weight : 1;
    // Persistent direction and pace indicate movement even inside uncertainty.
    // One fast fix followed by tiny corrections does not establish persistence.
    if (alignment > .8 && extent > 1 && (maxSpeed <= 6 || steps >= 3 && maxSpeed <= 2 * travelled * 3600 / (lastTime - firstTime))) continue;
    errors.fill(Infinity, count); errors.sort();
    const accuracy = (errors[(count - 1) >>> 1] + errors[count >>> 1]) / 2, noise = Math.max(3, Math.SQRT2 * accuracy);
    if (extent <= noise || weight && alignment < .15 && extent <= Math.max(15, Math.min(50, 3 * noise))) {
      record(i, extent < .001 || count >= 3 && lastTime - firstTime >= 5000 ? 1 : 2);
    }
  }
}

// Check short excursions locally: matching entry/return positions plus one
// quiet neighbour are evidence of a stable location, even in a sparse archive.
// A wider context may contain real movement; it need not be stationary throughout.
function markStationarySpikes(at, length, flags, seconds) {
  const windowMs = Math.max(15, Math.min(600, seconds)) * 1000, radius = .015;
  for (let i = 1; i < length - 1; i++) {
    if (flags[i]) continue;
    const anchor = at(i - 1), first = at(i), entry = first.t - anchor.t;
    if (flags[i - 1] || entry <= 0 || entry >= windowMs) continue;
    const outward = distance(anchor, first);
    if (outward <= .05) continue;
    for (let end = i + 1; end < Math.min(length, i + 4); end++) {
      const back = at(end), elapsed = back.t - anchor.t;
      if (back.t <= first.t || elapsed > windowMs) break;
      const separation = distance(anchor, back);
      if (separation <= radius) {
        if (flags[end] || separation * 3600000 / elapsed > 3) break;
        const before = i > 1 ? at(i - 2) : null, after = end + 1 < length ? at(end + 1) : null;
        const quietBefore = before && !flags[i - 2] && anchor.t > before.t && anchor.t - before.t <= windowMs && distance(before, anchor) <= radius;
        const quietAfter = after && !flags[end + 1] && after.t > back.t && after.t - back.t <= windowMs && distance(back, after) <= radius;
        const last = at(end - 1), exit = back.t - last.t;
        if ((quietBefore || quietAfter) && exit > 0 && Math.min(outward * 3600000 / entry, distance(last, back) * 3600000 / exit) > DEFAULT_OUTLIER_TOLERANCE) {
          flags.fill(1, i, end); i = end - 1;
        }
        break;
      }
      if (separation <= .05) break;
    }
  }
}

function detectOutliers(points, {tolerance = DEFAULT_OUTLIER_TOLERANCE} = {}, at = i => points[i], length = points.length) {
  tolerance = Number.isFinite(tolerance) ? Math.max(0, Math.min(200, tolerance)) : DEFAULT_OUTLIER_TOLERANCE;
  const flags = new Uint8Array(length);
  for (let i = 1; i < length - 1; i++) {
    if (flags[i - 1]) continue;
    const a = at(i - 1), b = at(i), c = at(i + 1);
    const dt1 = (b.t - a.t) / 1000, dt2 = (c.t - b.t) / 1000;
    if (dt1 < 0 || dt2 < 0 || dt1 + dt2 === 0 || dt1 > 21600 || dt2 > 21600) continue;
    const ab = distance(a, b), bc = distance(b, c), speedSpike = impossible(a, b, ab) && impossible(b, c, bc);
    if (!speedSpike && !comparable(a, b, c)) continue;
    if (!speedSpike && (dt1 <= 0 || dt2 <= 0 || dt1 > 120 || dt2 > 120)) continue;
    const ac = distance(a, c);
    if (impossible(a, c, ac)) continue;
    if (speedSpike) { flags[i] = 1; continue; }
    const excess = ab + bc - ac;
    const deltaV = Math.sqrt(Math.max(0, ab * ab / (dt1 * dt1) + bc * bc / (dt2 * dt2) - (ac * ac - ab * ab - bc * bc) / (dt1 * dt2))) * 1000;
    if (excess > Math.max(.05, 2 * (uncertainty(a, b) + uncertainty(b, c))) && deltaV * 2 / (dt1 + dt2) > 15) flags[i] = 1;
  }
  let previous = -1;
  for (let i = 1; i < length; i++) {
    if (flags[i - 1]) continue;
    if (!flags[i] && impossible(at(i - 1), at(i))) {
      const a = at(i - 1), b = at(i);
      // A stale location can repeat for several fixes. Reject the short burst
      // only when both transitions are impossible and bypassing it is plausible.
      let rejoined = -1, last = i;
      for (let j = i + 1, checked = 0; j < length && checked < 8; j++) {
        if (flags[j]) continue;
        const c = at(j);
        if (c.t - a.t > 6 * 3_600_000) break;
        checked++;
        if (!impossible(a, c)) { if (impossible(at(last), c)) rejoined = j; break; }
        last = j;
      }
      if (rejoined >= 0) {
        flags.fill(1, i, rejoined); previous = i - 1; i = rejoined - 1; continue;
      }
      // A conflicting source handover needs two-sided evidence above. A pair
      // alone cannot tell which source is stale; do not discard both endpoints.
      if ((a.stream?.source ?? 0) === (b.stream?.source ?? 0)) {
        const before = previous >= 0 && a.t > at(previous).t && a.t - at(previous).t <= 120_000 && !impossible(at(previous), a);
        const after = i + 1 < length && !flags[i + 1] && at(i + 1).t > b.t && at(i + 1).t - b.t <= 120_000 && !impossible(b, at(i + 1));
        if (before && !after || (b.accuracy ?? 0) > Math.max(50, 3 * (a.accuracy ?? 0))) flags[i] = 1;
        else if (after && !before || (a.accuracy ?? 0) > Math.max(50, 3 * (b.accuracy ?? 0))) flags[i - 1] = 1;
        else flags[i - 1] = flags[i] = 1;
      }
    }
    if (!flags[i - 1]) previous = i - 1;
  }
  // Compare original neighbouring segments, before any display filters. A tiny
  // ring reuses distances; the two scratch arrays hold at most eight samples.
  // Soft decisions never alter the context, so raising the allowance can only
  // retain more observations, without adding a score/property to each point.
  const km = new Float64Array(16), samples = new Float64Array(8), deviations = new Float64Array(8);
  const context = 15 * 60_000;
  let loaded = 0;
  const median = (values, count) => count % 2 ? values[count >>> 1] : (values[count / 2 - 1] + values[count / 2]) / 2;
  for (let i = 1; i < length - 1; i++) {
    while (loaded < Math.min(length - 1, i + 5)) { loaded++; km[loaded & 15] = distance(at(loaded - 1), at(loaded)); }
    if (flags[i]) continue;
    const a = at(i - 1), b = at(i), c = at(i + 1), dt1 = b.t - a.t, dt2 = c.t - b.t;
    if (!comparable(a, b, c)) continue;
    if (dt1 <= 0 || dt2 <= 0 || dt1 > context || dt2 > context) continue;
    const ab = km[i & 15], bc = km[(i + 1) & 15], speed = Math.min(ab * 3_600_000 / dt1, bc * 3_600_000 / dt2);
    if (speed <= tolerance) continue;
    let count = 0, before = 0;
    for (let side = -1; side <= 1; side += 2) {
      for (let offset = 0; offset < 4; offset++) {
        const j = side < 0 ? i - 1 - offset : i + 2 + offset;
        if (j < 1 || j >= length) break;
        const first = at(j - 1), last = at(j), elapsed = last.t - first.t;
        if (elapsed > context || Math.max(Math.abs(b.t - first.t), Math.abs(last.t - b.t)) > context) break;
        if (elapsed <= 0) continue;
        const value = km[j & 15] * 3_600_000 / elapsed;
        if (value <= 1000) { samples[count++] = value; if (side < 0) before++; }
      }
    }
    if (count < 4 || !before || before === count) continue;
    samples.fill(Infinity, count); samples.sort();
    const typical = median(samples, count);
    if (speed <= typical + tolerance) continue;
    for (let j = 0; j < count; j++) deviations[j] = Math.abs(samples[j] - typical);
    deviations.fill(Infinity, count); deviations.sort();
    const spread = 3 * 1.4826 * median(deviations, count);
    const limit = typical + Math.max(tolerance, spread);
    if (speed <= limit) continue;
    const ac = distance(a, c), bypass = Math.max(0, ac - uncertainty(a, c)) * 3_600_000 / (dt1 + dt2);
    const precision = Math.min(a.accuracy ?? Infinity, b.accuracy ?? Infinity, c.accuracy ?? Infinity);
    const resolution = Math.max(.01, Number.isFinite(precision) ? precision / 1000 : 0);
    // A fix from another source must also lie beyond its own stated accuracy from
    // the position its neighbours imply at that time.
    const share = dt1 / (dt1 + dt2), lon = c.lon - a.lon;
    const implied = {lat: a.lat + (c.lat - a.lat) * share, lon: a.lon + (lon - 360 * Math.round(lon / 360)) * share};
    const own = (b.stream?.source ?? 0) !== (a.stream?.source ?? 0) && b.accuracy != null ? Math.max(resolution, b.accuracy / 1000) : 0;
    // The bypass check has its own fixed noise allowance. Reusing the adjustable
    // limit here could make a looser setting accept a bypass and remove more fixes.
    if (bypass <= typical + Math.max(DEFAULT_OUTLIER_TOLERANCE, spread) && ab + bc - ac > resolution && distance(b, implied) > own) flags[i] = 1;
  }
  return flags;
}

// Drawn areas use straight edges in the map's Mercator plane. Longitudes unwrap
// around the first corner so small areas crossing the dateline stay small.
export function placePolygon(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 3 || coordinates.length > 65) throw new Error('Choose an area with 3–64 corners.');
  const ring = [];
  for (const c of coordinates) {
    if (!Array.isArray(c) || c.length !== 2 || !c.every(Number.isFinite) || Math.abs(c[0]) > 1e6 || Math.abs(c[1]) > 90) throw new Error('Invalid area coordinates.');
    let [lon, lat] = c;
    if (ring.length) lon += 360 * Math.round((ring.at(-1)[0] - lon) / 360);
    if (!ring.length || lon !== ring.at(-1)[0] || lat !== ring.at(-1)[1]) ring.push([lon, lat]);
  }
  if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring.pop();
  if (ring.length < 3 || ring.length > 64) throw new Error('Choose an area with 3–64 distinct corners.');
  const xy = ring.map(([lon, lat]) => project(lon, lat));
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  let area = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i], b = xy[(i + 1) % xy.length];
    area += cross(xy[0], a, b);
    for (let j = i + 2; j < xy.length; j++) {
      if (i === 0 && j === xy.length - 1) continue;
      const c = xy[j], d = xy[(j + 1) % xy.length];
      if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0 && Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) && Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]))) throw new Error('Area edges cross. Undo a corner and try again.');
    }
  }
  if (Math.abs(area) < 1e-24 || Math.max(...ring.map(c => c[0])) - Math.min(...ring.map(c => c[0])) > 360) throw new Error('Choose a larger, non-overlapping area.');
  return {type: 'Polygon', coordinates: [[...ring, ring[0]]]};
}

const STOP_TIME = 5 * 60_000, RECORDING_GAP = 15 * 60_000;
// A fixed anchor bounds a stay: a slowly moving anchor would absorb a walk.
// Coalesce coverage as we scan, keeping intervals per stay, never per location.
function detectStays(points, at, begin, finish, radius, emit, minimum = STOP_TIME) {
  let anchor = null, previous = null, first = 0, last = 0, covered = -Infinity, intervals = [];
  const add = (from, until) => {
    if (until <= from) return;
    const tail = intervals.at(-1);
    if (tail && from <= tail[1]) tail[1] = Math.max(tail[1], until);
    else intervals.push([from, until]);
    covered = Math.max(covered, until);
  };
  const flush = (exit = Infinity, outside = false) => {
    // preparePoints infers short durations from the next nearby fix. A fix
    // outside this smaller stay radius cannot establish that final interval.
    if (outside && previous.stream?.source !== -1 && previous.duration <= 30 * 60_000 && previous.t + previous.duration === exit) exit = previous.t;
    let duration = 0;
    for (const span of intervals) { span[1] = Math.min(span[1], exit); duration += Math.max(0, span[1] - span[0]); }
    if (duration >= minimum) emit({lon: anchor.lon, lat: anchor.lat, first, last, intervals: intervals.filter(([a, b]) => b > a)});
    anchor = previous = null; intervals = []; covered = -Infinity;
  };
  for (let position = begin; position < finish; position++) {
    const i = at(position);
    if (i < 0) continue;
    const p = points[i];
    if (anchor) {
      const outside = distance(anchor, p) * 1000 > radius;
      if (p.t < previous.t || p.t - Math.max(previous.t, covered) >= RECORDING_GAP || outside) flush(p.t, outside);
    }
    if (!anchor) { anchor = p; first = position; }
    else if (p.t - previous.t < RECORDING_GAP) add(previous.t, p.t);
    add(p.t, p.t + p.duration);
    previous = p; last = position;
  }
  if (anchor) flush();
}

function groupedPlaces(points, ranges, at, radius, options, minimum, progress) {
  progress?.('Finding stops');
  const grid = new Map(); let places = [];
  // Visit spans keep the observations available for two passes without storing
  // another index per point. Windows between fixes use the stay's context.
  const eachPoint = (first, last, emit) => {
    let count = 0;
    for (let position = first; position <= last; position++) {
      const i = at(position);
      if (i < 0) continue;
      const p = points[i];
      if (selectedMillis(p.t, p.t + Math.max(1, p.duration), options) <= 0) continue;
      emit(p); count++;
    }
    if (!count) for (let position = first; position <= last; position++) {
      const i = at(position);
      if (i >= 0) { emit(points[i]); count++; }
    }
    return count;
  };
  // Three-dimensional sphere cells also work near the poles and date line.
  const keyAt = (p, metres = radius) => {
    const scale = 6_371_000 / metres, lat = p.lat * rad, lon = p.lon * rad;
    return [Math.floor(scale * Math.cos(lat) * Math.cos(lon)), Math.floor(scale * Math.cos(lat) * Math.sin(lon)), Math.floor(scale * Math.sin(lat))];
  };
  const add = stay => {
    const intervals = stay.intervals.filter(([a, b]) => selectedMillis(a, b, options) > 0);
    if (!intervals.length) return;
    const [x, y, z] = keyAt(stay);
    let nearest = null, separation = radius;
    for (let a = x - 1; a <= x + 1; a++) for (let b = y - 1; b <= y + 1; b++) for (let c = z - 1; c <= z + 1; c++) {
      for (const place of grid.get(`${a}:${b}:${c}`) ?? []) {
        const d = distance(place, stay) * 1000;
        if (d <= separation) { nearest = place; separation = d; }
      }
    }
    if (!nearest) {
      nearest = {lon: stay.lon, lat: stay.lat, x: 0, y: 0, z: 0, count: 0, intervals: [], stays: []}; places.push(nearest);
      const key = `${x}:${y}:${z}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(nearest);
    }
    // Sum unit vectors, so the centroid also works across the date line and
    // near the poles. Keep the grouping anchor fixed until all visits are added.
    nearest.count += eachPoint(stay.first, stay.last, p => {
      const lat = p.lat * rad, lon = p.lon * rad, cos = Math.cos(lat);
      nearest.x += cos * Math.cos(lon); nearest.y += cos * Math.sin(lon); nearest.z += Math.sin(lat);
    });
    for (const span of intervals) nearest.intervals.push(span);
    nearest.stays.push([intervals[0][0], intervals.at(-1)[1], stay.first, stay.last]);
  };
  for (const [begin, finish] of ranges) detectStays(points, at, begin, finish, radius, add, minimum);
  progress?.('Grouping places');
  // Merge connected centres within two detection radii. Keep each pass's
  // coordinates fixed so A–B–C chains join even after A and B have merged.
  // Recheck the new centroids: they can bring previously separate groups close.
  const root = place => place.parent ? place.parent = root(place.parent) : place;
  let previous;
  do {
    previous = places.length;
    grid.clear();
    for (const place of places) {
      place.lon = Math.atan2(place.y, place.x) / rad;
      place.lat = Math.atan2(place.z, Math.hypot(place.x, place.y)) / rad;
    }
    for (const place of places) {
      const [x, y, z] = keyAt(place, 2 * radius);
      for (let a = x - 1; a <= x + 1; a++) for (let b = y - 1; b <= y + 1; b++) for (let c = z - 1; c <= z + 1; c++) {
        for (const other of grid.get(`${a}:${b}:${c}`) ?? []) {
          let into = root(place), from = root(other);
          if (into === from || distance(place, other) * 1000 >= 2 * radius) continue;
          // Smaller components join larger ones, keeping tree depth and copies bounded.
          if (into.count < from.count) [into, from] = [from, into];
          from.parent = into;
          into.x += from.x; into.y += from.y; into.z += from.z; into.count += from.count;
          for (const span of from.intervals) into.intervals.push(span);
          for (const stay of from.stays) into.stays.push(stay);
        }
      }
      const key = `${x}:${y}:${z}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(place);
    }
    places = places.filter(place => !place.parent);
  } while (places.length < previous);
  let distances = new Float64Array(0);
  const features = places.map((place, index) => {
    if ((index & 63) === 0) progress?.('Measuring places', index, places.length);
    if (distances.length < place.count) distances = new Float64Array(place.count);
    let count = 0;
    for (const [, , first, last] of place.stays) eachPoint(first, last, p => { distances[count++] = distance(place, p) * 1000; });
    const percentile = distances.subarray(0, count).sort()[Math.ceil(count * .95) - 1];
    // The 64-sided outline needs 0.12% padding to contain its target circle.
    const areaRadius = Math.max(1, percentile) / Math.cos(Math.PI / 64);
    let minutes = 0, until = -Infinity, visits = 0, lastVisit = -Infinity;
    for (const [a, b] of place.intervals.sort((a, b) => a[0] - b[0])) {
      minutes += selectedMillis(Math.max(a, until), b, options) / 60_000; until = Math.max(until, b);
    }
    for (const [a, b] of place.stays.sort((a, b) => a[0] - b[0])) {
      if (a - lastVisit >= RECORDING_GAP) visits++;
      lastVisit = Math.max(lastVisit, b);
    }
    return {type: 'Feature', properties: {cell: `place:${index}:${radius}`, minutes, visits, areaRadius}, geometry: {type: 'Point', coordinates: [place.lon, place.lat]}};
  });
  progress?.('Measuring places', places.length, places.length);
  return {features, bounds: wrappedBounds(places), radius};
}

// A small bounding-box tree, built lazily. Binary batches let the same index
// accept representative paths without rebuilding the complete tree per trip.
// A truthy visit result stops the search as soon as a suitable edge is found.
function corridorIndex() {
  let pending = [], stamp = 0; const roots = [], seen = new Map(), stack = [], tail = {};
  const build = edges => {
    let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
    for (const e of edges) { west = Math.min(west, e.ax, e.bx); east = Math.max(east, e.ax, e.bx); north = Math.min(north, e.ay, e.by); south = Math.max(south, e.ay, e.by); }
    const node = {west, east, north, south};
    if (edges.length <= 12) node.edges = edges;
    else {
      const x = east - west > south - north;
      edges.sort((a, b) => x ? a.ax + a.bx - b.ax - b.bx : a.ay + a.by - b.ay - b.by);
      const middle = edges.length >>> 1;
      node.left = build(edges.slice(0, middle)); node.right = build(edges.slice(middle));
    }
    return node;
  };
  return {
    add(edge) {
      // Index long diagonals in short pieces; keep their original geometry and
      // visit the original edge only once. Broad boxes otherwise overlap whole
      // cities and defeat the tree, especially with years of driving records.
      const steps = Math.ceil(Math.max(Math.abs(edge.dx), Math.abs(edge.dy)) * 16384);
      if (steps <= 1) { pending.push(edge); return; }
      for (let i = 0; i < steps; i++) pending.push({
        ax: edge.ax + edge.dx * i / steps, ay: edge.ay + edge.dy * i / steps,
        bx: edge.ax + edge.dx * (i + 1) / steps, by: edge.ay + edge.dy * (i + 1) / steps,
        edge,
      });
    },
    search(edge, pad, visit) {
      stamp++;
      if (pending.length >= 128) {
        let edges = pending, level = Math.ceil(Math.log2(edges.length)); pending = [];
        while (roots[level]) { edges = edges.concat(roots[level].edges); roots[level++] = null; }
        roots[level] = {edges, node: build(edges)};
      }
      const west = Math.min(edge.ax, edge.bx) - pad, east = Math.max(edge.ax, edge.bx) + pad;
      const north = Math.min(edge.ay, edge.by) - pad, south = Math.max(edge.ay, edge.by) + pad;
      // A diagonal's bounding box can include an entire city. Project each
      // candidate box onto its normal to reject boxes outside the travel strip.
      const nx = -edge.dy, ny = edge.dx, origin = nx * edge.ax + ny * edge.ay, reach = pad * Math.sqrt(edge.l2);
      const outside = (west, east, north, south) =>
        nx * (nx >= 0 ? west : east) + ny * (ny >= 0 ? north : south) > origin + reach ||
        nx * (nx >= 0 ? east : west) + ny * (ny >= 0 ? south : north) < origin - reach;
      // Reuse an explicit traversal stack instead of allocating recursive
      // visitors for every probe. Pending edges are visited after indexed roots.
      stack.length = 0; tail.edges = pending; stack.push(tail);
      for (let i = roots.length - 1; i >= 0; i--) if (roots[i]) stack.push(roots[i].node);
      while (stack.length) {
        const node = stack.pop();
        if (node !== tail && (node.east < west || node.west > east || node.south < north || node.north > south || outside(node.west, node.east, node.north, node.south))) continue;
        if (!node.edges) { stack.push(node.right, node.left); continue; }
        for (const e of node.edges) {
          const left = Math.min(e.ax, e.bx), right = Math.max(e.ax, e.bx), top = Math.min(e.ay, e.by), bottom = Math.max(e.ay, e.by);
          if (right < west || left > east || bottom < north || top > south || outside(left, right, top, bottom)) continue;
          if (e.edge) {
            if (seen.get(e.edge) === stamp) continue;
            seen.set(e.edge, stamp);
          }
          if (visit(e.edge ?? e)) return true;
        }
      }
      return false;
    },
  };
}

// Whether a overlaps the finite, parallel corridor around b. Reversed travel
// matches; crossing paths do not. There are no cell/heading boundaries.
function corridorOverlap(a, b, radius) {
  const dot = a.dx * b.dx + a.dy * b.dy;
  if (dot * dot < .75 * a.l2 * b.l2) return null; // At most 30 degrees apart.
  let low = 0, high = 1;
  const clip = (origin, change, min, max) => {
    if (Math.abs(change) < 1e-30) return origin >= min && origin <= max;
    let from = (min - origin) / change, to = (max - origin) / change;
    if (from > to) [from, to] = [to, from];
    low = Math.max(low, from); high = Math.min(high, to);
    return high - low > 1e-9;
  };
  const x = a.ax - b.ax, y = a.ay - b.ay;
  const cross = x * b.dy - y * b.dx, limit = radius * Math.sqrt(b.l2);
  if (!clip(cross, a.dx * b.dy - a.dy * b.dx, -limit, limit) || !clip(x * b.dx + y * b.dy, dot, 0, b.l2)) return null;
  return true;
}

function frequentCorridors(points, selection, radius, projectedY, isStationary, progress) {
  const {indices, runs} = selection, trips = [];
  const observed = corridorIndex(), network = corridorIndex();
  if (!selection.frequentStops) progress?.('Finding stops');
  const stops = selection.frequentStops ??= runs.map(([a, b]) => {
    const found = [];
    detectStays(points, i => indices[i], a, b, 100, stay => found.push([stay.first, stay.last]));
    return found;
  });
  let trip;
  const beginTrip = () => { trip = {id: trips.length, edges: [], length: 0, accuracy: 0}; trips.push(trip); };
  for (let run = 0; run < runs.length; run++) {
    const [from, to] = runs[run], stationary = stops[run];
    let anchor = from, stop = 0; beginTrip();
    for (let j = from + 1; j < to; j++) {
      while (stop < stationary.length && j > stationary[stop][1] + 1) stop++;
      const stay = stationary[stop];
      if (stay && j > stay[0] && j <= stay[1]) { anchor = j; continue; }
      const b = points[indices[j]], previous = points[indices[j - 1]];
      if (b.t - previous.t >= RECORDING_GAP) { anchor = j; beginTrip(); continue; }
      if (stay && j === stay[1] + 1) { beginTrip(); anchor = j - 1; }
      if (isStationary?.(indices[j - 1]) && isStationary(indices[j])) { anchor = j; continue; }
      const a = points[indices[anchor]];
      if (distance(a, b) * 1000 < Math.max(3, Math.hypot(a.accuracy ?? 0, b.accuracy ?? 0))) continue;
      const ax = (a.lon + 180) / 360, ay = projectedY[indices[anchor]], bx = (b.lon + 180) / 360, by = projectedY[indices[j]];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      if (!l2) { anchor = j; continue; }
      const scale = 40_075_016.6856 * Math.max(.087, Math.cos((a.lat + b.lat) / 2 * rad));
      const edge = {ax, ay, bx, by, dx, dy, l2, trip: trip.id, scale};
      trip.edges.push(edge); trip.length += Math.sqrt(l2) * scale;
      trip.accuracy += a.accuracy ?? 1000;
      anchor = j;
    }
  }
  // Simplify only derived travel paths, within 10% of the matching distance
  // (at most 10 m). This removes GPS-scale zigzags before comparing headings
  // and keeps dense exports from multiplying matching work. Observations stay.
  for (const trip of trips) {
    if ((trip.id & 127) === 0) progress?.('Simplifying tracks', trip.id, trips.length);
    trip.quality = trip.accuracy / Math.max(1, trip.edges.length);
    const reduced = []; let begin = 0;
    while (begin < trip.edges.length) {
      let end = begin + 1, scale = trip.edges[begin].scale;
      while (end < trip.edges.length && Math.hypot(trip.edges[end].ax - trip.edges[end - 1].bx, trip.edges[end].ay - trip.edges[end - 1].by) < 1e-10) { scale = Math.max(scale, trip.edges[end].scale); end++; }
      const first = trip.edges[begin], vertices = [[first.ax, first.ay]];
      for (let i = begin; i < end; i++) vertices.push([trip.edges[i].bx, trip.edges[i].by]);
      const keep = new Uint8Array(vertices.length), stack = [[0, vertices.length - 1]], tolerance = (Math.min(10, radius * .1) / scale) ** 2;
      keep[0] = keep[vertices.length - 1] = 1;
      while (stack.length) {
        const [a, b] = stack.pop(), [ax, ay] = vertices[a], [bx, by] = vertices[b], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        let farthest = tolerance, at = -1;
        for (let i = a + 1; i < b; i++) {
          const [x, y] = vertices[i], t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
          const d = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
          if (d > farthest) { farthest = d; at = i; }
        }
        if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
      }
      let previous = 0;
      for (let i = 1; i < vertices.length; i++) if (keep[i]) {
        const [ax, ay] = vertices[previous], [bx, by] = vertices[i], dx = bx - ax, dy = by - ay;
        if (dx || dy) {
          const latitude = unproject((ax + bx) / 2, (ay + by) / 2)[1];
          const edge = {ax, ay, bx, by, dx, dy, l2: dx * dx + dy * dy, trip: trip.id, scale: 40_075_016.6856 * Math.max(.087, Math.cos(latitude * rad))};
          reduced.push(edge); observed.add(edge);
        }
        previous = i;
      }
      begin = end;
    }
    trip.edges = reduced;
  }
  progress?.('Simplifying tracks', trips.length, trips.length);
  // Prefer an accurate observed path. Frequency is always measured against all
  // journeys; this order only chooses the representative geometry.
  trips.sort((a, b) => a.quality - b.quality || b.length - a.length);
  const features = [], extent = [], stamps = new Uint32Array(trips.length), masks = new Uint8Array(trips.length);
  let peak = 2, stamp = 0;
  const position = (edge, t) => [edge.ax + edge.dx * t, edge.ay + edge.dy * t];
  const nearest = (edge, [x, y]) => position(edge, Math.max(0, Math.min(1, ((x - edge.ax) * edge.dx + (y - edge.ay) * edge.dy) / edge.l2)));
  const connection = (edge, p, limit) => {
    const q = nearest(edge, p);
    return Math.hypot(p[0] - q[0], p[1] - q[1]) <= limit ? q : null;
  };
  const append = (coordinates, p) => {
    const b = coordinates.at(-1); if (b && Math.hypot(p[0] - b[0], p[1] - b[1]) < 1e-12) return;
    if (coordinates.length > 1) {
      const a = coordinates.at(-2), ux = b[0] - a[0], uy = b[1] - a[1], vx = p[0] - b[0], vy = p[1] - b[1];
      if (ux * vx + uy * vy > 0 && (ux * vy - uy * vx) ** 2 < 1e-10 * (ux * ux + uy * uy) * (vx * vx + vy * vy)) coordinates.pop();
    }
    coordinates.push(p);
  };
  // Three local probes give bounded work and a majority test for shared travel.
  // A journey's mask is unioned across all its edges: dense fixes and loops
  // cannot contribute more than once. The matching distance is never enlarged.
  const support = (a, b, tolerance, endCaps = false) => {
    const dot = a.dx * b.dx + a.dy * b.dy;
    if (dot * dot < .75 * a.l2 * b.l2) return 0;
    const x = a.ax - b.ax, y = a.ay - b.ay;
    const projection = x * b.dx + y * b.dy, cross = x * b.dy - y * b.dx, turn = a.dx * b.dy - a.dy * b.dx;
    const limit = tolerance * tolerance * b.l2, epsilon = b.l2 * 1e-9;
    let mask = 0;
    for (let k = 0; k < 3; k++) {
      const t = (k + 1) / 4, along = projection + dot * t;
      // Require progress along a finite recorded edge. Merely being close to
      // its endpoint (e.g. a stationary GPS wobble) cannot establish a traversal.
      if (along >= -epsilon && along <= b.l2 + epsilon) {
        if ((cross + turn * t) ** 2 <= limit) mask |= 1 << k;
      } else if (endCaps) {
        // Drawing coverage may meet at endpoints; traversal counts above may not.
        const px = x + a.dx * t - (along > b.l2 ? b.dx : 0), py = y + a.dy * t - (along > b.l2 ? b.dy : 0);
        if (px * px + py * py <= tolerance * tolerance) mask |= 1 << k;
      }
    }
    return mask;
  };
  const frequencyAt = (probe, tolerance) => {
    let count = 0; stamp++;
    observed.search(probe, tolerance, e => {
      const mask = support(probe, e, tolerance); if (!mask) return;
      const before = stamps[e.trip] === stamp ? masks[e.trip] : 0, after = before | mask;
      stamps[e.trip] = stamp; masks[e.trip] = after;
      if (!(before & (before - 1)) && (after & (after - 1))) count++;
    });
    return count;
  };
  const edgeCount = trips.reduce((sum, trip) => sum + trip.edges.length, 0);
  const reportStep = Math.max(128, Math.ceil(edgeCount / 100));
  let processed = 0, nextReport = 0;
  for (const trip of trips) {
    if (processed >= nextReport) { progress?.('Matching routes', processed, edgeCount); nextReport = processed + reportStep; }
    let chain = [], length = 0, previous = null, joined = null;
    const additions = [];
    const flush = end => {
      if (length >= radius * 2) {
        if (end) append(chain.at(-1).coordinates, end);
        const coverage = [];
        for (const part of chain) {
          const coordinates = part.coordinates.map(([x, y]) => unproject(x, y));
          for (const [lon, lat] of coordinates) extent.push({lon, lat});
          features.push({type: 'Feature', properties: {frequency: part.low, frequencyMax: part.high}, geometry: {type: 'LineString', coordinates}});
          peak = Math.max(peak, part.high);
          for (const p of part.coordinates) append(coverage, p);
        }
        for (let k = 1; k < coverage.length; k++) {
          const [ax, ay] = coverage[k - 1], [bx, by] = coverage[k], dx = bx - ax, dy = by - ay;
          if (dx || dy) additions.push({ax, ay, bx, by, dx, dy, l2: dx * dx + dy * dy});
        }
      }
      chain = []; length = 0;
    };
    for (const edge of trip.edges) {
      if (previous && Math.hypot(edge.ax - previous.bx, edge.ay - previous.by) > 1e-10) { flush(); joined = null; }
      previous = edge;
      const tolerance = radius / edge.scale;
      const possible = observed.search(edge, tolerance, e => e.trip !== trip.id && corridorOverlap(edge, e, tolerance));
      if (!possible) { flush(); joined = null; continue; }
      const steps = Math.max(1, Math.ceil(Math.sqrt(edge.l2) / tolerance));
      for (let step = 0; step < steps; step++) {
        const [ax, ay] = position(edge, step / steps), [bx, by] = position(edge, (step + 1) / steps);
        const dx = bx - ax, dy = by - ay, piece = {ax, ay, bx, by, dx, dy, l2: dx * dx + dy * dy};
        const middle = position(piece, .5); let covered = 0, closest = null, best = Infinity;
        network.search(piece, tolerance, e => {
          const mask = support(piece, e, tolerance, true); covered |= mask;
          if (!mask) return;
          const p = nearest(e, middle), d = (p[0] - middle[0]) ** 2 + (p[1] - middle[1]) ** 2;
          if (d < best) { best = d; closest = e; }
          return covered === 7;
        });
        if (covered === 7) { flush(closest && connection(closest, [ax, ay], tolerance)); joined = closest; continue; }
        const count = frequencyAt(piece, tolerance);
        if (count < 2) { flush(); joined = null; continue; }
        const band = Math.floor(Math.log2(count));
        if (!chain.length || chain.at(-1).band !== band) {
          const coordinates = [];
          if (!chain.length && joined) {
            const p = connection(joined, [ax, ay], tolerance); if (p) append(coordinates, p);
          }
          append(coordinates, [ax, ay]);
          chain.push({band, low: count, high: count, coordinates});
        }
        const part = chain.at(-1); part.low = Math.min(part.low, count); part.high = Math.max(part.high, count);
        append(part.coordinates, [bx, by]); length += Math.sqrt(piece.l2) * edge.scale; joined = null;
      }
    }
    flush();
    for (const edge of additions) network.add(edge);
    processed += trip.edges.length;
  }
  progress?.('Matching routes', edgeCount, edgeCount);
  const bands = Math.max(1, Math.floor(Math.log2(peak)) - 1);
  for (const f of features) f.properties.weight = peak === 2 ? 1 : (Math.floor(Math.log2(f.properties.frequency)) - 1) / bands;
  return {features, bounds: wrappedBounds(extent), peak: features.length ? peak : 0, radius};
}

function patternGeometry(pattern, viewport) {
  const center = (viewport[0] + viewport[2]) / 2;
  const visible = pattern.features.filter(({geometry}) => {
    const coordinates = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates;
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const [raw, lat] of coordinates) { const lon = raw + 360 * Math.round((center - raw) / 360); west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat); }
    return east >= viewport[0] && west <= viewport[2] && north >= viewport[1] && south <= viewport[3];
  });
  if (pattern.visible && visible.length === pattern.visible.features.length && visible.every((f, i) => f === pattern.visible.features[i])) return pattern.visible;
  return pattern.visible = collection(visible);
}

// One compact index and one current filter/selection cache per committed dataset.
// Panning reuses selection statistics and the route-piece index. Visible route
// geometry is cached until its pieces or zoom level change.
export function createHistoryQuery(points) {
  const devices = createDeviceIndex(points), sourceCounts = new Uint32Array(SOURCE_NAMES.length + 1);
  const columns = 128, rows = 64, cells = columns * rows;
  const cell = p => Math.min(rows - 1, Math.floor((p.lat + 90) / 180 * rows)) * columns + Math.min(columns - 1, Math.floor((p.lon + 180) / 360 * columns));
  const offsets = new Uint32Array(cells + 1), order = new Uint32Array(points.length), projectedY = new Float64Array(points.length), intervalEnds = new Float64Array(Math.ceil(points.length / 256));
  const ranges = {accuracy: [0, 1000], altitude: [Infinity, -Infinity], speed: [0, 1000]};
  const min = points[0]?.t ?? 0;
  let max = points.at(-1)?.t ?? 0, latestEnd = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    offsets[cell(p) + 1]++; projectedY[i] = projectY(p.lat);
    sourceCounts[(p.stream?.source ?? 0) + 1]++;
    latestEnd = Math.max(latestEnd, p.t + p.duration); intervalEnds[i >>> 8] = latestEnd;
    max = Math.max(max, p.t + Math.max(0, p.duration - 1));
    ranges.accuracy[1] = Math.max(ranges.accuracy[1], p.accuracy ?? 0);
    if (p.altitude != null) { ranges.altitude[0] = Math.min(ranges.altitude[0], p.altitude); ranges.altitude[1] = Math.max(ranges.altitude[1], p.altitude); }
  }
  for (let i = 1; i <= cells; i++) offsets[i] += offsets[i - 1];
  const cursors = offsets.slice();
  for (let i = 0; i < points.length; i++) order[cursors[cell(points[i])]++] = i;
  let histogramBudget, plan;
  let filterKey, filter, selectionKey, selection, placeKey, placeResult;
  let selectedDevices = null, selectedSources = null;
  let outliers = new Uint8Array(0), motionStates = new Uint8Array(0), outlierTolerance, outlierWindow;
  const motionAt = (i, options) => options.trackMode === 'drift' ? motionStates[i >>> 2] >> ((i & 3) * 2) & 3 : 0;
  const speedAt = (i, options) => {
    const state = motionAt(i, options);
    return state === 1 ? 0 : state === 2 ? null : pointSpeed(points, i, options.excludeOutliers ? outliers : null, devices);
  };
  const trackSpeed = (left, right, options) => {
    const a = motionAt(left, options), b = motionAt(right, options);
    if (points[right].t - points[left].t > 15 * 60_000 || a === 2 || b === 2) return null;
    if (a === 1 && b === 1) return 0;
    const speed = intervalSpeed(points[left], points[right]);
    if (speed !== null) return speed;
    // Alternating recording sources can still have known point speeds.
    const first = speedAt(left, options), last = speedAt(right, options);
    return first !== null && last !== null ? (first + last) / 2 : null;
  };
  const quality = (i, options, ignoreOutlier = false, ignoreSpeed = false) => {
    const {accuracy = 0, accuracyMin = 0, accuracyUnknown = true, excludeOutliers = false, altitudeMin = null, altitudeMax = null, altitudeUnknown = true, speedMin = null, speedMax = null, speedUnknown = true} = options;
    const p = points[i];
    if (selectedDevices && !selectedDevices.has(devices.idAt(i)) || selectedSources && !selectedSources.has(p.stream?.source ?? 0)) return false;
    if (!ignoreOutlier && excludeOutliers && outliers[i] || !accepts(p, accuracy, 0, 24, accuracyMin, accuracyUnknown)) return false;
    if (p.altitude == null ? !altitudeUnknown : altitudeMin !== null && p.altitude < altitudeMin || altitudeMax !== null && p.altitude > altitudeMax) return false;
    if (!ignoreSpeed && (speedMin !== null || speedMax !== null || !speedUnknown)) {
      const speed = speedAt(i, options);
      if (speed === null ? !speedUnknown : speedMin !== null && speed < speedMin || speedMax !== null && speed > speedMax) return false;
    }
    return true;
  };
  function intervalFrom(time) {
    let lo = 0, hi = intervalEnds.length;
    while (lo < hi) { const m = (lo + hi) >>> 1; if (intervalEnds[m] <= time) lo = m + 1; else hi = m; }
    return Math.min(lo * 256, Math.max(0, lowerBound(points, time) - 1));
  }

  function ensureFilter(options, progress) {
    const {accuracy = 0, hourStart = 0, hourEnd = 24, excludeOutliers = false} = options;
    const drift = options.trackMode === 'drift', window = drift ? options.driftWindow ?? 60 : 0;
    // GPS drift does not show the Outliers allowance, so it must not depend on it.
    const tolerance = !drift && Number.isFinite(options.outlierTolerance) ? Math.max(0, Math.min(200, options.outlierTolerance)) : DEFAULT_OUTLIER_TOLERANCE;
    if (excludeOutliers && (outlierTolerance !== tolerance || outlierWindow !== window)) {
      progress?.('Checking track quality');
      motionStates = window ? new Uint8Array(Math.ceil(points.length / 4)) : new Uint8Array(0);
      const motionState = window ? (i, state) => { motionStates[i >>> 2] |= state << ((i & 3) * 2); } : undefined;
      outliers = outlierFlags(points, {tolerance, stationaryWindow: window, motionState}, devices); outlierTolerance = tolerance; outlierWindow = window;
    }
    const nextFilterKey = JSON.stringify([options.device, options.source, options.trackMode, drift ? options.driftWindow : null, accuracy, options.accuracyMin, options.accuracyUnknown, hourStart, hourEnd, excludeOutliers, excludeOutliers ? tolerance : null, options.altitudeMin, options.altitudeMax, options.altitudeUnknown, options.speedMin, options.speedMax, options.speedUnknown]);
    if (filterKey !== nextFilterKey) {
      [selectedDevices, selectedSources] = [options.device, options.source].map(value => value == null ? null : new Set(Array.isArray(value) ? value : [value]));
      const mask = new Uint8Array(points.length), totals = new Uint32Array(Math.ceil(points.length / 256) + 1);
      let total = 0;
      progress?.('Filtering locations');
      for (let i = 0; i < points.length; i++) {
        if ((i & 255) === 0) totals[i >>> 8] = total;
        if (accepts(points[i], 0, hourStart, hourEnd) && quality(i, options)) {
          mask[i] = 1;
          total++;
        }
      }
      totals[totals.length - 1] = total;
      filter = {mask, totals}; filterKey = nextFilterKey;
    }
  }
  function ensureHistogram(width = 1024) {
    const budget = Math.max(2, Math.min(512, Math.floor((Number.isFinite(width) ? width : 1024) / 10)));
    if (histogramBudget !== budget) {
      const next = histogramPlan(min, max, budget);
      if (plan?.unit !== next.unit) plan = next;
      histogramBudget = budget;
    }
    if (filter.histogramRanges !== plan.ranges) {
      // One prefix count per 256 observations: resizing reads at most 255 mask
      // bytes per boundary instead of filtering or copying all the points again.
      let previous = 0;
      filter.histogram = plan.ranges.map(({end}) => {
        const index = lowerBound(points, end, true), block = index >>> 8;
        let total = filter.totals[block];
        for (let i = block * 256; i < index; i++) total += filter.mask[i];
        const count = total - previous; previous = total;
        return count;
      });
      filter.histogramRanges = plan.ranges;
    }
  }
  function pointFeature(index, options) {
    const p = points[index], speed = speedAt(index, options);
    return {type: 'Feature', properties: {index, time: p.t, accuracy: p.accuracy, speed: Number.isFinite(speed) ? speed : null, speedRecorded: p.recordedSpeed != null, altitude: p.altitude ?? null, ...(devices.groups.length > 1 ? {device: devices.labelAt(index)} : {}), ...(p.stream ? {source: p.stream.source < 0 ? 'Timeline event' : SOURCE_NAMES[p.stream.source]} : {})}, geometry: {type: 'Point', coordinates: [p.lon, p.lat]}};
  }
  function candidateRanges(viewport) {
    const center = (viewport[0] + viewport[2]) / 2;
    const firstRow = Math.max(0, Math.min(rows - 1, Math.floor((viewport[1] + 90) / 180 * rows)));
    const lastRow = Math.max(0, Math.min(rows - 1, Math.floor((viewport[3] + 90) / 180 * rows)));
    const ranges = []; let candidates = 0;
    for (let x = 0; x < columns; x++) {
      const lon = (x + .5) / columns * 360 - 180;
      const wrapped = lon + 360 * Math.round((center - lon) / 360);
      if (wrapped + 180 / columns < viewport[0] || wrapped - 180 / columns > viewport[2]) continue;
      for (let y = firstRow; y <= lastRow; y++) {
        const cell = y * columns + x, a = offsets[cell], b = offsets[cell + 1];
        if (a !== b) { ranges.push([a, b]); candidates += b - a; }
      }
    }
    return {ranges, candidates};
  }
  function routeGeometry(options, progress) {
    const {colorBy = 'time', zoom = 10, viewport = [-180, -90, 180, 90]} = options;
    const {indices, runs} = selection;
    if (selection.routeColor !== colorBy) { selection.routeParts = selection.routes = null; selection.routeColor = colorBy; }
    if (!selection.routeParts) {
      progress?.('Indexing journeys');
      // Index small consecutive pieces without allocating their coordinates.
      // Colour averages stay fixed across pans; geometry retains their turns.
      const parts = [], step = colorBy === 'time' ? 128 : Math.max(1, Math.ceil(indices.length / 20_000));
      for (const [run, [a, b]] of runs.entries()) for (let from = a; from < b - 1; from += step) {
        const to = Math.min(from + step, b - 1), first = points[indices[from]], last = points[indices[to]];
        let west = first.lon, east = west, top = projectedY[indices[from]], bottom = top, weighted = 0, elapsed = 0;
        for (let k = from + 1; k <= to; k++) {
          const p = points[indices[k]];
          west = Math.min(west, p.lon); east = Math.max(east, p.lon); top = Math.min(top, projectedY[indices[k]]); bottom = Math.max(bottom, projectedY[indices[k]]);
          if (colorBy === 'time') continue;
          const previous = points[indices[k - 1]], dt = p.t - previous.t;
          let value;
          if (colorBy === 'altitude') value = previous.altitude != null && p.altitude != null ? (previous.altitude + p.altitude) / 2 : null;
          else value = trackSpeed(indices[k - 1], indices[k], options);
          if (value !== null) { weighted += value * dt; elapsed += dt; }
        }
        const value = elapsed && elapsed >= (last.t - first.t) / 2 ? weighted / elapsed : null;
        parts.push({from, to, run, west, east, top, bottom, value, time: first.t + (last.t - first.t) / 2});
      }
      selection.routeParts = parts;
    }
    const level = Number.isFinite(zoom) ? Math.floor(Math.max(0, Math.min(20, zoom))) : 10;
    const scale = 512 * 2 ** level, parts = selection.routeParts, visible = [];
    const viewLeft = (viewport[0] + 180) / 360, viewRight = (viewport[2] + 180) / 360, viewTop = projectY(viewport[3]), viewBottom = projectY(viewport[1]);
    let smooth = options.smooth === true, segments;
    const collect = curved => {
      visible.length = 0; segments = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        let left = (p.west + 180) / 360, right = (p.east + 180) / 360, top = p.top, bottom = p.bottom;
        if (curved) {
          if (!p.curveBounds) {
            // The indexed part plus two context fixes on either side contains
            // every adjusted anchor. A support diameter also bounds its handles.
            for (let at = Math.max(runs[p.run][0], p.from - 2); at < Math.min(runs[p.run][1], p.to + 3); at++) {
              if (at >= p.from && at <= p.to) { at = p.to; continue; }
              const x = (points[indices[at]].lon + 180) / 360, y = projectedY[indices[at]];
              left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
            }
            const pad = Math.hypot(right - left, bottom - top);
            p.curveBounds = [left - pad, right + pad, top - pad, bottom + pad];
          }
          [left, right, top, bottom] = p.curveBounds;
        }
        const shift = Math.ceil(viewLeft - right);
        if (left + shift <= viewRight && top <= viewBottom && bottom >= viewTop) { visible.push(i); segments += p.to - p.from; }
      }
    };
    collect(false);
    // Avoid multiplying large/dense geometry. Subpixel and disabled smoothing
    // reuse the original line cache, without generating any curve vertices.
    if (smooth && segments <= 10_000) collect(true);
    if (smooth && segments > 10_000) { smooth = false; collect(false); }
    const needsCurveFit = options.smooth === true && selection.routeCount <= 10_000 && selection.curveFitBounds === undefined;
    const cached = selection.routes && selection.routeLevel === level && selection.routeSmooth === smooth && visible.length === selection.routeVisible.length && visible.every((value, i) => value === selection.routeVisible[i]);
    if (cached && !needsCurveFit) return selection.routes;
    progress?.(options.smooth ? 'Smoothing journeys' : 'Drawing journeys');
    const plannedSmooth = smooth;
    if (smooth) {
      let length = 0;
      for (const id of visible) for (let k = parts[id].from + 1; k <= parts[id].to; k++) length += Math.hypot((points[indices[k]].lon - points[indices[k - 1]].lon) / 360, projectedY[indices[k]] - projectedY[indices[k - 1]]);
      if (length * scale < segments * 4) smooth = false;
    }
    const features = [], tolerance = (.5 / scale) ** 2, curveTolerance = (.25 / scale) ** 2, knotTolerance = Math.tan(Math.PI / 90) ** 2;
    let curveVertices = 0;
    // A four-entry rolling cache, not another array over the imported history.
    // Uncertain fixes may round toward their time-interpolated neighbours within
    // reported accuracy. Anchors are zoom-independent; endpoints stay unchanged.
    const anchors = [];
    const anchor = (at, run) => {
      const slot = at & 3;
      if (anchors[slot]?.at === at) return anchors[slot];
      const p = points[indices[at]], y = projectedY[indices[at]], x = (p.lon + 180) / 360;
      const result = {at, x, y, p}; anchors[slot] = result;
      if (!(p.accuracy > 0) || at === runs[run][0] || at === runs[run][1] - 1) return result;
      const before = points[indices[at - 1]], after = points[indices[at + 1]];
      const bx = (before.lon + 180) / 360, by = projectedY[indices[at - 1]], ax = (after.lon + 180) / 360, ay = projectedY[indices[at + 1]];
      if (after.t <= before.t) return result;
      const time = (p.t - before.t) / (after.t - before.t), dx = bx + (ax - bx) * time - x, dy = by + (ay - by) * time - y;
      const distance = Math.hypot(dx, dy);
      if (!distance) return result;
      const metres = 40_075_016.686 * Math.cos(p.lat * rad), limit = p.accuracy / metres;
      const neighbor = Math.max(before.accuracy ?? p.accuracy, after.accuracy ?? p.accuracy) / metres;
      // A corner much larger than its uncertainty is likely real movement;
      // avoid pulling every precise corner to the edge of its accuracy circle.
      const weight = limit ** 2 / (limit ** 2 + neighbor ** 2 + distance ** 2);
      const amount = Math.min(weight, limit / distance);
      result.x += dx * amount; result.y += dy * amount;
      const [lon, lat] = unproject(result.x, result.y); result.p = {lon, lat, t: p.t};
      return result;
    };
    const curveControls = (k, run) => {
      const left = anchor(k - 1, run), right = anchor(k, run), a = left.p, b = right.p, ax = left.x, ay = left.y, bx = right.x, by = right.y;
      const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
      if (!length) return {a, b, ax, ay, bx, by, h1x: 0, h1y: 0, h2x: 0, h2y: 0};
      const dt = Math.sqrt(length);
      let h1x = dx / 3, h1y = dy / 3, h2x = h1x, h2y = h1y;
      // Centripetal Catmull–Rom expressed as cubic Bézier controls. Adjacent
      // pieces share a tangent; handle length follows spacing, never pixel zoom.
      if (k - 1 > runs[run][0]) {
        const p = anchor(k - 2, run), x = ax - p.x, y = ay - p.y, d = Math.sqrt(Math.hypot(x, y));
        if (d) { const f = dt / (3 * (d + dt)); h1x = (x * dt / d + dx * d / dt) * f; h1y = (y * dt / d + dy * d / dt) * f; }
      }
      if (k + 1 < runs[run][1]) {
        const p = anchor(k + 1, run), x = p.x - bx, y = p.y - by, d = Math.sqrt(Math.hypot(x, y));
        if (d) { const f = dt / (3 * (dt + d)); h2x = (dx * d / dt + x * dt / d) * f; h2y = (dy * d / dt + y * dt / d) * f; }
      }
      return {a, b, ax, ay, bx, by, h1x, h1y, h2x, h2y};
    };
    // Fit the complete sparse spline, independent of the current viewport/zoom.
    // Dense selections use straight geometry when fitted; no full-history curve
    // pass is needed for them. These bounds are cached with the selection.
    if (needsCurveFit) {
      if (selection.routeBounds === undefined) {
        selection.routeBounds = wrappedBounds(points, indices, runs);
        if (selection.routeCount === selection.count) selection.bounds = selection.routeBounds;
      }
      const raw = selection.routeBounds;
      selection.curveFitBounds = raw;
      if (raw) {
        const center = (raw[0][0] + raw[1][0]) / 2;
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        for (const [run, [from, to]] of runs.entries()) for (let k = from + 1; k < to; k++) {
          const {a, ax, ay, bx, by, h1x, h1y, h2x, h2y} = curveControls(k, run), shift = Math.round((center - a.lon) / 360);
          const x = cubicRange(ax, ax + h1x, bx - h2x, bx), y = cubicRange(ay, ay + h1y, by - h2y, by);
          left = Math.min(left, x[0] + shift); right = Math.max(right, x[1] + shift); top = Math.min(top, y[0]); bottom = Math.max(bottom, y[1]);
        }
        const [west, south] = unproject(left, bottom), [east, north] = unproject(right, top);
        selection.curveFitBounds = [[west, Math.max(-85, south)], [east, Math.min(85, north)]];
      }
    }
    if (cached) return selection.routes;
    const curvedEdge = (k, run, emit) => {
      const {a, b, ax, ay, bx, by, h1x, h1y, h2x, h2y} = curveControls(k, run);
      if (ax === bx && ay === by) { emit(b, by, true); return true; }
      const aligned = (x, y, hx, hy) => {
        const dot = x * hx + y * hy, cross = x * hy - y * hx;
        return hx * hx + hy * hy === 0 || dot > 0 && cross * cross <= knotTolerance * dot * dot;
      };
      // Refine the end chords as well as flatness so tessellation preserves the
      // shared tangent at joins, including joins across colour features.
      const draw = (x0, y0, x1, y1, x2, y2, x3, y3, t0, t1, depth) => {
        const x = x3 - x0, y = y3 - y0;
        const bend = Math.max(((x1 - x0) * y - (y1 - y0) * x) ** 2, ((x2 - x0) * y - (y2 - y0) * x) ** 2);
        const tangent = Math.hypot(x, y) * scale < .01 || (t0 !== 0 || aligned(x, y, h1x, h1y)) && (t1 !== 1 || aligned(x, y, h2x, h2y));
        // Near reversals need deeper refinement as zoom increases. At the
        // numerical guard, retain the refined curve instead of discarding it
        // and replacing every journey with raw straight edges.
        if (depth === 20 || bend <= curveTolerance * (x * x + y * y) && tangent) {
          if (t1 === 1) emit(b, by, true);
          else {
            if (++curveVertices > 50_000) return false;
            const [lon, lat] = unproject(x3, y3); emit({lon, lat, t: a.t + (b.t - a.t) * t1}, y3, false);
          }
          return true;
        }
        const x01 = (x0 + x1) / 2, y01 = (y0 + y1) / 2, x12 = (x1 + x2) / 2, y12 = (y1 + y2) / 2, x23 = (x2 + x3) / 2, y23 = (y2 + y3) / 2;
        const x012 = (x01 + x12) / 2, y012 = (y01 + y12) / 2, x123 = (x12 + x23) / 2, y123 = (y12 + y23) / 2, mx = (x012 + x123) / 2, my = (y012 + y123) / 2, mid = (t0 + t1) / 2;
        return draw(x0, y0, x01, y01, x012, y012, mx, my, t0, mid, depth + 1)
          && draw(mx, my, x123, y123, x23, y23, x3, y3, mid, t1, depth + 1);
      };
      return draw(ax, ay, ax + h1x, ay + h1y, bx - h2x, by - h2y, bx, by, 0, 1, 0);
    };
    let coordinates = [], keptLon, keptY;
    const append = (p, y, force = false) => {
      const dx = (p.lon - keptLon) / 360, dy = y - keptY, last = coordinates.at(-1);
      // Skip only subpixel movement, never every Nth recording. At fractional
      // zoom this stays below one map pixel; piece endpoints are always retained.
      if (smooth || !last || force || dx * dx + dy * dy >= tolerance) {
        if (last && last[0] === p.lon && last[1] === p.lat) return;
        coordinates.push([p.lon, p.lat]); keptLon = p.lon; keptY = y;
      }
    };
    const finish = properties => { if (coordinates.length > 1) features.push({type: 'Feature', properties, geometry: {type: 'LineString', coordinates}}); };
    const render = () => {
      if (colorBy !== 'time') {
        for (const id of visible) {
          const part = parts[id]; coordinates = [];
          if (smooth) {
            const first = anchor(part.from, part.run); append(first.p, first.y, true);
            let last;
            const emit = (p, y, endpoint) => append(p, y, endpoint && last);
            for (let k = part.from + 1; k <= part.to; k++) { last = k === part.to; if (!curvedEdge(k, part.run, emit)) return false; }
          } else for (let k = part.from; k <= part.to; k++) append(points[indices[k]], projectedY[indices[k]], k === part.to);
          finish({[colorBy]: part.value, time: part.time});
        }
      } else {
        const first = Number.isFinite(options.start) ? options.start : min, last = Number.isFinite(options.end) ? options.end : max;
        const width = Math.max(1, last - first) / 256;
        const bandAt = time => Math.max(0, Math.min(255, Math.floor((time - first) / width)));
        for (let n = 0; n < visible.length;) {
          const part = parts[visible[n++]], from = part.from; let to = part.to;
          while (n < visible.length && parts[visible[n]].run === part.run && parts[visible[n]].from === to) to = parts[visible[n++]].to;
          const initial = smooth ? anchor(from, part.run) : {p: points[indices[from]], y: projectedY[indices[from]]};
          let previous = initial.p, band = bandAt(previous.t);
          coordinates = []; append(previous, initial.y, true);
          const emit = (next, y, force) => {
            const nextBand = bandAt(next.t); let boundary;
            while (band < nextBand) {
              boundary = first + (band + 1) * width;
              const fraction = (boundary - previous.t) / (next.t - previous.t);
              const p = boundary === next.t ? next : {lon: previous.lon + (next.lon - previous.lon) * fraction, lat: previous.lat + (next.lat - previous.lat) * fraction};
              const y = projectY(p.lat); append(p, y, true); finish({time: first + (band + .5) * width});
              coordinates = []; append(p, y, true); band++;
            }
            if (boundary !== next.t) append(next, y, force);
            previous = next;
          };
          if (smooth) {
            let last;
            const curved = (p, y, endpoint) => emit(p, y, endpoint && last);
            for (let k = from + 1; k <= to; k++) { last = k === to; if (!curvedEdge(k, part.run, curved)) return false; }
          } else for (let k = from + 1; k <= to; k++) emit(points[indices[k]], projectedY[indices[k]], k === to);
          finish({time: first + (band + .5) * width});
        }
      }
      return true;
    };
    // Fall back for the complete visible path, never by splicing straight edges
    // into a spline. Cache that result too, so panning cannot retry the same work.
    if (!render()) { smooth = false; features.length = 0; coordinates = []; render(); }
    selection.routeVisible = visible; selection.routeLevel = level; selection.routeSmooth = plannedSmooth; selection.routeCurveFallback = plannedSmooth && !smooth;
    return selection.routes = collection(features);
  }
  const query = (options = {}, progress) => {
    options = qualityOptions(options);
    const {start = -Infinity, end = Infinity, hourEnd = 24, metric = 'records', mode = 'heat', colorBy = 'time', zoom = 10, radius = 24, viewport = [-180, -90, 180, 90]} = options;
    ensureFilter(options, progress);
    ensureHistogram(options.histogramWidth);
    const nextSelectionKey = `${filterKey}:${start}:${end}`;
    if (selectionKey !== nextSelectionKey) {
      const from = lowerBound(points, start), to = lowerBound(points, end, true);
      const indices = new Uint32Array(Math.max(0, to - from)), runs = [];
      let count = 0, qualityExcluded = 0, motionClassified = 0, km = 0, days = 0, lastDay, low = Infinity, high = -Infinity;
      const recordedDays = devices.order ? new Set() : null;
      const fullDay = (options.hourStart ?? 0) === 0 && hourEnd === 24;
      progress?.('Measuring tracks');
      for (const [begin, finish] of devices.ranges(from, to, selectedDevices)) {
        let previous = -1, anchor = -1, run = count, moved = false;
        for (let position = begin; position < finish; position++) {
          const i = devices.order ? devices.order[position] : position;
          if (motionAt(i, options) && quality(i, options, false, true) && accepts(points[i], 0, options.hourStart ?? 0, hourEnd)) motionClassified++;
          if (!filter.mask[i]) {
            if (options.excludeOutliers && outliers[i] && quality(i, options, true) && accepts(points[i], 0, options.hourStart ?? 0, hourEnd)) qualityExcluded++;
            continue;
          }
          const p = points[i];
          if (previous >= 0) {
            const dt = p.t - points[previous].t;
            // Connect retained fixes across quality/measurement exclusions.
            // A partial daily hour window must not bridge its excluded hours.
            let connected = dt > 0 && dt <= 6 * 3_600_000 && Math.abs(p.lon - points[previous].lon) < 180
              && (fullDay || Math.floor(p.t / DAY) === Math.floor(points[previous].t / DAY));
            if (connected) {
              const d = distance(points[previous], p);
              connected = d / (dt / 3_600_000) <= 1000;
              if (connected) {
                const a = points[previous];
                moved ||= p.lon !== a.lon || p.lat !== a.lat;
                if (motionAt(previous, options) === 1 && motionAt(i, options) === 1) anchor = i;
                else if (dt <= 60_000 && a.recordedSpeed != null && p.recordedSpeed != null) {
                  km += (a.recordedSpeed + p.recordedSpeed) / 2 * dt / 3_600_000;
                  anchor = i;
                } else {
                  const origin = points[anchor], movement = anchor === previous ? d : distance(origin, p);
                  if (movement >= Math.max(.003, Math.hypot(origin.accuracy ?? 0, p.accuracy ?? 0) / 1000)) { km += movement; anchor = i; }
                }
              }
            }
            if (!connected) { if (count - run > 1 && moved) runs.push([run, count]); run = count; anchor = i; moved = false; }
          }
          else anchor = i;
          indices[count++] = i; previous = i;
          if (p.altitude != null) { low = Math.min(low, p.altitude); high = Math.max(high, p.altitude); }
          const day = Math.floor(p.t / DAY);
          if (recordedDays) recordedDays.add(day); else if (day !== lastDay) { days++; lastDay = day; }
        }
        if (count - run > 1 && moved) runs.push([run, count]);
      }
      if (recordedDays) days = recordedDays.size;
      const selected = indices.subarray(0, count);
      selection = {from, to, indices: selected, runs, routeCount: runs.reduce((n, [a, b]) => n + b - a, 0), count, qualityExcluded, motionClassified, days, km, bounds: undefined, routes: null, altitudeRange: low <= high ? [low, high] : null};
      selectionKey = nextSelectionKey;
    }
    const {from, to, indices} = selection;
    if (mode === 'places' || mode === 'frequent') {
      const metres = Number.isFinite(radius) ? Math.max(25, Math.min(500, radius)) : 100;
      const minimum = Number.isInteger(options.minStay) && options.minStay >= 1 && options.minStay <= 120 ? options.minStay * 60_000 : STOP_TIME;
      let pattern = selection[mode];
      if (!pattern || pattern.requestedRadius !== metres || mode === 'places' && pattern.minimum !== minimum) {
        if (mode === 'places') {
          // Include nearby boundary context and visits beginning before the window.
          const begin = intervalFrom(start - minimum), finish = lowerBound(points, end + minimum, true);
          const fullHours = (options.hourStart ?? 0) === 0 && hourEnd === 24;
          const at = position => { const i = devices.order ? devices.order[position] : position; return filter.mask[i] || !fullHours && quality(i, options) ? i : -1; };
          pattern = groupedPlaces(points, devices.ranges(begin, finish, selectedDevices), at, metres, options, minimum, progress);
          pattern.minimum = minimum;
        } else pattern = frequentCorridors(points, selection, metres, projectedY, options.trackMode === 'drift' ? i => motionAt(i, options) === 1 : null, progress);
        pattern.requestedRadius = metres; selection[mode] = pattern;
      }
      if (mode === 'places' && pattern.metric !== metric) {
        pattern.peak = pattern.features.reduce((peak, f) => Math.max(peak, metric === 'visits' ? f.properties.visits : f.properties.minutes), 1);
        pattern.features = pattern.features.map(f => ({...f, properties: {...f.properties, weight: (metric === 'visits' ? f.properties.visits : f.properties.minutes) / pattern.peak}}));
        pattern.metric = metric;
      }
      const geometry = patternGeometry(pattern, viewport), drawn = geometry.features.length;
      return {density: mode === 'places' ? geometry : EMPTY, dots: EMPTY, routes: mode === 'frequent' ? geometry : EMPTY,
        count: selection.count, qualityExcluded: selection.qualityExcluded, motionClassified: selection.motionClassified,
        visible: drawn, days: selection.days, km: selection.km, bounds: pattern.bounds,
        histogram: filter.histogram, histogramRanges: plan.ranges, histogramUnit: plan.unit,
        altitudeRange: selection.altitudeRange, peak: pattern.peak, drawn, aggregationRadius: pattern.radius};
    }
    progress?.('Selecting visible locations');
    const center = (viewport[0] + viewport[2]) / 2;
    const inView = p => {
      const lon = p.lon + 360 * Math.round((center - p.lon) / 360);
      return lon >= viewport[0] && lon <= viewport[2] && p.lat >= viewport[1] && p.lat <= viewport[3];
    };
    const {ranges, candidates} = candidateRanges(viewport);
    const visible = mode === 'route' ? null : new Uint32Array(Math.min(candidates, indices.length)); let visibleCount = 0;
    if (candidates < indices.length / 2) {
      for (const [a, b] of ranges) for (let j = a; j < b; j++) {
        const i = order[j];
        if (i >= from && i < to && filter.mask[i] && inView(points[i])) { if (visible) visible[visibleCount] = i; visibleCount++; }
      }
      // Chronological ordering preserves representative sampling and density sums.
      visible?.subarray(0, visibleCount).sort();
    } else {
      for (const i of indices) if (inView(points[i])) { if (visible) visible[visibleCount] = i; visibleCount++; }
      if (devices.order) visible?.subarray(0, visibleCount).sort();
    }
    let densityIndices = visible?.subarray(0, visibleCount);
    if (metric === 'time' && (mode === 'heat' || mode === 'hex')) {
      const first = intervalFrom(start), active = new Uint32Array(Math.min(candidates, to - first)); let length = 0;
      const matches = i => i >= first && i < to && quality(i, options) && inView(points[i]) && (points[i].t >= start && filter.mask[i] || points[i].duration > 0 && selectedMillis(points[i].t, points[i].t + points[i].duration, options) > 0);
      if (candidates < to - first) {
        for (const [a, b] of ranges) for (let j = a; j < b; j++) { const i = order[j]; if (matches(i)) active[length++] = i; }
        active.subarray(0, length).sort();
      } else for (let i = first; i < to; i++) if (matches(i)) active[length++] = i;
      densityIndices = active.subarray(0, length);
    }
    let density = EMPTY, dots = EMPTY, routes = EMPTY, peak = 1, drawn = 0;
    if (mode === 'points') {
      progress?.('Preparing points');
      const stride = Math.max(1, Math.ceil(visibleCount / 20_000)), features = [];
      for (let j = 0; j < visibleCount; j += stride) {
        features.push(pointFeature(visible[j], options));
      }
      dots = collection(features); drawn = features.length;
    } else if (mode === 'route') {
      routes = routeGeometry(options, progress); drawn = routes.features.length;
    } else {
      progress?.(mode === 'hex' ? 'Building hexagons' : 'Building heatmap');
      const scale = 512 * 2 ** Math.floor(Math.max(0, Math.min(20, zoom)));
      const size = (mode === 'hex' ? Math.max(2, radius) : Math.max(3, radius / 4)) / scale;
      const grid = new Map(), bins = [];
      for (const i of densityIndices) {
        const p = points[i], lon = p.lon + 360 * Math.round((center - p.lon) / 360);
        const x = (lon + 180) / 360, y = projectedY[i];
        let a, b, cx, cy;
        if (mode === 'hex') {
          [a, b] = hexRound((Math.sqrt(3) / 3 * x - y / 3) / size, 2 / 3 * y / size);
          cx = size * Math.sqrt(3) * (a + b / 2); cy = size * 1.5 * b;
        } else { a = Math.floor(x / size); b = Math.floor(y / size); cx = (a + .5) * size; cy = (b + .5) * size; }
        let column = grid.get(a);
        if (!column) { column = new Map(); grid.set(a, column); }
        let bin = column.get(b);
        if (!bin) { bin = {q: a, r: b, x: cx, y: cy, count: 0, duration: 0, days: 0, lastDay: undefined, coveredUntil: -Infinity}; column.set(b, bin); bins.push(bin); }
        if (p.t >= start && filter.mask[i]) bin.count++;
        // Visible indices are chronological, so each bin sees UTC days in order.
        const day = Math.floor(p.t / DAY);
        if (day !== bin.lastDay) { bin.days++; bin.lastDay = day; }
        bin.duration += selectedMillis(Math.max(p.t, bin.coveredUntil), p.t + p.duration, options) / 60_000;
        bin.coveredUntil = Math.max(bin.coveredUntil, p.t + p.duration);
      }
      const value = b => metric === 'days' ? b.days : metric === 'time' ? b.duration : b.count;
      const values = bins.map(value).filter(v => v > 0).sort((a, b) => a - b);
      peak = values[Math.floor((values.length - 1) * .95)] || 1;
      const features = [];
      for (const b of bins) {
        const v = value(b);
        if (!v) continue;
        const properties = {...(mode === 'hex' ? {cell: `hex:${b.q}:${b.r}:${size}:${center}`} : {}), value: v, count: b.count, days: b.days, minutes: Math.round(b.duration), weight: Math.min(1, Math.sqrt(v / peak))};
        const coordinates = mode === 'hex' ? [Array.from({length: 7}, (_, i) => unproject(b.x + size * Math.cos(rad * (60 * (i % 6) - 30)), b.y + size * Math.sin(rad * (60 * (i % 6) - 30))))] : unproject(b.x, b.y);
        features.push({type: 'Feature', properties, geometry: {type: mode === 'hex' ? 'Polygon' : 'Point', coordinates}});
      }
      density = collection(features); drawn = features.length;
    }
    // Fit every drawable journey, not just viewport geometry or isolated fixes.
    // Cache both extents lazily; camera changes never repeat the longitude sort.
    const boundsKey = mode === 'route' ? 'routeBounds' : 'bounds';
    if (selection[boundsKey] === undefined) {
      selection[boundsKey] = wrappedBounds(points, indices, mode === 'route' ? selection.runs : null);
      if (selection.routeCount === selection.count) selection.bounds = selection.routeBounds = selection[boundsKey];
    }
    const rawBounds = selection[boundsKey] ?? (mode !== 'route' && metric === 'time' && densityIndices?.length ? wrappedBounds(points, densityIndices) : null);
    const bounds = mode === 'route' && options.smooth === true && !selection.routeCurveFallback ? selection.curveFitBounds ?? rawBounds : rawBounds;
    return {density, dots, routes, count: selection.count, qualityExcluded: selection.qualityExcluded, motionClassified: selection.motionClassified, visible: visibleCount, days: selection.days, km: selection.km, bounds, histogram: filter.histogram, histogramRanges: plan.ranges, histogramUnit: plan.unit, altitudeRange: selection.altitudeRange, peak, drawn};
  };
  // Navigate the complete filtered window, independent of viewport and drawing stride.
  query.point = (index, options = {}, progress) => {
    options = qualityOptions(options);
    if (!Number.isInteger(index) || index < 0 || index >= points.length) return null;
    const {start = -Infinity, end = Infinity} = options;
    if (points[index].t < start || points[index].t > end) return null;
    ensureFilter(options, progress);
    if (!filter.mask[index]) return null;
    const neighbor = direction => {
      for (let i = index + direction; i >= 0 && i < points.length; i += direction) {
        if (points[i].t < start || points[i].t > end) break;
        if (filter.mask[i]) return i;
      }
      return null;
    };
    return {feature: pointFeature(index, options), previous: neighbor(-1), next: neighbor(1)};
  };
  // Reuse the dataset index and filter mask, without replacing the map's current
  // date/route cache. Large areas stream chronologically; small areas sort only
  // their spatial candidates. Return every stay and day; the UI pages the rows.
  query.place = (feature, options = {}, progress) => {
    options = qualityOptions(options);
    const geometry = placePolygon(feature?.geometry?.coordinates?.[0]);
    const nextKey = JSON.stringify([feature.properties?.cell, geometry.coordinates, options]);
    if (nextKey === placeKey) return placeResult;
    ensureFilter(options, progress);
    const {start = -Infinity, end = Infinity, hourEnd = 24} = options;
    const hour = DAY / 24, firstHour = Math.floor(start / hour), hourCount = Math.floor(end / hour) - firstHour + 1;
    if (options.hourly && (!Number.isFinite(hourCount) || hourCount < 1 || hourCount > 168)) throw new Error('Hourly place history requires a range of at most seven days.');
    const hours = options.hourly ? Array.from({length: hourCount}, (_, i) => ({start: (firstHour + i) * hour, count: 0, minutes: 0})) : null;
    const addHours = (from, until) => {
      for (let at = from; at < until;) {
        const index = Math.floor(at / hour), next = Math.min(until, (index + 1) * hour);
        if (hours[index - firstHour]) hours[index - firstHour].minutes += (next - at) / 60_000;
        at = next;
      }
    };
    const ring = geometry.coordinates[0], xy = ring.map(c => project(...c));
    const xs = ring.map(c => c[0]), ys = ring.map(c => c[1]);
    const viewport = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], center = (viewport[0] + viewport[2]) / 2;
    let hex = null;
    const cell = feature.properties?.cell;
    if (typeof cell === 'string' && cell.startsWith('hex:')) {
      hex = cell.slice(4).split(':').map(Number);
      if (hex.length !== 4 || !hex.every(Number.isFinite) || !Number.isInteger(hex[0]) || !Number.isInteger(hex[1]) || hex[2] <= 0 || hex[2] > 1) throw new Error('Invalid hexagon.');
      // Unprojection can round a bin-edge coordinate just outside its polygon.
      // Pad the candidate box only; exact hex rounding still decides membership.
      viewport[0] -= 1e-9; viewport[1] -= 1e-9; viewport[2] += 1e-9; viewport[3] += 1e-9;
      // Polar observations are rendered at Mercator's latitude limit.
      if (viewport[1] <= -85.051128) viewport[1] = -90;
      if (viewport[3] >= 85.051128) viewport[3] = 90;
    }
    const contains = i => {
      const p = points[i], lon = p.lon + 360 * Math.round((center - p.lon) / 360);
      if (lon < viewport[0] || lon > viewport[2] || p.lat < viewport[1] || p.lat > viewport[3]) return false;
      const sourceLon = hex ? p.lon + 360 * Math.round((hex[3] - p.lon) / 360) : lon;
      const x = (sourceLon + 180) / 360, y = projectedY[i];
      if (hex) { const [q, r] = hexRound((Math.sqrt(3) / 3 * x - y / 3) / hex[2], 2 / 3 * y / hex[2]); return q === hex[0] && r === hex[1]; }
      return inRing(x, y, xy);
    };
    // Split a straight track at polygon edges, including concave outlines and
    // crossings with both endpoints outside. Scratch space is bounded by corners.
    const cuts = new Float64Array(xy.length + 2);
    const fractionInside = (first, last) => {
      const a = points[first], b = points[last];
      const lonA = a.lon + 360 * Math.round((center - a.lon) / 360), lonB = b.lon + 360 * Math.round((center - b.lon) / 360);
      if (Math.max(lonA, lonB) < viewport[0] || Math.min(lonA, lonB) > viewport[2] || Math.max(a.lat, b.lat) < viewport[1] || Math.min(a.lat, b.lat) > viewport[3]) return 0;
      const x = (lonA + 180) / 360, y = projectedY[first], dx = (lonB - lonA) / 360, dy = projectedY[last] - y;
      if (!dx && !dy) return inRing(x, y, xy) ? 1 : 0;
      cuts[0] = 0; cuts[1] = 1; let count = 2;
      for (let j = 0; j < xy.length - 1; j++) {
        const [ax, ay] = xy[j], [bx, by] = xy[j + 1], ex = bx - ax, ey = by - ay, cross = dx * ey - dy * ex;
        if (!cross) continue;
        const t = ((ax - x) * ey - (ay - y) * ex) / cross, u = ((ax - x) * dy - (ay - y) * dx) / cross;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts[count++] = t;
      }
      cuts.subarray(0, count).sort();
      let fraction = 0;
      for (let j = 1; j < count; j++) {
        const from = cuts[j - 1], until = cuts[j], middle = (from + until) / 2;
        if (until > from && inRing(x + dx * middle, y + dy * middle, xy)) fraction += until - from;
      }
      return Math.min(1, fraction);
    };
    // Stream the same retained tracks as Journeys, without replacing its cache
    // or adding per-location fields. Only intersecting legs need speed estimates.
    progress?.('Measuring tracks in area');
    let km = 0, speedTime = 0, weightedSpeed = 0, speedBins = null;
    const fullDay = (options.hourStart ?? 0) === 0 && hourEnd === 24;
    const trackFrom = lowerBound(points, start), trackTo = lowerBound(points, end, true);
    for (const [begin, finish] of devices.ranges(trackFrom, trackTo, selectedDevices)) {
      let previous = -1, anchor = -1;
      for (let at = begin; at < finish; at++) {
        const i = devices.order ? devices.order[at] : at;
        if (!filter.mask[i]) continue;
        const p = points[i], a = points[previous], dt = a ? p.t - a.t : 0;
        if (!a || dt <= 0 || dt > 6 * 3_600_000 || Math.abs(p.lon - a.lon) >= 180 || !fullDay && Math.floor(p.t / DAY) !== Math.floor(a.t / DAY)) anchor = i;
        else {
          const d = distance(a, p);
          if (d / (dt / 3_600_000) > 1000) anchor = i;
          else {
            const fraction = fractionInside(previous, i);
            if (fraction) {
              const speed = trackSpeed(previous, i, options);
              if (speed !== null) {
                const time = dt * fraction;
                speedTime += time; weightedSpeed += speed * time;
                // Median resolution matches the displayed tenth of a km/h.
                speedBins ??= new Float64Array(10001);
                speedBins[Math.round(speed * 10)] += time;
              }
            }
            if (motionAt(previous, options) === 1 && motionAt(i, options) === 1) anchor = i;
            else if (dt <= 60_000 && a.recordedSpeed != null && p.recordedSpeed != null) {
              km += (a.recordedSpeed + p.recordedSpeed) / 2 * dt / 3_600_000 * fraction; anchor = i;
            } else {
              const origin = points[anchor], movement = anchor === previous ? d : distance(origin, p);
              if (movement >= Math.max(.003, Math.hypot(origin.accuracy ?? 0, p.accuracy ?? 0) / 1000)) {
                km += movement * (anchor === previous ? fraction : fractionInside(anchor, i)); anchor = i;
              }
            }
          }
        }
        previous = i;
      }
    }
    let medianSpeed = null;
    if (speedTime) {
      let cumulative = 0;
      for (let i = 0; i < speedBins.length; i++) {
        cumulative += speedBins[i];
        if (cumulative < speedTime / 2) continue;
        medianSpeed = i / 10;
        if (Math.abs(cumulative - speedTime / 2) < speedTime * 1e-12) {
          for (let j = i + 1; j < speedBins.length; j++) if (speedBins[j]) { medianSpeed = (i + j) / 20; break; }
        }
        break;
      }
    }
    progress?.('Measuring visits in area');
    const from = intervalFrom(start), to = lowerBound(points, end, true), {ranges, candidates} = candidateRanges(viewport);
    let count = 0, first = null, last = null, minutes = 0, coveredUntil = -Infinity, knownFirst = null, knownLast = null;
    const contexts = devices.groups.map(() => ({scanned: null, nextExit: -1, visit: null}));
    const clipExit = (i, until, context) => {
      if (context.nextExit <= i) context.nextExit = -1;
      if (context.scanned === null || context.scanned >= 0 && context.scanned <= i) context.scanned = devices.neighbor(i, 1);
      // Each device shares one forward scan; another device cannot end its stay.
      while (context.nextExit < 0 && context.scanned >= 0 && context.scanned < to && points[context.scanned].t < until) {
        const j = context.scanned; context.scanned = devices.neighbor(j, 1);
        if (quality(j, options) && !contains(j)) context.nextExit = j;
      }
      return context.nextExit < 0 ? until : Math.min(until, points[context.nextExit].t);
    };
    const stays = [], days = new Map();
    const dayRow = day => {
      if (!days.has(day)) days.set(day, {start: day, count: 0, minutes: 0});
      return days.get(day);
    };
    const add = i => {
      const p = points[i], observed = p.t >= start && p.t <= end && filter.mask[i];
      const context = contexts[devices.idAt(i)], nextIndex = devices.neighbor(i, 1), next = nextIndex >= 0 ? points[nextIndex] : null;
      const nextAccepted = next && quality(nextIndex, options), nextInside = nextAccepted && contains(nextIndex);
      // Explicit intervals can span days; a rejected fix is not evidence of an exit.
      // Short consecutive recordings only establish time across accepted inside fixes.
      const interval = nextInside && next.t > p.t && next.t - p.t < 15 * 60_000 ? next.t - p.t : 0;
      const until = clipExit(i, Math.min(p.t + Math.max(p.duration, interval), end + 1), context);
      const from = Math.max(p.t, start);
      let currentVisit = null;
      const ensureVisit = at => {
        if (!currentVisit) {
          if (!context.visit || at - context.visit.end >= 15 * 60_000) { context.visit = {start: at, end: at, count: 0, minutes: 0}; stays.push(context.visit); }
          currentVisit = context.visit;
        }
        return currentVisit;
      };
      if (observed) {
        const stay = ensureVisit(p.t); stay.count++; stay.end = Math.max(stay.end, p.t); count++;
        dayRow(Math.floor(p.t / DAY) * DAY).count++;
        if (hours) hours[Math.floor(p.t / hour) - firstHour].count++;
        if (first === null) first = p.t; last = p.t;
      }
      for (let day = Math.floor(from / DAY) * DAY; day < until; day += DAY) {
        const a = Math.max(from, day + (options.hourStart ?? 0) * hour), b = Math.min(until, day + hourEnd * hour);
        if (b <= a) continue;
        const row = dayRow(day), stay = ensureVisit(a), credited = Math.max(a, coveredUntil);
        if (knownFirst === null) knownFirst = a; knownLast = Math.max(knownLast ?? b, b);
        if (b > credited) {
          const duration = (b - credited) / 60_000;
          if (hours) addHours(credited, b);
          minutes += duration; stay.minutes += duration; row.minutes += duration;
        }
        stay.end = Math.max(stay.end, b); coveredUntil = Math.max(coveredUntil, b);
      }
    };
    if (candidates < (to - from) / 2) {
      const matches = new Uint32Array(candidates); let length = 0;
      for (const [a, b] of ranges) for (let j = a; j < b; j++) {
        const i = order[j]; if (i >= from && i < to && quality(i, options) && contains(i)) matches[length++] = i;
      }
      for (const i of matches.subarray(0, length).sort()) add(i);
    } else for (let i = from; i < to; i++) if (quality(i, options) && contains(i)) add(i);
    progress?.('Grouping stays');
    const merged = [];
    for (const stay of stays.sort((a, b) => a.start - b.start)) {
      const previous = merged.at(-1);
      if (previous && stay.start - previous.end < 15 * 60_000) { previous.end = Math.max(previous.end, stay.end); previous.count += stay.count; previous.minutes += stay.minutes; }
      else merged.push(stay);
    }
    placeKey = nextKey;
    return placeResult = {count, days: days.size, first: first ?? knownFirst, last: last ?? (knownLast === null ? null : knownLast - 1), minutes, km, averageSpeed: speedTime ? weightedSpeed / speedTime : null, medianSpeed, visits: merged.length, stays: merged.reverse(), daily: [...days.values()].sort((a, b) => b.start - a.start), ...(hours ? {hours} : {})};
  };
  query.ranges = ranges;
  query.min = min; query.max = max;
  query.devices = devices.groups.map(({id, label, count}) => ({id, label, count}));
  query.sources = Array.from(sourceCounts, (count, i) => ({id: i - 1, label: i ? SOURCE_NAMES[i - 1] : 'Timeline event', count})).filter(item => item.count);
  return query;
}

// Convenience for one-off queries. The worker retains createHistoryQuery's index.
export function queryHistory(points, options) { return createHistoryQuery(points)(options); }
