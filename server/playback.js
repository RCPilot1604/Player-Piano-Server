const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { tilesFromSchedule } = require('./visualization');
const { sanitizeNotes, viewportPadding } = require('./midi');
const { packScore, transferScore } = require('./score-transfer');

function profileFrame(device, id, name, fields, expected, ready = false, signal) {
  return new Promise((resolve, reject) => {
    let timeout;
    let attempts = 0;
    const label = name + (Number.isInteger(fields.offset) ? ` at byte ${fields.offset}` : '');
    const finish = error => {
      clearTimeout(timeout);
      device.off('deviceProfile', reply);
      device.off('disconnect', disconnected);
      signal?.removeEventListener('abort', cancelled);
      error ? reject(error) : resolve();
    };
    const disconnected = () => finish(new Error(`Piano disconnected during ${label}`));
    const cancelled = () => finish(signal.reason);
    const reply = message => {
      if (message?.v !== 1 || message.id !== id) return;
      if (message.error || message.next !== expected || Boolean(message.ready) !== ready) {
        finish(new Error(message.error || `Piano rejected ${label}`));
      } else finish();
    };
    const send = () => {
      attempts++;
      timeout = setTimeout(() => {
        if (attempts === 1) return send();
        finish(new Error(`Piano did not acknowledge ${label} after ${attempts} attempts`));
      }, 2500);
      device.emit(name, { v: 1, id, ...fields });
    };
    device.on('deviceProfile', reply);
    device.on('disconnect', disconnected);
    signal?.addEventListener('abort', cancelled, { once: true });
    if (signal?.aborted) cancelled();
    else send();
  });
}

async function sendWaveformProfile(device, id, packet, signal) {
  await profileFrame(device, id, 'pianoProfileBegin',
    { bytes: packet.length, crc32: crc32(packet) }, 0, false, signal);
  for (let offset = 0; offset < packet.length; offset += 192) {
    const part = packet.subarray(offset, offset + 192);
    await profileFrame(device, id, 'pianoProfileChunk', { offset, hex: part.toString('hex') }, offset + part.length, false, signal);
  }
  await profileFrame(device, id, 'pianoProfileCommit', {}, packet.length, true, signal);
}

const VERSION = 1;
const MIN_PREBUFFER_US = 500_000; // Minimum required by protocol v1 firmware.
const STARTUP_BUFFER_US = 1_500_000;
const TARGET_US = 2_000_000;
const REFILL_STEP_US = 250_000;
const BATCH_SIZE = 32;
const DEVICE_TIMEOUT_MS = 2_500;
const HEARTBEAT_MS = 250;
const MAX_UNCONFIRMED_ADVANCE_US = 1_000_000;
const DEVICE_QUEUE_CAPACITY = 1024;

class Playback {
  constructor(library, publish, clock = () => performance.now()) {
    this.library = library;
    this.publish = publish;
    this.clock = clock;
    this.device = null;
    this.deviceWaiters = new Set();
    this.score = null;
    this.session = null;
    this.preparing = null;
    this.loadRequest = 0;
    this.loadingPath = null;
    this.playlist = null;
    this.playlistStart = null;
    this.songLoop = false;
    this.nextId = 0;
    this.positionUs = 0;
    this.volume = 50;
    this.freePlaySupported = false;
    this.fullSongSupported = false;
    this.freePlayKeys = new Map();
    this.freePlayHeartbeatAt = 0;
    this.error = null;
    this.visualizationEpoch = 0;
  }

  traceDevice(event, fields) {
    if (process.env.PIANO_TRACE !== '1') return;
    console.log(JSON.stringify({
      event, id: this.session.id, serverUs: Math.round(this.clock() * 1000), ...fields,
    }));
  }

  position() {
    if (this.session?.state !== 'playing') return this.positionUs;
    const estimate = this.positionUs + Math.max(0, this.clock() - this.session.updatedAt) * 1_000;
    return Math.floor(Math.min(estimate, this.score.durationUs, this.session.throughUs));
  }

  snapshot() {
    const durationUs = this.score?.durationUs ?? 0;
    const positionUs = this.position();
    const playlist = this.playlist;
    return {
      song: this.score?.song ?? null,
      tracks: this.score?.tracks ?? [],
      selectedTracks: this.score?.selectedTracks ?? [],
      state: this.session?.state ?? (this.preparing?.fullSong || (playlist?.loading && playlist.autoplay)
        ? 'buffering' : 'paused'),
      position: durationUs ? positionUs / durationUs * 100 : 0,
      volume: this.volume,
      deviceConnected: this.device !== null,
      freePlayAvailable: this.freePlaySupported && !this.session && !this.preparing?.fullSong,
      error: this.error,
      songLoop: this.songLoop,
      playlist: playlist ? {
        id: playlist.id, name: playlist.name, shuffle: playlist.shuffle, loop: playlist.loop,
        track: playlist.index + 1, count: playlist.order.length, loading: playlist.loading,
      } : null,
      visualization: {
        revision: this.score?.revision ?? null,
        timelineId: this.score?.timelineId ?? null,
        paddingMs: (this.score?.paddingUs ?? 0) / 1000,
        positionMs: positionUs / 1000,
        durationMs: durationUs / 1000,
        startMs: (this.session?.startUs ?? positionUs) / 1000,
        throughMs: (this.session?.throughUs ?? positionUs) / 1000,
        epoch: this.visualizationEpoch,
        playing: this.session?.state === 'playing',
      },
    };
  }

  attach(socket, freePlaySupported = false, fullSongSupported = false) {
    const previous = this.device;
    if (previous && previous !== socket && (this.session || this.preparing?.fullSong)) {
      this.stop('Piano connection changed');
    }
    this.device = socket;
    this.freePlaySupported = freePlaySupported;
    this.fullSongSupported = fullSongSupported;
    this.error = null;
    if (previous && previous !== socket) previous.disconnect?.();
    for (const ready of this.deviceWaiters) ready(socket);
    this.publish();
    return true;
  }

  detach(socket) {
    if (this.device !== socket) return;
    if (!this.preparing || this.preparing.fullSong) this.stop('Piano disconnected');
    if (this.playlist?.loading) this.playlist.autoplay = false;
    this.device = null;
    this.freePlaySupported = false;
    this.fullSongSupported = false;
    this.freePlayKeys.clear();
    this.publish();
  }

  waitForDevice(timeoutMs = 10_000) {
    if (this.device) return Promise.resolve(this.device);
    return new Promise((resolve, reject) => {
      let timeout;
      const ready = device => {
        clearTimeout(timeout);
        this.deviceWaiters.delete(ready);
        resolve(device);
      };
      this.deviceWaiters.add(ready);
      timeout = setTimeout(() => {
        this.deviceWaiters.delete(ready);
        reject(new Error('Piano did not reconnect during waveform transfer'));
      }, timeoutMs);
    });
  }

  async startPlaylist(options) {
    const { id, shuffle = false, loop = false } = options ?? {};
    if (!Number.isSafeInteger(id) || id < 1 || typeof shuffle !== 'boolean' || typeof loop !== 'boolean') {
      throw new Error('Select a playlist and valid playback options');
    }
    const paddingUs = viewportPadding(options.paddingUs);
    const request = { id, removedSongIds: new Set() };
    this.playlistStart = request;
    let selection;
    try {
      selection = await this.library.loadPlaylist(id);
    } catch (error) {
      if (this.playlistStart !== request) return;
      this.playlistStart = null;
      throw error;
    }
    if (this.playlistStart !== request) return;
    this.playlistStart = null;
    const order = selection.songs.filter(song => !request.removedSongIds.has(song.id));
    if (!order.length) throw new Error('Add songs to the playlist before playing it');
    if (!this.device) throw new Error('Piano is disconnected');
    this.cancelPlaylist();
    this.stop();
    this.songLoop = false;
    if (shuffle) shuffleSongs(order);
    this.playlist = { id, name: selection.playlist.name, shuffle, loop, order, index: 0, paddingUs };
    await this.playPlaylistSong(this.playlist);
  }

  async playPlaylistSong(playlist) {
    const song = playlist.order[playlist.index];
    playlist.loading = true;
    playlist.autoplay = true;
    this.publish();
    try {
      await this.load(song.midiPath, playlist, playlist.paddingUs);
      if (this.playlist !== playlist) return;
      playlist.loading = false;
      if (playlist.autoplay) await this.play();
      else this.publish();
    } catch (error) {
      if (this.playlist !== playlist) return;
      this.cancelPlaylist();
      this.error = `Unable to play "${song.title}": ${error.message}`;
      this.publish();
      throw new Error(this.error, { cause: error });
    }
  }

  advancePlaylist() {
    const playlist = this.playlist;
    if (!playlist) return false;
    const last = playlist.order[playlist.index];
    playlist.index++;
    if (playlist.index === playlist.order.length) {
      if (!playlist.loop) {
        this.playlist = null;
        return false;
      }
      playlist.index = 0;
      if (playlist.shuffle) shuffleSongs(playlist.order, last.id);
    }
    // The transition publishes failures to the shared player.
    void this.playPlaylistSong(playlist).catch(() => {});
    return true;
  }

  cancelPlaylist() {
    if (this.playlist?.loading) {
      ++this.loadRequest;
      this.loadingPath = null;
    }
    this.playlist = null;
  }

  removePlaylist(id) {
    if (this.playlistStart?.id === id) this.playlistStart = null;
    if (this.playlist?.id !== id) return;
    this.cancelPlaylist();
    this.publish();
  }

  async load(midiPath, playlist = null, paddingUs) {
    if (typeof midiPath !== 'string') throw new Error('Select a MIDI file');
    const padding = viewportPadding(paddingUs);
    if (!playlist) {
      this.playlistStart = null;
      if (this.playlist) {
        this.cancelPlaylist();
        this.publish();
      }
    }
    const request = ++this.loadRequest;
    this.loadingPath = midiPath;
    if (this.preparing?.fullSong) {
      this.stop();
      this.publish();
    }
    let score;
    try {
      score = await this.library.load(midiPath, padding);
    } catch (error) {
      if (request !== this.loadRequest) return;
      this.loadingPath = null;
      throw error;
    }
    if (request !== this.loadRequest) return;
    this.loadingPath = null;
    this.stop();
    this.songLoop = false;
    this.score = { ...score };
    if (score.tracks && score.trackEvents) {
      this.score.selectedTracks = score.tracks.filter(track => track.noteCount > 0).map(track => track.index);
      this.applyTracks();
    } else {
      this.score.tracks = [];
      this.score.selectedTracks = [];
      this.score.tiles = tilesFromSchedule(score.events, score.durationUs);
    }
    this.score.timelineId = this.score.revision = randomUUID();
    this.visualizationEpoch++;
    this.positionUs = 0;
    this.publish();
  }

  applyTracks() {
    const selected = new Set(this.score.selectedTracks);
    const notes = this.score.trackEvents.filter(event => selected.has(event[3]));
    this.score.events = sanitizeNotes(notes.map(event => event.slice(0, 3)), this.score.contentEndUs);
    this.score.tiles = tilesFromSchedule(notes, this.score.contentEndUs ?? this.score.durationUs);
  }

  selectTracks(indices) {
    if (this.playlist?.loading) return;
    if (!this.score) throw new Error('Select a song first');
    const available = new Set(this.score.tracks.filter(track => track.noteCount > 0).map(track => track.index));
    if (!Array.isArray(indices) || !indices.length ||
        indices.some(index => !Number.isInteger(index) || !available.has(index)) ||
        new Set(indices).size !== indices.length) {
      throw new Error('Select one or more available MIDI tracks');
    }
    if (indices.length === this.score.selectedTracks.length &&
        indices.every(index => this.score.selectedTracks.includes(index))) return;
    this.stop();
    this.score.selectedTracks = [...indices].sort((a, b) => a - b);
    this.applyTracks();
    this.score.revision = randomUUID();
    this.visualizationEpoch++;
    this.positionUs = 0;
    this.publish();
  }

  unloadSong(song) {
    this.playlistStart?.removedSongIds.add(song.id);
    const playlist = this.playlist;
    const index = playlist?.order.findIndex(entry => entry.id === song.id) ?? -1;
    if (index === playlist?.index) {
      this.cancelPlaylist();
    } else if (index !== -1) {
      playlist.order.splice(index, 1);
      if (index < playlist.index) playlist.index--;
    }
    if (this.loadingPath === song.midiPath) {
      ++this.loadRequest;
      this.loadingPath = null;
    }
    if (this.score?.song.midiPath === song.midiPath) {
      this.stop();
      this.score = null;
      this.songLoop = false;
      this.positionUs = 0;
      this.publish();
    } else if (index !== -1) {
      this.publish();
    }
  }

  refreshSong(song) {
    if (this.score?.song.id === song.id) {
      this.score.song = song;
      this.publish();
    }
  }

  setSongLoop(enabled) {
    if (typeof enabled !== 'boolean' || !this.score || this.playlist) {
      throw new Error('Select a standalone song to set song loop');
    }
    this.songLoop = enabled;
    this.publish();
  }

  async restartSong(score) {
    this.positionUs = 0;
    try {
      await this.play();
    } catch (error) {
      if (this.score !== score) return;
      this.error = error.message;
      this.publish();
    }
  }

  play(clientPlayEpochUs) {
    if (this.session || this.preparing || this.playlist?.loading) return;
    if (!this.score) throw new Error('Select a song first');
    if (!this.device) throw new Error('Piano is disconnected');
    const calibration = this.acousticCalibration;
    if (calibration?.run || calibration?.pending?.probe) throw new Error('Finish piano calibration before starting playback');
    const acousticProfile = calibration?.capable() ? calibration.wireProfile() : undefined;
    const waveformPacket = this.device.data?.waveformCalibration === 2
      ? calibration?.wireWaveformProfile?.() : null;
    if (this.positionUs >= this.score.durationUs) this.positionUs = 0;
    if (this.fullSongSupported) return this.playFullScore(clientPlayEpochUs, waveformPacket, acousticProfile);
    const nextEvent = this.score.events.findIndex(event => event[0] >= this.positionUs);
    const eventIndex = nextEvent === -1 ? this.score.events.length : nextEvent;
    const minimumThrough = Math.min(this.score.durationUs, this.positionUs + MIN_PREBUFFER_US);
    if (this.capacityThrough(eventIndex) < minimumThrough) {
      throw new Error('This passage has too many notes to prebuffer on the piano');
    }
    const id = ++this.nextId;
    const startSession = () => {
      const now = this.clock();
    if (process.env.PIANO_TRACE === '1') {
      console.log(JSON.stringify({
        event: 'play', id, serverUs: Math.round(now * 1000),
        serverEpochUs: Math.round((performance.timeOrigin + now) * 1000),
        clientPlayEpochUs: Number.isSafeInteger(clientPlayEpochUs) ? clientPlayEpochUs : null,
      }));
    }
    this.error = null;
    this.releaseFreePlay();
    this.session = {
      id,
      startUs: this.positionUs,
      state: 'buffering',
      sequence: 0,
      nextEvent: eventIndex,
      confirmedEvent: eventIndex,
      throughUs: this.positionUs - 1,
      updatedAt: now,
      heartbeatAt: now,
    };
    this.visualizationEpoch++;
    this.send('pianoPrepare', {
      positionUs: this.positionUs, durationUs: this.score.durationUs, volume: this.volume,
      ...(waveformPacket ? { waveformProfile: true } : acousticProfile ? { acousticProfile } : {}),
    });
    this.fill(this.positionUs + STARTUP_BUFFER_US, 0);
    this.send('pianoArm');
      this.publish();
    };
    if (!waveformPacket) return startSession();
    const preparing = { id };
    this.preparing = preparing;
    const transfer = async () => {
      for (let attempt = 0; attempt < 3 && this.preparing === preparing; attempt++) {
        const device = await this.waitForDevice();
        if (this.preparing !== preparing) return;
        if (device.data?.waveformCalibration !== 2)
          throw new Error('Reconnected piano does not support waveform playback');
        try {
          await sendWaveformProfile(device, id, waveformPacket);
          if (this.preparing !== preparing) return;
          if (this.device === device) {
            startSession();
            return;
          }
        } catch (error) {
          if (this.preparing !== preparing) return;
          if (this.device === device || attempt === 2 ||
              !error.message.startsWith('Piano disconnected during')) throw error;
        }
      }
      if (this.preparing === preparing) throw new Error('Piano connection changed repeatedly during waveform transfer');
    };
    return transfer().finally(() => {
      if (this.preparing === preparing) this.preparing = null;
    });
  }

  async playFullScore(clientPlayEpochUs, waveformPacket, acousticProfile) {
    const device = this.device;
    const score = this.score;
    if (!score.packet || score.packet.revision !== score.revision) score.packet = packScore(score);
    const id = ++this.nextId;
    const controller = new AbortController();
    const now = this.clock();
    const preparing = { id, device, controller, fullSong: true, heartbeatAt: now };
    if (process.env.PIANO_TRACE === '1') {
      console.log(JSON.stringify({
        event: 'play', id, fullSong: true, serverUs: Math.round(now * 1000),
        serverEpochUs: Math.round((performance.timeOrigin + now) * 1000),
        clientPlayEpochUs: Number.isSafeInteger(clientPlayEpochUs) ? clientPlayEpochUs : null,
      }));
    }
    this.error = null;
    this.releaseFreePlay();
    this.preparing = preparing;
    this.visualizationEpoch++;
    this.publish();
    try {
      const cached = await transferScore(device, id, score.packet, controller.signal);
      if (process.env.PIANO_TRACE === '1') {
        console.log(JSON.stringify({
          event: 'scoreReady', id, cached, bytes: score.packet.bytes.length,
          uploadMs: Math.round(this.clock() - now),
        }));
      }
      if (waveformPacket) await sendWaveformProfile(device, id, waveformPacket, controller.signal);
      controller.signal.throwIfAborted();
      if (this.preparing !== preparing || this.device !== device) return;
      const readyAt = this.clock();
      this.preparing = null;
      this.session = {
        id, fullSong: true, startUs: this.positionUs, throughUs: score.durationUs,
        state: 'buffering', updatedAt: readyAt, heartbeatAt: preparing.heartbeatAt,
      };
      this.send('pianoPrepare', {
        revision: score.revision, positionUs: this.positionUs, durationUs: score.durationUs, volume: this.volume,
        ...(waveformPacket ? { waveformProfile: true } : acousticProfile ? { acousticProfile } : {}),
      });
      this.send('pianoArm');
      this.publish();
    } catch (error) {
      if (this.preparing !== preparing) return;
      this.stop(error.message);
      this.publish();
      throw error;
    }
  }

  stop(error = null, positionUs = this.position()) {
    if (this.preparing?.fullSong) {
      const { id, device, controller } = this.preparing;
      controller.abort(new Error('Piano score upload cancelled'));
      device.emit('pianoStop', { v: VERSION, id });
    }
    if (this.preparing) for (const ready of this.deviceWaiters) ready(null);
    this.preparing = null;
    if (this.session) {
      this.positionUs = positionUs;
      this.send('pianoStop');
      this.session = null;
    }
    this.error = error;
  }

  pause() {
    this.playlistStart = null;
    if (this.playlist?.loading) this.playlist.autoplay = false;
    this.stop();
    this.publish();
  }

  async seek(value) {
    const percent = percentage(value);
    if (!this.score || this.playlist?.loading) return;
    const wasPlaying = this.session !== null || this.preparing?.fullSong;
    this.stop();
    this.positionUs = Math.floor(this.score.durationUs * percent / 100);
    this.visualizationEpoch++;
    if (wasPlaying && percent < 100) await this.play();
    else this.publish();
  }

  adjustVolume(value) {
    this.volume = Math.round(percentage(value));
    if (this.session) this.send('pianoVolume', { volume: this.volume });
    else if (this.volume === 0) this.releaseFreePlay();
    this.publish();
  }

  freePlayKey(socket, { note, pressed } = {}) {
    if (!Number.isInteger(note) || note < 21 || note > 108 || typeof pressed !== 'boolean') {
      throw new Error('Expected a piano key and press or release');
    }
    if (!this.freePlaySupported || this.session || this.preparing?.fullSong) return;
    if (pressed && (this.acousticCalibration?.run || this.acousticCalibration?.pending?.probe)) {
      throw new Error('Finish piano calibration before using free play');
    }
    let holders = this.freePlayKeys.get(note);
    if (pressed && this.volume > 0) {
      if (!holders) {
        holders = new Set();
        this.freePlayKeys.set(note, holders);
        this.sendFreePlay('pianoFreePlayKey', { note, pressed, volume: this.volume });
      }
      holders.add(socket);
    } else if (!pressed && holders?.delete(socket) && holders.size === 0) {
      this.freePlayKeys.delete(note);
      this.sendFreePlay('pianoFreePlayKey', { note, pressed });
    }
  }

  releaseBrowserKeys(socket) {
    for (const note of this.freePlayKeys.keys()) {
      this.freePlayKey(socket, { note, pressed: false });
    }
  }

  releaseFreePlay() {
    if (!this.freePlayKeys.size) return;
    this.freePlayKeys.clear();
    this.sendFreePlay('pianoFreePlayStop');
  }

  sendFreePlay(name, fields = {}) {
    this.device?.emit(name, { v: VERSION, id: 0, ...fields });
    this.freePlayHeartbeatAt = this.clock();
  }

  send(name, fields = {}) {
    if (process.env.PIANO_TRACE === '1' && name === 'pianoBatch') {
      console.log(JSON.stringify({
        event: 'batchDispatch', id: this.session.id, sequence: fields.sequence,
        serverUs: Math.round(this.clock() * 1_000), firstUs: fields.events[0]?.[0] ?? null,
        throughUs: fields.throughUs, count: fields.events.length,
      }));
    }
    this.device?.emit(name, { v: VERSION, id: this.session.id, ...fields });
  }

  capacityThrough(confirmedEvent) {
    // Count all events that the device may still be holding, and keep chord ticks intact.
    const firstOutsideCapacity = this.score.events[confirmedEvent + DEVICE_QUEUE_CAPACITY];
    return firstOutsideCapacity ? firstOutsideCapacity[0] - 1 : this.score.durationUs;
  }

  fill(untilUs, minimumAdvanceUs = REFILL_STEP_US) {
    const session = this.session;
    const throughUs = Math.min(untilUs, this.capacityThrough(session.confirmedEvent));
    if (throughUs <= session.throughUs) return;
    if (throughUs < this.score.durationUs && throughUs - session.throughUs < minimumAdvanceUs &&
        session.throughUs - this.position() >= MIN_PREBUFFER_US) return;
    const events = this.score.events;
    let end = session.nextEvent;
    while (end < events.length && events[end][0] <= throughUs) {
      if (end - session.nextEvent === BATCH_SIZE) {
        this.batch(end, session.throughUs);
      }
      end++;
    }
    this.batch(end, throughUs);
  }

  fillBetweenReports() {
    const estimate = Math.min(this.position(), this.positionUs + MAX_UNCONFIRMED_ADVANCE_US);
    this.fill(estimate + TARGET_US);
  }

  batch(end, throughUs) {
    const session = this.session;
    this.send('pianoBatch', {
      sequence: session.sequence++,
      throughUs,
      events: this.score.events.slice(session.nextEvent, end),
    });
    session.nextEvent = end;
    session.throughUs = throughUs;
  }

  deviceStatus(socket, status) {
    const session = this.session;
    if (socket !== this.device) return;
    const preparing = this.preparing;
    if (preparing?.fullSong && status?.v === VERSION && status.id === preparing.id &&
        status.state === 'fault') {
      preparing.controller.abort(new Error(typeof status.reason === 'string'
        ? status.reason.slice(0, 120) : 'Piano stopped during score preparation'));
      return;
    }
    if (!session) return;
    if (status?.v !== VERSION || status.id !== session.id) {
      this.traceDevice('deviceStatusRejected', {
        cause: status?.v !== VERSION ? 'protocol' : 'session',
        reportedId: Number.isSafeInteger(status?.id) ? status.id : null,
      });
      return;
    }
    const { state, positionUs } = status;
    const traceFields = {
      state: ['fault', 'ended', 'armed', 'playing'].includes(state) ? state : 'unknown',
      reportedUs: Number.isSafeInteger(positionUs) ? positionUs : null,
      previousUs: this.positionUs,
      throughUs: session.throughUs,
      receivedThroughUs: Number.isSafeInteger(status.receivedThroughUs) ? status.receivedThroughUs : null,
      nextSequence: Number.isSafeInteger(status.nextSequence) ? status.nextSequence : null,
      gapMs: Math.round(this.clock() - session.updatedAt),
    };
    if (state === 'fault') {
      this.traceDevice('deviceStatusAccepted', traceFields);
      const faultPosition = Number.isSafeInteger(positionUs) && positionUs >= session.startUs &&
        positionUs <= this.score.durationUs ? positionUs : this.position();
      this.stop(typeof status.reason === 'string' ? status.reason.slice(0, 100) : 'Piano stopped', faultPosition);
    } else if (state === 'ended') {
      if (positionUs !== undefined && positionUs !== this.score.durationUs) {
        this.traceDevice('deviceStatusRejected', traceFields);
        return;
      }
      this.traceDevice('deviceStatusAccepted', traceFields);
      this.session = null;
      this.positionUs = this.score.durationUs;
      if (this.advancePlaylist()) return;
      if (this.songLoop && !this.loadingPath) {
        void this.restartSong(this.score);
        return;
      }
    } else if (state === 'armed' || state === 'playing') {
      if (!Number.isSafeInteger(positionUs) || positionUs < this.positionUs ||
          positionUs > session.throughUs || (session.state === 'playing' && state === 'armed')) {
        this.traceDevice('deviceStatusRejected', traceFields);
        return;
      }
      this.traceDevice('deviceStatusAccepted', traceFields);
      session.state = state;
      session.updatedAt = this.clock();
      this.positionUs = positionUs;
      if (session.state === 'playing' && !session.fullSong) {
        const events = this.score.events;
        while (session.confirmedEvent < session.nextEvent && events[session.confirmedEvent][0] < this.positionUs) {
          session.confirmedEvent++;
        }
        this.fill(this.positionUs + TARGET_US);
      }
    } else {
      this.traceDevice('deviceStatusRejected', traceFields);
      return;
    }
    this.publish();
  }

  tick() {
    const session = this.session;
    const now = this.clock();
    if (!session) {
      const preparing = this.preparing;
      if (preparing?.fullSong && now - preparing.heartbeatAt >= HEARTBEAT_MS) {
        preparing.device.emit('pianoHeartbeat', { v: VERSION, id: preparing.id });
        preparing.heartbeatAt = now;
      }
      if (this.freePlayKeys.size && now - this.freePlayHeartbeatAt >= HEARTBEAT_MS) {
        this.sendFreePlay('pianoFreePlayHeartbeat');
      }
      return;
    }
    if (now - session.updatedAt >= DEVICE_TIMEOUT_MS) {
      this.traceDevice('deviceProgressTimeout', {
        state: session.state, lastReportedUs: this.positionUs, throughUs: session.throughUs,
        gapMs: Math.round(now - session.updatedAt),
      });
      this.stop('Piano stopped reporting playback');
      this.publish();
    } else if (now - session.heartbeatAt >= HEARTBEAT_MS) {
      this.send('pianoHeartbeat');
      session.heartbeatAt = now;
      if (!session.fullSong && session.state === 'playing' && now - session.updatedAt >= HEARTBEAT_MS) {
        const previous = session.throughUs;
        this.fillBetweenReports();
        if (previous !== session.throughUs) this.publish();
      }
    }
  }
}

function shuffleSongs(songs, previousId) {
  for (let index = songs.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [songs[index], songs[other]] = [songs[other], songs[index]];
  }
  if (songs.length > 1 && songs[0].id === previousId) {
    const other = 1 + Math.floor(Math.random() * (songs.length - 1));
    [songs[0], songs[other]] = [songs[other], songs[0]];
  }
}

function percentage(value) {
  if ((typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) ||
      !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 100) {
    throw new Error('Expected a percentage between 0 and 100');
  }
  return Number(value);
}

module.exports = { Playback, VERSION };
