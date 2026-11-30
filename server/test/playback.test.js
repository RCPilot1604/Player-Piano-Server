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
    [[0, 32, -1], [1, 8, 500_000]]);
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs: 300_000 });
  assert.deepEqual(sent.at(-1).events, [[800_000, 60, 0], [1_000_000, 61, 0]]);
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

test('no heartbeat progress stops a session and disconnect clears the device', async () => {
  const { playback, piano, sent, tick } = setup();
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  tick(250);
  assert.equal(sent.at(-1).name, 'pianoHeartbeat');
  tick(1250);
  assert.equal(sent.at(-1).name, 'pianoStop');
  assert.equal(playback.snapshot().state, 'paused');
  playback.detach(piano);
  assert.equal(playback.snapshot().deviceConnected, false);
});

test('keeps a bounded buffer through delayed progress and still stops at the device timeout', async () => {
  let now = 0;
  const sent = [];
  const piano = { emit(name, payload) { sent.push({ name, ...payload }); } };
  const playback = new Playback({
    load: async () => ({ song: { title: 'Fixture' }, events: [[800_000, 60, 80]], durationUs: 3_000_000 }),
  }, () => {}, () => now);
  playback.attach(piano);
  await playback.load('fixture.mid');
  playback.play();
  playback.deviceStatus(piano, { v: 1, id: 1, state: 'playing', positionUs: 0 });
  assert.equal(playback.snapshot().visualization.throughMs, 750);

  for (now of [250, 500, 750, 1000, 1250]) playback.tick();
  assert.equal(playback.snapshot().visualization.throughMs, 1250);
  assert.deepEqual(sent.flatMap(packet => packet.events ?? []), [[800_000, 60, 80]]);

  now = 1500;
  playback.tick();
  assert.equal(sent.at(-1).name, 'pianoStop');
  assert.equal(playback.snapshot().error, 'Piano stopped reporting playback');
});
