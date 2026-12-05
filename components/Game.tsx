'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BeatEngine } from '../lib/audio';
import {
  INTRO_BEATS, IN_APP_BROWSER, cardsHeard, LIVES, PASS_TILES, ROUNDS_PER_LEVEL, TILES, bpmFor, judge, makeFamilyPicker, makeRound, roundPoints,
  type Card, type Difficulty,
} from '../lib/game';
import { FAMILIES, LANG } from '../lib/sets';
import ColorRunner, { RunnerColorReport, RunnerSummary, RunnerTable, type RunnerResult, type RunnerRow } from './ColorRunner';
import { t, type Strings } from '../lib/i18n';
import pkg from '../package.json';
import { IS_NATIVE, nativeLevel } from '../lib/nativeSpeech';
import { DESKTOP, PronWorker, pronAcc, pronTop, type PronDetail } from '../lib/pron';
import { normalize, similarity } from '../lib/matcher.mjs';
import { canListenToTrack, isSpeechSupported, prepareOnDevice, useSpeechGame } from '../hooks/useSpeechGame';
import { MicListener } from '../lib/micListener';
import { loadCalib, rmsOf, saveCalib } from '../lib/calibration';
import Waveform from './Waveform';
import Calibration, { type CalibResult } from './Calibration';
import Metro from './Metro';
import { Heart, Mic, Play, Rotate, Share, Trophy, Volume, X } from './Icons';

type Phase = 'menu' | 'calibrate' | 'playing' | 'runner' | 'over';
type Step = 'intro' | 'say' | 'judging' | 'result';
interface Stats { score: number; lives: number; level: number; round: number; perfect: number; bestPerfect: number; rounds: number }
interface Board { cards: Card[]; seq: number[]; labels: boolean; key: number }
interface Verdict { pass: boolean; count: number; onBeat: number | null; tiles: TileReport[] }
/** One tile of a round: the word to say, what was heard, and how close it was (0-100). */
interface TileReport { word: string; emoji: string; heard: string; ok: boolean; acc: number }
/** Per word over the whole game. */
interface WordStat { word: string; emoji: string; tries: number; misses: number; accSum: number; heard: Record<string, number> }

const DIFFS: Difficulty[] = ['easy', 'medium', 'hard'];
const fresh = (): Stats => ({ score: 0, lives: LIVES, level: 1, round: 1, perfect: 0, bestPerfect: 0, rounds: 0 });
const RUNNER_BEST = 'pc_best_runner';

/** How close a heard text is to the word (0-100): the best-matching heard word by spelling. */
function textAcc(heard: string, word: string): number {
  const w = normalize(word, LANG);
  const parts = normalize(heard, LANG).split(' ').filter(Boolean);
  if (!w || !parts.length) return 0;
  return Math.round(100 * Math.max(...parts.map((x) => similarity(x, w))));
}

/** 3 words from a random family, for the mic test (not the same family twice in a row). */
function pickCalibWords(prev?: Card[]): Card[] {
  const fams = FAMILIES.filter((f) => f.cards.length >= 3 && f.cards !== prev && !(prev && f.cards.includes(prev[0])));
  const fam = fams[Math.floor(Math.random() * fams.length)] ?? FAMILIES[0];
  return fam.cards.slice(0, 3);
}

function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = LANG; u.rate = 0.85;
  const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-').startsWith('en'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

/** Windows app per-beat judging: tile i is right only if its own window names the tile's word. */
function windowHits(b: { seq: number[]; cards: Card[] }, win: (string | null)[]): boolean[] {
  return b.seq.map((ci, i) => !!win[i] && cardsHeard(win[i]!, b.cards, LANG).includes(ci));
}

/** Send each tile's audio as soon as its beat (plus a short tail) is over. */
function sendWindows(eng: BeatEngine, r: { startBeat: number; sent: boolean[] }, rel: number, listener: MicListener | null) {
  if (!listener) return;
  for (let i = 0; i < TILES; i++) {
    if (r.sent[i] || rel < INTRO_BEATS + i + 1.2) continue;
    r.sent[i] = true;
    const beat = r.startBeat + INTRO_BEATS + i;
    listener.sendWindow(i, eng.timeOfBeat(beat - 0.15), eng.timeOfBeat(beat + 1.15), eng.timeOfBeat(beat), eng.timeOfBeat(beat + 1));
  }
}

export default function Game() {
  const [env, setEnv] = useState<{ ok: boolean; reason?: 'inapp' | 'insecure' | 'nospeech'; debug: boolean } | null>(null);
  const [phase, setPhase] = useState<Phase>('menu');
  const [diff, setDiff] = useState<Difficulty>('medium');
  const [trick, setTrick] = useState(false);
  const trickRef = useRef(trick); trickRef.current = trick;
  /** the runner's transcript handler while it is on screen */
  const runnerListen = useRef<((text: string, isFinal: boolean, detail?: PronDetail) => void) | null>(null);
  const [stats, setStats] = useState<Stats>(fresh);
  const [board, setBoard] = useState<Board | null>(null);
  const [step, setStep] = useState<Step>('intro');
  const [count, setCount] = useState(INTRO_BEATS);
  const [beat, setBeat] = useState(-1);
  const beatRef = useRef(-1);
  const [active, setActive] = useState(-1);
  const [hits, setHits] = useState<boolean[]>([]);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [liveHeard, setLiveHeard] = useState('');
  const [flash, setFlash] = useState<{ color: 'green' | 'red'; key: number } | null>(null);
  const [shake, setShake] = useState(0);
  const [best, setBest] = useState(0);
  const [newRecord, setNewRecord] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [micErr, setMicErr] = useState('');
  const [toast, setToast] = useState('');
  const [debugText, setDebugText] = useState('');
  const [calibThr, setCalibThr] = useState(0.01);
  const [micGain, setMicGain] = useState(1);
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [cloud, setCloud] = useState(false);
  const [calibHeard, setCalibHeard] = useState('');
  /** mic test: verdict on the last thing the player said */
  const [calibResult, setCalibResult] = useState<CalibResult | null>(null);
  const calibWordsRef = useRef<Card[]>([]);
  const [calibWords, setCalibWords] = useState<Card[]>(() => pickCalibWords());
  /** "Don't read" result, for its report on the game-over screen */
  const [runner, setRunner] = useState<RunnerResult | null>(null);

  calibWordsRef.current = calibWords;
  const engineRef = useRef<BeatEngine | null>(null);
  const phaseRef = useRef<Phase>('menu');
  const statsRef = useRef<Stats>(fresh());
  const boardRef = useRef<Board | null>(null);
  const pickerRef = useRef<ReturnType<typeof makeFamilyPicker> | null>(null);
  const cardsRef = useRef<Card[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const listenerRef = useRef<MicListener | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const pulseRef = useRef<HTMLDivElement>(null);
  const calibRef = useRef(0.01);
  const gainRef = useRef(1);
  const boostRef = useRef<GainNode | null>(null);
  const diffRef = useRef(diff); diffRef.current = diff;
  /** Windows app: Pronunciada on this PC (see electron/main.js) */
  const pronRef = useRef<PronWorker | null>(null);
  if (DESKTOP && !pronRef.current) pronRef.current = new PronWorker();
  // per-round runtime
  const rt = useRef({
    startBeat: 0, step: 'intro' as Step, finals: '', best: '', bestCount: 0, flushed: false, gotFinal: false,
    spoke: new Array<boolean>(TILES).fill(false), nextStart: 0, done: false, buf: null as Float32Array | null, lastActive: -2, lastCount: -1,
    /** Windows app: each tile is checked on its own (null = not back yet) */
    winMode: false, win: new Array<string | null>(TILES).fill(null), sent: new Array<boolean>(TILES).fill(false),
    /** per tile: closest word heard and its closeness */
    det: new Array<{ heard: string; acc: number } | null>(TILES).fill(null),
  });
  /** Mistakes over the whole game, for the report at the end. */
  const wordStatsRef = useRef<Record<string, WordStat>>({});
  const [wordStats, setWordStats] = useState<WordStat[]>([]);

  // ---- environment checks (client only) ----
  useEffect(() => {
    const webSpeech = !DESKTOP && isSpeechSupported();
    const debug = new URLSearchParams(location.search).has('debug');
    let reason: 'inapp' | 'insecure' | 'nospeech' | undefined;
    if (!window.isSecureContext) reason = 'insecure';
    else if (!IS_NATIVE && IN_APP_BROWSER.test(navigator.userAgent)) reason = 'inapp';
    else if (!DESKTOP && !IS_NATIVE && !webSpeech) reason = 'nospeech';
    setEnv({ ok: !reason, reason, debug });
    const c = loadCalib();
    if (c) { setCalibThr(c.threshold); setMicGain(c.gain); setDeviceId(c.deviceId || ''); setCloud(!!c.cloud); }
    setBest(Number(localStorage.getItem('pc_best2') || 0));
    document.documentElement.lang = 'en'; document.documentElement.dir = 'ltr';
  }, []);

  // Chrome on-device speech pack: download on the first tap (needs user activation).
  useEffect(() => {
    if (!env?.ok || DESKTOP || IS_NATIVE) return;
    const go = () => { void prepareOnDevice(LANG); };
    window.addEventListener('pointerdown', go, { once: true });
    return () => window.removeEventListener('pointerdown', go);
  }, [env]);

  // The checker listens to the boosted mic, so the voice threshold is scaled by the same gain.
  useEffect(() => {
    calibRef.current = calibThr; gainRef.current = micGain;
    if (boostRef.current) boostRef.current.gain.value = micGain;
    if (listenerRef.current) listenerRef.current.threshold = Math.min(0.06, calibThr * micGain);
  }, [calibThr, micGain]);

  // ---- transcript handling (browser recognizer: one running transcript per round) ----
  const applyTranscript = useCallback((text: string, isFinal: boolean) => {
    const b = boardRef.current, r = rt.current;
    if (!b || r.done) return;
    let bestText = r.best, bestCount = r.bestCount;
    for (const alt of text.split(' | ')) {
      const cand = (r.finals + ' ' + alt).trim();
      const j = judge(cand, b.seq, b.cards, LANG);
      if (j.count > bestCount || (j.count === bestCount && !bestText)) { bestCount = j.count; bestText = cand; }
    }
    if (isFinal) { r.finals = bestText || (r.finals + ' ' + text.split(' | ')[0]).trim(); r.gotFinal = true; }
    r.best = bestText; r.bestCount = bestCount;
    setLiveHeard((r.finals && !isFinal ? r.finals + ' ' : '') + (isFinal ? r.finals : text.split(' | ')[0]));
    setHits(judge(bestText, b.seq, b.cards, LANG).hits);
  }, []);

  /** Windows app: one tile's beat came back from the checker. */
  const handleWindow = useCallback((idx: number, text: string, detail?: PronDetail) => {
    const b = boardRef.current, r = rt.current;
    if (!b || r.done || !r.winMode || phaseRef.current !== 'playing') return;
    r.win[idx] = text;
    if (detail?.match?.post) {
      const m = detail.match;
      const closest = (m.voiced ?? 0) >= 2 ? detail.words[pronTop(m)] : '';
      r.det[idx] = { heard: text || (closest ? closest + '?' : ''), acc: pronAcc(m, detail.words.indexOf(b.cards[b.seq[idx]].word)) };
    }
    const hs = windowHits(b, r.win);
    r.bestCount = hs.filter(Boolean).length;
    setHits(hs);
    setLiveHeard(r.win.filter((w) => w !== null).map((w) => w || '…').join(' '));
  }, []);

  const handleTranscript = useCallback((text: string, isFinal: boolean, detail?: PronDetail) => {
    if (phaseRef.current === 'calibrate') {
      const first = text.split(' | ')[0];
      if (first) setCalibHeard(first);
      if (!isFinal) return;
      const words = calibWordsRef.current.map((c) => c.word);
      if (detail?.match?.post && detail.words.length === words.length) {
        // Pronunciada: how well the sounds fit each of the shown words
        const m = detail.match, top = pronTop(m);
        if ((m.voiced ?? 0) < 2) return; // no voice in the clip
        setCalibResult({ key: Date.now(), ok: !!first, said: first || words[top], scores: words.map((_, i) => pronAcc(m, i)), exact: false });
      } else if (first) {
        // browser recognizer: only the written text is known
        const found = cardsHeard(first, calibWordsRef.current, LANG);
        setCalibResult({ key: Date.now(), ok: found.length > 0, said: found.length ? words[found[found.length - 1]] : first, scores: words.map((w) => textAcc(first, w)), exact: true });
      }
      return;
    }
    if (phaseRef.current === 'runner') { runnerListen.current?.(text, isFinal, detail); return; }
    if (phaseRef.current !== 'playing') return;
    applyTranscript(text, isFinal);
  }, [applyTranscript]);

  const speech = useSpeechGame(handleTranscript);

  // ---- rounds ----
  const startRound = useCallback((startBeat: number) => {
    const s = statsRef.current;
    if (s.round === 1) cardsRef.current = pickerRef.current!(s.level);
    const cards = cardsRef.current;
    const b: Board = { cards, seq: makeRound(cards.length, s.round), labels: s.round === 1, key: Date.now() };
    boardRef.current = b; setBoard(b);
    const winMode = !!DESKTOP && !!listenerRef.current;
    rt.current = { ...rt.current, startBeat, step: 'intro', finals: '', best: '', bestCount: 0, flushed: false, gotFinal: false, spoke: new Array<boolean>(TILES).fill(false), nextStart: 0, done: false, lastActive: -2, lastCount: -1,
      winMode, win: new Array<string | null>(TILES).fill(null), sent: new Array<boolean>(TILES).fill(false),
      det: new Array<{ heard: string; acc: number } | null>(TILES).fill(null) };
    if (listenerRef.current) listenerRef.current.onWindow = handleWindow;
    if (pronRef.current) pronRef.current.words = cards.map((c) => c.word); // each beat is compared with these words
    setStep('intro'); setCount(INTRO_BEATS); setActive(-1); setHits([]); setVerdict(null); setLiveHeard('');
    speech.nextWord(); listenerRef.current?.nextWord();
    const eng = engineRef.current!;
    eng.setBpm(bpmFor(diffRef.current, s.level));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const teardownMic = useCallback(() => {
    speech.stop();
    listenerRef.current?.stop(); listenerRef.current = null;
    streamRef.current?.getTracks().forEach((x) => x.stop()); streamRef.current = null;
    setAnalyser(null); analyserRef.current = null; boostRef.current = null;
  }, [speech]);

  const endGame = useCallback(() => {
    phaseRef.current = 'over'; setPhase('over');
    engineRef.current?.stop();
    teardownMic();
    const s = statsRef.current;
    const key = trickRef.current ? RUNNER_BEST : 'pc_best2';
    const prevBest = Number(localStorage.getItem(key) || 0);
    if (s.score > prevBest) {
      localStorage.setItem(key, String(s.score));
      if (prevBest > 0) { setNewRecord(true); engineRef.current?.sfx('record'); }
    }
    setBest(Number(localStorage.getItem('pc_best2') || 0));
  }, [teardownMic]);

  const finalize = useCallback(() => {
    const b = boardRef.current!, r = rt.current, eng = engineRef.current!;
    r.done = true; r.step = 'result'; eng.accent = false;
    const j = r.winMode ? (() => { const hs = windowHits(b, r.win); return { hits: hs, count: hs.filter(Boolean).length }; })()
      : judge(r.best, b.seq, b.cards, LANG);
    const pass = j.count >= PASS_TILES[diffRef.current];
    const onBeat = analyserRef.current ? r.spoke.filter(Boolean).length : null;
    const prev = statsRef.current;
    const perfect = j.count === TILES ? prev.perfect + 1 : 0;
    const s: Stats = {
      ...prev, rounds: prev.rounds + 1, perfect, bestPerfect: Math.max(prev.bestPerfect, perfect),
      score: prev.score + (pass ? Math.round(roundPoints(j.count, onBeat ?? 0, prev.level, perfect)) : 0),
      lives: prev.lives - (pass ? 0 : 1),
    };
    statsRef.current = s; setStats(s);
    const tiles: TileReport[] = b.seq.map((ci, i) => {
      const card = b.cards[ci], ok = j.hits[i];
      if (r.winMode) {
        const d = r.det[i], text = r.win[i] ?? '';
        const heard = d ? d.heard : text;
        const acc = d ? d.acc : ok ? 100 : textAcc(text, card.word);
        return { word: card.word, emoji: card.emoji, heard, ok, acc: ok ? Math.max(acc, 60) : Math.min(acc, 59) };
      }
      return { word: card.word, emoji: card.emoji, heard: ok ? card.word : '', ok, acc: ok ? 100 : 0 };
    });
    const ws = wordStatsRef.current;
    for (const tl of tiles) {
      const w = (ws[tl.word] ??= { word: tl.word, emoji: tl.emoji, tries: 0, misses: 0, accSum: 0, heard: {} });
      w.tries++; w.accSum += tl.acc;
      if (!tl.ok) { w.misses++; const h = tl.heard || '∅'; w.heard[h] = (w.heard[h] ?? 0) + 1; }
    }
    setWordStats(Object.values(ws));
    setHits(j.hits); setVerdict({ pass, count: j.count, onBeat, tiles }); setStep('result'); setActive(-1);
    if (pass) { eng.sfx(j.count === TILES ? 'record' : 'correct'); setFlash({ color: 'green', key: Date.now() }); }
    else {
      eng.sfx('wrong'); setFlash({ color: 'red', key: Date.now() }); setShake((x) => x + 1);
      if (navigator.vibrate) navigator.vibrate(120);
    }
    // wait on the report until the player continues (button, Enter or Space)
    r.nextStart = Infinity;
  }, []);

  /** Leave the round report: next round on the next bar, or the game report if no lives are left. */
  const continueRound = useCallback(() => {
    const r = rt.current, eng = engineRef.current;
    if (!r.done || r.nextStart !== Infinity || !eng || phaseRef.current !== 'playing') return;
    if (statsRef.current.lives <= 0) { endGame(); return; }
    const pos = eng.beatPosition();
    r.nextStart = r.startBeat + 4 * Math.ceil((pos - r.startBeat + 1) / 4);
  }, [endGame]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && phaseRef.current === 'playing' && rt.current.nextStart === Infinity) { e.preventDefault(); continueRound(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [continueRound]);

  // animation loop: drives the round timeline from the audio clock
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const eng = engineRef.current;
      if (eng && eng.running && phaseRef.current === 'playing' && boardRef.current) {
        const pos = eng.beatPosition();
        if (pulseRef.current) pulseRef.current.style.setProperty('--pulse', String(Math.max(0, 1 - (pos - Math.floor(pos)) * 2.2)));
        const bi = Math.floor(pos);
        if (bi !== beatRef.current) { beatRef.current = bi; setBeat(bi); }
        const r = rt.current;
        const rel = pos - r.startBeat;
        const sayEnd = INTRO_BEATS + TILES;
        if (r.done) {
          if (pos >= r.nextStart) {
            const s = statsRef.current;
            const next = s.round >= ROUNDS_PER_LEVEL ? { ...s, round: 1, level: s.level + 1 } : { ...s, round: s.round + 1 };
            statsRef.current = next; setStats(next);
            startRound(r.nextStart);
          }
        } else if (rel < INTRO_BEATS) {
          const n = INTRO_BEATS - Math.floor(Math.max(0, rel));
          if (r.lastCount !== n) { r.lastCount = n; setCount(n); eng.sfx('tick'); }
          if (rel > INTRO_BEATS - 0.6) eng.accent = true;
        } else if (rel < sayEnd) {
          if (r.step !== 'say') { r.step = 'say'; setStep('say'); }
          const idx = Math.floor(rel - INTRO_BEATS);
          if (idx !== r.lastActive) { r.lastActive = idx; setActive(idx); }
          const an = analyserRef.current;
          if (an) {
            if (!r.buf || r.buf.length !== an.fftSize) r.buf = new Float32Array(an.fftSize);
            if (rmsOf(an, r.buf) > calibRef.current) r.spoke[Math.min(TILES - 1, Math.max(0, Math.floor(rel - INTRO_BEATS + 0.2)))] = true;
          }
          if (r.winMode) sendWindows(eng, r, rel, listenerRef.current);
        } else {
          if (r.step !== 'judging') { r.step = 'judging'; setStep('judging'); setActive(-1); eng.accent = false; }
          if (r.winMode) {
            sendWindows(eng, r, rel, listenerRef.current);
            // every tile back (or 3 s past the last one for a stuck request): judge now
            if (r.win.every((w) => w !== null) || rel > sayEnd + 3 / eng.beatSec) finalize();
          } else {
            // close the recording a moment after the last beat, then judge on the final transcript
            if (!r.flushed && rel > sayEnd + 0.4) { r.flushed = true; r.gotFinal = false; speech.flush(); }
            const ready = r.flushed && r.gotFinal;
            if (r.bestCount === TILES || ready || rel > sayEnd + 4) finalize();
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [finalize, startRound, speech.flush]);

  /** Mic + recognizer setup (shared by calibration and the game). */
  const setupMic = useCallback(async (devId: string, useCloud: boolean, manual: boolean) => {
    if (!engineRef.current) engineRef.current = new BeatEngine();
    const eng = engineRef.current;
    void eng.resume();
    const pw = pronRef.current;
    if (pw) {
      if (!(await DESKTOP!.pronReady())) { setMicErr(t.desktopEngineFailed); DESKTOP!.log('pronunciation checker not ready'); return false; }
      if (!manual) pw.words = calibWords.map((c) => c.word); // the mic test words
    }
    const browser = !DESKTOP;
    const viaTrack = browser && canListenToTrack();
    if (browser && !viaTrack) speech.start(LANG, useCloud); // must start inside the tap (iOS)
    const android = IS_NATIVE || /Android/i.test(navigator.userAgent); // a second capture conflicts with the recognizer there
    if (DESKTOP || !android) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: {
          ...(devId ? { deviceId: { exact: devId } } : {}),
          echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
        } });
        streamRef.current = stream;
        const src = eng.ctx.createMediaStreamSource(stream);
        const an = eng.ctx.createAnalyser(); an.fftSize = 1024; src.connect(an); setAnalyser(an); analyserRef.current = an;
        // quiet mics: boost the voice (gain from calibration) and tame peaks before recognition
        const boost = eng.ctx.createGain(); boost.gain.value = gainRef.current; boostRef.current = boost;
        const comp = eng.ctx.createDynamicsCompressor();
        comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 8; comp.attack.value = 0.003; comp.release.value = 0.15;
        const out = eng.ctx.createMediaStreamDestination();
        src.connect(boost); boost.connect(comp); comp.connect(out);
        if (viaTrack) speech.start(LANG, useCloud, out.stream.getAudioTracks()[0]);
        navigator.mediaDevices.enumerateDevices().then((ds) => setDevices(ds.filter((d) => d.kind === 'audioinput' && d.deviceId))).catch(() => {});
        if (pw) {
          const l = new MicListener(eng.ctx, out.stream, pw as unknown as Worker, handleTranscript);
          l.threshold = Math.min(0.06, calibRef.current * gainRef.current); l.partials = true; l.manual = manual;
          await l.start(); listenerRef.current = l;
        }
      } catch {
        if (viaTrack) speech.start(LANG, useCloud); // no mic stream of our own: let the browser capture
        if (DESKTOP) { setMicErr(t.micUnavailable); return false; }
      }
    }
    return true;
  }, [calibWords, handleTranscript, speech]);

  const beginGame = useCallback(() => {
    const eng = engineRef.current!;
    statsRef.current = fresh(); setStats(fresh());
    wordStatsRef.current = {}; setWordStats([]); setRunner(null);
    if (trickRef.current) {
      // the runner judges each board as soon as the player stops speaking, so the mic works utterance by utterance
      if (listenerRef.current) listenerRef.current.manual = false;
      speech.nextWord(); listenerRef.current?.nextWord();
      phaseRef.current = 'runner'; setPhase('runner');
      return;
    }
    if (listenerRef.current) listenerRef.current.manual = true;
    pickerRef.current = makeFamilyPicker(LANG);
    eng.setMusicVolume(0.22);
    eng.start(bpmFor(diffRef.current, 1));
    phaseRef.current = 'playing'; setPhase('playing');
    startRound(0);
  }, [startRound, speech]);

  const endRunner = useCallback((r: RunnerResult) => {
    const s: Stats = { ...statsRef.current, score: r.score, level: r.level, bestPerfect: r.bestStreak, rounds: r.boards, lives: 0 };
    statsRef.current = s; setStats(s); setRunner(r);
    endGame();
  }, [endGame]);

  const openCalibration = useCallback(async () => {
    setMicErr(''); setNewRecord(false); setCalibHeard(''); setCalibResult(null);
    teardownMic();
    if (!(await setupMic(deviceId, cloud, false))) return;
    phaseRef.current = 'calibrate'; setPhase('calibrate');
  }, [teardownMic, setupMic, deviceId, cloud]);

  const startGame = useCallback(async () => {
    setMicErr(''); setNewRecord(false);
    if (!IS_NATIVE && !loadCalib()) return openCalibration(); // first time: calibrate the mic
    teardownMic();
    if (!(await setupMic(deviceId, cloud, !trickRef.current))) return;
    beginGame();
  }, [openCalibration, teardownMic, setupMic, beginGame, deviceId, cloud]);

  const finishCalibration = useCallback(() => {
    saveCalib({ threshold: calibRef.current, gain: gainRef.current, deviceId, cloud });
    setCalibHeard(''); setCalibResult(null);
    if (listenerRef.current) listenerRef.current.manual = !trickRef.current;
    beginGame(); // mic and recognizer are already running
  }, [beginGame, deviceId, cloud]);

  const quit = () => { engineRef.current?.stop(); teardownMic(); boardRef.current = null; phaseRef.current = 'menu'; setPhase('menu'); };

  useEffect(() => {
    if (speech.status !== 'denied') return;
    setMicErr(t.micDenied);
    if (phaseRef.current !== 'menu') { engineRef.current?.stop(); teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }
  }, [speech.status, teardownMic]);

  const share = async () => {
    const worst = [...wordStats].sort((a, b) => b.misses - a.misses).slice(0, 3).filter((w) => w.misses).map((w) => w.word).join(' / ');
    const url = location.origin + location.pathname;
    const text = t.shareText(stats.level, stats.score, worst, url);
    try {
      if (navigator.share) await navigator.share({ text, title: t.shareTitle });
      else { await navigator.clipboard.writeText(text); setToast(t.shareCopied); }
    } catch {
      try { await navigator.clipboard.writeText(text); setToast(t.shareCopied); } catch { /* noop */ }
    }
    setTimeout(() => setToast(''), 2200);
  };

  const micLevel = DESKTOP ? (listenerRef.current?.level ?? 0) : speech.soundLevel;
  const need = PASS_TILES[diff];

  // ---------------- screens ----------------
  if (!env) return <main className="min-h-dvh" />;

  if (!env.ok) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-6 text-center">
        <div className="panel max-w-md space-y-5">
          <Mic size={36} className="mx-auto text-[var(--amber)]" />
          <h1 className="text-xl font-semibold">{t.openInBrowser}</h1>
          <p className="leading-relaxed muted">
            {env.reason === 'inapp' && t.inApp}
            {env.reason === 'insecure' && t.insecure}
            {env.reason === 'nospeech' && t.noSpeech}
          </p>
          <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(location.href).then(() => setToast(t.linkCopied))}>{t.copyLink}</button>
          {toast && <p className="text-[var(--ok)]">{toast}</p>}
        </div>
      </main>
    );
  }

  const bpm = bpmFor(diff, stats.level);
  return (
    <main className={`relative min-h-dvh overflow-hidden select-none ${shake ? 'animate-shake' : ''}`} key={`shake-${shake}`}>
      <div ref={pulseRef} className="beat-bg pointer-events-none absolute inset-0" />
      {flash && <div key={flash.key} className={`pointer-events-none absolute inset-0 z-30 animate-flash ${flash.color === 'green' ? 'bg-[var(--ok)]' : 'bg-[var(--bad)]'}`} />}

      {/* ---------- MENU ---------- */}
      {phase === 'menu' && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-7 p-5">
          <div className="text-center">
            <Metro bpm={92} />
            <h1 className="title text-5xl sm:text-6xl mt-4">Pronunciation <span className="text-[var(--amber)]">Challenge</span></h1>
            <p className="mt-3 text-lg">{t.subtitle}</p>
            <p className="mt-1 muted">{t.tagline}</p>
          </div>

          <div className="panel w-full max-w-md space-y-3">
            <p className="label">{t.mode}</p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setTrick(false)} className={`chip ${!trick ? 'chip-on' : ''}`}>{t.modeNormal}</button>
              <button onClick={() => setTrick(true)} className={`chip ${trick ? 'chip-on' : ''}`}>{t.modeTrick}</button>
            </div>
            <p className="text-xs muted">{trick ? t.trickHint : t.needTiles(need)}</p>
            <p className="label pt-1">{t.difficulty}</p>
            <div className="grid grid-cols-3 gap-2">
              {DIFFS.map((d) => <button key={d} onClick={() => setDiff(d)} className={`chip ${d === diff ? 'chip-on' : ''}`}>{t.diff[d]}</button>)}
            </div>
          </div>

          <button onClick={startGame} className="btn-primary"><Play size={16} />{t.playNow}</button>
          {!IS_NATIVE && <button onClick={openCalibration} className="btn-link"><Mic size={15} />{t.calibrateLink}</button>}
          {micErr && <p className="panel text-[var(--bad)] text-sm text-center max-w-sm">{micErr}</p>}
          {best > 0 && <p className="muted inline-flex items-center gap-1.5"><Trophy size={15} />{t.bestScore} <b className="tabular-nums text-[var(--text)] font-semibold">{best}</b></p>}
          <p className="text-xs muted text-center max-w-sm" data-testid="engine-line">
            v{pkg.version} · {DESKTOP ? t.engineDesktop : <>{t.engineWeb} <a className="underline" href="https://github.com/mPhpMaster/pronunciation-challenge/releases/latest" target="_blank" rel="noreferrer">{t.getWindowsApp}</a></>}
          </p>
        </section>
      )}

      {/* ---------- MIC CALIBRATION ---------- */}
      {phase === 'calibrate' && (
        <Calibration
          t={t} lang={LANG} words={calibWords}
          onOtherWords={() => { const w = pickCalibWords(calibWords); setCalibWords(w); setCalibHeard(''); setCalibResult(null); if (pronRef.current) pronRef.current.words = w.map((c) => c.word); }}
          analyser={analyser} threshold={calibThr} onThreshold={setCalibThr} gain={micGain} onGain={setMicGain} heard={calibHeard} result={calibResult}
          engineLabel={DESKTOP ? t.engineDesktop : t.engineBrowser(speech.local)}
          devices={devices} deviceId={deviceId}
          onDevice={(id) => { setDeviceId(id); teardownMic(); void setupMic(id, cloud, false); }}
          showCloudToggle={!DESKTOP} cloud={cloud}
          onCloud={(v) => { setCloud(v); teardownMic(); void setupMic(deviceId, v, false); }}
          switchLabel="" onSwitchEngine={() => {}}
          onStart={finishCalibration}
          onBack={() => { teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }}
        />
      )}

      {/* ---------- DON'T READ ---------- */}
      {phase === 'runner' && (
        <ColorRunner
          t={t} difficulty={diff}
          listen={(h) => { runnerListen.current = h; }}
          onNextBoard={(words) => { if (pronRef.current) pronRef.current.words = words; speech.nextWord(); listenerRef.current?.nextWord(); }}
          getLevel={() => (DESKTOP || analyserRef.current ? (listenerRef.current?.level ?? micLevelOf(analyserRef.current)) : speech.soundLevel)}
          sfx={(k) => engineRef.current?.sfx(k)}
          onEnd={endRunner}
          onQuit={quit}
          debug={env.debug}
        />
      )}

      {/* ---------- PLAYING ---------- */}
      {phase === 'playing' && board && (
        <section className="relative z-10 min-h-dvh flex flex-col p-3 sm:p-6">
          <header className="flex items-center justify-between gap-2">
            <div className="hud text-[var(--bad)]" aria-label={t.lives}>
              {Array.from({ length: LIVES }).map((_, i) => <Heart key={i} size={18} fill={i < stats.lives ? 'currentColor' : 'none'} className={i < stats.lives ? '' : 'opacity-40 text-[var(--muted)]'} />)}
            </div>
            <div className="hud flex-col !gap-1 !py-1.5 text-center">
              <div className="text-xl font-semibold tabular-nums leading-none">{stats.score}</div>
              <Metro beat={beat} size="sm" />
            </div>
            <button onClick={quit} className="hud muted hover:text-[var(--text)]" aria-label={t.quit}><X size={18} /></button>
          </header>

          <div className="flex items-center justify-center gap-3 mt-4 text-xs muted" aria-label={t.rounds}>
            <span>{t.level} {stats.level} · {bpm} BPM</span>
            <span className="flex gap-1.5">
              {Array.from({ length: ROUNDS_PER_LEVEL }).map((_, i) => (
                <span key={i} className={`h-1.5 w-6 rounded-full ${i + 1 < stats.round ? 'bg-[var(--ok)]' : i + 1 === stats.round ? 'bg-[var(--amber)]' : 'bg-[var(--line)]'}`} />
              ))}
            </span>
          </div>

          <div className="flex-1 flex flex-col items-center justify-center gap-5">
            <div key={board.key} className="grid grid-cols-4 gap-2 sm:gap-3 w-full max-w-2xl animate-fade">
              {board.seq.map((ci, i) => {
                const card = board.cards[ci];
                const hit = hits[i];
                const cls = step === 'result' ? (hit ? 'tile-hit' : 'tile-miss') : i === active ? 'tile-active' : hit ? 'tile-hit' : '';
                return (
                  <div key={i} data-testid="tile" data-word={card.word} className={`tile aspect-square ${cls}`}>
                    <span className="emoji text-[2.5rem] sm:text-6xl leading-none">{card.emoji}</span>
                    {(board.labels || step === 'result') && <span className="mt-1.5 text-xs sm:text-base font-medium">{card.word}</span>}
                  </div>
                );
              })}
            </div>

            <div className="min-h-[5.5rem] text-center w-full">
              {step === 'intro' && <div className="title text-6xl tabular-nums text-[var(--amber)]">{count}</div>}
              {step === 'say' && <div className="text-3xl font-semibold text-[var(--amber)]">{t.sayNow}</div>}
              {step === 'judging' && <div className="text-xl muted">{t.judging}</div>}
              {step === 'result' && verdict && (
                <div className="animate-fade">
                  <div className={`text-3xl font-semibold ${verdict.pass ? 'text-[var(--ok)]' : 'text-[var(--bad)]'}`}>{verdict.count === TILES ? t.perfect : verdict.pass ? t.passed : t.failed}</div>
                  <div className="mt-1 muted">
                    {t.score(verdict.count, TILES)}{verdict.onBeat !== null && <> · {t.onBeat(verdict.onBeat, TILES)}</>}
                    {' · '}{t.accuracy} {Math.round(verdict.tiles.reduce((a, x) => a + x.acc, 0) / TILES)}%
                  </div>
                  <RoundReport tiles={verdict.tiles} t={t} />
                  <button onClick={continueRound} className="btn-primary mt-3" data-testid="continue" autoFocus>
                    <Play size={16} />{stats.lives <= 0 ? t.seeGameReport : t.next}
                  </button>
                </div>
              )}
              {step !== 'intro' && step !== 'result' && liveHeard && <p className="mt-1 muted text-sm">{t.heard} {liveHeard}</p>}
            </div>
          </div>

          <footer className="space-y-1">
            <Waveform analyser={analyser} level={micLevel} active={step === 'say'} getLevel={IS_NATIVE ? nativeLevel : undefined} />
            <div className="flex items-center justify-center gap-1.5 text-xs muted">
              <Mic size={13} />{DESKTOP ? t.footDesktop : speech.status === 'listening' || speech.status === 'restarting' ? t.footListening(speech.local) : t.footStarting}
            </div>
            {env.debug && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); applyTranscript(debugText, true); setDebugText(''); }}>
                <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2" placeholder="debug: type what you'd say" />
              </form>
            )}
          </footer>
        </section>
      )}

      {/* ---------- GAME OVER ---------- */}
      {phase === 'over' && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-5 p-5 text-center">
          <h2 className="title text-5xl">{t.gameOver}</h2>
          {newRecord && <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--amber)] text-[var(--amber)] px-3 py-1 text-sm font-medium"><Trophy size={15} />{t.newRecord}</div>}
          <div className="grid grid-cols-3 gap-3 w-full max-w-md">
            <div className="stat"><div className="stat-n text-[var(--amber)]">{stats.score}</div><div className="stat-l">{t.points}</div></div>
            <div className="stat"><div className="stat-n">{stats.level}</div><div className="stat-l">{t.level}</div></div>
            <div className="stat"><div className="stat-n">{stats.bestPerfect}</div><div className="stat-l">{runner ? t.bestStreak : t.perfectStreak}</div></div>
          </div>
          {runner ? (
            <>
              <p className="label">{t.runnerReport}</p>
              <RunnerSummary rows={runner.rows} t={t} />
              <RunnerColorReport rows={runner.rows} t={t} />
              <RunnerMistakes rows={runner.rows} t={t} />
            </>
          ) : <GameReport stats={wordStats} t={t} />}
          <div className="flex flex-wrap justify-center gap-3">
            <button onClick={startGame} className="btn-primary"><Rotate size={16} />{t.playAgain}</button>
            <button onClick={share} className="btn-secondary"><Share size={16} />{t.challenge}</button>
            <button onClick={() => { phaseRef.current = 'menu'; setPhase('menu'); }} className="btn-secondary">{t.menu}</button>
            {!IS_NATIVE && <button onClick={openCalibration} className="btn-secondary"><Mic size={16} />{t.micButton}</button>}
          </div>
          {toast && <p className="text-[var(--ok)] text-sm">{toast}</p>}
        </section>
      )}
    </main>
  );
}

let levelBuf: Float32Array | null = null;
/** 0..1 level from an analyser (browser runner meter). */
function micLevelOf(an: AnalyserNode | null): number {
  if (!an) return 0;
  if (!levelBuf || levelBuf.length !== an.fftSize) levelBuf = new Float32Array(an.fftSize);
  return Math.min(1, rmsOf(an, levelBuf) * 8);
}

const errColor = (err: number) => (err <= 20 ? 'text-[var(--ok)]' : err <= 50 ? 'text-[var(--amber)]' : 'text-[var(--bad)]');

/** Table of the round's 8 tiles: word, what was heard, error %. */
function RoundReport({ tiles, t }: { tiles: TileReport[]; t: Strings }) {
  return (
    <div className="panel mt-3 w-full max-w-md mx-auto text-sm text-start">
      <p className="label mb-2">{t.roundReport}</p>
      <table className="w-full">
        <thead><tr className="muted text-xs"><th className="text-start font-normal">{t.colWord}</th><th className="text-start font-normal">{t.colHeard}</th><th className="text-end font-normal">{t.colError}</th></tr></thead>
        <tbody>
          {tiles.map((x, i) => (
            <tr key={i} className="border-t border-[var(--line)]">
              <td className="py-1"><button onClick={() => speak(x.word)} className="inline-flex items-center gap-1.5"><span className="emoji">{x.emoji}</span><span>{x.word}</span></button></td>
              <td className={`py-1 ${x.ok ? 'muted' : 'text-[var(--bad)]'}`}>{x.ok ? '✓' : x.heard || t.nothingHeard}</td>
              <td className={`py-1 text-end tabular-nums ${errColor(100 - x.acc)}`}>{100 - x.acc}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Whole game, worst words first: tries, misses, average error %, and what the word was heard as. */
function GameReport({ stats, t }: { stats: WordStat[]; t: Strings }) {
  if (!stats.length) return null;
  const tries = stats.reduce((a, w) => a + w.tries, 0);
  const acc = Math.round(stats.reduce((a, w) => a + w.accSum, 0) / Math.max(1, tries));
  const misses = stats.reduce((a, w) => a + w.misses, 0);
  const rows = [...stats].sort((a, b) => (b.tries * 100 - b.accSum) / b.tries - (a.tries * 100 - a.accSum) / a.tries);
  return (
    <div className="panel w-full max-w-md text-sm text-start">
      <p className="label mb-1">{t.gameReport}</p>
      <p className="mb-2">{t.accuracy}: <span className="font-semibold tabular-nums">{acc}%</span> · {t.colMisses}: <span className="font-semibold tabular-nums">{misses}/{tries}</span></p>
      <table className="w-full">
        <thead><tr className="muted text-xs">
          <th className="text-start font-normal">{t.colWord}</th><th className="font-normal">{t.colTries}</th><th className="font-normal">{t.colMisses}</th>
          <th className="font-normal">{t.colError}</th><th className="text-start font-normal">{t.colHeard}</th>
        </tr></thead>
        <tbody>
          {rows.map((w) => {
            const err = Math.round(100 - w.accSum / w.tries);
            const top = Object.entries(w.heard).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([h, n]) => `${h === '∅' ? t.nothingHeard : h}${n > 1 ? ` ×${n}` : ''}`).join(', ');
            return (
              <tr key={w.word} className="border-t border-[var(--line)]">
                <td className="py-1"><button onClick={() => speak(w.word)} className="inline-flex items-center gap-1.5"><span className="emoji">{w.emoji}</span><span>{w.word}</span></button></td>
                <td className="py-1 text-center tabular-nums">{w.tries}</td>
                <td className={`py-1 text-center tabular-nums ${w.misses ? 'text-[var(--bad)]' : 'muted'}`}>{w.misses}</td>
                <td className={`py-1 text-center tabular-nums ${errColor(err)}`}>{err}%</td>
                <td className="py-1 muted text-xs">{w.misses ? top : '✓'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-xs muted inline-flex items-center gap-1"><Volume size={12} />{t.tapToHear}</p>
    </div>
  );
}

/** "Don't read": only the boards the player missed, so the list stays short. */
function RunnerMistakes({ rows, t }: { rows: RunnerRow[]; t: Strings }) {
  const bad = rows.filter((r) => r.outcome !== 'pass');
  if (!bad.length) return <p className="text-[var(--ok)]">{t.noMistakes}</p>;
  return (<><p className="label">{t.missedBoards(bad.length)}</p><RunnerTable rows={bad} t={t} /></>);
}
