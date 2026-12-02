'use client';
// Loads Whisper models in one shared Web Worker and reports download progress for the preloader.
import { useCallback, useEffect, useRef, useState } from 'react';

export const WHISPER_MODELS = {
  en: { id: 'onnx-community/whisper-base.en', language: undefined as string | undefined },
  /** ~40 MB and several times faster: used for English when there is no WebGPU adapter */
  enLite: { id: 'onnx-community/whisper-tiny.en', language: undefined as string | undefined },
  ar: { id: 'onnx-community/whisper-base', language: 'arabic' as string | undefined },
  ko: { id: 'onnx-community/whisper-base', language: 'korean' as string | undefined },
};
export type ModelState = 'idle' | 'loading' | 'ready' | 'error';
interface Info { state: ModelState; loaded: number; total: number; device: string; error: string }
const EMPTY: Info = { state: 'idle', loaded: 0, total: 0, device: '', error: '' };

export function useWhisperModel(modelId: string) {
  const workerRef = useRef<Worker | null>(null);
  const files = useRef<Record<string, Record<string, { loaded: number; total: number }>>>({});
  const [info, setInfo] = useState<Record<string, Info>>({});

  const patch = (model: string, p: Partial<Info>) => setInfo((s) => ({ ...s, [model]: { ...(s[model] ?? EMPTY), ...p } }));

  const getWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const w = new Worker(new URL('../workers/whisper.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data: d }) => {
      if (!d.model) return;
      if (d.type === 'progress' && d.file && (d.status === 'progress' || d.status === 'done')) {
        const f = (files.current[d.model] ??= {});
        const prev = f[d.file];
        f[d.file] = { loaded: d.status === 'done' ? (prev?.total ?? d.loaded ?? 0) : d.loaded, total: d.total ?? prev?.total ?? 0 };
        const all = Object.values(f);
        patch(d.model, { loaded: all.reduce((a, x) => a + x.loaded, 0), total: all.reduce((a, x) => a + x.total, 0) });
      } else if (d.type === 'ready') patch(d.model, { state: 'ready', device: d.device });
      else if (d.type === 'error') patch(d.model, { state: 'error', error: d.message });
    };
    workerRef.current = w;
    return w;
  }, []);

  const load = useCallback(() => {
    const cur = info[modelId]?.state;
    if (cur === 'loading' || cur === 'ready') return;
    patch(modelId, { state: 'loading', error: '' });
    getWorker().postMessage({ type: 'load', model: modelId });
  }, [modelId, info, getWorker]);

  useEffect(() => () => workerRef.current?.terminate(), []);
  const cur = info[modelId] ?? EMPTY;
  return { state: cur.state, progress: { loaded: cur.loaded, total: cur.total }, device: cur.device, error: cur.error, load, worker: workerRef };
}
