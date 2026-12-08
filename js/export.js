// export.js — Exportación real a WAV (PCM 16/24 bits y float 32 bits)
// y a MP3 mediante lamejs (CDN opcional; sin conexión no hay MP3).

function interleave(buffer, channels) {
  const len = buffer.length;
  const out = new Float32Array(len * channels);
  for (let c = 0; c < channels; c++) {
    const ch = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
    for (let i = 0; i < len; i++) out[i * channels + c] = ch[i];
  }
  return out;
}

// Remuestreo lineal simple (suficiente para exportación; no es de alta gama).
function resample(samples, fromRate, toRate, channels) {
  if (fromRate === toRate) return samples;
  const ratio = toRate / fromRate;
  const frames = Math.floor((samples.length / channels) * ratio);
  const out = new Float32Array(frames * channels);
  for (let i = 0; i < frames; i++) {
    const pos = i / ratio;
    const i0 = Math.floor(pos), i1 = Math.min(i0 + 1, samples.length / channels - 1);
    const frac = pos - i0;
    for (let c = 0; c < channels; c++) {
      const a = samples[i0 * channels + c], b = samples[i1 * channels + c];
      out[i * channels + c] = a + (b - a) * frac;
    }
  }
  return out;
}

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

export function encodeWav(buffer, { bits = 16, sampleRate = null, channels = null } = {}) {
  const sr = sampleRate || buffer.sampleRate;
  const ch = channels || buffer.numberOfChannels;
  let samples = interleave(buffer, ch);
  samples = resample(samples, buffer.sampleRate, sr, ch);
  const bytesPerSample = bits === 32 ? 4 : bits === 24 ? 3 : 2;
  const dataSize = samples.length * bytesPerSample;
  const ab = new ArrayBuffer(44 + dataSize);
  const view = new DataView(ab);
  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, bits === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  view.setUint16(22, ch, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * ch * bytesPerSample, true);
  view.setUint16(32, ch * bytesPerSample, true);
  view.setUint16(34, bits, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    if (bits === 32) {
      view.setFloat32(offset, s, true); offset += 4;
    } else if (bits === 24) {
      const v = Math.round(s * 8388607);
      view.setUint8(offset, v & 0xff);
      view.setUint8(offset + 1, (v >> 8) & 0xff);
      view.setUint8(offset + 2, (v >> 16) & 0xff);
      offset += 3;
    } else {
      view.setInt16(offset, Math.round(s * 32767), true); offset += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

let lameLoading = null;
function loadLameJs() {
  if (window.lamejs) return Promise.resolve(window.lamejs);
  if (lameLoading) return lameLoading;
  lameLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
    s.onload = () => (window.lamejs ? resolve(window.lamejs) : reject(new Error('lamejs no disponible')));
    s.onerror = () => reject(new Error('No se pudo cargar lamejs desde el CDN. Comprueba la conexión.'));
    document.head.appendChild(s);
  });
  return lameLoading;
}

// Exportación a MP3 con lamejs (requiere conexión para cargar la librería;
// la codificación en sí se hace en local). Devuelve un Blob.
export async function encodeMp3(buffer, { bitrate = 192, sampleRate = null } = {}) {
  const lamejs = await loadLameJs();
  const sr = sampleRate || buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const encoder = new lamejs.Mp3Encoder(channels, sr, bitrate);
  let left = buffer.getChannelData(0);
  let right = channels > 1 ? buffer.getChannelData(1) : left;
  if (sr !== buffer.sampleRate) {
    // Remuestreo lineal antes de codificar.
    const ratio = sr / buffer.sampleRate;
    const frames = Math.floor(buffer.length * ratio);
    const resampleCh = (ch) => {
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        const pos = i / ratio, i0 = Math.floor(pos), i1 = Math.min(i0 + 1, ch.length - 1);
        out[i] = ch[i0] + (ch[i1] - ch[i0]) * (pos - i0);
      }
      return out;
    };
    left = resampleCh(left); right = resampleCh(right);
  }
  const toInt16 = (f) => {
    const out = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
    return out;
  };
  const l16 = toInt16(left), r16 = toInt16(right);
  const chunks = [];
  const blockSize = 1152;
  for (let i = 0; i < l16.length; i += blockSize) {
    const l = l16.subarray(i, i + blockSize);
    const r = r16.subarray(i, i + blockSize);
    const data = encoder.encodeBuffer(l, r);
    if (data.length) chunks.push(new Int8Array(data));
  }
  const end = encoder.flush();
  if (end.length) chunks.push(new Int8Array(end));
  return new Blob(chunks, { type: 'audio/mpeg' });
}
