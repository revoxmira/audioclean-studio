// dsp.js — Cadena DSP real con Web Audio API.
// Filtros, EQ paramétrico, de-esser, compresor, limitador y puerta de ruido.
// La puerta en tiempo real usa un AudioWorklet; en el render offline se
// aplica con una envolvente calculada en JS (misma lógica, mismo resultado).

import { db } from './analysis.js';

export let gateWorkletAvailable = false;

export async function initGateWorklet(ctx) {
  if (gateWorkletAvailable) return true;
  try {
    await ctx.audioWorklet.addModule('js/gate-processor.js');
    gateWorkletAvailable = true;
    return true;
  } catch (e) {
    gateWorkletAvailable = false;
    return false;
  }
}

function makeFilter(ctx, type, freq, gain = 0, q = 1) {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.gain.value = gain; f.Q.value = q;
  return f;
}

// Construye la cadena sobre un BaseAudioContext (AudioContext u OfflineAudioContext).
// source: AudioNode de entrada. Devuelve { output, nodes, update(settings) }.
export function buildChain(ctx, source, settings, { withGate = false } = {}) {
  const hpf = makeFilter(ctx, 'highpass', settings.hpf);
  const lpf = makeFilter(ctx, 'lowpass', settings.lpf);
  const eq1 = makeFilter(ctx, 'peaking', settings.eq1Freq, settings.eq1Gain, settings.eq1Q);
  const eq2 = makeFilter(ctx, 'peaking', settings.eq2Freq, settings.eq2Gain, settings.eq2Q);
  const eq3 = makeFilter(ctx, 'peaking', settings.eq3Freq, settings.eq3Gain, settings.eq3Q);
  // De-esser: corte en peaking en la frecuencia de sibilancia, proporcional a la intensidad.
  const deesser = makeFilter(ctx, 'peaking', settings.deesserFreq, 0, 2.5);
  const comp = ctx.createDynamicsCompressor();
  const limiter = ctx.createDynamicsCompressor();
  const makeupGain = ctx.createGain();
  const master = ctx.createGain();

  let gate = null;
  let head = source;
  if (withGate && gateWorkletAvailable) {
    gate = new AudioWorkletNode(ctx, 'noise-gate', {
      outputChannelCount: [2],
      parameterData: {
        threshold: settings.gateThreshold,
        range: settings.gateRange,
        attack: settings.gateAttack,
        release: settings.gateRelease,
      },
    });
    head.connect(gate); head = gate;
  }
  head.connect(hpf);
  hpf.connect(lpf); lpf.connect(eq1); eq1.connect(eq2); eq2.connect(eq3);
  eq3.connect(deesser); deesser.connect(comp); comp.connect(limiter);
  limiter.connect(makeupGain); makeupGain.connect(master);

  const nodes = { hpf, lpf, eq1, eq2, eq3, deesser, comp, limiter, makeupGain, master, gate };

  function update(s) {
    const t = ctx.currentTime || 0;
    hpf.frequency.setTargetAtTime(s.hpf, t, 0.02);
    lpf.frequency.setTargetAtTime(s.lpf, t, 0.02);
    eq1.frequency.setTargetAtTime(s.eq1Freq, t, 0.02);
    eq1.gain.setTargetAtTime(s.eq1Gain, t, 0.02);
    eq1.Q.setTargetAtTime(s.eq1Q, t, 0.02);
    eq2.frequency.setTargetAtTime(s.eq2Freq, t, 0.02);
    eq2.gain.setTargetAtTime(s.eq2Gain, t, 0.02);
    eq2.Q.setTargetAtTime(s.eq2Q, t, 0.02);
    eq3.frequency.setTargetAtTime(s.eq3Freq, t, 0.02);
    eq3.gain.setTargetAtTime(s.eq3Gain, t, 0.02);
    eq3.Q.setTargetAtTime(s.eq3Q, t, 0.02);
    // De-esser: la ganancia de corte depende de la intensidad y del umbral.
    const cut = -Math.min(12, s.deesserAmount * 12);
    deesser.frequency.setTargetAtTime(s.deesserFreq, t, 0.02);
    deesser.gain.setTargetAtTime(cut, t, 0.02);
    comp.threshold.setTargetAtTime(s.compThreshold, t, 0.02);
    comp.ratio.setTargetAtTime(s.compRatio, t, 0.02);
    comp.attack.setTargetAtTime(s.compAttack, t, 0.02);
    comp.release.setTargetAtTime(s.compRelease, t, 0.02);
    comp.knee.setTargetAtTime(s.compKnee, t, 0.02);
    makeupGain.gain.setTargetAtTime(Math.pow(10, s.makeup / 20), t, 0.02);
    limiter.threshold.setTargetAtTime(s.limiterThreshold, t, 0.02);
    limiter.ratio.setTargetAtTime(20, t, 0.02);
    limiter.attack.setTargetAtTime(0.002, t, 0.02);
    limiter.release.setTargetAtTime(0.1, t, 0.02);
    limiter.knee.setTargetAtTime(0, t, 0.02);
    if (gate) {
      gate.parameters.get('threshold').setTargetAtTime(s.gateThreshold, t, 0.02);
      gate.parameters.get('range').setTargetAtTime(s.gateRange, t, 0.02);
      gate.parameters.get('attack').setTargetAtTime(s.gateAttack, t, 0.02);
      gate.parameters.get('release').setTargetAtTime(s.gateRelease, t, 0.02);
    }
  }
  update(settings);
  return { output: master, nodes, update };
}

// Puerta de ruido offline: aplica la envolvente directamente a las muestras.
export function applyGateOffline(buffer, settings) {
  const out = new Float32Array(buffer.length);
  const thresholdLin = Math.pow(10, settings.gateThreshold / 20);
  const closedGain = Math.pow(10, -settings.gateRange / 20);
  const sr = buffer.sampleRate;
  const attackCoef = Math.exp(-1 / (settings.gateAttack * sr));
  const releaseCoef = Math.exp(-1 / (settings.gateRelease * sr));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    let envelope = 0, gain = 1;
    for (let i = 0; i < ch.length; i++) {
      const abs = Math.abs(ch[i]);
      envelope = abs > envelope
        ? attackCoef * envelope + (1 - attackCoef) * abs
        : releaseCoef * envelope + (1 - releaseCoef) * abs;
      const target = envelope >= thresholdLin ? 1 : closedGain;
      const coef = target > gain ? attackCoef : releaseCoef;
      gain = coef * gain + (1 - coef) * target;
      out[i] = ch[i] * gain;
    }
    // Escribir de vuelta en una copia: el llamador copia el canal.
    ch.set(out);
  }
  return buffer;
}

// Normalización: pico a `peakDb` o sonoridad aproximada a `targetLufs`.
// Devuelve { buffer, appliedDb }.
export function normaliseBuffer(buffer, { mode = 'peak', peakDb = -1, targetLufs = -16 } = {}) {
  let gainDb = 0;
  if (mode === 'peak') {
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const ch = buffer.getChannelData(c);
      for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    }
    if (peak > 0) gainDb = peakDb - db(peak);
  } else {
    // Aproximación: usar RMS como proxy de sonoridad (se etiqueta como tal).
    let sum = 0, n = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const ch = buffer.getChannelData(c);
      for (let i = 0; i < ch.length; i++) { sum += ch[i] * ch[i]; n++; }
    }
    const rms = Math.sqrt(sum / Math.max(1, n));
    if (rms > 0) gainDb = targetLufs - db(rms) - 3; // corrección aproximada RMS→LUFS
  }
  // Limitar la ganancia aplicada para no amplificar el ruido de forma extrema.
  gainDb = Math.max(-24, Math.min(24, gainDb));
  const gain = Math.pow(10, gainDb / 20);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.max(-1, Math.min(1, ch[i] * gain));
  }
  return { buffer, appliedDb: gainDb };
}

// Render offline completo de la cadena DSP (para A/B y exportación).
export async function renderProcessed(buffer, settings, onProgress) {
  // Copia del buffer para no tocar el original.
  const ctx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  const copy = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) copy.getChannelData(c).set(buffer.getChannelData(c));
  applyGateOffline(copy, settings);
  const source = ctx.createBufferSource();
  source.buffer = copy;
  const chain = buildChain(ctx, source, settings, { withGate: false });
  chain.output.connect(ctx.destination);
  // Limitador de techo: el master no supera el ceiling.
  const ceilingGain = Math.pow(10, settings.limiterCeiling / 20);
  chain.nodes.master.gain.value = Math.min(1, ceilingGain);
  source.start(0);
  if (onProgress) onProgress(0.5);
  const rendered = await ctx.startRendering();
  if (onProgress) onProgress(1);
  return rendered;
}

// Copia profunda de un AudioBuffer (con un contexto dado).
export function cloneBuffer(ctx, buffer) {
  const copy = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) copy.getChannelData(c).set(buffer.getChannelData(c));
  return copy;
}
