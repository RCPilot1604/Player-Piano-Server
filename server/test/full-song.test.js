const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { Playback } = require('../playback');
const { packScore, transferScore } = require('../score-transfer');

class Device extends EventEmitter {
  sent = [];

  emit(name, data) {
    if (name.startsWith('piano')) {
      this.sent.push({ name, ...data });
      return true;
    }
    return super.emit(name, data);
  }

  ack(id, next, ready = false, error = {}) {
    this.emit('deviceScoreStatus', { v: 1, id, next, ready, ...error });
  }
}

function fixture() {
  let now = 0;
  const playback = new Playback(null, () => {}, () => now);
  const device = new Device();
  playback.attach(device, true, true);
  playback.score = {
    revision: randomUUID(), durationUs: 3_000_000,
    events: [[0, 60, 80], [2_000_000, 60, 0], [3_000_000, 64, 0]],
  };
  return { playback, device, setTime: value => { now = value; } };
}

test('packs microsecond timestamps, ordering, and velocity in eight-byte records', () => {
  const score = packScore({ events: [[0x0102030405, 21, 127], [0x0102030405, 21, 0]] });
  assert.equal(score.bytes.toString('hex'), '050403020100157f0504030201001500');
  assert.equal(packScore({ events: [] }).crc32, 0);
});

test('limits chunks in flight and commits only after the complete score is acknowledged', async () => {
  const device = new Device();
  const score = packScore({ events: Array.from({ length: 700 }, (_, i) => [i, 60, 1]) });
  const done = transferScore(device, 5, score, new AbortController().signal);
  device.ack(4, 0);
  assert.equal(device.sent.length, 1);
  device.ack(5, 0);
  assert.deepEqual(device.sent.slice(1).map(chunk => chunk.offset), [0, 1024, 2048, 3072]);
  device.ack(5, 2048);
  assert.deepEqual(device.sent.slice(5).map(chunk => chunk.offset), [4096, 5120]);
  device.ack(5, 2048);
  assert.equal(device.sent.length, 7);
  device.ack(5, score.bytes.length);
  assert.equal(device.sent.at(-1).name, 'pianoScoreCommit');
  const packet = Buffer.concat(device.sent.filter(frame => frame.name === 'pianoScoreChunk')
    .map(frame => Buffer.from(frame.base64, 'base64')));
  assert.deepEqual(packet, score.bytes);
  device.ack(5, score.bytes.length, true);
  await done;
});

test('plays committed scores without streaming and reuses the score on a playing seek', async () => {
  const { playback, device, setTime } = fixture();
  const pending = playback.play();
  assert.equal(playback.snapshot().state, 'buffering');
  assert.equal(playback.snapshot().freePlayAvailable, false);
  const begin = device.sent[0];
  setTime(260);
  playback.tick();
  assert.equal(device.sent.at(-1).name, 'pianoHeartbeat');
  device.ack(begin.id, 0);
  device.ack(begin.id, 24);
  assert.equal(device.sent.at(-1).name, 'pianoScoreCommit');
  playback.adjustVolume(17);
  device.ack(begin.id, 24, true);
  await pending;
  assert.equal(device.sent.find(event => event.name === 'pianoPrepare').volume, 17);
  playback.deviceStatus(device, { v: 1, id: begin.id, state: 'playing', positionUs: 500_000 });
  setTime(550);
  playback.tick();
  assert.ok(!device.sent.some(event => event.name === 'pianoBatch'));
  const seek = playback.seek(75);
  const cached = device.sent.at(-1);
  assert.equal(cached.name, 'pianoScoreBegin');
  assert.equal(cached.revision, begin.revision);
  assert.ok(cached.id > begin.id);
  device.ack(cached.id, 24, true);
  await seek;
  assert.deepEqual(device.sent.slice(-2).map(event => event.name), ['pianoPrepare', 'pianoArm']);
  assert.equal(device.sent.at(-2).positionUs, 2_250_000);
  assert.equal(device.sent.filter(event => event.name === 'pianoScoreChunk').length, 1);
});

test('cancels pending playback on pause, seek, or disconnect and reports insufficient RAM', async () => {
  const { playback, device } = fixture();
  const cancelled = playback.play();
  const first = device.sent[0].id;
  const seek = playback.seek(50);
  const second = device.sent.at(-1).id;
  assert.ok(second > first);
  assert.equal(device.sent.at(-2).name, 'pianoStop');
  device.ack(first, 24, true);
  playback.pause();
  device.ack(second, 24, true);
  await Promise.all([cancelled, seek]);
  assert.ok(!device.sent.some(event => event.name === 'pianoArm'));
  const rejected = playback.play();
  device.ack(device.sent.at(-1).id, 0, false, {
    error: 'Score exceeds available piano RAM', availableBytes: 16,
  });
  await assert.rejects(rejected, /24 bytes required, 16 bytes available/);
  assert.match(playback.snapshot().error, /available piano RAM/);
  const disconnected = playback.play();
  playback.detach(device);
  await disconnected;
  assert.equal(playback.snapshot().state, 'paused');
  assert.equal(playback.snapshot().error, 'Piano disconnected');
});
