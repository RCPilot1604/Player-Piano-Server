const { mkdir, readFile, writeFile, rename, unlink } = require('node:fs/promises');
const { dirname, basename, join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { encodeWaveformProfile } = require('./waveform-profile');

const FIRST_NOTE = 21;
const KEY_COUNT = 88;
const KNOTS = 9;
const VERSION = 1;
const PROBE_INTERVAL_MS = 800;
const PAUSED_TIMEOUT_MS = 30 * 60 * 1000;
const samePwm = (left, right) => left?.[0] === right[0] && left?.[1] === right[1];
const usableCurve = curve => curve.length >= 3 && curve.at(-1).db - curve[0].db >= 3;
const coversRange = (curve, [low, high]) => curve[0].db <= low && curve.at(-1).db >= high;
const profileKey = (key, [low, high]) => ({
  ...key,
  knots: Array.from({ length: KNOTS }, (_, index) => inverse(key.curve, low + (high - low) * index / (KNOTS - 1))),
});
const isVelocity = value => Number.isInteger(value) && value >= 0 && value <= 127;
const isNote = note => Number.isInteger(note) && note >= FIRST_NOTE && note < FIRST_NOTE + KEY_COUNT;
const fixedSettings = [
  { surgePwm: 255, surgeMs: 10, holdPwm: 127 },
  { surgePwm: 204, surgeMs: 8, holdPwm: 96 },
  { surgePwm: 153, surgeMs: 6, holdPwm: 64 },
  { surgePwm: 102, surgeMs: 4, holdPwm: 32 },
];
const waveformVelocities = [0, 18, 35, 53, 70, 88, 105, 123, 140];
const bounceWaveforms = [
  { surgePwm: 255, surgeMs: 20, velocityPwm: 140, velocityMs: 10, holdPwm: 0 },
  { surgePwm: 230, surgeMs: 18, velocityPwm: 126, velocityMs: 9, holdPwm: 0 },
  { surgePwm: 204, surgeMs: 16, velocityPwm: 112, velocityMs: 8, holdPwm: 0 },
  { surgePwm: 179, surgeMs: 14, velocityPwm: 98, velocityMs: 7, holdPwm: 0 },
];

function pairedCandidates(samples) {
  const pairs = [];
  for (let index = 0; index + 1 < samples.length; index += 2) {
    const first = samples[index];
    const second = samples[index + 1];
    if (first.db === null || second.db === null || Math.abs(first.db - second.db) > 3) continue;
    pairs.push({ waveform: first.waveform, db: (first.db + second.db) / 2 });
  }
  return pairs;
}

function chooseWaveformPoints(candidates, range) {
  const sorted = [...candidates].sort((a, b) => a.db - b.db);
  return Array.from({ length: KNOTS }, (_, index) => {
    const target = range[0] + (range[1] - range[0]) * index / (KNOTS - 1);
    return sorted.reduce((best, candidate) => Math.abs(candidate.db - target) < Math.abs(best.db - target)
      ? candidate : best).waveform;
  });
}

function sharedWaveformRange(keys) {
  let winner = { count: 0, range: null, covered: [] };
  for (const key of keys) {
    for (const low of [key.low, key.high - 3]) {
      const covered = keys.filter(entry => entry.low <= low && entry.high >= low + 3).map(entry => entry.note);
      if (covered.length > winner.count) winner = { count: covered.length, range: [low, low + 3], covered };
    }
  }
  return winner;
}

function fitCurve(samples) {
  const canonical = samples.filter(sample => sample.variant === 0);
  const velocities = [...new Set(canonical.map(sample => sample.velocity))].sort((a, b) => a - b);
  const points = [];
  for (const velocity of velocities) {
    const values = canonical.filter(sample => sample.velocity === velocity && sample.db !== null)
      .map(sample => sample.db);
    // Require repeatable measurements at each setting.
    if (values.length !== 2 || Math.abs(values[0] - values[1]) > 3) continue;
    points.push({ velocity, db: (values[0] + values[1]) / 2 });
  }
  // Adjacent-violator isotonic regression. Merge noisy inversions into flat sections.
  const blocks = [];
  for (const point of points) {
    blocks.push({ points: [point], sum: point.db });
    while (blocks.length > 1) {
      const right = blocks.at(-1);
      const left = blocks.at(-2);
      if (left.sum / left.points.length <= right.sum / right.points.length) break;
      left.points.push(...right.points);
      left.sum += right.sum;
      blocks.pop();
    }
  }
  return blocks.flatMap(block => block.points.map(point =>
    ({ velocity: point.velocity, db: block.sum / block.points.length })));
}

function inverse(curve, target) {
  const upper = curve.findIndex(point => point.db >= target);
  if (upper <= 0) return (upper === 0 ? curve[0] : curve.at(-1)).velocity;
  const a = curve[upper - 1];
  const b = curve[upper];
  return Math.round(a.velocity + (b.velocity - a.velocity) * (target - a.db) / (b.db - a.db));
}

function phaseModel(samples) {
  const perturbation = samples.find(sample => sample.variant);
  if (!perturbation) return null;
  function repeated(variant) {
    const pair = samples.filter(sample => sample.velocity === perturbation.velocity &&
      sample.variant === variant && sample.db !== null);
    return pair.length === 2 && Math.abs(pair[0].db - pair[1].db) <= 3
      ? { phases: pair[0].phases.map(phase => phase.slice(0, 2)), db: (pair[0].db + pair[1].db) / 2 } : null;
  }
  const reference = repeated(0);
  if (!reference) return null;
  const terms = [];
  for (let variant = 1; variant <= 6; variant++) {
    const point = repeated(variant);
    if (!point) continue;
    const phase = Math.floor((variant - 1) / 2);
    const field = (variant - 1) % 2;
    const delta = point.phases[phase][field] - reference.phases[phase][field];
    if (delta) terms.push({ phase, input: field === 0 ? 'pwm' : 'durationMs', delta,
      dbPerUnit: (point.db - reference.db) / delta });
  }
  return { velocity: perturbation.velocity, reference, terms };
}

function normalizedProfile(keys, pwm, microphone) {
  const unusable = keys.filter(({ curve }) => !usableCurve(curve));
  if (unusable.length) {
    throw new Error('No repeatable loudness range for MIDI notes ' + unusable.map(key => key.note).join(', '));
  }
  const low = Math.max(...keys.map(key => key.curve[0].db));
  const high = Math.min(...keys.map(key => key.curve.at(-1).db));
  if (high - low < 3) throw new Error('The measured keys share less than 3 dB of usable dynamic range');
  return {
    metric: 'k-weighted-100ms-dbfs-v1', measuredAt: new Date().toISOString(), microphone, pwm,
    rangeDb: [low, high], keys: Object.fromEntries(keys.map(key => [key.note, profileKey(key, [low, high])])),
  };
}

class AcousticCalibration {
  constructor(playback, file) {
    this.playback = playback;
    this.file = file;
    this.state = { version: VERSION, limits: {}, profile: null, waveformProfile: null, lastRun: null };
    this.pending = null;
    this.run = null;
    this.requestId = 0;
    this.requestTimeoutMs = 2500;
    this.nextProbeAt = 0;
    this.saving = false;
  }

  async load() {
    try {
      let contents;
      try {
        contents = await readFile(this.file, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT' || !/^acoustic-calibration-(fixed|var)\.json$/.test(basename(this.file))) {
          throw error;
        }
        contents = await readFile(join(dirname(this.file), 'acoustic-calibration.json'), 'utf8');
      }
      const state = JSON.parse(contents);
      if (state.version !== VERSION || !state.limits || typeof state.limits !== 'object') {
        throw new Error('Unsupported acoustic calibration file');
      }
      const legacyAttempts = Object.fromEntries((state.lastRun?.keys ?? []).map(key => [key.note, {
        ...key, outcome: usableCurve(key.curve) ? 'measured' : 'failed', reason: state.lastRun.error,
        microphone: state.lastRun.microphone, pwm: state.lastRun.pwm,
      }]));
      this.state = { ...state, attempts: { ...legacyAttempts, ...state.attempts } };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async save(state) {
    if (this.saving) throw new Error('Calibration settings are being saved');
    this.saving = true;
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
      await rename(temp, this.file);
      this.state = state;
    } finally {
      this.saving = false;
      await unlink(temp).catch(() => {});
    }
  }

  capable() {
    return this.playback.device?.data.acousticCalibration === VERSION;
  }

  request(name, fields = {}) {
    if (!this.capable()) throw new Error('Connect a piano with acoustic calibration firmware');
    if (this.pending) throw new Error('A piano calibration request is already pending');
    const probe = name !== 'pianoCalibrationInfo';
    if (probe && this.playback.preparing?.fullSong) throw new Error('Wait until the current song is paused');
    if (probe && this.playback.freePlayKeys?.size) throw new Error('Release free-play keys before calibration');
    const socket = this.playback.device;
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const packet = { v: VERSION, id, ...fields };
      let attempts = 0;
      const send = () => {
        attempts++;
        const timeout = setTimeout(() => {
          if (this.pending?.id !== id) return;
          if (attempts === 1) return send();
          this.pending = null;
          socket.emit('pianoCalibrationCancel', { v: VERSION, id });
          const target = Number.isInteger(fields.note) ? ` for MIDI ${fields.note}` : '';
          reject(new Error(`No reply from the piano to ${name}${target} after ${attempts} attempts`));
        }, this.requestTimeoutMs);
        this.pending.timeout = timeout;
        socket.emit(name, packet);
      };
      this.pending = { id, socket, timeout: null, resolve, reject, probe };
      send();
    });
  }

  reply(socket, message) {
    const pending = this.pending;
    if (!pending || socket !== pending.socket || message?.v !== VERSION || message.id !== pending.id) return;
    clearTimeout(pending.timeout);
    this.pending = null;
    if (message.error) pending.reject(new Error(message.error));
    else pending.resolve(message);
  }

  disconnect(socket) {
    if (socket !== this.playback.device) return;
    this.enabled = null;
    this.cancel();
  }

  cancelRequest(reason) {
    if (this.pending) {
      const { socket, id, timeout, reject } = this.pending;
      this.pending = null;
      clearTimeout(timeout);
      socket.emit('pianoCalibrationCancel', { v: VERSION, id });
      reject(new Error(reason));
    }
  }

  cancel() {
    this.cancelRequest('Calibration cancelled');
    this.clearRun();
  }

  control({ id, paused }) {
    const run = this.getRun(id);
    if (typeof paused !== 'boolean') throw new Error('Choose pause or resume');
    if (paused && !run.paused) {
      run.paused = true;
      run.shot = null;
      this.cancelRequest('Calibration paused');
    } else if (!paused && run.paused) {
      if (run.measuring) throw new Error('Wait for the interrupted strike to finish');
      run.paused = false;
    }
    this.renew(run);
    return { paused: run.paused, retryAfterMs: Math.max(0, Math.ceil(this.nextProbeAt - performance.now())) };
  }

  clearRun() {
    clearTimeout(this.run?.timeout);
    this.run = null;
  }

  renew(run) {
    clearTimeout(run.timeout);
    run.timeout = setTimeout(() => this.cancel(), run.paused ? PAUSED_TIMEOUT_MS : 30000);
    run.timeout.unref();
  }

  async dashboard() {
    const connected = this.capable();
    const device = connected && !this.run && !this.pending
      ? await this.request('pianoCalibrationInfo').catch(() => null) : null;
    if (device && /^[01]{88}$/.test(device.enabled)) this.enabled = device.enabled;
    return {
      connected, waveformCapable: this.playback.device?.data.waveformCalibration === 2,
      powered: device?.powered ?? null, busy: Boolean(this.run),
      rangeDb: this.state.waveformProfile?.rangeDb ?? this.state.profile?.rangeDb ?? null,
      keys: Array.from({ length: KEY_COUNT }, (_, index) => {
        const note = index + FIRST_NOTE;
        const key = this.keyStatus(note);
        return { note, enabled: connected && this.enabled ? this.enabled[index] === '1' : null,
          status: key.status, active: key.calibrated,
          ...(this.state.waveformProfile?.keys[note]?.outsideSharedRange ? { outsideSharedRange: true } : {}) };
      }),
    };
  }

  keyStatus(note) {
    const { profile, profileStale, staleKeys, limits, attempts, bounceback } = this.state;
    const waveformKey = this.state.waveformProfile?.keys[note];
    const waveform = waveformKey?.points ? waveformKey : null;
    const fit = waveform ?? profile?.keys[note] ?? null;
    const stale = Boolean(fit && (waveform ? staleKeys?.[note] : profileStale || staleKeys?.[note]));
    const calibrated = Boolean(fit && !stale);
    const attempt = attempts?.[note] ?? null;
    const status = attempt?.outcome === 'failed' ? 'failed' : stale ? 'stale' :
      attempt?.outcome === 'measured' ? 'measured' : calibrated ? 'calibrated' : 'untested';
    return {
      limits: limits[note] ?? null, calibrated, stale, fit, attempt, status,
      bounceback: bounceback?.[note] ?? null, rangeDb: this.state.waveformProfile?.rangeDb ?? profile?.rangeDb ?? null,
      profileInfo: fit ? { measuredAt: fit.measuredAt ?? this.state.waveformProfile?.measuredAt ?? profile?.measuredAt,
        microphone: this.state.waveformProfile?.microphone ?? profile?.microphone,
        pwm: this.state.waveformProfile?.pwm ?? profile?.pwm } : null,
    };
  }

  async status(note) {
    if (!isNote(note)) throw new Error('Choose a MIDI note from 21 to 108');
    const device = this.capable() && !this.run && !this.pending
      ? await this.request('pianoCalibrationInfo', { note }).catch(() => null) : null;
    return { device, busy: Boolean(this.run), ...this.keyStatus(note) };
  }

  async limits({ note, min, max }) {
    if (this.run || this.saving) throw new Error('Finish calibration before editing limits');
    if (!isNote(note) || !((min === null && max === null) || (isVelocity(min) && isVelocity(max) && min <= max))) {
      throw new Error('Enter an ordered minimum and maximum from 0 to 127, or use piano limits');
    }
    const limits = { ...this.state.limits };
    if (min === null) delete limits[note];
    else limits[note] = [min, max];
    if (JSON.stringify(limits[note]) === JSON.stringify(this.state.limits[note])) return;
    // Keep the old curve available for inspection until this key is recalibrated.
    const staleKeys = { ...this.state.staleKeys };
    if (this.state.profile?.keys[note]) staleKeys[note] = true;
    await this.save({ ...this.state, limits, staleKeys });
  }

  wireProfile() {
    const profile = this.state.profileStale ? null : this.state.profile;
    const limits = this.state.limits;
    if (!profile && !Object.keys(limits).length) return undefined;
    const packet = Buffer.alloc(2 + KEY_COUNT * (2 + KNOTS), 255);
    if (profile) [packet[0], packet[1]] = profile.pwm;
    for (let note = FIRST_NOTE; note < FIRST_NOTE + KEY_COUNT; note++) {
      const offset = 2 + (note - FIRST_NOTE) * (2 + KNOTS);
      const fit = this.state.staleKeys?.[note] ? null : profile?.keys[note];
      if (limits[note]) [packet[offset], packet[offset + 1]] = limits[note];
      if (fit) {
        packet.set(fit.knots, offset + 2);
      }
    }
    return packet.toString('hex');
  }

  wireWaveformProfile() {
    const profile = this.state.waveformProfile;
    if (!profile) return null;
    return encodeWaveformProfile(profile, this.state.limits);
  }

  async begin({ microphone, characterize, mode = 'loudness', selectedNote, notes, velocity }) {
    if (this.playback.freePlayKeys?.size) throw new Error('Release free-play keys before calibration');
    if (this.playback.session || this.playback.preparing || this.run || this.pending || this.saving) {
      throw new Error('Pause playback and wait for other calibration requests to finish');
    }
    if (!['loudness', 'bounceback', 'test', 'waveform', 'waveform-bounceback'].includes(mode)) {
      throw new Error('Unknown calibration mode');
    }
    if ((mode === 'waveform' || mode === 'waveform-bounceback') &&
        this.playback.device?.data.waveformCalibration !== 2) {
      throw new Error('Waveform calibration requires updated piano firmware');
    }
    const bounce = mode === 'bounceback' || mode === 'waveform-bounceback';
    const test = mode === 'test';
    if ((bounce || test) && !isVelocity(velocity)) throw new Error('Choose a valid test velocity');
    if (notes === undefined && (test || (bounce && selectedNote !== null))) notes = [selectedNote];
    if (notes !== undefined && (!Array.isArray(notes) || !notes.length || notes.length > KEY_COUNT ||
        !notes.every(isNote) || (test && notes.length !== 1))) {
      throw new Error('Choose valid MIDI notes from 21 to 108');
    }
    const run = { id: randomUUID(), keys: [], todo: [], bounce, test, waveform: mode === 'waveform',
      waveformBounce: mode === 'waveform-bounceback', velocity,
      targeted: notes !== undefined, paused: false, sequence: 0, microphone: String(microphone ?? '').slice(0, 160),
      characterize: characterize === true };
    this.run = run;
    try {
      const device = await this.request('pianoCalibrationInfo');
      if (this.run !== run) throw new Error('Calibration cancelled');
      if (!device.powered) throw new Error('Enable actuator power, pause playback and return the LCD to playback mode');
      if (!/^[01]{88}$/.test(device.enabled)) throw new Error('Invalid enabled-key map from the piano');
      this.enabled = device.enabled;
      const enabled = [...device.enabled].flatMap((bit, index) => bit === '1' ? [index + FIRST_NOTE] : []);
      const requested = new Set(notes);
      if (run.targeted && [...requested].some(note => !enabled.includes(note))) {
        throw new Error('Every selected key must have an enabled actuator');
      }
      run.notes = run.targeted ? enabled.filter(note => requested.has(note)) : enabled;
      if (!run.notes.length) throw new Error('No keys are enabled on the piano');
      if (bounce) {
        run.minimumBounceMs = device.minimumBounceMs;
        if (!Number.isInteger(run.minimumBounceMs) || run.minimumBounceMs < 3 || run.minimumBounceMs > 250) {
          throw new Error('The device did not report a valid bounceback cycle');
        }
      }
      run.pwm = [device.minPwm, device.maxPwm];
      this.renew(run);
      return { id: run.id, total: run.notes.length };
    } catch (error) {
      if (this.run === run) this.clearRun();
      throw error;
    }
  }

  getRun(id) {
    if (!this.run || this.run.id !== id) throw new Error('This calibration run has ended');
    return this.run;
  }

  async next({ id }) {
    const run = this.getRun(id);
    if (run.waveform) return this.nextWaveform(run);
    if (run.paused) return { paused: true };
    if (run.measuring || run.shot || run.recording) throw new Error('Finish the current measurement first');
    const retryAfterMs = Math.ceil(this.nextProbeAt - performance.now());
    if (retryAfterMs > 0) return { retryAfterMs };
    run.measuring = true;
    this.renew(run);
    try {
      const note = run.notes[run.keys.length];
      let shot;
      if (run.bounce) {
        run.key ??= { note, intervalMs: 0, trials: [], fastestPassMs: null, firstFailureMs: null,
          ...(run.waveformBounce ? { stage: 'scan', candidateIndex: 0, candidates: bounceWaveforms,
            passedCandidates: [] } : {}) };
        const requestedMs = run.key.intervalMs;
        const waveform = run.waveformBounce ? run.key.stage === 'scan'
          ? run.key.candidates[run.key.candidateIndex] : run.key.waveform : null;
        const reply = await this.strike(note, run.velocity, 0, requestedMs, waveform);
        shot = { requestedMs, actualMs: reply.intervalMs, phases: reply.phases,
          ...(waveform ? { waveform } : {}) };
        this.checkPwm(run, reply);
      } else {
        if (!run.test && !run.key) {
          const info = await this.request('pianoCalibrationInfo', { note });
          if (this.run !== run) throw new Error('Calibration cancelled');
          if (run.paused) return { paused: true };
          const bounds = this.state.limits[note] ?? [info.minVelocity, info.maxVelocity];
          run.key = { note, bounds, samples: [] };
          if (!bounds.every(isVelocity) || bounds[1] < bounds[0] + 2) {
            return await this.completeKey(run, [], 'Velocity limits must span at least three settings');
          }
          run.todo = [...new Set(Array.from({ length: 7 }, (_, index) =>
            Math.round(bounds[0] + (bounds[1] - bounds[0]) * index / 6)))].flatMap(velocity =>
            [{ velocity, variant: 0 }, { velocity, variant: 0 }]);
        }
        const command = run.test ? { velocity: run.velocity, variant: 0 } : run.todo[0];
        const reply = await this.strike(note, command.velocity, command.variant);
        this.checkPwm(run, reply);
        shot = { ...command, phases: reply.phases };
      }
      if (this.run !== run) throw new Error('Calibration cancelled');
      if (run.paused) return { paused: true };
      run.shot = { ...shot, token: ++run.sequence };
      return { note, index: run.keys.length + 1, total: run.notes.length, ...run.shot };
    } catch (error) {
      if (this.run === run && run.paused) return { paused: true };
      if (this.run === run) this.cancel();
      throw error;
    } finally {
      run.measuring = false;
    }
  }

  checkPwm(run, reply) {
    if (!samePwm(run.pwm, [reply.minPwm, reply.maxPwm])) {
      throw new Error('The piano PWM settings changed during calibration');
    }
  }

  async strike(note, velocity, variant = 0, intervalMs, waveform = null) {
    if (this.playback.session || this.playback.preparing?.fullSong || !isNote(note) || !isVelocity(velocity)) {
      throw new Error('Pause playback and select a valid note and velocity');
    }
    const now = performance.now();
    if (now < this.nextProbeAt) throw new Error('Wait for the previous note to release');
    this.nextProbeAt = now + PROBE_INTERVAL_MS;
    return waveform && intervalMs !== undefined
      ? this.request('pianoCalibrationWaveformBounce', { note, velocity, intervalMs, ...waveform })
      : intervalMs === undefined
      ? this.request('pianoCalibrationProbe', { note, velocity, variant })
      : this.request('pianoCalibrationBounce', { note, velocity, intervalMs });
  }

  async audition({ note, velocity }) {
    const retryAfterMs = Math.ceil(this.nextProbeAt - performance.now());
    if (!this.run && retryAfterMs > 0) await delay(retryAfterMs);
    if (this.run) throw new Error('Finish the calibration run before playing a test note');
    return this.strike(note, velocity);
  }

  async record({ id, token, db, rejection, heard, pitchHz, pitchWarning }) {
    const run = this.getRun(id);
    if (run.waveform) return this.recordWaveform(run, { token, db, rejection, pitchHz, pitchWarning });
    if (run.paused) return { paused: true };
    if (!run.shot || run.shot.token !== token) throw new Error('This measurement is no longer current');
    const pitch = {
      ...(Number.isFinite(pitchHz) && pitchHz >= 20 && pitchHz <= 5000 ? { pitchHz } : {}),
      ...(pitchWarning ? { pitchWarning: String(pitchWarning).slice(0, 120) } : {}),
    };
    if (run.waveformBounce && run.key.stage === 'scan') {
      return this.recordWaveformBounceScan(run, heard, pitch, rejection);
    }
    if (run.bounce) return this.recordBounce(run, heard, pitch, rejection);
    if (!(db === null || (Number.isFinite(db) && db >= -120 && db <= 10))) {
      throw new Error('Invalid acoustic measurement');
    }
    const { token: _, ...shot } = run.shot;
    const reading = { ...shot, db, ...pitch,
      ...(db === null ? { rejection: String(rejection ?? '').slice(0, 120) } : {}) };
    run.shot = null;
    if (run.test) {
      this.clearRun();
      return { done: true, testResult: { note: run.notes[0], ...reading } };
    }
    const key = run.key;
    key.samples.push(reading);
    run.todo.shift();
    this.renew(run);
    if (run.todo.length) return { done: false };

    const curve = fitCurve(key.samples);
    const tried = new Set(key.samples.filter(sample => sample.variant === 0).map(sample => sample.velocity));
    if (tried.size < 11) {
      let candidate;
      let largest = 1;
      for (let i = 1; i < curve.length; i++) {
        const a = curve[i - 1];
        const b = curve[i];
        const midpoint = Math.round((a.velocity + b.velocity) / 2);
        if (midpoint > a.velocity && midpoint < b.velocity && !tried.has(midpoint) && b.db - a.db > largest) {
          candidate = midpoint;
          largest = b.db - a.db;
        }
      }
      if (candidate !== undefined) {
        run.todo = [{ velocity: candidate, variant: 0 }, { velocity: candidate, variant: 0 }];
        return { done: false };
      }
    }
    if (run.characterize && curve.length >= 3 && !key.samples.some(sample => sample.variant)) {
      const velocity = curve[Math.floor(curve.length / 2)].velocity;
      run.todo = Array.from({ length: 6 }, (_, index) =>
        [{ velocity, variant: index + 1 }, { velocity, variant: index + 1 }]).flat();
      return { done: false };
    }
    const accepted = key.samples.filter(sample => sample.db !== null).length;
    const reason = usableCurve(curve) ? null : accepted === 0
      ? (key.samples.find(sample => sample.rejection)?.rejection ?? 'No accepted strikes')
      : 'Fewer than three repeatable points or less than 3 dB of dynamic range';
    return this.completeKey(run, curve, reason);
  }

  async completeKey(run, curve, reason) {
    const key = { ...run.key, curve, phaseModel: phaseModel(run.key.samples), microphone: run.microphone,
      pwm: run.pwm, measuredAt: new Date().toISOString(), outcome: reason ? 'failed' : 'measured', reason };
    run.keys.push(key);
    run.key = null;
    const attempts = { ...this.state.attempts, [key.note]: key };
    const done = run.keys.length === run.notes.length;
    run.recording = true;
    try {
      if (!done) {
        await this.save({ ...this.state, attempts });
        return { done, keyResult: key };
      }
      return await this.finishLoudness(run, attempts, key);
    } catch (error) {
      if (this.run === run) this.clearRun();
      throw error;
    } finally {
      run.recording = false;
    }
  }

  async finishLoudness(run, attempts, key) {
    const next = { ...this.state, attempts };
    const existing = !next.profileStale && next.profile;
    const usable = run.keys.filter(entry => entry.outcome === 'measured');
    let profile;
    let error;
    let applied = [];
    if (usable.length && run.targeted && existing) {
      if (!samePwm(existing.pwm, run.pwm) || existing.microphone !== run.microphone) {
        error = 'Measurements saved. Use the original microphone and PWM settings or run all enabled keys.';
      } else {
        const keys = { ...existing.keys };
        for (const entry of usable) {
          if (!coversRange(entry.curve, existing.rangeDb)) {
            attempts[entry.note] = { ...entry, outcome: 'failed', reason: 'Curve does not cover the active loudness range' };
            continue;
          }
          keys[entry.note] = profileKey(entry, existing.rangeDb);
          applied.push(entry.note);
        }
        if (applied.length) profile = { ...existing, keys };
      }
    } else if (usable.length) {
      try {
        profile = normalizedProfile(usable, run.pwm, run.microphone);
        applied = usable.map(entry => entry.note);
      } catch (failure) {
        error = failure.message;
      }
    }
    if (profile) {
      next.profile = profile;
      next.profileStale = false;
      next.staleKeys = run.targeted && existing ? { ...next.staleKeys } : {};
      for (const note of applied) {
        attempts[note] = { ...attempts[note], outcome: 'calibrated' };
        delete next.staleKeys[note];
      }
    }
    if (error) {
      for (const entry of usable) attempts[entry.note] = { ...entry, reason: error };
    }
    const failed = run.keys.filter(entry => attempts[entry.note].outcome === 'failed').map(entry => entry.note);
    next.lastRun = { microphone: run.microphone, pwm: run.pwm, notes: run.notes, failed, applied, error };
    try {
      await this.save(next);
    } finally {
      if (this.run === run) this.clearRun();
    }
    return { done: true, keyResult: attempts[key.note], failed, applied, error, rangeDb: next.profile?.rangeDb };
  }

  async nextWaveform(run) {
    if (run.paused) return { paused: true };
    if (run.measuring || run.shot || run.recording) throw new Error('Finish the current measurement first');
    const retryAfterMs = Math.ceil(this.nextProbeAt - performance.now());
    if (retryAfterMs > 0) return { retryAfterMs };
    run.measuring = true;
    this.renew(run);
    try {
      const note = run.notes[run.keys.length];
      if (!run.key) {
        run.key = { note, stage: 'setup', samples: [] };
        run.todo = fixedSettings.flatMap(fixed => [
          { velocity: 0, waveform: { ...fixed, velocityPwm: 0, velocityMs: 1 } },
          { velocity: 127, waveform: { ...fixed, velocityPwm: 140, velocityMs: 50 } },
        ]).flatMap(candidate => [candidate, candidate]);
      }
      const command = run.todo[0];
      const waveform = command.waveform;
      const now = performance.now();
      if (now < this.nextProbeAt) return { retryAfterMs: Math.ceil(this.nextProbeAt - now) };
      this.nextProbeAt = now + PROBE_INTERVAL_MS;
      const reply = await this.request('pianoCalibrationWaveformProbe', { note, velocity: command.velocity, ...waveform });
      this.checkPwm(run, reply);
      if (this.run !== run) throw new Error('Calibration cancelled');
      if (run.paused) return { paused: true };
      run.shot = { ...command, phases: reply.phases, token: ++run.sequence };
      return { note, index: run.keys.length + 1, total: run.notes.length, ...run.shot };
    } catch (error) {
      if (this.run === run && run.paused) return { paused: true };
      if (this.run === run) this.cancel();
      throw error;
    } finally {
      run.measuring = false;
    }
  }

  async recordWaveform(run, { token, db, rejection, pitchHz, pitchWarning }) {
    if (run.paused) return { paused: true };
    if (!run.shot || run.shot.token !== token) throw new Error('This measurement is no longer current');
    if (!(db === null || (Number.isFinite(db) && db >= -120 && db <= 10))) {
      throw new Error('Invalid acoustic measurement');
    }
    const { token: _, ...shot } = run.shot;
    run.key.samples.push({ ...shot, db, ...(db === null ? { rejection: String(rejection ?? '').slice(0, 120) } : {}),
      ...(Number.isFinite(pitchHz) ? { pitchHz } : {}),
      ...(pitchWarning ? { pitchWarning: String(pitchWarning).slice(0, 120) } : {}) });
    run.shot = null;
    run.todo.shift();
    this.renew(run);
    if (run.todo.length) return { done: false };
    const key = run.key;
    if (key.stage === 'setup') {
      const pairs = pairedCandidates(key.samples);
      const usableSettings = [];
      for (const fixed of fixedSettings) {
        const low = pairs.find(point => point.waveform.surgePwm === fixed.surgePwm &&
          point.waveform.velocityPwm === 0);
        const high = pairs.find(point => point.waveform.surgePwm === fixed.surgePwm &&
          point.waveform.velocityPwm === 140);
        if (low || high) usableSettings.push(fixed);
      }
      if (!usableSettings.length) return this.completeWaveformKey(run, [],
        'No repeatable surge and hold setting was detected');
      key.fixedOptions = usableSettings;
      key.stage = 'curve';
      key.setupCount = key.samples.length;
      run.todo = usableSettings.flatMap(fixed => waveformVelocities.flatMap(velocityPwm =>
        [1, 50].map(velocityMs => ({
          velocity: Math.round(velocityPwm * 127 / 140),
          waveform: { ...fixed, velocityPwm, velocityMs },
        })))).flatMap(candidate => [candidate, candidate]);
      return { done: false };
    }
    const candidates = pairedCandidates(key.samples);
    const levels = candidates.map(point => point.db);
    const range = levels.length ? [Math.min(...levels), Math.max(...levels)] : null;
    return this.completeWaveformKey(run, candidates, !range || candidates.length < 3 || range[1] - range[0] < 3
      ? 'Fewer than three repeatable waveforms or less than 3 dB of dynamic range' : null);
  }

  async completeWaveformKey(run, candidates, reason) {
    const key = { ...run.key, candidates, low: candidates.length ? Math.min(...candidates.map(x => x.db)) : null,
      high: candidates.length ? Math.max(...candidates.map(x => x.db)) : null,
      measuredAt: new Date().toISOString(), microphone: run.microphone, pwm: run.pwm,
      outcome: reason ? 'failed' : 'measured', reason };
    run.keys.push(key);
    run.key = null;
    const attempts = { ...this.state.attempts, [key.note]: key };
    const done = run.keys.length === run.notes.length;
    run.recording = true;
    try {
      if (!done) {
        await this.save({ ...this.state, attempts });
        return { done: false, keyResult: key };
      }
      const previous = this.state.waveformProfile?.keys ?? {};
      const keys = run.targeted ? { ...previous } : Object.fromEntries(Object.entries(previous)
        .filter(([, entry]) => entry.bounce)
        .map(([note, entry]) => [note, { bounce: entry.bounce }]));
      for (const entry of run.keys) {
        if (entry.outcome === 'measured') keys[entry.note] = { ...keys[entry.note], ...entry };
      }
      const acousticKeys = Object.values(keys).filter(entry => entry.candidates?.length &&
        Number.isFinite(entry.low) && Number.isFinite(entry.high));
      const shared = sharedWaveformRange(acousticKeys);
      const covered = new Set(shared.covered);
      for (const [note, entry] of Object.entries(keys)) {
        if (!entry.candidates?.length) continue;
        const range = covered.has(Number(note)) ? shared.range : [entry.low, entry.high];
        const points = chooseWaveformPoints(entry.candidates, range);
        keys[note] = { ...entry, points, curve: points.map((point, index) => ({
          velocity: Math.round(index * 127 / (KNOTS - 1)),
          db: range[0] + (range[1] - range[0]) * index / (KNOTS - 1),
        })), outsideSharedRange: !covered.has(Number(note)), outcome: 'calibrated' };
      }
      const applied = run.keys.filter(entry => entry.outcome === 'measured').map(entry => entry.note);
      for (const note of applied) attempts[note] = keys[note];
      const failed = run.keys.filter(entry => entry.outcome === 'failed').map(entry => entry.note);
      const next = { ...this.state, attempts,
        waveformProfile: Object.keys(keys).length ? { keys, rangeDb: shared.range,
          microphone: run.microphone, pwm: run.pwm, measuredAt: new Date().toISOString() } : null,
        lastRun: { notes: run.notes, failed, applied, sharedRange: shared.range,
          outsideSharedRange: acousticKeys.filter(entry => !covered.has(entry.note)).map(entry => entry.note),
          microphone: run.microphone, pwm: run.pwm, error: null } };
      await this.save(next);
      return { done: true, keyResult: attempts[key.note], failed, applied, rangeDb: shared.range,
        outsideSharedRange: next.lastRun.outsideSharedRange };
    } finally {
      run.recording = false;
      if (done && this.run === run) this.clearRun();
    }
  }

  recordWaveformBounceScan(run, heard, pitch, rejection) {
    if (!run.shot || ![true, false, null].includes(heard)) throw new Error('Invalid bounceback measurement');
    const key = run.key;
    key.trials.push({ ...run.shot, candidateIndex: key.candidateIndex, heard, ...pitch,
      ...(heard === null && rejection ? { rejection: String(rejection).slice(0, 120) } : {}) });
    run.shot = null;
    this.renew(run);
    const trials = key.trials.filter(trial => trial.candidateIndex === key.candidateIndex);
    const passes = trials.filter(trial => trial.heard === true).length;
    const failures = trials.filter(trial => trial.heard === false).length;
    if (passes < 2 && failures < 2 && trials.length < 3) return { done: false };
    if (passes >= 2) key.passedCandidates.push(key.candidateIndex);
    key.candidateIndex++;
    if (key.candidateIndex < key.candidates.length) return { done: false };
    key.stage = 'interval';
    key.candidateIndex = key.passedCandidates.at(-1) ?? 0;
    key.waveform = key.candidates[key.candidateIndex];
    key.intervalMs = 0;
    key.trials = [];
    run.minimumBounceMs = key.waveform.surgeMs + key.waveform.velocityMs + 3;
    return { done: false };
  }

  async recordBounce(run, heard, pitch, rejection) {
    if (!run.shot || ![true, false, null].includes(heard)) throw new Error('Invalid bounceback measurement');
    const key = run.key;
    const { token: _, ...shot } = run.shot;
    key.trials.push({ ...shot, heard, ...pitch,
      ...(heard === null && rejection ? { rejection: String(rejection).slice(0, 120) } : {}) });
    run.shot = null;
    this.renew(run);
    const trials = key.trials.filter(trial => trial.requestedMs === key.intervalMs);
    const passes = trials.filter(trial => trial.heard === true);
    const failures = trials.filter(trial => trial.heard === false);
    if (passes.length < 2 && failures.length < 2 && trials.length < 3) return { done: false };

    let outcome;
    if (key.intervalMs === 0) {
      if (passes.length >= 2) key.intervalMs = 250;
      else outcome = 'reference-inconclusive';
    } else if (passes.length >= 2) {
      key.fastestPassMs = key.intervalMs;
      key.observedPassMs = Math.max(...passes.map(trial => trial.actualMs));
      if (key.intervalMs === run.minimumBounceMs) outcome = 'floor-reached';
      else if (key.firstFailureMs !== null) {
        if (key.fastestPassMs - key.firstFailureMs <= 3) outcome = 'bracketed';
        else key.intervalMs = Math.floor((key.fastestPassMs + key.firstFailureMs) / 2);
      } else {
        const intervals = [200, 160, 130, 105, 85, 70, 58, 48, 40, 35, run.minimumBounceMs];
        key.intervalMs = intervals.find(interval => interval < key.intervalMs && interval >= run.minimumBounceMs);
      }
    } else if (failures.length >= 2) {
      key.firstFailureMs = key.intervalMs;
      if (key.fastestPassMs === null) outcome = 'no-passing-pair';
      else if (key.fastestPassMs - key.firstFailureMs <= 3) outcome = 'bracketed';
      else key.intervalMs = Math.floor((key.fastestPassMs + key.firstFailureMs) / 2);
    } else {
      outcome = 'measurement-inconclusive';
    }
    if (!outcome) return { done: false };

    const { intervalMs, ...result } = key;
    const keyResult = { ...result, outcome, velocity: run.velocity, microphone: run.microphone,
      pwm: run.pwm, measuredAt: new Date().toISOString() };
    run.keys.push(keyResult);
    run.key = null;
    if (run.keys.length < run.notes.length) return { done: false, keyResult };
    const bounceback = { ...this.state.bounceback, ...Object.fromEntries(run.keys.map(entry => [entry.note, entry])) };
    let waveformProfile = this.state.waveformProfile;
    if (run.waveformBounce) {
      const keys = { ...waveformProfile?.keys };
      for (const entry of run.keys) {
        if (!['bracketed', 'floor-reached'].includes(entry.outcome)) continue;
        keys[entry.note] = { ...keys[entry.note], bounce: entry.waveform };
      }
      waveformProfile = { ...waveformProfile, keys };
    }
    try {
      await this.save({ ...this.state, bounceback, waveformProfile });
    } finally {
      if (this.run === run) this.clearRun();
    }
    return { done: true, keyResult, outcomes: run.keys.map(entry => ({ note: entry.note, outcome: entry.outcome })) };
  }

}

module.exports = { AcousticCalibration, fitCurve, normalizedProfile };
