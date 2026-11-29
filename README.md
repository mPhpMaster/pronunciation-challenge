# قلها على الإيقاع — Say It On The Beat (Web)

A browser game in the "say the word on the beat" genre: eight picture tiles made of
similar-sounding words (cat / hat / bat …), a whistled beat, and a highlight that moves
one tile per beat. Say every picture in order, in time. Five rounds per level, the tempo
rises each level, three lives.

## Run

```bash
npm install --ignore-scripts
npm run dev        # http://localhost:3000  (add ?debug=1 to type instead of speaking)
npm test
npm run build      # static export in ./out
```

## Architecture

| File | Role |
| --- | --- |
| `lib/sets.ts` | Word families (English + Arabic), each card = word, emoji, accepted variants |
| `lib/game.ts` | Round generation, tempo/level rules, `classify` + `judge` (in-order LCS scoring) |
| `components/Game.tsx` | Menu, beat-driven round timeline, HUD, game over |
| `lib/audio.ts` | Web Audio beat engine (drums, whistle lead, per-beat woodblock) and SFX |
| `hooks/useSpeechGame.ts` | Web Speech recognition (on-device when Chrome supports it) |
| `lib/whisperListener.ts`, `workers/whisper.worker.js`, `hooks/useWhisperModel.ts` | Whisper via Transformers.js (WebGPU, WASM fallback) |
| `lib/calibration.ts`, `components/Calibration.tsx` | Microphone calibration |
| `lib/matcher.mjs` | Text normalisation and similarity helpers |

Judging: recognised tokens are mapped strictly onto the round's own words (so "cat" never
counts as "hat"), then aligned in order against the eight tiles. A round passes at
5 / 6 / 8 correct tiles depending on difficulty. Mic energy per beat gives a rhythm bonus.
