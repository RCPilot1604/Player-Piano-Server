const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { AcousticCalibration } = require('../acoustic-calibration');
const { encodeWaveformProfile, PROFILE_BYTES } = require('../waveform-profile');

test('variable waveform sweep changes surge and hold across velocity points', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-waveform-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const device = { data: { acousticCalibration: 1, waveformCalibration: 2 } };
  const calibration = new AcousticCalibration({ device }, path.join(directory, 'calibration.json'));
  const enabled = '0'.repeat(39) + '1' + '0'.repeat(48);
  device.emit = (name, request) => {
    if (name === 'pianoCalibrationCancel') return;
    const common = { v: 1, id: request.id, minPwm: 0, maxPwm: 140 };
    if (name === 'pianoCalibrationInfo') calibration.reply(device, { ...common, powered: true,
      enabled, minVelocity: 0, maxVelocity: 127 });
    else if (name === 'pianoCalibrationWaveformProbe') calibration.reply(device, { ...common,
      phases: [[request.surgePwm, request.surgeMs, request.surgeMs],
        [request.velocityPwm, request.velocityMs, request.velocityMs],
        [request.holdPwm, 350 - request.surgeMs - request.velocityMs, 350 - request.surgeMs - request.velocityMs]] });
  };
  const { id } = await calibration.begin({ mode: 'waveform', notes: [60], microphone: 'test mic' });
  let result;
  for (let index = 0; index < 220 && !result?.done; index++) {
    calibration.nextProbeAt = 0;
    const shot = await calibration.next({ id });
    const { surgePwm, velocityPwm, velocityMs } = shot.waveform;
    result = await calibration.record({ id, token: shot.token,
      db: -50 + surgePwm / 100 + velocityPwm / 5 + velocityMs / 20 });
  }
  assert.equal(result?.done, true);
  assert.deepEqual(result.applied, [60]);
  const packet = calibration.wireWaveformProfile();
  assert.equal(packet.length, PROFILE_BYTES);
  assert.equal(packet[3 + 39 * 54], 1);
  assert.equal(calibration.keyStatus(60).status, 'calibrated');
  const points = calibration.state.waveformProfile.keys[60].points;
  assert.ok(new Set(points.map(point => point.surgePwm)).size > 1);
  assert.ok(new Set(points.map(point => point.holdPwm)).size > 1);
  await calibration.limits({ note: 60, min: 10, max: 120 });
  const bounded = calibration.wireWaveformProfile();
  assert.deepEqual([...bounded.subarray(3 + 39 * 54 + 1, 3 + 39 * 54 + 3)], [10, 120]);
  assert.throws(() => encodeWaveformProfile({ keys: { 60: { points: Array.from({ length: 9 }, () =>
    ({ surgePwm: 255, surgeMs: 11, velocityPwm: 140, velocityMs: 50, holdPwm: 127 })) } } }),
  /Invalid waveform/);
});

test('retries a missing waveform reply with the same strike ID', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-waveform-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const device = { data: { acousticCalibration: 1, waveformCalibration: 2 } };
  const calibration = new AcousticCalibration({ device }, path.join(directory, 'calibration.json'));
  calibration.requestTimeoutMs = 10;
  const ids = [];
  device.emit = (name, request) => {
    if (name === 'pianoCalibrationInfo') calibration.reply(device, { v: 1, id: request.id,
      powered: true, enabled: '0'.repeat(39) + '1' + '0'.repeat(48), minPwm: 0, maxPwm: 140 });
    if (name === 'pianoCalibrationWaveformProbe') {
      ids.push(request.id);
      if (ids.length === 2) calibration.reply(device, { v: 1, id: request.id,
        minPwm: 0, maxPwm: 140, phases: [[255, 10, 10], [0, 1, 1], [127, 339, 339]] });
    }
  };
  const { id } = await calibration.begin({ mode: 'waveform', notes: [60] });
  const shot = await calibration.next({ id });
  assert.equal(shot.note, 60);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  calibration.cancel();
});

test('bounceback waveform scan persists a separate bounded waveform', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piano-bounce-waveform-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const device = { data: { acousticCalibration: 1, waveformCalibration: 2 } };
  const calibration = new AcousticCalibration({ device }, path.join(directory, 'calibration.json'));
  const enabled = '0'.repeat(39) + '1' + '0'.repeat(48);
  device.emit = (name, request) => {
    if (name === 'pianoCalibrationCancel') return;
    const common = { v: 1, id: request.id, minPwm: 0, maxPwm: 140 };
    if (name === 'pianoCalibrationInfo') calibration.reply(device, { ...common, powered: true,
      enabled, minVelocity: 0, maxVelocity: 127, minimumBounceMs: 33 });
    else if (name === 'pianoCalibrationWaveformBounce') calibration.reply(device, { ...common,
      intervalMs: request.intervalMs, phases: [[request.surgePwm, request.surgeMs, request.surgeMs],
        [request.velocityPwm, request.velocityMs, request.velocityMs]] });
    else if (name === 'pianoCalibrationWaveformProbe') calibration.reply(device, { ...common,
      phases: [[request.surgePwm, request.surgeMs, request.surgeMs],
        [request.velocityPwm, request.velocityMs, request.velocityMs], [request.holdPwm, 300, 300]] });
  };
  const { id } = await calibration.begin({ mode: 'waveform-bounceback', notes: [60], velocity: 90 });
  let result;
  for (let index = 0; index < 100 && !result?.done; index++) {
    calibration.nextProbeAt = 0;
    const shot = await calibration.next({ id });
    result = await calibration.record({ id, token: shot.token,
      heard: shot.actualMs === 0 || shot.actualMs >= 59 });
  }
  assert.equal(result?.done, true);
  assert.equal(result.keyResult.waveform.surgePwm, 179);
  assert.equal(calibration.state.waveformProfile.keys[60].bounce.surgeMs, 14);
  assert.equal(calibration.keyStatus(60).calibrated, false);
  const packet = calibration.wireWaveformProfile();
  assert.equal(packet[3 + 39 * 54 + 48], 1);
  const normal = await calibration.begin({ mode: 'waveform', microphone: 'test mic' });
  let normalResult;
  for (let index = 0; index < 220 && !normalResult?.done; index++) {
    calibration.nextProbeAt = 0;
    const shot = await calibration.next({ id: normal.id });
    normalResult = await calibration.record({ id: normal.id, token: shot.token,
      db: -50 + shot.waveform.velocityPwm / 5 + shot.waveform.velocityMs / 20 });
  }
  assert.equal(normalResult?.done, true);
  assert.equal(calibration.state.waveformProfile.keys[60].bounce.surgeMs, 14);
});
