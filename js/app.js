// app.js — Interfaz y lógica principal de AudioClean Studio.
// Todo el procesamiento es local. La única carga externa opcional es
// lamejs (CDN) para exportar a MP3.

import { processNoiseReduction, processDereverb } from './noise.js';
import { processRnnoise, mixToMono, rnnoiseSupported } from './rnnoise.js';
import { LiveMic } from './live-mic.js';
import { analyseBuffer, integratedLufs, momentaryLufs, shortTermLufs, LOUDNESS_TARGETS, db } from './analysis.js';
import { buildChain, initGateWorklet, renderProcessed, normaliseBuffer, cloneBuffer, gateWorkletAvailable } from './dsp.js';
import { DEFAULT_SETTINGS, BUILTIN_PRESETS, allPresets, loadCustomPresets, saveCustomPreset, deleteCustomPreset, renameCustomPreset } from './presets.js';
import { encodeWav, encodeMp3, downloadBlob } from './export.js';

const $ = (id) => document.getElementById(id);
const settings = { ...DEFAULT_SETTINGS };

let audioCtx = null;
let analyser = null;
let originalBuffer = null;   // audio importado o grabado, sin tocar
let workingBuffer = null;    // original + ruido/dereverb offline
let processedBuffer = null;  // workingBuffer + cadena DSP renderizada
let currentSource = null;
let chain = null;
let playVersion = 'orig';
let playStartCtxTime = 0;
let playOffset = 0;
let playing = false;
let noiseCancel = { cancelled: false };
let dereverbCancel = { cancelled: false };
let rnnoiseCancel = { cancelled: false };
let renderToken = 0;
let liveMic = null;       // sesión de micrófono en directo (RNNoise live)
let liveTake = null;      // AudioBuffer con la toma procesada, pendiente de usar
let liveRecPaused = false;
let rafId = null;

function fmtTime(s) {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function fmtDb(v) { return isFinite(v) ? `${v.toFixed(1)} dB` : '−∞ dB'; }
function fmtLufs(v) { return isFinite(v) ? `${v.toFixed(1)} LUFS` : '−∞ LUFS'; }

function ensureCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function setStatus(el, msg) { if (el) el.textContent = msg; }

// ---------- Formas de onda ----------
function drawWaveform(canvas, buffer, color) {
  const ctx2d = canvas.getContext('2d');
  const w = canvas.width = canvas.clientWidth * devicePixelRatio;
  const h = canvas.height = canvas.clientHeight * devicePixelRatio;
  ctx2d.clearRect(0, 0, w, h);
  ctx2d.fillStyle = '#0b0e12';
  ctx2d.fillRect(0, 0, w, h);
  if (!buffer) {
    ctx2d.fillStyle = '#5a6673';
    ctx2d.font = `${13 * devicePixelRatio}px system-ui`;
    ctx2d.fillText('Sin audio. Importa un archivo o graba con el micrófono.', 12 * devicePixelRatio, h / 2);
    return;
  }
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / w));
  ctx2d.fillStyle = color;
  const mid = h / 2;
  for (let x = 0; x < w; x++) {
    let min = 1, max = -1;
    const start = x * step;
    for (let i = start; i < start + step && i < ch.length; i += 4) {
      if (ch[i] < min) min = ch[i];
      if (ch[i] > max) max = ch[i];
    }
    const y1 = mid - max * mid * 0.95;
    const y2 = mid - min * mid * 0.95;
    ctx2d.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
}

function drawWaveforms() {
  drawWaveform($('waveOrig'), originalBuffer, '#38bdf8');
  drawWaveform($('waveProc'), processedBuffer, '#2dd4bf');
}

// ---------- Analizador y medidores ----------
function drawAnalyser() {
  const canvas = $('analyserCanvas');
  const ctx2d = canvas.getContext('2d');
  const w = canvas.width = canvas.clientWidth * devicePixelRatio;
  const h = canvas.height = canvas.clientHeight * devicePixelRatio;
  ctx2d.fillStyle = '#0b0e12';
  ctx2d.fillRect(0, 0, w, h);
  if (!analyser) return;
  const freq = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(freq);
  const barW = w / 96;
  for (let i = 0; i < 96; i++) {
    const v = freq[Math.floor(i * freq.length / 96)] / 255;
    const bh = v * h;
    ctx2d.fillStyle = i < 64 ? '#2563eb' : '#2dd4bf';
    ctx2d.fillRect(i * barW, h - bh, barW - 1, bh);
  }
  // Medidores de nivel (dominio temporal).
  const time = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(time);
  let peak = 0, sum = 0;
  for (let i = 0; i < time.length; i++) {
    const v = (time[i] - 128) / 128;
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  const rms = Math.sqrt(sum / time.length);
  $('meterPeak').style.width = `${Math.min(100, peak * 100)}%`;
  $('meterRms').style.width = `${Math.min(100, rms * 100 * 1.4)}%`;
  $('meterPeakVal').textContent = fmtDb(db(peak));
  $('meterRmsVal').textContent = fmtDb(db(rms));
  const clip = peak >= 0.99;
  $('clipLed').classList.toggle('on', clip);
  if (chain && chain.nodes && chain.nodes.comp) {
    const gr = Math.max(0, -chain.nodes.comp.reduction);
    $('meterGr').style.width = `${Math.min(100, gr * 8)}%`;
    $('meterGrVal').textContent = `${gr.toFixed(1)} dB`;
  }
}

function loop() {
  drawAnalyser();
  if (playing && audioCtx) {
    const pos = playOffset + (audioCtx.currentTime - playStartCtxTime);
    const buf = playVersion === 'orig' ? originalBuffer : processedBuffer;
    if (buf) {
      $('timeDisplay').textContent = `${fmtTime(pos)} / ${fmtTime(buf.duration)}`;
      $('seekRange').value = Math.min(100, (pos / buf.duration) * 100);
      if ($('lufsLive')) {
        $('lufsLive').textContent = `Momentáneo: ${fmtLufs(momentaryLufs(buf, pos))} · Corto plazo: ${fmtLufs(shortTermLufs(buf, pos))}`;
      }
    }
  }
  rafId = requestAnimationFrame(loop);
}

// ---------- Reproducción ----------
function stopPlayback() {
  if (currentSource) { try { currentSource.stop(); } catch { /* ya parado */ } currentSource = null; }
  playing = false;
  $('btnPlayOrig').textContent = '▶ Reproducir original';
  $('btnPlayProc').textContent = '▶ Reproducir procesado';
}

async function playBuffer(buffer, version, offset = 0) {
  if (!buffer) { alert('Primero importa o graba un audio.'); return; }
  const ctx = ensureCtx();
  stopPlayback();
  if (version === 'orig') {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(analyser);
    src.start(0, offset);
    currentSource = src;
  } else {
    await initGateWorklet(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    chain = buildChain(ctx, src, settings, { withGate: true });
    chain.output.connect(analyser);
    if (!gateWorkletAvailable) setStatus($('gateNote'), 'Puerta de ruido en tiempo real no disponible en este navegador; se aplica en el render offline.');
    src.start(0, offset);
    currentSource = src;
  }
  playVersion = version;
  playOffset = offset;
  playStartCtxTime = ctx.currentTime;
  playing = true;
  currentSource.onended = () => { if (playing) stopPlayback(); };
  $(version === 'orig' ? 'btnPlayOrig' : 'btnPlayProc').textContent = '⏸ Pausar';
  updateAbLabel();
}

function currentPosition() {
  if (!playing || !audioCtx) return playOffset;
  return playOffset + (audioCtx.currentTime - playStartCtxTime);
}

function updateAbLabel() {
  $('abLabel').textContent = playVersion === 'orig' ? 'Escuchando: ORIGINAL' : 'Escuchando: PROCESADO';
}

// ---------- Carga de audio ----------
function showFileInfo(buffer, file) {
  const stats = analyseBuffer(buffer);
  $('fileInfo').innerHTML = `
    <div><strong>Nombre:</strong> ${file.name}</div>
    <div><strong>Duración:</strong> ${fmtTime(stats.duration)} (${stats.duration.toFixed(2)} s)</div>
    <div><strong>Frecuencia de muestreo:</strong> ${stats.sampleRate} Hz</div>
    <div><strong>Canales:</strong> ${stats.channels}</div>
    <div><strong>Tamaño:</strong> ${(file.size / 1024).toFixed(0)} KB</div>
    <div><strong>Pico máximo:</strong> ${fmtDb(stats.peakDb)}</div>
    <div><strong>RMS:</strong> ${fmtDb(stats.rmsDb)}</div>
    <div><strong>LUFS integrado (aprox.):</strong> ${fmtLufs(stats.lufs)}</div>
    <div><strong>True Peak (est.):</strong> ${fmtDb(stats.truePeakDb)}</div>
    <div><strong>Muestras recortadas:</strong> ${stats.clipped}</div>`;
  $('loudnessResults').innerHTML = `
    <div>Pico: ${fmtDb(stats.peakDb)} · RMS: ${fmtDb(stats.rmsDb)}</div>
    <div>LUFS integrado (aprox.): ${fmtLufs(stats.lufs)} · True Peak (est.): ${fmtDb(stats.truePeakDb)}</div>
    <div>Ruido de fondo (primeros 0,5 s): ${fmtDb(stats.noiseFloorDb)} · Rango dinámico: ${stats.dynamicRangeDb.toFixed(1)} dB</div>
    <div>Muestras recortadas: ${stats.clipped}</div>`;
}

async function loadAudioFile(file) {
  if (!file) return;
  const ctx = ensureCtx();
  setStatus($('fileInfo'), 'Decodificando…');
  try {
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    await loadDecodedBuffer(decoded, file.name, file.size);
    setStatus($('renderStatus'), 'Audio cargado y procesado con los ajustes actuales.');
  } catch (e) {
    setStatus($('fileInfo'), `No se pudo decodificar el archivo: ${e.message}. Prueba con WAV, MP3, M4A o FLAC.`);
  }
}

// Carga un AudioBuffer ya decodificado en el editor (lo usan tanto la
// importación de archivos como la toma de micrófono en directo).
async function loadDecodedBuffer(buffer, name, size) {
  originalBuffer = buffer;
  workingBuffer = cloneBuffer(ensureCtx(), buffer);
  processedBuffer = null;
  playOffset = 0; stopPlayback();
  showFileInfo(buffer, { name, size });
  await renderFinal();
  drawWaveforms();
}

// Render final (cadena DSP offline) con antirrebote.
async function renderFinal() {
  if (!workingBuffer) return;
  const token = ++renderToken;
  setStatus($('renderStatus'), 'Renderizando procesado…');
  try {
    const rendered = await renderProcessed(workingBuffer, settings);
    if (token !== renderToken) return; // un render más reciente lo sustituye
    processedBuffer = rendered;
    drawWaveforms();
    setStatus($('renderStatus'), 'Procesado actualizado.');
  } catch (e) {
    setStatus($('renderStatus'), `Error al renderizar: ${e.message}`);
  }
}
let renderTimer = null;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderFinal, 400);
}

// ---------- Sliders ----------
function bindSliders() {
  document.querySelectorAll('input[type="range"][data-setting]').forEach((input) => {
    const key = input.dataset.setting;
    const show = () => {
      const span = document.querySelector(`[data-value-for="${key}"]`);
      if (span) span.textContent = formatSettingValue(key, parseFloat(input.value));
    };
    input.addEventListener('input', () => {
      settings[key] = parseFloat(input.value);
      show();
      if (chain) chain.update(settings);
      if (['hpf','lpf','eq1Freq','eq1Gain','eq1Q','eq2Freq','eq2Gain','eq2Q','eq3Freq','eq3Gain','eq3Q','deesserFreq','deesserAmount','compThreshold','compRatio','compAttack','compRelease','compKnee','makeup','limiterCeiling','limiterThreshold','gateThreshold','gateRange','gateAttack','gateRelease'].includes(key)) scheduleRender();
    });
    show();
  });
}

function formatSettingValue(key, v) {
  if (['hpf','lpf','eq1Freq','eq2Freq','eq3Freq','deesserFreq'].includes(key)) return `${v >= 1000 ? (v / 1000).toFixed(1) + ' kHz' : Math.round(v) + ' Hz'}`;
  if (['eq1Gain','eq2Gain','eq3Gain','makeup'].includes(key)) return `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  if (['compThreshold','deesserThreshold','gateThreshold','limiterThreshold','limiterCeiling'].includes(key)) return `${v.toFixed(0)} dB`;
  if (key === 'compRatio') return `${v.toFixed(1)}:1`;
  if (['compAttack','compRelease','gateAttack','gateRelease'].includes(key)) return `${Math.round(v * 1000)} ms`;
  if (key === 'compKnee') return `${v.toFixed(0)} dB`;
  if (key === 'gateRange') return `${v.toFixed(0)} dB`;
  if (['noiseIntensity','dereverbIntensity','deesserAmount','rnnoiseMix'].includes(key)) return `${Math.round(v * 100)} %`;
  if (['eq1Q','eq2Q','eq3Q'].includes(key)) return v.toFixed(1);
  return String(v);
}

function applySettingsToUI() {
  document.querySelectorAll('input[type="range"][data-setting]').forEach((input) => {
    const key = input.dataset.setting;
    if (settings[key] !== undefined) {
      input.value = settings[key];
      const span = document.querySelector(`[data-value-for="${key}"]`);
      if (span) span.textContent = formatSettingValue(key, settings[key]);
    }
  });
  if (chain) chain.update(settings);
  scheduleRender();
}

// ---------- Auto Voice Restore ----------
function analyseAuto() {
  if (!originalBuffer) { alert('Primero importa o graba un audio.'); return; }
  const s = analyseBuffer(originalBuffer);
  const issues = [];
  const suggested = { ...settings };
  if (s.noiseFloorDb > -50) {
    issues.push(`Ruido de fondo alto (${fmtDb(s.noiseFloorDb)} en los primeros 0,5 s). Se sugiere reducción de ruido: RNNoise (neuronal) o espectral.`);
    suggested.noiseIntensity = 0.7;
  } else {
    issues.push(`Ruido de fondo aceptable (${fmtDb(s.noiseFloorDb)}).`);
  }
  if (s.lowRatio > 0.35) {
    issues.push(`Exceso de graves (energía grave alta). Se sugiere subir el filtro pasa-altos.`);
    suggested.hpf = Math.max(settings.hpf, 120);
    suggested.eq1Gain = Math.min(settings.eq1Gain, -2);
  }
  if (s.sibRatio > 0.12) {
    issues.push(`Sibilancias marcadas. Se sugiere activar el de-esser.`);
    suggested.deesserAmount = 0.6;
  }
  if (s.clipped > 0) {
    issues.push(`Hay ${s.clipped} muestras recortadas (clipping). Se sugiere bajar el techo del limitador.`);
    suggested.limiterCeiling = -1.5;
  }
  if (s.dynamicRangeDb > 24) {
    issues.push(`Rango dinámico amplio (${s.dynamicRangeDb.toFixed(1)} dB). Se sugiere compresión suave.`);
    suggested.compThreshold = -22; suggested.compRatio = 3;
  } else if (s.dynamicRangeDb < 8) {
    issues.push(`Rango dinámico estrecho (${s.dynamicRangeDb.toFixed(1)} dB). La grabación ya está muy comprimida.`);
  }
  if (s.lufs < -24) {
    issues.push(`Sonoridad baja (${fmtLufs(s.lufs)}). Se sugiere normalizar al objetivo.`);
    suggested.targetLufs = -16;
  }
  if (!issues.length) issues.push('No se detectaron problemas importantes.');
  $('autoReport').innerHTML = `<ul>${issues.map(i => `<li>${i}</li>`).join('')}</ul>
    <p><strong>LUFS integrado (aprox.):</strong> ${fmtLufs(s.lufs)} · <strong>Pico:</strong> ${fmtDb(s.peakDb)} · <strong>True Peak (est.):</strong> ${fmtDb(s.truePeakDb)}</p>`;
  $('btnApplyAuto').disabled = false;
  $('btnApplyAuto').onclick = () => {
    Object.assign(settings, suggested);
    settings.targetLufs = suggested.targetLufs;
    applySettingsToUI();
    $('targetProfile').value = 'locucion';
    setStatus($('autoReport'), 'Ajustes sugeridos aplicados. Puedes modificarlos manualmente.');
  };
}

// ---------- Ruido y dereverb offline ----------
async function runOfflineStep(kind) {
  if (!workingBuffer) { alert('Primero importa o graba un audio.'); return; }
  const isNoise = kind === 'noise';
  const intensity = isNoise ? settings.noiseIntensity : settings.dereverbIntensity;
  const cancel = isNoise ? noiseCancel : dereverbCancel;
  cancel.cancelled = false;
  const progressEl = $(isNoise ? 'noiseProgress' : 'dereverbProgress');
  const statusEl = $(isNoise ? 'noiseStatus' : 'dereverbStatus');
  const cancelBtn = $(isNoise ? 'noiseCancel' : 'dereverbCancel');
  cancelBtn.disabled = false;
  setStatus(statusEl, isNoise ? 'Reduciendo ruido…' : 'Reduciendo reverberación…');
  try {
    const ctx = ensureCtx();
    const out = cloneBuffer(ctx, workingBuffer);
    for (let c = 0; c < out.numberOfChannels; c++) {
      const samples = out.getChannelData(c);
      const processed = isNoise
        ? await processNoiseReduction(samples, out.sampleRate, intensity, (p) => { progressEl.value = p * 100; }, cancel)
        : await processDereverb(samples, out.sampleRate, intensity, (p) => { progressEl.value = p * 100; }, cancel);
      out.getChannelData(c).set(processed);
    }
    workingBuffer = out;
    await renderFinal();
    setStatus(statusEl, isNoise ? 'Ruido reducido. Puedes deshacerlo con «Restablecer».' : 'Reverberación reducida (método experimental). Puedes deshacerlo con «Restablecer».');
  } catch (e) {
    setStatus(statusEl, e.message === 'cancelled' ? 'Operación cancelada.' : `Error: ${e.message}`);
  } finally {
    cancelBtn.disabled = true;
    progressEl.value = 0;
  }
}

// ---------- RNNoise offline (neuronal, mono a 48 kHz) ----------
async function runRnnoise() {
  if (!workingBuffer) { alert('Primero importa o graba un audio.'); return; }
  if (!rnnoiseSupported()) { setStatus($('rnnoiseStatus'), 'Este navegador no soporta WebAssembly, necesario para RNNoise.'); return; }
  rnnoiseCancel.cancelled = false;
  const progressEl = $('rnnoiseProgress');
  const statusEl = $('rnnoiseStatus');
  const cancelBtn = $('rnnoiseCancel');
  cancelBtn.disabled = false;
  setStatus(statusEl, 'Cargando RNNoise…');
  try {
    const ctx = ensureCtx();
    // RNNoise trabaja en mono: se mezclan los canales, se procesa y el
    // resultado se duplica en todos los canales.
    const channels = [];
    for (let c = 0; c < workingBuffer.numberOfChannels; c++) channels.push(workingBuffer.getChannelData(c));
    const mono = mixToMono(channels);
    const processed = await processRnnoise(mono, workingBuffer.sampleRate, {
      mix: settings.rnnoiseMix,
      onProgress: (p) => { progressEl.value = p * 100; },
      cancel: rnnoiseCancel,
    });
    setStatus(statusEl, 'Aplicando resultado…');
    const out = cloneBuffer(ctx, workingBuffer);
    for (let c = 0; c < out.numberOfChannels; c++) out.getChannelData(c).set(processed);
    workingBuffer = out;
    await renderFinal();
    setStatus(statusEl, 'Ruido reducido con RNNoise (neuronal, mono a 48 kHz). Puedes deshacerlo con «Restablecer».');
  } catch (e) {
    setStatus(statusEl, e.message === 'cancelled' ? 'Operación cancelada.' : `Error: ${e.message}`);
  } finally {
    cancelBtn.disabled = true;
    progressEl.value = 0;
  }
}

// ---------- Grabación en directo con RNNoise ----------
async function listMics() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const mics = devices.filter(d => d.kind === 'audioinput');
    $('micSelect').innerHTML = mics.map((d, i) => `<option value="${d.deviceId}">${d.label || 'Micrófono ' + (i + 1)}</option>`).join('') || '<option value="">Micrófono predeterminado</option>';
  } catch { /* sin permiso aún */ }
}

async function ensureLiveMic() {
  if (liveMic) return liveMic;
  const ctx = ensureCtx();
  liveMic = new LiveMic(ctx, {
    onMeters: (m) => {
      $('liveMeterIn').style.width = `${Math.min(100, m.inPeak * 100)}%`;
      $('liveMeterOut').style.width = `${Math.min(100, m.outPeak * 100)}%`;
      $('liveMeterInVal').textContent = fmtDb(db(m.inPeak));
      $('liveMeterOutVal').textContent = fmtDb(db(m.outPeak));
      const vadLed = $('liveVadLed');
      if (m.vad === null || m.vad === undefined) {
        vadLed.classList.remove('on');
        $('liveVadText').textContent = 'RNNoise inactivo';
      } else {
        const voice = m.vad > 0.5;
        vadLed.classList.toggle('on', voice);
        $('liveVadText').textContent = voice ? 'Voz detectada' : 'Sin voz';
      }
    },
    onStatus: (msg) => setStatus($('recStatus'), msg),
  });
  return liveMic;
}

// Si no se está grabando ni monitorizando, libera el micrófono.
function maybeStopLiveSession() {
  if (liveMic && liveMic.running && !liveMic.recording && !$('monitorToggle').checked) {
    liveMic.stop();
    setStatus($('recStatus'), 'Micrófono liberado.');
  }
}

async function startRecording() {
  try {
    const mic = await ensureLiveMic();
    const rnnoiseOn = $('liveRnnoiseToggle').checked;
    await mic.start({ deviceId: $('micSelect').value || null, rnnoise: rnnoiseOn });
    liveTake = null;
    $('btnUseTake').style.display = 'none';
    mic.startTake();
    liveRecPaused = false;
    $('btnRecStart').disabled = true;
    $('btnRecPause').disabled = false;
    $('btnRecPause').textContent = 'Pausa';
    $('btnRecStop').disabled = false;
    setStatus($('recStatus'), rnnoiseOn ? 'Grabando con RNNoise en directo…' : 'Grabando (señal sin procesar)…');
    await listMics();
  } catch (e) {
    setStatus($('recStatus'), `No se pudo acceder al micrófono: ${e.message}`);
  }
}

function stopRecording() {
  if (!liveMic) return;
  liveTake = liveMic.stopTake();
  if (!$('monitorToggle').checked) liveMic.stop(); // libera el micro
  $('btnRecStart').disabled = false;
  $('btnRecPause').disabled = true;
  $('btnRecPause').textContent = 'Pausa';
  $('btnRecStop').disabled = true;
  liveRecPaused = false;
  if (liveTake && liveTake.duration > 0.1) {
    $('btnUseTake').style.display = '';
    setStatus($('recStatus'), `Toma guardada (${fmtTime(liveTake.duration)}). Pulsa «Usar esta toma» para cargarla en el editor.`);
  } else {
    liveTake = null;
    setStatus($('recStatus'), 'La toma quedó vacía; no se guardó nada.');
  }
}

async function useLiveTake() {
  if (!liveTake) return;
  const name = $('liveRnnoiseToggle').checked
    ? 'Toma de micrófono (RNNoise en directo)'
    : 'Toma de micrófono (sin procesar)';
  await loadDecodedBuffer(liveTake, name, liveTake.length * 4);
  liveTake = null;
  $('btnUseTake').style.display = 'none';
  setStatus($('recStatus'), 'Toma cargada en el editor. Ya puedes aplicar EQ, normalizar o exportarla.');
  setStatus($('renderStatus'), 'Audio cargado y procesado con los ajustes actuales.');
}

// ---------- Presets ----------
function refreshPresetSelect() {
  const all = allPresets();
  $('presetSelect').innerHTML = Object.keys(all).map(n => `<option value="${n}">${n}</option>`).join('');
}

function applyPreset(name) {
  const p = allPresets()[name];
  if (!p) return;
  Object.assign(settings, { ...DEFAULT_SETTINGS }, p);
  applySettingsToUI();
  setStatus($('renderStatus'), `Preset aplicado: ${name}`);
}

// ---------- Exportación ----------
async function doExport() {
  if (!processedBuffer) { alert('No hay audio procesado para exportar.'); return; }
  const format = $('exportFormat').value;
  const bits = parseInt($('exportBits').value, 10);
  const rate = parseInt($('exportRate').value, 10) || processedBuffer.sampleRate;
  const channels = parseInt($('exportChannels').value, 10);
  setStatus($('exportStatus'), 'Exportando…');
  try {
    if (format === 'wav') {
      const blob = encodeWav(processedBuffer, { bits, sampleRate: rate, channels });
      downloadBlob(blob, `audioclean-${bits}bit-${rate}hz.wav`);
      setStatus($('exportStatus'), 'WAV exportado.');
    } else {
      const bitrate = parseInt($('exportBitrate').value, 10) || 192;
      const blob = await encodeMp3(processedBuffer, { bitrate, sampleRate: rate });
      downloadBlob(blob, `audioclean-${bitrate}kbps.mp3`);
      setStatus($('exportStatus'), 'MP3 exportado.');
    }
  } catch (e) {
    setStatus($('exportStatus'), `No se pudo exportar a MP3: ${e.message}`);
  }
}

// ---------- Inicio ----------
function init() {
  bindSliders();
  applySettingsToUI();
  refreshPresetSelect();
  listMics();
  loop();

  // Importación
  $('btnImport').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => loadAudioFile(e.target.files[0]));
  const dz = $('dropZone');
  ['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
  dz.addEventListener('drop', (e) => loadAudioFile(e.dataTransfer.files[0]));

  // Transporte
  $('btnPlayOrig').addEventListener('click', () => {
    if (playing && playVersion === 'orig') { playOffset = currentPosition(); stopPlayback(); }
    else playBuffer(originalBuffer, 'orig', playing ? currentPosition() : playOffset);
  });
  $('btnPlayProc').addEventListener('click', async () => {
    if (playing && playVersion === 'proc') { playOffset = currentPosition(); stopPlayback(); }
    else {
      if (!processedBuffer) await renderFinal();
      playBuffer(processedBuffer, 'proc', playing ? currentPosition() : playOffset);
    }
  });
  $('btnStop').addEventListener('click', () => { playOffset = 0; stopPlayback(); $('timeDisplay').textContent = '0:00'; });
  $('abToggle').addEventListener('click', async () => {
    if (!originalBuffer) return;
    const pos = currentPosition();
    const next = playVersion === 'orig' ? 'proc' : 'orig';
    if (next === 'proc' && !processedBuffer) await renderFinal();
    if (playing) playBuffer(next === 'orig' ? originalBuffer : processedBuffer, next, pos);
    else { playVersion = next; updateAbLabel(); }
  });
  $('seekRange').addEventListener('input', (e) => {
    const buf = playVersion === 'orig' ? originalBuffer : processedBuffer;
    if (!buf) return;
    const pos = (parseFloat(e.target.value) / 100) * buf.duration;
    if (playing) playBuffer(buf, playVersion, pos);
    else playOffset = pos;
  });
  $('btnRender').addEventListener('click', renderFinal);
  $('btnReset').addEventListener('click', async () => {
    if (!originalBuffer) return;
    workingBuffer = cloneBuffer(ensureCtx(), originalBuffer);
    await renderFinal();
    setStatus($('renderStatus'), 'Procesamiento offline restablecido al original.');
  });

  // Auto
  $('btnAnalyse').addEventListener('click', analyseAuto);

  // Ruido / dereverb
  $('btnNoise').addEventListener('click', () => runOfflineStep('noise'));
  $('noiseCancel').addEventListener('click', () => { noiseCancel.cancelled = true; });
  $('btnRnnoise').addEventListener('click', runRnnoise);
  $('rnnoiseCancel').addEventListener('click', () => { rnnoiseCancel.cancelled = true; });
  $('btnDereverb').addEventListener('click', () => runOfflineStep('dereverb'));
  $('dereverbCancel').addEventListener('click', () => { dereverbCancel.cancelled = true; });

  // Sonoridad
  $('btnAnalyseLoudness').addEventListener('click', () => {
    if (!processedBuffer) { alert('Primero importa un audio.'); return; }
    const s = analyseBuffer(processedBuffer);
    $('loudnessResults').innerHTML = `
      <div>Pico: ${fmtDb(s.peakDb)} · RMS: ${fmtDb(s.rmsDb)}</div>
      <div>LUFS integrado (aprox.): ${fmtLufs(s.lufs)} · True Peak (est.): ${fmtDb(s.truePeakDb)}</div>
      <div>Ruido de fondo: ${fmtDb(s.noiseFloorDb)} · Rango dinámico: ${s.dynamicRangeDb.toFixed(1)} dB</div>
      <div>Muestras recortadas: ${s.clipped}</div>`;
  });
  $('targetProfile').addEventListener('change', (e) => {
    const t = LOUDNESS_TARGETS[e.target.value];
    if (t) settings.targetLufs = t.lufs;
  });
  $('btnNormalise').addEventListener('click', async () => {
    if (!processedBuffer) { alert('Primero importa un audio.'); return; }
    const mode = $('normMode').value;
    const ctx = ensureCtx();
    const copy = cloneBuffer(ctx, processedBuffer);
    const { appliedDb } = normaliseBuffer(copy, { mode, peakDb: -1, targetLufs: settings.targetLufs });
    processedBuffer = copy;
    drawWaveforms();
    setStatus($('renderStatus'), `Normalización aplicada (${mode === 'peak' ? 'pico a −1 dB' : 'sonoridad aprox. a ' + settings.targetLufs + ' LUFS'}): ${appliedDb.toFixed(1)} dB.`);
  });

  // Grabación en directo (la toma guarda la señal procesada)
  $('btnRecStart').addEventListener('click', startRecording);
  $('btnRecPause').addEventListener('click', () => {
    if (!liveMic || !liveMic.recording) return;
    liveRecPaused = !liveRecPaused;
    liveMic.pauseTake(liveRecPaused);
    $('btnRecPause').textContent = liveRecPaused ? 'Reanudar' : 'Pausa';
    setStatus($('recStatus'), liveRecPaused ? 'Grabación en pausa.' : 'Grabando…');
  });
  $('btnRecStop').addEventListener('click', stopRecording);
  $('btnUseTake').addEventListener('click', useLiveTake);
  $('liveRnnoiseToggle').addEventListener('change', (e) => {
    if (liveMic && liveMic.running) {
      liveMic.setRnnoiseEnabled(e.target.checked);
    } else {
      setStatus($('recStatus'), e.target.checked
        ? 'RNNoise en directo se activará al grabar o monitorizar.'
        : 'RNNoise en directo desactivado: la señal pasará sin procesar.');
    }
  });
  $('monitorToggle').addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
      if (on) {
        const mic = await ensureLiveMic();
        await mic.start({ deviceId: $('micSelect').value || null, rnnoise: $('liveRnnoiseToggle').checked });
        mic.setMonitor(true);
        setStatus($('recStatus'), 'Monitorización activa (escucha de control). Usa auriculares para evitar acoples.');
      } else {
        if (liveMic) liveMic.setMonitor(false);
        maybeStopLiveSession();
        if (!liveMic || !liveMic.running) setStatus($('recStatus'), 'Monitorización desactivada.');
      }
    } catch (err) {
      setStatus($('recStatus'), `No se pudo monitorizar: ${err.message}`);
      e.target.checked = false;
    }
  });
  // Sin WebAssembly no hay RNNoise en directo: el interruptor queda
  // desactivado y la grabación pasa sin procesar.
  if (!rnnoiseSupported()) {
    $('liveRnnoiseToggle').disabled = true;
    $('liveRnnoiseToggle').checked = false;
    $('liveRnnoiseState').textContent = 'Este navegador no soporta WebAssembly: RNNoise en directo no disponible.';
  }

  // Presets
  $('btnPresetApply').addEventListener('click', () => applyPreset($('presetSelect').value));
  $('presetSelect').addEventListener('change', (e) => applyPreset(e.target.value));
  $('btnPresetSave').addEventListener('click', () => {
    const name = $('presetName').value.trim();
    if (!name) { alert('Escribe un nombre para el preset.'); return; }
    saveCustomPreset(name, { ...settings });
    refreshPresetSelect();
    $('presetSelect').value = name;
    setStatus($('renderStatus'), `Preset guardado: ${name}`);
  });
  $('btnPresetDuplicate').addEventListener('click', () => {
    const name = $('presetSelect').value;
    const p = allPresets()[name];
    if (!p) return;
    const newName = `${name} (copia)`;
    saveCustomPreset(newName, { ...p });
    refreshPresetSelect();
    $('presetSelect').value = newName;
  });
  $('btnPresetRename').addEventListener('click', () => {
    const oldName = $('presetSelect').value;
    const newName = prompt('Nuevo nombre del preset:', oldName);
    if (!newName || newName === oldName) return;
    if (BUILTIN_PRESETS[oldName]) { alert('Los presets integrados no se pueden renombrar. Duplícalo primero.'); return; }
    if (renameCustomPreset(oldName, newName)) { refreshPresetSelect(); $('presetSelect').value = newName; }
  });
  $('btnPresetDelete').addEventListener('click', () => {
    const name = $('presetSelect').value;
    if (BUILTIN_PRESETS[name]) { alert('Los presets integrados no se pueden eliminar.'); return; }
    if (confirm(`¿Eliminar el preset «${name}»?`)) { deleteCustomPreset(name); refreshPresetSelect(); }
  });

  // Exportación
  $('btnExport').addEventListener('click', doExport);
  $('exportFormat').addEventListener('change', (e) => {
    $('mp3Options').style.display = e.target.value === 'mp3' ? 'block' : 'none';
    $('wavOptions').style.display = e.target.value === 'wav' ? 'block' : 'none';
  });

  window.addEventListener('resize', drawWaveforms);
}

document.addEventListener('DOMContentLoaded', init);
