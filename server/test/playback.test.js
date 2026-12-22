const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Playback } = require('../playback');

function setup() {
  let now = 10;
  const sent = [];
  const events = Array.from({ length: 40 }, (_, i) => [0, 21 + i, 64]);
  events.push([800_000, 60, 0], [1_000_000, 61, 0]);
  const piano = { emit(name, payload) { sent.push({ name, ...payload }); } };
  const playback = new Playback(
    { load: async () => ({ song: { title: 'Fixture' }, durationUs: 1_000_000, events }) },
    () => {}, () => now,
  );
  return { playback, piano, sent, tick(ms) { now += ms; playback.tick(); } };
}

test('prebuffers chords, caps batches, and includes the final release', async () => {
  const { playback, piano, sent } = setup();
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  assert.deepEqual(sent.map(entry => entry.name), ['pianoPrepare', 'pianoBatch', 'pianoBatch', 'pianoArm']);
  assert.deepEqual(sent.filter(entry => entry.events).map(entry => [entry.sequence, entry.events.length, entry.throughUs]),
    [[0, 32, -1], [1, 10, 1_000_000]]);
  assert.deepEqual(sent[2].events.slice(-2), [[800_000, 60, 0], [1_000_000, 61, 0]]);
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs: 300_000 });
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'ended' });
  assert.equal(playback.snapshot().position, 100);
});

test('seek starts a new session and accepts only the new device status', async () => {
  const { playback, piano, sent } = setup();
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  playback.seek(75);
  assert.equal(sent.find(entry => entry.name === 'pianoStop').id, 1);
  assert.equal(sent.filter(entry => entry.name === 'pianoPrepare').at(-1).positionUs, 750_000);
  assert.ok(sent.filter(entry => entry.id === 2).flatMap(entry => entry.events ?? []).every(event => event[0] >= 750_000));
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'ended' });
  assert.equal(playback.snapshot().state, 'buffering');
  playback.adjustVolume('0');
  assert.equal(sent.at(-1).volume, 0);
});

test('pausing between playlist tracks leaves the next song selected without arming the piano', async () => {
  const songs = [{ id: 1, midiPath: 'one.mid' }, { id: 2, midiPath: 'two.mid' }];
  const score = song => ({ song, events: [[0, 60, 80], [500_000, 60, 0]], durationUs: 500_000 });
  let finishLoading;
  const nextSong = new Promise(resolve => { finishLoading = resolve; });
  const armed = [];
  const piano = { emit(name, value) { if (name === 'pianoArm') armed.push(value.id); } };
  const playback = new Playback({
    loadPlaylist: async () => ({ playlist: { name: 'Set' }, songs }),
    load: async file => file === songs[0].midiPath ? score(songs[0]) : nextSong,
  }, () => {});
  playback.attach(piano);
  await playback.startPlaylist({ id: 1 });
  playback.deviceStatus(piano, { v: 1, id: armed[0], state: 'ended' });
  assert.equal(playback.snapshot().playlist.loading, true);
  playback.pause();
  finishLoading(score(songs[1]));
  await new Promise(resolve => setImmediate(resolve));
  const paused = playback.snapshot();
  assert.equal(paused.song.id, 2);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.playlist.loading, false);
  assert.equal(armed.length, 1);
  playback.play();
  assert.equal(armed.length, 2);
});

test('no heartbeat progress stops a session and disconnect clears the device', async () => {
  const { playback, piano, sent, tick } = setup();
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  tick(250);
  assert.equal(sent.at(-1).name, 'pianoHeartbeat');
  tick(1250);
  assert.equal(playback.snapshot().state, 'buffering');
  tick(1000);
  assert.equal(sent.at(-1).name, 'pianoStop');
  assert.equal(playback.snapshot().state, 'paused');
  playback.detach(piano);
  assert.equal(playback.snapshot().deviceConnected, false);
});

test('keeps a bounded buffer through delayed progress and diagnoses the device timeout', async t => {
  let now = 0;
  const sent = [];
  const piano = { emit(name, payload) { sent.push({ name, ...payload }); } };
  const playback = new Playback({
    load: async () => ({ song: { title: 'Fixture' }, events: [[2_200_000, 60, 80]], durationUs: 3_000_000 }),
  }, () => {}, () => now);
  const trace = t.mock.method(playback, 'traceDevice');
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs: 1_510_000 });
  assert.equal(trace.mock.calls[0].arguments[0], 'deviceStatusRejected');
  assert.equal(playback.snapshot().state, 'buffering');
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs: 0 });
  assert.equal(trace.mock.calls[1].arguments[0], 'deviceStatusAccepted');
  assert.equal(playback.snapshot().visualization.throughMs, 2000);

  for (now of [250, 500, 750, 1000, 1250]) playback.tick();
  assert.equal(playback.snapshot().visualization.throughMs, 3000);
  assert.deepEqual(sent.flatMap(packet => packet.events ?? []), [[2_200_000, 60, 80]]);

  now = 2500;
  playback.tick();
  assert.equal(sent.at(-1).name, 'pianoStop');
  assert.equal(playback.snapshot().error, 'Piano stopped reporting playback');
  assert.deepEqual(trace.mock.calls.at(-1).arguments, ['deviceProgressTimeout', {
    state: 'playing', lastReportedUs: 0, throughUs: 3_000_000, gapMs: 2500,
  }]);
});

test('starts with headroom and coalesces small buffer advances without dropping final events', async () => {
  const sent = [];
  const piano = { emit(name, payload) { sent.push({ name, ...payload }); } };
  const playback = new Playback({
    load: async () => ({ song: { title: 'Fixture' }, events: [[2_320_000, 60, 0]], durationUs: 2_320_000 }),
  }, () => {}, () => 0);
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  for (const positionUs of [0, 100_000, 200_000, 300_000, 400_000]) {
    playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs });
  }
  const batches = sent.filter(packet => packet.name === 'pianoBatch');
  assert.deepEqual(batches.map(packet => packet.throughUs), [1_500_000, 2_000_000, 2_300_000, 2_320_000]);
  assert.deepEqual(batches.at(-1).events, [[2_320_000, 60, 0]]);
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'fault', positionUs: 430_000, reason: 'Piano playback buffer exhausted' });
  assert.equal(playback.snapshot().visualization.positionMs, 430);
});

test('refuses a starting passage that cannot fit in the device queue', async () => {
  const sent = [];
  const piano = { emit(name, payload) { sent.push({ name, ...payload }); } };
  const playback = new Playback({
    load: async () => ({
      song: { title: 'Dense fixture' }, durationUs: 3_000_000,
      events: Array.from({ length: 1025 }, (_, i) => [i, 60, 80]),
    }),
  }, () => {}, () => 0);
  playback.attach(piano);
  await playback.load('fixture.mid');
  assert.throws(() => playback.play(), /too many notes to prebuffer/);
  assert.deepEqual(sent, []);
});
