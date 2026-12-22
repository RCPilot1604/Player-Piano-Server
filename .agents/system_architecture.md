# Player Piano Server architecture

Branch `branch-auto-calibration` uses the Angular browser client and a NestJS backend in `server/`. The server owns the selected song, playback state and volume. The ESP32 owns playback deadlines and actuator output.

| Boundary | Behavior |
| --- | --- |
| Browser | The song list and player share a Socket.IO connection. The server sends a full playback snapshot on connection and on state changes. HTTP and Socket.IO default to the browser page's hostname. Optional `piano-http-url` and `piano-socket-url` meta tags override their base URLs. |
| Library | The API serves GET/POST `/api/crud` and `/api/categories`, PATCH/DELETE `/api/crud/:id`, and GET `/api/crud/:id/midi`. It stores metadata in `db.json`, uploaded MIDI under `assets/midi/`, and MAESTRO MIDI under `catalog/maestro-v3.0.0/` next to the database. Playback requests select existing records. New uploads are validated and given generated file names. The song list offers edit and confirmed delete actions for uploads and MAESTRO imports. PATCH changes title, composer, and category together, validates the category, and updates a selected song in the shared playback snapshot. MAESTRO edits retain the performance reference and attribution. Deleting a record unloads it from playback and keeps its MIDI file for recovery. The recorded MAESTRO import history prevents deleted entries from returning on startup. |
| MIDI | `server/midi.js` builds a stable timeline for Standard MIDI Files in formats 0 and 1 using the score's tempo map. Timestamps are integer microseconds from the start of the score. Velocity zero represents Note Off. The old MIDI player is used only in a regression test. |
| Playback | `server/playback.js` serves one piano and any number of browsers. It aims to send 1.5 s before arming and keep 2 s ahead during playback, subject to the ESP32 event capacity. Refills normally advance the sent-through position by at least 250 ms. The server ends a stalled session. The device reports progress against its local clock. |
| Firmware | The WebSocket build consumes the versioned device protocol. The network task handles Socket.IO and JSON. The playback loop owns the buffer, note command queues, and PCA9635 writes. |

The browser commands are `loadMidi`, `play`, `pause`, `seek` (numeric percent), and `volume` (string or numeric percent). It receives `timeUpdate` (numeric percent) and `playbackState` (song, state, position, volume, device status and error). Command errors are sent as `playbackError`.

The Calibration link in the page header opens the panel served at /calibration by the backend. It captures mono audio in the browser with software gain, noise suppression and echo cancellation disabled. An AudioWorklet computes short K-weighted energy frames. The browser sends only strike measurements and trial decisions. The server coordinates one calibration run at a time and persists manual limits, raw phase measurements, the current loudness fit and bounceback outcomes in acoustic-calibration.json by default.

The OTA Upload buttons in both browser headers open the piano's LAN HTTPS updater directly at `https://192.168.0.136:8443/`. The existing OTA API can still redirect callers using the address of the registered device.

The ESP32 advertises acoustic calibration during registration. The server adds a compact per-key profile to playback preparation when supported, preserving the existing MIDI timing and velocity fields. The ESP32 applies the current volume to the per-key inverse loudness lookup as it schedules strikes. Firmware without that capability continues to use its local settings.

See the [verification document](verification.md) for setup, the wire contract, the tested repository revisions, and the bench procedure.

## Playlists

The library stores playlists as a name and an ordered list of distinct song IDs in `db.json`. The browser lists and creates playlists at `/api/playlists`. It reads, edits, and deletes individual playlists at `/api/playlists/:id` with GET, PATCH, and DELETE. Deleting a song also removes its references from saved playlists in the same write. The server emits `playlistsChanged` to refresh connected browsers after a write.

The browser sends `playPlaylist {id, shuffle, loop}` to start the shared queue. Each song uses the existing playback protocol. The server advances when the piano reports natural completion. Shuffle plays each song once per pass and reshuffles between loop passes. Loop restarts the playlist after its last song. The optional `playbackState.playlist` identifies the current playlist, playback modes, and progress through the order. Changes to a saved playlist apply the next time it is started. Deleting a playlist clears its queue while a song already playing can finish. Selecting a standalone song exits playlist playback.

For a standalone song, the browser sends `setSongLoop` with a boolean and the server publishes `playbackState.songLoop`. If enabled, natural completion starts a new session from position zero using the same score. Loading another song or starting a playlist clears the setting.

## Free play

On an idle device that advertises free play, the piano-roll keyboard sends `freePlayKey {note, pressed}` on pointer press and release. The server uses the global volume for each strike and tracks which browsers hold each key. It releases a key after its last holder lets go or disconnects, and clears all held keys on mute or when song playback starts. Release held keys before starting calibration. Calibration runs and test strikes reject new free-play presses.

A held key uses the lead tile color and a moving highlight until release. With reduced motion enabled, the key shows only the color.

## Falling-note visualization

The renderer uses the score schedule passed to the WebSocket batch sender. `GET /api/visualization/tiles/:revision` returns `{revision, tiles}` for the current score. Each tile carries `note`, `startMs`, `endMs`, `velocity` and `track`. The transport schedule omits track metadata, so these tiles use track 0. Replacing or unloading the score invalidates the previous revision.

The browser includes `paddingUs` in `loadMidi {midiPath, paddingUs}` and `playPlaylist {id, shuffle, loop, paddingUs}`. It measures the travel time from the top of the falling-note canvas to the keys at the current zoom. While parsing each song for playback, the server shifts MIDI events by that duration and adds the same duration after the original score ends. It releases any still-held notes at the start of the tail. Commands without a viewport use two seconds per end. The shared snapshot supplies `paddingMs` and a `timelineId` that stays stable across track selection and repeats. Each browser scales its canvas to that initial time span at its viewport height. Later zoom changes affect the local view, and opening a song again uses the current view to calculate new padding.

The additive `playbackState.visualization` contains `revision`, `positionMs`, `durationMs`, `startMs`, `epoch` and `playing`. Playing snapshots also carry `throughMs`, the sent-through score position. Tile motion starts when the ESP32 reports `playing`. The canvas and seek slider share one forward-moving browser clock. It corrects its rate between snapshots up to the sent-through position and resets on a new epoch. On a delayed progress report the server can extend the buffer from up to 500 ms of estimated advance, within the device queue capacity. The 1.5 s device timeout still requires a real progress report. New firmware includes its accepted batch sequence and score horizon in status reports for diagnosis. An ESP32 fault can distinguish an exhausted buffer from a missed note deadline. The two canvases share 88-key geometry, horizontal scrolling and a backing store sized for the device pixel ratio. Tile zoom changes the vertical time scale.

## Full-song device playback

The browser controls stay on the existing playback API. A device and server agree to full-song mode with `fullSong: 1` in their v1 hello and welcome. Devices without that agreement use v1 streaming.

The server packs each selected-track revision into ordered eight-byte records. Bytes 0–5 store absolute score microseconds in little-endian order, byte 6 is the MIDI key, and byte 7 is velocity (0 means release). Every message includes v1 and the playback session ID.

| Event | Additional fields |
| --- | --- |
| `pianoScoreBegin` | `revision` (UUID), `durationUs`, `count`, `crc32` |
| `pianoScoreChunk` | `offset` (bytes), `base64` (at most 1 KiB decoded) |
| `pianoScoreCommit` | None |
| `deviceScoreStatus` | `next` (bytes accepted), `ready`, optional `error` and `availableBytes` |
| `pianoPrepare` | Existing fields plus `revision` for a committed score |

The device acknowledges begin after allocating RAM or finding a committed score with matching metadata. It acknowledges each append cumulatively. The server keeps at most four chunks outstanding and commits after all bytes are acknowledged. A cached score replies ready to begin. The server completes the existing calibration exchange before prepare and arm. After arm, the device runs the score from its clock and the server sends heartbeats and user controls. A stalled transfer or cancelled session discards partial data. An oversized score returns a capacity error before playback.
