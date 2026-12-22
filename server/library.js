const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BadRequestException, NotFoundException } = require('@nestjs/common');
const { readTimeline, viewportPadding } = require('./midi');
const { MAESTRO_VERSION, MAESTRO_ATTRIBUTION, readMaestro, maestroPath } = require('./maestro');

const MAX_MIDI_BYTES = 2 * 1024 * 1024;

class Library {
  constructor(file, directory) {
    this.file = file;
    this.directory = directory;
    this.maestro = path.join(path.dirname(file), 'catalog', MAESTRO_VERSION);
    this.pendingWrite = Promise.resolve();
  }

  async read() {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { songs: [], categories: [] };
      throw error;
    }
  }

  update(action) {
    const pending = this.pendingWrite.then(async () => {
      const data = await this.read();
      const result = await action(data);
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`);
        await fs.rename(temporary, this.file);
      } finally {
        await fs.rm(temporary, { force: true });
      }
      return result;
    });
    this.pendingWrite = pending.catch(() => {});
    return pending;
  }

  addCategory(name) {
    name = requiredText(name, 'Category');
    return this.update(data => {
      if (data.categories.some(category => category.name === name)) {
        throw new BadRequestException('Category already exists');
      }
      const category = { id: nextId(data.categories), name };
      data.categories.push(category);
      return category;
    });
  }

  async importMaestro() {
    const entries = await readMaestro(this.maestro);
    if (!entries.length) return;

    const state = await this.read();
    const seen = new Set(state.maestroImported);
    if (entries.every(entry => seen.has(entry.file))) return;

    await this.update(data => {
      const imported = new Set(data.maestroImported);
      if (!data.categories.some(category => category.name === 'Classical')) {
        data.categories.push({ id: nextId(data.categories), name: 'Classical' });
      }
      let id = Math.max(data.nextSongId ?? 1, nextId(data.songs));
      for (const { file, year, duration, title, composer } of entries) {
        if (imported.has(file)) continue;
        data.songs.push({
          id,
          title,
          composer,
          category: 'Classical',
          midiPath: 'catalog/' + MAESTRO_VERSION + '/' + file,
          catalog: { ...MAESTRO_ATTRIBUTION, file, year, duration },
        });
        imported.add(file);
        id++;
      }
      data.maestroImported = [...imported];
      data.nextSongId = id;
    });
  }

  async addSong(body, file) {
    const title = requiredText(body.title, 'Title');
    const composer = requiredText(body.composer, 'Composer');
    const category = requiredText(body.category, 'Category');
    if (!file || !/\.midi?$/i.test(file.originalname)) throw new BadRequestException('A MIDI file is required');
    try {
      readTimeline(file.buffer);
    } catch (error) {
      throw new BadRequestException(String(error.message || error));
    }
    const fileName = `${randomUUID()}.mid`;
    const target = path.join(this.directory, fileName);
    await fs.mkdir(this.directory, { recursive: true });
    await fs.writeFile(target, file.buffer, { flag: 'wx' });
    try {
      return await this.update(data => {
        if (!data.categories.some(entry => entry.name === category)) {
          throw new BadRequestException('Unknown category');
        }
        const id = Math.max(data.nextSongId ?? 1, nextId(data.songs));
        const song = { id, title, composer, category, midiPath: `./assets/midi/${fileName}` };
        data.nextSongId = id + 1;
        data.songs.push(song);
        return song;
      });
    } catch (error) {
      await fs.rm(target, { force: true });
      throw error;
    }
  }

  removeSong(id) {
    return this.update(data => {
      const index = data.songs.findIndex(song => song.id === id);
      if (index === -1) throw new NotFoundException('Unknown song');
      for (const playlist of data.playlists ?? []) {
        playlist.songIds = playlist.songIds.filter(songId => songId !== id);
      }
      // Keep the MIDI file for recovery and any references outside this library.
      return data.songs.splice(index, 1)[0];
    });
  }

  updateSong(id, body) {
    const title = requiredText(body?.title, 'Title');
    const composer = requiredText(body?.composer, 'Composer');
    const category = requiredText(body?.category, 'Category');
    return this.update(data => {
      const song = data.songs.find(entry => entry.id === id);
      if (!song) throw new NotFoundException('Unknown song');
      if (!data.categories.some(entry => entry.name === category)) {
        throw new BadRequestException('Unknown category');
      }
      Object.assign(song, { title, composer, category });
      return song;
    });
  }

  async playlists() {
    return (await this.read()).playlists ?? [];
  }

  async getPlaylist(id) {
    return findPlaylist(await this.read(), id);
  }

  addPlaylist(body) {
    return this.update(data => {
      const details = playlistDetails(data, { songIds: [], ...body });
      const playlists = data.playlists ??= [];
      const id = Math.max(data.nextPlaylistId ?? 1, nextId(playlists));
      const playlist = { id, ...details };
      playlists.push(playlist);
      data.nextPlaylistId = id + 1;
      return playlist;
    });
  }

  updatePlaylist(id, body) {
    return this.update(data => {
      const playlist = findPlaylist(data, id);
      Object.assign(playlist, playlistDetails(data, { ...playlist, ...body }));
      return playlist;
    });
  }

  removePlaylist(id) {
    return this.update(data => {
      const removed = findPlaylist(data, id);
      data.playlists = data.playlists.filter(playlist => playlist !== removed);
      return removed;
    });
  }

  async loadPlaylist(id) {
    const data = await this.read();
    const playlist = findPlaylist(data, id);
    const songs = new Map(data.songs.map(song => [song.id, song]));
    return { playlist, songs: playlist.songIds.map(songId => songs.get(songId)).filter(Boolean) };
  }

  async midi(song, { validateCatalog = true } = {}) {
    const name = path.posix.basename(song.midiPath.replaceAll('\\', '/'));
    if (!/\.midi?$/i.test(name) || name.includes(':')) throw new NotFoundException('MIDI file unavailable');
    const catalogSong = song.catalog?.dataset === MAESTRO_ATTRIBUTION.dataset;
    const target = catalogSong ? await maestroPath(this.maestro, song.catalog.file) : path.join(this.directory, name);
    const handle = await fs.open(target, 'r').catch(error => {
      if (error.code === 'ENOENT') throw new NotFoundException('MIDI file unavailable');
      throw error;
    });
    try {
      const buffer = Buffer.alloc(MAX_MIDI_BYTES + 1);
      let count = 0;
      while (count < buffer.length) {
        const { bytesRead } = await handle.read(buffer, count, buffer.length - count);
        if (!bytesRead) break;
        count += bytesRead;
      }
      if (count > MAX_MIDI_BYTES) throw new BadRequestException('MIDI file exceeds 2 MiB');
      const bytes = buffer.subarray(0, count);
      if (catalogSong && validateCatalog) {
        try {
          readTimeline(bytes);
        } catch {
          throw new BadRequestException('Catalog MIDI is invalid');
        }
      }
      return bytes;
    } finally {
      await handle.close();
    }
  }

  async load(midiPath, paddingUs) {
    const song = (await this.read()).songs.find(item => item.midiPath === midiPath);
    if (!song) throw new NotFoundException('Unknown song');
    return { song, ...readTimeline(await this.midi(song, { validateCatalog: false }), viewportPadding(paddingUs)) };
  }
}

function nextId(items) {
  return items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
}

function findPlaylist(data, id) {
  const playlist = data.playlists?.find(entry => entry.id === id);
  if (!playlist) throw new NotFoundException('Unknown playlist');
  return playlist;
}

function playlistDetails(data, body) {
  const name = requiredText(body?.name, 'Playlist name');
  const songIds = body?.songIds;
  if (!Array.isArray(songIds)) throw new BadRequestException('Playlist songs must be an array of song IDs');
  const knownIds = new Set(data.songs.map(song => song.id));
  if (songIds.some(id => !knownIds.has(id))) throw new BadRequestException('Playlist contains an unknown song');
  if (new Set(songIds).size !== songIds.length) throw new BadRequestException('Playlist contains a duplicate song');
  return { name, songIds };
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new BadRequestException(`${label} must contain 1 to 200 characters`);
  }
  return value.trim();
}

module.exports = { Library, MAX_MIDI_BYTES };
