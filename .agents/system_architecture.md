# Player Piano Server architecture

Branch `branch-websocket-fix` uses the Angular browser client and a NestJS backend in `server/`. The server owns the selected song, playback state and volume. The ESP32 owns playback deadlines and actuator output.

| Boundary | Behavior |
| --- | --- |
| Browser | The song list and player share a Socket.IO connection. The server sends a full playback snapshot on connection and on state changes. HTTP and Socket.IO default to the browser page's hostname. Optional `piano-http-url` and `piano-socket-url` meta tags override their base URLs. |
| Library | The API serves GET/POST `/api/crud` and `/api/categories`, DELETE `/api/crud/:id`, and GET `/api/crud/:id/midi`. It stores metadata in `db.json` and MIDI files under `assets/midi/`. Playback requests select existing records. New uploads are validated and given generated file names. |
| MIDI | `server/midi.js` builds a stable timeline for Standard MIDI Files in formats 0 and 1 using the score's tempo map. Timestamps are integer microseconds from the start of the score. Velocity zero represents Note Off. The old MIDI player is used only in a regression test. |
| Playback | `server/playback.js` serves one piano and any number of browsers. It prebuffers 500 ms, streams to 750 ms ahead, and ends a stalled session. The device reports progress against its local clock. |
| Firmware | The WebSocket build consumes the versioned device protocol. The network task handles Socket.IO and JSON. The playback loop owns the buffer, note command queues, and PCA9635 writes. |

The browser commands are `loadMidi`, `play`, `pause`, `seek` (numeric percent), and `volume` (string or numeric percent). It receives `timeUpdate` (numeric percent) and `playbackState` (song, state, position, volume, device status and error). Command errors are sent as `playbackError`.

See the [verification document](verification.md) for setup, the wire contract, the tested repository revisions, and the bench procedure.
