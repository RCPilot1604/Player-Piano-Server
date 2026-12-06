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
    const { actualMs } = await calibration.next({ id });
    result = await calibration.record({ id, heard: actualMs === 0 || actualMs >= 59 });
  }
  assert.equal(result.keyResult.outcome, 'bracketed');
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
  const options = { transports: ['websocket'], reconnection: false };
  const piano = io(socketUrl, options);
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
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('No device welcome')), 2500);
    piano.once('deviceWelcome', () => { clearTimeout(timeout); resolve(); });
  });
  const origin = 'http://127.0.0.1:' + app.httpPort;
  const api = origin + '/api/calibration/';
  const post = (route, body) => fetch(api + route, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const page = await fetch(origin + '/calibration');
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Bounceback limit/);
  assert.equal((await fetch(origin + '/calibration/meter.js')).status, 200);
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
  assert.equal((await post('stop', { id: run.id })).ok, true);
  const audition = await post('audition', { note: 60, velocity: 70 });
  assert.deepEqual((await audition.json()).phases, phases);
  const stored = new AcousticCalibration({}, path.join(directory, 'acoustic-calibration.json'));
  await stored.load();
  const wire = Buffer.from(stored.wireProfile(), 'hex');
  assert.deepEqual([...wire.subarray(2 + 39 * 11, 2 + 39 * 11 + 3)], [30, 110, 255]);
});
