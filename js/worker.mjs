import {preparePoints, createHistoryQuery, MAX_POINTS} from './data.mjs?v=46';
import {readHistory} from './import.mjs?v=45';
let points = [], query = createHistoryQuery(points), geometry = {}, version = 0, jobs = 0;
self.onmessage = async ({data}) => {
  const {id, type} = data;
  let stage, lastProgress = 0;
  // Percentages describe the current stage, never an invented time estimate.
  const progress = (message, completed, total) => {
    const now = Date.now(), percent = total > 0 ? Math.floor(completed / total * 100) : null;
    if (stage === message && completed !== total && now - lastProgress < 200) return;
    stage = message; lastProgress = now;
    self.postMessage({type: 'progress', id, stage, percent, message: percent === null ? `${stage}…` : `${stage} · ${percent}%`});
  };
  if (jobs++ === 0) self.postMessage({type: 'busy', busy: true});
  try {
    if (type === 'import') {
      // Stage all files before replacing the current dataset; a bad file never clears it.
      const staged = [], streams = new Map(); let skipped = 0;
      for (let i = 0; i < data.files.length; i++) {
        const file = data.files[i];
        self.postMessage({type: 'progress', id, message: `Loading file ${i + 1}/${data.files.length}…`});
        let lastRead = 0;
        const parsed = await readHistory(file, batch => {
          if (staged.length + batch.length > MAX_POINTS) throw new Error('The combined import exceeds five million locations. Open fewer files or export a shorter date range.');
          for (const p of batch) staged.push(p);
        }, ({bytes, size}) => {
          if (Date.now() - lastRead < 200) return;
          lastRead = Date.now();
          self.postMessage({type: 'progress', id, message: `Loading ${i + 1}/${data.files.length} · ${Math.min(100, Math.round(bytes / Math.max(1, size) * 100))}% · ${staged.length.toLocaleString('en')} locations`});
        }, {allowEmpty: true, streams}).catch(error => { throw new Error(`${file.name || `File ${i + 1}`}: ${error.message}`); });
        skipped += parsed.skipped;
      }
      self.postMessage({type: 'progress', id, message: `Sorting and merging ${staged.length.toLocaleString('en')} locations…`});
      if (!staged.length) throw new Error('No valid timestamped locations were found in these files.');
      const prepared = preparePoints(staged);
      progress('Indexing locations');
      const nextQuery = createHistoryQuery(prepared.points);
      // Match the same file set without putting file names or device keys in settings.
      const metadata = [data.files.map(file => JSON.stringify([file.name ?? '', file.size, file.lastModified ?? 0])).sort(), prepared.points.length, nextQuery.min, nextQuery.max, nextQuery.devices, nextQuery.sources];
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(metadata)));
      const identity = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      points = prepared.points; query = nextQuery; geometry = {};
      const report = {identity, total: points.length, min: query.min, max: query.max, skipped, duplicates: prepared.duplicates, files: data.files.map(f => f.name), ranges: query.ranges, devices: query.devices, sources: query.sources};
      self.postMessage({type: 'imported', id, report});
    } else if (type === 'query') {
      const names = {heat: 'Building heatmap', hex: 'Building hexagons', points: 'Preparing points', route: 'Preparing journeys', places: 'Finding places', frequent: 'Finding routes'};
      progress(names[data.options?.mode] ?? 'Preparing map');
      const result = query(data.options, progress), versions = {};
      for (const key of ['density', 'dots', 'routes']) {
        if (geometry[key]?.value !== result[key]) geometry[key] = {value: result[key], version: ++version};
        versions[key] = geometry[key].version;
        // Acknowledge what the UI actually displayed, including after a discarded query.
        if (data.known?.[key] === versions[key]) delete result[key];
      }
      self.postMessage({type: 'result', id, result: {...result, versions}});
    } else if (type === 'place') {
      progress('Inspecting place');
      self.postMessage({type: 'place', id, result: query.place(data.area, data.options, progress)});
    } else if (type === 'point') {
      progress('Reading point details');
      self.postMessage({type: 'point', id, result: query.point(data.index, data.options, progress)});
    } else if (type === 'place-hours') {
      progress('Calculating hourly activity');
      const {hours} = query.place(data.area, {...data.options, hourly: true}, progress);
      self.postMessage({type: 'place-hours', id, hours});
    } else if (type === 'clear') {
      points = []; query = createHistoryQuery(points); geometry = {};
      self.postMessage({type: 'cleared', id});
    }
  } catch (error) { self.postMessage({type: 'error', id, operation: type, message: error.message || 'The file could not be read.'}); }
  finally { if (--jobs === 0) self.postMessage({type: 'busy', busy: false}); }
};
