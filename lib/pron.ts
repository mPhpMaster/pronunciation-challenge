// Windows app (Electron): speech is checked by Pronunciada running on the PC itself
// (electron/main.js starts pron-server.exe). It does not write down free text: it compares the
// sounds of a clip with a short list of expected words (the round's look-alike words, or the
// colors in "Don't read") and says which one fits and how well.
// PronWorker looks like a Web Worker to lib/micListener.ts, so the capture code stays the same.

export interface PronMatch { post?: number[]; gap?: number[]; voiced?: number; frames?: number; ms?: number; error?: string }

interface DesktopApi {
  pronMatch(audio: Float32Array, lang: string, words: string[]): Promise<PronMatch>;
  pronReady(): Promise<boolean>;
  log(line: string): void;
}

export const DESKTOP: DesktopApi | null = typeof window !== 'undefined' ? ((window as any).desktop ?? null) : null;

/**
 * The word the player said, or '' for none: the best-fitting word must clearly beat the others
 * (post) and fit the sounds that were heard (gap), with some voice in the clip.
 * Thresholds from pron/eval.py: the said word's gap is under 0.12 for 90% of clips.
 */
export function pronPick(words: string[], m: PronMatch): string {
  if (!m.post || !m.gap || m.post.length !== words.length) return '';
  const best = pronTop(m);
  if ((m.voiced ?? 0) < 2 || m.post[best] < 0.75 || m.gap[best] > 0.2) return '';
  return words[best];
}

/** Index of the best-fitting word. */
export function pronTop(m: PronMatch): number {
  let best = 0;
  (m.post ?? []).forEach((p, k) => { if (p > m.post![best]) best = k; });
  return best;
}

/** How well the clip matches word i, 0-100 (shown as 100 - error% in the reports). */
export function pronAcc(m: PronMatch, i: number): number {
  if (!m.post || !m.gap || (m.voiced ?? 0) < 2) return 0;
  const fit = Math.max(0, Math.min(1, 1 - (m.gap[i] - 0.05) / 0.3));
  return Math.round(100 * m.post[i] * fit);
}

export interface PronDetail { words: string[]; match: PronMatch }

type Handler = (e: MessageEvent) => void;

export class PronWorker {
  private handlers = new Set<Handler>();
  /** The words a clip is compared with (set by the game for each round / mode). */
  words: string[] = [];

  addEventListener(_type: 'message', h: Handler) { this.handlers.add(h); }
  removeEventListener(_type: 'message', h: Handler) { this.handlers.delete(h); }
  private emit(data: any) { const e = { data } as MessageEvent; this.handlers.forEach((h) => h(e)); }

  postMessage(m: any) {
    if (m?.type !== 'transcribe' || !DESKTOP) return;
    const words = [...(m.words ?? this.words)];
    if (!words.length) { this.emit({ type: 'result', id: m.id, text: '', final: m.final }); return; }
    const audio = m.audio as Float32Array;
    DESKTOP.pronMatch(audio, 'en', words)
      .then((match) => {
        const text = match.error ? '' : pronPick(words, match);
        if (m.final) DESKTOP.log(`pron ${(audio.length / 16000).toFixed(1)}s [${words.join('|')}] -> "${text}" post ${match.post?.join(',')} gap ${match.gap?.join(',')} voiced ${match.voiced} (${match.ms} ms)${match.error ? ' ERROR ' + match.error : ''}`);
        this.emit({ type: 'result', id: m.id, text, final: m.final, detail: { words, match } satisfies PronDetail });
      })
      .catch((e) => { DESKTOP.log('pron failed ' + e); this.emit({ type: 'result', id: m.id, text: '', final: m.final }); });
  }
}
