# تحدي النطق — Pronunciation Challenge (Web MVP)

Next.js 15 (static export) + Tailwind. Speak the word before the beat runs out.

## Run
```bash
npm install --ignore-scripts   # skips onnxruntime-node's native download (browser-only app)
npm run dev                    # http://localhost:3000  (add ?debug=1 to type instead of speaking)
npm test                       # matcher unit tests
npm run build                  # static site in ./out — deploy to Vercel / Cloudflare Pages (HTTPS required for the mic)
```

## Architecture
| File | Role |
|---|---|
| `workers/whisper.worker.js` | Whisper `onnx-community/whisper-base.en` via Transformers.js in a Web Worker. WebGPU (fp16/fp32 encoder + q4 decoder) with WASM fallback; warm-up pass after load. |
| `lib/whisperListener.ts` | Raw mic PCM via AudioWorklet → 16 kHz → energy VAD → rolling partial transcriptions while speaking, a final pass after 550 ms silence. |
| `hooks/useWhisperModel.ts` | Loads the model once, reports byte progress for the preloader (cached by the browser afterwards). |
| `hooks/useSpeechGame.ts` | Web Speech API engine: `continuous` + `interimResults`, auto-restart on `onend` while playing, per-word buffer via `event.resultIndex`. Used for Arabic and as a fallback. |
| `lib/matcher.mjs` | Normalization (incl. Arabic letter forms) + `phonetic_variants` + Metaphone + Levenshtein ≥ 80% (75% for hard words). |
| `lib/audio.ts` | Web Audio lo-fi beat generator with live BPM changes + SFX (correct, wrong, timeout, record, countdown). |
| `lib/game.ts` | Rules: 90 BPM start, +5 BPM per 5 correct, word time = beats × 60/BPM (easy 4, medium 5, hard 6 beats), 3 lives, scoring. |
| `lib/words.ts` | 95 English + 36 Arabic words by difficulty (spec JSON shape). |
| `components/Game.tsx` | Screens: preloader, menu, countdown, play (word, beat bar, waveform, live transcript), game over (missed words + TTS, share). |
