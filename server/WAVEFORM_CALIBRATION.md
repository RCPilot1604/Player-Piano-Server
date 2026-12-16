# Variable waveform calibration trial

Use the matching `codex/branch-calib-ext-var` firmware and server branches. The
server stores this branch's measurements in `acoustic-calibration-var.json` beside
the MIDI database by default. If `PIANO_CALIBRATION_FILE` is set, give each trial
branch a different path so one run cannot overwrite the other. When the new file
does not exist, the server reads the old `acoustic-calibration.json` for inspection;
its first save writes only the new file.

1. Confirm MIDI 101–108 physically strike and that the board-six channel fix is
   installed before interpreting those keys' microphone results.
2. Keep the microphone and input level fixed. Select MIDI 87 and run **Calibrate
   variable waveform**. Download the resulting JSON before switching branches.
3. Repeat on the fixed branch using the same microphone and key. Compare the
   measured floor, ceiling, repeated-strike spread, rejected captures, and
   selected waveform points. Then evaluate quiet key 23.
4. Test calibrated bounceback on one key before running it across the piano.

The firmware rejects any normal profile with surge longer than 10 ms, velocity
PWM above 140, velocity duration above 50 ms, hold PWM above 127, or more than
60 ms before hold. Bounceback has its own waveform and a 30 ms maximum active
interval. A profile transfer must finish and pass its checksum before playback
starts. The server applies repeatable keys individually and labels keys outside
the largest shared 3 dB range.
