// Inside the Android app the game uses Android's own speech recognizer (SpeechPlugin.java).
// This class mimics the small part of the browser's SpeechRecognition API that
// hooks/useSpeechGame.ts uses, so the game logic is the same in the browser and in the app.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface SpeechPlugin {
  available(): Promise<{ available: boolean }>;
  start(o: { lang: string }): Promise<void>;
  stop(): Promise<void>;
  abort(): Promise<void>;
  addListener(ev: 'result', cb: (d: { matches: string[]; final: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'level', cb: (d: { rms: number }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'end', cb: (d: { error?: string }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'start', cb: () => void): Promise<PluginListenerHandle>;
}

export const IS_NATIVE = typeof window !== 'undefined' && Capacitor.isNativePlatform();
const Speech = registerPlugin<SpeechPlugin>('Speech');

/** Mic level 0..1 from Android's rms dB (about -2 silent .. 10 loud). */
let level = 0;
export const nativeLevel = () => level;

let current: NativeRecognition | null = null;
let wired = false;
function wire() {
  if (wired) return; wired = true;
  Speech.addListener('result', (d) => current?.handleResult(d.matches, d.final));
  Speech.addListener('end', (d) => current?.handleEnd(d.error));
  Speech.addListener('start', () => current?.onstart?.());
  Speech.addListener('level', (d) => { level = Math.max(0, Math.min(1, (d.rms + 2) / 12)); });
}

export class NativeRecognition {
  lang = 'en-US';
  continuous = true;
  interimResults = true;
  maxAlternatives = 3;
  processLocally = false;
  onstart: (() => void) | null = null;
  onsoundstart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onsoundend: (() => void) | null = null;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  onend: (() => void) | null = null;
  private live = false;

  start() {
    wire();
    if (current && current !== this) current.live = false;
    current = this; this.live = true;
    Speech.start({ lang: this.lang }).catch((e: any) => {
      if (!this.live) return;
      this.live = false;
      this.onerror?.({ error: String(e?.message || e).includes('not-allowed') ? 'not-allowed' : 'error' });
      this.onend?.();
    });
  }
  stop() { if (this.live) void Speech.stop(); }
  abort() { this.live = false; void Speech.abort(); }

  handleResult(matches: string[], isFinal: boolean) {
    if (!this.live) return;
    this.onsoundstart?.();
    // one Android session = one browser "result": its alternatives are the matches
    const alts: any = matches.map((transcript) => ({ transcript }));
    alts.isFinal = isFinal;
    const results: any = [alts];
    this.onresult?.({ resultIndex: 0, results });
  }

  handleEnd(error?: string) {
    if (!this.live) return;
    this.live = false;
    // timeouts and "nothing matched" are normal pauses: just end (the game restarts the session)
    if (error && error !== 'no-speech' && error !== 'aborted' && error !== 'busy') this.onerror?.({ error });
    this.onend?.();
  }

  static isAvailable() { return Speech.available(); }
}
