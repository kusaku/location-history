import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistoryQuery, preparePoints, distance, DAY} from '../js/data.mjs';
import {accuracyCircle} from '../js/maps.mjs';
const minute = 60_000;
const p = (t, lon = 13.4, lat = 52.5, duration = 0, extra = {}) => ({t, lon, lat, duration, accuracy: null, ...extra});
const sorted = points => points.sort((a, b) => a.t - b.t);
const places = (query, options = {}) => query({mode: 'places', radius: 100, metric: 'time', ...options});
const frequent = (query, options = {}) => query({mode: 'frequent', radius: 100, ...options});
const trip = (start, count = 20, reverse = false, lat = 52.500123) => Array.from({length: count + 1}, (_, i) => p(start + i / count * 10 * minute, 13.4 + .02 * (reverse ? 1 - i / count : i / count), lat));
const metresPerDegree = 6_371_000 * Math.PI / 180;
const stop = (t, x, y = 0, extra = {}) => p(t, x / metresPerDegree, y / metresPerDegree, 10 * minute, extra);

test('optional stage progress preserves results and reports bounded, monotonic work counts', () => {
  const points = sorted([...trip(0), p(11 * minute, 13.42, 52.500123, 10 * minute), ...trip(DAY), p(DAY + 11 * minute, 13.42, 52.500123, 10 * minute)]);
  const plain = createHistoryQuery(points), observed = createHistoryQuery(points);
  for (const mode of ['heat', 'hex', 'points', 'route', 'places', 'frequent']) {
    const events = [], progress = (stage, completed, total) => events.push({stage, completed, total});
    const options = {mode, radius: 100};
    assert.deepEqual(observed(options, progress), plain(options));
    const previous = new Map();
    for (const {stage, completed, total} of events) if (total > 0) {
      assert.ok(completed >= (previous.get(stage) ?? 0) && completed <= total, stage);
      previous.set(stage, completed);
    }
    if (mode === 'frequent') assert.ok(events.some(e => e.stage === 'Matching routes' && e.completed === e.total && e.total > 0));
  }
});

test('places need five minutes in a bounded area, group recurring visits and leave observations unchanged', () => {
  const points = [p(0, 13.4, 52.5, 10 * minute), p(20 * minute, 13.42), p(DAY, 13.4001, 52.5, 20 * minute)];
  const original = structuredClone(points), query = createHistoryQuery(points);
  const time = places(query), visits = places(query, {metric: 'visits'});
  assert.equal(time.density.features.length, 1);
  assert.equal(time.density.features[0].properties.minutes, 30);
  assert.equal(time.density.features[0].properties.visits, 2);
  assert.equal(visits.peak, 2); assert.equal(visits.density.features[0].properties.weight, 1);
  assert.deepEqual(points, original);
  assert.equal(places(createHistoryQuery([p(0), p(4 * minute)])).drawn, 0);
  assert.equal(places(createHistoryQuery([p(0), p(5 * minute)])).drawn, 1);
  assert.equal(places(createHistoryQuery(trip(0))).drawn, 0);
});

test('place outlines use the observation centroid and 95th-percentile radius without changing visits or records', () => {
  const points = Array.from({length: 100}, (_, i) => p(i * 10_000, i < 5 ? 80 / 111195 : 0, 0));
  const original = structuredClone(points), query = createHistoryQuery(points), result = places(query);
  const feature = result.density.features[0], [lon, lat] = feature.geometry.coordinates;
  assert.ok(distance({lon, lat}, {lon: 4 / 111195, lat: 0}) * 1000 < .001, 'centre must include all stay observations, including the first five fixes');
  assert.ok(feature.properties.areaRadius > 4 && feature.properties.areaRadius < 4.02, 'distant 5% must not inflate the outline');
  const area = accuracyCircle([lon, lat], feature.properties.areaRadius).features[0];
  assert.equal(query.place(area).count, 95, 'polygon margin must retain the central 95 observations');
  assert.equal(result.count, 100); assert.equal(feature.properties.visits, 1);
  assert.equal(feature.properties.minutes, 16.5);
  assert.deepEqual(places(query, {radius: 200}).density.features[0].geometry, feature.geometry);
  assert.equal(places(query, {radius: 200}).density.features[0].properties.areaRadius, feature.properties.areaRadius);
  assert.deepEqual(points, original);
});

test('recurring places centre on all qualifying observations rather than visit anchors', () => {
  const points = [p(0, 0, 0, 10 * minute), ...Array.from({length: 9}, (_, i) => p(DAY + i * minute, 20 / 111195, 0))];
  const feature = places(createHistoryQuery(points)).density.features[0];
  const [lon, lat] = feature.geometry.coordinates;
  assert.ok(distance({lon, lat}, {lon: 18 / 111195, lat: 0}) * 1000 < .001);
  assert.equal(feature.properties.visits, 2);
});

test('places below twice the detection radius merge and recompute their centroid and footprint', () => {
  const points = [stop(0, 0), {...stop(DAY, 150), duration: 20 * minute}], original = structuredClone(points);
  const query = createHistoryQuery(points), result = places(query), feature = result.density.features[0];
  assert.equal(result.drawn, 1); assert.equal(result.count, 2);
  assert.equal(feature.properties.visits, 2); assert.equal(feature.properties.minutes, 30);
  assert.ok(Math.abs(feature.geometry.coordinates[0] * metresPerDegree - 75) < .001);
  assert.ok(feature.properties.areaRadius > 75 && feature.properties.areaRadius < 75.2);
  assert.equal(places(query, {metric: 'visits'}).peak, 2);
  assert.deepEqual(points, original);
  assert.equal(places(createHistoryQuery([stop(0, 0), stop(DAY, 199)])).drawn, 1);
  assert.equal(places(createHistoryQuery([stop(0, 0), stop(DAY, 201)])).drawn, 2);
});

test('nearby-place merging joins chains and rechecks centroids created by earlier merges', () => {
  const chain = places(createHistoryQuery([stop(0, 0), stop(DAY, 150), stop(2 * DAY, 300)]));
  assert.equal(chain.drawn, 1); assert.equal(chain.density.features[0].properties.visits, 3);
  const ring = Array.from({length: 8}, (_, i) => stop(i * DAY, 250 * Math.cos(i * Math.PI / 4), 250 * Math.sin(i * Math.PI / 4)));
  const result = places(createHistoryQuery([...ring, stop(8 * DAY, 0), stop(9 * DAY, 500)]));
  assert.equal(result.drawn, 2, 'the ring centroid must merge with the central place in a later pass');
  assert.deepEqual(result.density.features.map(f => f.properties.visits).sort((a, b) => a - b), [1, 9]);
  const [a, b] = result.density.features.map(f => ({lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1]}));
  assert.ok(distance(a, b) * 1000 >= 200);
});

test('merged places union overlapping devices and regroup correctly when bridge visits are filtered out', () => {
  const a = {device: 'a', source: 1}, b = {device: 'b', source: 2};
  const overlap = places(createHistoryQuery([stop(0, 0, 0, {stream: a}), stop(5 * minute, 150, 0, {stream: b})]));
  assert.equal(overlap.drawn, 1); assert.equal(overlap.density.features[0].properties.visits, 1);
  assert.equal(overlap.density.features[0].properties.minutes, 15);
  const query = createHistoryQuery([stop(0, 0, 0, {stream: a}), stop(DAY, 150, 0, {stream: b}), stop(2 * DAY, 300, 0, {stream: a})]);
  assert.equal(places(query).drawn, 1);
  assert.equal(places(query, {source: [1]}).drawn, 2);
  assert.equal(places(query, {device: [0]}).drawn, 2);
  assert.equal(places(query).drawn, 1);
});

test('twice-radius merging uses geographic distances across the date line', () => {
  const points = [p(0, 180 - 75 / metresPerDegree, 0, 10 * minute), p(DAY, -180 + 75 / metresPerDegree, 0, 10 * minute)];
  const result = places(createHistoryQuery(points));
  assert.equal(result.drawn, 1);
  assert.ok(Math.abs(Math.abs(result.density.features[0].geometry.coordinates[0]) - 180) < 1e-9);
  assert.equal(result.density.features[0].properties.minutes, 20);
});

test('final place centres meet the separation rule across different radii without losing visits', () => {
  let seed = 7;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 2 ** 32 - .5) * 4000; };
  const query = createHistoryQuery(Array.from({length: 120}, (_, i) => stop(i * DAY, next(), next())));
  for (const radius of [50, 100, 200]) {
    const result = places(query, {radius}), features = result.density.features;
    assert.equal(result.count, 120);
    assert.equal(features.reduce((sum, f) => sum + f.properties.visits, 0), 120);
    assert.equal(features.reduce((sum, f) => sum + f.properties.minutes, 0), 1200);
    const centres = features.map(f => ({lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1]}));
    for (let i = 0; i < centres.length; i++) for (let j = i + 1; j < centres.length; j++) assert.ok(distance(centres[i], centres[j]) * 1000 >= 2 * radius - 1e-7);
  }
});

test('place footprints follow selected dates and hours and keep single-location visits selectable', () => {
  const points = [p(DAY - 10 * minute, 20 / 111195, 0, 10 * minute), p(DAY, 0, 0, 10 * minute)];
  const query = createHistoryQuery(points);
  for (const options of [{start: DAY, end: 2 * DAY - 1}, {hourStart: 0, hourEnd: 1}]) {
    const feature = places(query, options).density.features[0];
    assert.deepEqual(feature.geometry.coordinates, [0, 0]);
    assert.ok(feature.properties.areaRadius >= 1 && feature.properties.areaRadius < 1.01);
    assert.doesNotThrow(() => query.place(accuracyCircle(feature.geometry.coordinates, feature.properties.areaRadius).features[0], options));
  }
  const between = places(createHistoryQuery([p(0, -10 / 111195, 0), p(10 * minute, 10 / 111195, 0)]), {start: 5 * minute, end: 6 * minute - 1});
  assert.equal(between.count, 0);
  assert.deepEqual(between.density.features[0].geometry.coordinates, [0, 0]);
  assert.ok(between.density.features[0].properties.areaRadius > 10);
});

test('geographic place centroids remain valid near the poles', () => {
  const points = [0, 90, 180, -90].map((lon, i) => p(i * 2 * minute, lon, 89.9999));
  const feature = places(createHistoryQuery(points)).density.features[0];
  assert.ok(feature.geometry.coordinates[1] > 89.999999);
  assert.ok(feature.properties.areaRadius > 11 && feature.properties.areaRadius < 11.2);
});

test('minimum stay qualifies individual visits before grouping and invalidates only the place aggregate', () => {
  const points = [p(0, 13.4, 52.5, 10 * minute), p(20 * minute, 13.42), p(DAY, 13.4001, 52.5, 20 * minute)];
  const original = structuredClone(points), query = createHistoryQuery(points);
  const all = places(query);
  const longer = places(query, {minStay: 15});
  assert.equal(longer.density.features.length, 1);
  assert.equal(longer.density.features[0].properties.minutes, 20);
  assert.equal(longer.density.features[0].properties.visits, 1);
  assert.equal(places(query, {minStay: 15, viewport: [-170, -80, 170, 80]}).density, longer.density);
  assert.equal(places(query, {minStay: 25}).drawn, 0);
  assert.deepEqual(places(query).density, all.density);
  assert.deepEqual(points, original);
  const shortVisits = createHistoryQuery([p(0, 13.4, 52.5, 4 * minute), p(DAY, 13.4, 52.5, 4 * minute)]);
  assert.equal(places(shortVisits, {minStay: 5}).drawn, 0);
  assert.equal(places(shortVisits, {minStay: 1}).density.features[0].properties.minutes, 8);
  for (const minStay of [0, -1, 121, 1.5, NaN, '1']) assert.equal(places(shortVisits, {minStay}).drawn, 0);
  const routes = createHistoryQuery(sorted([...trip(0), ...trip(DAY)]));
  assert.equal(frequent(routes, {minStay: 120}).routes, frequent(routes).routes);
});

test('minimum stay checks boundary context while reporting only selected dates and hours', () => {
  const points = Array.from({length: 21}, (_, i) => p((23 * 60 + 45 + i) * minute));
  points.push(p((24 * 60 + 6) * minute, 13.42));
  const query = createHistoryQuery(points);
  const result = places(query, {minStay: 15, start: DAY, end: DAY + minute - 1, hourStart: 0, hourEnd: 1});
  assert.equal(result.drawn, 1);
  assert.ok(Math.abs(result.density.features[0].properties.minutes - 1) < .001);
  assert.equal(places(query, {minStay: 30, start: DAY, end: DAY + minute - 1}).drawn, 0);
});

test('place durations carry into dates and hours with no new observations', () => {
  const query = createHistoryQuery([p(18 * 60 * minute, 13.4, 52.5, 40 * 60 * minute)]);
  const nextDay = places(query, {start: DAY, end: 2 * DAY - 1});
  assert.equal(nextDay.count, 0); assert.equal(nextDay.drawn, 1);
  assert.equal(nextDay.density.features[0].properties.minutes, 24 * 60);
  assert.equal(places(query, {start: DAY, end: 2 * DAY - 1, hourStart: 8, hourEnd: 9}).density.features[0].properties.minutes, 60);
  assert.equal(places(query, {start: 3 * DAY, end: 4 * DAY - 1}).drawn, 0);
});

test('place time clips to accepted exits, rejects recording gaps and does not swallow gradual movement', () => {
  const query = createHistoryQuery([p(0, 13.4, 52.5, 30 * minute), p(10 * minute, 13.42, 52.5, 0, {accuracy: 500})]);
  assert.equal(places(query).density.features[0].properties.minutes, 10);
  assert.equal(places(query, {accuracy: 100}).density.features[0].properties.minutes, 30);
  assert.equal(places(createHistoryQuery([p(0), p(20 * minute)])).drawn, 0);
  const walk = Array.from({length: 31}, (_, i) => p(i * minute, 13.4 + i * .0008));
  assert.equal(places(createHistoryQuery(walk)).drawn, 0);
  const sparseWalk = preparePoints([p(0), p(10 * minute, 13.402)]).points;
  assert.equal(sparseWalk[0].duration, 10 * minute);
  assert.equal(places(createHistoryQuery(sparseWalk)).drawn, 0);
});

test('overlapping devices count once for place visits and duration, without bridging devices', () => {
  const a = {device: 'a', source: 1}, b = {device: 'b', source: 1};
  const query = createHistoryQuery([p(0, 13.4, 52.5, 10 * minute, {stream: a}), p(5 * minute, 13.4, 52.5, 10 * minute, {stream: b})]);
  const result = places(query).density.features[0].properties;
  assert.equal(result.visits, 1); assert.equal(result.minutes, 15);
  assert.equal(places(query, {device: 0}).density.features[0].properties.minutes, 10);
  const isolated = createHistoryQuery([p(0, 13.4, 52.5, 0, {stream: a}), p(10 * minute, 13.4, 52.5, 0, {stream: b})]);
  assert.equal(places(isolated).drawn, 0);
});

test('place grouping crosses the date line and respects radius and source filters', () => {
  const points = [p(-DAY, 179.9999, 10, 10 * minute, {stream: {source: 1}}), p(0, -179.9999, 10, 10 * minute, {stream: {source: 4}})];
  const query = createHistoryQuery(points);
  assert.equal(places(query).drawn, 1);
  assert.ok(Math.abs(Math.abs(places(query).density.features[0].geometry.coordinates[0]) - 180) < 1e-6);
  assert.equal(places(query).density.features[0].properties.visits, 2);
  assert.equal(places(query, {source: 1}).density.features[0].properties.minutes, 10);
  assert.ok(places(query).bounds[1][0] - places(query).bounds[0][0] < 1);
});

test('corridor frequency counts journeys, independently of sampling density and direction', () => {
  const query = createHistoryQuery(sorted([...trip(0, 2), ...trip(DAY, 200, true)]));
  const result = frequent(query);
  assert.equal(result.drawn, 1, 'one connected representative path replaces separate cell strokes');
  assert.ok(result.routes.features.every(f => f.properties.frequency === 2));
  assert.equal(result.peak, 2);
  for (const f of result.routes.features) for (const [lon] of f.geometry.coordinates) assert.ok(lon >= 13.4 - 1e-9 && lon <= 13.42 + 1e-9, 'corridors must not extend beyond the observed route');
  assert.equal(frequent(query, {end: DAY - 1}).drawn, 0);
  assert.equal(frequent(createHistoryQuery(trip(0, 1000))).drawn, 0);
});

test('nearby GPS traces share corridors, while perpendicular crossings stay separate', () => {
  const horizontal = [...trip(0), ...trip(DAY, 60, false, 52.500125)];
  const query = createHistoryQuery(sorted(horizontal));
  assert.ok(frequent(query).drawn > 0);
  assert.equal(frequent(query).peak, 2);
  const crossing = Array.from({length: 21}, (_, i) => p(DAY + i / 20 * 10 * minute, 13.41, 52.49 + i / 20 * .02));
  assert.equal(frequent(createHistoryQuery(sorted([...trip(0), ...crossing]))).drawn, 0);
});

test('near-vertical traces reinforce their direction instead of cancelling across north', () => {
  const tracks = [];
  for (let day = 0; day < 2; day++) for (let i = 0; i <= 100; i++) tracks.push(p(day * DAY + i * 6000, 13.4 + Math.sin(i + day) * .000005, 52.5 + i * .0002));
  const result = frequent(createHistoryQuery(tracks));
  assert.ok(result.drawn > 0);
  assert.ok(result.routes.features.some(f => Math.abs(f.geometry.coordinates.at(-1)[1] - f.geometry.coordinates[0][1]) > .015));
  for (const {geometry: {coordinates}} of result.routes.features) for (const [lon] of coordinates) assert.ok(Math.abs(lon - 13.4) < .00001);
});

test('stops and recording gaps split frequent-route journeys; loops within one journey count once', () => {
  const outward = trip(0), returning = trip(20 * minute, 20, true);
  const stop = Array.from({length: 10}, (_, i) => p((10.5 + i) * minute, 13.42, 52.500123));
  const query = createHistoryQuery(sorted([...outward, ...stop, ...returning]));
  assert.ok(frequent(query).drawn > 0); assert.equal(frequent(query).peak, 2);
  assert.equal(frequent(createHistoryQuery(sorted([...trip(0), ...trip(10.1 * minute, 20, true)]))).drawn, 0);
  assert.ok(frequent(createHistoryQuery(sorted([...trip(0), ...trip(30 * minute, 20, true)]))).drawn > 0);
});

test('date, hour, accuracy and device filters reach frequent-route aggregation', () => {
  const points = sorted([...trip(8 * 60 * minute), ...trip(DAY + 9 * 60 * minute)].map((p, i) => ({...p, accuracy: i < 21 ? 5 : 500})));
  const query = createHistoryQuery(points);
  assert.ok(frequent(query).drawn > 0);
  assert.equal(frequent(query, {hourStart: 8, hourEnd: 9}).drawn, 0);
  assert.equal(frequent(query, {accuracy: 100}).drawn, 0);
  const a = {device: 'a', source: 1}, b = {device: 'b', source: 1};
  const devices = createHistoryQuery(sorted([...trip(0).map(p => ({...p, stream: a})), ...trip(DAY).map(p => ({...p, stream: b}))]));
  assert.ok(frequent(devices).drawn > 0);
  assert.equal(frequent(devices, {device: 0}).drawn, 0);
});

test('place and corridor aggregates include multiple selected devices and sources and clear empty selections', () => {
  const streams = [{device: 'a', source: 1}, {device: 'b', source: 4}, {device: 'c', source: 2}];
  const options = {device: [0, 2], source: [1, 2]};
  const stops = createHistoryQuery(streams.map((stream, i) => p(i * DAY, 13.4 + i * .02, 52.5, (i + 1) * 10 * minute, {stream})));
  const selected = places(stops, options);
  assert.equal(selected.drawn, 2);
  assert.equal(selected.density.features.reduce((sum, f) => sum + f.properties.minutes, 0), 40);
  const tracks = createHistoryQuery(sorted(streams.flatMap((stream, device) => [0, 1].flatMap(repeat => trip((device * 2 + repeat) * DAY).map(p => ({...p, stream}))))));
  assert.equal(frequent(tracks).peak, 6);
  assert.equal(frequent(tracks, options).peak, 4);
  for (const empty of [{device: []}, {source: []}]) {
    assert.equal(places(stops, empty).drawn, 0);
    assert.equal(frequent(tracks, empty).drawn, 0);
  }
  assert.equal(places(stops).drawn, 3);
  assert.equal(frequent(tracks).peak, 6);
});

test('short stationary noise stays out of frequent routes without removing observations', () => {
  const points = [];
  for (let day = 0; day < 2; day++) for (let i = 0; i < 10; i++) points.push(p(day * DAY + i * 10_000, 13.4 + i % 2 * 8 / 67700, 52.5, 0, {accuracy: 5}));
  const query = createHistoryQuery(points);
  assert.equal(frequent(query, {radius: 25}).drawn, 0);
  const options = {trackMode: 'drift', driftWindow: 60};
  const dots = query({...options, mode: 'points', colorBy: 'speed'});
  assert.ok(dots.dots.features.every(f => f.properties.speed === 0));
  const routes = frequent(query, {...options, radius: 25});
  assert.equal(routes.km, 0); assert.equal(routes.drawn, 0);
  assert.equal(routes.count, points.length);
});

test('aggregate geometry is reused across pans and mode switches, with exact source counts', () => {
  const points = sorted([...trip(0), ...trip(DAY)]), original = structuredClone(points), query = createHistoryQuery(points);
  const first = frequent(query), pan = frequent(query, {viewport: [-170, -80, 170, 80]});
  assert.equal(first.routes, pan.routes); assert.equal(first.count, points.length);
  query({mode: 'points'});
  assert.equal(frequent(query).routes, first.routes);
  assert.equal(frequent(query, {viewport: [-10, 0, 10, 10]}).drawn, 0);
  assert.deepEqual(points, original);
  for (const feature of first.routes.features) assert.ok(feature.geometry.coordinates.flat().every(Number.isFinite));
});

test('large networks keep the requested matching distance and compact connected geometry', () => {
  const points = [];
  for (let row = 0; row < 40; row++) for (let repeat = 0; repeat < 2; repeat++) {
    const start = (row * 2 + repeat) * DAY;
    points.push(p(start, 0, 40 + row * .02), p(start + 14 * minute, 2, 40 + row * .02));
  }
  const query = createHistoryQuery(points), result = frequent(query, {radius: 25});
  assert.equal(result.aggregationRadius, 25);
  assert.equal(result.drawn, 40);
  assert.ok(result.routes.features.every(f => f.geometry.coordinates.length === 2));
  assert.ok(result.routes.features.every(f => f.properties.frequency === 2));
  assert.equal(result.count, points.length);
});

test('matching has no grid boundaries or quantized-heading boundaries', () => {
  const row = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 40_075_016.6856 * Math.cos(lat * Math.PI / 180) / 100;
  let latitude = 52.5;
  const boundary = Math.round(row(latitude)) + .01;
  for (let i = 0; i < 6; i++) latitude -= (row(latitude) - boundary) / ((row(latitude + .000001) - row(latitude - .000001)) / .000002);
  const scale = 40_075_016.6856 * Math.cos(latitude * Math.PI / 180);
  const path = (day, angle, offset = 0) => Array.from({length: 81}, (_, i) => p(day * DAY + i * 7500,
    13.4 + Math.cos(angle) * i * 5 / scale * 360,
    latitude + (Math.sin(angle) * i * 5 + offset) / metresPerDegree));
  for (const tracks of [[...path(0, 0, 2), ...path(1, 0)], [...path(0, 22 * Math.PI / 180), ...path(1, 23 * Math.PI / 180)]]) {
    const result = frequent(createHistoryQuery(tracks));
    assert.equal(result.peak, 2); assert.ok(result.drawn > 0);
    assert.equal(result.aggregationRadius, 100);
  }
});

test('representative geometry preserves bends and stays connected across frequency changes', () => {
  const path = (day, short = false) => Array.from({length: short ? 41 : 81}, (_, i) => {
    const x = Math.min(i, 40) * 10, y = Math.max(0, i - 40) * 10;
    return p(day * DAY + i * 7500, x / metresPerDegree, y / metresPerDegree);
  });
  const points = [...path(0), ...path(1), ...path(2, true), ...path(3, true)];
  const result = frequent(createHistoryQuery(points), {radius: 25}), features = result.routes.features;
  assert.equal(result.peak, 4);
  assert.ok(features.some(f => f.properties.frequencyMax === 4));
  assert.ok(features.some(f => f.properties.frequency === 2));
  for (const {geometry: {coordinates}} of features) for (const [x, y] of coordinates) {
    assert.ok(Math.abs(y) < 1e-7 || Math.abs(x - 400 / metresPerDegree) < 1e-7, 'geometry must follow an observed leg, not cut across the bend');
  }
  assert.ok(features.some(f => f.geometry.coordinates.some(([x, y]) => Math.abs(x - 400 / metresPerDegree) < 1e-7 && Math.abs(y) < 1e-7)));
  assert.ok(features.some((f, i) => features.some((g, j) => i !== j && distance(
    {lon: f.geometry.coordinates.at(-1)[0], lat: f.geometry.coordinates.at(-1)[1]},
    {lon: g.geometry.coordinates[0][0], lat: g.geometry.coordinates[0][1]}) < .001)), 'frequency changes must share their endpoint');
});

test('nearby parallel tracks match while separate roads and brief coincident fragments do not', () => {
  const path = (day, y, metres = 400) => [p(day * DAY, 0, y / metresPerDegree), p(day * DAY + 4 * minute, metres / metresPerDegree, y / metresPerDegree)];
  assert.equal(frequent(createHistoryQuery([...path(0, 0), ...path(1, 50)]), {radius: 75}).peak, 2);
  assert.equal(frequent(createHistoryQuery([...path(0, 0), ...path(1, 100)]), {radius: 75}).drawn, 0);
  assert.equal(frequent(createHistoryQuery([...path(0, 0, 100), ...path(1, 0, 100)]), {radius: 75}).drawn, 0);
});

test('short stationary traces beside a one-off journey do not create a repeated route', () => {
  const at = (time, x) => p(time, x / metresPerDegree, 0);
  const points = [at(0, 0), at(10 * minute, 1200)];
  for (let day = 1; day <= 10; day++) points.push(at(day * DAY, 600), at(day * DAY + minute / 2, 608));
  const result = frequent(createHistoryQuery(points), {radius: 75});
  assert.equal(result.drawn, 0);
  assert.equal(result.count, points.length);
});
