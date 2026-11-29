// Whisper (Transformers.js) running in a Web Worker: WebGPU when available, WASM otherwise.
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = self.location.origin + '/ort/';

let asr = null;
let device = 'wasm';

async function pickDevice() {
  try {
    if (!self.navigator?.gpu) return { device: 'wasm', f16: false };
    const adapter = await self.navigator.gpu.requestAdapter();
    if (!adapter) return { device: 'wasm', f16: false };
    return { device: 'webgpu', f16: adapter.features.has('shader-f16') };
  } catch { return { device: 'wasm', f16: false }; }
}

async function load(model) {
  const caps = await pickDevice();
  const progress = (p) => self.postMessage({ type: 'progress', ...p });
  const attempts = caps.device === 'webgpu'
    ? [
        { device: 'webgpu', dtype: { encoder_model: caps.f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' } },
        { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'fp32' } },
        { device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } },
      ]
    : [{ device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } }];
  let lastErr;
  for (const opts of attempts) {
    try {
      asr = await pipeline('automatic-speech-recognition', model, { ...opts, progress_callback: progress });
      device = opts.device;
      // warm-up: compiles WebGPU shaders so the first real word isn't slow
      await asr(new Float32Array(16000), { max_new_tokens: 4 });
      self.postMessage({ type: 'ready', device, dtype: opts.dtype });
      return;
    } catch (e) { lastErr = e; }
  }
  self.postMessage({ type: 'error', message: String(lastErr?.message || lastErr) });
}

let busy = false;
self.onmessage = async ({ data }) => {
  if (data.type === 'load') return load(data.model);
  if (data.type === 'transcribe') {
    if (!asr || busy) return self.postMessage({ type: 'result', id: data.id, text: '', skipped: true });
    busy = true;
    const t0 = performance.now();
    try {
      const out = await asr(data.audio, { max_new_tokens: 24, return_timestamps: false });
      const text = (out?.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim();
      self.postMessage({ type: 'result', id: data.id, text, ms: Math.round(performance.now() - t0), final: data.final });
    } catch (e) {
      self.postMessage({ type: 'result', id: data.id, text: '', error: String(e?.message || e) });
    } finally { busy = false; }
  }
};
