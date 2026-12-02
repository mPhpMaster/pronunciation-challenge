// Windows app (Electron): speech is recognized by whisper.cpp running on the PC itself
// (electron/main.js starts it). This object looks like the Web Worker that
// lib/whisperListener.ts talks to, so the recording logic is the same as in the browser.

interface DesktopApi {
  ensure(lang: string): Promise<{ ok: boolean; error?: string }>;
  transcribe(wav: ArrayBuffer, opts: { lang: string; prompt: string }): Promise<{ text: string; ms: number; gpu?: boolean; error?: string }>;
  log(line: string): void;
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

type Handler = (e: MessageEvent) => void;

export class DesktopWhisperWorker {
  private handlers = new Set<Handler>();
  /** whisper language code: 'en', 'ar' or 'ko' */
  lang = 'en';
  /** The round's words, given to Whisper as context so it expects them (e.g. "cat, hat."). */
  prompt = '';

  addEventListener(_type: 'message', h: Handler) { this.handlers.add(h); }
  removeEventListener(_type: 'message', h: Handler) { this.handlers.delete(h); }
  private emit(data: any) { const e = { data } as MessageEvent; this.handlers.forEach((h) => h(e)); }

  postMessage(m: any) {
    if (m?.type !== 'transcribe' || !DESKTOP) return;
    const wav = encodeWav(m.audio as Float32Array);
    DESKTOP.transcribe(wav, { lang: this.lang, prompt: this.prompt })
      .then((r) => {
        const text = (r.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
        DESKTOP.log(`transcribe ${Math.round((m.audio.length / 16000) * 10) / 10}s -> "${text}" (${r.ms} ms${r.gpu ? ' gpu' : ''})${r.error ? ' ERROR ' + r.error : ''}`);
        this.emit({ type: 'result', id: m.id, text, final: m.final, ms: r.ms });
      })
      .catch((e) => { DESKTOP.log('transcribe failed ' + e); this.emit({ type: 'result', id: m.id, text: '', final: m.final }); });
  }
}
