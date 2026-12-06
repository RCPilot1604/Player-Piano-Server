const { mkdir, readFile, writeFile, rename, unlink } = require('node:fs/promises');
const { dirname } = require('node:path');
const { randomUUID } = require('node:crypto');

const FIRST_NOTE = 21;
const KEY_COUNT = 88;
const KNOTS = 9;
const VERSION = 1;
const PROBE_INTERVAL_MS = 800;
const isVelocity = value => Number.isInteger(value) && value >= 0 && value <= 127;
const isNote = note => Number.isInteger(note) && note >= FIRST_NOTE && note < FIRST_NOTE + KEY_COUNT;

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
  const unusable = keys.filter(({ curve }) => curve.length < 3 || curve.at(-1).db - curve[0].db < 3);
  if (unusable.length) {
    throw new Error('No repeatable loudness range for MIDI notes ' + unusable.map(key => key.note).join(', '));
  }
  const low = Math.max(...keys.map(key => key.curve[0].db));
  const high = Math.min(...keys.map(key => key.curve.at(-1).db));
  if (high - low < 3) throw new Error('The measured keys share less than 3 dB of usable dynamic range');
  return {
    metric: 'k-weighted-100ms-dbfs-v1', measuredAt: new Date().toISOString(), microphone, pwm,
    rangeDb: [low, high], keys: Object.fromEntries(keys.map(key => [key.note, {
      ...key, knots: Array.from({ length: KNOTS }, (_, index) =>
        inverse(key.curve, low + (high - low) * index / (KNOTS - 1))),
    }])),
  };
}

class AcousticCalibration {
  constructor(playback, file) {
    this.playback = playback;
    this.file = file;
    this.state = { version: VERSION, limits: {}, profile: null, lastRun: null };
    this.pending = null;
    this.run = null;
    this.requestId = 0;
    this.nextProbeAt = 0;
    this.saving = false;
  }

  async load() {
    try {
      const state = JSON.parse(await readFile(this.file, 'utf8'));
      if (state.version !== VERSION || !state.limits || typeof state.limits !== 'object') {
        throw new Error('Unsupported acoustic calibration file');
      }
      this.state = state;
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
    if (probe && this.playback.freePlayKeys?.size) throw new Error('Release free-play keys before calibration');
    const socket = this.playback.device;
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending = null;
        socket.emit('pianoCalibrationCancel', { v: VERSION, id });
        reject(new Error('No reply from the piano'));
      }, 2500);
      this.pending = { id, socket, timeout, resolve, reject, probe };
      socket.emit(name, { v: VERSION, id, ...fields });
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
    this.cancel();
  }

  cancel() {
    if (this.pending) {
      const { socket, id, timeout, reject } = this.pending;
      this.pending = null;
      clearTimeout(timeout);
      socket.emit('pianoCalibrationCancel', { v: VERSION, id });
      reject(new Error('Calibration cancelled'));
    }
    this.clearRun();
  }

  clearRun() {
    clearTimeout(this.run?.timeout);
    this.run = null;
  }

  renew(run) {
    clearTimeout(run.timeout);
    run.timeout = setTimeout(() => this.cancel(), 30000);
    run.timeout.unref();
  }

  async status(note) {
    if (!isNote(note)) throw new Error('Choose a MIDI note from 21 to 108');
    const device = this.capable() && !this.run && !this.pending
      ? await this.request('pianoCalibrationInfo', { note }) : null;
    return {
      device, busy: Boolean(this.run), limits: this.state.limits[note] ?? null,
      calibrated: Boolean(!this.state.profileStale && this.state.profile?.keys[note]),
      stale: Boolean(this.state.profileStale && this.state.profile?.keys[note]),
      bounceback: this.state.bounceback?.[note] ?? null,
      rangeDb: this.state.profile?.rangeDb ?? null,
    };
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
    // Preserve the measured profile for inspection. Bypass it if its shared range no longer applies.
    await this.save({ ...this.state, limits, profileStale: true });
  }

  wireProfile() {
    const profile = this.state.profileStale ? null : this.state.profile;
    const limits = this.state.limits;
    if (!profile && !Object.keys(limits).length) return undefined;
    const packet = Buffer.alloc(2 + KEY_COUNT * (2 + KNOTS), 255);
    if (profile) [packet[0], packet[1]] = profile.pwm;
    for (let note = FIRST_NOTE; note < FIRST_NOTE + KEY_COUNT; note++) {
      const offset = 2 + (note - FIRST_NOTE) * (2 + KNOTS);
      const fit = profile?.keys[note];
      if (limits[note]) [packet[offset], packet[offset + 1]] = limits[note];
      if (fit) {
        packet.set(fit.knots, offset + 2);
      }
    }
    return packet.toString('hex');
  }

  async begin({ microphone, characterize, mode, selectedNote, velocity }) {
    if (this.playback.freePlayKeys?.size) throw new Error('Release free-play keys before calibration');
    if (this.playback.session || this.run || this.pending || this.saving) {
      throw new Error('Pause playback and wait for other calibration requests to finish');
    }
    const bounce = mode === 'bounceback';
    if (bounce && (!isVelocity(velocity) || (selectedNote !== null && !isNote(selectedNote)))) {
      throw new Error('Choose a MIDI note and bounceback test velocity');
    }
    const run = { id: randomUUID(), keys: [], todo: [], bounce, velocity, microphone: String(microphone ?? '').slice(0, 160),
      characterize: characterize === true };
    this.run = run;
    try {
      const device = await this.request('pianoCalibrationInfo');
      if (!device.powered) throw new Error('Enable actuator power, pause playback and return the LCD to playback mode');
      if (!/^[01]{88}$/.test(device.enabled)) throw new Error('Invalid enabled-key map from the piano');
      run.notes = [...device.enabled].flatMap((enabled, index) => enabled === '1' ? [index + FIRST_NOTE] : []);
      if (!run.notes.length) throw new Error('No keys are enabled on the piano');
      if (bounce) {
        if (selectedNote !== null) run.notes = run.notes.filter(note => note === selectedNote);
        if (!run.notes.length) throw new Error('The selected key has no enabled actuator');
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
    if (run.bounce) return this.nextBounce(run);
    if (run.measuring || run.shot) throw new Error('Submit the current measurement before requesting another');
    run.measuring = true;
    this.renew(run);
    try {
      if (!run.key) {
        const note = run.notes[run.keys.length];
        const info = await this.request('pianoCalibrationInfo', { note });
        const bounds = this.state.limits[note] ?? [info.minVelocity, info.maxVelocity];
        if (!bounds.every(isVelocity) || bounds[1] < bounds[0] + 2) {
          throw new Error('MIDI note ' + note + ' needs a calibration range spanning at least three velocities');
        }
        run.key = { note, bounds, samples: [] };
        run.todo = [...new Set(Array.from({ length: 7 }, (_, index) =>
          Math.round(bounds[0] + (bounds[1] - bounds[0]) * index / 6)))].flatMap(velocity =>
          [{ velocity, variant: 0 }, { velocity, variant: 0 }]);
      }
      const shot = run.todo.shift();
      const phases = await this.strike(run.key.note, shot.velocity, shot.variant);
      if (this.run !== run) throw new Error('Calibration cancelled');
      if (phases.minPwm !== run.pwm[0] || phases.maxPwm !== run.pwm[1]) {
        throw new Error('The piano PWM settings changed during calibration');
      }
      run.shot = { ...shot, phases: phases.phases };
      return { note: run.key.note, index: run.keys.length + 1, total: run.notes.length, ...run.shot };
    } catch (error) {
      if (this.run === run) this.cancel();
      throw error;
    } finally {
      run.measuring = false;
    }
  }

  async strike(note, velocity, variant = 0, intervalMs) {
    if (this.playback.session || !isNote(note) || !isVelocity(velocity)) {
      throw new Error('Pause playback and select a valid note and velocity');
    }
    const now = performance.now();
    if (now < this.nextProbeAt) throw new Error('Wait for the previous note to release');
    this.nextProbeAt = now + PROBE_INTERVAL_MS;
    return intervalMs === undefined
      ? this.request('pianoCalibrationProbe', { note, velocity, variant })
      : this.request('pianoCalibrationBounce', { note, velocity, intervalMs });
  }

  audition({ note, velocity }) {
    if (this.run) throw new Error('Finish the calibration run before playing a test note');
    return this.strike(note, velocity);
  }

  async record({ id, db, rejection, heard }) {
    const run = this.getRun(id);
    if (run.bounce) return this.recordBounce(run, heard);
    if (!run.shot || !(db === null || (Number.isFinite(db) && db >= -120 && db <= 10))) {
      throw new Error('Invalid acoustic measurement');
    }
    const key = run.key;
    key.samples.push({ ...run.shot, db, ...(db === null ? { rejection: String(rejection ?? '').slice(0, 100) } : {}) });
    run.shot = null;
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
    run.keys.push({ ...key, curve, phaseModel: phaseModel(key.samples) });
    run.key = null;
    if (run.keys.length < run.notes.length) return { done: false };

    let profile;
    let error;
    try {
      profile = normalizedProfile(run.keys, run.pwm, run.microphone);
    } catch (failure) {
      error = failure.message;
    }
    const lastRun = error ? { microphone: run.microphone, pwm: run.pwm, keys: run.keys, error } : null;
    try {
      await this.save(profile ? { ...this.state, profile, profileStale: false, lastRun } : { ...this.state, lastRun });
    } finally {
      if (this.run === run) this.clearRun();
    }
    return { done: true, error, rangeDb: profile?.rangeDb };
  }
  async nextBounce(run) {
    if (run.measuring || run.shot) throw new Error('Submit the current bounceback result first');
    run.measuring = true;
    this.renew(run);
    try {
      if (!run.key) {
        run.key = { note: run.notes[run.keys.length], intervalMs: 0, trials: [], fastestPassMs: null,
          firstFailureMs: null };
      }
      const key = run.key;
      const reply = await this.strike(key.note, run.velocity, 0, key.intervalMs);
      if (this.run !== run) throw new Error('Calibration cancelled');
      if (reply.minPwm !== run.pwm[0] || reply.maxPwm !== run.pwm[1]) {
        throw new Error('The piano PWM settings changed during calibration');
      }
      run.shot = { requestedMs: key.intervalMs, actualMs: reply.intervalMs, phases: reply.phases };
      return { note: key.note, index: run.keys.length + 1, total: run.notes.length, ...run.shot };
    } catch (error) {
      if (this.run === run) this.cancel();
      throw error;
    } finally {
      run.measuring = false;
    }
  }

  async recordBounce(run, heard) {
    if (!run.shot || ![true, false, null].includes(heard)) throw new Error('Invalid bounceback measurement');
    const key = run.key;
    key.trials.push({ ...run.shot, heard });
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
    try {
      await this.save({ ...this.state, bounceback });
    } finally {
      if (this.run === run) this.clearRun();
    }
    return { done: true, keyResult, outcomes: run.keys.map(entry => ({ note: entry.note, outcome: entry.outcome })) };
  }

}

module.exports = { AcousticCalibration, fitCurve, normalizedProfile };
