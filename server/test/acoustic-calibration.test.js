const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { AcousticCalibration, fitCurve, normalizedProfile } = require('../acoustic-calibration');
const { start } = require('../main');

const enabled = '0'.repeat(39) + '1' + '0'.repeat(48);
const info = { powered: true, enabled, minVelocity: 32, maxVelocity: 112, minPwm: 0, maxPwm: 140,
  minimumBounceMs: 33 };
const phases = [[255, 10, 10], [82, 35, 35], [127, 305, 305]];

test('fits repeatable samples, pools inversions and normalizes only the shared range', () => {
  const curve = fitCurve([[-48, -48], [-36, -36], [-39, -39], [-32, -20], [-20, -20]]
    .flatMap((pair, i) => pair.map(db => ({ velocity: 20 + i * 20, variant: 0, db }))));
  assert.deepEqual(curve.map(point => point.db), [-48, -37.5, -37.5, -20]);
  const offset = curve.map(point => ({ ...point, db: point.db + 8 }));
  const profile = normalizedProfile([{ note: 60, curve }, { note: 61, curve: offset }], [0, 140], 'test mic');
  assert.deepEqual(profile.rangeDb, [-40, -20]);
  assert.equal(profile.keys[60].knots.length, 9);
  assert.ok(profile.keys[60].knots[4] > profile.keys[61].knots[4]);
  assert.throws(() => normalizedProfile([{ note: 60, curve: [] }], [0, 140], 'test mic'), /60/);
});

test('bounceback sweep brackets a mock mechanical failure and persists results', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-bounce-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const testFile = path.join(directory, 'nested', 'acoustic-calibration.json');
  const playback = { device: { data: { acousticCalibration: 1 } } };
  const calibration = new AcousticCalibration(playback, testFile);
  playback.device.emit = (name, request) => {
    if (name === 'pianoCalibrationCancel') return;
    setImmediate(() => calibration.reply(playback.device, {
      v: 1, id: request.id, ...info, phases, intervalMs: request.intervalMs,
    }));
  };
  const { id, total } = await calibration.begin({ mode: 'bounceback', selectedNote: 60, velocity: 90 });
  assert.equal(total, 1);
  let result;
  for (let shot = 0; shot < 40 && !result?.done; shot++) {
    calibration.nextProbeAt = 0;
    const { actualMs, token } = await calibration.next({ id });
    result = await calibration.record({ id, token, heard: actualMs === 0 || actualMs >= 59,
      pitchHz: 277.18, pitchWarning: 'Pitch estimate differs (MIDI 61)' });
  }
  assert.equal(result.keyResult.outcome, 'bracketed');
  assert.equal(result.keyResult.trials[0].pitchWarning, 'Pitch estimate differs (MIDI 61)');
  assert.ok(result.keyResult.fastestPassMs >= 59 && result.keyResult.fastestPassMs <= 61);
  assert.ok(result.keyResult.firstFailureMs >= 56 && result.keyResult.firstFailureMs < 59);
  const restored = new AcousticCalibration(playback, testFile);
  await restored.load();
  assert.equal(restored.state.bounceback[60].observedPassMs, result.keyResult.observedPassMs);
});

test('live HTTP panel, calibration probe and manual persistence use the capable device', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-acoustic-test-'));
  const database = path.join(directory, 'db.json');
  const app = await start({ host: '127.0.0.1', httpPort: 0, socketPort: 0, database, midiDirectory: directory, logger: false });
  const socketUrl = 'http://127.0.0.1:' + app.socketPort;
  const origin = 'http://127.0.0.1:' + app.httpPort;
  const api = origin + '/api/calibration/';
  const options = { transports: ['websocket'], reconnection: false };
  const piano = io(socketUrl, { ...options, autoConnect: false, extraHeaders: { 'X-Forwarded-For': '192.0.2.50' } });
  const browser = io(socketUrl, options);
  t.after(async () => {
    browser.disconnect();
    piano.disconnect();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const reply = (data, fields) => piano.emit('deviceCalibration', { v: 1, id: data.id, ...fields });
  piano.on('pianoIdentify', () => piano.emit('deviceHello', { v: 1, acousticCalibration: 1, freePlay: true }));
  piano.on('pianoCalibrationInfo', data => reply(data, { ...info, note: data.note }));
  piano.on('pianoCalibrationProbe', data => {
    assert.equal(data.note, 60);
    assert.equal(data.velocity, 70);
    reply(data, { minPwm: 0, maxPwm: 140, phases });
  });
  const offlineOta = await fetch(api + 'ota', { redirect: 'manual' });
  assert.equal(offlineOta.status, 503);
  assert.match((await offlineOta.json()).message, /Connect the ESP32/);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('No device welcome')), 2500);
    piano.once('deviceWelcome', () => { clearTimeout(timeout); resolve(); });
    piano.connect();
  });
  const ota = await fetch(api + 'ota', { redirect: 'manual' });
  assert.equal(ota.status, 302);
  assert.equal(ota.headers.get('location'), 'https://127.0.0.1:8443/');
  assert.equal(ota.headers.get('cache-control'), 'no-store');
  await ota.text();
  const post = (route, body) => fetch(api + route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const page = await fetch(origin + '/calibration');
  assert.match(page.headers.get('content-type'), /text\/html/);
  const markup = await page.text();
  assert.match(markup, /Bounceback limit/);
  assert.match(markup, /href="https:\/\/192\.168\.0\.136:8443\/"[^>]*>OTA Upload<\/a>/);
  assert.match(markup, /<a class="masthead-button" id="keyboard-link" href="\/">Keyboard<\/a>/);
  assert.equal((await fetch(origin + '/calibration/meter.js')).status, 200);
  assert.equal((await fetch(origin + '/calibration/pitch.js')).status, 200);
  const theme = await fetch(origin + '/calibration/player-theme.css');
  assert.match(await theme.text(), /--walnut-veneer/);
  const veneer = await fetch(origin + '/calibration/walnut-veneer.webp');
  assert.equal(veneer.headers.get('content-type'), 'image/webp');
  assert.equal(Buffer.from(await veneer.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
  const dashboard = await (await fetch(api + 'dashboard')).json();
  assert.equal(dashboard.keys.length, 88);
  assert.deepEqual(dashboard.keys.find(key => key.note === 60),
    { note: 60, enabled: true, status: 'untested', active: false });
  assert.equal((await post('limits', { note: 60, min: 30, max: 110 })).status, 201);
  const status = await (await fetch(api + 'status/60')).json();
  assert.deepEqual(status.limits, [30, 110]);
  assert.equal(status.device.enabled[39], '1');
  const freePlayKey = pressed => browser.timeout(2500).emitWithAck('freePlayKey', { note: 60, pressed });
  assert.deepEqual(await freePlayKey(true), { ok: true });
  const blockedRun = await post('begin', {});
  assert.equal(blockedRun.ok, false);
  assert.match((await blockedRun.json()).message, /Release free-play keys/);
  assert.deepEqual(await freePlayKey(false), { ok: true });
  const run = await (await post('begin', {})).json();
  assert.ok(run.id);
  assert.deepEqual(await freePlayKey(true), { ok: false, error: 'Finish piano calibration before using free play' });
  const paused = await post('control', { id: run.id, paused: true });
  assert.equal((await paused.json()).paused, true);
  assert.deepEqual(await (await post('next', { id: run.id })).json(), { paused: true });
  assert.equal((await post('stop', { id: run.id })).ok, true);
  const audition = await post('audition', { note: 60, velocity: 70 });
  assert.deepEqual((await audition.json()).phases, phases);
  const stored = new AcousticCalibration({}, path.join(directory, 'acoustic-calibration.json'));
  await stored.load();
  const wire = Buffer.from(stored.wireProfile(), 'hex');
  assert.deepEqual([...wire.subarray(2 + 39 * 11, 2 + 39 * 11 + 3)], [30, 110, 255]);
});

test('pausing cancels the active device strike and retries the same shot with a fresh token', async () => {
  const playback = { device: { data: { acousticCalibration: 1 } } };
  const calibration = new AcousticCalibration(playback, null);
  const probes = [];
  const cancelled = [];
  playback.device.emit = (name, request) => {
    if (name === 'pianoCalibrationCancel') cancelled.push(request.id);
    else if (name === 'pianoCalibrationProbe') probes.push(request);
    else calibration.reply(playback.device, { v: 1, id: request.id, ...info });
  };
  const { id } = await calibration.begin({ notes: [60] });
  const pending = calibration.next({ id });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes.length, 1);
  calibration.control({ id, paused: true });
  assert.deepEqual(await pending, { paused: true });
  assert.deepEqual(cancelled, [probes[0].id]);
  assert.deepEqual(await calibration.next({ id }), { paused: true });
  assert.ok(calibration.control({ id, paused: false }).retryAfterMs > 0);
  calibration.nextProbeAt = 0;
  const retry = calibration.next({ id });
  calibration.reply(playback.device, { v: 1, id: probes[0].id, ...info, phases });
  calibration.reply(playback.device, { v: 1, id: probes[1].id, ...info, phases });
  const shot = await retry;
  assert.equal(shot.velocity, probes[0].velocity);
  calibration.control({ id, paused: true });
  calibration.control({ id, paused: false });
  calibration.nextProbeAt = 0;
  const replay = calibration.next({ id });
  calibration.reply(playback.device, { v: 1, id: probes[2].id, ...info, phases });
  const next = await replay;
  assert.equal(next.velocity, shot.velocity);
  await assert.rejects(calibration.record({ id, token: shot.token, db: -40, pitchHz: 261.63 }), /no longer current/);
  assert.deepEqual(await calibration.record({ id, token: next.token, db: -40, pitchHz: 277.18,
    pitchWarning: 'Pitch estimate differs (MIDI 61)' }), { done: false });
  assert.equal(calibration.run.key.samples[0].db, -40);
  assert.equal(calibration.run.key.samples[0].pitchWarning, 'Pitch estimate differs (MIDI 61)');
  calibration.cancel();
});

test('bulk and targeted sweeps persist failures, recover repaired keys, and preserve unrelated lookups', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-targeted-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'acoustic-calibration.json');
  const playback = { device: { data: { acousticCalibration: 1 } } };
  const calibration = new AcousticCalibration(playback, file);
  const played = new Set();
  playback.device.emit = (name, request) => {
    if (name === 'pianoCalibrationProbe') played.add(request.note);
    calibration.reply(playback.device, { v: 1, id: request.id, ...info, phases,
      enabled: '0'.repeat(39) + '111' + '0'.repeat(46) });
  };
  async function sweep(notes, broken = null, microphone = 'test mic') {
    played.clear();
    const { id } = await calibration.begin({ notes, microphone });
    let result;
    for (let index = 0; index < 100 && !result?.done; index++) {
      calibration.nextProbeAt = 0;
      const shot = await calibration.next({ id });
      result = await calibration.record({ id, token: shot.token, ...(shot.note === broken ?
        { db: null, rejection: 'No clear piano pitch' } :
        { db: -60 + shot.velocity / 4 }) });
    }
    assert.ok(result?.done);
    return result;
  }
  await assert.rejects(calibration.begin({ notes: [65] }), /enabled actuator/);
  const first = await sweep([60, 61, 60], 61);
  assert.deepEqual([...played], [60, 61]);
  assert.deepEqual(first.applied, [60]);
  assert.deepEqual(first.failed, [61]);
  assert.equal(calibration.keyStatus(61).status, 'failed');
  assert.equal(calibration.keyStatus(61).attempt.reason, 'No clear piano pitch');
  assert.equal(calibration.keyStatus(62).status, 'untested');
  const before = calibration.state.profile.keys[60];
  const differentMic = await sweep([61], null, 'different mic');
  assert.deepEqual(differentMic.applied, []);
  assert.equal(calibration.keyStatus(61).status, 'measured');
  const recovered = await sweep([61]);
  assert.deepEqual([...played], [61]);
  assert.deepEqual(recovered.applied, [61]);
  assert.deepEqual(calibration.state.profile.keys[60], before);
  const failedRetry = await sweep([61], 61);
  assert.deepEqual(failedRetry.failed, [61]);
  assert.equal(calibration.keyStatus(61).calibrated, true);
  const restored = new AcousticCalibration(playback, file);
  await restored.load();
  assert.equal(restored.keyStatus(61).status, 'failed');
  assert.deepEqual(restored.state.profile.keys[60], before);
  await restored.limits({ note: 60, min: 40, max: 112 });
  assert.equal(restored.keyStatus(60).status, 'stale');
  assert.equal(restored.keyStatus(61).calibrated, true);
  const packet = Buffer.from(restored.wireProfile(), 'hex');
  assert.equal(packet[2 + 39 * 11 + 2], 255);
  assert.notEqual(packet[2 + 40 * 11 + 2], 255);
});

test('individual microphone test returns diagnostics without changing a stored calibration', async () => {
  const playback = { device: { data: { acousticCalibration: 1 } } };
  const calibration = new AcousticCalibration(playback, null);
  playback.device.emit = (name, request) => {
    calibration.reply(playback.device, { v: 1, id: request.id, ...info, phases });
  };
  const { id } = await calibration.begin({ mode: 'test', notes: [60], velocity: 70 });
  const shot = await calibration.next({ id });
  const result = await calibration.record({ id, token: shot.token, db: -37, pitchHz: 277.18,
    pitchWarning: 'Pitch estimate differs (MIDI 61)' });
  assert.equal(result.testResult.velocity, 70);
  assert.equal(result.testResult.db, -37);
  assert.equal(result.testResult.pitchHz, 277.18);
  assert.equal(result.testResult.pitchWarning, 'Pitch estimate differs (MIDI 61)');
  assert.equal(calibration.run, null);
  assert.equal(calibration.state.profile, null);
});
