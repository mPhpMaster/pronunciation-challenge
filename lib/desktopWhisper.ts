// Windows app (Electron): speech is recognized by whisper.cpp running on the PC itself
// (electron/main.js starts it). This object looks like the Web Worker that
// lib/whisperListener.ts talks to, so the recording logic is the same as in the browser.

interface DesktopApi {
  ensure(lang: string): Promise<{ ok: boolean; error?: string }>;
  transcribe(wav: ArrayBuffer, opts: { lang: string; prompt: string; short?: boolean }): Promise<{ text: string; ms: number; gpu?: boolean; error?: string }>;
  log(line: string): void;
  /** Pronunciation checker (Pronunciada), Windows app 1.7+: which of `words` the clip sounds like. */
  pronMatch?(audio: Float32Array, lang: string, words: string[]): Promise<PronMatch>;
}

export interface PronMatch { post?: number[]; gap?: number[]; voiced?: number; ms?: number; error?: string }

/** Languages the pronunciation checker knows (it has no Arabic: Arabic stays on Whisper). */
export const PRON_LANGS: Record<string, string> = { 'en-US': 'en', 'ko-KR': 'ko' };

/**
 * The word the player said, or '' for none: the best-fitting word of the round must clearly beat
 * the others (post) and fit the sounds that were heard (gap), with some voice in the clip.
 * Thresholds from pron/eval.py: the said word's gap is under 0.12 for 90% of clips.
 */
export function pronPick(words: string[], m: PronMatch): string {
  if (!m.post || !m.gap || m.post.length !== words.length) return '';
  let best = 0;
  for (let i = 1; i < words.length; i++) if (m.post[i] > m.post[best]) best = i;
  if ((m.voiced ?? 0) < 2 || m.post[best] < 0.55 || m.gap[best] > 0.2) return '';
  return words[best];
}

export const DESKTOP: DesktopApi | null = typeof window !== 'undefined' ? ((window as any).desktop ?? null) : null;

/** 16 kHz mono float samples -> 16-bit PCM WAV (what whisper.cpp reads without conversion). */
export function encodeWav(samples: Float32Array, rate = 16000): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

/**
 * Whisper sometimes makes up text from noise, usually one phrase on repeat ("أكثر من أكثر من …").
 * Nobody says more than ~4 words a second, and a round has 8 words, so a phrase repeated past 8 words is made up.
 */
export function isHallucination(text: string, secs: number): boolean {
  const w = text.split(/[\s,.،؛!?]+/).filter(Boolean);
  if (w.length > 3 + 4 * secs) return true;
  for (let n = 2; n <= 4; n++) {
    for (let i = 0; i + n * 3 <= w.length; i++) {
      const p = w.slice(i, i + n).join(' ');
      let k = 1;
      while (w.slice(i + k * n, i + (k + 1) * n).join(' ') === p) k++;
      if (k >= 3 && k * n > 8) return true;
    }
  }
  return false;
}

type Handler = (e: MessageEvent) => void;

export class DesktopWhisperWorker {
  private handlers = new Set<Handler>();
  /** whisper language code: 'en' or 'ar' */
  lang = 'en';
  /** The round's words, given to Whisper as context so it expects them (e.g. "cat, hat."). */
  prompt = '';

  addEventListener(_type: 'message', h: Handler) { this.handlers.add(h); }
  removeEventListener(_type: 'message', h: Handler) { this.handlers.delete(h); }
  private emit(data: any) { const e = { data } as MessageEvent; this.handlers.forEach((h) => h(e)); }

  postMessage(m: any) {
    if (m?.type !== 'transcribe' || !DESKTOP) return;
    const wav = encodeWav(m.audio as Float32Array);
    // a short clip (one beat, one color): a shorter encoder window makes it several times faster
    const short = (m.audio as Float32Array).length < 16000 * 5;
    DESKTOP.transcribe(wav, { lang: this.lang, prompt: this.prompt, short })
      .then((r) => {
        let text = (r.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
        const secs = m.audio.length / 16000;
        const dropped = isHallucination(text, secs);
        DESKTOP.log(`transcribe ${Math.round(secs * 10) / 10}s -> "${text.slice(0, 200)}" (${r.ms} ms${r.gpu ? ' gpu' : ''})${dropped ? ' DROPPED: not speech' : ''}${r.error ? ' ERROR ' + r.error : ''}`);
        if (dropped) text = '';
        this.emit({ type: 'result', id: m.id, text, final: m.final, ms: r.ms });
      })
      .catch((e) => { DESKTOP.log('transcribe failed ' + e); this.emit({ type: 'result', id: m.id, text: '', final: m.final }); });
  }
}
