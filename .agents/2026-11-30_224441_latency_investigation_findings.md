# Player Piano WebSocket latency investigation

Recorded 2026-11-30 22:44:41 Singapore time (UTC+08:00).

## Findings

The playback buffer was too short for the delays observed between server dispatch and the ESP32 scheduler accepting data. In the decisive hardware trial, a 950 ms downstream hold caused the original 750 ms target to run dry. The ESP32 declared exhaustion at score time 3,751,082 µs, 37 µs after its accepted horizon of 3,751,045 µs. The server had dispatched through 4,451,251 µs. Serial showed the next batch arriving only after the fault. The playhead froze after playback was stopped.

Server 94966a3 addresses that failure with an initial 1.5 s target, a 2 s target during playback, and coalesced refills. The firmware still requires a minimum 500 ms to arm and retains the 1.5 s watchdog. Three full-output 950 ms downstream trials and a full browser replay with 950 ms holds in both directions completed the 86.787 s score. A 2.1 s hold correctly triggered the watchdog and released the recorded outputs.

The new stress traces show that latency can accumulate both during the ESP32 socket write and after it returns. In the worst original-sender gap during the normal-probe trial, consecutive status messages were generated 100.041 ms apart and their writes completed 100.102 ms apart. The backend received them 433.636 ms apart. The additional 333.534 ms lies beyond the measured firmware write. This comparison uses differences within each clock and does not depend on one-way clock calibration.

## A/B stress setup

Both firmware variants used the same ESP32 on COM3, the same Node.js 22 server code, the same LAN, the same 1,396-event MIDI, and volume zero. The Windows server reached the ESP32 over its Ethernet interface. The ESP32 joined over Wi-Fi. Each condition ran the complete score once. The high-rate test shortened the clock-probe interval from 1 s to 50 ms in the disposable harness. These were timing probes on the actual device connection. No artificial traffic hold was applied in these four trials.

The original sender is firmware 747abf5, which adds trace markers without changing the transport. The alternate sender builds on it. SocketIOclient in the pinned WebSockets 2.7.3 library writes the WebSocket header, Socket.IO prefix, and event payload separately in its usual event-send routine. The alternate sender assembles the Socket.IO text first and runs it through the library's WebSocket text sender, which can pack small frames into one TCP write. The application protocol stays at v1.

On the ESP32, the trace records when the scheduler queues a progress notice, when the network task starts the write, and when the write returns. Server rows were matched to serial by session and reported score position. Batch dispatch and receipt rows were matched by session and sequence. One-way estimates use the lowest nearby round-trip clock probe and assume a symmetric path for that probe. Small negative residuals can occur if the server receives a frame before the ESP32 write returns or due to clock-offset uncertainty. Interval comparisons use monotonic clocks independently.

## Results

All rows are milliseconds. Host report gaps include the nominal 100 ms cadence. Post-write residuals end at the Node.js Socket.IO handler. They include the link, the TCP stacks, and host-side handling.

| Condition | Matched reports | ESP32 generation p99 | Host report gap p95 | Host report gap max | Queue wait p99 | Socket write p99 | Post-write residual p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original, normal probes | 868 | 100.05 | 201.16 | 433.64 | 75.38 | 117.45 | 153.88 |
| Original, high-rate probes | 868 | 100.05 | 118.80 | 384.61 | 18.72 | 21.35 | 24.11 |
| Single-frame, normal probes | 868 | 100.05 | 118.76 | 463.41 | 4.28 | 8.07 | 35.49 |
| Single-frame, high-rate probes | 868 | 100.05 | 122.00 | 424.36 | 10.13 | 8.39 | 35.38 |

| Condition | Socket write max | Server dispatch to ESP32 receipt p95 | Dispatch-to-receipt max | Probe RTT p95 |
| --- | ---: | ---: | ---: | ---: |
| Original, normal probes | 402.75 | 79.85 | 541.18 | 234.93 |
| Original, high-rate probes | 215.98 | 37.84 | 216.75 | 66.57 |
| Single-frame, normal probes | 13.80 | 31.48 | 113.45 | 66.62 |
| Single-frame, high-rate probes | 13.33 | 32.00 | 468.93 | 66.95 |

- Original, normal probes finished at 86,786.71 ms of 86,786.71 ms. Stop reason was none. 0 failed progress writes and 0 dropped serial trace rows were recorded.
- Original, high-rate probes finished at 86,786.71 ms of 86,786.71 ms. Stop reason was none. 0 failed progress writes and 0 dropped serial trace rows were recorded.
- Single-frame, normal probes finished at 86,786.71 ms of 86,786.71 ms. Stop reason was none. 0 failed progress writes and 0 dropped serial trace rows were recorded.
- Single-frame, high-rate probes finished at 86,786.71 ms of 86,786.71 ms. Stop reason was none. 0 failed progress writes and 0 dropped serial trace rows were recorded.

- Single-frame, normal probes host event-loop delay had p99 24.33 ms and a maximum of 354.94 ms across the process lifetime.
- Single-frame, high-rate probes host event-loop delay had p99 24.67 ms and a maximum of 359.14 ms across the process lifetime.


### Timestamped full-output trial

A fifth run used firmware a51950b, normal probes, volume 100 and the same score. It finished at 86,786.71 ms. All 285 dispatched batches were received and accepted, all 1,396 events were scheduled, and all observed outputs returned to zero. The p95 positive PWM write marker error was 1.431 ms. No serial rows were dropped.

The host reported two gaps of 365.343 ms and 363.749 ms. The corresponding ESP32 writes completed 100.064 ms and 98.942 ms apart, respectively. The extra 265.279 ms and 264.807 ms accrued after the writes. No host event-loop gap over 25 ms overlapped either delay window. During playback the largest sampled event-loop gap was 27.726 ms. The process-lifetime maximum of about 435 ms occurred before playback. This rules out a scheduler pause of comparable size in either measured event loop for those two spikes. The persisted capture is in the timestamped-normal folder.

## Interpretation and remaining boundary

The single-frame sender was retained as firmware a51950b. It cut ESP32 socket-write p99 from 117.46 ms to 8.07 ms with normal probes and from 21.35 ms to 8.39 ms at the higher rate. The normal-probe maximum write duration fell from 402.75 ms to 13.80 ms. Report arrival still had outliers, including a larger maximum in the alternate sender’s normal trial. The optimization removes a measured firmware-side contribution. The existing buffer headroom absorbs the separately measured delivery spikes without stopping the score.

The ESP32 scheduler generated status reports on schedule in every A/B trial. Delays that persisted after a completed write were measurable, and the higher probe rate affected the observed tail latency. The normal and high-rate measurements are sequential samples from one LAN. They identify where the delays accumulate and do not prove whether TCP retransmission, Wi-Fi airtime, access-point behavior, or host-side packet handling produced every remaining spike. Windows denied access to the PktMon driver, so a per-flow packet retransmission trace was unavailable. The host Ethernet adapter reported zero packet errors and discards when sampled. That aggregate counter cannot isolate retries on the ESP32's Wi-Fi leg.

The original outage predates the paired captures. The controlled reproduction proves the underrun mechanism and the current buffering fix's tolerance. The original trigger cannot be assigned to a specific AP, adapter, or driver from the retained evidence. The diagnostic firmware continues to distinguish buffer exhaustion from a missed local note deadline. If another stop survives the current buffering, capture both the backend traces and COM3 for the same session.

## Handoff and reproducibility

- ESP32 firmware is in the linked Player Piano - WebSocket worktree on codex/websocket-playback, current revision a51950b. The primary firmware checkout on main was left untouched.
- The local server fix is 94966a3. The retained sender optimization is firmware a51950b. Diagnostics are in 1120b66 and 00728be. Earlier verification is recorded in 71d3f3d. All 14 server tests passed again. The regular and trace versions of the measured firmware built with PlatformIO. No repository was pushed.
- Use Node.js 22. In the server repo, "$env:PIANO_TRACE='1'" followed by "npm --prefix server start" enables diagnostics. Start Angular separately if needed with "npm --prefix ui start -- --host 0.0.0.0".
- Claim the firmware worktree and hardware through the firmware coordinator. Open COM3 at 460800 baud with the trace build and capture only timing lines. Pair "batchDispatch" with "batchReceipt" and "batchAccepted" by session and sequence. Pair "deviceStatusAccepted" with "statusReady" and "statusSend" by session and score position. Keep the credentials file local and ignored.
- Earlier hardware evidence is under Windows TEMP in piano-rca-20261130. The new filtered captures, analysis JSON, and isolated harness are in piano-link-stress. Folders are normal, probe-stress, single-frame-normal and single-frame-probe-stress. Individual trials saved server.jsonl, device.jsonl, browser.jsonl and results.json. Host-loop metrics were added for the alternate sender.
- A full-output bench trial tests PWM writes. Physical acoustic timing needs actuator power and was outside the follow-up A/B tests.

See [the verification record](.agents/verification.md) for the original reproduced fault and the browser, firmware, and longer-outage checks.
