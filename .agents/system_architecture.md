# System architecture on `main`

This branch contains a standalone Angular 19 browser application in `ui/`. It uses HTTP for the song library and Socket.IO for playback. The tracked root manifest lists NestJS adapters and `midi-player-js`. The NestJS entry point, controllers, gateway, scheduler and library store are absent from the branch. The V2 post describes the intended server parsing MIDI and sending note events to the ESP32 over Socket.IO. [V2 project post](https://urbanmakerkraft.com/2025/01/10/player-piano-project-v2/)

| Module | Responsibility |
| --- | --- |
| `ui/src/main.ts`, `app.config.ts`, `app.routes.ts` | Bootstrap the standalone app with HTTP, Material providers and a shared `ngx-socket-io` connection. The route table is empty. The Angular build is browser-only. A prerender route definition and SSR script remain in the tree. |
| `app.component.*`, `styles/` | Material shell, menu, dialog launchers and shared theme. The root mounts the song list. |
| `song-list/`, `song/`, `song-entry.ts` | Fetch and render the library, filter by category and case-insensitive title, and select a song. The list sends the full `SongEntry` in `loadMidi` and accepts the selected song through `loadMidiUpdate`. |
| `add-song-dialog/`, `add-category-dialog/` | Reactive forms for multipart MIDI upload and category creation. The new-song form checks the filename extension before attaching the file. |
| `songs.service.ts`, `categories.service.ts` | Call `/api/crud` for get, multipart post and delete by ID, and `/api/categories` for get and post. The category list is typed as strings. Both services target `http://192.168.0.226:3000`. |
| `current-song/` | Display the selected song, play state, seek position and volume. The socket wrapper emits and subscribes through `ngx-socket-io` at `ws://192.168.0.226:1234`. |
| `query-songs/`, `current-song/wsdata.ts` | Query toolbar prototype and socket envelope type. The rendered filter lives in the song list, and the active socket calls send their payloads directly. |

The browser sends `play`, `pause`, `seek` and `volume`. The current-song panel listens for `timeUpdate`, `playUpdate`, `volumeUpdate` and `seekUpdate`. Its sliders use a 0–100 range. Verify state synchronization, units and delivery to the piano against the matching deployed server.
