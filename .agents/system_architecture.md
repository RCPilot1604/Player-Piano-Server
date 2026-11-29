# System architecture on `branch-flask`

The Angular 19 SPA in `ui/` uses HTTP and Socket.IO to talk to a Python server in `flask/`. The active server is Flask with Flask-SocketIO and a Python ALSA sequencer client. Frontend services use `ui/src/environments/environment*.ts` for HTTP/socket endpoints and visualization dimensions. These files are ignored and must be supplied locally.

## Browser

| Module | Responsibility |
| --- | --- |
| `main.ts`, `app.config.ts`, `app.routes.ts`, `app.component.*` | Bootstrap the browser app with HTTP, Material and `ngx-socket-io`. The route table is empty. The root hosts the library, player, port selector, canvas and keyboard. It passes playback timing to the children and fetches tiles after `tileUpdate`. |
| `song-list/`, `song/`, `confirmation-dialog/` | Filter the library by title and category, select a song with a full `SongEntry` payload to `loadMidi`, and confirm deletion. The list disables selection and deletion while playing. |
| `add-song-dialog/`, `add-category-dialog/`, `services/` | Dialogs create songs and categories. The song service uploads multipart metadata and MIDI data and supports get/delete. The category service reads category records and posts names. The socket service wraps event send and subscribe. |
| `current-song/` | Display song metadata and available instruments, send selected MIDI channels in `parseMidi`, and send play, pause, seek and volume. It consumes play, volume and track selection updates. |
| `canvas/`, `keyboard/`, `models/` | Draw time-based note tiles, emit tile state changes and highlight the corresponding keys on the 88-key keyboard. Models define song, port, MIDI event, tile and color data. The speed control changes the canvas visualization. The UI emits `keyPressed` without a corresponding registered server handler. |
| `query-songs/`, `current-song/wsdata.ts`, `styles/` | Query toolbar prototype, unused socket envelope type and shared Material theme. The active filters live in the song list. |

## Server and MIDI

| Module | Responsibility |
| --- | --- |
| `flask/app.py` | Bootstraps Flask and Socket.IO on port 5000 when run directly. REST routes serve `/api/crud/`, `/api/crud/<id>/`, `/api/categories/` and `/api/tiles/`. Song/category metadata lives in `flask/assets/db.json` and uploads in `flask/assets/midi/`. |
| `MidiPlayerGateway` in `flask/app.py` | Holds the current song, selected channels, time and play state in memory. Browser sockets join `midi_players` for state updates. The gateway requests parsing, enumerates/selects ALSA ports and advances a playback thread. It dispatches note-on, note-off and bounceback control-change events through `alsa_midi.SequencerClient`. The seek input is a percentage and the playback clock emits milliseconds. Volume is stored and broadcast. The active output path sends the parsed velocity directly. |
| `flask/midi_parser.py`, `midi_events.py`, `instruments.py` | Mido loads program/tempo data. The parser filters MIDI channels, groups events by piano key, adjusts physically infeasible repeats, writes visualization tiles and builds a flat ordered playback timeline. Event classes define intermediate and flattened records. The General MIDI table resolves program names for the browser. |
| `flask/settings.py`, `flask/tmp/` | Supply note range, actuation timings, clock period and output paths. The temp directory holds settings, channel/program mappings and generated MIDI/tile JSON. Start the server with `flask/` as the working directory for its relative paths. |
| `flask/ALSA/`, `docs/MIDI Parser.docx` | The Makefile and standalone C++ sequencer experiment load a JSON timeline and accept playback commands via stdin. The live Flask path uses the Python sequencer. The document is a parser design reference. |

`loadMidi` exposes instrument choices. `parseMidi` generates note events for the selected channels and emits `tileUpdate` so the client can retrieve the tile file over HTTP. Port refresh and selection use `refreshPorts`, `portsUpdate` and `selectPort`. Playback state updates include `songUpdate`, `playUpdate`, `volumeUpdate`, `timeUpdate` and `playerbarUpdate`.
