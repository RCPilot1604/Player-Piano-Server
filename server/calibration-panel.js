const element = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const note = element('note');
const microphone = element('microphone');
const minimum = element('minimum');
const maximum = element('maximum');
const progress = element('progress');
const setStatus = message => { element('status').textContent = message; };
let run = null;
let cancelled = false;
let busy = false;
let infoRequest = 0;
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
for (let midi = 21; midi <= 108; midi++) {
  note.add(new Option(names[midi % 12] + (Math.floor(midi / 12) - 1) + ' · ' + midi, midi));
}
note.value = '60';

async function api(path, body) {
  const response = await fetch('/api/calibration/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message);
  return data;
}

function setBusy(value) {
  busy = value;
  for (const id of ['note', 'minimum', 'maximum', 'save', 'reset', 'audition', 'test-velocity',
    'list-inputs', 'microphone', 'characterize', 'start', 'bounce-start', 'bounce-all']) element(id).disabled = value;
  element('stop').disabled = !value;
}

async function refresh() {
  const request = ++infoRequest;
  const selected = Number(note.value);
  try {
    const state = await api('status/' + selected);
    if (request !== infoRequest) return;
    const [low, high] = state.limits ?? (state.device ?
      [state.device.minVelocity, state.device.maxVelocity] : ['', '']);
    minimum.value = low;
    maximum.value = high;
    const details = [];
    if (!state.device) details.push('Piano calibration status unavailable.');
    else if (state.device.enabled[selected - 21] !== '1') details.push('This key has no enabled actuator.');
    else if (!state.device.powered) details.push('Piano is busy or actuator power is off.');
    if (state.stale) details.push('Run a new sweep to apply acoustic scaling.');
    if (state.bounceback) details.push(bounceSummary(state.bounceback));
    if (state.calibrated) details.push('This key has a stored acoustic curve.');
    if (state.rangeDb) details.push('Measured common range ' + state.rangeDb.map(db => db.toFixed(1)).join(' to ') + ' dB.');
    element('note-status').textContent = details.join(' ');
  } catch (error) {
    if (request === infoRequest) setStatus(error.message);
  }
}

function action(handler) {
  return async event => {
    event.preventDefault();
    try { await handler(); } catch (error) { setStatus(error.message); }
  };
}

note.addEventListener('change', refresh);
const save = (min, max) => api('limits', { note: Number(note.value), min, max });
element('limits-form').addEventListener('submit', action(async () => {
  await save(minimum.valueAsNumber, maximum.valueAsNumber);
  setStatus('Velocity limits saved. Run a new sweep to use acoustic volume scaling.');
  await refresh();
}));
element('reset').addEventListener('click', action(async () => {
  await save(null, null);
  setStatus('This key now uses the piano’s local limits.');
  await refresh();
}));
element('audition-form').addEventListener('submit', action(async () => {
  const reply = await api('audition', { note: Number(note.value), velocity: element('test-velocity').valueAsNumber });
  setStatus('Test note released. Phase PWM values ' + reply.phases.map(phase => phase[0]).join(', ') + '.');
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

async function runSweep(mode) {
  const bounce = mode === 'bounceback';
  if (busy) return;
  setBusy(true);
  cancelled = false;
  progress.value = 0;
  let stream;
  let context;
  try {
    stream = await openMicrophone();
    const track = stream.getAudioTracks()[0];
    context = new AudioContext({ sampleRate: 48000 });
    await context.audioWorklet.addModule('/calibration/meter.js');
    const meter = new AudioWorkletNode(context, 'loudness-meter', { channelCount: 1 });
    context.createMediaStreamSource(stream).connect(meter).connect(context.destination);
    await context.resume();
    if (cancelled) return;
    if (context.sampleRate !== 48000) throw new Error('This browser could not open a 48 kHz audio context.');
    run = await api('begin', {
      mode, microphone: track.label, characterize: element('characterize').checked,
      selectedNote: element('bounce-all').checked ? null : Number(note.value),
      velocity: element('test-velocity').valueAsNumber,
    });
    progress.max = run.total;
    let frames = [];
    let referenceNote;
    let references = [];
    let recording = false;
    meter.port.onmessage = ({ data }) => { if (recording && frames.length < 400) frames.push(data); };
    while (!cancelled) {
      if (track.readyState !== 'live' || track.muted || context.state !== 'running') throw new Error('Microphone input was interrupted.');
      frames = [];
      recording = true;
      await wait(180);
      if (cancelled) break;
      const baselineCount = frames.length;
      const shot = await api('next', { id: run.id });
      if (bounce && !cancelled) await wait(315);
      recording = false;
      if (cancelled) break;
      progress.value = shot.index - 1;
      let reading;
      if (bounce) {
        if (referenceNote !== shot.note) {
          referenceNote = shot.note;
          references = [];
        }
        const heard = heardSecond(frames, baselineCount, references, shot.actualMs);
        reading = { heard };
        const result = heard === null ? 'inconclusive' : heard ? 'heard' : 'missed';
        setStatus('Key ' + shot.index + ' of ' + shot.total + ', MIDI ' + shot.note + '. ' +
          (shot.actualMs ? shot.actualMs + ' ms pair ' : 'Reference strike ') + result + '.');
      } else {
        reading = measure(frames, baselineCount);
        setStatus('Key ' + shot.index + ' of ' + shot.total + ', MIDI ' + shot.note + ', velocity ' +
          shot.velocity + (shot.variant ? ', phase test ' + shot.variant : '') + '. ' +
          (reading.db === null ? reading.rejection : reading.db.toFixed(1) + ' dB.'));
      }
      const result = await api('sample', { id: run.id, ...reading });
      if (result.done) {
        progress.value = progress.max;
        if (result.error) throw new Error(result.error + '. Measurements are available for download.');
        if (bounce) {
          const bracketed = result.outcomes.filter(key => key.outcome === 'bracketed').length;
          const floor = result.outcomes.filter(key => key.outcome === 'floor-reached').length;
          setStatus('Bounceback results saved. ' + (run.total === 1 ? bounceSummary(result.keyResult) :
            bracketed + ' bracketed, ' + floor + ' reached the test floor, ' +
            (run.total - bracketed - floor) + ' inconclusive or without a passing pair.'));
        } else setStatus('Calibration saved. Common range ' + result.rangeDb.map(db => db.toFixed(1)).join(' to ') + ' dB.');
        run = null;
        break;
      }
      await wait(650);
    }
  } catch (error) {
    if (!cancelled) setStatus(error.message);
  } finally {
    if (run) await api('stop', { id: run.id }).catch(() => {});
    run = null;
    stream?.getTracks().forEach(track => track.stop());
    if (context) await context.close().catch(() => {});
    if (cancelled) setStatus('Calibration stopped.');
    setBusy(false);
    await refresh();
  }
}

element('start').addEventListener('click', action(() => runSweep('loudness')));
element('bounce-start').addEventListener('click', action(() => runSweep('bounceback')));

element('stop').addEventListener('click', action(async () => {
  cancelled = true;
  if (run) await api('stop', { id: run.id });
}));
window.addEventListener('pagehide', () => {
  if (run) navigator.sendBeacon('/api/calibration/stop',
    new Blob([JSON.stringify({ id: run.id })], { type: 'application/json' }));
});
refresh();
