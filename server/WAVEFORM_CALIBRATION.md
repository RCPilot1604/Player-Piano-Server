# Variable waveform calibration

The server stores measurements in `acoustic-calibration.json` beside the MIDI
database by default, retaining the existing deployment path. Set
`PIANO_CALIBRATION_FILE` to use a different path for a separate trial. The JSON
contains the measured samples and the playback waveform profile; it is runtime
data and is not included in the Docker image. To install a completed run on
Synology, back up the existing calibration file, stop the backend, copy the
downloaded JSON to the configured calibration path in its persistent data
volume, then start the backend and check the calibration dashboard. For example,
with `PIANO_DB=/data/db.json` and no `PIANO_CALIBRATION_FILE` override, the
container reads `/data/acoustic-calibration.json`.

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
