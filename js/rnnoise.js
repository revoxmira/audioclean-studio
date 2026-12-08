// rnnoise.js — RNNoise neuronal (Xiph.Org / Jean-Marc Valin) vía WebAssembly.
// Build usado: @jitsi/rnnoise-wasm 0.2.1, archivo `rnnoise-sync.js` (modelo
// RNNoise 0.2, compilación de un solo archivo con el wasm incrustado), que
// compila el código exacto de https://github.com/xiph/rnnoise con Emscripten.
// Ver js/rnnoise/NOTICES.md para las licencias (RNNoise: BSD; envoltorio
// de Jitsi: Apache 2.0).
//
// Cómo funciona:
// - RNNoise solo acepta audio mono a 48 kHz, en tramas de 480 muestras (10 ms).
// - La API de RNNoise espera las muestras en escala int16 (±32768), NO en
//   el rango [-1, 1] habitual de Web Audio. Sin ese escalado el modelo ve
//   casi silencio y no suprime nada (comprobado en pruebas: con escala
//   [-1, 1] el VAD era siempre 0; con escala ×32768 el VAD es ~0,97 con voz
//   y ~0,01 solo con ruido, y el ruido en los silencios baja unos 49 dB).
// - El audio se mezcla a mono, se remuestrea a 48 kHz (interpolación lineal),
//   se procesa por tramas y se remuestrea a la frecuencia original.
// - El resultado es mono y se duplica en los canales al aplicarlo.
// - RNNoise introduce unos 10–20 ms de latencia; en el procesado offline
//   eso no se nota, pero una mezcla parcial (dry/wet) puede producir un leve
//   eco por ese desfase, por eso se recomienda la mezcla al 100 %.
//
// Todo el procesamiento es local, en el navegador. El wasm está incluido en
// el repositorio (js/rnnoise/rnnoise-sync.js), así que funciona sin conexión
// una vez cargada la página.

export const RNNOISE_SAMPLE_RATE = 48000;
export const RNNOISE_FRAME = 480;
const SCALE = 32768; // escala int16 que espera la API de RNNoise

let modulePromise = null;

export function rnnoiseSupported() {
  return typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function';
}

/** Carga el módulo WASM de RNNoise (una sola vez; descarga diferida). */
export async function loadRnnoiseModule() {
  if (!rnnoiseSupported()) throw new Error('Este navegador no soporta WebAssembly.');
  if (!modulePromise) {
    modulePromise = (async () => {
      const ns = await import('./rnnoise/rnnoise-sync.js');
      const factory = ns.default;
      const mod = await factory();
      if (typeof mod._rnnoise_create !== 'function' || typeof mod._rnnoise_process_frame !== 'function') {
        throw new Error('El módulo RNNoise no expone las funciones esperadas.');
      }
      return mod;
    })();
  }
  return modulePromise;
}

/** Remuestreo por interpolación lineal (puro JS, determinista). */
export function resampleLinear(samples, fromRate, toRate) {
  if (fromRate === toRate) return Float32Array.from(samples);
  const ratio = toRate / fromRate;
  const outLen = Math.max(1, Math.round(samples.length * ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i / ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

/** Mezcla varios canales (Float32Array) a un único canal mono (media). */
export function mixToMono(channels) {
  if (channels.length === 1) return Float32Array.from(channels[0]);
  const len = channels[0].length;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) sum += channels[c][i];
    out[i] = sum / channels.length;
  }
  return out;
}

/** Un estado de RNNoise (un por cada procesado; destruir al terminar). */
export class RnnoiseDenoiser {
  constructor(module) {
    this.module = module;
    this.state = module._rnnoise_create();
    if (!this.state) throw new Error('RNNoise no pudo crear el estado de procesado.');
    this.inPtr = module._malloc(RNNOISE_FRAME * 4);
    this.outPtr = module._malloc(RNNOISE_FRAME * 4);
    this.scratch = new Float32Array(RNNOISE_FRAME);
    this.frameOut = new Float32Array(RNNOISE_FRAME);
    this.lastVad = 0;
  }

  /**
   * Procesa una trama de 480 muestras a 48 kHz (Float32Array en [-1, 1]).
   * Devuelve { vad, out } donde out es la trama procesada (nueva copia).
   */
  processFrame(frame) {
    const { module } = this;
    for (let i = 0; i < RNNOISE_FRAME; i++) this.scratch[i] = frame[i] * SCALE;
    module.HEAPF32.set(this.scratch, this.inPtr >> 2);
    const vad = module._rnnoise_process_frame(this.state, this.outPtr, this.inPtr);
    this.lastVad = vad;
    const heap = module.HEAPF32.subarray(this.outPtr >> 2, (this.outPtr >> 2) + RNNOISE_FRAME);
    for (let i = 0; i < RNNOISE_FRAME; i++) this.frameOut[i] = heap[i] / SCALE;
    return { vad, out: this.frameOut };
  }

  destroy() {
    if (this.state) {
      this.module._rnnoise_destroy(this.state);
      this.state = 0;
    }
    if (this.inPtr) { this.module._free(this.inPtr); this.inPtr = 0; }
    if (this.outPtr) { this.module._free(this.outPtr); this.outPtr = 0; }
  }
}

/**
 * Reduce el ruido de un canal mono con RNNoise.
 * samples: Float32Array mono en [-1, 1], a `sampleRate` Hz.
 * mix: 0..1 — 1 = solo procesado (recomendado), 0 = sin efecto.
 * onProgress: fn(0..1). cancel: { cancelled: boolean }.
 * Devuelve un Float32Array mono a la frecuencia original, con la misma
 * longitud que la entrada.
 */
export async function processRnnoise(samples, sampleRate, { mix = 1, onProgress, cancel } = {}) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  const mod = await loadRnnoiseModule();
  const at48k = resampleLinear(samples, sampleRate, RNNOISE_SAMPLE_RATE);
  const denoiser = new RnnoiseDenoiser(mod);
  const wet48 = new Float32Array(at48k.length);
  const nFrames = Math.ceil(at48k.length / RNNOISE_FRAME);
  const frame = new Float32Array(RNNOISE_FRAME);
  try {
    for (let f = 0; f < nFrames; f++) {
      if (cancel && cancel.cancelled) throw new Error('cancelled');
      const start = f * RNNOISE_FRAME;
      const len = Math.min(RNNOISE_FRAME, at48k.length - start);
      frame.fill(0);
      frame.set(at48k.subarray(start, start + len));
      const { out } = denoiser.processFrame(frame);
      wet48.set(out.subarray(0, len), start);
      if (f % 32 === 0) {
        if (onProgress) onProgress(f / nFrames);
        await new Promise((r) => setTimeout(r, 0)); // no bloquear la interfaz
      }
    }
  } finally {
    denoiser.destroy();
  }
  if (onProgress) onProgress(1);
  // Mezcla seco/procesado (alineada por muestra; ver nota de latencia arriba).
  const mixed48 = new Float32Array(at48k.length);
  if (mix >= 1) {
    mixed48.set(wet48);
  } else if (mix <= 0) {
    mixed48.set(at48k);
  } else {
    for (let i = 0; i < at48k.length; i++) mixed48[i] = at48k[i] * (1 - mix) + wet48[i] * mix;
  }
  return resampleLinear(mixed48, RNNOISE_SAMPLE_RATE, sampleRate);
}
