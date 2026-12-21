const { crc32 } = require('node:zlib');

const VERSION = 1;
const EVENT_BYTES = 8;
const CHUNK_BYTES = 1024;
const WINDOW = 4;
const STALL_MS = 5000;

function packScore({ revision, durationUs, events }) {
  const bytes = Buffer.allocUnsafe(events.length * EVENT_BYTES);
  for (let i = 0; i < events.length; i++) {
    const [atUs, note, velocity] = events[i];
    const offset = i * EVENT_BYTES;
    bytes.writeUIntLE(atUs, offset, 6);
    bytes[offset + 6] = note;
    bytes[offset + 7] = velocity;
  }
  return { revision, durationUs, count: events.length, crc32: crc32(bytes), bytes };
}

function transferScore(device, id, score, signal) {
  return new Promise((resolve, reject) => {
    const { bytes, ...metadata } = score;
    let sent = 0;
    let received = 0;
    let phase = 'begin';
    let timeout;
    let finished = false;
    const emit = (name, data = {}) => device.emit(name, { v: VERSION, id, ...data });
    const finish = (error, cached = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      device.off('deviceScoreStatus', reply);
      device.off('disconnect', disconnected);
      signal.removeEventListener('abort', cancelled);
      error ? reject(error) : resolve(cached);
    };
    const disconnected = () => finish(new Error('Piano disconnected during score upload'));
    const cancelled = () => finish(signal.reason);
    const waitForProgress = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => finish(new Error('Piano score upload stalled')), STALL_MS);
    };
    const reply = message => {
      if (message?.v !== VERSION || message.id !== id) return;
      const { next, ready, error, availableBytes } = message;
      if (typeof error === 'string') {
        const details = error === 'Score exceeds available piano RAM' && Number.isSafeInteger(availableBytes)
          ? ` (${bytes.length} bytes required, ${availableBytes} bytes available)` : '';
        return finish(new Error(error.slice(0, 120) + details));
      }
      if (ready === true && next === bytes.length && (phase === 'begin' || phase === 'commit')) {
        return finish(undefined, phase === 'begin');
      }
      if (ready !== false || !Number.isSafeInteger(next) || next < 0 || next > sent ||
          (next !== bytes.length && next % CHUNK_BYTES !== 0)) {
        return finish(new Error('Piano sent an invalid score acknowledgement'));
      }
      if (phase !== 'begin' && next <= received) return;
      phase = 'chunks';
      received = next;
      waitForProgress();
      if (received === bytes.length) {
        phase = 'commit';
        emit('pianoScoreCommit');
        return;
      }
      while (!finished && sent < bytes.length && sent - received < WINDOW * CHUNK_BYTES) {
        const offset = sent;
        sent = Math.min(offset + CHUNK_BYTES, bytes.length);
        emit('pianoScoreChunk', { offset, base64: bytes.subarray(offset, sent).toString('base64') });
      }
    };
    device.on('deviceScoreStatus', reply);
    device.on('disconnect', disconnected);
    signal.addEventListener('abort', cancelled, { once: true });
    if (signal.aborted) return cancelled();
    waitForProgress();
    emit('pianoScoreBegin', metadata);
  });
}

module.exports = { packScore, transferScore };
