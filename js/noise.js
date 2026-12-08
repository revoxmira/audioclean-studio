// noise.js — Reducción de ruido espectral real (STFT + sustracción espectral)
// y dereverberación experimental por puerta espectral.
// La reducción neuronal (RNNoise) vive en js/rnnoise.js y se ofrece como
// alternativa en la misma sección de la interfaz.
// Todo el procesamiento es local, en el navegador.

export function hannWindow(size) {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }
  return w;
}

// FFT radix-2 iterativa (in-place, arrays reales e imaginarias).
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}

export function ifft(re, im) {
  for (let i = 0; i < im.length; i++) im[i] = -im[i];
  fft(re, im);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
}

function stftFrames(samples, frameSize, hop, window) {
  const frames = [];
  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    const re = new Float32Array(frameSize), im = new Float32Array(frameSize);
    for (let i = 0; i < frameSize; i++) re[i] = samples[start + i] * window[i];
    fft(re, im);
    frames.push({ re, im, start });
  }
  return frames;
}

function istft(frames, length, frameSize, hop, window) {
  const out = new Float32Array(length);
  const norm = new Float32Array(length);
  const re = new Float32Array(frameSize), im = new Float32Array(frameSize);
  for (const f of frames) {
    re.set(f.re); im.set(f.im);
    ifft(re, im);
    for (let i = 0; i < frameSize; i++) {
      out[f.start + i] += re[i] * window[i];
      norm[f.start + i] += window[i] * window[i];
    }
  }
  for (let i = 0; i < length; i++) out[i] = norm[i] > 1e-6 ? out[i] / norm[i] : 0;
  return out;
}

// Estima el perfil de ruido a partir de los primeros `noiseSeconds` segundos.
function estimateNoiseProfile(frames, frameSize, noiseSeconds, sampleRate, hop) {
  const bins = frameSize / 2 + 1;
  const profile = new Float32Array(bins);
  const count = Math.max(1, Math.min(frames.length, Math.floor((noiseSeconds * sampleRate) / hop)));
  for (let f = 0; f < count; f++) {
    const { re, im } = frames[f];
    for (let b = 0; b < bins; b++) profile[b] += Math.hypot(re[b], im[b]);
  }
  for (let b = 0; b < bins; b++) profile[b] /= count;
  return profile;
}

/**
 * Reducción de ruido espectral por sustracción espectral con puerta.
 * intensity: 0..1 (0 = sin efecto, 1 = máximo).
 * onProgress: fn(0..1). cancel: { cancelled: boolean }.
 * Devuelve un Float32Array con la señal procesada.
 */
export async function processNoiseReduction(samples, sampleRate, intensity, onProgress, cancel) {
  const frameSize = 2048, hop = 512;
  const window = hannWindow(frameSize);
  const frames = stftFrames(samples, frameSize, hop, window);
  const profile = estimateNoiseProfile(frames, frameSize, 0.5, sampleRate, hop);
  const bins = frameSize / 2 + 1;
  const alpha = 0.5 + intensity * 2.5;      // factor de sustracción
  const floor = 0.08 + (1 - intensity) * 0.12; // suelo espectral (evita artefactos)
  const smoothing = 0.6; // suavizado temporal de la ganancia
  const prevGain = new Float32Array(bins).fill(1);
  for (let f = 0; f < frames.length; f++) {
    if (cancel && cancel.cancelled) throw new Error('cancelled');
    const { re, im } = frames[f];
    for (let b = 0; b < bins; b++) {
      const mag = Math.hypot(re[b], im[b]);
      const noise = profile[b] * alpha;
      let gain = mag > 1e-9 ? Math.max((mag - noise) / mag, floor) : floor;
      // Suavizado temporal para evitar artefactos musicales.
      gain = smoothing * prevGain[b] + (1 - smoothing) * gain;
      prevGain[b] = gain;
      re[b] *= gain; im[b] *= gain;
      if (b > 0 && b < bins - 1) { // mantener simetría hermítica
        const rb = frameSize - b;
        re[rb] *= gain; im[rb] *= gain;
      }
    }
    if (f % 32 === 0) {
      if (onProgress) onProgress(f / frames.length);
      await new Promise(r => setTimeout(r, 0)); // no bloquear la interfaz
    }
  }
  if (onProgress) onProgress(1);
  return istft(frames, samples.length, frameSize, hop, window);
}

/**
 * Dereverberación experimental: puerta espectral que atenúa las colas
 * de reverberación (bins con magnitud baja y sostenida en el tiempo).
 * Es un método modesto y limitado; no es un modelo neuronal.
 */
export async function processDereverb(samples, sampleRate, intensity, onProgress, cancel) {
  const frameSize = 2048, hop = 512;
  const window = hannWindow(frameSize);
  const frames = stftFrames(samples, frameSize, hop, window);
  const bins = frameSize / 2 + 1;
  const decay = new Float32Array(bins); // envolvente lenta por bin (cola de reverb)
  const strength = intensity; // 0..1
  for (let f = 0; f < frames.length; f++) {
    if (cancel && cancel.cancelled) throw new Error('cancelled');
    const { re, im } = frames[f];
    for (let b = 0; b < bins; b++) {
      const mag = Math.hypot(re[b], im[b]);
      // La envolvente lenta sigue la cola; los transitorios la superan.
      decay[b] = Math.max(mag, decay[b] * 0.985);
      const tailRatio = decay[b] > 1e-9 ? mag / decay[b] : 1;
      // Si la magnitud actual es mucho menor que la cola reciente, es cola: atenuar.
      let gain = 1;
      if (tailRatio < 0.6) gain = 1 - strength * 0.7 * (1 - tailRatio / 0.6);
      gain = Math.max(gain, 0.25);
      re[b] *= gain; im[b] *= gain;
      if (b > 0 && b < bins - 1) {
        const rb = frameSize - b;
        re[rb] *= gain; im[rb] *= gain;
      }
    }
    if (f % 32 === 0) {
      if (onProgress) onProgress(f / frames.length);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  if (onProgress) onProgress(1);
  return istft(frames, samples.length, frameSize, hop, window);
}
