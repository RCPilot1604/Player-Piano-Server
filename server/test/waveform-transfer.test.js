const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Playback } = require('../playback');
const { encodeWaveformProfile } = require('../waveform-profile');

function fixture(rejectChunk = false, dropFirstChunk = false) {
  const sent = [];
  let dropped = false;
  const device = new EventEmitter();
  device.data = { waveformCalibration: 2 };
  const emitReply = device.emit.bind(device);
  device.emit = (name, fields) => {
    sent.push({ name, ...fields });
    if (!name.startsWith('pianoProfile')) return true;
    if (dropFirstChunk && name === 'pianoProfileChunk' && fields.offset === 0 && !dropped) {
      dropped = true;
      return true;
    }
    queueMicrotask(() => emitReply('deviceProfile', { v: 1, id: fields.id,
      ...(rejectChunk && name === 'pianoProfileChunk' ? { error: 'Invalid profile chunk' } : {
        next: name === 'pianoProfileBegin' ? 0 : name === 'pianoProfileChunk'
          ? fields.offset + fields.hex.length / 2 : packet.length,
        ready: name === 'pianoProfileCommit',
      }) }));
    return true;
  };
  const packet = encodeWaveformProfile({ keys: { 60: { points: Array.from({ length: 9 }, () =>
    ({ surgePwm: 255, surgeMs: 10, velocityPwm: 100, velocityMs: 25, holdPwm: 127 })) } } });
  const playback = new Playback({ load: async () => ({ song: { title: 'Test' },
    durationUs: 1_000_000, events: [[0, 60, 64], [800_000, 60, 0]] }) }, () => {});
  playback.acousticCalibration = { capable: () => true, wireProfile: () => undefined,
    wireWaveformProfile: () => packet };
  playback.attach(device);
  return { playback, device, sent, packet };
}

test('profile transfer finishes before playback preparation', async () => {
  const { playback, sent, packet } = fixture();
  await playback.load('test.mid');
  await playback.play();
  assert.equal(sent[0].name, 'pianoProfileBegin');
  assert.equal(sent[0].bytes, packet.length);
  assert.ok(sent.filter(item => item.name === 'pianoProfileChunk').length > 1);
  assert.ok(sent.findIndex(item => item.name === 'pianoProfileCommit') <
    sent.findIndex(item => item.name === 'pianoPrepare'));
  assert.equal(sent.find(item => item.name === 'pianoPrepare').waveformProfile, true);
});

test('rejected profile never starts playback', async () => {
  const { playback, sent } = fixture(true);
  await playback.load('test.mid');
  await assert.rejects(playback.play(), /Invalid profile chunk/);
  assert.equal(sent.some(item => item.name === 'pianoPrepare'), false);
});

test('retries a lost profile chunk acknowledgement without changing the chunk', async () => {
  const { playback, sent } = fixture(false, true);
  await playback.load('test.mid');
  await playback.play();
  const first = sent.filter(item => item.name === 'pianoProfileChunk' && item.offset === 0);
  assert.equal(first.length, 2);
  assert.equal(first[0].id, first[1].id);
  assert.equal(first[0].hex, first[1].hex);
  assert.ok(sent.some(item => item.name === 'pianoPrepare'));
});

test('restarts a waveform transfer after the piano reconnects', async () => {
  const { playback, device, sent, packet } = fixture();
  const originalEmit = device.emit;
  let dropped = false;
  const replacement = new EventEmitter();
  replacement.data = { waveformCalibration: 2 };
  const replacementEmit = replacement.emit.bind(replacement);
  replacement.emit = (name, fields) => {
    sent.push({ name, ...fields });
    if (name.startsWith('pianoProfile')) queueMicrotask(() => replacementEmit('deviceProfile', {
      v: 1, id: fields.id,
      next: name === 'pianoProfileBegin' ? 0 : name === 'pianoProfileChunk'
        ? fields.offset + fields.hex.length / 2 : packet.length,
      ready: name === 'pianoProfileCommit',
    }));
    return true;
  };
  device.emit = (name, fields) => {
    if (name === 'pianoProfileBegin' && !dropped) {
      dropped = true;
      sent.push({ name, ...fields });
      queueMicrotask(() => {
        playback.detach(device);
        EventEmitter.prototype.emit.call(device, 'disconnect');
        playback.attach(replacement);
      });
      return true;
    }
    return originalEmit(name, fields);
  };
  await playback.load('test.mid');
  await playback.play();
  assert.equal(sent.filter(item => item.name === 'pianoProfileBegin').length, 2);
  assert.ok(sent.some(item => item.name === 'pianoProfileCommit'));
  assert.ok(sent.some(item => item.name === 'pianoPrepare'));
  assert.equal(playback.device, replacement);
});
