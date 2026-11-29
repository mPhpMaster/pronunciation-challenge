// Whisper (Transformers.js) running in a Web Worker: WebGPU when available, WASM otherwise.
// Holds one pipeline per model: whisper-base.en for English, multilingual whisper-base for Arabic.
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = self.location.origin + '/ort/';
// With COOP/COEP the page is cross-origin isolated, and onnxruntime would spawn WASM threads from
// inside this worker; that hung at session creation in Chrome. Single-threaded WASM is reliable.
env.backends.onnx.wasm.numThreads = 1;

const pipes = new Map(); // model -> { asr, device }
const loading = new Map(); // model -> Promise

async function pickDevice() {
  try {
    if (!self.navigator?.gpu) return { device: 'wasm', f16: false };
    const adapter = await self.navigator.gpu.requestAdapter();
    if (!adapter) return { device: 'wasm', f16: false };
    return { device: 'webgpu', f16: adapter.features.has('shader-f16') };
  } catch { return { device: 'wasm', f16: false }; }
}

async function load(model) {
  if (pipes.has(model)) return self.postMessage({ type: 'ready', model, device: pipes.get(model).device });
  if (loading.has(model)) return loading.get(model);
  const run = (async () => {
    const caps = await pickDevice();
    const progress = (p) => self.postMessage({ type: 'progress', model, ...p });
    const attempts = caps.device === 'webgpu'
      ? [
          { device: 'webgpu', dtype: { encoder_model: caps.f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' } },
          // (no fp32/fp32 retry: it is a ~280 MB extra download on top of the failed one)
          { device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } },
        ]
      : [{ device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } }];
    let lastErr;
    for (const opts of attempts) {
      try {
        const asr = await pipeline('automatic-speech-recognition', model, { ...opts, progress_callback: progress });
        await asr(new Float32Array(16000), { max_new_tokens: 4 }); // warm-up (compiles WebGPU shaders)
        pipes.set(model, { asr, device: opts.device });
        self.postMessage({ type: 'ready', model, device: opts.device });
        return;
      } catch (e) { lastErr = e; }
    }
    self.postMessage({ type: 'error', model, message: String(lastErr?.message || lastErr) });
  })();
  loading.set(model, run);
  try { await run; } finally { loading.delete(model); }
}

let busy = false;
let queuedFinal = null; // a final pass that arrived while a partial was running
self.onmessage = async ({ data }) => {
  if (data.type === 'load') return load(data.model);
  if (data.type === 'transcribe') {
    const p = pipes.get(data.model);
    if (!p) return self.postMessage({ type: 'result', id: data.id, text: '', skipped: true });
    if (busy) {
      // never drop the final pass: it is the one that decides right/wrong
      if (data.final) { queuedFinal = data; return; }
      return self.postMessage({ type: 'result', id: data.id, text: '', skipped: true });
    }
    busy = true;
    const t0 = performance.now();
    try {
      const opts = { max_new_tokens: 24, return_timestamps: false };
      if (data.language) Object.assign(opts, { language: data.language, task: 'transcribe' });
      const out = await p.asr(data.audio, opts);
      const text = ((Array.isArray(out) ? out[0]?.text : out?.text) || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim();
      self.postMessage({ type: 'result', id: data.id, text, ms: Math.round(performance.now() - t0), final: data.final });
    } catch (e) {
      self.postMessage({ type: 'result', id: data.id, text: '', error: String(e?.message || e) });
    } finally {
      busy = false;
      if (queuedFinal) { const q = queuedFinal; queuedFinal = null; self.onmessage({ data: q }); }
    }
  }
};
