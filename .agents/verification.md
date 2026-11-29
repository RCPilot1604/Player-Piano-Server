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

On `main`, use HTTP port 3000 and Socket.IO port 1234. The client targets a fixed LAN address, so point a disposable UI checkout at the fixture endpoints for local testing. Verify the song list combines title and category filters. Verify that `loadMidi` carries a song object; exercise `loadMidiUpdate`, `playUpdate`, `timeUpdate`, `seekUpdate` and `volumeUpdate`. Include a regression check for whether the list refreshes after adding a song, since the root dialog launcher currently has no refresh callback.

## Server

This branch needs the matching external NestJS implementation for live server tests. A test double can verify the Angular contract independently. With the deployed backend and disposable storage, run these tests.

| Check | Pass condition |
| --- | --- |
| SV1 · Library HTTP | GET and POST `/api/categories` use category names and GET `/api/crud` returns song records. POST a MIDI file and read it back after a restart. Verify missing fields, invalid MIDI and a missing delete ID get controlled errors and preserve existing data. |
| SV2 · Socket contract | Connect two Socket.IO clients and verify the LAN browser can complete the handshake. Send a full song object, followed by play/pause, seek and volume. Assert the matching update events and check the state a fresh client receives. |
| SV3 · Device output | A mock ESP32 receiver sees a single ordered note stream for both controllers. Test timing, velocity at zero and maximum volume, and the effect of a receiver disconnect. |

## MIDI timing and release

Use deterministic MIDI fixtures with a single note, a simultaneous chord, rapid repeats, an overlapping same-key pair, multiple channels, a tempo change and a corrupt file. Capture a monotonic timeline for intended event time, server dispatch and receiver arrival or actuation. Use a shared clock or calibrate the clocks before computing one-way latency. Report median and p95 inter-event timing error and end-to-end latency, plus event order, loss and duplicates. Include a dense passage and reconnect during playback. Check for stuck notes and queued-event bursts on pause, seek, stop, end of song and disconnect. Use a mock or virtual receiver first, then repeat with the matching ESP32 or ALSA destination on the bench. Record hardware, network conditions, fixture and clock settings. Set release limits with bench measurements as specified in [requirements](project_requirements.md#player-piano-server-requirements).
