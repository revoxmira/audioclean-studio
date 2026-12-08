// presets.js — Presets profesionales de la cadena de procesamiento.
// Los valores se guardan y se aplican como ajustes de la cadena DSP real.

export const DEFAULT_SETTINGS = {
  hpf: 80, lpf: 18000,
  eq1Freq: 120, eq1Gain: 0, eq1Q: 1,
  eq2Freq: 1000, eq2Gain: 0, eq2Q: 1,
  eq3Freq: 6000, eq3Gain: 0, eq3Q: 1,
  deesserFreq: 6500, deesserAmount: 0, deesserThreshold: -20,
  compThreshold: -24, compRatio: 3, compAttack: 0.01, compRelease: 0.2, compKnee: 12, makeup: 0,
  limiterCeiling: -1, limiterThreshold: -3,
  gateThreshold: -60, gateRange: 40, gateAttack: 0.005, gateRelease: 0.2,
  noiseIntensity: 0.5, dereverbIntensity: 0.5, rnnoiseMix: 1,
  targetLufs: -16,
};

export const BUILTIN_PRESETS = {
  'Locución profesional': {
    hpf: 90, lpf: 16000, eq1Freq: 120, eq1Gain: -2, eq1Q: 1,
    eq2Freq: 2500, eq2Gain: 2, eq2Q: 1, eq3Freq: 8000, eq3Gain: 2, eq3Q: 1,
    deesserFreq: 6500, deesserAmount: 0.5, deesserThreshold: -22,
    compThreshold: -20, compRatio: 3.5, compAttack: 0.008, compRelease: 0.18, compKnee: 10, makeup: 4,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -55, gateRange: 40, gateAttack: 0.005, gateRelease: 0.2,
    noiseIntensity: 0.6, dereverbIntensity: 0.4, targetLufs: -16,
  },
  'Podcast': {
    hpf: 80, lpf: 15000, eq1Freq: 150, eq1Gain: -1, eq1Q: 1,
    eq2Freq: 3000, eq2Gain: 2, eq2Q: 1, eq3Freq: 7000, eq3Gain: 1, eq3Q: 1,
    deesserFreq: 6000, deesserAmount: 0.4, deesserThreshold: -22,
    compThreshold: -22, compRatio: 3, compAttack: 0.01, compRelease: 0.22, compKnee: 12, makeup: 3,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -58, gateRange: 35, gateAttack: 0.005, gateRelease: 0.25,
    noiseIntensity: 0.55, dereverbIntensity: 0.35, targetLufs: -16,
  },
  'Entrevista': {
    hpf: 100, lpf: 14000, eq1Freq: 200, eq1Gain: -2, eq1Q: 1,
    eq2Freq: 2000, eq2Gain: 1, eq2Q: 1, eq3Freq: 6000, eq3Gain: 1, eq3Q: 1,
    deesserFreq: 7000, deesserAmount: 0.4, deesserThreshold: -24,
    compThreshold: -24, compRatio: 2.5, compAttack: 0.012, compRelease: 0.25, compKnee: 15, makeup: 3,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -55, gateRange: 30, gateAttack: 0.005, gateRelease: 0.2,
    noiseIntensity: 0.6, dereverbIntensity: 0.5, targetLufs: -16,
  },
  'Voz en exteriores': {
    hpf: 120, lpf: 12000, eq1Freq: 180, eq1Gain: -3, eq1Q: 1,
    eq2Freq: 2500, eq2Gain: 2, eq2Q: 1, eq3Freq: 6000, eq3Gain: 0, eq3Q: 1,
    deesserFreq: 6500, deesserAmount: 0.5, deesserThreshold: -24,
    compThreshold: -20, compRatio: 4, compAttack: 0.008, compRelease: 0.2, compKnee: 10, makeup: 5,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -50, gateRange: 45, gateAttack: 0.005, gateRelease: 0.15,
    noiseIntensity: 0.8, dereverbIntensity: 0.3, targetLufs: -16,
  },
  'Grabaciones domésticas': {
    hpf: 100, lpf: 14000, eq1Freq: 150, eq1Gain: -2, eq1Q: 1,
    eq2Freq: 2500, eq2Gain: 2, eq2Q: 1, eq3Freq: 7000, eq3Gain: 1, eq3Q: 1,
    deesserFreq: 6500, deesserAmount: 0.4, deesserThreshold: -22,
    compThreshold: -22, compRatio: 3, compAttack: 0.01, compRelease: 0.2, compKnee: 12, makeup: 4,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -52, gateRange: 40, gateAttack: 0.005, gateRelease: 0.2,
    noiseIntensity: 0.7, dereverbIntensity: 0.6, targetLufs: -16,
  },
  'Voz telefónica': {
    hpf: 300, lpf: 3400, eq1Freq: 400, eq1Gain: 1, eq1Q: 1,
    eq2Freq: 1500, eq2Gain: 2, eq2Q: 1, eq3Freq: 3000, eq3Gain: 1, eq3Q: 1,
    deesserFreq: 6000, deesserAmount: 0.3, deesserThreshold: -24,
    compThreshold: -18, compRatio: 4, compAttack: 0.005, compRelease: 0.15, compKnee: 8, makeup: 5,
    limiterCeiling: -1, limiterThreshold: -3,
    gateThreshold: -55, gateRange: 40, gateAttack: 0.005, gateRelease: 0.2,
    noiseIntensity: 0.5, dereverbIntensity: 0.3, targetLufs: -19,
  },
};

const STORAGE_KEY = 'audioclean.presets.v1';

export function loadCustomPresets() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

export function saveCustomPreset(name, settings) {
  const all = loadCustomPresets();
  all[name] = { ...settings };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function deleteCustomPreset(name) {
  const all = loadCustomPresets();
  delete all[name];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function renameCustomPreset(oldName, newName) {
  const all = loadCustomPresets();
  if (!all[oldName] || all[newName]) return false;
  all[newName] = all[oldName];
  delete all[oldName];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  return true;
}

export function allPresets() {
  return { ...BUILTIN_PRESETS, ...loadCustomPresets() };
}
