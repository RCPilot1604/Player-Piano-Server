# Player Piano WebSocket handoff
## Main release acceptance · 30 November 2026

The normal firmware checkout and server checkout are now on local main. Firmware a51950b is flashed on COM3. Server merge c49d8e7 is the exact code tree used for release stress. See [the latest verification](.agents/verification.md#main-integration-and-final-stress-test) for numeric results, requested Wireshark capture details, and remaining timing limits. The previous sections are historical context.

The normal server uses the original local library. Fresh clones start empty. The persisted library and MIDI files are ignored. The Wi-Fi configuration remains in the original firmware WebSocket worktree as an ignored local file. The board was tested with actuator power off. Check the GitHub Actions branch status before publishing if the CI agent has opened a new change.


## Latest latency investigation · 2026-11-30 22:44 Singapore time

Read [the timestamped latency findings](2026-11-30_224441_latency_investigation_findings.md) before continuing. It contains the paired COM3 and backend measurements, both sender variants, and what the evidence can isolate.

- Start from the server's branch-websocket-fix. Commit 94966a3 is the buffering fix and 71d3f3d records its hardware acceptance. The normal server and Angular processes use the original song library and ports 3000, 1234 and 4200.
- The ESP32 firmware is in the linked Player Piano - WebSocket checkout on codex/websocket-playback at a51950b. Use its trace build on COM3 at 460800 and claim the hardware before attaching a monitor or flashing. Leave the local ignored configuration file out of Git and out of diagnostic output.
- The confirmed stoppage is device buffer exhaustion after late batch delivery. In follow-up stress tests the scheduler generated progress every 100 ms while latency accumulated during some socket writes and after completed writes. The previous playhead freeze followed the real playback stop.
- Keep firmware a51950b paired with server 94966a3 or its documented descendants. The firmware change reduced socket-write tails, but the remaining spikes happened after the writes, with no matching host event-loop stall in the timestamped trial.
- For a future reproduction, capture one session from the backend with PIANO_TRACE enabled and a filtered COM3 trace. Pair send, network receipt, and scheduler acceptance by batch sequence. Preserve the current buffer budget and watchdog when comparing the transport. The earlier controlled outage and the follow-up stress captures are listed in the findings report.
- The sections below preserve the earlier implementation and bench history. Use the revisions in this section and the report for the latest pairing.

Audited on 29 November 2026, Singapore time. WebSocket playback passed the software tests and the live ESP32 USB bench gates. The physical-piano comparison is still required before switching everyday playback from BLE.

## Open the UI

Open [the running Angular app](http://127.0.0.1:4200/). The screenshot showed Chrome opening `song-list.component.html` directly from disk. The browser rendered the literal form elements and `{{ error }}` because a component template needs the Angular runtime and its stylesheet pipeline.

I verified the running page in an isolated Chrome session. It rendered the song list, the seeded **Kibou no Uta** entry, and the current-song component. The implementation changed how playback controls receive shared state, added error feedback, and updated the current-song panel. The commit comparison shows no changes to the UI stylesheets or `ui/src/index.html`.

## What changed, step by step

1. **Reproduced the timing problem.** The historical MIDI player emitted at most one due event per track per timer callback, spreading same-tick notes. The tests also reproduced a final-tick Note Off being skipped. The original ESP32 WebSocket code added 200 ms to each incoming note's arrival time, carrying arrival jitter into playback. The original NestJS gateway was missing from the server branch, so its exact contribution to the historical failure remains unknown.
2. **Chose clean revision boundaries.** Created the firmware worktree and feature branch from `main` after the display, sticky-key and PCA9635 fixes. Kept the server on `branch-websocket-fix`. Pinned the BLE comparison build to the tested fork commit and NimBLE-Arduino 2.6.0. Held the firmware branch, worktree and hardware claims through verification and released them at handoff.
3. **Restored the server and browser controls.** Added a NestJS backend with its own lockfile under `server/`. Restored song and category routes and the MIDI referenced by the existing library. Preserved the browser's playback commands and made the server authoritative for song selection, playback position and volume. The browser now points to the host serving the page by default, with configurable endpoint overrides.
4. **Rebuilt MIDI timing.** Parse formats 0 and 1 into one ordered timeline per loaded file. Use the full tempo map to compute integer microsecond timestamps, preserve same-tick ordering and final releases, and normalize zero-velocity Note On to Note Off. Keep the old MIDI player as a regression-test dependency.
5. **Moved deadlines to the ESP32.** Version 1 of the device protocol sends sequenced batches, session IDs, timestamps and a buffered-through position. The server prebuffers 500 ms and targets 750 ms ahead. The ESP32 arms 200 ms before its first deadline and feeds the existing actuator scheduler with absolute local deadlines. Socket and JSON work runs outside the PWM loop. Stop, seek, disconnect and underrun clear pending playback and release active outputs. The Arduino Engine.IO upgrade test exposed a registration race, so the firmware now waits for the server's invitation after the Socket.IO namespace connects.
6. **Tested and restored the bench board.** Built the BLE, WebSocket and WebSocket trace environments. Exercised BLE discovery, Note On/Off and reconnect on COM3. Flashed the WebSocket trace build and ran the chord, dense, rapid-repeat and missing-release fixtures plus pause, seek and resume. Restored BLE to COM3 after the capture and stopped the temporary LAN bench server. The current browser preview is a separate, loopback-only process.

## Evidence of the flash and live test

The upload used the PlatformIO `esp32doit-devkit-v1-websocket-trace` environment and COM3. The command reported success before opening the serial monitor. I suppressed raw build and upload output to avoid exposing lines from the ignored Wi-Fi configuration. The retained command and serial transcript contains:

```text
WebSocket trace firmware flashed to COM3.
ESP32 associated with Wi-Fi.
Piano playback server connected.
```

The local trace image's file metadata records a write at **23:38:44 SGT**. Its binary stays local because it was built with the bench Wi-Fi configuration. The trace image and transcript do not include a flashed-image read-back or an embedded Git SHA.

For the first zero-rest chord, the following unedited lines show the server sending session 1, batch 0, and the ESP32 receiving that batch, scheduling MIDI note 60 at score time zero, and reaching its first PWM-write attempt. The server row starts in the server's clock domain. The serial timestamps are in the ESP32's clock domain.

```text
{"event":"batchDispatch","id":1,"sequence":0,"serverUs":450386304,"firstUs":0,"throughUs":500000,"count":8}
pianoTrace,batchReceipt,1,0,0,-1,-1,34631330
pianoTrace,schedule,1,80,60,0,34833009,34633111
pianoTrace,pwm,1,255,60,-1,34834000,34834057
```

For that output marker, the PWM deadline was 34,834,000 µs and the attempt was logged at 34,834,057 µs on the same clock, a difference of **57 µs**. I rechecked the complete logs during this audit and counted **64 server dispatches, 64 ESP32 receipts, and zero trace-drop records**.

| Bench check | Result |
| --- | --- |
| Zero-rest chord | About **234 ms** from the host command to the first output marker. The provisional startup limit was 750 ms. |
| Dense chords | **3.32 ms** p95 absolute onset deadline error. The provisional limit was 5 ms. |
| Pause, seek, resume and completion | All five test sessions ended with a zero last output marker for every key touched. |
| Rapid repeats and missing release | The scheduler produced two onset markers from three requests. The final output marker was zero. |
| BLE | Discovery, Note On/Off and reconnect passed with acknowledged writes and uncached service discovery. The initial unacknowledged-write run missed the second round. |

The first-output estimate used a same-host Socket.IO test client and midpoint clock calibration. The zero-rest calibration probe took 42.67 ms round trip. The bench ran on a real ESP32 with actuator power disconnected, so these traces establish execution through the **PWM-write attempt**. They do not establish successful actuator movement or audible timing on the piano.

The server and device evidence remains in the local temporary directory `%TEMP%\piano-websocket-bench` as `server.log` and `device.log`. The acknowledged BLE rerun is in `ble-retry.log`. The documented fixture generator can recreate the scores if the temporary files are removed.

## Track the matching revisions

| Repository | Starting point | Tested revision and publication |
| --- | --- | --- |
| Player Piano | `8d22039812618776066bed6c60a65d2c705096b0` | `83e4ea14b1121af994f54dca71366202a2cb532c` on local `codex/websocket-playback`. The feature branch is absent from the published remote refs. |
| Player Piano Server | `cbdd65167ceab9d8e4bef8866f2cc02064917f91` | `5395f9605ab72265f7af2ea1eee67f072568c41c` is the tested code. `5500b49bba4d0a8e909a45d63c2c78fc2e3d19b1` adds verification. Both are local on `branch-websocket-fix`. The published branch still points to the starting revision. |
| Arduino-BLE-MIDI | Published migration branch | `38393e1a095bc14aca4c889a1351d59a406d0527` is the pinned and tested revision. The local fork now also has `8ebc824`, which is outside this tested pair. |

The exact firmware source is in the separate [firmware worktree](<C:/Users/ethan/Documents/Git/Player Piano - WebSocket>). Before editing or retesting, run `git status --short --branch` and `git rev-parse HEAD` in each checkout. Changes to the wire protocol must be checked against both consumers together. Update the [verification record](.agents/verification.md) with the protocol version, matching commit IDs, commands and outcomes. Keep the last passing pair available for rollback.

## Reproduce and decide whether to switch

1. Use Node.js 22 and the lockfiles. From the server repo, run `npm --prefix server ci` and `npm --prefix ui ci`. In separate terminals, start `npm --prefix server start` and `npm --prefix ui start`. Open the served page on port 4200. For an ESP32 bench run, the server must be reachable on the LAN and the firmware must use the ignored local configuration.
2. Rerun `npm --prefix server test`, `npm --prefix ui run build`, and `npm --prefix ui test -- --watch=false --browsers=ChromeHeadless`. I reran the nine server tests for this audit and separately verified the rendered UI. The implementation run also passed the four ChromeHeadless tests, the three firmware builds and the native firmware buffer tests. The Angular build reported its bundle-size warning.
3. Follow the [bench procedure](.agents/verification.md#bench-procedure) for the serial capture and clock calibration. Keep the firmware's `Passwords.h` out of Git and keep credential-bearing build artifacts local. The audit verified that Git ignores the header and has no tracked entry for it.
4. Before switching from BLE on the piano, run both transports on the same instrument with the same calibration and scores. Compare chord spread, repeated notes, release behavior and any BLE freeze or catch-up bursts. The USB bench leaves this acoustic and mechanical comparison open.

