const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tilesFromSchedule } = require('../visualization');
const { Playback } = require('../playback');

test('scheduled tiles keep overlaps, strike velocity and missing releases through end of score', () => {
  const tiles = tilesFromSchedule([
    [0, 21, 88], [10_000, 21, 33], [15_000, 108, 77],
    [30_000, 21, 0], [40_000, 21, 0], [40_000, 22, 0],
  ], 100_000);
  assert.deepEqual(tiles, [
    { note: 21, startMs: 0, endMs: 30, velocity: 88, track: 0 },
    { note: 21, startMs: 10, endMs: 40, velocity: 33, track: 0 },
    { note: 108, startMs: 15, endMs: 100, velocity: 77, track: 0 },
  ]);
});

test('visualization waits for a playing report and identifies seek and replacement', async () => {
  const player = new Playback({
    load: async title => ({ song: { title }, events: [[0, 60, 80], [1_000_000, 60, 0]], durationUs: 1_000_000 }),
  }, () => {}, () => 0);
  const device = { emit() {} };
  player.attach(device);
  await player.load('old');
  const first = player.snapshot().visualization;
  player.play();
  assert.equal(player.snapshot().visualization.playing, false);
  player.deviceStatus(device, { v: 1, id: 1, state: 'playing', positionUs: 20_000 });
  assert.equal(player.snapshot().visualization.positionMs, 20);
  assert.equal(player.snapshot().visualization.playing, true);
  player.seek(80);
  const seek = player.snapshot().visualization;
  assert.equal(seek.startMs, 800);
  assert.ok(seek.epoch > first.epoch);
  assert.equal(seek.playing, false);
  await player.load('new');
  assert.notEqual(player.snapshot().visualization.revision, first.revision);
});

test('track selection changes both coloured tiles and device batches', async () => {
  const notes = [
    [0, 60, 80, 0], [0, 60, 65, 1], [0, 64, 70, 1],
    [500_000, 60, 0, 0], [500_000, 60, 0, 1], [500_000, 64, 0, 1],
  ];
  const player = new Playback({ load: async () => ({
    song: { title: 'Layers' }, durationUs: 500_000,
    tracks: [{ index: 0, name: 'Piano', noteCount: 1 }, { index: 1, name: 'Strings', noteCount: 2 }],
    trackEvents: notes,
  }) }, () => {}, () => 0);
  const sent = [];
  player.attach({ emit: (name, payload) => sent.push({ name, payload }) });
  await player.load('layers');
  assert.deepEqual(player.snapshot().selectedTracks, [0, 1]);
  assert.deepEqual(player.score.tiles.map(tile => tile.track), [0, 1, 1]);
  const revision = player.score.revision;
  player.selectTracks([1]);
  assert.notEqual(player.score.revision, revision);
  assert.deepEqual(player.snapshot().selectedTracks, [1]);
  assert.deepEqual(player.score.tiles.map(tile => tile.track), [1, 1]);
  assert.deepEqual(player.score.events, [[0, 60, 65], [0, 64, 70], [500_000, 60, 0], [500_000, 64, 0]]);
  assert.throws(() => player.selectTracks([]), /Select one or more/);
  assert.throws(() => player.selectTracks([9]), /Select one or more/);
  player.play();
  const batches = sent.filter(item => item.name === 'pianoBatch');
  assert.deepEqual(batches.flatMap(item => item.payload.events), player.score.events);
});
