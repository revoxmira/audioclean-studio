// live-mic.js — Micrófono en directo con RNNoise neuronal en tiempo real.
//
// La señal del micrófono pasa por RNNoise (mono a 48 kHz, tramas de
// 480 muestras) y la toma grabada es la señal YA PROCESADA, lista para
// cargarla en el editor con «Usar esta toma».
//
// Por qué ScriptProcessorNode y no AudioWorklet:
// cargar el módulo WASM de RNNoise dentro de un AudioWorklet es poco
// fiable en Safari (el worklet no resuelve igual el `import()` del build
// de Jitsi con el wasm incrustado y el arranque falla o se queda sin
// audio). ScriptProcessorNode está deprecado, pero es el camino que hoy
// funciona en Safari en iPhone y en el resto de navegadores. La latencia
// total ronda los 100 ms (buffer del ScriptProcessor + tramas de RNNoise
// + remuestreos): aceptable para grabar voz, no para tocar en directo.
//
// Cómo funciona el flujo de muestras:
// - La frecuencia del AudioContext en iOS no siempre es 48 kHz (suele
//   ser 44 100 Hz). Cada bloque del ScriptProcessor se remuestrea a
//   48 kHz, se acumula en un FIFO de entrada hasta tener tramas
//   completas de 480 muestras, se procesa cada trama con RNNoise y la
//   salida se acumula en un FIFO de salida a 48 kHz.
// - De ese FIFO se sacan las muestras necesarias para rellenar el
//   bloque de salida, remuestreadas a la frecuencia del contexto. Al
//   arrancar, mientras el FIFO aún no tiene muestras, se rellena con
//   ceros (infradesbordamiento breve, inaudible en la práctica).
// - Con RNNoise apagado, la señal pasa sin procesar por el mismo camino
//   (mismos FIFO y remuestreos), así que la latencia no cambia al
//   conmutar en mitad de una sesión.
// - Se crea un solo RnnoiseDenoiser por sesión de escucha y se destruye
//   al parar. El módulo WASM se carga de forma diferida al activar la
//   función, no al cargar la página; mientras carga, la señal pasa sin
//   procesar.
//
// Todo el procesamiento es local, en el navegador. Sin servidores.

import {
  loadRnnoiseModule,
  RnnoiseDenoiser,
  resampleLinear,
  rnnoiseSupported,
  RNNOISE_FRAME,
  RNNOISE_SAMPLE_RATE,
} from './rnnoise.js';

// Tamaño de buffer del ScriptProcessor: 4096 muestras (~93 ms a
// 44 100 Hz). Suficiente para que el hilo principal procese cada bloque
// sin cortes en un iPhone.
const PROCESSOR_BUFFER = 4096;

/** Cola FIFO sencilla de muestras (Float32), con copia en cada operación. */
class Fifo {
  constructor() {
    this.buf = new Float32Array(16384);
    this.len = 0;
  }
  push(samples) {
    if (this.len + samples.length > this.buf.length) {
      const next = new Float32Array(Math.max(this.buf.length * 2, this.len + samples.length));
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    this.buf.set(samples, this.len);
    this.len += samples.length;
  }
  take(n) {
    const out = this.buf.slice(0, n);
    this.buf.copyWithin(0, n, this.len);
    this.len -= n;
    return out;
  }
  clear() { this.len = 0; }
}

function peakRms(samples) {
  let peak = 0, sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sum += v * v;
  }
  return { peak, rms: Math.sqrt(sum / Math.max(1, samples.length)) };
}

/**
 * Sesión de micrófono en directo.
 *
 * hooks: { onMeters({ inPeak, inRms, outPeak, outRms, vad }), onStatus(msg) }
 * - onMeters se llama en cada bloque del ScriptProcessor (~cada 90 ms).
 * - vad es la probabilidad de voz de RNNoise (0..1) o null cuando RNNoise
 *   está apagado o aún no está listo.
 */
export class LiveMic {
  constructor(ctx, hooks = {}) {
    this.ctx = ctx;
    this.hooks = hooks;
    this.stream = null;
    this.source = null;
    this.processor = null;
    this.monitorGain = null;
    this.denoiser = null;
    this.moduleLoading = null;
    this.rnnoiseEnabled = true;
    this.monitorOn = false;
    this.running = false;
    this.recording = false;
    this.recPaused = false;
    this.takeChunks = [];
    this.inFifo = new Fifo();
    this.outFifo = new Fifo();
  }

  /** ¿Puede este navegador usar RNNoise en directo? (necesita WebAssembly) */
  static supported() { return rnnoiseSupported(); }

  /**
   * Abre el micrófono y arranca el procesado en directo. Si la sesión ya
   * está en marcha, solo actualiza el interruptor de RNNoise.
   */
  async start({ deviceId = null, rnnoise = true } = {}) {
    if (this.running) {
      this.setRnnoiseEnabled(rnnoise);
      return;
    }
    this.rnnoiseEnabled = rnnoise;
    // Sin cancelación de eco, supresión de ruido ni ganancia automática
    // del navegador: RNNoise debe recibir la señal tal cual sale del
    // micrófono, sin un segundo procesado por debajo.
    const audio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(PROCESSOR_BUFFER, 1, 1);
    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = this.monitorOn ? 1 : 0;
    this.processor.onaudioprocess = (e) => this.handleAudio(e);
    this.source.connect(this.processor);
    // El procesador tiene que estar conectado al destino para que
    // `onaudioprocess` se dispare; con el monitor apagado la ganancia
    // es 0 y no suena nada, pero el procesado sigue corriendo.
    this.processor.connect(this.monitorGain);
    this.monitorGain.connect(this.ctx.destination);
    this.running = true;
    if (rnnoise) {
      this.ensureDenoiser();
    } else {
      this.hooks.onStatus?.('RNNoise en directo desactivado: la señal pasa sin procesar.');
    }
  }

  /** Carga el módulo WASM (una sola vez) y crea el denoiser de la sesión. */
  async ensureDenoiser() {
    if (this.denoiser || this.moduleLoading) return;
    if (!rnnoiseSupported()) {
      this.hooks.onStatus?.('Este navegador no soporta WebAssembly: RNNoise en directo no disponible; la señal pasa sin procesar.');
      return;
    }
    this.hooks.onStatus?.('Cargando RNNoise…');
    try {
      this.moduleLoading = loadRnnoiseModule();
      const mod = await this.moduleLoading;
      if (!this.running) return; // la sesión se paró mientras cargaba
      this.denoiser = new RnnoiseDenoiser(mod);
      this.hooks.onStatus?.('RNNoise en directo activo.');
    } catch (e) {
      this.hooks.onStatus?.(`No se pudo cargar RNNoise (${e.message}); la señal pasa sin procesar.`);
    } finally {
      this.moduleLoading = null;
    }
  }

  /** Enciende o apaga RNNoise en mitad de la sesión (sin cortar el audio). */
  setRnnoiseEnabled(enabled) {
    this.rnnoiseEnabled = enabled;
    // Vaciar los FIFO evita que al conmutar suene audio retenido.
    this.inFifo.clear();
    this.outFifo.clear();
    if (enabled) {
      if (this.running) this.ensureDenoiser();
    } else {
      this.hooks.onStatus?.('RNNoise en directo desactivado: la señal pasa sin procesar.');
    }
  }

  /** Escucha de control (monitor): true suena la señal procesada. */
  setMonitor(enabled) {
    this.monitorOn = enabled;
    if (this.monitorGain) this.monitorGain.gain.value = enabled ? 1 : 0;
  }

  /** Empieza a guardar la señal procesada como toma. */
  startTake() {
    this.takeChunks = [];
    this.recording = true;
    this.recPaused = false;
  }

  /** Pausa o reanuda la toma sin cortar la sesión de escucha. */
  pauseTake(paused) { this.recPaused = paused; }

  /**
   * Termina la toma y devuelve un AudioBuffer mono con la señal
   * procesada, a la frecuencia del AudioContext. null si quedó vacía.
   */
  stopTake() {
    this.recording = false;
    this.recPaused = false;
    const total = this.takeChunks.reduce((a, c) => a + c.length, 0);
    if (!total) return null;
    const data = new Float32Array(total);
    let offset = 0;
    for (const chunk of this.takeChunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    this.takeChunks = [];
    const buffer = this.ctx.createBuffer(1, total, this.ctx.sampleRate);
    buffer.getChannelData(0).set(data);
    return buffer;
  }

  /** Para la sesión: libera el micrófono y destruye el denoiser. */
  stop() {
    this.running = false;
    this.recording = false;
    this.recPaused = false;
    this.takeChunks = [];
    if (this.processor) {
      this.processor.onaudioprocess = null;
      try { this.processor.disconnect(); } catch { /* ya desconectado */ }
      this.processor = null;
    }
    if (this.source) {
      try { this.source.disconnect(); } catch { /* ya desconectado */ }
      this.source = null;
    }
    if (this.monitorGain) {
      try { this.monitorGain.disconnect(); } catch { /* ya desconectado */ }
      this.monitorGain = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.denoiser) {
      this.denoiser.destroy();
      this.denoiser = null;
    }
    this.inFifo.clear();
    this.outFifo.clear();
  }

  handleAudio(e) {
    const input = e.inputBuffer.getChannelData(0);
    const output = e.outputBuffer.getChannelData(0);
    const ctxRate = this.ctx.sampleRate;

    // Entrada a 48 kHz y acumulación hasta tener tramas completas.
    const in48 = resampleLinear(input, ctxRate, RNNOISE_SAMPLE_RATE);
    this.inFifo.push(in48);
    let vad = null;
    while (this.inFifo.len >= RNNOISE_FRAME) {
      const frame = this.inFifo.take(RNNOISE_FRAME);
      if (this.rnnoiseEnabled && this.denoiser) {
        const res = this.denoiser.processFrame(frame);
        if (vad === null || res.vad > vad) vad = res.vad;
        this.outFifo.push(res.out);
      } else {
        this.outFifo.push(frame);
      }
    }

    // Salida: sacar del FIFO lo necesario para este bloque, remuestreado
    // a la frecuencia del contexto; ceros si aún no hay muestras.
    const need48 = Math.round(output.length * RNNOISE_SAMPLE_RATE / ctxRate);
    const avail = Math.min(need48, this.outFifo.len);
    if (avail > 0) {
      const chunk48 = this.outFifo.take(avail);
      const chunkOut = resampleLinear(chunk48, RNNOISE_SAMPLE_RATE, ctxRate);
      const n = Math.min(chunkOut.length, output.length);
      output.set(chunkOut.subarray(0, n));
      if (n < output.length) output.fill(0, n);
    } else {
      output.fill(0);
    }

    // La toma guarda la señal procesada (la misma que sale por el monitor).
    if (this.recording && !this.recPaused) {
      this.takeChunks.push(Float32Array.from(output));
    }

    const inStats = peakRms(input);
    const outStats = peakRms(output);
    this.hooks.onMeters?.({
      inPeak: inStats.peak,
      inRms: inStats.rms,
      outPeak: outStats.peak,
      outRms: outStats.rms,
      vad,
    });
  }
}
