# WebSocket playback verification

## Verification choice

Local tests are optional for player piano server changes. When the user chooses
to validate on Synology, prepare the change for that environment and let the
user run the hardware check there. Record which checks were performed; do not
make a local test run a prerequisite for each server edit.

## Song management

On `codex/branch-calib-ext-var` with Node.js 24.19.0, `npm --prefix server test` passed all 31 tests. The HTTP integration test covers PATCH metadata persistence, unknown-category rejection, and loading the renamed song. `npm --prefix ui run build` passed with the existing initial-bundle budget warning. `npm --prefix ui test -- --watch=false --browsers=ChromeHeadless` could not start because the configured `@angular/build:karma` builder is unavailable in this checkout.

On `branch-update_CRUD`, PR #21's Angular smoke failed because `song-list.component.ts` imported an edit dialog file that was not tracked. After adding the dialog and running `npm --prefix ui ci --include=dev --no-audit --no-fund` with Node.js 24.19.0 and npm 11.17.0, `npm --prefix ui test -- --no-watch --no-progress --browsers=ChromeHeadless` passed all 12 tests. `npm --prefix ui run build -- --configuration production --source-map=false` passed with the existing initial-bundle budget warning. The PR check uses Node.js 22.23.5; its GitHub result must be checked after the fix is pushed.

For a local UI check, use a disposable `PIANO_DB` and `PIANO_MIDI_DIR`, add a category and upload a MIDI file, then use Edit and Delete beneath that song. Confirm an edit appears after refresh and deletion removes the row and unloads the selected song. Cancel the delete confirmation to keep the row. The upload's MIDI file remains on disk for recovery.

On `codex/songs-crud-update`, `npm --prefix server test` passed all 39 tests on Node.js 22.15.0. The MAESTRO integration test covers metadata edits, category validation, attribution, playback state, and persistence of edits and deletes across restarts. It also checks that deletion retains the catalog MIDI file. On Node.js 24.24.0, the Angular CLI commands `ng test --no-watch --no-progress --browsers=ChromeHeadless` and `ng build --configuration production --source-map=false` passed. All 14 UI tests passed and the build reported the existing initial-bundle budget warning.

## Playlist management and playback

On `codex/songs-crud-update`, `npm --prefix server test` passed all 41 tests on Node.js 22.15.0. The HTTP and Socket.IO integration test uses a disposable library and simulated piano in streaming and full-song modes. It checks playlist creation, reads, edits and deletes, persistence across restarts, removal of deleted songs, sequential playback, shuffle, loop, and the state seen by a newly connected browser. A playback test pauses the queue while its next MIDI file is loading.

On Node.js 24.24.0, `ng test --no-watch --no-progress --browsers=ChromeHeadless` passed all 15 tests, including the playlist editor, song reordering, shuffle and loop controls, and delete confirmation. `ng build --configuration production --source-map=false` passed with the existing initial-bundle budget warning. Use a disposable library with at least two MIDI files to check playlists locally. In the Song library, open **Playlists**, create a playlist, add and reorder the songs, then try it with **Shuffle** and **Loop**. The player shows the current position in the playlist.

## Single-song loop and viewport padding

On `codex/songs-crud-update` with Node.js 22.15.0, `npm --prefix server test` passed all 42 tests. The Socket.IO integration checks the padded tile and device timestamps, two cached full-score repeats from position zero, and stopping at the end after turning loop off. A disposable streaming-piano smoke test used 2.4 seconds at each end, verified both complete passes, and finished paused after loop was disabled. The unchanged native firmware buffer test passed with MSVC using the command below.

On Node.js 24.24.0, `ng test --no-watch --no-progress --browsers=ChromeHeadless` passed all 17 tests and `ng build --configuration production --source-map=false` passed with the existing initial-bundle budget warning. The browser tests verify the loop button, the viewport timing sent to the server, and a tile entering through the top of the canvas before and after resizing.

## Reproduce the build

Use Node.js 22. From the server repository, run `npm --prefix server ci` and `npm --prefix ui ci`. The new backend has its own lockfile under `server/` so older tracked dependencies at the repository root are independent of the application.

```powershell
npm --prefix server start
npm --prefix ui start -- --host 0.0.0.0
npm --prefix server test
npm --prefix ui run build
npm --prefix ui test -- --watch=false --browsers=ChromeHeadless
```

The browser defaults to HTTP port 3000 and Socket.IO port 1234 on the browser page's hostname. Use `PIANO_HTTP_PORT`, `PIANO_SOCKET_PORT`, `PIANO_BIND`, and `PIANO_UI_ORIGIN` on the server and the `piano-http-url` and `piano-socket-url` meta tags in the browser when the deployment differs. Use `PIANO_DB` and `PIANO_MIDI_DIR` for disposable bench data. The local service assumes a trusted network.

From the firmware project directory, run `pio run -e esp32doit-devkit-v1 -e esp32doit-devkit-v1-websocket -e esp32doit-devkit-v1-websocket-trace`. The BLE environment pins Arduino-BLE-MIDI to `38393e1a095bc14aca4c889a1351d59a406d0527` and NimBLE-Arduino to 2.6.0. For Wi-Fi, define `PIANO_WIFI_SSID`, `PIANO_WIFI_PASSWORD`, `PIANO_SERVER_HOST`, and optionally `PIANO_SERVER_PORT` in the firmware worktree's ignored `Player Piano/include/Passwords.h`.

Run the firmware buffer tests from the firmware project directory in a Visual Studio x64 Developer Command Prompt:

```cmd
cl /nologo /EHsc /std:c++17 /Iinclude /Fo"%TEMP%\piano-buffer.obj" /Fe"%TEMP%\piano-buffer.exe" test\web_playback_buffer.cpp
"%TEMP%\piano-buffer.exe"
```

## UI dependency audit

On 1 December 2026 (Singapore time), on `main` with Node.js 24.13.0, `npm --prefix ui ci` passed after the Angular 21 update. The live `npm --prefix ui audit` moved from 82 findings to zero. Live `npm audit` and `npm audit --omit=dev` reported zero findings in both `ui/` and `server/`.

`npm --prefix ui run build` passed with the existing initial-bundle budget warning. `npm --prefix ui test -- --watch=false --browsers=ChromeHeadless` passed all 10 tests. `npm --prefix server test` passed all 14 tests. A production Chrome smoke test with a disposable backend and simulated piano covered song selection, playback, pause, seek, volume, upload, and device disconnect.

## Pull request smoke checks

On 1 December 2026 (Singapore time), on `codex/rebuild-pr-smoke`, the previous GitHub run was traced to npm 10.9.9 rejecting the Angular lockfile before the build or tests. The clean Ubuntu 24.04 lockfile refresh used Node 22.23.5 and npm 11.21.3 with `install --package-lock-only --ignore-scripts`. It added the two missing optional Emnapi packages and refreshed peer metadata. Existing locked package versions and integrity hashes were preserved.

On that Ubuntu checkout, both `npm audit --include=dev --audit-level=high` commands reported zero findings. Both `npm ci` commands preserved the manifests and lockfiles, all 14 backend tests passed, and the production Angular build and browser secret scan passed. The build retained the existing warning at 573.84 kB against the 500 kB initial-bundle budget.

Actionlint and Bash syntax checks passed. Disposable Linux fixtures confirmed that an unavailable audit registry, a broken test, scanner input and download errors, and a synthetic secret in Git history or a directory each failed their check. The scanner diagnostics contained no fixture value.

`.github/workflows/pr-smoke.yml` runs the Git history scan before dependency installation, then runs the Angular and backend jobs separately. It uses read-only permissions and publishes no artifacts. Require **PR Secret scan**, **PR Angular smoke**, and **PR Backend smoke** on `main` after they have passed on GitHub.

## Device protocol v1

The device joins the default Socket.IO namespace. The server invites registration with `pianoIdentify {v}`. The device replies `deviceHello {v}` and the server responds `deviceWelcome {v}`. The server accepts one registered device at a time. Browser connections share the server playback snapshot.

| Server to device | Payload in addition to `v: 1` and `id` |
| --- | --- |
| `pianoPrepare` | `positionUs`, `durationUs`, `volume` |
| `pianoBatch` | `sequence` starting at zero, `throughUs`, and up to 32 events as `[scoreUs, note, velocity]`. A zero velocity means release. The watermark only advances after all events through it have been sent. |
| `pianoArm`, `pianoStop`, `pianoHeartbeat` | No additional fields |
| `pianoVolume` | `volume` as an integer percent |

The device sends `deviceStatus {v, id, state, positionUs, reason?}`, with state `armed`, `playing`, `ended`, or `fault`. The ESP32 ignores stale sessions and duplicate sequence numbers. A sequence gap, late deadline, overfull queue, disconnect, or heartbeat timeout cancels the session and releases active outputs. Pause and seek start from a new session when playback resumes. Natural completion executes final-tick releases before clearing outputs.

A free-play-capable firmware adds `freePlay: true` to `deviceHello`. The server signals availability in `playbackState.freePlayAvailable`. Free-play device events carry `v: 1` and `id: 0`. The `pianoFreePlayKey` event carries `note` and `pressed`, and presses include the current integer `volume`. The server sends `pianoFreePlayHeartbeat` while keys are held and `pianoFreePlayStop` to release all free-play keys before song preparation or when muted.

For a hardware check, leave the player idle with no song selected. Press and hold an enabled key, then release it. Repeat at two volume levels and at zero, and try a two-key chord. Confirm release on touch cancellation, browser disconnect and starting a song while holding a key. Test that the ESP32 clears the outputs after losing its server connection.

On `branch-free-play`, `npm --prefix server test` passed 14 tests. The Socket.IO integration test used two browsers and a simulated device to verify the volume on presses, key release, mute, disconnect and the transition to playback. `npm --prefix ui test -- --watch=false --browsers=ChromeHeadless` passed 11 tests, including pointer press and cancellation with no song selected. `npm --prefix ui run build` passed with the existing bundle-budget warning. Physical actuation still requires a bench check.

After adding the key shimmer, the ChromeHeadless suite passed all 12 tests. The rendering test samples the held key's canvas color, checks that the highlight moves between frames, and verifies that release clears it. The production UI build passed with the existing bundle-budget warning.

## Acoustic and bounceback calibration

1. With the matching WebSocket firmware and actuator power enabled, open Calibration in the page header. Open the panel on localhost or an HTTPS origin for microphone permission. Pause playback, return the LCD to playback mode, and choose a microphone fixed at the listening position. Keep input gain and piano setup fixed for the full run.
2. Save a note's velocity range and restart the backend. Reopen the panel and verify the stored limits. Play test strikes across the range. Enable a sweep for the available actuators, first with phase tests disabled if time is limited.
3. Download the measurements. Verify the commanded and observed durations for STARTUP, VELOCITY and HOLD, the repeat consistency, and the common weighted dBFS range. The optional phase tests estimate one-input sensitivities around one reference strike per key. They do not establish a global model of phase interactions. The browser uses a 100 ms K-weighted strike metric for relative loudness and does not measure absolute SPL.
4. At several song volumes, measure isolated normal strikes on bass, middle and treble keys. Repeat after a physical or microphone change. Dense chords, a different hold length and the shorter bounceback envelope can change perceived output because the playback fit was measured on isolated 350 ms normal strikes.
5. Run Bounceback limit for a selected enabled key, then test all enabled keys if needed. Confirm the solo reference and compare each paired result near the threshold against independent key or hammer motion and audio. The tool starts at 250 ms, saves its fastest repeatable passing pair and nearest repeatable failure, and can finish at the firmware test floor. Its results describe isolated pairs at the selected velocity, not a sustained repetition rate. They are diagnostic and do not alter the playback scheduler.

The acoustic extension uses the optional device registration field acousticCalibration: 1. Capable devices accept acousticProfile on pianoPrepare. The value encodes the PWM range and ordered per-note bounds and lookup tables as hex. While idle, the server can request pianoCalibrationInfo, pianoCalibrationProbe or pianoCalibrationBounce. Each uses its own request ID and receives deviceCalibration with capability data, timed phase data or an error. pianoCalibrationCancel releases an active probe with the same ID.

On branch-auto-calibration, npm --prefix server test passed 17 tests, including the mock bounceback limit, persisted manual limits and WebSocket probe exchange. The Angular production build completed with a bundle-budget warning. All 10 Angular tests passed in Chrome Headless. All three PlatformIO environments built. The microphone and physical mechanism still require bench measurements.

On 6 December 2026, the merged server branch passed all 17 tests with `npm --prefix server test`, including checks that held free-play keys block calibration and that calibration blocks new free-play presses. With Node 24.22.3, the Angular build passed with the existing bundle-budget warning, all 12 ChromeHeadless tests passed, and `npm --prefix ui start` served the app on a temporary localhost port. The physical piano and microphone were outside this verification.

### Per-key calibration dashboard

On `branch-auto-calibration-fixed`, `npm --prefix server test` passed 23 tests with Node.js 24.13.0. The tests cover a live HTTP and Socket.IO panel, cancellation and replay of an interrupted strike, rejection of an old measurement token, wrong-pitch rejection, individual microphone tests, selected-key recovery, and preservation of unrelated playback lookup tables. A headless Chrome run at 1440 and 390 CSS pixels exercised the 88-key dashboard, saved curve, failed-key selection, pause, resume and microphone verification. It used a simulated piano and synthetic microphone audio delivered through the AudioWorklet.

On the bench, open the calibration dashboard and use the key selector or keyboard to inspect a key's response, strike measurements and playback lookup. Use **Test with mic** on working keys and any known non-sounding keys in the bass, middle and treble. Include a wrong-note trial by sounding a neighboring note into the microphone during a probe of a known non-sounding key. Compare the shown pitch and decisions with the actual instrument, including sustain and room noise. During a sweep, pause in the middle of a strike, confirm the actuator releases, then resume and verify the interrupted strike is retried. Confirm a failed key turns red, then repair it and use the per-key button or select several keys for a bulk retry.

A targeted retry updates the existing playback profile when the microphone and PWM range match and the new curve covers its active loudness range. Completed measurements remain available in the dashboard and export. Use all enabled keys when establishing a new shared loudness range after a setup change. The firmware wire protocol is unchanged. Physical piano and microphone verification remains open.

On 13 December 2026, `branch-auto-calibration-fixed` passed all 23 tests with `npm --prefix server test` and built with `npm --prefix ui run build`. The Angular build emitted the shared walnut texture and retained the existing initial-bundle budget warning. Headless Chrome with a simulated piano verified light and dark appearance, click-to-toggle selection, hiding and restoring the single-key detail, selecting all enabled keys, and starting both targeted and full runs. The mobile check kept horizontal scrolling within the keyboard. The updated calibration page also opened in the desktop browser with sample curves and failures.

## Local free play preview

On `codex/local-free-play-test`, `npm --prefix server run dev:free-play` and `npm --prefix ui run start:free-play` were checked with Node.js 24.22.3. Headless Chrome opened the loopback preview on port 4201, loaded its disposable library, and showed the key lighting on press and clearing on release. The simulator logged Note On 60 at 50% and Note Off 60. All 14 backend and 12 ChromeHeadless tests passed.

The calibration navigation update on `branch-auto-calibration-fixed` passed all 23 server tests with `npm --prefix server test`. The production Angular build completed on Node.js 24.22.3 with the existing initial-bundle warning. The local browser followed **Calibration** from port 4200 to the disposable calibration backend on port 3000 and followed **Keyboard** back to the player. The shared buttons matched in computed color, gradient, border, corner radius, and minimum height.

The **OTA Upload** link in both headers follows the registered ESP32 TCP peer address to HTTPS port 8443. On `branch-auto-calibration-fixed`, all 23 server tests passed. The HTTP integration verified an offline response, a redirect for the simulated connected ESP32, and that a forwarded-address header does not override the session's peer address. The Angular production build passed on Node.js 24.22.3 with its existing initial-bundle warning. This check used a simulated piano and performed no firmware upload.

Pitch is diagnostic on `branch-auto-calibration-fixed`. A strike with sufficient loudness can contribute to the calibration curve with a pitch warning, and bounceback uses the acoustic attack envelope to assess retriggers. All 23 server tests passed with `npm --prefix server test`, including persisted diagnostics and a full calibration result without pitch estimates. Chrome delivered a synthetic neighboring note through the AudioWorklet and confirmed that the microphone test accepted its loudness with a pitch warning. A silent trial still failed. The firmware waveform was unmodified. The NAS bass measurements recorded 10 ms startup, 50 ms velocity and 290 ms hold for representative strikes.

## Bench procedure

1. Claim the ESP32 through the firmware coordinator. Keep actuator power disconnected for the USB bench. Run `node server/test/bench-fixtures.js <output-directory>` and upload the three fixtures using a disposable library.
2. Flash `esp32doit-devkit-v1-websocket-trace` and capture serial at 460800 baud. Start the server with `PIANO_TRACE=1`. Run the zero-rest chord, dense chords, rapid repeats and missing release, and pause/seek during playback. Use a browser on the server host for the Play latency measurement.
3. Match the server's `batchDispatch` to serial `batchReceipt` by session and sequence. Use `schedule` for score time and intended local deadline, and `pwm` for the first output attempt and its deadline. Match onsets by session, key and deadline. For cross-clock timing, use the closest low-RTT `clockProbe` records to estimate server minus device clock offset as `(sendUs + receiveUs) / 2 - deviceUs`. Treat a run with dropped trace records as incomplete.
4. Report absolute deadline error and separate startup latency. The proposed gates are **p95 ≤5 ms** at the output marker and **≤750 ms** from Play to first output for the zero-rest chord. The `play` trace records the browser's click timestamp and the server's monotonic and epoch timestamps. If the bench has no PCA boards, the serial marker measures the software's PWM-write attempt.
5. Verify BLE discovery, Note On/Off reception and reconnect on the same ESP32 with the pinned BLE build. Compare both transports on the physical piano, with the same calibration and scores, before switching the everyday playback path.

## Tested revisions and results

Tested on 29 November 2026, Asia/Singapore. This document records the two code commits verified together. The subsequent documentation commit records the results without changing the tested server code.

| Repository | Base | Tested revision | Publication |
| --- | --- | --- | --- |
| Player Piano, `codex/websocket-playback` | `8d22039812618776066bed6c60a65d2c705096b0` | `83e4ea14b1121af994f54dca71366202a2cb532c` | Local worktree |
| Player Piano Server, `branch-websocket-fix` | `cbdd65167ceab9d8e4bef8866f2cc02064917f91` | `5395f9605ab72265f7af2ea1eee67f072568c41c` | Local commit on the existing branch |
| Arduino-BLE-MIDI | — | `38393e1a095bc14aca4c889a1351d59a406d0527` | Published on the fork's `branch-h2zero/NimBLE-Arduino-migration` |

| Check | Outcome |
| --- | --- |
| Node.js 22.22.3, `node --test server/test/*.test.js` | 9 passed, including two browser-protocol clients, disposable HTTP upload/read/delete, MIDI timing and release fixtures, stale sessions, and the Arduino Engine.IO polling-to-WebSocket upgrade. The restored library MIDI parsed to 1,396 note events. |
| Angular production build and ChromeHeadless | Build succeeded and 4 tests passed. The 555 kB initial bundle exceeds the existing 512 kB warning threshold. |
| PlatformIO and native playback buffer | BLE, WebSocket, and WebSocket trace environments built. The native buffer tests passed for chords, deadlines, duplicates, sequence gaps, underrun, and session invalidation. |
| ESP32 WebSocket bench over COM3, actuator power disconnected | Three fixtures completed. Pause, seek, and resume completed. The device confirmed receipt of all 64 dispatched batches with zero dropped trace records. Every key touched in each test session ended with a zero output marker. |
| ESP32 BLE bench | Windows discovered the piano and the ESP32 logged incoming Note On and Note Off. An initial unacknowledged write check missed the second-round notes. The acknowledged write rerun with uncached service discovery completed both rounds and reconnect. |
| Physical piano | The same-fixture WebSocket versus BLE comparison remains the release gate. The USB bench measured software PWM-write markers. |

| ESP32 fixture | p95 absolute onset error | First output from host command |
| --- | ---: | ---: |
| Zero-rest chord | 1.82 ms | approximately 234 ms |
| Dense chords | 3.32 ms | approximately 240 ms |
| Rapid repeats and missing release | 0.04 ms | approximately 232 ms |
| Pause case | 3.36 ms | approximately 228 ms |
| Resume after seek | 3.32 ms | approximately 284 ms |

The zero-rest chord spread was 1.76 ms. Startup used a Socket.IO test client on the server host and midpoint clock calibration, with a 42.67 ms probe RTT for the zero-rest trial. These values pass the provisional 5 ms and 750 ms gates. Rapid repeats exercise the existing mechanical scheduling rules. The firmware recorded two onset markers from three input strikes in that fixture and a zero final output for the key.

## Live browser and ESP32 follow-up

On 30 November 2026 (Singapore time), automated desktop and mobile-sized Chrome sessions drove the served Angular UI, a LAN-bound backend with a disposable library, and the real ESP32 on COM3 running the trace build from firmware revision `83e4ea1`. Actuator playback on the physical piano remains the release gate.

- Created a category, rejected a duplicate with a visible error, cancelled an upload, rejected an invalid extension and malformed MIDI, retried with valid MIDI, and verified the download link.
- Verified title, composer and category filters. Wired the previously inactive search form and added Angular regression coverage. The production build and all five ChromeHeadless tests passed. The existing bundle-size budget still reports a warning.
- Verified shared song selection, Play and Pause across clients, seek to 65%, volume synchronization, browser reload recovery, natural completion, and mute. The browser reported a server disconnect and reconnected along with the ESP32 after restart. The normal song library was restored.
- ESP32 sessions 4, 5 and 6 received all 21 dispatched batches with no dropped trace rows. The paused session ended with zero output for all 16 touched keys. The resumed session began with score time 3,368,750 µs, after the seek point, and ended at zero for all 16 touched keys. Muted playback scheduled eight events and emitted no positive PWM markers.

Local evidence is in `%TEMP%\piano-ui-e2e` as `browser-final.log`, `reconnect.log`, `server.log`, `device.log` and `device-verification.log`. The browser and firmware checks reached software PWM-write attempts.

## Falling-note verification

The visualization starts from `branch-websocket-fix` at `6ce2c0f`. The browser schema is additive and firmware protocol v1 is unchanged.

- On Node.js 22, `node --test server/test/*.test.js` passed all 11 tests. Added coverage includes overlaps, missing releases, revision invalidation and waiting for the device's playing report.
- The Angular production build and all nine ChromeHeadless tests passed. The initial bundle was 563.27 kB against the existing 512 kB warning budget.
- Chrome drove the built UI against an isolated backend and a simulated Socket.IO piano. Checked initial tiles, the arming guard, scheduled key highlights, pause, seek, Tile zoom, narrow viewport scrolling at DPR 2, reload and device disconnect.
- A 60,000-tile score matched the full visible-window scan across 500 Chrome samples. The busiest window returned 192 tiles. Indexed lookup p95 was below Chrome's timer resolution versus 0.5 ms for the full scan. This measures lookup CPU time.
- The prior ESP32 bench evidence above covers firmware timing. Canvas-to-output alignment on the ESP32 and physical piano remains unmeasured for the new viewer.

## ESP32 visualization follow-up

On 30 November 2026, Chrome served the production Angular build from server commit e137356 and drove a disposable library through the real ESP32 over Socket.IO. COM3 was open for the serial capture. The fixture ran at volume zero.

- The ESP32 registered, returned 18 playing snapshots and reported natural end. Chrome highlighted and cleared all three fixture notes. Play, pause and seek to 70% passed.
- Chrome highlighted pitches 60 and 64 at the same sampled frame. The three highlights appeared approximately 19.5–20.2 ms after the crossing times estimated from the nearest device-backed playback snapshots. This estimate includes browser sampling and socket timing. It has no synchronized serial reference.
- The server dispatched 12 batches for the first session. COM3 returned no trace rows during this run, so batch receipt and canvas-to-PWM timing remain unverified. The muted fixture did not test key travel or audible playback.
- The normal library and prior control state were restored. The ESP32 reconnected. Capture files are in the local temporary directory piano-tile-hardware-091639 as browser.json, device-progress.json and server.json.

## Playback and canvas stability

On 30 November 2026 the running localhost backend showed a connected ESP32 and a paused session with the error “Piano stopped reporting playback.” The reason for the missing device reports remains unverified on hardware.

- On Node.js 22, the server suite passed 12 tests, including bounded buffer refill during late progress reports and the device timeout. Angular production build and all 10 ChromeHeadless tests passed. The build still warns about the existing bundle budget.
- The built UI ran against a disposable backend and Socket.IO piano in Chrome at 390 px and DPR 2. Tile loading and the timeout message kept the canvas at the same dimensions and position. Both canvas and position slider advanced across a 420 ms gap. A late position report caused no backward movement. Pause, seek and the hard timeout passed.
- This verification left the user's live playback services in place. The updated server's behavior during the original hardware session remains unverified.

## Live replay of the reported stop

On 30 November 2026 the live backend still served a playback snapshot without the sent-through watermark added in ce5f869. It showed the 86.79 s score paused at 18.66 s with “Piano stopped reporting playback.” Analysis of the score found 1,396 events, with at most 26 in any 750 ms window and 40 in any 1,250 ms window.

A muted replay on that same live backend and ESP32 reproduced a device-reported “Piano playback underrun” near 0.80 s. The server delivered nine playing snapshots. The longest gap was 542 ms, followed by two position reports less than one millisecond apart. The ESP32 stayed registered. COM3 produced no serial trace markers. The original position and volume were restored without restarting either service. Timing evidence is in the local temporary directory piano-live-stall-220218.

A replay of the same MIDI schedule in a simulated device completed with regular progress on both revisions. With an 850 ms reporting gap the old revision ran out of buffered score and ce5f869 completed. A 1,500 ms reporting gap exhausted both revisions before recovery. The simulator models delayed reports and prompt delivery of outbound batches. The mitigation still needs a live test on this device.

After the backend restarted at ce5f869, the same muted replay stopped again. The server reported “Piano stopped reporting playback” while the ESP32 remained registered. The last directly reported position visible in the snapshot series was approximately 0.70 s. The following buffer-refill snapshots advanced the estimate to 1.31 s, and the paused snapshot was at 1.95 s. The replay restored the prior paused position and volume. COM3 again produced no trace rows. Capture: local temporary directory piano-updated-stall-220412.

The follow-up diagnostics under PIANO_TRACE=1 emit deviceStatusAccepted, deviceStatusRejected and deviceProgressTimeout alongside batchDispatch. These records distinguish no incoming report from reports the server rejected. Compare the last accepted position, sent-through position and report gap with any firmware trace. The 12 server tests passed, including rejection and timeout diagnostics. The restarted hardware replay preceded this additional instrumentation.

## Root-cause replay on COM3

On 30 November 2026 the original 86.787 s, 1,396-event score was copied into a disposable library. The trace firmware was reflashed with esptool's upload verification on COM3. The original firmware revision 83e4ea1 and server 1120b66 completed three muted baseline replays on the LAN, with all 2,576 dispatched batches received and all 4,188 scheduled events recorded. The longest observed report gap across those runs was 415 ms. This did not reproduce the original stall under ordinary conditions after reflash.

Paired diagnostics f15ee00 (firmware) and 00728be (server) distinguish batches received by the network task from batches accepted by the scheduler. With a bench TCP relay holding server-to-device traffic for 950 ms about 3 s into the same score, the ESP32 stopped at score time 3,751,082 µs. It had accepted through 3,751,045 µs and identified the fault as buffer exhaustion. The next batch reached its network task after the fault. The server had already dispatched through 4,451,251 µs. This proves that dispatch alone does not keep the device buffer full. The injected delay reproduced the buffer-exhaustion mechanism. The source of the intermittent delay in the original uninstrumented run has not been established.

Server 94966a3 increases the startup target from 500 ms to 1.5 s and the refill target from 750 ms to 2 s. It coalesces small advances into 250 ms refills, sends the final watermark promptly, and limits outstanding MIDI events to the ESP32's 1,024-event queue. The firmware's 500 ms minimum and 1.5 s watchdog are unchanged. The browser protocol and device protocol remain v1.

### Hardware verification of the fix

The tested pair is server 94966a3 on branch-websocket-fix and firmware f15ee00 on codex/websocket-playback. Esptool verified the trace firmware on COM3. The user confirmed actuator power was disconnected. Full-volume tests exercised firmware PWM output markers.

| Trial | Result |
| --- | --- |
| Three full-volume replays with 950 ms server-to-ESP32 delay | All three reached 86,786.71 ms. Each accepted all 284 batches, scheduled all 1,396 events, and ended with zero recorded PWM for every touched key. Positive PWM marker p95 absolute deadline error was 1.53–1.56 ms. No serial trace rows were dropped. |
| Production Angular in Chrome, same hardware and score, 950 ms delay in both directions | Playback finished. The largest gap in accepted device progress was 962 ms. Across 1,741 browser samples there was no backward playhead motion and the longest flat interval during playback was 50.3 ms. The canvas bounds stayed fixed. Pause, seek and resume passed. First PWM marker followed Play by about 237 ms, estimated from the closest low-RTT clock probe. |
| 2.1 s server-to-ESP32 outage at full volume | The ESP32 stopped with “Piano heartbeat timed out” and all observed outputs were released. Late arrivals did not revive the old session. |
| Regression and build suites | All 14 Node tests, all 10 ChromeHeadless tests, native C++ buffer tests, Angular production build and PlatformIO BLE, WebSocket and WebSocket-trace builds passed. The Angular production build retains its existing bundle warning. |

The controlled TCP relay paused reads on the downstream TCP leg immediately after the first progress snapshot at or after 3 s. The Chrome trial paused both relay legs. The relay and log captures are local in the Windows temporary directory piano-rca-20261130. Relevant trial folders are baseline, baseline-delay, candidate-delay, chrome-bidirectional and candidate-long-outage. Each records the server event stream, filtered COM3 trace, playback snapshots, and the terminal result. The Chrome trial also records sampled slider positions. Actuator travel and acoustic timing were outside this power-off bench.

## Follow-up link stress and firmware sender

Paired COM3 and server traces localized large report gaps to the socket path. Firmware 747abf5 adds the queue and socket-write timestamps. Firmware a51950b sends the complete Socket.IO event as a WebSocket text frame. Four A/B runs and a fifth full-volume timestamped run completed the original score. The live server remains on the bounded-buffer fix in 94966a3. See the [timestamped latency investigation](../2026-11-30_224441_latency_investigation_findings.md) for the exact metrics, capture paths and remaining attribution limits.

## Main integration and final stress test

On 30 November 2026, HTTPS pulls verified server main at 60f84bd and branch-websocket-fix at 7418d43 before integration. Server merge c49d8e7 preserves main's Material toolbar and library dialogs and uses the tested WebSocket playback implementation. A fresh installation starts with an empty library and creates local data on the first write. The local runtime library was restored from a verified copy after switching branches. Both firmware and server main were current before integration. Neither pulled main contained the in-progress Actions workflows at the time of this test.

The server test tree was f61bfee5ad393679aad2b54deb0174ace9ceeb53. It matches the c49d8e7 merge tree. The paired firmware is a51950b, reflashed and verified by esptool on COM3. All 14 Node and 10 ChromeHeadless tests passed, along with a separate Chrome smoke test of fresh library initialization, category creation, MIDI upload, filtering and selection. All three PlatformIO builds passed. Angular production build passed with its bundle warning. The integrated Material UI bundle was 751.35 kB against the existing 512 kB warning threshold.

| Hardware trial | Result |
| --- | --- |
| Original 86.787 s score | Four bidirectional holds of 950–1,100 ms. The ESP32 accepted all 282 batches and scheduled all 1,396 events. Positive PWM marker p95 absolute deadline error was 1.421 ms. Chrome Play to first marker was approximately 217 ms. |
| Dense 44 s tempo-change fixture, two runs | Four bidirectional holds per run. The ESP32 accepted all 289 batches and scheduled all 6,383 events each time. Positive PWM marker p95 was 4.973 ms and 4.975 ms, close to the provisional 5 ms limit. Chrome Play to first marker was approximately 242 ms and 267 ms. |
| 2.1 s downstream hold | Firmware watchdog stopped the session and all recorded outputs returned to zero. No late arrivals revived the session. |

Two Chrome clients covered desktop and a 390 px layout at DPR 2. The mobile client reloaded during playback and recovered the shared state. Both clients exercised pause, seek and resume. There was no backward playhead motion. The longest sampled flat interval was 50.2 ms and canvas bounds stayed fixed. All completed playback sessions ended with zero recorded PWM on every touched key. The tests measured controller output markers with actuator power off.

TShark 4.6.10 captured the ESP32 playback TCP flow through Npcap on Ethernet. It decoded and matched 1,354 device progress frames across the original score, first dense run and watchdog scenario. In the largest original-score gap, frames reached the host 389.31 ms apart although the ESP32 finished its writes 101.53 ms apart. Wireshark flagged one host-side TCP retransmission in that window. This locates the additional 287.78 ms before host packet capture for that interval. It does not identify the underlying Wi-Fi or access-point cause. No TCP zero-window markers were flagged in the three captures. Timing evidence and the scoped packet capture are in the local Windows temporary directory piano-websocket-release. The packet capture is local bench evidence.

## Cosmetic upgrade verification

On 30 November 2026 (Singapore time), Studio on `branch-cosmetic-upgrades` was built from merged server main `c01ccac`. The production build succeeded on Node.js 24.13.0 with a 549.05 kB initial bundle and the existing 512 kB warning. `npm --prefix ui test -- --watch=false --browsers=ChromeHeadless` passed all 10 tests.

Chrome 158 drove the production UI against a loopback backend, a disposable MIDI library, and a simulated Socket.IO piano. Checked system appearance changes, explicit light and dark selection, and persistence after refresh. Composer and category filtering, keyboard-range scrolling, the mobile player and library links, song selection, MIDI download and upload, duplicate-category and invalid-file feedback, modal cancel and landscape scrolling, Tile zoom, Play, Pause, seek, volume, and device disconnect passed. Checked for page overflow at 320, 390, 740, 768, 1024, and 1440 CSS px, including phone landscape. The scope of this run was browser behavior and the shared playback protocol with the simulator.

The Studio, Walnut, and Signal palettes are in `ui/src/_player-theme.scss` on `branch-cosmetic-upgrades`, `branch-cosmetic-upgrades-walnut`, and `branch-cosmetic-upgrades-signal`, respectively. Local previews use `npm --prefix ui start`. Chrome captures are in the Windows temporary folder `player-piano-theme-reviews`.

## Walnut cabinet finish

On 1 December 2026 (Singapore time), the Walnut branch gained a veneer frame, ivory and dark wood key faces, a felt-colored strike line, and brass accents. The walnut texture is a 71,536-byte WebP built as a separate Angular asset. The displayed texture and key colors were checked in Chrome.

The production build and all 10 Angular ChromeHeadless tests passed. The build reported the existing initial-bundle warning at 551.53 kB. The Chrome smoke test at 320–1440 CSS px passed on the disposable library and simulated piano, including phone landscape, appearance persistence, search and categories, MIDI upload and download, Play and Pause, volume, seeking, zoom measured at a known chord, and disconnect and reconnect. The screenshots are in the Windows temporary folder player-piano-ux-review as walnut-cabinet-desktop-light.png and walnut-cabinet-mobile-dark.png.

The veneer at ui/src/walnut-veneer.webp was generated with the built-in ImageGen tool and resized for the web. The generation prompt was “Use case: photorealistic-natural. Asset type: background material for a classic walnut piano cabinet in a web interface. A flat edge-to-edge macro photograph of one continuous sheet of mid-brown dark American walnut veneer, horizontal open grain with subtle long wavy cathedral patterns and fine dark pores. Satin oil finish, warm chestnut and dark cocoa tones, natural tonal variation visible under gentle perfectly diffuse lighting. Straight-on 2D orthographic scan, landscape, grain runs left to right through the whole image. No object edges, seams, boards, knots, bright reflections, cast shadows, text or watermark. This will be cropped to narrow horizontal rails.”
