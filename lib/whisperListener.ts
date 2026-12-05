// Captures raw mic PCM through the AudioContext, resamples to 16 kHz, runs a simple
// energy VAD and streams rolling windows of the current word to the Whisper worker.
// Partial results arrive while the player speaks; a "final" pass runs after ~550 ms of silence.

export type TranscriptHandler = (text: string, isFinal: boolean) => void;

const SR = 16000;
const MAX_SEC = 12;
const FRAME = 320; // 20 ms @16k
const SILENCE_MS = 320;
const MIN_SPEECH_MS = 200;
const PARTIAL_EVERY_MS = 300;

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('pcm-tap', Tap);`;

export class WhisperListener {
  private buf = new Float32Array(SR * MAX_SEC);
  private len = 0;
  private pending = new Float32Array(0); // un-framed resampled samples
  private noise = 0.01;
  private speechMs = 0;
  private silenceMs = 0;
  private speaking = false;
  private speechStart = -1; // sample index in buf
  private lastPartialAt = 0;
  private gen = 0;
  private reqId = 0;
  private inflight = false;
  private node: AudioNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private onMsg: (e: MessageEvent) => void;
  private ratio: number;
  private resampleCarry = 0;
  level = 0;
  active = false;
  /** Calibrated speech threshold (RMS). null = adaptive noise floor. */
  threshold: number | null = null;
  /** Send rolling partial passes while speaking. Off on WASM: each pass is slow and starves the final one. */
  partials = true;
  /** Manual mode (rounds): just record; the game calls flush() when the round's 8 beats are over. */
  manual = false;
  private voicedMs = 0;
  /** AudioContext time of buf[0] (set by nextWord), and samples dropped from the front since then. */
  private t0 = 0;
  private dropped = 0;
  /** Per-beat results: called with the tile index and the text Whisper heard in that tile's window. */
  onWindow: ((idx: number, text: string) => void) | null = null;
  /** When set, a voiced beat window's audio goes here instead of to Whisper (pronunciation checker). */
  onWindowAudio: ((idx: number, audio: Float32Array) => void) | null = null;
  /** performance.now() of the last voiced frame or partial result */
  lastActivity = 0;
  get busy() { return this.speaking || this.inflight; }

  constructor(private ctx: AudioContext, private stream: MediaStream, private worker: Worker, private onTranscript: TranscriptHandler,
    private model: string, private language?: string) {
    this.ratio = ctx.sampleRate / SR;
    this.onMsg = (e) => {
      const d = e.data;
      if (d.type !== 'result') return;
      const parts = String(d.id).split(':');
      const g = Number(parts[0]);
      if (parts[1]?.startsWith('w')) { // a per-beat window, not the rolling transcript
        if (g === this.gen && this.active) this.onWindow?.(Number(parts[1].slice(1)), String(d.text || ''));
        return;
      }
      this.inflight = false;
      if (g !== this.gen || !this.active) return;
      if (!d.text) { if (d.final) this.onTranscript('', true); return; }
      this.lastActivity = performance.now();
      this.onTranscript(d.text, !!d.final);
    };
    worker.addEventListener('message', this.onMsg);
  }

  async start() {
    this.src = this.ctx.createMediaStreamSource(this.stream);
    const sink = this.ctx.createGain(); sink.gain.value = 0; sink.connect(this.ctx.destination);
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      const n = new AudioWorkletNode(this.ctx, 'pcm-tap');
      n.port.onmessage = (e) => this.push(e.data as Float32Array);
      this.node = n;
    } catch {
      const sp = this.ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => this.push(e.inputBuffer.getChannelData(0).slice(0));
      this.node = sp;
    }
    this.src.connect(this.node);
    this.node.connect(sink);
    this.active = true;
  }

  stop() {
    this.active = false;
    try { this.src?.disconnect(); this.node?.disconnect(); } catch { /* noop */ }
    this.worker.removeEventListener('message', this.onMsg);
  }

  /** Forget audio of the previous word. */
  nextWord() {
    this.voicedMs = 0;
    this.t0 = this.ctx.currentTime; this.dropped = 0;
    this.gen++; this.len = 0; this.speaking = false; this.speechMs = 0; this.silenceMs = 0; this.speechStart = -1;
  }

  private push(input: Float32Array) {
    if (!this.active) return;
    // linear-interpolation resample to 16 kHz
    // ceil: take every output sample whose position falls inside this block, so the carry
    // (position of the next sample in the next block) never goes negative. A negative carry
    // read input[-1] = undefined and turned every frame into NaN, which silenced the VAD.
    const outLen = Math.ceil((input.length - this.resampleCarry) / this.ratio);
    const out = new Float32Array(Math.max(0, outLen));
    for (let i = 0; i < out.length; i++) {
      const p = Math.max(0, this.resampleCarry + i * this.ratio), i0 = Math.min(input.length - 1, Math.floor(p)), f = p - i0;
      out[i] = input[i0] * (1 - f) + (input[i0 + 1] ?? input[i0]) * f;
    }
    this.resampleCarry = this.resampleCarry + out.length * this.ratio - input.length;
    const merged = new Float32Array(this.pending.length + out.length);
    merged.set(this.pending); merged.set(out, this.pending.length);
    let off = 0;
    while (off + FRAME <= merged.length) { this.frame(merged.subarray(off, off + FRAME)); off += FRAME; }
    this.pending = merged.slice(off);
  }

  private frame(f: Float32Array) {
    // append to ring (keep the last MAX_SEC seconds)
    if (this.len + f.length > this.buf.length) {
      const drop = this.len + f.length - this.buf.length;
      this.buf.copyWithin(0, drop, this.len); this.len -= drop; this.dropped += drop;
      if (this.speechStart >= 0) this.speechStart = Math.max(0, this.speechStart - drop);
    }
    this.buf.set(f, this.len); this.len += f.length;

    let rms = 0; for (let i = 0; i < f.length; i++) rms += f[i] * f[i];
    rms = Math.sqrt(rms / f.length);
    this.level = Math.min(1, rms * 8);
    const thr = this.threshold ?? Math.max(0.012, this.noise * 2.8);
    const voiced = rms > thr;
    if (!voiced) this.noise = this.noise * 0.97 + rms * 0.03;

    if (voiced) {
      this.speechMs += 20; this.silenceMs = 0; this.lastActivity = performance.now();
      if (!this.speaking && this.speechMs >= 60) {
        this.speaking = true;
        this.speechStart = Math.max(0, this.len - Math.round(SR * 0.3)); // include onset
      }
    } else {
      this.silenceMs += 20;
      if (!this.speaking) this.speechMs = Math.max(0, this.speechMs - 20);
    }

    if (voiced) this.voicedMs += 20;
    if (this.manual) return;
    const now = performance.now();
    if (this.speaking) {
      const utterMs = ((this.len - this.speechStart) / SR) * 1000;
      if (this.silenceMs >= SILENCE_MS) {
        if (this.speechMs >= MIN_SPEECH_MS) this.send(true);
        this.speaking = false; this.speechMs = 0; this.speechStart = -1;
      } else if (this.partials && utterMs > 250 && now - this.lastPartialAt > PARTIAL_EVERY_MS && !this.inflight) {
        this.lastPartialAt = now;
        this.send(false);
      }
    }
  }

  /** Transcribe everything recorded since nextWord() as one final pass. */
  flush() {
    if (this.voicedMs < 120 || this.len < SR * 0.3) { this.onTranscript('', true); return; }
    const audio = this.buf.slice(0, this.len);
    this.inflight = true;
    this.worker.postMessage({ type: 'transcribe', id: `${this.gen}:${++this.reqId}`, audio, final: true, model: this.model, language: this.language }, [audio.buffer]);
  }

  /**
   * Transcribe one tile on its own: the audio between two AudioContext times. Judging each beat
   * separately is stricter (the recognizer cannot complete a pattern from the other words) and
   * faster (results arrive while the round is still running). A window without voice is a miss
   * at once, with no request.
   */
  sendWindow(idx: number, from: number, to: number, coreFrom = from, coreTo = to) {
    const at = (t: number) => Math.max(0, Math.min(this.len, Math.round((t - this.t0) * SR) - this.dropped));
    const s0 = at(from), s1 = at(to), c0 = at(coreFrom), c1 = at(coreTo);
    const thr = this.threshold ?? Math.max(0.012, this.noise * 2.8);
    let voiced = 0;
    for (let i = c0; i + FRAME <= c1; i += FRAME) {
      let e = 0; for (let k = i; k < i + FRAME; k++) e += this.buf[k] * this.buf[k];
      if (Math.sqrt(e / FRAME) > thr) voiced++;
    }
    if (s1 - s0 < SR * 0.2 || voiced < 3) { this.onWindow?.(idx, ''); return; } // under 60 ms of voice: nothing said
    const audio = this.buf.slice(s0, s1);
    if (this.onWindowAudio) { this.onWindowAudio(idx, audio); return; }
    this.transcribeWindow(idx, audio);
  }

  /** Ask Whisper for one window's text (also the fallback when the pronunciation checker fails). */
  transcribeWindow(idx: number, audio: Float32Array) {
    this.worker.postMessage({ type: 'transcribe', id: `${this.gen}:w${idx}:${++this.reqId}`, audio, final: true, model: this.model, language: this.language }, [audio.buffer]);
  }

  private send(final: boolean) {
    if (this.speechStart < 0) return;
    if (this.inflight && !final) return;
    const audio = this.buf.slice(this.speechStart, this.len);
    this.inflight = true;
    this.worker.postMessage({ type: 'transcribe', id: `${this.gen}:${++this.reqId}`, audio, final, model: this.model, language: this.language }, [audio.buffer]);
  }
}
