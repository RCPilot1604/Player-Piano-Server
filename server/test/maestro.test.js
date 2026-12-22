const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { writeMidi } = require('midi-file');
const { start } = require('../main');

const midi = Buffer.from(writeMidi({ header: { format: 0, ticksPerBeat: 480 }, tracks: [[
  { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 80 },
  { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 0 },
  { type: 'endOfTrack', deltaTime: 0 },
]] }));

test('MAESTRO shares CRUD and playback with installed MIDI, preserving import identity across restarts', { timeout: 15_000 }, async t => {
  const data = await fs.mkdtemp(path.join(tmpdir(), 'piano-maestro-'));
  const database = path.join(data, 'db.json');
  const midiDirectory = path.join(data, 'midi');
  const catalog = path.join(data, 'catalog', 'maestro-v3.0.0');
  const folder = path.join(catalog, '2018');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(midiDirectory);
  const songs = [{ id: 12, title: 'Uploaded', composer: 'One', category: 'Jazz', midiPath: 'local.mid' }];
  await fs.writeFile(database, JSON.stringify({ songs, categories: [{ id: 1, name: 'Jazz' }] }));
  await fs.writeFile(path.join(midiDirectory, 'local.mid'), midi);
  await fs.writeFile(path.join(folder, 'second.midi'), midi);
  await fs.writeFile(path.join(catalog, 'maestro-v3.0.0.json'), JSON.stringify({
    canonical_composer: { 0: 'Z', 1: 'Bach', 2: 'Bach' },
    canonical_title: { 0: 'Piece', 1: 'Prelude', 2: 'Prelude' },
    year: { 0: 2018, 1: 2018, 2: 2018 },
    duration: { 0: 3, 1: 2, 2: 4 },
    midi_filename: { 0: '2018/missing.midi', 1: '2018/second.midi', 2: '2018/third.midi' },
  }));

  const options = { host: '127.0.0.1', httpPort: 0, socketPort: 0, database, midiDirectory, logger: false };
  let app = await start(options);
  let browser = io('http://127.0.0.1:' + app.socketPort, { transports: ['websocket'], reconnection: false });
  t.after(async () => {
    browser.disconnect();
    await app.close();
    await fs.rm(data, { recursive: true, force: true });
  });
  const api = route => 'http://127.0.0.1:' + app.httpPort + '/api/' + route;
  const list = async () => (await fetch(api('crud'))).json();
  const imported = await list();
  assert.deepEqual(imported.map(song => [song.id, song.title, song.category]), [
    [12, 'Uploaded', 'Jazz'], [13, 'Prelude', 'Classical'], [14, 'Prelude', 'Classical'], [15, 'Piece', 'Classical'],
  ]);
  assert.equal(imported[1].catalog.license, 'CC BY-NC-SA 4.0');
  assert.deepEqual(await fs.readdir(midiDirectory), ['local.mid']);
  assert.deepEqual(await (await fetch(api('categories'))).json(), ['Jazz', 'Classical']);
  const handle = await fetch(api('crud/13/midi'));
  assert.equal(handle.status, 200);
  assert.deepEqual(Buffer.from(await handle.arrayBuffer()), midi);
  assert.equal((await fetch(api('crud/15/midi'))).status, 404);
  await fs.writeFile(path.join(folder, 'third.midi'), 'invalid midi');
  assert.equal((await fetch(api('crud/14/midi'))).status, 400);
  assert.deepEqual(await browser.timeout(2000).emitWithAck('loadMidi', imported[1].midiPath), { ok: true });
  const error = await browser.timeout(2000).emitWithAck('loadMidi', imported[3].midiPath);
  assert.equal(error.ok, false);
  const state = new Promise(resolve => browser.once('playbackState', resolve));
  browser.emit('getPlaybackState');
  assert.equal((await state).song.id, 13);

  const edits = { title: 'Edited Prelude', composer: 'J. S. Bach', category: 'Jazz' };
  const patchSong = body => fetch(api('crud/13'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal((await patchSong({ ...edits, category: 'Unknown' })).status, 400);
  const editedState = new Promise(resolve => browser.once('playbackState', resolve));
  const edited = { ...imported[1], ...edits };
  const response = await patchSong(edits);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), edited);
  assert.deepEqual((await editedState).song, edited);

  assert.equal((await fetch(api('crud/15'), { method: 'DELETE' })).status, 200);
  browser.disconnect();
  await app.close();
  app = await start(options);
  assert.deepEqual(await list(), [imported[0], edited, imported[2]]);

  browser = io('http://127.0.0.1:' + app.socketPort, { transports: ['websocket'], reconnection: false });
  assert.deepEqual(await browser.timeout(2000).emitWithAck('loadMidi', edited.midiPath), { ok: true });
  const unloaded = new Promise(resolve => browser.once('playbackState', resolve));
  assert.equal((await fetch(api('crud/13'), { method: 'DELETE' })).status, 200);
  assert.equal((await unloaded).song, null);
  assert.equal((await fetch(api('crud/13/midi'))).status, 404);
  assert.deepEqual(await fs.readFile(path.join(folder, 'second.midi')), midi);
  browser.disconnect();
  await app.close();
  app = await start(options);
  assert.deepEqual(await list(), [imported[0], imported[2]]);
  await app.close();
  await fs.writeFile(path.join(catalog, 'maestro-v3.0.0.json'), 'invalid metadata');
  app = await start(options);
  assert.deepEqual(await list(), [imported[0], imported[2]]);
});
