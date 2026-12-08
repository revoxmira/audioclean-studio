// Puerta de ruido real (AudioWorklet): atenúa la señal cuando el nivel
// RMS cae por debajo del umbral, con ataque y liberación suaves.
class NoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -60, minValue: -100, maxValue: 0 },
      { name: 'range', defaultValue: 40, minValue: 0, maxValue: 80 },
      { name: 'attack', defaultValue: 0.005, minValue: 0.001, maxValue: 0.5 },
      { name: 'release', defaultValue: 0.2, minValue: 0.01, maxValue: 1 },
    ];
  }

  constructor() {
    super();
    this.envelope = 0;
    this.gain = 1;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const threshold = parameters.threshold[0];
    const range = parameters.range[0];
    const attack = parameters.attack[0];
    const release = parameters.release[0];
    const thresholdLin = Math.pow(10, threshold / 20);
    const closedGain = Math.pow(10, -range / 20);
    const attackCoef = Math.exp(-1 / (attack * sampleRate));
    const releaseCoef = Math.exp(-1 / (release * sampleRate));
    for (let ch = 0; ch < input.length; ch++) {
      const inp = input[ch];
      const out = output[ch];
      for (let i = 0; i < inp.length; i++) {
        const abs = Math.abs(inp[i]);
        this.envelope = abs > this.envelope
          ? attackCoef * this.envelope + (1 - attackCoef) * abs
          : releaseCoef * this.envelope + (1 - releaseCoef) * abs;
        const target = this.envelope >= thresholdLin ? 1 : closedGain;
        const coef = target > this.gain ? attackCoef : releaseCoef;
        this.gain = coef * this.gain + (1 - coef) * target;
        out[i] = inp[i] * this.gain;
      }
    }
    return true;
  }
}

registerProcessor('noise-gate', NoiseGateProcessor);
