require('reflect-metadata');

const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { isIP } = require('node:net');
const { Module, Controller, Body, Param, Req, Res, Get, Post, Patch, Delete, StreamableFile, NotFoundException,
  BadRequestException, ServiceUnavailableException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { Server } = require('socket.io');
const multer = require('multer');
const { Library, MAX_MIDI_BYTES } = require('./library');
const { Playback, VERSION } = require('./playback');
const { AcousticCalibration } = require('./acoustic-calibration');

const calibrationAssets = new Map([
  ['panel.js', ['calibration-panel.js', 'text/javascript']],
  ['pitch.js', ['calibration-pitch.mjs', 'text/javascript']],
  ['meter.js', ['calibration-meter.js', 'text/javascript']],
  ['style.css', ['calibration.css', 'text/css']],
  ['player-theme.css', ['player-theme.css', 'text/css']],
  ['walnut-veneer.webp', ['walnut-veneer.webp', 'image/webp']],
]);

async function serveCalibrationAsset(file, type) {
  return new StreamableFile(await readFile(path.join(__dirname, file)), { type });
}

async function start({
  host = process.env.PIANO_BIND ?? '0.0.0.0',
  httpPort = Number(process.env.PIANO_HTTP_PORT ?? 3000),
  socketPort = Number(process.env.PIANO_SOCKET_PORT ?? 1234),
  origin = process.env.PIANO_UI_ORIGIN ?? '*',
  database = process.env.PIANO_DB ?? path.join(__dirname, '..', 'db.json'),
  midiDirectory = process.env.PIANO_MIDI_DIR ?? path.join(__dirname, '..', 'assets', 'midi'),
  calibrationFile = process.env.PIANO_CALIBRATION_FILE ?? path.join(path.dirname(database), 'acoustic-calibration.json'),
  logger,
} = {}) {
  const library = new Library(database, midiDirectory);
  try {
    await library.importMaestro();
  } catch (error) {
    if (logger !== false) console.warn('MAESTRO catalog import failed:', error.message);
  }
  const socketHttp = createServer((request, response) => response.writeHead(404).end());
  const io = new Server(socketHttp, { cors: { origin } });
  const publish = () => {
    const snapshot = playback.snapshot();
    io.to('browser').emit('playbackState', snapshot);
    io.to('browser').emit('timeUpdate', snapshot.position);
  };
  const playback = new Playback(library, publish);
  const calibration = new AcousticCalibration(playback, calibrationFile);
  await calibration.load();
  playback.acousticCalibration = calibration;
  const tracing = process.env.PIANO_TRACE === '1';
  let lastProbe = 0;

  io.on('connection', socket => {
    socket.join('browser');
    socket.emit('pianoIdentify', { v: VERSION });
    socket.emit('playbackState', playback.snapshot());
    socket.on('getPlaybackState', () => socket.emit('playbackState', playback.snapshot()));
    socket.on('deviceHello', data => {
      if (data?.v !== VERSION || !playback.attach(socket, data.freePlay === true, data.fullSong === 1)) {
        socket.emit('deviceRejected', { v: VERSION });
        socket.disconnect();
        return;
      }
      socket.data.acousticCalibration = data.acousticCalibration;
      socket.data.waveformCalibration = data.waveformCalibration;
      socket.leave('browser');
      socket.emit('deviceWelcome', { v: VERSION, ...(data.fullSong === 1 ? { fullSong: 1 } : {}) });
    });
    socket.on('deviceStatus', data => playback.deviceStatus(socket, data));
    socket.on('deviceClock', data => {
      if (tracing && socket === playback.device && data?.v === VERSION &&
          Number.isSafeInteger(data.serverUs) && Number.isSafeInteger(data.deviceUs)) {
        console.log(JSON.stringify({
          event: 'clockProbe', sendUs: data.serverUs, deviceUs: data.deviceUs,
          receiveUs: Math.round(playback.clock() * 1000),
        }));
      }
    });
    socket.on('deviceCalibration', data => calibration.reply(socket, data));
    socket.on('disconnect', reason => {
      if (socket === playback.device && logger !== false)
        console.warn('Piano Socket.IO disconnected:', reason);
      calibration.disconnect(socket);
      playback.detach(socket);
      playback.releaseBrowserKeys(socket);
    });

    const controls = {
      loadMidi: value => typeof value === 'string'
        ? playback.load(value)
        : playback.load(value?.midiPath, null, value?.paddingUs),
      setSongLoop: value => playback.setSongLoop(value),
      playPlaylist: value => playback.startPlaylist(value),
      selectTracks: value => playback.selectTracks(value),
      play: value => playback.play(value?.clientPlayEpochUs),
      pause: () => playback.pause(),
      seek: value => playback.seek(value),
      volume: value => playback.adjustVolume(value),
      freePlayKey: value => playback.freePlayKey(socket, value ?? {}),
    };
    for (const [name, run] of Object.entries(controls)) {
      socket.on(name, async (value, reply) => {
        if (!socket.rooms.has('browser')) return;
        try {
          await run(value);
          if (typeof reply === 'function') reply({ ok: true });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          socket.emit('playbackError', message);
          if (typeof reply === 'function') reply({ ok: false, error: message });
        }
      });
    }
  });

  class LibraryController {
    tiles(revision) {
      const score = playback.score;
      if (score?.revision !== revision) throw new NotFoundException('Unknown tile revision');
      return { revision, tiles: score.tiles };
    }

    async songs() {
      return (await library.read()).songs;
    }

    async categories() {
      return (await library.read()).categories.map(category => category.name);
    }

    addSong(request) {
      return library.addSong(request.body ?? {}, request.file);
    }

    addCategory(body) {
      return library.addCategory(body?.name);
    }

    async updateSong(id, body) {
      const song = await library.updateSong(Number(id), body);
      playback.refreshSong(song);
      return song;
    }

    async deleteSong(id) {
      const removed = await library.removeSong(Number(id));
      playback.unloadSong(removed);
      io.to('browser').emit('playlistsChanged');
      return removed;
    }

    playlists() {
      return library.playlists();
    }

    playlist(id) {
      return library.getPlaylist(Number(id));
    }

    async addPlaylist(body) {
      const playlist = await library.addPlaylist(body);
      io.to('browser').emit('playlistsChanged');
      return playlist;
    }

    async updatePlaylist(id, body) {
      const playlist = await library.updatePlaylist(Number(id), body);
      io.to('browser').emit('playlistsChanged');
      return playlist;
    }

    async deletePlaylist(id) {
      const playlist = await library.removePlaylist(Number(id));
      playback.removePlaylist(playlist.id);
      io.to('browser').emit('playlistsChanged');
      return playlist;
    }

    async midi(id) {
      const song = (await library.read()).songs.find(entry => entry.id === Number(id));
      if (!song) throw new NotFoundException('Unknown song');
      return new StreamableFile(await library.midi(song), { type: 'audio/midi' });
    }
  }

  const routes = [
    ['tiles', Get('visualization/tiles/:revision'), Param('revision')],
    ['songs', Get('crud')],
    ['categories', Get('categories')],
    ['addSong', Post('crud'), Req()],
    ['addCategory', Post('categories'), Body()],
    ['updateSong', Patch('crud/:id'), Param('id'), Body()],
    ['deleteSong', Delete('crud/:id'), Param('id')],
    ['midi', Get('crud/:id/midi'), Param('id')],
    ['playlists', Get('playlists')],
    ['playlist', Get('playlists/:id'), Param('id')],
    ['addPlaylist', Post('playlists'), Body()],
    ['updatePlaylist', Patch('playlists/:id'), Param('id'), Body()],
    ['deletePlaylist', Delete('playlists/:id'), Param('id')],
  ];
  for (const [name, route, argument, secondArgument] of routes) {
    const prototype = LibraryController.prototype;
    if (argument) argument(prototype, name, 0);
    if (secondArgument) secondArgument(prototype, name, 1);
    route(prototype, name, Object.getOwnPropertyDescriptor(prototype, name));
  }
  Controller('api')(LibraryController);
  class CalibrationController {
    page() { return serveCalibrationAsset('calibration.html', 'text/html; charset=utf-8'); }

    asset(name) {
      if (!calibrationAssets.has(name)) throw new NotFoundException();
      return serveCalibrationAsset(...calibrationAssets.get(name));
    }

    dashboard() { return this.execute(() => calibration.dashboard()); }

    ota(response) {
      response.set('Cache-Control', 'no-store');
      // The ESP32 connects directly to Socket.IO. Use its peer address, not forwarded headers.
      const address = playback.device?.handshake.address?.replace(/^::ffff:(?=\d+\.)/i, '') ?? '';
      const family = isIP(address);
      if (!family || address.includes('%')) {
        throw new ServiceUnavailableException('Connect the ESP32 to open its OTA upload page.');
      }
      const host = family === 6 ? '[' + address + ']' : address;
      return response.redirect(302, 'https://' + host + ':8443/');
    }
    control(body) { return this.execute(() => calibration.control(body)); }
    status(note) { return this.execute(() => calibration.status(Number(note))); }
    limits(body) { return this.execute(async () => { await calibration.limits(body); return { ok: true }; }); }
    begin(body) { return this.execute(() => calibration.begin(body)); }
    next(body) { return this.execute(() => calibration.next(body)); }
    sample(body) { return this.execute(() => calibration.record(body)); }
    audition(body) { return this.execute(() => calibration.audition(body)); }
    stop(body) {
      if (calibration.run?.id === body?.id && calibration.run) calibration.cancel();
      return { ok: true };
    }
    export() { return calibration.state; }

    async execute(run) {
      try { return await run(); }
      catch (error) { throw new BadRequestException(error.message); }
    }
  }

  const calibrationRoutes = [
    ['page', Get('calibration')],
    ['asset', Get('calibration/:name'), Param('name')],
    ['dashboard', Get('api/calibration/dashboard')],
    ['ota', Get('api/calibration/ota'), Res()],
    ['status', Get('api/calibration/status/:note'), Param('note')],
    ['export', Get('api/calibration/export')],
    ...['limits', 'begin', 'next', 'sample', 'audition', 'control', 'stop'].map(name =>
      [name, Post('api/calibration/' + name), Body()]),
  ];
  for (const [name, route, argument] of calibrationRoutes) {
    const prototype = CalibrationController.prototype;
    if (argument) argument(prototype, name, 0);
    route(prototype, name, Object.getOwnPropertyDescriptor(prototype, name));
  }
  Controller()(CalibrationController);
  class AppModule {}
  Module({ controllers: [LibraryController, CalibrationController] })(AppModule);

  const app = await NestFactory.create(AppModule, { cors: { origin }, logger, abortOnError: false });
  const upload = multer({ limits: { fileSize: MAX_MIDI_BYTES, files: 1, fields: 5, fieldSize: 1024 } })
    .single('midiFile');
  app.use('/api/crud', (req, res, next) => {
    if (req.method !== 'POST') return next();
    upload(req, res, error => {
      if (error) res.status(400).json({ message: error.message });
      else next();
    });
  });

  async function close() {
    clearInterval(interval);
    calibration.cancel();
    await new Promise(resolve => io.close(resolve));
    await app.close();
  }

  const interval = setInterval(() => {
    playback.tick();
    const now = playback.clock();
    if (tracing && playback.device && now - lastProbe >= 1000) {
      lastProbe = now;
      playback.device.emit('pianoClockProbe', { v: VERSION, serverUs: Math.round(now * 1000) });
    }
  }, 50);
  try {
    await app.listen(httpPort, host);
    await new Promise((resolve, reject) => {
      socketHttp.once('error', reject);
      socketHttp.listen(socketPort, host, () => {
        socketHttp.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await close();
    throw error;
  }
  return { close, httpPort: app.getHttpServer().address().port, socketPort: socketHttp.address().port };
}

if (require.main === module) {
  start().then(instance => {
    const stop = () => instance.close().catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log(`Player Piano HTTP :${instance.httpPort}, Socket.IO :${instance.socketPort}`);
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { start };
