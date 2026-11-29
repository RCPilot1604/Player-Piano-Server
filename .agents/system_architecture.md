# System architecture on `branch-websocket-fix`

This branch contains an early standalone Angular 19 browser client in `ui/`. Its branch-tip change disables SSR in the Angular build. A prerender route definition and SSR script remain in the tree. The repository includes a root `db.json` and NestJS dependency manifests. A server entry point, controllers, gateway and playback implementation are absent from the branch.

| Module | Responsibility |
| --- | --- |
| `ui/src/main.ts`, `app.config.ts`, `app.routes.ts`, `app.component.*` | Bootstrap the standalone browser shell with HTTP, Angular Material and a shared `ngx-socket-io` connection. The route table is empty. The root mounts the song list. |
| `song-list/`, `song/`, `song-entry.ts` | Load and display songs, keep the local song selection, launch the upload dialog and expose an inline category form. The search/category controls are placeholders. Selecting a row emits `loadMidi` with the song's `midiPath` string. |
| `add-song-dialog/` | Collect title, composer, category and MIDI file. Validate the extension, submit multipart form data and notify the list to reload after success. |
| `songs.service.ts`, `categories.service.ts` | Use `http://localhost:3000/api/crud` for get, multipart post and delete by ID, and `http://localhost:3000/api/categories` to retrieve category strings or add a category. |
| `current-song/` | Render and control the locally selected song. The `ngx-socket-io` wrapper connects to `ws://localhost:1234`. The panel emits `play` and `pause`, sends the seek slider position and passes volume as a string. It consumes `timeUpdate` and keeps play state locally. `wsdata.ts` defines an envelope type unused in the active calls. |

A browser-hosted Socket.IO client and these HTTP/socket contracts are the implementation boundary visible here. The V2 project post supplies historical context for the separate server and hardware transport. [V2 project post](https://urbanmakerkraft.com/2025/01/10/player-piano-project-v2/)
