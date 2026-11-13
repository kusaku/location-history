import {MAP_CONFIG} from './map-config.mjs?v=6';
import {SPEED_STOPS, SPEED_UNKNOWN} from './data.mjs?v=46';

// Keep every provider's attribution with its documented endpoint.
const osm = '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>';
const osmTiles = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const raster = (tiles, attribution, maxzoom = 19, tileSize = 256) => ({
  version: 8,
  sources: {basemap: {type: 'raster', tiles: [tiles], tileSize, maxzoom, attribution}},
  layers: [{id: 'background', type: 'background', paint: {'background-color': '#dce3e5'}}, {id: 'basemap', type: 'raster', source: 'basemap'}],
});
async function attributedRaster(map, tiles, attribution, maxzoom, tileSize) {
  // Google attribution also refreshes its tile session, so fetch it first.
  const credit = await attribution(map), style = raster(tiles()[0], '', maxzoom, tileSize);
  style.metadata = {providerAttribution: credit};
  return style;
}
export const MAPS = {
  satellite: {name: 'Esri satellite', provider: 'Esri', group: 'satellite', style: raster('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', '<a href="https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9">Esri World Imagery</a> · Esri, Vantor, Earthstar Geographics, GIS User Community', 19)},
  osm: {name: 'OpenStreetMap', provider: 'OpenStreetMap', group: 'roads', style: raster(osmTiles, osm)},
  opentopomap: {name: 'OpenTopoMap', provider: 'OpenTopoMap', group: 'terrain', style: raster('https://a.tile.opentopomap.org/{z}/{x}/{y}.png', `${osm} · SRTM · <a href="https://opentopomap.org/about">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA</a>)`, 17)},
};
for (const [key, name, group, type] of [
  ['dark', 'Midnight', 'dark', 'dark'], ['fiord', 'Fiord', 'dark', 'fiord'],
  ['streets', 'Streets', 'roads', 'liberty'], ['bright', 'Bright', 'roads', 'bright'], ['light', 'Paper', 'roads', 'positron'],
]) MAPS[key] = {name, provider: 'OpenFreeMap', group, detail: name, style: `https://tiles.openfreemap.org/styles/${type}`};
for (const [type, detail, group] of [['toner', 'Toner', 'roads'], ['colorful-dark', 'Colorful Dark', 'dark'], ['gray-dark', 'Gray Dark', 'dark']]) {
  MAPS[`versatiles-${type}`] = {name: `VersaTiles ${detail}`, provider: 'VersaTiles', group, detail, style: new URL(`../data/versatiles-${type}.json?v=1`, import.meta.url).href};
}

const THUNDERFOREST_STYLES = {
  transport: ['Transport', 'roads'], atlas: ['Atlas', 'roads'], 'atlas-canvas': ['Atlas Canvas', 'roads'],
  'mobile-atlas': ['Mobile Atlas', 'roads'], neighbourhood: ['Neighbourhood', 'roads'], pioneer: ['Pioneer', 'roads'],
  cycle: ['OpenCycleMap', 'terrain'], outdoors: ['Outdoors', 'terrain'], landscape: ['Landscape', 'terrain'],
  'transport-dark': ['Transport dark', 'dark'],
};
export function createThunderforestProvider(apiKey, type = 'cycle') {
  if (!THUNDERFOREST_STYLES[type]) throw new Error('Unknown Thunderforest map style.');
  const [detail, group] = THUNDERFOREST_STYLES[type];
  return {name: `Thunderforest ${detail}`, provider: 'Thunderforest', detail, group,
    style: raster(`https://api.thunderforest.com/${type}/{z}/{x}/{y}.png?apikey=${encodeURIComponent(apiKey)}`, `<a href="https://www.thunderforest.com/">Maps © Thunderforest</a> · ${osm}`, 22)};
}
if (MAP_CONFIG.thunderforestApiKey) for (const type of Object.keys(THUNDERFOREST_STYLES)) MAPS[`thunderforest-${type}`] = createThunderforestProvider(MAP_CONFIG.thunderforestApiKey, type);

const escapeHTML = text => String(text).replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
export function raiseBasemapLabels(map) {
  // Some vector styles put water labels before roads and buildings. Move all
  // labels above the geometry before using the first label as the overlay anchor.
  const labels = map.getStyle().layers.filter(layer => layer.type === 'symbol' || layer.id === 'basemap-labels');
  for (const {id} of labels) map.moveLayer(id);
  return labels[0]?.id;
}

export function googleViewport(bounds, zoom) {
  const wrap = longitude => Math.max(-179.999999, Math.min(179.999999, ((longitude + 180) % 360 + 360) % 360 - 180));
  const west = bounds.getWest(), east = bounds.getEast();
  return {
    west: east - west >= 360 ? -179.999999 : wrap(west),
    east: east - west >= 360 ? 179.999999 : wrap(east),
    north: Math.min(89.999999, bounds.getNorth()),
    south: Math.max(-89.999999, bounds.getSouth()),
    // MapLibre uses a 512px world at zoom 0 and rounds raster tile zooms.
    // This source serves 256px tiles, so its tile level is one higher.
    zoom: Math.max(0, Math.min(22, Math.round(zoom + 1))),
  };
}

export function createGoogleProvider(apiKey, mapType = 'roadmap', fetcher = globalThis.fetch) {
  let session, pending;
  async function request(path, params = {}, options = {}) {
    const query = new URLSearchParams({...params, key: apiKey});
    const response = await fetcher(`https://tile.googleapis.com/${path}?${query}`, {signal: AbortSignal.timeout(15000), ...options});
    // Provider errors can echo the request URL. Never surface its credential.
    if (!response.ok) throw new Error(`Google Maps HTTP ${response.status}. Check API activation, billing, and website restrictions.`);
    return response.json();
  }
  async function getSession() {
    if (session && Number(session.expiry) * 1000 > Date.now() + 60000) return session;
    if (!pending) pending = request('v1/createSession', {}, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mapType, language: 'en-US', region: 'DE', ...(mapType === 'terrain' ? {layerTypes: ['layerRoadmap']} : {})}),
    }).then(data => {
      if (typeof data.session !== 'string' || !data.session || !(Number(data.expiry) * 1000 > Date.now() + 60000) || data.tileWidth !== 256 || data.tileHeight !== 256) throw new Error('Google Maps returned an invalid tile session.');
      session = data;
      return data;
    }).finally(() => { pending = null; });
    return pending;
  }
  const tiles = () => [`https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(session.session)}&key=${encodeURIComponent(apiKey)}`];
  async function attribution(map) {
    const current = await getSession();
    const viewport = googleViewport(map.getBounds(), map.getZoom());
    const data = await request('tile/v1/viewport', {session: current.session, ...viewport});
    if (!data.copyright) throw new Error('Google Maps did not return the required data attribution.');
    return `<span class="google-maps-brand" translate="no">Google Maps</span> ${escapeHTML(data.copyright)}`;
  }
  return {
    name: mapType === 'terrain' ? 'Google terrain' : 'Google Maps', detail: `${mapType === 'terrain' ? 'Terrain' : 'Roadmap'} light`, provider: 'Google', group: mapType === 'terrain' ? 'terrain' : 'roads',
    attribution, tiles, style: map => attributedRaster(map, tiles, attribution, 22),
  };
}

if (MAP_CONFIG.googleMapsApiKey) {
  MAPS.google = createGoogleProvider(MAP_CONFIG.googleMapsApiKey);
  MAPS['google-terrain'] = createGoogleProvider(MAP_CONFIG.googleMapsApiKey, 'terrain');
}

const YANDEX_STYLES = {future_map: 'Modern roads', map: 'Original roads', driving: 'Driving', transit: 'Transit', admin: 'Administrative'};
export function createYandexProvider(apiKey, type = 'future_map') {
  if (!YANDEX_STYLES[type]) throw new Error('Unknown Yandex Maps style.');
  // The default Yandex projection is elliptical Mercator; explicitly request
  // Web Mercator so the tiles align with every history overlay.
  const tiles = () => [`yandex-tiles://tiles.api-maps.yandex.ru/v1/tiles/?apikey=${encodeURIComponent(apiKey)}&lang=en_US&l=map&projection=web_mercator&maptype=${type}&z={z}&x={x}&y={y}`];
  const attribution = async map => {
    const center = map.getCenter();
    const url = `https://yandex.com/maps/?ll=${encodeURIComponent(`${center.lng},${center.lat}`)}&z=${Math.max(0, Math.min(20, map.getZoom() + 1)).toFixed(2)}`;
    return `© Yandex · <a href="https://yandex.ru/legal/maps_termsofuse/">Terms of use</a> · <a href="${url}" target="_blank" rel="noopener">Open in Maps ↗</a>`;
  };
  return {name: `Yandex ${YANDEX_STYLES[type]}`, detail: YANDEX_STYLES[type], provider: 'Yandex', group: 'roads', tiles, attribution,
    style: map => attributedRaster(map, tiles, attribution, 20)};
}
if (MAP_CONFIG.yandexTilesApiKey) for (const type of Object.keys(YANDEX_STYLES)) {
  MAPS[type === 'future_map' ? 'yandex' : `yandex-${type}`] = createYandexProvider(MAP_CONFIG.yandexTilesApiKey, type);
}

const nativeProvider = (sdk, apiKey, mapType, name, group, colorScheme = 'LIGHT') => ({
  name, group, provider: sdk === 'google' ? 'Google' : 'Yandex',
  native: {sdk, apiKey, mapType, colorScheme}, style: {version: 8, sources: {}, layers: []},
});
if (MAP_CONFIG.googleMapsJavaScriptApiKey) {
  MAPS['google-satellite'] = nativeProvider('google', MAP_CONFIG.googleMapsJavaScriptApiKey, 'satellite', 'Google satellite', 'satellite');
  MAPS['google-hybrid'] = nativeProvider('google', MAP_CONFIG.googleMapsJavaScriptApiKey, 'hybrid', 'Google hybrid', 'hybrid');
  for (const mapType of ['roadmap', 'terrain']) {
    const detail = `${mapType === 'roadmap' ? 'Roadmap' : 'Terrain'} dark`;
    MAPS[`google-${mapType}-dark`] = {...nativeProvider('google', MAP_CONFIG.googleMapsJavaScriptApiKey, mapType, `Google ${detail}`, mapType === 'terrain' ? 'terrain' : 'dark', 'DARK'), detail};
  }
}
if (MAP_CONFIG.yandexJavaScriptApiKey) {
  MAPS['yandex-satellite'] = nativeProvider('yandex', MAP_CONFIG.yandexJavaScriptApiKey, 'yandex#satellite', 'Yandex satellite', 'satellite');
  MAPS['yandex-hybrid'] = nativeProvider('yandex', MAP_CONFIG.yandexJavaScriptApiKey, 'yandex#hybrid', 'Yandex hybrid', 'hybrid');
}

const AZURE_STYLES = {
  road: {name: 'Azure Maps', group: 'roads', tileset: 'microsoft.base.road', maxzoom: 22},
  dark: {name: 'Azure dark', group: 'dark', tileset: 'microsoft.base.darkgrey', maxzoom: 22},
  satellite: {name: 'Azure satellite', group: 'satellite', tileset: 'microsoft.imagery', minzoom: 1, maxzoom: 19},
  hybrid: {name: 'Azure hybrid', group: 'hybrid', tileset: 'microsoft.imagery', labels: 'microsoft.base.hybrid.road', minzoom: 1, maxzoom: 19},
  relief: {name: 'Azure relief', group: 'terrain', detail: 'Shaded relief', tileset: 'microsoft.terra.main', maxzoom: 6, tileSize: 512},
};
export function createAzureProvider(apiKey, type = 'road', fetcher = globalThis.fetch) {
  const spec = AZURE_STYLES[type];
  if (!spec) throw new Error('Unknown Azure Maps style.');
  const query = tileset => `api-version=2024-04-01&tilesetId=${tileset}&subscription-key=${encodeURIComponent(apiKey)}`;
  const tileSize = spec.tileSize ?? 256;
  const tile = tileset => `https://atlas.microsoft.com/map/tile?${query(tileset)}&tileSize=${tileSize}&language=en-US&view=Unified&zoom={z}&x={x}&y={y}`;
  const tiles = () => [tile(spec.tileset)];
  async function attribution(map) {
    const v = googleViewport(map.getBounds(), map.getZoom());
    const south = Math.max(-85.051129, v.south), north = Math.min(85.051129, v.north);
    const boxes = v.west > v.east ? [[v.west, south, 180, north], [-180, south, v.east, north]] : [[v.west, south, v.east, north]];
    const copyrights = new Set();
    for (const tileset of [spec.tileset, spec.labels].filter(Boolean)) for (const box of boxes) {
      const zoom = Math.max(spec.minzoom ?? 0, Math.min(spec.maxzoom, Math.round(map.getZoom() + (tileSize === 256 ? 1 : 0))));
      const response = await fetcher(`https://atlas.microsoft.com/map/attribution?${query(tileset)}&zoom=${zoom}&bounds=${box.join(',')}`, {signal: AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error(`Azure Maps HTTP ${response.status}. Check account activation and browser access.`);
      const data = await response.json();
      if (!Array.isArray(data.copyrights) || !data.copyrights.every(text => typeof text === 'string' && text.trim())) throw new Error('Azure Maps did not return the required data attribution.');
      // Keep readable credit text without inserting remote markup or URLs.
      for (const text of data.copyrights) {
        const credit = text.replace(/<[^>]*>/g, '').replace(/&copy;/g, '©').replace(/&amp;/g, '&').trim();
        if (!credit) throw new Error('Azure Maps returned unreadable data attribution.');
        copyrights.add(escapeHTML(credit));
      }
    }
    // Relief can return an empty list; still show the Microsoft provider credit.
    return [`<a href="https://www.microsoft.com/maps/product/terms.html">©${new Date().getUTCFullYear()} Microsoft Azure Maps</a>`, ...copyrights].join(' · ');
  }
  return {name: spec.name, group: spec.group, detail: spec.detail, provider: 'Azure', tiles, attribution,
    async style(map) {
      const style = await attributedRaster(map, tiles, attribution, spec.maxzoom, tileSize);
      style.sources.basemap.minzoom = spec.minzoom ?? 0;
      if (spec.labels) {
        style.sources.labels = {type: 'raster', tiles: [tile(spec.labels)], tileSize: 256, maxzoom: 22};
        style.layers.push({id: 'basemap-labels', type: 'raster', source: 'labels'});
      }
      return style;
    },
  };
}
if (MAP_CONFIG.azureMapsSubscriptionKey) for (const type of Object.keys(AZURE_STYLES)) {
  MAPS[type === 'road' ? 'azure' : `azure-${type}`] = createAzureProvider(MAP_CONFIG.azureMapsSubscriptionKey, type);
}

const ESRI_STYLES = {
  streets: ['Streets', 'roads'], navigation: ['Navigation', 'roads'], 'light-gray': ['Light gray', 'roads'],
  topographic: ['Topographic', 'terrain'], outdoor: ['Outdoor', 'terrain'], terrain: ['Terrain', 'terrain'],
  'hillshade-light': ['Hillshade light', 'terrain'], 'hillshade-dark': ['Hillshade dark', 'terrain'],
  'streets-night': ['Streets night', 'dark'], 'navigation-night': ['Navigation night', 'dark'], 'dark-gray': ['Dark gray', 'dark'],
};
export function createEsriProvider(apiKey, type, fetcher = globalThis.fetch) {
  if (!ESRI_STYLES[type]) throw new Error('Unknown Esri basemap style.');
  const [detail, group] = ESRI_STYLES[type];
  return {name: `Esri ${detail}`, provider: 'Esri', detail, group,
    async style() {
      // echoToken authenticates tiles and glyphs without a request interceptor.
      const hillshade = type.startsWith('hillshade-');
      const path = hillshade ? type.replace('hillshade-', 'hillshade/') : type;
      const query = new URLSearchParams({token: apiKey, echoToken: 'true'});
      if (!hillshade) query.set('language', 'en');
      const response = await fetcher(`https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/arcgis/${path}?${query}`, {signal: AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error(`Esri Maps HTTP ${response.status}. Check the basemap key, expiry and website restrictions.`);
      const style = await response.json();
      const sources = Object.values(style.sources ?? {});
      if (style.version !== 8 || !style.layers?.length || !sources.length) throw new Error('Esri did not return a valid basemap style. Check the key or free-tier allowance.');
      for (const source of sources) {
        // The service supplies authenticated tiles alongside an unauthenticated
        // TileJSON URL. Use the supplied tiles, including their data credits.
        if (source.tiles?.length) delete source.url;
        delete source.copyrightText;
      }
      const first = sources[0];
      first.attribution = `<a href="https://www.esri.com/">Powered by Esri</a>${first.attribution ? ` · ${first.attribution}` : ''}`;
      return style;
    },
  };
}
if (MAP_CONFIG.esriApiKey) for (const type of Object.keys(ESRI_STYLES)) MAPS[`esri-${type}`] = createEsriProvider(MAP_CONFIG.esriApiKey, type);

// Each style owns its tab; insertion order keeps a provider's main styles first.
const providers = ['Google', 'Yandex', 'OpenStreetMap', 'Esri', 'Azure', 'Thunderforest', 'OpenFreeMap', 'OpenTopoMap', 'VersaTiles'];
const choices = Object.keys(MAPS).sort((a, b) => providers.indexOf(MAPS[a].provider) - providers.indexOf(MAPS[b].provider));
export const MAP_GROUPS = [
  ['roads', 'Roads'], ['terrain', 'Terrain'], ['satellite', 'Satellite'], ['hybrid', 'Hybrid · satellite with labels'], ['dark', 'Dark'],
].map(([id, name]) => ({id, name, maps: choices.filter(key => MAPS[key].group === id)})).filter(group => group.maps.length);
export const MAP_ORDER = MAP_GROUPS.flatMap(group => group.maps);

// Spread requests below the free Tiles API's 30 requests/second allowance.
// A project-wide limit still applies when several visitors use the same key.
export function createYandexTileLoader(fetcher = globalThis.fetch) {
  let queue = Promise.resolve(), lastStart = 0;
  return async (params, controller) => {
    const signal = controller.signal;
    const turn = queue.then(async () => {
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 40 - (Date.now() - lastStart))));
      signal.throwIfAborted();
      lastStart = Date.now();
    });
    queue = turn.catch(() => {});
    await turn;
    const url = params.url.replace(/^yandex-tiles:/, 'https:');
    const response = await fetcher(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])});
    if (!response.ok) throw new Error(`Yandex Maps HTTP ${response.status}. Check key activation or the request limit.`);
    return {data: await response.arrayBuffer(), cacheControl: response.headers.get('Cache-Control'), expires: response.headers.get('Expires')};
  };
}
export const PALETTES = {
  ember: {name: 'Ember', colors: ['#35266f', '#7546be', '#c65ea3', '#f18a76', '#ffc37e', '#fff1b0']},
  ocean: {name: 'Ocean', colors: ['#182a74', '#1761ab', '#1aa6b2', '#47d7bb', '#a3f1b5', '#f0ffce']},
  spectral: {name: 'Spectrum', colors: ['#4155b4', '#21a6cc', '#75d2a5', '#f6e683', '#f89b54', '#d94448']},
  viridis: {name: 'Viridis', colors: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725']},
  lava: {name: 'Lava', colors: ['#3b0f0f', '#8c1d18', '#d4421c', '#f58a1f', '#ffcf4a', '#fff6c9']},
};

// A single selected measurement, computed on demand rather than for every fix.
export function accuracyCircle([lon, lat], metres) {
  if (!Number.isFinite(metres) || metres <= 0) return {type: 'FeatureCollection', features: []};
  const rad = Math.PI / 180, angle = Math.min(metres, 10_000_000) / 6_371_000;
  const sin = Math.sin(lat * rad), cos = Math.cos(lat * rad), coordinates = [];
  for (let i = 0; i < 64; i++) {
    const bearing = i / 64 * 2 * Math.PI;
    const y = Math.asin(Math.max(-1, Math.min(1, sin * Math.cos(angle) + cos * Math.sin(angle) * Math.cos(bearing))));
    const x = lon * rad + Math.atan2(Math.sin(bearing) * Math.sin(angle) * cos, Math.cos(angle) - sin * Math.sin(y));
    coordinates.push([x / rad, y / rad]);
  }
  coordinates.push(coordinates[0]);
  return {type: 'FeatureCollection', features: [{type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [coordinates]}}]};
}

function colourExpression(palette, input, transparent = false) {
  const colors = PALETTES[palette].colors;
  const stops = transparent ? [0, 'rgba(0,0,0,0)', .08, colors[0]] : [0, colors[0]];
  for (let i = 1; i < colors.length; i++) stops.push(i / (colors.length - 1), colors[i]);
  return ['interpolate', ['linear'], input, ...stops];
}

// Reserve the open settings column and edge overlays. Place history floats in
// one corner and must not shrink the entire usable map.
export function fitHistoryBounds(map, bounds, {heading, sidebar, timeline, controls, margin = 12}, reducedMotion = false) {
  if (!bounds) return;
  const frame = map.getContainer().getBoundingClientRect();
  if (!frame.width || !frame.height) return;
  const top = heading.getBoundingClientRect(), bottom = timeline.getBoundingClientRect(), right = controls.getBoundingClientRect();
  const padding = {
    top: sidebar ? Math.max(24, margin) : Math.min(Math.max(24, top.bottom - frame.top + margin), frame.height * .25),
    bottom: Math.min(Math.max(24, frame.bottom - bottom.top + margin), frame.height * .5),
    left: Math.min(Math.max(24, top.left - frame.left + margin), frame.width * .25),
    right: Math.min(Math.max(24, frame.right - right.left + margin), frame.width * .25),
  };
  if (sidebar) padding.left = Math.max(padding.left, sidebar.getBoundingClientRect().right - frame.left + margin);
  map.fitBounds(bounds, {padding, maxZoom: map.getMaxZoom(), bearing: 0, pitch: 0, roll: 0, linear: true, duration: reducedMotion ? 0 : 500});
}

const HISTORY_LAYERS = {
  heat: ['history-heat', 'heatmap'], hex: ['history-hex', 'fill'], points: ['history-dots', 'circle'],
  route: ['history-route', 'line'], places: ['history-places', 'circle'], frequent: ['history-frequent', 'line'],
};

// Repaint only the active layer. Styles and mode switches restore all its settings.
export function paintHistory(map, state, changed) {
  const [id, type] = HISTORY_LAYERS[state.mode];
  if (!map?.getLayer(id)) return;
  const all = changed === undefined || changed === 'mode', colour = all || changed === 'palette', strength = all || changed === 'intensity';
  const temporal = state.mode === 'points' || state.mode === 'route';
  const paint = (property, value) => map.setPaintProperty(id, `${type}-${property}`, value);
  if (all) for (const [layer] of Object.values(HISTORY_LAYERS)) map.setLayoutProperty(layer, 'visibility', layer === id ? 'visible' : 'none');
  if (colour || temporal && ['time', 'colorBy', 'altitude'].includes(changed) || strength && state.mode === 'hex') {
    let color;
    if (temporal && state.colorBy === 'speed') color = ['case', ['==', ['get', 'speed'], null], SPEED_UNKNOWN,
      ['interpolate', ['linear'], ['coalesce', ['get', 'speed'], 0], ...SPEED_STOPS.flatMap((stop, i) => [stop, PALETTES[state.palette].colors[i]])]];
    else if (temporal && state.colorBy === 'altitude') {
      const [low, high] = state.altitudeRange ?? [0, 1];
      const height = low === high ? .5 : ['max', 0, ['min', 1, ['/', ['-', ['coalesce', ['get', 'altitude'], low], low], high - low]]];
      color = ['case', ['==', ['get', 'altitude'], null], SPEED_UNKNOWN, colourExpression(state.palette, height)];
    } else {
      let input = state.mode === 'heat' ? ['heatmap-density'] : ['get', 'weight'];
      if (state.mode === 'hex') input = ['min', 1, ['*', input, state.intensity]];
      if (temporal) input = ['max', 0, ['min', 1, ['/', ['-', ['get', 'time'], state.start ?? 0], Math.max(1, (state.end ?? 0) - (state.start ?? 0))]]];
      color = colourExpression(state.palette, input, state.mode === 'heat');
    }
    paint('color', color);
  }
  if (strength && state.mode === 'heat') paint('intensity', state.intensity);
  if (all || changed === 'opacity' || strength && state.mode === 'points') paint('opacity', state.mode === 'points' ? Math.min(1, state.opacity * state.intensity) : state.opacity);
  if (all || changed === 'lineWidth') {
    if (state.mode === 'route') paint('width', state.lineWidth ?? 1.5);
    if (state.mode === 'frequent') paint('width', ['*', state.lineWidth ?? 6, ['+', .25, ['*', .75, ['sqrt', ['get', 'weight']]]]]);
  }
  if (all || changed === 'radius') {
    if (state.mode === 'heat') paint('radius', ['interpolate', ['linear'], ['zoom'], 0, state.radius * .7, 14, state.radius, 20, state.radius * 1.3]);
    if (state.mode === 'points') paint('radius', state.radius / 8);
  }
}
