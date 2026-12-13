const FFT_SIZE = 32768;
const RATE = 48000;
const HZ_PER_BIN = RATE / FFT_SIZE;
const MAX_HARMONIC = 7;

export const noteFrequency = note => 440 * 2 ** ((note - 69) / 12);

function spectrum(samples) {
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  const mean = samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
  for (let index = 0; index < samples.length; index++) {
    real[index] = (samples[index] - mean) * (.5 - .5 * Math.cos(2 * Math.PI * index / (samples.length - 1)));
  }
  for (let index = 1, reverse = 0; index < FFT_SIZE; index++) {
    let bit = FFT_SIZE >> 1;
    for (; reverse & bit; bit >>= 1) reverse ^= bit;
    reverse ^= bit;
    if (index < reverse) [real[index], real[reverse]] = [real[reverse], real[index]];
  }
  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const stepReal = Math.cos(-2 * Math.PI / size);
    const stepImaginary = Math.sin(-2 * Math.PI / size);
    for (let start = 0; start < FFT_SIZE; start += size) {
      let cosine = 1;
      let sine = 0;
      for (let index = start; index < start + half; index++) {
        const pair = index + half;
        const a = real[pair] * cosine - imaginary[pair] * sine;
        const b = real[pair] * sine + imaginary[pair] * cosine;
        real[pair] = real[index] - a;
        imaginary[pair] = imaginary[index] - b;
        real[index] += a;
        imaginary[index] += b;
        const nextCosine = cosine * stepReal - sine * stepImaginary;
        sine = sine * stepReal + cosine * stepImaginary;
        cosine = nextCosine;
      }
    }
  }
  const power = real.slice(0, Math.floor(9000 / HZ_PER_BIN) + 2)
    .map((value, index) => (value ** 2 + imaginary[index] ** 2) / samples.length ** 2);
  return power;
}

function spectralPeaks(signal, ambient) {
  const total = signal.reduce((sum, power) => sum + power, 0);
  const peaks = [];
  for (let bin = Math.ceil(25 / HZ_PER_BIN); bin < signal.length - 1; bin++) {
    const power = signal[bin];
    if (power <= signal[bin - 1] || power < signal[bin + 1] || power < total * .006) continue;
    const background = Math.max(...ambient.slice(bin - 2, bin + 3));
    if (power < Math.max(1e-12, 6 * background)) continue;
    const left = Math.log(signal[bin - 1]);
    const middle = Math.log(power);
    const right = Math.log(signal[bin + 1]);
    const offset = .5 * (left - right) / (left + right - 2 * middle);
    peaks.push({ hz: (bin + offset) * HZ_PER_BIN, power: power / total });
  }
  return peaks;
}

function candidate(peaks, note) {
  const fundamental = noteFrequency(note);
  const partials = [];
  for (let harmonic = 1; harmonic <= MAX_HARMONIC; harmonic++) {
    const expected = fundamental * harmonic;
    let match;
    for (const peak of peaks) {
      const cents = 1200 * Math.log2(peak.hz / expected);
      // Higher piano partials can be sharper than integer multiples of the fundamental.
      if (cents < -43 || cents > 43 + (harmonic - 1) * 4) continue;
      if (!match || peak.power > match.power) match = peak;
    }
    if (match) partials.push({ ...match, harmonic });
  }
  const first = partials.find(partial => partial.harmonic === 1);
  if (!first && (partials.length < 2 || !partials.some(partial => partial.harmonic % 2))) return null;
  const weightedPower = partials.reduce((sum, partial) => sum + partial.power / partial.harmonic ** .65, 0);
  // Give a note with several corroborating partials an advantage over an octave that only matches the even ones.
  const score = weightedPower * (1 + .12 * (Math.min(partials.length, 4) - 1));
  if (score < .022) return null;
  const anchor = first ?? partials[0];
  const hz = anchor.hz / anchor.harmonic;
  if (Math.abs(1200 * Math.log2(hz / fundamental)) >= 49) return null;
  return { note, score, hz };
}

export function detectPitch(baseline, strike) {
  if (baseline.length < RATE * .1 || strike.length < RATE * .12) return null;
  const peaks = spectralPeaks(spectrum(strike), spectrum(baseline));
  const candidates = Array.from({ length: 88 }, (_, index) => candidate(peaks, index + 21))
    .filter(Boolean).sort((a, b) => b.score - a.score);
  const [best, runnerUp] = candidates;
  if (!best || (runnerUp && best.score < 1.16 * runnerUp.score)) return null;
  return best;
}

export function verifyPitch(frames, baselineCount, expected) {
  const baseline = frames.slice(0, baselineCount);
  const strike = frames.slice(baselineCount);
  const noise = baseline.map(frame => frame.energy).sort((a, b) => a - b);
  const floor = Math.max(noise[Math.floor(noise.length * .75)] ?? 0, 1e-12);
  const onset = strike.findIndex((frame, index) => frame.energy > 5 * floor &&
    strike.slice(index, index + 4).filter(sample => sample.energy > 3 * floor).length >= 3);
  if (onset < 0) return { rejection: 'No strike above room noise' };
  const pcm = frames => frames.flatMap(frame => Array.from(frame.pcm));
  const detected = detectPitch(pcm(baseline.slice(-34)), pcm(strike.slice(onset + 2, onset + 50)));
  if (!detected) return { rejection: 'No clear piano pitch' };
  const pitchHz = Number(detected.hz.toFixed(2));
  if (detected.note !== expected) return { pitchHz, note: detected.note, rejection: 'Wrong note detected' };
  return { pitchHz };
}
