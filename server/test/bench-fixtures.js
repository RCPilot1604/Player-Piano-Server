const fs = require('node:fs');
const path = require('node:path');
const { writeMidi } = require('midi-file');

const directory = process.argv[2];
if (!directory) throw new Error('Pass an output directory for the bench MIDI fixtures');

function makeScore(name, notes, endTick) {
  notes.sort((left, right) => left[0] - right[0]);
  let previous = 0;
  const events = notes.map(([tick, pitch, velocity]) => {
    const deltaTime = tick - previous;
    previous = tick;
    return { deltaTime, channel: 0, type: velocity ? 'noteOn' : 'noteOff', noteNumber: pitch, velocity };
  });
  events.push({ deltaTime: endTick - previous, type: 'endOfTrack' });
  const data = writeMidi({ header: { format: 0, ticksPerBeat: 480 }, tracks: [events] });
  fs.writeFileSync(path.join(directory, name), Buffer.from(data));
}

fs.mkdirSync(directory, { recursive: true });
const chord = [60, 64, 67, 72];
makeScore('zero-rest-chord.mid', chord.flatMap(pitch => [[0, pitch, 80], [480, pitch, 0]]), 480);

const dense = [];
for (let tick = 0; tick < 4800; tick += 144) {
  const base = (tick / 144) % 2 ? 70 : 60;
  for (let note = base; note < base + 8; note++) {
    dense.push([tick, note, 80], [tick + 66, note, 0]);
  }
}
makeScore('dense-chords.mid', dense, 4900);
makeScore('repeats-and-missing-release.mid', [
  [0, 60, 80], [55, 60, 0], [120, 60, 80], [170, 60, 0], [320, 60, 80],
], 720);
