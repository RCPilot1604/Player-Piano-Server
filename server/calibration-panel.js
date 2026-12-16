import { noteFrequency, verifyPitch } from '/calibration/pitch.js';

const element = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const note = element('note');
const microphone = element('microphone');
const minimum = element('minimum');
const maximum = element('maximum');
const progress = element('progress');
const appearance = element('appearance');
const appearanceKey = 'player-piano.appearance';
const setStatus = message => { element('status').textContent = message; };
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = midi => names[midi % 12] + (Math.floor(midi / 12) - 1);
const statuses = { calibrated: 'Calibrated', failed: 'Failed', stale: 'Needs recalibration',
  measured: 'Measured', untested: 'Untested' };
const phases = ['Startup', 'Velocity', 'Hold'];
const fmtDb = value => value.toFixed(1) + ' dBFS';
const pitchText = ({ pitchHz, pitchWarning }) =>
  [pitchHz == null ? '' : pitchHz.toFixed(1) + ' Hz', pitchWarning].filter(Boolean).join(' · ');
const buttons = new Map();
const selected = new Set();
let dashboard = { keys: [], busy: false };
let current;
let plot;
let detailRequest = 0;
let detailQueue = Promise.resolve();
let loadingDetail = false;
let refreshing = false;
let auditioning = false;

let white = 0;
for (let midi = 21; midi <= 108; midi++) {
  const name = noteName(midi);
  const sharp = name.includes('♯');
  const key = document.createElement('button');
  key.type = 'button';
  key.className = 'key ' + (sharp ? 'black' : 'white');
  const width = sharp ? .63 : 1;
  key.style.left = (white - (sharp ? width / 2 : 0)) / 52 * 100 + '%';
  key.style.width = width / 52 * 100 + '%';
  if (midi === 21 || midi % 12 === 0) key.textContent = name;
  if (!sharp) white++;
  key.addEventListener('click', () => {
    if (!current && key.dataset.disabled !== 'true') {
      if (selected.delete(midi)) {
        finishSelection(midi);
        return;
      }
      selected.add(midi);
    }
    chooseKey(midi);
  });
  key.addEventListener('keydown', event => {
    const target = { ArrowLeft: midi - 1, ArrowRight: midi + 1, Home: 21, End: 108 }[event.key];
    if (!buttons.has(target)) return;
    event.preventDefault();
    chooseKey(target, true);
    buttons.get(target).focus({ preventScroll: true });
  });
  element('keyboard').append(key);
  buttons.set(midi, key);
  note.add(new Option(name + ' · ' + midi, midi));
}
note.value = '60';

async function api(path, body) {
  const response = await fetch('/api/calibration/' + path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message);
  return data;
}

function selectableKeys() {
  return dashboard.keys.filter(key => key.enabled !== false);
}

function failedKeys() {
  return selectableKeys().filter(key => key.status === 'failed').map(key => key.note);
}

function fullSelection() {
  const available = selectableKeys();
  return available.length > 0 && selected.size === available.length;
}

function renderSelection() {
  const group = selected.size > 1;
  element('key-detail').hidden = group;
  element('selection-detail').hidden = !group;
  if (group) {
    const keys = [...selected].sort((a, b) => a - b);
    const visible = keys.slice(0, 12).map(noteName).join(', ');
    element('selection-title').textContent = keys.length + ' keys selected';
    element('selected-notes').textContent = fullSelection() ? 'All available keys' :
      visible + (keys.length > 12 ? ' and ' + (keys.length - 12) + ' more' : '');
  }
}

function renderKeyboard() {
  const data = new Map(dashboard.keys.map(key => [key.note, key]));
  const focusNote = Number(note.value);
  for (const [midi, button] of buttons) {
    const key = data.get(midi);
    const status = key?.status ?? 'untested';
    const label = noteName(midi) + ', MIDI ' + midi + ', ' + statuses[status] +
      (key?.outsideSharedRange ? ', outside shared loudness range' : '') +
      (key?.enabled === false ? ', actuator disabled' : '');
    button.dataset.status = status;
    button.dataset.disabled = String(key?.enabled === false);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-current', String(midi === focusNote));
    button.setAttribute('aria-pressed', String(selected.has(midi)));
    button.title = label;
    button.tabIndex = midi === focusNote ? 0 : -1;
  }
  const enabled = dashboard.keys.filter(key => key.enabled === true).length;
  const failed = dashboard.keys.filter(key => key.status === 'failed').length;
  const applied = dashboard.keys.filter(key => key.status === 'calibrated').length;
  element('counts').textContent = '88 keys · ' + applied + ' calibrated · ' + failed + ' failed' +
    (dashboard.keys.some(key => key.enabled !== null) ? ' · ' + enabled + ' enabled' : '');
  element('connection').textContent = dashboard.connected ?
    (dashboard.powered === true ? 'Piano ready' : dashboard.powered === false ? 'Piano unavailable for strikes' : 'Piano connected') :
    'Calibration device offline';
  element('connection').dataset.status = dashboard.powered === true ? 'calibrated' : 'untested';
  renderSelection();
  syncControls();
}

function syncControls() {
  const active = Boolean(current);
  const key = dashboard.keys.find(key => key.note === Number(note.value));
  const runningElsewhere = dashboard.busy && !active;
  const canEdit = !active && !runningElsewhere && !auditioning;
  const canStart = canEdit && !refreshing && !loadingDetail && dashboard.connected && dashboard.powered !== false;
  const multiKey = selected.size > 1;
  const canUseKey = canStart && !multiKey && key?.enabled !== false;
  for (const id of ['minimum', 'maximum', 'save', 'reset']) element(id).disabled = !canEdit || multiKey;
  for (const id of ['test-velocity', 'list-inputs',
    'microphone', 'characterize', 'bounce-all']) element(id).disabled = !canEdit;
  element('refresh-device').disabled = active || auditioning || refreshing || loadingDetail;
  element('start').disabled = !canStart || !selectableKeys().length;
  element('waveform-key').disabled = !canUseKey || !dashboard.waveformCapable;
  element('waveform-all').disabled = !canStart || !dashboard.waveformCapable || !selectableKeys().length;
  const failed = failedKeys();
  element('waveform-failed').disabled = !canStart || !dashboard.waveformCapable || !failed.length;
  element('waveform-failed').textContent = 'Calibrate ' + failed.length + ' failed variable waveform' +
    (failed.length === 1 ? '' : 's');
  element('key-start').disabled = !canUseKey;
  element('audition').disabled = !canUseKey;
  element('play-strike').disabled = !canUseKey;
  element('bounce-start').disabled = !(element('bounce-all').checked ? canStart : canUseKey);
  element('waveform-bounce-start').disabled = !dashboard.waveformCapable ||
    !(element('bounce-all').checked ? canStart : canUseKey);
  element('select-key').checked = selected.has(Number(note.value));
  element('select-key').disabled = active || key?.enabled === false;
  const selectionCount = selected.size + ' selected';
  if (element('selection-count').textContent !== selectionCount) element('selection-count').textContent = selectionCount;
  const available = selectableKeys();
  const all = fullSelection();
  element('select-all').disabled = active || !available.length || all;
  element('selected-start').textContent = all ? 'Run full calibration' : 'Calibrate selected';
  element('select-failed').disabled = active || !dashboard.keys.some(key =>
    key.status === 'failed' && key.enabled !== false && !selected.has(key.note));
  element('clear-selection').disabled = active || !selected.size;
  element('selected-start').disabled = !canStart || !selected.size;
  element('pause').disabled = !current?.id || current.changing || current.stopped;
  element('pause').textContent = current?.hold ? 'Resume' : 'Pause';
  element('stop').disabled = !active || current.stopped;
}

function chooseKey(midi, scroll = false, loadDetail = true) {
  note.value = midi;
  const name = noteName(midi);
  element('key-title').textContent = name;
  element('key-subtitle').textContent = 'MIDI ' + midi + ' · ' + noteFrequency(midi).toFixed(1) + ' Hz';
  element('key-start').textContent = 'Calibrate ' + name;
  element('audition').textContent = 'Test ' + name + ' with mic';
  element('waveform-key').textContent = 'Calibrate ' + name + ' variable waveform';
  if (scroll) {
    const box = element('keyboard-scroll');
    box.scrollLeft = buttons.get(midi).offsetLeft - box.clientWidth / 2;
  }
  renderKeyboard();
  if (loadDetail) refreshDetail();
}

async function refresh() {
  refreshing = true;
  syncControls();
  try {
    dashboard = await api('dashboard');
    for (const key of dashboard.keys) if (key.enabled === false) selected.delete(key.note);
    renderKeyboard();
    await refreshDetail();
  } finally {
    refreshing = false;
    syncControls();
  }
}

function refreshDetail() {
  if (selected.size > 1) return detailQueue;
  const request = ++detailRequest;
  const midi = Number(note.value);
  loadingDetail = true;
  syncControls();
  renderDetail(null);
  detailQueue = detailQueue.then(async () => {
    if (request !== detailRequest) return;
    try {
      const detail = await api('status/' + midi);
      if (request === detailRequest) renderDetail(detail);
    } catch (error) {
      if (request === detailRequest) setStatus(error.message);
    } finally {
      if (request === detailRequest) {
        loadingDetail = false;
        syncControls();
      }
    }
  });
  return detailQueue;
}

function addValue(label, value) {
  const entry = document.createElement('div');
  const term = document.createElement('dt');
  const definition = document.createElement('dd');
  term.textContent = label;
  definition.textContent = value;
  entry.append(term, definition);
  element('key-values').append(entry);
}

function addTable(title, columns, rows) {
  if (!rows.length) return;
  const table = document.createElement('table');
  table.createCaption().textContent = title;
  const header = table.createTHead().insertRow();
  for (const name of columns) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = name;
    header.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const entry = body.insertRow();
    for (const value of row) entry.insertCell().textContent = value;
  }
  element('measurements').append(table);
}

function renderDetail(detail) {
  const entry = dashboard.keys.find(key => key.note === Number(note.value));
  const status = detail?.status ?? entry?.status ?? 'untested';
  const badge = element('key-status');
  badge.dataset.status = status;
  badge.textContent = statuses[status];
  const latest = detail?.attempt;
  const fit = detail?.fit;
  const shown = latest ?? fit;
  const samples = shown?.samples ?? [];
  const compared = latest && latest.outcome !== 'calibrated' && fit;
  const activeLabel = detail?.calibrated ? 'Active fit' : 'Previous fit';
  plot = { curve: shown?.curve ?? [], comparison: compared ? fit.curve : [],
    samples: samples.filter(sample => sample.variant === 0 && sample.db !== null),
    missing: samples.filter(sample => sample.variant === 0 && sample.db === null) };
  element('curve-source').textContent = shown ? latest && latest.outcome !== 'calibrated'
    ? 'Latest attempt' : activeLabel : '';
  const legend = element('plot-legend');
  legend.replaceChildren();
  for (const [data, label, series] of [[plot.samples, 'Measured strike', 'samples'],
    [plot.curve, 'Fitted curve', 'fit'], [plot.comparison, activeLabel, 'comparison'],
    [plot.missing, 'Rejected strike', 'rejected']]) {
    if (!data.length) continue;
    const item = document.createElement('span');
    item.dataset.series = series;
    item.textContent = label;
    legend.append(item);
  }
  legend.hidden = !legend.childElementCount;
  element('curve').hidden = legend.hidden;
  element('plot-empty').hidden = !legend.hidden;
  drawPlot();
  const [low, high] = detail?.limits ?? (detail?.device ?
    [detail.device.minVelocity, detail.device.maxVelocity] : ['', '']);
  minimum.value = low;
  maximum.value = high;
  element('key-values').replaceChildren();
  addValue('Velocity limits', low === '' ? (shown?.bounds?.join('–') ?? 'Piano defaults') : low + '–' + high);
  if (shown) {
    addValue('Accepted strikes', samples.filter(sample => sample.db !== null).length + ' / ' + samples.length);
    const pitchWarnings = samples.filter(sample => sample.pitchWarning).length;
    if (pitchWarnings) addValue('Pitch warnings', pitchWarnings + ' / ' + samples.length);
    if (shown.curve?.length) addValue('Measured response', fmtDb(shown.curve[0].db) + ' to ' + fmtDb(shown.curve.at(-1).db));
    const date = latest?.measuredAt ?? detail.profileInfo?.measuredAt;
    if (date) addValue('Measured', new Date(date).toLocaleString());
    const mic = latest?.microphone ?? detail.profileInfo?.microphone;
    if (mic) addValue('Microphone', mic);
  }
  if (fit && detail.rangeDb) addValue(detail.calibrated ? 'Active loudness range' : 'Previous loudness range',
    detail.rangeDb.map(fmtDb).join(' to '));
  if (fit?.points) addValue('Waveform profile', fit.outsideSharedRange
    ? 'Applied individually; outside shared range' : 'Applied within shared range');
  const message = element('note-status');
  message.dataset.status = status;
  message.textContent = [
    latest?.reason,
    status === 'failed' && detail?.calibrated ? 'Playback still uses the last successful fit.' : '',
    entry?.enabled === false ? 'This key has no enabled actuator.' : '',
    detail?.bounceback ? bounceSummary(detail.bounceback) : '',
  ].filter(Boolean).join(' ');
  message.hidden = !message.textContent;
  const tables = element('measurements');
  tables.replaceChildren();
  addTable('Fitted response', ['Velocity', 'Loudness'], plot.curve.map(point => [point.velocity, fmtDb(point.db)]));
  const [rangeLow, rangeHigh] = detail?.rangeDb ?? [];
  if (fit?.knots?.length > 1) addTable(activeLabel + ' playback lookup', ['Target loudness', 'Velocity'],
    fit.knots.map((velocity, index) => [fmtDb(rangeLow + (rangeHigh - rangeLow) * index / (fit.knots.length - 1)), velocity]));
  const phase = shown?.phaseModel;
  if (phase) addTable('Phase sensitivity at velocity ' + phase.velocity, ['Phase', 'Input', 'Change', 'dB per unit'],
    phase.terms.map(term => [phases[term.phase], term.input === 'pwm' ? 'PWM' : 'Duration (ms)', term.delta, term.dbPerUnit.toFixed(3)]));
  addTable('Strike measurements', ['Velocity', 'Phase test', 'Result', 'Pitch', 'PWM / duration'],
    samples.map(sample => [sample.velocity, sample.variant ?
      phases[Math.floor((sample.variant - 1) / 2)] + (sample.variant % 2 ? ' PWM' : ' duration') : 'Standard',
      sample.db === null ? sample.rejection : fmtDb(sample.db),
      pitchText(sample) || '—',
      sample.phases.map(([pwm, duration, elapsed]) => pwm + ' / ' + duration + ' ms (' + elapsed + ' ms observed)').join(' · ')]));
  addTable('Bounceback trials', ['Requested interval', 'Actual interval', 'Result', 'Pitch'],
    (detail?.bounceback?.trials ?? []).map(trial => [
      trial.requestedMs ? trial.requestedMs + ' ms' : 'Reference',
      trial.actualMs ? trial.actualMs + ' ms' : '—',
      trial.rejection ?? (trial.heard === null ? 'Inconclusive' : trial.heard ? 'Heard' : 'Missed'),
      pitchText(trial) || '—',
    ]));
  element('measurement-details').hidden = !tables.childElementCount;
}

function drawPlot() {
  const canvas = element('curve');
  if (!plot || canvas.hidden) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  const colors = getComputedStyle(canvas);
  const color = token => colors.getPropertyValue(token).trim();
  const margin = { left: 53, top: 23, right: 17, bottom: 46 };
  const floor = height - margin.bottom;
  const range = [...plot.samples, ...plot.curve, ...plot.comparison].map(point => point.db);
  const low = range.length ? Math.floor((Math.min(...range) - 1) / 5) * 5 : -70;
  const high = range.length ? Math.ceil((Math.max(...range) + 1) / 5) * 5 : -30;
  const x = velocity => margin.left + velocity / 127 * (width - margin.left - margin.right);
  const y = db => floor - (db - low) / (high - low) * (floor - margin.top);
  ctx.font = '11px system-ui';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1;
  for (let index = 0; index <= 4; index++) {
    const value = low + (high - low) * index / 4;
    ctx.strokeStyle = color('--stage-line');
    ctx.beginPath();
    ctx.moveTo(margin.left, y(value));
    ctx.lineTo(width - margin.right, y(value));
    ctx.stroke();
    if (range.length) {
      ctx.fillStyle = color('--plot-label');
      ctx.fillText(value.toFixed(0), margin.left - 7, y(value));
    }
  }
  ctx.fillStyle = color('--plot-label');
  ctx.textAlign = 'center';
  for (const velocity of [0, 32, 64, 96, 127]) ctx.fillText(velocity, x(velocity), floor + 15);
  ctx.fillText('MIDI velocity', x(64), height - 11);
  if (range.length) ctx.fillText('dBFS', margin.left - 23, 12);

  ctx.fillStyle = color('--plot-sample');
  for (const point of plot.samples) {
    ctx.beginPath();
    ctx.arc(x(point.velocity), y(point.db), 2.7, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const [curve, token, dashed] of [
    [plot.comparison, '--plot-comparison', [5, 4]], [plot.curve, '--plot-fit', []],
  ]) {
    if (!curve.length) continue;
    ctx.strokeStyle = color(token);
    ctx.fillStyle = color(token);
    ctx.lineWidth = 2;
    ctx.setLineDash(dashed);
    ctx.beginPath();
    ctx.moveTo(x(curve[0].velocity), y(curve[0].db));
    for (const point of curve.slice(1)) ctx.lineTo(x(point.velocity), y(point.db));
    ctx.stroke();
    for (const point of curve) {
      ctx.beginPath();
      ctx.arc(x(point.velocity), y(point.db), 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = color('--plot-rejected');
  for (const point of plot.missing) {
    const position = x(point.velocity);
    ctx.beginPath();
    ctx.moveTo(position - 3, floor - 3);
    ctx.lineTo(position + 3, floor + 3);
    ctx.moveTo(position - 3, floor + 3);
    ctx.lineTo(position + 3, floor - 3);
    ctx.stroke();
  }
}

function action(handler) {
  return async event => {
    event.preventDefault();
    try { await handler(); } catch (error) { setStatus(error.message); }
  };
}

function linkLocalKeyboard() {
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  if (!localHosts.includes(location.hostname) || location.protocol !== 'http:' || !location.port) return;
  const referrer = document.referrer ? new URL(document.referrer) : null;
  if (referrer?.origin === location.origin) return;

  // Angular serves the dev keyboard on a separate port from the calibration backend.
  const keyboard = new URL('/', location.href);
  keyboard.port = referrer?.hostname === location.hostname && referrer.protocol === location.protocol && referrer.port
    ? referrer.port : '4200';
  element('keyboard-link').href = keyboard.href;
}

function applyAppearance(saved) {
  const mode = saved === 'light' || saved === 'dark' ? saved : 'system';
  document.documentElement.dataset.appearance = mode;
  appearance.value = mode;
}
try { applyAppearance(localStorage.getItem(appearanceKey)); } catch { applyAppearance('system'); }
appearance.addEventListener('change', () => {
  applyAppearance(appearance.value);
  try { localStorage.setItem(appearanceKey, appearance.value); } catch { /* The current page keeps the choice. */ }
});
window.addEventListener('storage', event => {
  if (event.key === appearanceKey || event.key === null) applyAppearance(event.newValue);
});

element('refresh-device').addEventListener('click', action(refresh));
note.addEventListener('change', () => chooseKey(Number(note.value), true));
element('bounce-all').addEventListener('change', syncControls);
element('select-key').addEventListener('change', event => {
  const midi = Number(note.value);
  if (event.target.checked) selected.add(midi);
  else selected.delete(midi);
  renderKeyboard();
});
function finishSelection(fallback = Number(note.value)) {
  const midi = selected.size === 1 ? selected.values().next().value : fallback;
  chooseKey(midi, midi !== Number(note.value));
}
element('select-all').addEventListener('click', () => {
  for (const key of selectableKeys()) selected.add(key.note);
  finishSelection();
});
element('select-failed').addEventListener('click', () => {
  for (const key of selectableKeys()) if (key.status === 'failed') selected.add(key.note);
  finishSelection();
});
element('clear-selection').addEventListener('click', () => {
  selected.clear();
  finishSelection();
});
const save = (min, max) => api('limits', { note: Number(note.value), min, max });
element('limits-form').addEventListener('submit', action(async () => {
  await save(minimum.valueAsNumber, maximum.valueAsNumber);
  setStatus('Velocity limits saved.');
  await refresh();
}));
element('reset').addEventListener('click', action(async () => {
  await save(null, null);
  setStatus('This key now uses the piano’s local limits.');
  await refresh();
}));

async function openMicrophone() {
  if (!navigator.mediaDevices || !window.AudioWorkletNode) {
    throw new Error('Microphone capture requires a supported browser on localhost or HTTPS.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    ...(microphone.value ? { deviceId: { exact: microphone.value } } : {}),
    channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  } });
  const track = stream.getAudioTracks()[0];
  if (!track) {
    stream.getTracks().forEach(input => input.stop());
    throw new Error('No microphone track was returned.');
  }
  const settings = track.getSettings();
  if (settings.autoGainControl || settings.echoCancellation || settings.noiseSuppression) {
    track.stop();
    throw new Error('Select a microphone input that allows automatic audio processing to be disabled.');
  }
  return stream;
}

element('list-inputs').addEventListener('click', action(async () => {
  const stream = await openMicrophone();
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(input => input.kind === 'audioinput');
    const selected = microphone.value;
    microphone.replaceChildren(new Option('System default', ''), ...inputs.filter(input => input.deviceId)
      .map((input, i) => new Option(input.label || 'Microphone ' + (i + 1), input.deviceId)));
    if (inputs.some(input => input.deviceId === selected)) microphone.value = selected;
  } finally {
    stream.getTracks().forEach(track => track.stop());
  }
}));

function measure(frames, baselineCount) {
  const baseline = frames.slice(0, baselineCount);
  const strike = frames.slice(baselineCount);
  const reject = rejection => ({ db: null, rejection });
  if (baseline.length < 20 || strike.length < 40) return reject('Incomplete microphone capture');
  if (frames.some(frame => frame.peak >= .99)) return reject('Clipped input');
  const sorted = baseline.map(frame => frame.energy).sort((a, b) => a - b);
  const noise = Math.max(sorted[Math.floor(sorted.length * .75)], 1e-12);
  const threshold = noise * 4;
  let max = 0;
  for (let i = 0; i + 20 <= strike.length; i++) {
    const window = strike.slice(i, i + 20);
    if (window.filter(frame => frame.energy >= threshold).length < 16) continue;
    max = Math.max(max, window.reduce((sum, frame) => sum + frame.energy, 0) / 20);
  }
  if (max < noise * 10) return reject('Strike less than 10 dB above room noise');
  return { db: 10 * Math.log10(Math.max(max - noise, 1e-12)) };
}

function bounceSummary(result) {
  if (result.fastestPassMs === null) return 'Bounceback ' + result.outcome.replaceAll('-', ' ') + '.';
  const frequency = (1000 / result.observedPassMs).toFixed(1);
  return 'Bounceback passed at ' + result.observedPassMs + ' ms (' + frequency + ' Hz) at velocity ' +
    result.velocity + '.' + (result.firstFailureMs === null ? ' ' + result.outcome.replaceAll('-', ' ') + '.' :
      ' Repeatable failure at a requested ' + result.firstFailureMs + ' ms.');
}

function attackEnvelope(frames, baselineCount) {
  if (baselineCount < 20 || frames.some(frame => frame.peak >= .99)) return null;
  const baseline = frames.slice(0, baselineCount).map(frame => frame.energy).sort((a, b) => a - b);
  const noise = Math.max(1e-12, baseline[Math.floor(.75 * baseline.length)]);
  const energy = frames.slice(baselineCount).map(frame => Math.max(0, frame.energy - noise));
  const onset = energy.findIndex((power, i) => power > 12 * noise &&
    energy.slice(i, i + 4).filter(value => value > 5 * noise).length >= 3);
  if (onset < 0) return null;
  const tail = energy.slice(onset);
  const peak = Math.max(...tail.slice(0, 4));
  return { values: tail.map(power => power / peak), snr: peak / noise };
}

function heardSecond(frames, baselineCount, references, interval) {
  const attack = attackEnvelope(frames, baselineCount);
  if (!attack || attack.snr < 12) return null;
  if (interval === 0) {
    if (attack.values.length < 58) return null;
    references.push(attack.values);
    return true;
  }
  const expected = Math.round(interval / 5);
  if (!references.length || attack.values.length < expected + 5 ||
      references.some(reference => reference.length < expected + 5)) return null;
  for (let i = Math.max(5, expected - 2); i <= expected + 2; i++) {
    const average = values => (values[i] + values[i + 1] + values[i + 2]) / 3;
    const present = average(attack.values);
    const soloTail = Math.max(...references.map(average));
    const preceding = (attack.values[i - 1] + attack.values[i - 2]) / 2;
    if (present >= Math.max(.12, soloTail * 1.7, preceding * 1.5) && present - soloTail >= .08) return true;
  }
  return false;
}

function pitchObservation(frames, baselineCount, midi) {
  try {
    const { pitchHz, note: heardNote, rejection } = verifyPitch(frames, baselineCount, midi);
    const pitchWarning = heardNote == null ? rejection : 'Pitch estimate differs (' + noteName(heardNote) + ')';
    return { pitchHz, pitchWarning };
  } catch {
    return { pitchWarning: 'Pitch estimate unavailable' };
  }
}

function acousticReading(frames, baselineCount, midi) {
  const loudness = measure(frames, baselineCount);
  return loudness.db === null ? loudness : { ...loudness, ...pitchObservation(frames, baselineCount, midi) };
}

function showResult(result, session) {
  if (result.testResult) {
    const { note, db, rejection, phases } = result.testResult;
    const pitch = pitchText(result.testResult);
    setStatus(db === null ? noteName(note) + ' test failed. ' + rejection + '.' :
      noteName(note) + ' loudness accepted at ' + fmtDb(db) + '. ' +
      (pitch ? 'Pitch diagnostic: ' + pitch + '. ' : '') +
      'Phase PWM ' + phases.map(phase => phase[0]).join(' / ') + '.');
  } else if (session.bounce) {
    const passed = result.outcomes.filter(key => ['bracketed', 'floor-reached'].includes(key.outcome)).length;
    setStatus(session.total === 1 ? bounceSummary(result.keyResult) :
      'Bounceback results saved. ' + passed + ' confirmed, ' + (session.total - passed) + ' inconclusive or failed.');
  } else {
    const applied = result.applied?.length ?? 0;
    const failed = result.failed?.length ?? 0;
    const names = failed ? ' Failed keys ' + result.failed.slice(0, 6).map(noteName).join(', ') +
      (failed > 6 ? ' and ' + (failed - 6) + ' more.' : '.') : '';
    const outside = result.outsideSharedRange?.length ?? 0;
    setStatus(applied + ' calibrated · ' + failed + ' failed.' +
      (outside ? ' ' + outside + ' keys outside the shared loudness range.' : '') +
      names + (result.error ? ' ' + result.error : ''));
  }
}

async function runSweep(mode, notes) {
  if (current) return;
  const session = { bounce: mode === 'bounceback' || mode === 'waveform-bounceback', hold: false, stopped: false };
  current = session;
  progress.value = 0;
  progress.hidden = false;
  syncControls();
  setStatus('Opening microphone…');
  let stream;
  let context;
  try {
    stream = await openMicrophone();
    if (session.stopped) return;
    const track = stream.getAudioTracks()[0];
    context = new AudioContext({ sampleRate: 48000 });
    await context.audioWorklet.addModule('/calibration/meter.js');
    const meter = new AudioWorkletNode(context, 'loudness-meter', { channelCount: 1 });
    context.createMediaStreamSource(stream).connect(meter).connect(context.destination);
    await context.resume();
    if (session.stopped) return;
    if (context.sampleRate !== 48000) throw new Error('This browser could not open a 48 kHz audio context.');
    Object.assign(session, await api('begin', {
      mode, microphone: track.label, characterize: element('characterize').checked, notes,
      velocity: element('test-velocity').valueAsNumber,
    }));
    progress.max = session.total;
    syncControls();
    let frames;
    let referenceNote;
    let referenceWaveform;
    let references = [];
    meter.port.onmessage = ({ data }) => { if (frames && frames.length < 540) frames.push(data); };
    while (!session.stopped) {
      if (session.hold) {
        await new Promise(resolve => { session.wake = resolve; });
        continue;
      }
      if (track.readyState !== 'live' || track.muted || context.state !== 'running') {
        throw new Error('Microphone input was interrupted.');
      }
      frames = [];
      await wait(180);
      if (session.stopped || session.hold) {
        frames = null;
        continue;
      }
      const baselineCount = frames.length;
      const shot = await api('next', { id: session.id });
      let result = shot;
      if (shot.token && !session.hold && !session.stopped) {
        if (session.bounce) await wait(315);
        if (session.stopped || session.hold) {
          frames = null;
          continue;
        }
        const capture = frames;
        frames = null;
        progress.value = shot.index - 1;
        let reading;
        if (session.bounce) {
          if (referenceNote !== shot.note) {
            referenceNote = shot.note;
            references = [];
          }
          const waveform = JSON.stringify(shot.waveform ?? null);
          if (referenceWaveform !== waveform) {
            referenceWaveform = waveform;
            references = [];
          }
          const trialReferences = references.slice();
          const heard = heardSecond(capture, baselineCount, trialReferences, shot.actualMs);
          reading = { heard, ...pitchObservation(capture, baselineCount, shot.note) };
          const label = shot.actualMs ? shot.actualMs + ' ms pair' : 'Reference strike';
          const outcome = heard === null ? 'inconclusive' : heard ? 'heard' : 'missed';
          setStatus([noteName(shot.note), label, outcome, reading.pitchWarning].filter(Boolean).join(' · '));
          result = await api('sample', { id: session.id, token: shot.token, ...reading });
          if (!result.paused) references = trialReferences;
        } else {
          reading = acousticReading(capture, baselineCount, shot.note);
          setStatus(noteName(shot.note) + ' · Key ' + shot.index + ' of ' + shot.total + ' · Velocity ' +
            shot.velocity + (shot.variant ? ' · Phase test ' + shot.variant : '') + ' · ' +
            (reading.db === null ? reading.rejection : fmtDb(reading.db)) +
            (reading.pitchWarning ? ' · ' + reading.pitchWarning : ''));
          result = await api('sample', { id: session.id, token: shot.token, ...reading });
        }
      }
      frames = null;
      if (result.keyResult && !session.bounce) {
        const key = dashboard.keys.find(key => key.note === result.keyResult.note);
        if (key) key.status = result.keyResult.outcome;
        renderKeyboard();
        if (Number(note.value) === result.keyResult.note) refreshDetail();
        progress.value++;
      } else if (result.keyResult && session.bounce) {
        progress.value++;
      }
      if (result.done) {
        session.id = null;
        progress.value = progress.max;
        showResult(result, session);
        break;
      }
      if (result.retryAfterMs) await wait(result.retryAfterMs);
      else if (!session.hold && !session.stopped) await wait(650);
    }
  } catch (error) {
    if (!session.stopped) setStatus(error.message);
  } finally {
    if (session.id) await api('stop', { id: session.id }).catch(() => {});
    stream?.getTracks().forEach(track => track.stop());
    if (context) await context.close().catch(() => {});
    if (session.stopped) setStatus(session.stopMessage ?? 'Calibration stopped.');
    current = null;
    try { await refresh(); } finally { syncControls(); }
  }
}

element('key-start').addEventListener('click', action(() => runSweep('loudness', [Number(note.value)])));
element('selected-start').addEventListener('click', action(() => runSweep('loudness', fullSelection() ? undefined : [...selected])));
element('start').addEventListener('click', action(() => runSweep('loudness')));
element('waveform-key').addEventListener('click', action(() => runSweep('waveform', [Number(note.value)])));
element('waveform-failed').addEventListener('click', action(() => runSweep('waveform', failedKeys())));
element('waveform-all').addEventListener('click', action(() => runSweep('waveform')));
element('play-strike').addEventListener('click', action(async () => {
  const velocity = element('test-velocity');
  if (!velocity.reportValidity()) return;
  const midi = Number(note.value);
  auditioning = true;
  syncControls();
  try {
    const reply = await api('audition', { note: midi, velocity: velocity.valueAsNumber });
    setStatus(noteName(midi) + ' released. Phase PWM ' + reply.phases.map(phase => phase[0]).join(' / ') + '.');
  } finally {
    auditioning = false;
    syncControls();
  }
}));
element('audition-form').addEventListener('submit', action(() => runSweep('test', [Number(note.value)])));
element('bounce-start').addEventListener('click', action(() =>
  runSweep('bounceback', element('bounce-all').checked ? undefined : [Number(note.value)])));
element('waveform-bounce-start').addEventListener('click', action(() =>
  runSweep('waveform-bounceback', element('bounce-all').checked ? undefined : [Number(note.value)])));

element('pause').addEventListener('click', action(async () => {
  const session = current;
  if (!session?.id || session.changing) return;
  const paused = !session.hold;
  if (paused) session.hold = true;
  session.changing = true;
  syncControls();
  try {
    const result = await api('control', { id: session.id, paused });
    if (session.stopped || !session.id) return;
    if (paused) {
      setStatus('Paused. Resume to retry any interrupted strike and continue.');
    } else {
      await wait(result.retryAfterMs);
      if (session.stopped) return;
      session.hold = false;
      session.wake?.();
      setStatus('Calibration resumed.');
    }
  } catch (error) {
    if (session.id && !session.stopped) {
      session.stopMessage = error.message;
      session.stopped = true;
      session.wake?.();
    }
  } finally {
    session.changing = false;
    syncControls();
  }
}));

element('stop').addEventListener('click', action(async () => {
  const session = current;
  if (!session) return;
  session.stopped = true;
  session.wake?.();
  syncControls();
  if (session.id) await api('stop', { id: session.id });
}));
window.addEventListener('pagehide', () => {
  if (current?.id) navigator.sendBeacon('/api/calibration/stop',
    new Blob([JSON.stringify({ id: current.id })], { type: 'application/json' }));
});
linkLocalKeyboard();
new ResizeObserver(drawPlot).observe(element('plot'));
chooseKey(60, true, false);
refresh().catch(error => setStatus(error.message));
