'use client';
// Loads Whisper once in a Web Worker and reports download progress for the preloader.
import { useCallback, useEffect, useRef, useState } from 'react';

export const WHISPER_MODEL = 'onnx-community/whisper-base.en';
export type ModelState = 'idle' | 'loading' | 'ready' | 'error';

export function useWhisperModel() {
  const workerRef = useRef<Worker | null>(null);
  const files = useRef<Record<string, { loaded: number; total: number }>>({});
  const [state, setState] = useState<ModelState>('idle');
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [device, setDevice] = useState<string>('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    if (workerRef.current) return;
    const w = new Worker(new URL('../workers/whisper.worker.js', import.meta.url), { type: 'module' });
    workerRef.current = w;
    setState('loading');
    w.onmessage = ({ data: d }) => {
      if (d.type === 'progress' && d.file && (d.status === 'progress' || d.status === 'done')) {
        const prev = files.current[d.file];
        files.current[d.file] = { loaded: d.status === 'done' ? (prev?.total ?? d.loaded ?? 0) : d.loaded, total: d.total ?? prev?.total ?? 0 };
        const all = Object.values(files.current);
        setProgress({ loaded: all.reduce((a, f) => a + f.loaded, 0), total: all.reduce((a, f) => a + f.total, 0) });
      } else if (d.type === 'ready') { setDevice(d.device); setState('ready'); }
      else if (d.type === 'error') { setError(d.message); setState('error'); }
    };
    w.onerror = (e) => { setError(e.message || 'worker error'); setState('error'); };
    w.postMessage({ type: 'load', model: WHISPER_MODEL });
  }, []);

  useEffect(() => () => workerRef.current?.terminate(), []);
  return { state, progress, device, error, load, worker: workerRef };
}
