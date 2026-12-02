'use client';
// Manages the Web Speech API: continuous + interim results, auto-restart on `onend`
// while the game is PLAYING, and a per-word transcript buffer based on `resultIndex`.
// Uses Chrome's on-device recognition when the language pack is installed (much lower latency).
import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_NATIVE, NativeRecognition } from '../lib/nativeSpeech';

export type SpeechStatus = 'idle' | 'listening' | 'restarting' | 'denied' | 'error';
export type TranscriptHandler = (text: string, isFinal: boolean) => void;

function getRecognitionCtor(): any {
  if (typeof window === 'undefined') return null;
  if (IS_NATIVE) return NativeRecognition; // Android app: the phone's own recognizer
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

export function isSpeechSupported() { return !!getRecognitionCtor(); }
/** start(track) arrived in Chrome together with the on-device API, so that API marks support for it. */
export function canListenToTrack() { const C = getRecognitionCtor(); return typeof C?.available === 'function' && !/Android/i.test(navigator.userAgent); }

/** Chrome on-device recognition API present? (skipped under automation: headless Chrome crashes on it) */
function hasOnDeviceApi(Ctor: any) { return typeof Ctor?.available === 'function' && !navigator.webdriver; }

/**
 * Start downloading Chrome's on-device language pack. `install()` needs sticky user activation,
 * so call this from any tap/click (the menu does it on first pointerdown).
 */
export async function prepareOnDevice(lang: string): Promise<string> {
  const Ctor = getRecognitionCtor();
  if (!hasOnDeviceApi(Ctor)) return 'unsupported';
  const opts = { langs: [lang], processLocally: true };
  try {
    const st: string = await Ctor.available(opts);
    if (st === 'downloadable' && typeof Ctor.install === 'function') await Ctor.install(opts);
    return await Ctor.available(opts);
  } catch { return 'error'; }
}

export function useSpeechGame(onTranscript: TranscriptHandler) {
  const recRef = useRef<any>(null);
  const activeRef = useRef(false);          // true while game state is PLAYING
  const handlerRef = useRef(onTranscript);
  // Per-word buffer: results before `boundary` belong to previous words. If the
  // boundary result was still interim when the word changed, strip its old prefix.
  const boundaryRef = useRef(0);
  const prefixRef = useRef<{ index: number; text: string } | null>(null);
  const lastResultsRef = useRef<{ length: number; lastText: string; lastFinal: boolean }>({ length: 0, lastText: '', lastFinal: true });
  const restartsRef = useRef<number[]>([]);
  /** performance.now() of the last speech activity (sound start / any result) */
  const lastActivityRef = useRef(0);
  /** When set, the recognizer listens to this track (our boosted mic) instead of opening the default mic itself. */
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [status, setStatus] = useState<SpeechStatus>('idle');
  const [heard, setHeard] = useState('');
  const [soundLevel, setSoundLevel] = useState(0); // fallback activity meter (0..1)
  const [local, setLocal] = useState(false);       // on-device recognition active

  handlerRef.current = onTranscript;

  const startEngine = useCallback(() => {
    const rec = recRef.current, track = trackRef.current;
    if (!rec) return;
    try {
      if (track && track.readyState === 'live') rec.start(track); else rec.start();
    } catch (e: any) {
      // browsers without start(track) throw a TypeError: fall back to their own mic capture
      if (track && e?.name === 'TypeError') { trackRef.current = null; try { rec.start(); } catch { /* already started */ } }
    }
  }, []);

  const begin = useCallback((Ctor: any, lang: string, onDevice: boolean) => {
    const rec = new Ctor();
    if (onDevice) { try { rec.processLocally = true; } catch { onDevice = false; } }
    setLocal(onDevice);
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    boundaryRef.current = 0;
    prefixRef.current = null;
    restartsRef.current = [];

    rec.onstart = () => setStatus('listening');
    rec.onsoundstart = () => { lastActivityRef.current = performance.now(); setSoundLevel(0.6); };
    rec.onspeechstart = () => { lastActivityRef.current = performance.now(); };
    rec.onsoundend = () => setSoundLevel(0);
    rec.onresult = (e: any) => {
      const results = e.results;
      lastResultsRef.current = {
        length: results.length,
        lastText: results[results.length - 1]?.[0]?.transcript ?? '',
        lastFinal: !!results[results.length - 1]?.isFinal,
      };
      // Only read from the newest results (event.resultIndex) that belong to this word.
      const from = Math.max(e.resultIndex, boundaryRef.current);
      for (let i = from; i < results.length; i++) {
        const r = results[i];
        const alts: string[] = [];
        for (let a = 0; a < r.length; a++) {
          let t: string = r[a].transcript || '';
          const p = prefixRef.current;
          if (p && p.index === i && t.toLowerCase().startsWith(p.text.toLowerCase())) t = t.slice(p.text.length);
          if (t.trim()) alts.push(t.trim());
        }
        if (!alts.length) continue;
        lastActivityRef.current = performance.now();
        setHeard(alts[0]);
        setSoundLevel(1);
        handlerRef.current(alts.join(' | '), !!r.isFinal);
      }
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        activeRef.current = false; setStatus('denied');
      } else if (e.error === 'language-not-supported' && onDevice) {
        // on-device pack missing after all: fall back to the cloud service
        onDevice = false; setLocal(false);
        try { rec.processLocally = false; } catch { /* noop */ }
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        setStatus('error');
      }
    };
    rec.onend = () => {
      // iOS Safari / Chrome stop after silence: restart immediately while PLAYING.
      if (!activeRef.current) { setStatus((s) => (s === 'denied' ? s : 'idle')); return; }
      const now = Date.now();
      restartsRef.current = restartsRef.current.filter((t) => now - t < 3000).concat(now);
      if (restartsRef.current.length > 8) { activeRef.current = false; setStatus('error'); return; }
      boundaryRef.current = 0; prefixRef.current = null; // new session = fresh result list
      lastResultsRef.current = { length: 0, lastText: '', lastFinal: true };
      setStatus('restarting');
      startEngine();
    };
    recRef.current = rec;
    startEngine();
  }, [startEngine]);

  const start = useCallback((lang: string, forceCloud = false, track: MediaStreamTrack | null = null) => {
    trackRef.current = track;
    const Ctor = getRecognitionCtor();
    if (!Ctor) { setStatus('error'); return; }
    recRef.current?.abort?.();
    activeRef.current = true;
    // Chrome: if the on-device pack is installed use it; if it can be downloaded, start the
    // download (for next round) and use the cloud service meanwhile.
    if (hasOnDeviceApi(Ctor) && !forceCloud) {
      const opts = { langs: [lang], processLocally: true };
      Promise.resolve(Ctor.available(opts))
        .then((st: string) => {
          if (st === 'downloadable') Promise.resolve(Ctor.install?.(opts)).catch(() => {});
          if (activeRef.current) begin(Ctor, lang, st === 'available');
        })
        .catch(() => { if (activeRef.current) begin(Ctor, lang, false); });
    } else {
      begin(Ctor, lang, false); // synchronous: Safari needs start() inside the tap
    }
  }, [begin]);

  const stop = useCallback(() => {
    activeRef.current = false; trackRef.current = null;
    try { recRef.current?.stop(); } catch { /* noop */ }
    setStatus('idle');
  }, []);

  /**
   * End the current recognition session now: the browser turns what it heard into a final
   * result right away (instead of waiting for a pause), then onend starts a fresh session,
   * so the next round never inherits this round's half-finished text.
   */
  const flush = useCallback(() => {
    if (!activeRef.current) return;
    try { recRef.current?.stop(); } catch { /* noop */ }
  }, []);

  /** Call when moving to the next word so old text is ignored. */
  const nextWord = useCallback(() => {
    const { length, lastText, lastFinal } = lastResultsRef.current;
    if (lastFinal || length === 0) { boundaryRef.current = length; prefixRef.current = null; }
    else { boundaryRef.current = length - 1; prefixRef.current = { index: length - 1, text: lastText }; }
    setHeard('');
  }, []);

  useEffect(() => () => { activeRef.current = false; recRef.current?.abort?.(); }, []);
  useEffect(() => {
    if (soundLevel <= 0) return;
    const id = setTimeout(() => setSoundLevel((v) => Math.max(0, v - 0.35)), 180);
    return () => clearTimeout(id);
  }, [soundLevel]);

  return { start, stop, flush, nextWord, status, heard, soundLevel, local, lastActivityRef };
}
