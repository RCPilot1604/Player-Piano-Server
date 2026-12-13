// ITU-R BS.1770 K-weighting coefficients at 48 kHz.
class Biquad {
  constructor(b, a) {
    this.b = b;
    this.a = a;
    this.z1 = this.z2 = 0;
  }
  process(input) {
    const output = this.b[0] * input + this.z1;
    this.z1 = this.b[1] * input - this.a[0] * output + this.z2;
    this.z2 = this.b[2] * input - this.a[1] * output;
    return output;
  }
}

class LoudnessMeter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.shelf = new Biquad([1.53512485958697, -2.69169618940638, 1.19839281085285],
      [-1.69065929318241, 0.73248077421585]);
    this.highPass = new Biquad([1, -2, 1], [-1.99004745483398, 0.99007225036621]);
    this.pcm = new Float32Array(240);
    this.count = this.energy = this.peak = 0;
  }
  process([channels]) {
    for (const sample of channels[0] ?? []) {
      const weighted = this.highPass.process(this.shelf.process(sample));
      this.energy += weighted * weighted;
      this.peak = Math.max(this.peak, Math.abs(sample));
      this.pcm[this.count] = sample;
      if (++this.count === this.pcm.length) {
        this.port.postMessage({ energy: this.energy / this.count, peak: this.peak, pcm: this.pcm });
        this.count = this.energy = this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('loudness-meter', LoudnessMeter);
