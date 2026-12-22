const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { writeMidi } = require('midi-file');
const { start } = require('../main');

function until(socket, name, accept = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, onEvent);
      reject(new Error('Timed out waiting for ' + name));
    }, 2500);
    function onEvent(value) {
      if (!accept(value)) return;
      clearTimeout(timer);
      socket.off(name, onEvent);
      resolve(value);
    }
    socket.on(name, onEvent);
  });
}

test('two browsers and a device exchange song playback and free play over real WebSockets', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'piano-fixture-'));
  const database = path.join(directory, 'new-library', 'db.json');
  const app = await start({ host: '127.0.0.1', httpPort: 0, socketPort: 0, database, midiDirectory: directory, logger: false });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await app.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const api = 'http://127.0.0.1:' + app.httpPort + '/api/';
  const origin = 'http://127.0.0.1:' + app.socketPort;
  assert.deepEqual(await (await fetch(api + 'crud')).json(), []);
  assert.equal((await fetch(api + 'categories', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test' }),
  })).status, 201);
  assert.deepEqual(await (await fetch(api + 'categories')).json(), ['Test']);
  const data = new FormData();
  data.set('title', 'Fixture');
  data.set('composer', 'Test');
  data.set('category', 'Test');
  const score = writeMidi({ header: { format: 0, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 80 },
    { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 0 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] });
  data.set('midiFile', new Blob([Uint8Array.from(score)]), 'fixture.mid');
  const added = await fetch(api + 'crud', { method: 'POST', body: data });
  assert.equal(added.status, 201, await added.clone().text());
  const song = await added.json();
  assert.deepEqual(await (await fetch(api + 'crud')).json(), [song]);
  assert.equal((await fetch(api + 'crud/' + song.id + '/midi')).status, 200);
  const edit = await fetch(api + 'crud/' + song.id, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Renamed fixture', composer: 'New composer', category: 'Test' }),
  });
  assert.equal(edit.status, 200);
  const editedSong = await edit.json();
  assert.deepEqual(editedSong, { ...song, title: 'Renamed fixture', composer: 'New composer' });
  assert.equal((await fs.readFile(database, 'utf8')).includes('Renamed fixture'), true);
  assert.equal((await fetch(api + 'crud/' + song.id, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Invalid', composer: 'Test', category: 'Missing' }),
  })).status, 400);
  assert.deepEqual(await (await fetch(api + 'crud')).json(), [editedSong]);

  function connect() {
    const socket = io(origin, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    return socket;
  }
  const browser1 = connect();
  const browser2 = connect();
  const piano = connect();
  const ready = until(browser2, 'playbackState', state => state.deviceConnected);
  const welcome = until(piano, 'deviceWelcome');
  piano.emit('deviceHello', { v: 1, freePlay: true });
  const [idle] = await Promise.all([ready, welcome]);
  assert.equal(idle.freePlayAvailable, true);
  assert.equal(idle.song, null);
  assert.deepEqual(await browser1.emitWithAck('volume', 37), { ok: true });
  const down = until(piano, 'pianoFreePlayKey');
  assert.deepEqual(await browser1.emitWithAck('freePlayKey', { note: 60, pressed: true }), { ok: true });
  assert.deepEqual(await down, { v: 1, id: 0, note: 60, pressed: true, volume: 37 });
  await until(piano, 'pianoFreePlayHeartbeat');
  const up = until(piano, 'pianoFreePlayKey');
  browser1.emit('freePlayKey', { note: 60, pressed: false });
  assert.deepEqual(await up, { v: 1, id: 0, note: 60, pressed: false });

  await browser1.emitWithAck('volume', 81);
  const held = until(piano, 'pianoFreePlayKey');
  await browser2.emitWithAck('freePlayKey', { note: 64, pressed: true });
  assert.deepEqual(await held, { v: 1, id: 0, note: 64, pressed: true, volume: 81 });
  const disconnectedKey = until(piano, 'pianoFreePlayKey');
  browser2.disconnect();
  assert.deepEqual(await disconnectedKey, { v: 1, id: 0, note: 64, pressed: false });
  const observer = connect();
  await until(observer, 'playbackState');
  await browser1.emitWithAck('freePlayKey', { note: 67, pressed: true });
  const mute = until(piano, 'pianoFreePlayStop');
  await browser1.emitWithAck('volume', 0);
  assert.deepEqual(await mute, { v: 1, id: 0 });
  await browser1.emitWithAck('volume', 81);
  const selected = until(observer, 'playbackState', state => state.song?.id === song.id);
  const paddingUs = 400_000;
  const durationUs = 500_000 + 2 * paddingUs;
  browser1.emit('loadMidi', { midiPath: song.midiPath, paddingUs });
  const snapshot = await selected;
  assert.equal(snapshot.song.title, 'Renamed fixture');
  assert.equal(snapshot.visualization.paddingMs, 400);
  assert.equal(snapshot.visualization.durationMs, 1300);
  const renamedWhileSelected = until(observer, 'playbackState', state => state.song?.title === 'Live rename');
  assert.equal((await fetch(api + 'crud/' + song.id, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Live rename', composer: 'New composer', category: 'Test' }),
  })).status, 200);
  assert.equal((await renamedWhileSelected).song.title, 'Live rename');
  const tilesUrl = api + 'visualization/tiles/' + snapshot.visualization.revision;
  const tilePayload = await (await fetch(tilesUrl)).json();
  assert.equal(tilePayload.revision, snapshot.visualization.revision);
  assert.deepEqual(tilePayload.tiles, [{ note: 60, startMs: 400, endMs: 900, velocity: 80, track: 0 }]);
  const prepare = until(piano, 'pianoPrepare');
  const arm = until(piano, 'pianoArm');
  const batch = until(piano, 'pianoBatch');
  await browser1.emitWithAck('freePlayKey', { note: 60, pressed: true });
  const takeover = until(piano, 'pianoFreePlayStop');
  browser1.emit('play');
  assert.deepEqual(await takeover, { v: 1, id: 0 });
  const command = await prepare;
  await arm;
  assert.equal(command.durationUs, durationUs);
  assert.deepEqual((await batch).events, [[400_000, 60, 80], [900_000, 60, 0]]);
  const playing = until(observer, 'playbackState', state => state.state === 'playing');
  piano.emit('deviceStatus', { v: 1, id: command.id, state: 'playing', positionUs: 0 });
  assert.equal((await playing).freePlayAvailable, false);
  const countKeys = t.mock.fn();
  piano.on('pianoFreePlayKey', countKeys);
  await browser1.emitWithAck('freePlayKey', { note: 72, pressed: true });
  observer.disconnect();
  const rejoined = connect();
  assert.equal((await until(rejoined, 'playbackState')).state, 'playing');
  assert.equal(countKeys.mock.callCount(), 0);
  piano.off('pianoFreePlayKey', countKeys);

  const paused = until(rejoined, 'playbackState', state => state.state === 'paused');
  const stop = until(piano, 'pianoStop');
  browser1.emit('pause');
  const pausedState = await paused;
  assert.equal(pausedState.song.id, song.id);
  assert.equal(pausedState.freePlayAvailable, true);
  assert.deepEqual(await stop, { v: 1, id: command.id });

  const pausedDown = until(piano, 'pianoFreePlayKey');
  browser1.emit('freePlayKey', { note: 72, pressed: true });
  assert.deepEqual(await pausedDown, { v: 1, id: 0, note: 72, pressed: true, volume: 81 });
  const pausedUp = until(piano, 'pianoFreePlayKey');
  browser1.emit('freePlayKey', { note: 72, pressed: false });
  assert.deepEqual(await pausedUp, { v: 1, id: 0, note: 72, pressed: false });

  const disconnected = until(rejoined, 'playbackState', state => !state.deviceConnected);
  piano.disconnect();
  assert.equal((await disconnected).freePlayAvailable, false);

  const fullPiano = connect();
  const fullWelcome = until(fullPiano, 'deviceWelcome');
  fullPiano.emit('deviceHello', { v: 1, fullSong: 1 });
  assert.deepEqual(await fullWelcome, { v: 1, fullSong: 1 });

  const pianoEvents = [];
  fullPiano.onAny(name => pianoEvents.push(name));
  const beginScore = until(fullPiano, 'pianoScoreBegin');
  const playFull = browser1.timeout(2500).emitWithAck('play', {});
  const begin = await beginScore;
  assert.equal(begin.revision, snapshot.visualization.revision);
  assert.equal(begin.durationUs, durationUs);
  assert.equal(begin.count, 2);
  const firstChunk = until(fullPiano, 'pianoScoreChunk');
  const ack = (next, ready = false) => fullPiano.emit('deviceScoreStatus', {
    v: 1, id: begin.id, next, ready,
  });
  ack(0);
  const chunk = await firstChunk;
  const records = Buffer.from(chunk.base64, 'base64');
  assert.equal(records.length, 16);
  assert.equal(records.readUIntLE(0, 6), 400_000);
  assert.equal(records.readUIntLE(8, 6), 900_000);
  assert.equal(records[15], 0);
  const commitScore = until(fullPiano, 'pianoScoreCommit');
  ack(records.length);
  await commitScore;
  assert.ok(!pianoEvents.includes('pianoArm'));
  const fullArm = until(fullPiano, 'pianoArm');
  ack(records.length, true);
  assert.deepEqual(await playFull, { ok: true });
  assert.equal((await fullArm).id, begin.id);
  const loopEnabled = until(rejoined, 'playbackState', state => state.songLoop);
  assert.deepEqual(await browser1.emitWithAck('setSongLoop', true), { ok: true });
  await loopEnabled;
  let session = begin;
  for (let repeat = 0; repeat < 2; repeat++) {
    const nextScore = until(fullPiano, 'pianoScoreBegin');
    fullPiano.emit('deviceStatus', { v: 1, id: session.id, state: 'ended', positionUs: durationUs });
    const next = await nextScore;
    assert.notEqual(next.id, session.id);
    assert.equal(next.revision, begin.revision);
    const nextPrepare = until(fullPiano, 'pianoPrepare');
    const nextArm = until(fullPiano, 'pianoArm');
    fullPiano.emit('deviceScoreStatus', { v: 1, id: next.id, next: records.length, ready: true });
    assert.equal((await nextPrepare).positionUs, 0);
    assert.equal((await nextArm).id, next.id);
    session = next;
  }
  const loopDisabled = until(rejoined, 'playbackState', state => !state.songLoop);
  assert.deepEqual(await browser1.emitWithAck('setSongLoop', false), { ok: true });
  await loopDisabled;
  const completed = until(rejoined, 'playbackState', state => state.position === 100);
  fullPiano.emit('deviceStatus', { v: 1, id: session.id, state: 'ended', positionUs: durationUs });
  assert.equal((await completed).state, 'paused');
  assert.ok(!pianoEvents.includes('pianoBatch'));

  assert.equal((await fetch(api + 'crud/' + song.id, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(tilesUrl)).status, 404);
});

test('playlists persist and drive ordered, shuffled and looping playback for shared browsers', { timeout: 20_000 }, async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'piano-playlists-'));
  const database = path.join(directory, 'db.json');
  const songs = ['One', 'Two', 'Three'].map((title, index) => ({
    id: index + 1, title, composer: 'Test', category: 'Test', midiPath: `song-${index + 1}.mid`,
  }));
  const midi = Buffer.from(writeMidi({ header: { format: 0, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 80 },
    { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 0 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  await fs.writeFile(database, JSON.stringify({ songs, categories: [{ id: 1, name: 'Test' }] }));
  await Promise.all(songs.map(song => fs.writeFile(path.join(directory, song.midiPath), midi)));
  const options = { host: '127.0.0.1', httpPort: 0, socketPort: 0, database, midiDirectory: directory, logger: false };
  let app = await start(options);
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await app.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const api = (route, method = 'GET', body) => fetch(`http://127.0.0.1:${app.httpPort}/api/${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  assert.deepEqual(await (await api('playlists')).json(), []);
  assert.equal((await api('playlists', 'POST', { name: '  ' })).status, 400);
  assert.equal((await api('playlists', 'POST', { name: 'Invalid', songIds: [99] })).status, 400);
  const created = await api('playlists', 'POST', { name: ' Set ' });
  assert.equal(created.status, 201);
  const playlist = await created.json();
  assert.deepEqual(playlist, { id: 1, name: 'Set', songIds: [] });
  const route = 'playlists/' + playlist.id;
  assert.equal((await api(route, 'PATCH', { songIds: [2, 2] })).status, 400);
  assert.deepEqual(await (await api(route)).json(), playlist);
  const edited = { id: playlist.id, name: 'Evening', songIds: [3, 1, 2] };
  assert.deepEqual(await (await api(route, 'PATCH', { songIds: edited.songIds, name: edited.name })).json(), edited);
  assert.equal((await api('playlists/999')).status, 404);
  await app.close();
  app = await start(options);
  assert.deepEqual(await (await api('playlists')).json(), [edited]);

  const connect = () => {
    const socket = io(`http://127.0.0.1:${app.socketPort}`, { transports: ['websocket'], reconnection: false });
    sockets.push(socket);
    return socket;
  };
  const browser = connect();
  const observer = connect();
  const reportArm = ({ v, id }) => piano.emit('deviceStatus', { v, id, state: 'armed', positionUs: 0 });
  let piano = connect();
  piano.on('pianoArm', reportArm);
  const ready = until(observer, 'playbackState', state => state.deviceConnected);
  piano.emit('deviceHello', { v: 1 });
  await ready;
  const command = (name, value) => browser.timeout(2500).emitWithAck(name, value);
  assert.equal((await command('playPlaylist', { id: 999 })).ok, false);
  assert.equal((await command('playPlaylist', { id: playlist.id, shuffle: 'true' })).ok, false);
  const waitForSong = () => until(observer, 'playbackState',
    state => state.playlist && state.state === 'armed');
  const arm = () => until(piano, 'pianoArm');
  const end = id => piano.emit('deviceStatus', { v: 1, id, state: 'ended', positionUs: 4_500_000 });
  async function startRun(modes) {
    const song = waitForSong();
    const armed = arm();
    assert.deepEqual(await command('playPlaylist', { id: playlist.id, ...modes }), { ok: true });
    return { state: await song, session: (await armed).id };
  }
  async function advance({ session }) {
    const song = waitForSong();
    const armed = arm();
    end(session);
    return { state: await song, session: (await armed).id };
  }

  const first = await startRun({});
  const second = await advance(first);
  const third = await advance(second);
  assert.deepEqual([first, second, third].map(run => run.state.song.id), edited.songIds);
  assert.deepEqual([first, second, third].map(run => run.state.playlist.track), [1, 2, 3]);
  const finished = until(observer, 'playbackState', state => state.playlist === null && state.position === 100);
  end(third.session);
  assert.equal((await finished).state, 'paused');

  const looping = await startRun({ loop: true });
  const wrapped = await advance(await advance(await advance(looping)));
  assert.equal(wrapped.state.song.id, edited.songIds[0]);
  assert.equal(wrapped.state.playlist.track, 1);

  piano = connect();
  piano.on('pianoArm', reportArm);
  let transferredBytes = 0;
  let committedScores = 0;
  piano.on('pianoScoreBegin', ({ v, id }) => {
    transferredBytes = 0;
    piano.emit('deviceScoreStatus', { v, id, next: 0, ready: false });
  });
  piano.on('pianoScoreChunk', ({ v, id, offset, base64 }) => {
    transferredBytes = offset + Buffer.from(base64, 'base64').length;
    piano.emit('deviceScoreStatus', { v, id, next: transferredBytes, ready: false });
  });
  piano.on('pianoScoreCommit', ({ v, id }) => {
    committedScores++;
    piano.emit('deviceScoreStatus', { v, id, next: transferredBytes, ready: true });
  });
  const fullWelcome = until(piano, 'deviceWelcome');
  piano.emit('deviceHello', { v: 1, fullSong: 1 });
  assert.deepEqual(await fullWelcome, { v: 1, fullSong: 1 });

  t.mock.method(Math, 'random', () => 0);
  const shuffled = await startRun({ shuffle: true, loop: true });
  const shuffledSecond = await advance(shuffled);
  const shuffledThird = await advance(shuffledSecond);
  const shuffledIds = [shuffled, shuffledSecond, shuffledThird].map(run => run.state.song.id);
  assert.notDeepEqual(shuffledIds, edited.songIds);
  assert.deepEqual(new Set(shuffledIds), new Set(edited.songIds));
  assert.notEqual((await advance(shuffledThird)).state.song.id, shuffledThird.state.song.id);
  assert.equal(committedScores, 4);
  const rejoined = connect();
  const joinedState = await until(rejoined, 'playbackState', state => state.playlist?.shuffle === true);
  assert.equal(joinedState.playlist.loop, true);

  const standalone = until(observer, 'playbackState', state => state.playlist === null && state.song?.id === 1);
  assert.deepEqual(await command('loadMidi', songs[0].midiPath), { ok: true });
  await standalone;

  const changed = until(observer, 'playlistsChanged');
  assert.equal((await api('crud/2', 'DELETE')).status, 200);
  await changed;
  assert.deepEqual((await (await api(route)).json()).songIds, [3, 1]);
  const deletedRun = await startRun({ loop: true });
  const cleared = until(observer, 'playbackState', state => state.playlist === null);
  assert.equal((await api(route, 'DELETE')).status, 200);
  await cleared;
  const lastSongFinished = until(observer, 'playbackState', state => state.position === 100);
  end(deletedRun.session);
  assert.equal((await lastSongFinished).playlist, null);
  assert.equal((await api(route)).status, 404);
  for (const socket of sockets) socket.disconnect();
  await app.close();
  app = await start(options);
  assert.deepEqual(await (await api('playlists')).json(), []);
});

test('Arduino-style Engine.IO polling upgrade carries the device handshake', async t => {
  const app = await start({ host: '127.0.0.1', httpPort: 0, socketPort: 0, logger: false });
  t.after(() => app.close());
  const endpoint = '127.0.0.1:' + app.socketPort + '/socket.io/?EIO=4';
  const response = await fetch('http://' + endpoint + '&transport=polling');
  const opening = await response.text();
  assert.ok(opening.startsWith('0'));
  const { sid } = JSON.parse(opening.slice(1));
  const device = new WebSocket('ws://' + endpoint + '&transport=websocket&sid=' + sid);
  const messages = [];
  device.onmessage = event => {
    messages.push(event.data);
    if (event.data === '42["pianoIdentify",{"v":1}]') {
      device.send('42["deviceHello",{"v":1}]');
    }
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(messages.join(', '))), 2500);
    device.addEventListener('open', () => {
      device.send('2probe');
      device.send('5');
      device.send('40/');
    });
    device.addEventListener('message', event => {
      if (event.data === '42["deviceWelcome",{"v":1}]') {
        clearTimeout(timer);
        resolve();
      }
    });
    device.addEventListener('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  }).finally(() => device.close());
});
