// Microphone calibration: stored per browser.
export interface Calib { threshold: number; gain: number; deviceId?: string; cloud?: boolean; at: number }
const KEY = 'pc_mic_calib_v1';

export function loadCalib(): Calib | null {
  try { const c = JSON.parse(localStorage.getItem(KEY) || 'null');
    // older saves have no gain: treat them as missing so the player recalibrates once
    return c && typeof c.threshold === 'number' && typeof c.gain === 'number' ? c : null; } catch { return null; }
}
export function saveCalib(c: Omit<Calib, 'at'>) { localStorage.setItem(KEY, JSON.stringify({ ...c, at: Date.now() })); }

/** Speech threshold between the measured room noise and the player's voice peak. */
export function thresholdFrom(noise: number, voicePeak: number) {
  const t = voicePeak > noise * 2 ? noise + (voicePeak - noise) * 0.22 : noise * 2.5;
  return clampThreshold(Math.max(t, noise * 1.8));
}
/**
 * Software boost for quiet microphones: bring the player's voice peak (RMS) up to a level the
 * recognizers handle well. Only trusted when the voice clearly stood out from the room noise.
 */
export function gainFrom(noise: number, voicePeak: number) {
  if (!(voicePeak > Math.max(noise * 3, 0.0015))) return 1;
  return Math.min(30, Math.max(1, 0.12 / voicePeak));
}
export const clampThreshold = (t: number) => Math.min(0.2, Math.max(0.002, t));

export function rmsOf(an: AnalyserNode, buf: Float32Array) {
  an.getFloatTimeDomainData(buf as Float32Array<ArrayBuffer>);
  let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
}
/** 0..1 meter position on a log scale (-60 dB .. 0 dB). */
export const meterPos = (rms: number) => Math.min(1, Math.max(0, (20 * Math.log10(Math.max(rms, 1e-6)) + 60) / 60));
