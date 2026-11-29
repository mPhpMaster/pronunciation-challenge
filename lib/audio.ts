// Web Audio beat engine (lo-fi hip-hop loop with programmable BPM) + SFX.
// All timing uses the AudioContext clock so the word timer stays locked to the beat.

type Sfx = 'correct' | 'wrong' | 'timeout' | 'record' | 'tick' | 'go';

const CHORDS = [
  [57, 60, 64, 67], // Am7
  [53, 57, 60, 64], // Fmaj7
  [48, 52, 55, 59], // Cmaj7
  [55, 59, 62, 65], // G7
];
// 32 eighth-notes (4 bars) of whistle melody over Am7 Fmaj7 Cmaj7 G7; 0 = rest
const LEAD = [
  81, 0, 84, 81, 79, 0, 76, 0,  77, 0, 81, 77, 76, 0, 72, 0,
  79, 0, 84, 79, 76, 0, 79, 0,  74, 0, 77, 79, 83, 0, 0, 0,
];
const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

export class BeatEngine {
  ctx: AudioContext;
  master: GainNode;
  music: GainNode;
  bpm = 90;
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextStepTime = 0;
  private step = 0; // 8th-note steps
  private noise: AudioBuffer;
  /** audio-clock time of beat #0 and the bpm used since then (for phase calc) */
  private anchorTime = 0;
  private anchorBeat = 0;
  running = false;
  /** when true a woodblock marks every beat (the beats the player speaks on) */
  accent = false;
  melody = true;

  constructor() {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);
    this.music = this.ctx.createGain();
    this.music.gain.value = 0.45;
    this.music.connect(this.master);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  get now() { return this.ctx.currentTime; }
  get beatSec() { return 60 / this.bpm; }

  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  setMusicVolume(v: number) { this.music.gain.setTargetAtTime(v, this.now, 0.05); }

  /** Continuous beat position (e.g. 12.37 = 37% through beat 12). */
  beatPosition(t = this.now) { return this.anchorBeat + (t - this.anchorTime) / this.beatSec; }

  setBpm(bpm: number) {
    const t = this.now;
    this.anchorBeat = this.beatPosition(t);
    this.anchorTime = t;
    this.bpm = bpm;
  }

  start(bpm = 90) {
    this.stop();
    this.bpm = bpm;
    this.step = 0;
    this.nextStepTime = this.now + 0.08;
    this.anchorTime = this.nextStepTime;
    this.anchorBeat = 0;
    this.running = true;
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.running = false;
  }

  private schedule() {
    while (this.nextStepTime < this.now + 0.12) {
      this.playStep(this.step, this.nextStepTime);
      const half = this.beatSec / 2;
      // light swing on off-beats
      const swing = this.step % 2 === 0 ? half * 1.12 : half * 0.88;
      this.nextStepTime += swing;
      this.step++;
    }
  }

  private playStep(step: number, t: number) {
    const inBar = step % 8; // 8 eighth-notes per bar
    if (inBar === 0 || inBar === 5) this.kick(t);
    if (inBar === 2 || inBar === 6) this.snare(t);
    this.hat(t, step % 2 === 0 ? 0.12 : 0.06);
    if (this.accent && step % 2 === 0) this.block(t);
    if (this.melody) { const n = LEAD[step % LEAD.length]; if (n) this.whistle(n, t, this.beatSec * 0.45); }
    if (inBar === 0) this.chord(CHORDS[Math.floor(step / 8) % CHORDS.length], t, this.beatSec * 4);
  }

  private env(g: GainNode, t: number, peak: number, dur: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  private kick(t: number) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    this.env(g, t, 0.9, 0.35);
    o.connect(g).connect(this.music);
    o.start(t); o.stop(t + 0.4);
  }

  private snare(t: number) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.7;
    const g = this.ctx.createGain(); this.env(g, t, 0.35, 0.18);
    s.connect(f).connect(g).connect(this.music);
    s.start(t, Math.random() * 0.5); s.stop(t + 0.2);
  }

  private hat(t: number, vol: number) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const g = this.ctx.createGain(); this.env(g, t, vol, 0.05);
    s.connect(f).connect(g).connect(this.music);
    s.start(t, Math.random() * 0.5); s.stop(t + 0.06);
  }

  private block(t: number) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(1500, t); o.frequency.exponentialRampToValueAtTime(900, t + 0.04);
    this.env(g, t, 0.35, 0.07);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.09);
  }

  /** playful whistle lead (sine + vibrato) */
  private whistle(note: number, t: number, dur: number) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(), lfo = this.ctx.createOscillator(), lg = this.ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(midi(note) * 0.97, t); o.frequency.exponentialRampToValueAtTime(midi(note), t + 0.04);
    lfo.frequency.value = 6; lg.gain.value = 9; lfo.connect(lg).connect(o.frequency);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.11, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.music); o.start(t); lfo.start(t); o.stop(t + dur + 0.02); lfo.stop(t + dur + 0.02);
  }

  private chord(notes: number[], t: number, dur: number) {
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.06, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    f.connect(g).connect(this.music);
    for (const n of notes) {
      const o = this.ctx.createOscillator(); o.type = 'triangle';
      o.frequency.value = midi(n);
      o.detune.value = (Math.random() - 0.5) * 14; // tape wobble
      o.connect(f); o.start(t); o.stop(t + dur + 0.05);
    }
  }

  private tone(freqs: number[], type: OscillatorType, stepDur: number, vol = 0.25, glideTo?: number) {
    const t0 = this.now + 0.01;
    freqs.forEach((fr, i) => {
      const t = t0 + i * stepDur;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(fr, t);
      if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + stepDur * 1.6);
      this.env(g, t, vol, stepDur * 1.8);
      o.connect(g).connect(this.master);
      o.start(t); o.stop(t + stepDur * 2);
    });
  }

  sfx(kind: Sfx) {
    switch (kind) {
      case 'correct': return this.tone([880, 1318.5], 'sine', 0.07, 0.3);
      case 'wrong': return this.tone([220], 'square', 0.18, 0.15, 90);
      case 'timeout': return this.tone([523, 392, 262], 'sawtooth', 0.11, 0.12);
      case 'record': return this.tone([523, 659, 784, 1046, 1318], 'triangle', 0.09, 0.3);
      case 'tick': return this.tone([660], 'sine', 0.06, 0.25);
      case 'go': return this.tone([990], 'sine', 0.12, 0.3);
    }
  }
}
