# Verification plan

## Frontend

Run from `ui/` on the branch under test. Use the lockfile to install dependencies and make a browser build. The repository's Karma specs are lightweight component-creation checks. Add mock HTTP and Socket.IO coverage for the behaviors below when changing them.

```sh
npm ci
npm run build
npm test -- --watch=false --browsers=ChromeHeadless
npm start
```

Use a browser with narrow phone and desktop viewports, an isolated library with two categories and songs, and a local test backend or fixture server that matches this branch's contract. Use Chrome or Chromium for the headless suite.

| Check | Pass condition |
| --- | --- |
| FE1 · Library | Render empty and populated libraries. Verify available title/category filters, category creation and refreshed song metadata after upload. Simulate failed reads and writes. |
| FE2 · File upload | Assert the multipart fields `title`, `composer`, `category`, `midiPath` and `midiFile`. Exercise both valid extensions, missing metadata, an invalid replacement file after a valid selection, cancellation and retry after failure. Each attempt should send a single current set of fields. |
| FE3 · Player | With no song, show the empty state. With a selected song, assert the branch's exact `loadMidi` payload, play/pause events, seek inputs at 0 and 100, and volume at 0 and 100. Confirm incoming state drives the controls where wired. |
| FE4 · Multi-client | Open two sessions, load a song, change controls in each, and disconnect/reconnect one. For the shared playback requirement, verify both sessions converge on the same authoritative selection, position, play state and volume without duplicated commands. |
| FE5 · Usability | Complete song selection, upload and playback from both viewport sizes. Check that dialogs, sliders and buttons remain reachable and usable with touch and keyboard. |

Supply ignored `ui/src/environments/environment.ts` and `environment.development.ts` before building. Set `httpApi` and `wsUrl` to the Flask test instance and include `pianoWidth`, `canvasHeight`, `whiteKeyWidth`, `blackKeyWidth`, `lowestNote`, `highestNote` and `keyPositions` for the canvas and keyboard. Match the expected shapes at their call sites. Verify the following in addition to the shared frontend checks.

- After `loadMidi` sends the full song object, verify instrument choices and the numeric channel payload to `parseMidi`. Confirm tiles are fetched after `tileUpdate` and that highlighting and seeking agree with the server clock. Test a tile fetch before any song is parsed and after switching songs.
- Refresh and select a virtual MIDI port. Verify song deletion confirmation and confirm song selection/deletion stay disabled while playing. Check reconnect during active playback and after a song is deleted.
- Verify the speed slider changes visualization scale. Track audible volume separately because the gateway currently broadcasts volume without applying it to outgoing MIDI velocity.

## Flask server

Use Linux with ALSA sequencer support and a virtual destination. In a disposable checkout, run these commands from `flask/` after activating a Python virtual environment. Confirm that the MIDI destination is listed by `aconnect -l`. Use a disposable `assets/` tree and keep generated `tmp/` data isolated per test run.

```sh
python -m pip install -r requirements.txt
python app.py
```

Flask listens on port 5000. For automated integration tests, use Flask's test client and the Flask-SocketIO test client with a fake ALSA sequencer. Initialize the same app settings and socket event registration as direct startup, patch ALSA before importing `app.py`, and bound thread shutdown checks with timeouts.

| Check | Pass condition |
| --- | --- |
| SV1 · Library HTTP | Verify GET/POST `/api/categories/` and `/api/crud/` plus DELETE `/api/crud/<id>/`. Cover persistence across restart, duplicate categories, missing upload fields, malformed MIDI, missing IDs and cleanup of metadata and files. Verify `/api/tiles/` returns the active song's tile JSON after parsing. |
| SV2 · Parser | Use small MIDI fixtures with known timestamps to assert channel selection, tempo-change timing, note bounds (21–108), timing thresholds for repeated notes, bounceback conversion, matched note lifetimes and chronological ordering. Include empty channel selection, note-on with velocity zero and an unmatched note. Compare tile times with the flattened event list. |
| SV3 · Socket and playback state | With two test clients, verify song, instrument, play and volume broadcasts, seek in percent versus clock time in milliseconds, and synchronized reconnect. Exercise play-before-parse, seek while paused and while playing, rapid commands, end of song and shutdown while paused. Check for one playback thread, consistent state and timely exit. |
| SV4 · ALSA output | Use a fake or virtual port for port enumeration, selection and disconnect. Assert note and velocity values, note-off pairing and bounceback control-change values against the target receiver. Verify nominal and dense event timing. Treat any velocity, note release or reconnect mismatch as an acceptance gap. |

## MIDI timing and release

Use deterministic MIDI fixtures with a single note, a simultaneous chord, rapid repeats, an overlapping same-key pair, multiple channels, a tempo change and a corrupt file. Capture a monotonic timeline for intended event time, server dispatch and receiver arrival or actuation. Use a shared clock or calibrate the clocks before computing one-way latency. Report median and p95 inter-event timing error and end-to-end latency, plus event order, loss and duplicates. Include a dense passage and reconnect during playback. Check for stuck notes and queued-event bursts on pause, seek, stop, end of song and disconnect. Use a mock or virtual receiver first, then repeat with the matching ESP32 or ALSA destination on the bench. Record hardware, network conditions, fixture and clock settings. Set release limits with bench measurements as specified in [requirements](project_requirements.md#player-piano-server-requirements).
