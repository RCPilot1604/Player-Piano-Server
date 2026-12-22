const assert = require('node:assert/strict');
const { test } = require('node:test');
const { writeMidi } = require('midi-file');
const { Player } = require('midi-player-js');
const { readTimeline } = require('../midi');

const on = (deltaTime, noteNumber, velocity = 80) => ({ deltaTime, channel: 0, type: 'noteOn', noteNumber, velocity });
const off = (deltaTime, noteNumber) => ({ deltaTime, channel: 0, type: 'noteOff', noteNumber, velocity: 0 });
const end = { deltaTime: 0, type: 'endOfTrack', meta: true };
const encode = (...tracks) => Buffer.from(writeMidi({ header: { format: tracks.length > 1 ? 1 : 0, ticksPerBeat: 480 }, tracks }));

test('tempo map, simultaneous notes, and final releases are preserved', () => {
  const score = readTimeline(encode(
    [{ deltaTime: 480, type: 'setTempo', microsecondsPerBeat: 1_000_000 }, end],
    [on(240, 60), on(0, 64), off(240, 60), on(240, 64, 0), end],
  ));
  assert.deepEqual(score, {
    events: [[250_000, 60, 80], [250_000, 64, 80], [500_000, 60, 0], [1_000_000, 64, 0]],
    trackEvents: [[250_000, 60, 80, 1], [250_000, 64, 80, 1], [500_000, 60, 0, 1], [1_000_000, 64, 0, 1]],
    tracks: [{ index: 0, name: 'Track 1', noteCount: 0 }, { index: 1, name: 'Track 2', noteCount: 2 }],
    durationUs: 1_000_000,
  });
});

test('track names and source indexes survive a tempo-only track', () => {
  const score = readTimeline(encode(
    [{ deltaTime: 0, type: 'setTempo', microsecondsPerBeat: 500_000 }, end],
    [{ deltaTime: 0, type: 'trackName', text: 'Piano', meta: true }, on(0, 60), off(480, 60), end],
    [{ deltaTime: 0, type: 'trackName', text: 'Strings', meta: true }, on(0, 64), off(480, 64), end],
  ));
  assert.deepEqual(score.tracks, [
    { index: 0, name: 'Track 1', noteCount: 0 },
    { index: 1, name: 'Piano', noteCount: 1 },
    { index: 2, name: 'Strings', noteCount: 1 },
  ]);
  assert.deepEqual(score.trackEvents.map(event => event[3]), [1, 2, 1, 2]);
});

test('viewport padding keeps the original MIDI rests and releases held keys before the tail', () => {
  const score = readTimeline(encode(
    [on(240, 60), off(480, 60), on(0, 64), on(480, 65), end],
  ), 2_400_000);
  assert.equal(score.paddingUs, 2_400_000);
  assert.equal(score.contentEndUs, 3_650_000);
  assert.equal(score.durationUs, 6_050_000);
  assert.deepEqual(score.events, [
    [2_650_000, 60, 80], [3_150_000, 60, 0], [3_150_000, 64, 80], [3_650_000, 64, 0],
  ]);
  assert.deepEqual(score.trackEvents[0], [2_650_000, 60, 80, 0]);
});

test('overlapping voices become one physical key while a same-tick repeat survives', () => {
  const score = readTimeline(encode([on(0, 60), on(5, 60), off(8, 60), on(0, 60), off(0, 60), end]));
  assert.deepEqual(score.events, [[0, 60, 80], [13541, 60, 0], [13541, 60, 80]]);
});

test('layered tracks keep the strongest onset and release after the last voice', () => {
  const score = readTimeline(encode(
    [on(0, 60, 40), off(960, 60), end],
    [on(0, 60, 65), off(480, 60), end],
  ));
  assert.deepEqual(score.events, [[0, 60, 65], [1_000_000, 60, 0]]);
});

test('zero-length voices and stray releases do not pulse a key', () => {
  const score = readTimeline(encode([off(0, 60), on(0, 60), off(0, 60), end]));
  assert.deepEqual(score.events, []);
});

test('unsupported timing, corrupt tracks, and missing end-of-track fail explicitly', () => {
  const bytes = encode([on(0, 60), end]);
  const smpte = Buffer.from(bytes);
  smpte.writeUInt16BE(0xe728, 12);
  assert.throws(() => readTimeline(smpte), /ticks per quarter/);
  assert.throws(() => readTimeline(bytes.subarray(0, -1)), /Truncated/);
  assert.throws(() => readTimeline(encode([on(0, 60)])), /end-of-track/);
});

test('old player spreads a one-track chord and drops its final release', () => {
  const bytes = encode([on(0, 60), on(0, 64), on(0, 67), off(480, 60), end]);
  const observed = [];
  const player = new Player(event => observed.push([player.tick, event.name, event.noteNumber]));
  player.loadArrayBuffer(bytes);
  let tick = 0;
  player.getCurrentTick = () => tick;
  player.setIntervalId = 1;
  for (; tick <= 480; tick += 5) player.playLoop(false);
  assert.deepEqual(observed.filter(event => event[1].startsWith('Note')), [
    [0, 'Note on', 60], [5, 'Note on', 64], [10, 'Note on', 67],
  ]);
  assert.deepEqual(readTimeline(bytes).events, [
    [0, 60, 80], [0, 64, 80], [0, 67, 80], [500_000, 60, 0],
  ]);
});
