const { test } = require('node:test');
const assert = require('node:assert/strict');

const pitchModule = import('../calibration-pitch.mjs');
const rate = 48000;
const baseline = new Float32Array(8160);
const length = 11520;

function synthesize(fundamental, amplitudes, stretch = 0) {
  return Float32Array.from({ length }, (_, index) => {
    const t = index / rate;
    return Math.exp(-5 * t) * amplitudes.reduce((sum, amplitude, partial) => {
      const harmonic = partial + 1;
      const hz = fundamental * harmonic * Math.sqrt(1 + stretch * (harmonic ** 2 - 1));
      return sum + amplitude * Math.sin(2 * Math.PI * hz * t + partial);
    }, 0);
  });
}

test('identifies bass semitones, weak fundamentals, octave separation and treble notes', async () => {
  const { detectPitch, noteFrequency } = await pitchModule;
  for (const [note, amplitudes] of [[21, [.1, .2, .18, .15]], [22, [.1, .22, .21, .15]],
    [41, [0, .19, .17, .11, .08]], [60, [.12, .15, .1]], [72, [.15, .1, .04]],
    [108, [.22, .08]]]) {
    const strike = synthesize(noteFrequency(note), amplitudes, .0001);
    assert.equal(detectPitch(baseline, strike)?.note, note, 'MIDI ' + note);
  }
});

test('rejects silence, stationary background notes and broadband mechanical noise', async () => {
  const { detectPitch } = await pitchModule;
  const ambient = synthesize(220, [.2, .15]);
  let seed = 11;
  const noise = Float32Array.from({ length }, (_, index) => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return (seed / 2 ** 32 - .5) * .7 * Math.exp(-index / 1800);
  });
  assert.equal(detectPitch(baseline, new Float32Array(length)), null);
  assert.equal(detectPitch(ambient.slice(0, 8160), ambient), null);
  assert.equal(detectPitch(baseline, noise), null);
});

test('audio verification reports the detected pitch when a different key sounds', async () => {
  const { noteFrequency, verifyPitch } = await pitchModule;
  const baselineCount = 34;
  const frame = (pcm, energy) => ({ pcm, energy });
  const quiet = Array.from({ length: baselineCount }, () => frame(new Float32Array(240), 0));
  const signal = synthesize(noteFrequency(61), [.16, .12, .08]);
  const loud = Array.from({ length: 48 }, (_, index) => frame(signal.subarray(index * 240, (index + 1) * 240), .01));
  const frames = quiet.concat(loud);
  assert.equal(verifyPitch(frames, baselineCount, 60).rejection, 'Wrong note detected');
  assert.equal(verifyPitch(frames, baselineCount, 60).note, 61);
  assert.ok(Math.abs(verifyPitch(frames, baselineCount, 61).pitchHz - noteFrequency(61)) < 1);
});
