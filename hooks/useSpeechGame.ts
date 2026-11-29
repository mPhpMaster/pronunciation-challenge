'use client';
// Manages the Web Speech API: continuous + interim results, auto-restart on `onend`
// while the game is PLAYING, and a per-word transcript buffer based on `resultIndex`.
import { useCallback, useEffect, useRef, useState } from 'react';

export type SpeechStatus = 'idle' | 'listening' | 'restarting' | 'denied' | 'error';
export type TranscriptHandler = (text: string, isFinal: boolean) => void;

function getRecognitionCtor(): any {
  if (typeof window === 'undefined') return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

export function isSpeechSupported() { return !!getRecognitionCtor(); }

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
  const [status, setStatus] = useState<SpeechStatus>('idle');
  const [heard, setHeard] = useState('');
  const [soundLevel, setSoundLevel] = useState(0); // fallback activity meter (0..1)

  handlerRef.current = onTranscript;

  const startEngine = useCallback(() => {
    try { recRef.current?.start(); } catch { /* already started */ }
  }, []);

  const start = useCallback((lang: string) => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) { setStatus('error'); return; }
    recRef.current?.abort?.();
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    boundaryRef.current = 0;
    prefixRef.current = null;
    restartsRef.current = [];

    rec.onstart = () => setStatus('listening');
    rec.onsoundstart = () => setSoundLevel(0.6);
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
        // collect all alternatives so the matcher gets more chances
        const alts: string[] = [];
        for (let a = 0; a < r.length; a++) {
          let t: string = r[a].transcript || '';
          const p = prefixRef.current;
          if (p && p.index === i && t.toLowerCase().startsWith(p.text.toLowerCase())) t = t.slice(p.text.length);
          if (t.trim()) alts.push(t.trim());
        }
        if (!alts.length) continue;
        setHeard(alts[0]);
        setSoundLevel(1);
        handlerRef.current(alts.join(' | '), !!r.isFinal);
      }
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        activeRef.current = false; setStatus('denied');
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
      setStatus('restarting');
      startEngine();
    };
    recRef.current = rec;
    activeRef.current = true;
    startEngine();
  }, [startEngine]);

  const stop = useCallback(() => {
    activeRef.current = false;
    try { recRef.current?.stop(); } catch { /* noop */ }
    setStatus('idle');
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

  return { start, stop, nextWord, status, heard, soundLevel };
}
