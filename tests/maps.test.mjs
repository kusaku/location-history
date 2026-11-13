import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createGoogleProvider, createAzureProvider, createEsriProvider, createThunderforestProvider, googleViewport, raiseBasemapLabels, paintHistory, fitHistoryBounds, MAPS, MAP_GROUPS, MAP_ORDER} from '../js/maps.mjs';

const bounds = (west = 13, east = 14, south = 52, north = 53) => ({getWest: () => west, getEast: () => east, getSouth: () => south, getNorth: () => north});
const map = {getBounds: () => bounds(), getZoom: () => 10.5};
const session = () => ({session: 'test-session', expiry: Math.floor(Date.now() / 1000) + 3600, tileWidth: 256, tileHeight: 256});
const ok = data => ({ok: true, json: async () => data});

test('Fit uses the full zoom range for small clusters and resets perspective with stable overlay padding', () => {
  const rect = value => ({getBoundingClientRect: () => value});
  const frame = {left: 350, top: 72, right: 1600, bottom: 1000, width: 1250, height: 928};
  const calls = [], map = {getContainer: () => rect(frame), getMaxZoom: () => 20, fitBounds: (bounds, options) => calls.push({bounds, options})};
  const overlays = {heading: rect({left: 366, bottom: 156}), timeline: rect({top: 820}), controls: rect({left: 1552})};
  const bounds = [[13.4, 52.5], [13.4001, 52.5001]];
  fitHistoryBounds(map, bounds, overlays);
  assert.equal(calls[0].bounds, bounds);
  assert.deepEqual(calls[0].options, {padding: {top: 96, bottom: 192, left: 28, right: 60}, maxZoom: 20, bearing: 0, pitch: 0, roll: 0, linear: true, duration: 500});
  // Repeated Fit must not accumulate padding or change the camera target.
  fitHistoryBounds(map, bounds, overlays);
  assert.deepEqual(calls[1], calls[0]);
  fitHistoryBounds(map, bounds, overlays, true);
  assert.equal(calls[2].options.duration, 0);
  fitHistoryBounds(map, bounds, {...overlays, sidebar: rect({right: 800}), margin: 34}, true);
  assert.equal(calls[3].options.padding.left, 484, 'large place circles clear the sidebar by their radius plus a margin');
});

test('Fit keeps usable space on short viewports and preserves dateline and single-point bounds', () => {
  const rect = value => ({getBoundingClientRect: () => value});
  const calls = [], map = {getContainer: () => rect({left: 0, top: 0, right: 320, bottom: 360, width: 320, height: 360}), getMaxZoom: () => 18, fitBounds: (bounds, options) => calls.push({bounds, options})};
  const overlays = {heading: rect({left: 14, bottom: 160}), timeline: rect({top: 100}), controls: rect({left: 274})};
  for (const bounds of [[[179, 10], [181, 10]], [[13.4, 52.5], [13.4, 52.5]]]) {
    fitHistoryBounds(map, bounds, overlays);
    assert.equal(calls.at(-1).bounds, bounds);
    const {padding, maxZoom} = calls.at(-1).options;
    assert.equal(maxZoom, 18); assert.ok(padding.top + padding.bottom <= 270);
    assert.ok(padding.left + padding.right <= 160);
  }
});

test('Fit reserves the full open settings column on a fullscreen map without accumulating padding', () => {
  const rect = value => ({getBoundingClientRect: () => value});
  for (const width of [800, 1280, 1920]) {
    const calls = [], map = {
      getContainer: () => rect({left: 0, top: 0, right: width, bottom: 720, width, height: 720}),
      getMaxZoom: () => 20, fitBounds: (bounds, options) => calls.push(options),
    };
    const overlays = {
      heading: rect({left: 10, bottom: 58}), sidebar: rect({right: 450}),
      timeline: rect({top: 501}), controls: rect({left: width - 46}),
    };
    const bounds = [[13, 52.5], [14, 52.5]];
    fitHistoryBounds(map, bounds, overlays);
    fitHistoryBounds(map, bounds, overlays);
    assert.deepEqual(calls[1], calls[0]);
    assert.deepEqual(calls[0].padding, {left: 462, right: 58, top: 24, bottom: 231});
    assert.ok(width - calls[0].padding.left - calls[0].padding.right >= 280);
    fitHistoryBounds(map, bounds, {...overlays, sidebar: null});
    assert.deepEqual(calls[2].padding, {left: 24, right: 58, top: 70, bottom: 231});
  }
});

test('Fit skips empty selections and hidden zero-size containers', () => {
  const map = {getContainer: () => ({getBoundingClientRect: () => ({width: 0, height: 0})}), fitBounds() { assert.fail('No camera work is needed'); }};
  fitHistoryBounds(map, null, {});
  fitHistoryBounds(map, [[0, 0], [1, 1]], {});
});

test('all history modes stay above vector roads and bridges while interleaved labels stay on top', () => {
  // OpenFreeMap Dark starts its symbols with water_name before the road layers;
  // Liberty similarly places direction arrows before bridges and buildings.
  const layers = [
    {id: 'background', type: 'background'}, {id: 'water_name', type: 'symbol'},
    {id: 'building', type: 'fill'}, {id: 'highway_major_inner', type: 'line'},
    {id: 'road_oneway', type: 'symbol'}, {id: 'bridge', type: 'line'},
    {id: 'boundary', type: 'line'}, {id: 'city-label', type: 'symbol'},
  ];
  const anchor = raiseBasemapLabels({
    getStyle: () => ({layers}),
    moveLayer(id) { layers.push(...layers.splice(layers.findIndex(layer => layer.id === id), 1)); },
  });
  const history = ['history-heat', 'history-hex', 'history-dots', 'history-route'];
  for (const id of history) layers.splice(layers.findIndex(layer => layer.id === anchor), 0, {id});
  assert.deepEqual(layers.map(layer => layer.id), ['background', 'building', 'highway_major_inner', 'bridge', 'boundary', ...history, 'water_name', 'road_oneway', 'city-label']);
});

test('raster label overlays remain above history and maps without labels need no anchor', () => {
  for (const layers of [[], [{id: 'basemap', type: 'raster'}], [{id: 'basemap', type: 'raster'}, {id: 'basemap-labels', type: 'raster'}]]) {
    const anchor = raiseBasemapLabels({
      getStyle: () => ({layers}),
      moveLayer(id) { layers.push(...layers.splice(layers.findIndex(layer => layer.id === id), 1)); },
    });
    layers.splice(anchor ? layers.findIndex(layer => layer.id === anchor) : layers.length, 0, {id: 'history-heat'});
    assert.equal(layers.at(anchor ? -2 : -1).id, 'history-heat');
    if (anchor) assert.equal(layers.at(-1).id, 'basemap-labels');
  }
});

test('Google viewport wraps the dateline and bounds global views', () => {
  assert.deepEqual(googleViewport(bounds(170, 190), 23), {west: 170, east: -170, south: 52, north: 53, zoom: 22});
  assert.deepEqual(googleViewport(bounds(-200, 200, -90, 90), -1), {west: -179.999999, east: 179.999999, south: -89.999999, north: 89.999999, zoom: 0});
  assert.equal(googleViewport(bounds(), 10.49).zoom, 11);
  assert.equal(googleViewport(bounds(), 10.5).zoom, 12);
});

test('Google uses one session, documented tile URLs and escaped viewport attribution', async () => {
  const calls = [];
  const provider = createGoogleProvider('test-key', 'terrain', async (url, options) => {
    calls.push({url: new URL(url), options});
    return ok(url.includes('/createSession?') ? session() : {copyright: '© <Example> & data'});
  });
  const [style, credit] = await Promise.all([provider.style(map), provider.attribution(map)]);
  assert.equal(calls.filter(c => c.url.pathname === '/v1/createSession').length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), {mapType: 'terrain', language: 'en-US', region: 'DE', layerTypes: ['layerRoadmap']});
  assert.match(style.sources.basemap.tiles[0], /^https:\/\/tile.googleapis.com\/v1\/2dtiles\/\{z\}\/\{x\}\/\{y\}\?session=test-session&key=test-key$/);
  assert.match(credit, /translate="no">Google Maps<\/span> © &lt;Example&gt; &amp; data/);
  assert.equal(style.metadata.providerAttribution, credit);
  const viewport = calls.find(c => c.url.pathname === '/tile/v1/viewport').url;
  assert.equal(viewport.searchParams.get('west'), '13');
  assert.equal(viewport.searchParams.get('zoom'), '12');
  await provider.attribution(map);
  assert.equal(calls.filter(c => c.url.pathname === '/v1/createSession').length, 1);
});

test('Google rejects invalid sessions and retries failed initialization', async () => {
  let attempts = 0;
  const provider = createGoogleProvider('test-key', 'roadmap', async url => {
    if (!url.includes('/createSession?')) return ok({copyright: '© Example'});
    return ok(++attempts === 1 ? {...session(), expiry: 0} : session());
  });
  await assert.rejects(provider.style(map), /invalid tile session/);
  assert.ok((await provider.style(map)).sources.basemap);
  assert.equal(attempts, 2);
});

test('Google errors do not expose credentials or omit mandatory attribution', async () => {
  const failed = createGoogleProvider('secret-test-key', 'roadmap', async () => ({ok: false, status: 403}));
  await assert.rejects(failed.style(map), error => error.message.includes('HTTP 403') && !error.message.includes('secret-test-key'));
  const noCredit = createGoogleProvider('test-key', 'roadmap', async url => ok(url.includes('/createSession?') ? session() : {}));
  await assert.rejects(noCredit.style(map), /required data attribution/);
});

test('Yandex styles use Web Mercator and preserve terms and map links', async () => {
  const {createYandexProvider} = await import('../js/maps.mjs');
  const provider = createYandexProvider('test-key');
  const style = await provider.style({getCenter: () => ({lng: 13.4, lat: 52.5}), getZoom: () => 10});
  assert.match(style.sources.basemap.tiles[0], /projection=web_mercator/);
  assert.match(style.sources.basemap.tiles[0], /maptype=future_map/);
  assert.match(style.metadata.providerAttribution, /Terms of use/);
  assert.match(style.metadata.providerAttribution, /Open in Maps/);
  assert.match(style.metadata.providerAttribution, /13.4%2C52.5/);
  for (const type of ['map', 'driving', 'transit', 'admin']) {
    const alternate = await createYandexProvider('test-key', type).style({getCenter: () => ({lng: 13.4, lat: 52.5}), getZoom: () => 10});
    assert.match(alternate.sources.basemap.tiles[0], new RegExp(`maptype=${type}&`));
    assert.equal(alternate.metadata.providerAttribution, style.metadata.providerAttribution);
  }
  assert.throws(() => createYandexProvider('test-key', 'missing'), /Unknown Yandex Maps style/);
});

test('Yandex tile requests are paced, cancellable and return cache headers', async () => {
  const {createYandexTileLoader} = await import('../js/maps.mjs');
  const starts = [];
  const loader = createYandexTileLoader(async url => {
    starts.push(Date.now());
    assert.equal(url, 'https://tiles.api-maps.yandex.ru/v1/tiles/?apikey=test-key');
    return {ok: true, arrayBuffer: async () => new ArrayBuffer(8), headers: new Headers({'Cache-Control': 'max-age=100'})};
  });
  const params = {url: 'yandex-tiles://tiles.api-maps.yandex.ru/v1/tiles/?apikey=test-key'};
  const results = await Promise.all(Array.from({length: 4}, () => loader(params, new AbortController())));
  assert.ok(starts[3] - starts[0] >= 115);
  assert.equal(results[0].data.byteLength, 8);
  assert.equal(results[0].cacheControl, 'max-age=100');
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(loader(params, cancelled), {name: 'AbortError'});
  assert.equal(starts.length, 4);
});

test('Azure renders the documented road, imagery and relief tilesets with matching attribution', async () => {
  const requests = [];
  for (const [type, tileset, maxzoom] of [['road', 'microsoft.base.road', 22], ['dark', 'microsoft.base.darkgrey', 22], ['satellite', 'microsoft.imagery', 19], ['relief', 'microsoft.terra.main', 6]]) {
    const provider = createAzureProvider('test-key', type, async url => { requests.push(new URL(url)); return ok({copyrights: ['<a data-azure-maps-attribution-tileset="example">&copy;2026 Example &amp; data</a>']}); });
    const style = await provider.style(map), source = style.sources.basemap;
    const tileSize = type === 'relief' ? 512 : 256;
    assert.match(source.tiles[0], /api-version=2024-04-01/); assert.ok(source.tiles[0].includes(`tileSize=${tileSize}`));
    assert.equal(source.tileSize, tileSize);
    assert.ok(source.tiles[0].includes(`tilesetId=${tileset}`)); assert.equal(source.maxzoom, maxzoom);
    assert.match(style.metadata.providerAttribution, /©2026 Example &amp; data/);
    assert.equal(requests.at(-1).searchParams.get('tilesetId'), tileset);
    assert.equal(requests.at(-1).searchParams.get('zoom'), String(Math.min(maxzoom, 12)));
  }
});

test('Azure hybrid combines imagery and road labels, and splits attribution at the dateline', async () => {
  const requests = [], provider = createAzureProvider('test-key', 'hybrid', async url => { requests.push(new URL(url)); return ok({copyrights: ['© Example']}); });
  const style = await provider.style({getBounds: () => bounds(170, 190), getZoom: () => 10});
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(url => url.searchParams.get('bounds')), ['170,52,180,53', '-180,52,-170,53', '170,52,180,53', '-180,52,-170,53']);
  assert.equal(style.layers.at(-1).id, 'basemap-labels'); assert.match(style.sources.labels.tiles[0], /microsoft.base.hybrid.road/);
  assert.equal((style.metadata.providerAttribution.match(/© Example/g) ?? []).length, 1);
});

test('Azure rejects missing credits, escapes returned text and does not expose credentials in errors', async () => {
  const failed = createAzureProvider('secret-test-key', 'road', async () => ({ok: false, status: 403}));
  await assert.rejects(failed.style(map), error => /HTTP 403/.test(error.message) && !error.message.includes('secret-test-key'));
  const missing = createAzureProvider('test-key', 'road', async () => ok({}));
  await assert.rejects(missing.style(map), /required data attribution/);
  const escaped = createAzureProvider('test-key', 'road', async () => ok({copyrights: ['<img src=x onerror=alert(1)>© "Example" & data']}));
  const credit = await escaped.attribution(map);
  assert.ok(!credit.includes('<img')); assert.match(credit, /© &quot;Example&quot; &amp; data/);
  assert.throws(() => createAzureProvider('test-key', 'missing'), /Unknown Azure Maps style/);
});

test('Azure relief accepts empty contributor attribution and uses the 512px tile zoom', async () => {
  let requestedZoom;
  const provider = createAzureProvider('test-key', 'relief', async url => { requestedZoom = new URL(url).searchParams.get('zoom'); return ok({copyrights: []}); });
  const style = await provider.style({...map, getZoom: () => 3.2});
  assert.equal(requestedZoom, '3');
  assert.ok(style.metadata.providerAttribution.endsWith(`>©${new Date().getUTCFullYear()} Microsoft Azure Maps</a>`));
  assert.equal(style.sources.basemap.tileSize, 512);
});

test('map choices keep providers together in consistent order without unavailable or duplicate options', () => {
  assert.deepEqual(MAP_GROUPS.map(group => group.id), ['roads', 'terrain', 'satellite', 'hybrid', 'dark']);
  const providerOrder = ['Google', 'Yandex', 'OpenStreetMap', 'Esri', 'Azure', 'Thunderforest', 'OpenFreeMap', 'OpenTopoMap', 'VersaTiles'];
  for (const group of MAP_GROUPS) {
    for (const key of group.maps) assert.equal(MAPS[key].group, group.id);
    const providers = group.maps.map(key => MAPS[key].provider).filter((name, i, all) => name !== all[i - 1]);
    assert.equal(new Set(providers).size, providers.length, `${group.id}: provider variants stay adjacent`);
    assert.deepEqual(providers, [...providers].sort((a, b) => providerOrder.indexOf(a) - providerOrder.indexOf(b)), group.id);
  }
  assert.ok(MAP_GROUPS.find(group => group.id === 'terrain').maps.includes('google-terrain-dark'));
  assert.deepEqual(MAP_GROUPS.find(group => group.id === 'satellite').maps, ['google-satellite', 'yandex-satellite', 'satellite', 'azure-satellite']);
  assert.deepEqual(MAP_GROUPS.find(group => group.id === 'hybrid').maps, ['google-hybrid', 'yandex-hybrid', 'azure-hybrid']);
  assert.equal(MAP_ORDER.length, Object.keys(MAPS).length); assert.equal(new Set(MAP_ORDER).size, MAP_ORDER.length);
  assert.equal(MAPS.satellite.name, 'Esri satellite');
  for (const key of MAP_ORDER) assert.ok(MAPS[key].provider);
});

test('Esri styles use authenticated resources directly and retain provider and data credits', async () => {
  for (const type of ['streets', 'streets-night', 'outdoor', 'topographic', 'terrain', 'hillshade-light', 'hillshade-dark', 'light-gray', 'dark-gray', 'navigation', 'navigation-night']) {
    const provider = createEsriProvider('test-key', type, async url => {
      const request = new URL(url);
      assert.ok(request.pathname.endsWith(`/arcgis/${type.replace(/^hillshade-/, 'hillshade/')}`));
      assert.equal(request.searchParams.get('token'), 'test-key');
      assert.equal(request.searchParams.get('echoToken'), 'true');
      const hillshade = type.startsWith('hillshade-');
      assert.equal(request.searchParams.get('language'), hillshade ? null : 'en');
      return ok({version: 8, sources: {esri: {type: hillshade ? 'raster' : 'vector', url: 'https://example.com/unauthenticated', tiles: ['https://example.com/{z}/{x}/{y}?token=test-key'], attribution: 'Esri, © OpenStreetMap contributors', copyrightText: 'redundant'}}, layers: [{id: 'land', type: hillshade ? 'raster' : 'fill', source: 'esri'}]});
    });
    const style = await provider.style();
    assert.equal(provider.native, undefined);
    assert.equal(style.sources.esri.url, undefined);
    assert.equal(style.sources.esri.copyrightText, undefined);
    assert.match(style.sources.esri.tiles[0], /token=test-key$/);
    assert.match(style.sources.esri.attribution, /Powered by Esri/);
    assert.match(style.sources.esri.attribution, /© OpenStreetMap contributors/);
  }
});

test('Esri rejects service errors without exposing the browser key', async () => {
  assert.throws(() => createEsriProvider('test-key', 'missing'), /Unknown Esri/);
  for (const response of [{ok: false, status: 403}, ok({error: {code: 498, message: 'secret-test-key'}})]) {
    const provider = createEsriProvider('secret-test-key', 'streets', async () => response);
    await assert.rejects(provider.style(), error => /Esri/.test(error.message) && !error.message.includes('secret-test-key'));
  }
});

test('configured Thunderforest styles use one raster source, encoded keys, attribution and the appropriate view', () => {
  const styles = {cycle: 'terrain', outdoors: 'terrain', landscape: 'terrain', transport: 'roads', atlas: 'roads', 'atlas-canvas': 'roads', 'mobile-atlas': 'roads', neighbourhood: 'roads', pioneer: 'roads', 'transport-dark': 'dark'};
  for (const [type, view] of Object.entries(styles)) {
    const provider = createThunderforestProvider('test key&value', type), {style} = provider;
    assert.equal(provider.native, undefined);
    assert.equal(Object.keys(style.sources).length, 1);
    const source = style.sources.basemap;
    assert.equal(source.type, 'raster'); assert.equal(source.tileSize, 256); assert.equal(source.maxzoom, 22);
    assert.equal(source.tiles[0], `https://api.thunderforest.com/${type}/{z}/{x}/{y}.png?apikey=test%20key%26value`);
    assert.match(source.attribution, /Thunderforest/); assert.match(source.attribution, /© OpenStreetMap contributors/);
    if (MAPS[`thunderforest-${type}`]) assert.ok(MAP_GROUPS.find(group => group.id === view).maps.includes(`thunderforest-${type}`), type);
  }
  assert.throws(() => createThunderforestProvider('test-key', 'missing'), /Unknown Thunderforest/);
  assert.equal(MAPS.opentopomap.style.sources.basemap.maxzoom, 17);
});

test('every standalone VersaTiles preset resolves its own sources, assets, attribution and projection', async () => {
  const providers = Object.entries(MAPS).filter(([, map]) => map.provider === 'VersaTiles' && typeof map.style === 'string');
  const files = (await readdir(new URL('../data/', import.meta.url))).filter(file => /^versatiles-.*\.json$/.test(file));
  assert.equal(providers.length, 3);
  assert.equal(files.length, providers.length);
  assert.deepEqual(new Set(files), new Set(providers.map(([, map]) => new URL(map.style).pathname.split('/').at(-1))));
  for (const [key, {style: url, native}] of providers) {
    const style = JSON.parse(await readFile(new URL(url), 'utf8'));
    assert.equal(native, undefined);
    assert.equal(style.version, 8, key);
    assert.equal(style.name, key);
    assert.equal(style.metadata['versatiles:options'].theme, key.replace('versatiles-', ''));
    assert.equal(style.projection.type, 'mercator', key);
    assert.equal(style.sky, undefined, key);
    assert.equal(new Set(style.layers.map(layer => layer.id)).size, style.layers.length, key);
    assert.match(style.glyphs, /^https:\/\//);
    for (const sprite of style.sprite) assert.match(sprite.url, /^https:\/\//);
    for (const source of Object.values(style.sources)) {
      assert.ok(source.attribution, key);
      assert.equal(source.url, undefined, 'TileJSON references must be inlined, including their attribution');
      for (const tile of source.tiles) assert.match(tile, /^https:\/\//);
    }
    for (const layer of style.layers) if (layer.source) assert.ok(style.sources[layer.source], `${key}: ${layer.source}`);
  }
});

test('mode switches restore independent paint settings and sliders only update the active layer', () => {
  const makeMap = () => ({properties: new Map(), calls: [], getLayer: () => true,
    setLayoutProperty(id, key, value) { this.properties.set(`${id}:${key}`, value); },
    setPaintProperty(id, key, value) { this.calls.push(id); this.properties.set(`${id}:${key}`, value); },
  });
  const map = makeMap();
  for (const [mode, layer] of [['heat', 'history-heat'], ['hex', 'history-hex'], ['points', 'history-dots'], ['route', 'history-route'], ['places', 'history-places'], ['frequent', 'history-frequent']]) {
    const state = {mode, palette: 'ember', radius: 24, intensity: 1, lineWidth: 1.5, opacity: .85};
    paintHistory(map, state, 'mode');
    for (const [key, value] of [['opacity', .65], ['radius', 38], ['intensity', 1.7], ['lineWidth', 4.5], ['palette', 'ocean'], ['metric', 'days']]) {
      state[key] = value; map.calls.length = 0;
      paintHistory(map, state, key);
      assert.ok(map.calls.every(id => id === layer), `${mode}: ${key} must leave hidden layers alone`);
      if (key === 'opacity') assert.equal(map.calls.length, 1);
      if (key === 'metric') assert.equal(map.calls.length, 0);
      const complete = makeMap(); paintHistory(complete, state);
      for (const [name, value] of complete.properties) assert.deepEqual(map.properties.get(name), value, `${mode}: ${key}: ${name}`);
    }
  }
  assert.doesNotThrow(() => paintHistory(undefined, {mode: 'heat'}, 'opacity'));
  assert.doesNotThrow(() => paintHistory({getLayer: () => false}, {mode: 'heat'}));
});

// Each temporal layer must produce the same scale when selected independently.
const paintTemporal = (map, state, changed) => {
  for (const mode of ['points', 'route']) paintHistory(map, {...state, mode}, changed);
};

test('Points and Journeys share the palette across the full date window, independently of the viewport', () => {
  const properties = new Map(), map = {getLayer: () => true, setLayoutProperty() {}, setPaintProperty(id, key, value) { properties.set(`${id}:${key}`, value); }};
  const start = Date.UTC(2024, 0, 1), end = Date.UTC(2024, 0, 2) - 1;
  const state = {mode: 'points', palette: 'ember', start, end};
  paintTemporal(map, state, 'time');
  const dots = properties.get('history-dots:circle-color'), route = properties.get('history-route:line-color');
  assert.deepEqual(dots, route);
  assert.deepEqual(dots[2], ['max', 0, ['min', 1, ['/', ['-', ['get', 'time'], start], end - start]]]);
  assert.equal(dots[3], 0); assert.equal(dots.at(-2), 1);
  state.viewport = [0, 0, 1, 1]; paintTemporal(map, state, 'time');
  assert.deepEqual(properties.get('history-route:line-color'), route);
  state.end += 86400000; paintTemporal(map, state, 'time');
  assert.notDeepEqual(properties.get('history-route:line-color'), route);
  assert.equal(properties.size, 2); // No geometry or density paint work on a time-scale change.
  state.end = state.start; paintTemporal(map, state, 'time');
  assert.deepEqual(properties.get('history-dots:circle-color')[2], ['max', 0, ['min', 1, ['/', ['-', ['get', 'time'], start], 1]]]);
});

test('speed colours use fixed km/h stops and an explicit unknown colour, independently of dates and camera', () => {
  const paints = new Map(), map = {getLayer: () => true, setPaintProperty(id, key, value) { paints.set(`${id}:${key}`, value); }};
  const state = {mode: 'points', palette: 'ember', colorBy: 'speed', start: 0, end: 60000};
  paintTemporal(map, state, 'colorBy');
  const color = paints.get('history-dots:circle-color');
  assert.deepEqual(color, paints.get('history-route:line-color'));
  assert.deepEqual(color.slice(0, 3), ['case', ['==', ['get', 'speed'], null], '#8b929a']);
  assert.deepEqual(color[3].filter((_, i) => i >= 3 && i % 2 === 1), [0, 5, 20, 50, 130, 1000]);
  state.start = 50000; state.end = 900000; state.viewport = [0, 0, 1, 1];
  paintTemporal(map, state, 'time');
  assert.deepEqual(paints.get('history-route:line-color'), color);
  assert.equal(paints.size, 2);
});

test('altitude colours preserve zero, negative and constant heights while marking missing values', () => {
  const paints = new Map(), map = {getLayer: () => true, setPaintProperty(id, key, value) { paints.set(`${id}:${key}`, value); }};
  const state = {mode: 'points', palette: 'ember', colorBy: 'altitude', altitudeRange: [-20, 80]};
  paintTemporal(map, state, 'altitude');
  const color = paints.get('history-dots:circle-color');
  assert.deepEqual(color.slice(0, 3), ['case', ['==', ['get', 'altitude'], null], '#8b929a']);
  assert.deepEqual(color, paints.get('history-route:line-color'));
  assert.deepEqual(color[3][2], ['max', 0, ['min', 1, ['/', ['-', ['coalesce', ['get', 'altitude'], -20], -20], 100]]]);
  state.altitudeRange = [0, 0]; paintTemporal(map, state, 'altitude');
  assert.equal(paints.get('history-dots:circle-color')[3][2], .5);
});
