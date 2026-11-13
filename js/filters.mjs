import {DEFAULT_OUTLIER_TOLERANCE} from './data.mjs?v=46';
import {h} from './dom.mjs?v=1';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const changeEvent = () => new Event('change', {bubbles: true});

// ISO text remains editable independently of browser locale. The companion date
// input supplies the native calendar without another calendar implementation.
export function bindDateField(root) {
  const input = root.querySelector('.iso-date'), picker = root.querySelector('.native-date'), button = root.querySelector('button');
  button.hidden = typeof picker.showPicker !== 'function';
  button.onclick = () => {
    for (const key of ['min', 'max', 'value']) picker[key] = input[key];
    picker.showPicker();
  };
  picker.onchange = () => {
    input.value = picker.value;
    input.dispatchEvent(changeEvent());
    input.focus();
  };
  input.onkeydown = event => {
    if (event.key === 'Enter') input.dispatchEvent(changeEvent());
    else if (event.altKey && event.key === 'ArrowDown' && !button.hidden) button.click();
    else return;
    event.preventDefault();
  };
}

// Native range inputs share one painted track: a single thumb fills from the
// left, two thumbs fill between them. Each keeps its keyboard and accessibility
// behaviour; the same small control serves settings, filters and dates.
export function paintRange(root) {
  const inputs = root.querySelectorAll('input'), high = inputs[inputs.length - 1], low = inputs.length > 1 ? inputs[0] : null;
  const percent = input => (input.value - input.min) / (input.max - input.min || 1) * 100;
  root.style.setProperty('--low', `${low ? percent(low) : 0}%`);
  root.style.setProperty('--high', `${percent(high)}%`);
  // Keep the low thumb reachable when both thumbs rest at the right edge.
  if (low) low.style.zIndex = percent(low) > 50 ? 3 : 1;
}
export function bindRange(root) {
  const inputs = [...root.querySelectorAll('input')], [low, high] = inputs;
  // A click on the bare track moves the nearest thumb.
  root.onpointerdown = event => {
    if (event.target !== root || inputs.some(input => input.disabled)) return;
    const rect = root.getBoundingClientRect(), position = clamp((event.clientX - rect.left - 8) / (rect.width - 16), 0, 1);
    const value = Number(low.min) + position * (low.max - low.min);
    const left = Math.abs(low.value - value), right = Math.abs(high.value - value);
    const input = left < right || left === right && value < low.value ? low : high;
    input.value = value;
    input.focus();
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(changeEvent());
  };
  paintRange(root);
}

// Slider positions run 0…1000; a logarithmic scale gives small values more room.
export const rangePosition = (value, min, max, logarithmic = false) => max === min ? 0 : (logarithmic ? Math.log1p(value - min) / Math.log1p(max - min) : (value - min) / (max - min)) * 1000;
export const rangeValue = (position, min, max, logarithmic = false) => min + (logarithmic ? Math.expm1(position / 1000 * Math.log1p(max - min)) : position / 1000 * (max - min));

const RANGES = [
  {id: 'hours', name: 'Hours', unit: 'UTC', keys: ['hourStart', 'hourEnd'], bounds: [0, 24]},
  {id: 'accuracy', name: 'Accuracy', unit: 'm', keys: ['accuracyMin', 'accuracy'], unknown: 'accuracyUnknown', bounds: [0, 1000], logarithmic: true},
  {id: 'speed', name: 'Speed', unit: 'km/h', keys: ['speedMin', 'speedMax'], unknown: 'speedUnknown', bounds: [0, 1000], logarithmic: true},
  {id: 'altitude', name: 'Altitude', unit: 'm', keys: ['altitudeMin', 'altitudeMax'], unknown: 'altitudeUnknown', bounds: [-500, 9000]},
];
const CHOICES = [
  {id: 'devices', name: 'Devices', key: 'device'},
  {id: 'source', name: 'Sources', key: 'source'},
];
const number = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
const precise = new Intl.NumberFormat('en', {maximumSignificantDigits: 3});
const clock = hour => `${String(hour).padStart(2, '0')}:00`;

// Every filter is a chip that opens a popover. `changed` re-queries the map,
// `committed` saves preferences once an interaction settles.
export function createFilters(root, initial, changed, committed) {
  const values = {};
  const apply = reason => { changed(reason); committed(); };

  // The markup passed here is fixed; imported data only enters through textContent.
  function popover(id, label, title, body) {
    const panel = h('div', {id: `filter-${id}-panel`, className: 'filter-popover', popover: 'auto', role: 'group', 'aria-label': label});
    const button = h('button', {id: `filter-${id}`, className: 'chip', popoverTargetElement: panel});
    panel.innerHTML = `<div class="split"><strong>${title}</strong><button class="link" data-reset>Reset</button></div>${body}`;
    const place = () => {
      if (!panel.matches(':popover-open')) return;
      const rect = button.getBoundingClientRect(), {offsetWidth: width, offsetHeight: height} = panel;
      const top = rect.top >= height + 8 ? rect.top - height - 6 : rect.bottom + 6;
      panel.style.left = `${clamp(rect.left, 8, innerWidth - width - 8)}px`;
      panel.style.top = `${clamp(top, 8, innerHeight - height - 8)}px`;
    };
    panel.addEventListener('toggle', place);
    addEventListener('resize', place);
    new ResizeObserver(place).observe(panel);
    return {button, panel, find: selector => panel.querySelector(selector), reset: handler => { panel.querySelector('[data-reset]').onclick = handler; }};
  }

  function rangeFilter(config) {
    const {id, name, unit, keys: [minKey, maxKey], unknown, logarithmic} = config, hours = id === 'hours';
    const lower = name.toLowerCase(), type = hours ? 'type="text" inputmode="numeric"' : 'type="number" step="any"';
    const {button, panel, find, reset} = popover(id, `${name} range`, `${name} · ${unit}`, `
      <div class="filter-values">
        <label>From<input placeholder="Any" aria-label="Minimum ${lower}" ${type}></label>
        <label>To<input placeholder="Any" aria-label="Maximum ${lower}" ${type}></label>
      </div>
      <div class="range">
        <input type="range" min="0" max="${hours ? 24 : 1000}" aria-label="Minimum ${lower} slider">
        <input type="range" min="0" max="${hours ? 24 : 1000}" aria-label="Maximum ${lower} slider">
      </div>
      ${unknown ? '<button class="chip" data-unknown>Include unknown</button>' : ''}`);
    const fields = [...panel.querySelectorAll('.filter-values input')], sliders = [...panel.querySelectorAll('[type=range]')];
    const track = find('.range'), toggle = find('[data-unknown]'), none = hours ? [0, 24] : [null, null];
    button.title = `${name} range`;
    values[minKey] = initial[minKey] ?? none[0];
    values[maxKey] = initial[maxKey] ?? none[1];
    // Accuracy stores "no limit" as 0 for the worker.
    if (id === 'accuracy') { values[minKey] ||= null; values[maxKey] ||= null; }
    if (unknown) values[unknown] = initial[unknown] !== false;

    const bounds = () => [Math.min(config.bounds[0], values[minKey] ?? Infinity), Math.max(config.bounds[1], values[maxKey] ?? -Infinity)];
    const format = value => hours ? clock(value) : value !== 0 && Math.abs(value) < 1 ? precise.format(value) : number.format(value);
    function caption(low, high) {
      if (low === none[0] && high === none[1]) return 'All';
      if (hours) return `${clock(low)}–${clock(high)}`;
      if (low === null) return `${id === 'accuracy' ? '<' : '≤'}${format(high)} ${unit}`;
      if (high === null) return `≥${format(low)} ${unit}`;
      return `${format(low)}–${format(high)} ${unit}`;
    }
    function paint() {
      const [min, max] = bounds(), pair = [values[minKey] ?? min, values[maxKey] ?? max];
      fields.forEach((field, i) => {
        field.value = hours ? clock(pair[i]) : values[config.keys[i]] === null ? '' : Number(pair[i].toPrecision(6));
      });
      sliders.forEach((slider, i) => {
        slider.value = hours ? pair[i] : rangePosition(pair[i], min, max, logarithmic);
        slider.setAttribute('aria-valuetext', `${format(pair[i])} ${unit}`);
      });
      paintRange(track);
      const text = caption(values[minKey], values[maxKey]), known = values[unknown] === false;
      button.textContent = `${name} · ${text}${known ? ' · known' : ''}`;
      button.classList.toggle('active', text !== 'All' || known);
      toggle?.setAttribute('aria-pressed', String(values[unknown]));
    }
    function set(i, value, fromSlider = false) {
      const [min, max] = bounds(), other = values[config.keys[1 - i]] ?? (i ? min : max), gap = hours ? 1 : 0;
      if (hours) value = clamp(Math.round(value), 0, 24);
      if (value !== null) value = i ? Math.max(other + gap, value) : Math.min(other - gap, value);
      // A slider resting on its end means "no limit" rather than that exact value.
      values[config.keys[i]] = !hours && fromSlider && (i ? value >= max : value <= min) ? null : value;
      paint();
      changed();
    }
    function parse(text) {
      if (hours) return /^\d{1,2}(:00)?$/.test(text) && parseInt(text) <= 24 ? parseInt(text) : NaN;
      if (text === '') return null;
      const value = Number(text);
      return id !== 'altitude' && value < 0 || Math.abs(value) > 1e6 ? NaN : value;
    }
    sliders.forEach((slider, i) => {
      slider.oninput = () => set(i, hours ? Number(slider.value) : rangeValue(Number(slider.value), ...bounds(), logarithmic), true);
      slider.onchange = committed;
    });
    fields.forEach((field, i) => {
      field.onchange = () => {
        const value = parse(field.value.trim());
        if (Number.isNaN(value)) { paint(); return; }
        set(i, value);
        committed();
      };
    });
    if (toggle) toggle.onclick = () => { values[unknown] = !values[unknown]; paint(); apply(); };
    reset(() => {
      [values[minKey], values[maxKey]] = none;
      if (unknown) values[unknown] = true;
      paint();
      apply();
    });
    bindRange(track);
    paint();
    return {button, panel, paint, config};
  }

  function qualityFilter() {
    const {button, panel, find, reset} = popover('track', 'Track quality', 'Track quality', `
      <div class="seg" role="group" aria-label="Track quality mode">
        <button data-mode="off">Off</button><button data-mode="outliers">Outliers</button><button data-mode="drift">GPS drift</button>
      </div>
      <label class="slider"><span></span><span class="range"><input type="range" step="1"></span><span class="filter-unit"><input type="number" step="1"> <span></span></span></label>
      <p class="hint"></p><p class="hint" hidden></p>`);
    const modes = [...panel.querySelectorAll('[data-mode]')], label = find('.slider span'), unit = find('.filter-unit span');
    const slider = find('[type=range]'), field = find('[type=number]'), [hint, counter] = panel.querySelectorAll('.hint');
    let excluded = null, classified = 0;
    button.title = 'Remove outliers and distinguish stationary GPS noise from movement';
    values.trackMode = initial.trackMode ?? (initial.excludeOutliers ? 'outliers' : 'off');
    values.excludeOutliers = values.trackMode !== 'off';
    values.outlierTolerance = initial.outlierTolerance ?? DEFAULT_OUTLIER_TOLERANCE;
    values.driftWindow = initial.driftWindow ?? 60;

    function paintCount() {
      counter.hidden = excluded === null;
      counter.textContent = excluded === null ? '' : `${number.format(excluded)} outliers excluded.${values.trackMode === 'drift' ? ` ${number.format(classified)} speeds set to 0 or unknown, before the Speed filter.` : ''}`;
    }
    function paint() {
      const {trackMode} = values, drift = trackMode === 'drift', value = drift ? values.driftWindow : values.outlierTolerance;
      button.textContent = `Track quality · ${trackMode === 'off' ? 'Off' : drift ? `GPS drift · ${value}s` : `+${number.format(value)} km/h`}`;
      button.classList.toggle('active', trackMode !== 'off');
      for (const mode of modes) mode.setAttribute('aria-pressed', String(mode.dataset.mode === trackMode));
      label.textContent = drift ? 'Context window' : 'Allowed speed spike';
      unit.textContent = drift ? 's' : 'km/h';
      hint.textContent = drift
        ? 'Reduces stationary GPS noise and removes short outliers with the default allowance. Stationary speeds become 0; uncertain speeds become unknown.'
        : 'Filters speed spikes relative to nearby movement. Lower values are stricter.';
      for (const input of [slider, field]) {
        Object.assign(input, {min: drift ? 15 : 0, max: drift ? 600 : 200, value, disabled: trackMode === 'off'});
      }
      field.setAttribute('aria-label', label.textContent);
      slider.setAttribute('aria-valuetext', drift ? `${value} seconds` : `${value} km/h above nearby movement`);
      paintRange(slider.parentNode);
      paintCount();
    }
    function set(value) {
      excluded = null;
      if (values.trackMode === 'drift') values.driftWindow = clamp(Math.round(value), 15, 600);
      else values.outlierTolerance = clamp(value, 0, 200);
    }
    function update() {
      excluded = null;
      values.excludeOutliers = values.trackMode !== 'off';
      paint();
      apply('track');
    }
    for (const mode of modes) mode.onclick = () => { values.trackMode = mode.dataset.mode; update(); };
    slider.oninput = () => { set(Number(slider.value)); paint(); };
    slider.onchange = () => apply('track');
    field.onchange = () => {
      if (!field.value.trim() || !Number.isFinite(Number(field.value))) { paint(); return; }
      set(Number(field.value));
      update();
    };
    reset(() => {
      Object.assign(values, {trackMode: 'off', outlierTolerance: DEFAULT_OUTLIER_TOLERANCE, driftWindow: 60});
      update();
    });
    paint();
    return {button, panel, setEffect(count, speeds = 0) {
      count = Number.isInteger(count) && count >= 0 ? count : null;
      if (excluded === count && classified === speeds) return;
      excluded = count; classified = speeds;
      paintCount();
    }};
  }

  function choiceFilter({id, name, key}) {
    const {button, panel, find} = popover(id, name, name, `
      <div class="seg" role="group" aria-label="${name} selection actions">
        <button data-choice-action="all" aria-label="Select all ${name.toLowerCase()}">Select all</button>
        <button data-choice-action="none" aria-label="Select no ${name.toLowerCase()}">None</button>
        <button data-choice-action="invert" aria-label="Invert ${name.toLowerCase()} selection">Invert</button>
      </div>
      <div class="chips" role="group" aria-label="${name} selection"></div>`);
    find('[data-reset]').remove();
    const list = find('.chips');
    let items = [], selected = new Set();
    function paint() {
      const all = selected.size === items.length;
      // A null selection keeps the all-items query fast; [] explicitly means none.
      values[key] = all ? null : items.filter(item => selected.has(item.id)).map(item => item.id);
      button.textContent = `${name} · ${all ? 'All' : !selected.size ? 'None' : selected.size === 1 ? items.find(item => selected.has(item.id)).label : `${selected.size}/${items.length}`}`;
      button.classList.toggle('active', !all);
      items.forEach((item, i) => list.children[i].setAttribute('aria-pressed', String(selected.has(item.id))));
      find('[data-choice-action="all"]').disabled = all;
      find('[data-choice-action="none"]').disabled = !selected.size;
    }
    const update = () => { paint(); apply(); };
    find('[data-choice-action="all"]').onclick = () => { selected = new Set(items.map(item => item.id)); update(); };
    find('[data-choice-action="none"]').onclick = () => { selected.clear(); update(); };
    find('[data-choice-action="invert"]').onclick = () => { selected = new Set(items.filter(item => !selected.has(item.id)).map(item => item.id)); update(); };
    function set(next = [], wanted = null) {
      if (panel.matches(':popover-open')) panel.hidePopover();
      items = next;
      selected = new Set(items.filter(item => wanted === null || wanted.includes(item.id)).map(item => item.id));
      button.hidden = items.length < 2;
      list.replaceChildren(...items.map(item => h('button', {
        className: 'chip', textContent: item.label, onclick: () => { if (selected.has(item.id)) selected.delete(item.id); else selected.add(item.id); update(); },
        title: item.count === undefined ? '' : `${number.format(item.count)} recorded locations`,
      })));
      paint();
    }
    set();
    return {button, panel, set};
  }

  const [hours, accuracy, speed, altitude] = RANGES.map(config => rangeFilter({...config}));
  const quality = qualityFilter(), [devices, source] = CHOICES.map(choiceFilter);
  const ranges = [hours, accuracy, speed, altitude];
  for (const {button, panel} of [hours, accuracy, quality, speed, altitude, devices, source]) root.append(button, panel);

  return {
    setDevices: devices.set,
    setSources: source.set,
    setQualityEffect: quality.setEffect,
    values: () => ({...values, accuracy: values.accuracy ?? 0, accuracyMin: values.accuracyMin ?? 0}),
    setHours(start, end) {
      values.hourStart = start; values.hourEnd = end;
      hours.paint();
    },
    // Widen each slider to the imported data, e.g. {speed: [0, 240]}.
    setBounds(found = {}) {
      for (const {config, paint} of ranges) {
        const range = found[config.id];
        if (!range?.every(Number.isFinite)) continue;
        const low = Math.floor(range[0]);
        config.bounds = [low, Math.max(low + 1, Math.ceil(range[1]))];
        paint();
      }
    },
  };
}
