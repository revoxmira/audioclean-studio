// analysis.js — Análisis de sonoridad y de la grabación.
// Los valores LUFS son aproximados (ponderación K aproximada con filtros
// simples) y se etiquetan como tales en la interfaz. No sustituyen a un
// medidor BS.1770 certificado.

export function peakOf(samples) {
  let p = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > p) p = a;
  }
  return p;
}

export function rmsOf(samples) {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / Math.max(1, samples.length));
}

export function db(v) {
  return v > 0 ? 20 * Math.log10(v) : -Infinity;
}

// Ponderación K aproximada: pasa-altos suave (~38 Hz) + realce de agudos.
// Implementación con filtros IIR de un polo, suficiente para una estimación.
function kWeight(samples, sampleRate) {
  const out = new Float32Array(samples.length);
  const rcHp = 1 / (2 * Math.PI * 38);
  const dt = 1 / sampleRate;
  const aHp = rcHp / (rcHp + dt);
  let hpPrev = 0, hpPrevIn = 0, shelfPrev = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const hp = aHp * (hpPrev + x - hpPrevIn);
    hpPrevIn = x; hpPrev = hp;
    // Realce suave de agudos: mezcla de la señal con su diferencia.
    const shelf = hp + 0.35 * (hp - shelfPrev);
    shelfPrev = hp;
    out[i] = shelf;
  }
  return out;
}

function meanSquare(samples, from, to) {
  let s = 0;
  const n = Math.max(1, to - from);
  for (let i = from; i < to; i++) s += samples[i] * samples[i];
  return s / n;
}

// LUFS integrado aproximado sobre toda la señal (con puerta simple).
export function integratedLufs(buffer, channel = 0) {
  const ch = buffer.getChannelData(channel);
  const w = kWeight(ch, buffer.sampleRate);
  const ms = meanSquare(w, 0, w.length);
  if (ms <= 0) return -Infinity;
  // Umbral absoluto aproximado: descartar bloques muy silenciosos.
  const block = Math.floor(buffer.sampleRate * 0.4);
  let sum = 0, count = 0;
  for (let start = 0; start + block <= w.length; start += block) {
    const b = meanSquare(w, start, start + block);
    if (b > 0 && 10 * Math.log10(b) > -70) { sum += b; count++; }
  }
  const gated = count > 0 ? sum / count : ms;
  return -0.691 + 10 * Math.log10(gated);
}

export function momentaryLufs(buffer, positionSec, channel = 0) {
  const ch = buffer.getChannelData(channel);
  const w = kWeight(ch, buffer.sampleRate);
  const len = Math.floor(buffer.sampleRate * 0.4);
  const start = Math.max(0, Math.floor(positionSec * buffer.sampleRate) - len);
  const ms = meanSquare(w, start, Math.min(w.length, start + len));
  return ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity;
}

export function shortTermLufs(buffer, positionSec, channel = 0) {
  const ch = buffer.getChannelData(channel);
  const w = kWeight(ch, buffer.sampleRate);
  const len = Math.floor(buffer.sampleRate * 3);
  const start = Math.max(0, Math.floor(positionSec * buffer.sampleRate) - len);
  const ms = meanSquare(w, start, Math.min(w.length, start + len));
  return ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity;
}

// True Peak estimado con sobremuestreo x4 por interpolación lineal.
export function truePeak(buffer) {
  let tp = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length - 1; i++) {
      for (let k = 0; k < 4; k++) {
        const v = Math.abs(ch[i] + (ch[i + 1] - ch[i]) * (k / 4));
        if (v > tp) tp = v;
      }
    }
  }
  return tp;
}

export function countClipped(buffer) {
  let n = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) if (Math.abs(ch[i]) >= 0.999) n++;
  }
  return n;
}

// Estadísticas completas de un buffer.
export function analyseBuffer(buffer) {
  const ch0 = buffer.getChannelData(0);
  const peak = peakOf(ch0);
  const rms = rmsOf(ch0);
  const lufs = integratedLufs(buffer);
  const tp = truePeak(buffer);
  const clipped = countClipped(buffer);
  // Ruido de fondo: RMS del primer medio segundo (suele ser silencio).
  const headLen = Math.min(ch0.length, Math.floor(buffer.sampleRate * 0.5));
  const head = ch0.slice(0, headLen);
  const noiseFloor = rmsOf(head);
  // Exceso de graves: energía por debajo de 200 Hz frente al total (aprox.
  // con medias móviles como filtro pasa-bajos de un polo).
  let lp = 0, lpEnergy = 0, totalEnergy = 0;
  const alpha = 0.02;
  for (let i = 0; i < ch0.length; i += 4) {
    lp += alpha * (ch0[i] - lp);
    lpEnergy += lp * lp;
    totalEnergy += ch0[i] * ch0[i];
  }
  const lowRatio = totalEnergy > 0 ? lpEnergy / totalEnergy : 0;
  // Energía de sibilancias (4–9 kHz aprox.): diferencia entre señal y
  // versión suavizada, como indicador simple.
  let hpEnergy = 0, hpPrev = 0;
  for (let i = 0; i < ch0.length; i += 4) {
    const d = ch0[i] - hpPrev; hpPrev = ch0[i];
    hpEnergy += d * d;
  }
  const sibRatio = totalEnergy > 0 ? hpEnergy / totalEnergy : 0;
  // Rango dinámico: diferencia entre percentil 95 y percentil 5 de RMS por bloques.
  const block = Math.floor(buffer.sampleRate * 0.1);
  const blockRms = [];
  for (let s = 0; s + block <= ch0.length; s += block) blockRms.push(rmsOf(ch0.slice(s, s + block)));
  blockRms.sort((a, b) => a - b);
  const p5 = blockRms[Math.floor(blockRms.length * 0.05)] || 0;
  const p95 = blockRms[Math.floor(blockRms.length * 0.95)] || 0;
  const dynamicRangeDb = p5 > 0 && p95 > 0 ? db(p95 / p5) : 0;
  return {
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    channels: buffer.numberOfChannels,
    peak, peakDb: db(peak),
    rms, rmsDb: db(rms),
    lufs, truePeak: tp, truePeakDb: db(tp),
    clipped, noiseFloor, noiseFloorDb: db(noiseFloor),
    lowRatio, sibRatio, dynamicRangeDb,
  };
}

// Perfiles orientativos de sonoridad (LUFS integrado, aproximado).
export const LOUDNESS_TARGETS = {
  podcast: { label: 'Podcast', lufs: -16 },
  locucion: { label: 'Locución', lufs: -16 },
  video: { label: 'Vídeo', lufs: -14 },
  radio: { label: 'Radio', lufs: -16 },
  voz: { label: 'Archivos de voz', lufs: -19 },
};
