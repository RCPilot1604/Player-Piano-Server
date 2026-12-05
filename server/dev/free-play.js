const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { start } = require('../main');
const { VERSION } = require('../playback');

async function main() {
  const library = await mkdtemp(path.join(tmpdir(), 'piano-free-play-'));
  const stop = new AbortController();
  const requestStop = () => stop.abort();
  process.once('SIGINT', requestStop);
  process.once('SIGTERM', requestStop);
  let app;
  let piano;

  try {
    const host = '127.0.0.1';
    const ui = `http://${host}:4200`;
    app = await start({
      host,
      httpPort: 3000,
      socketPort: 1234,
      origin: ui,
      database: path.join(library, 'db.json'),
      midiDirectory: path.join(library, 'midi'),
      logger: false,
    });
    piano = io(`http://${host}:${app.socketPort}`, {
      transports: ['websocket'], autoConnect: false, reconnection: false,
    });
    piano.on('pianoIdentify', ({ v }) => {
      if (v === VERSION) piano.emit('deviceHello', { v, freePlay: true });
    });
    piano.on('pianoFreePlayKey', ({ note, pressed, volume }) => {
      console.log(pressed ? `Note on ${note}, volume ${volume}%` : `Note off ${note}`);
    });
    piano.on('pianoFreePlayStop', () => console.log('All notes off'));

    const ready = once(piano, 'deviceWelcome', {
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    });
    piano.connect();
    await ready;
    console.log(`Simulated piano ready. Open ${ui} and press a keyboard key to see note events here.`);

    if (!stop.signal.aborted) {
      await Promise.race([
        once(stop.signal, 'abort'),
        once(piano, 'disconnect').then(([reason]) => {
          throw new Error(`The simulated piano disconnected: ${reason}`);
        }),
      ]);
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    process.off('SIGINT', requestStop);
    process.off('SIGTERM', requestStop);
    piano?.disconnect();
    try {
      await app?.close();
    } finally {
      await rm(library, { recursive: true, force: true });
    }
  }
}

main().catch(error => {
  console.error('Local free-play test stopped:', error.message);
  process.exitCode = 1;
});
