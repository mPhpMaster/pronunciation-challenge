'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BeatEngine } from '../lib/audio';
import {
  INTRO_BEATS, IN_APP_BROWSER, cardsHeard, LIVES, PASS_TILES, ROUNDS_PER_LEVEL, TILES, bpmFor, judge, makeFamilyPicker, makeRound, roundPoints,
  type Card, type Difficulty,
} from '../lib/game';
import { FAMILIES, LANGS, RUNNER_COLORS } from '../lib/sets';
import ColorRunner, { type RunnerResult } from './ColorRunner';
import { STRINGS } from '../lib/i18n';
import { IS_NATIVE, nativeLevel } from '../lib/nativeSpeech';
import { DESKTOP, DesktopWhisperWorker, PRON_LANGS, pronPick } from '../lib/desktopWhisper';
import { canListenToTrack, isSpeechSupported, prepareOnDevice, useSpeechGame } from '../hooks/useSpeechGame';
import { useWhisperModel, WHISPER_MODELS } from '../hooks/useWhisperModel';
import { WhisperListener } from '../lib/whisperListener';
import { loadCalib, rmsOf, saveCalib } from '../lib/calibration';
import Waveform from './Waveform';
import Calibration from './Calibration';
import Metro from './Metro';
import { Heart, Mic, Play, Rotate, Share, Trophy, Volume, X } from './Icons';

type Phase = 'menu' | 'calibrate' | 'playing' | 'runner' | 'over';
type Engine = 'whisper' | 'browser';
type Step = 'intro' | 'say' | 'judging' | 'result';
interface Stats { score: number; lives: number; level: number; round: number; perfect: number; bestPerfect: number; rounds: number }
interface Board { cards: Card[]; seq: number[]; labels: boolean; key: number }
interface Verdict { pass: boolean; count: number; onBeat: number | null; heard: string }

const DIFFS: Difficulty[] = ['easy', 'medium', 'hard'];
const fresh = (): Stats => ({ score: 0, lives: LIVES, level: 1, round: 1, perfect: 0, bestPerfect: 0, rounds: 0 });
const mb = (b: number) => (b / 1048576).toFixed(1);

/** Whisper prompt for the runner: every color name, so it expects them. */
const runnerPrompt = (lang: string) => (RUNNER_COLORS[lang] ?? RUNNER_COLORS['en-US']).map((c) => c.card.word).join(', ') + '.';

/** 3 words from a random family of the language, for the mic test (not the same family twice in a row). */
function pickCalibWords(lang: string, prev?: Card[]): Card[] {
  const fams = FAMILIES.filter((f) => f.lang === lang && f.cards.length >= 3 && f.cards !== prev && !(prev && f.cards.includes(prev[0])));
  const fam = fams[Math.floor(Math.random() * fams.length)] ?? FAMILIES.find((f) => f.lang === lang)!;
  return fam.cards.slice(0, 3);
}

function speak(text: string, lang: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang; u.rate = 0.85;
  const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-').startsWith(lang.slice(0, 2)));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

/** Windows app per-beat judging: tile i is right only if its own window names the tile's word. */
function windowHits(b: { seq: number[]; cards: Card[] }, win: (string | null)[], lang: string): boolean[] {
  return b.seq.map((ci, i) => !!win[i] && cardsHeard(win[i]!, b.cards, lang).includes(ci));
}

/** Send each tile's audio as soon as its beat (plus a short tail) is over. */
function sendWindows(eng: BeatEngine, r: { startBeat: number; sent: boolean[] }, rel: number, listener: WhisperListener | null) {
  if (!listener) return;
  for (let i = 0; i < TILES; i++) {
    if (r.sent[i] || rel < INTRO_BEATS + i + 1.2) continue;
    r.sent[i] = true;
    const beat = r.startBeat + INTRO_BEATS + i;
    listener.sendWindow(i, eng.timeOfBeat(beat - 0.15), eng.timeOfBeat(beat + 1.15), eng.timeOfBeat(beat), eng.timeOfBeat(beat + 1));
  }
}

export default function Game() {
  const [env, setEnv] = useState<{ ok: boolean; reason?: 'inapp' | 'insecure' | 'nospeech'; webSpeech: boolean; webgpu: boolean; debug: boolean } | null>(null);
  const [phase, setPhase] = useState<Phase>('menu');
  const [langIdx, setLangIdx] = useState(0);
  const [diff, setDiff] = useState<Difficulty>('medium');
  const [trick, setTrick] = useState(false);
  const trickRef = useRef(trick); trickRef.current = trick;
  /** the runner's transcript handler while it is on screen */
  const runnerListen = useRef<((text: string, isFinal: boolean) => void) | null>(null);
  const [engine, setEngine] = useState<Engine>('browser');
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
  const [missed, setMissed] = useState<Card[][]>([]);
  const [best, setBest] = useState(0);
  const [newRecord, setNewRecord] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [micErr, setMicErr] = useState('');
  const [toast, setToast] = useState('');
  const [skipPreload, setSkipPreload] = useState(false);
  const [debugText, setDebugText] = useState('');
  const [calibThr, setCalibThr] = useState(0.01);
  const [micGain, setMicGain] = useState(1);
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [cloud, setCloud] = useState(false);
  const [calibHeard, setCalibHeard] = useState('');
  const [calibWords, setCalibWords] = useState<Card[]>(() => pickCalibWords(LANGS[0].lang));

  const L = LANGS[langIdx];
  const t = STRINGS[L.ui];
  const isEnglish = L.lang.startsWith('en');
  const whisperCfg = isEnglish ? (env?.webgpu ? WHISPER_MODELS.en : WHISPER_MODELS.enLite) : L.ui === 'ko' ? WHISPER_MODELS.ko : WHISPER_MODELS.ar;
  const model = useWhisperModel(whisperCfg.id);

  const engineRef = useRef<BeatEngine | null>(null);
  const phaseRef = useRef<Phase>('menu');
  const statsRef = useRef<Stats>(fresh());
  const boardRef = useRef<Board | null>(null);
  const pickerRef = useRef<ReturnType<typeof makeFamilyPicker> | null>(null);
  const cardsRef = useRef<Card[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const listenerRef = useRef<WhisperListener | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const pulseRef = useRef<HTMLDivElement>(null);
  const calibRef = useRef(0.01);
  const gainRef = useRef(1);
  const boostRef = useRef<GainNode | null>(null);
  const langRef = useRef(L.lang); langRef.current = L.lang;
  const diffRef = useRef(diff); diffRef.current = diff;
  const engineKindRef = useRef(engine); engineKindRef.current = engine;
  /** Windows app: whisper.cpp on this PC (see electron/main.js) */
  const desktopRef = useRef<DesktopWhisperWorker | null>(null);
  if (DESKTOP && !desktopRef.current) desktopRef.current = new DesktopWhisperWorker();
  const missedRef = useRef<Card[][]>([]);
  // per-round runtime
  const rt = useRef({
    startBeat: 0, step: 'intro' as Step, finals: '', best: '', bestCount: 0, flushed: false, gotFinal: false,
    spoke: new Array<boolean>(TILES).fill(false), nextStart: 0, done: false, buf: null as Float32Array | null, lastActive: -2, lastCount: -1,
    /** Windows app: each tile is transcribed on its own (null = not back yet) */
    winMode: false, win: new Array<string | null>(TILES).fill(null), sent: new Array<boolean>(TILES).fill(false),
  });

  // ---- environment checks (client only) ----
  useEffect(() => {
    const webSpeech = !DESKTOP && isSpeechSupported(); // Electron has the API but it never returns text
    const debug = new URLSearchParams(location.search).has('debug');
    let reason: 'inapp' | 'insecure' | 'nospeech' | undefined;
    if (!window.isSecureContext) reason = 'insecure';
    else if (!IS_NATIVE && IN_APP_BROWSER.test(navigator.userAgent)) reason = 'inapp';
    else if (!navigator.mediaDevices?.getUserMedia && !webSpeech) reason = 'nospeech';
    const finish = (webgpu: boolean) => {
      setEnv({ ok: !reason, reason, webSpeech, webgpu, debug });
      // The browser recognizer streams words live (best for 8 words on a beat); Whisper is the fallback.
      setEngine(webSpeech ? 'browser' : 'whisper');
      if (DESKTOP) setSkipPreload(true); // the Windows app has its own Whisper, nothing to download
    };
    const gpu = (navigator as any).gpu;
    if (gpu?.requestAdapter) Promise.race([gpu.requestAdapter(), new Promise((r) => setTimeout(() => r(null), 1500))]).then((a) => finish(!!a), () => finish(false));
    else finish(false);
    const c = loadCalib();
    if (c) { setCalibThr(c.threshold); setMicGain(c.gain); setDeviceId(c.deviceId || ''); setCloud(!!c.cloud); }
    setBest(Number(localStorage.getItem('pc_best2') || 0));
    const saved = LANGS.findIndex((l) => l.lang === localStorage.getItem('pc_lang'));
    if (saved >= 0) setLangIdx(saved);
  }, []);

  // the interface follows the chosen language (direction too), and the choice is remembered
  useEffect(() => {
    document.documentElement.lang = L.ui;
    document.documentElement.dir = t.dir;
    try { localStorage.setItem('pc_lang', L.lang); } catch { /* ignore */ }
    setCalibWords(pickCalibWords(L.lang));
  }, [L.lang, L.ui, t.dir]);

  // Chrome on-device speech pack: download on the first tap (needs user activation).
  useEffect(() => {
    if (!env?.ok || !env.webSpeech) return;
    const go = () => { void prepareOnDevice(L.lang); };
    window.addEventListener('pointerdown', go, { once: true });
    return () => window.removeEventListener('pointerdown', go);
  }, [env, L.lang]);

  // Whisper model preload when it is the chosen engine.
  useEffect(() => { if (env?.ok && engine === 'whisper' && !DESKTOP) model.load(); }, [env, engine, model.load]);
  // Windows app: start the recognizer for the chosen language while the menu is showing
  useEffect(() => { if (DESKTOP) void DESKTOP.ensure(L.whisper); }, [L.whisper]);
  // The recognizers listen to the boosted mic, so the Whisper voice threshold is scaled by the same gain.
  useEffect(() => {
    calibRef.current = calibThr; gainRef.current = micGain;
    if (boostRef.current) boostRef.current.gain.value = micGain;
    if (listenerRef.current) listenerRef.current.threshold = Math.min(0.06, calibThr * micGain);
  }, [calibThr, micGain]);

  // ---- transcript handling ----
  const applyTranscript = useCallback((text: string, isFinal: boolean) => {
    const b = boardRef.current, r = rt.current;
    if (!b || r.done) return;
    let bestText = r.best, bestCount = r.bestCount;
    for (const alt of text.split(' | ')) {
      const cand = (r.finals + ' ' + alt).trim();
      const j = judge(cand, b.seq, b.cards, langRef.current);
      if (j.count > bestCount || (j.count === bestCount && !bestText)) { bestCount = j.count; bestText = cand; }
    }
    if (isFinal) { r.finals = bestText || (r.finals + ' ' + text.split(' | ')[0]).trim(); r.gotFinal = true; }
    r.best = bestText; r.bestCount = bestCount;
    setLiveHeard((r.finals && !isFinal ? r.finals + ' ' : '') + (isFinal ? r.finals : text.split(' | ')[0]));
    setHits(judge(bestText, b.seq, b.cards, langRef.current).hits);
  }, []);

  /** Windows app: one tile's own transcript came back. The tile counts only if its word is in it. */
  const handleWindow = useCallback((idx: number, text: string) => {
    const b = boardRef.current, r = rt.current;
    if (!b || r.done || !r.winMode || phaseRef.current !== 'playing') return;
    r.win[idx] = text;
    const hits = windowHits(b, r.win, langRef.current);
    r.bestCount = hits.filter(Boolean).length;
    r.best = r.win.map((w) => w || '·').join(' ');
    setHits(hits);
    setLiveHeard(r.win.filter((w) => w !== null).map((w) => w || '…').join(' '));
  }, []);

  /**
   * Windows app, English and Korean: one beat's audio goes to the pronunciation checker, which
   * compares the sounds with each word of the round (cat / hat / bat). Whisper only if it fails.
   */
  const handleWindowAudio = useCallback((idx: number, audio: Float32Array) => {
    const b = boardRef.current, listener = listenerRef.current;
    const lang = PRON_LANGS[langRef.current];
    const api = DESKTOP;
    if (!b || !lang || !api?.pronMatch) { listener?.transcribeWindow(idx, audio); return; }
    const key = b.key, words = b.cards.map((c) => c.word);
    api.pronMatch(audio, lang, words).then((m) => {
      if (boardRef.current?.key !== key) return;
      if (m.error) { api.log(`pron error ${m.error}: using Whisper`); listener?.transcribeWindow(idx, audio); return; }
      const said = pronPick(words, m);
      api.log(`pron tile ${idx} want "${words[b.seq[idx]]}" -> "${said}" post ${m.post?.join(',')} gap ${m.gap?.join(',')} voiced ${m.voiced} (${m.ms} ms)`);
      handleWindow(idx, said);
    }).catch((e) => { api.log('pron failed ' + e); listener?.transcribeWindow(idx, audio); });
  }, [handleWindow]);

  const handleTranscript = useCallback((text: string, isFinal: boolean) => {
    if (phaseRef.current === 'calibrate') { if (text) setCalibHeard(text.split(' | ')[0]); return; }
    if (phaseRef.current === 'runner') { runnerListen.current?.(text, isFinal); return; }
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
    const winMode = !!DESKTOP && engineKindRef.current === 'whisper' && !!listenerRef.current;
    rt.current = { ...rt.current, startBeat, step: 'intro', finals: '', best: '', bestCount: 0, flushed: false, gotFinal: false, spoke: new Array<boolean>(TILES).fill(false), nextStart: 0, done: false, lastActive: -2, lastCount: -1,
      winMode, win: new Array<string | null>(TILES).fill(null), sent: new Array<boolean>(TILES).fill(false) };
    if (listenerRef.current) {
      listenerRef.current.onWindow = handleWindow;
      listenerRef.current.onWindowAudio = winMode && PRON_LANGS[langRef.current] && DESKTOP?.pronMatch ? handleWindowAudio : null;
    }
    setStep('intro'); setCount(INTRO_BEATS); setActive(-1); setHits([]); setVerdict(null); setLiveHeard('');
    speech.nextWord(); listenerRef.current?.nextWord();
    // tell Whisper which words this round is about, so it does not drift to other words
    if (desktopRef.current) desktopRef.current.prompt = cards.map((c) => c.word).join(', ') + '.';
    const eng = engineRef.current!;
    eng.accent = false;
    const bpm = bpmFor(diffRef.current, s.level);
    if (bpm !== eng.bpm) eng.setBpm(bpm);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const teardownMic = useCallback(() => {
    speech.stop();
    listenerRef.current?.stop(); listenerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    setAnalyser(null); analyserRef.current = null; boostRef.current = null;
  }, [speech]);

  const endGame = useCallback(() => {
    phaseRef.current = 'over'; setPhase('over');
    engineRef.current?.stop();
    teardownMic();
    const s = statsRef.current;
    const prevBest = Number(localStorage.getItem('pc_best2') || 0);
    if (s.score > prevBest) {
      localStorage.setItem('pc_best2', String(s.score)); setBest(s.score);
      if (prevBest > 0) { setNewRecord(true); engineRef.current?.sfx('record'); }
    }
  }, [teardownMic]);

  const finalize = useCallback((rel: number) => {
    const b = boardRef.current!, r = rt.current, eng = engineRef.current!;
    r.done = true; r.step = 'result'; eng.accent = false;
    const j = r.winMode ? (() => { const hits = windowHits(b, r.win, langRef.current); return { hits, count: hits.filter(Boolean).length }; })()
      : judge(r.best, b.seq, b.cards, langRef.current);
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
    setHits(j.hits); setVerdict({ pass, count: j.count, onBeat, heard: r.best }); setStep('result'); setActive(-1);
    if (pass) { eng.sfx(j.count === TILES ? 'record' : 'correct'); setFlash({ color: 'green', key: Date.now() }); }
    else {
      eng.sfx('wrong'); setFlash({ color: 'red', key: Date.now() }); setShake((x) => x + 1);
      if (navigator.vibrate) navigator.vibrate(120);
      if (!missedRef.current.includes(b.cards)) { missedRef.current = [...missedRef.current, b.cards]; setMissed(missedRef.current); }
    }
    r.nextStart = r.startBeat + 4 * Math.ceil((rel + 1.5) / 4);
  }, []);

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
            if (s.lives <= 0) endGame();
            else {
              const next = s.round >= ROUNDS_PER_LEVEL ? { ...s, round: 1, level: s.level + 1 } : { ...s, round: s.round + 1 };
              statsRef.current = next; setStats(next);
              startRound(r.nextStart);
            }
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
          const whisper = engineKindRef.current === 'whisper';
          if (r.winMode) {
            sendWindows(eng, r, rel, listenerRef.current);
            // every tile back (or 3 s past the last one for a stuck request): judge now
            if (r.win.every((w) => w !== null) || rel > sayEnd + 3 / eng.beatSec) finalize(rel);
            raf = requestAnimationFrame(loop);
            return;
          }
          // close the recording a moment after the last beat, then judge on the final transcript
          if (!r.flushed && rel > sayEnd + 0.4) {
            r.flushed = true; r.gotFinal = false;
            if (whisper) listenerRef.current?.flush(); else speech.flush();
          }
          const ready = r.flushed && r.gotFinal;
          if (r.bestCount === TILES || ready || rel > sayEnd + (whisper ? 15 : 4)) finalize(rel);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [endGame, finalize, startRound, speech.flush]);

  /** Mic + recognizer setup (shared by calibration and the round). */
  const setupMic = useCallback(async (devId: string, useCloud: boolean, manual: boolean) => {
    if (!engineRef.current) engineRef.current = new BeatEngine();
    const eng = engineRef.current;
    void eng.resume();
    // Chrome can recognize from a track we provide: wait for the mic so it gets the boosted signal.
    const dw = desktopRef.current;
    if (dw) {
      dw.lang = L.whisper;
      if (!manual) dw.prompt = calibWords.map((c) => c.word).join(', ') + '.'; // the mic test words
      if (trickRef.current && phaseRef.current !== 'calibrate') dw.prompt = runnerPrompt(L.lang);
      const st = await DESKTOP!.ensure(dw.lang);
      if (!st.ok) { setMicErr(t.desktopEngineFailed); DESKTOP!.log('ensure failed ' + st.error); return false; }
    }
    const viaTrack = engine === 'browser' && canListenToTrack();
    if (engine === 'browser' && !viaTrack) speech.start(L.lang, useCloud); // must start inside the tap (iOS)
    const android = IS_NATIVE || /Android/i.test(navigator.userAgent); // second capture conflicts with the recognizer there
    if (engine === 'whisper' || !android) {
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
        if (viaTrack) speech.start(L.lang, useCloud, out.stream.getAudioTracks()[0]);
        navigator.mediaDevices.enumerateDevices().then((ds) => setDevices(ds.filter((d) => d.kind === 'audioinput' && d.deviceId))).catch(() => {});
        const worker = (dw as unknown as Worker | null) ?? model.worker.current;
        if (engine === 'whisper' && worker) {
          const l = new WhisperListener(eng.ctx, out.stream, worker, handleTranscript, whisperCfg.id, whisperCfg.language);
          l.threshold = Math.min(0.06, calibRef.current * gainRef.current); l.partials = false; l.manual = manual;
          await l.start(); listenerRef.current = l;
        }
      } catch {
        if (viaTrack) speech.start(L.lang, useCloud); // no mic stream of our own: let the browser capture
        if (engine === 'whisper') { setMicErr(t.micUnavailable); return false; }
      }
    }
    return true;
  }, [engine, L.lang, L.whisper, t, calibWords, handleTranscript, model.worker, speech, whisperCfg]);

  const beginGame = useCallback(() => {
    const eng = engineRef.current!;
    statsRef.current = fresh(); setStats(fresh());
    missedRef.current = []; setMissed([]);
    if (trickRef.current) {
      // the runner judges each board as soon as the player stops speaking, so the recognizer works word by word
      if (listenerRef.current) listenerRef.current.manual = false;
      if (desktopRef.current) desktopRef.current.prompt = runnerPrompt(langRef.current);
      speech.nextWord(); listenerRef.current?.nextWord();
      phaseRef.current = 'runner'; setPhase('runner');
      return;
    }
    if (listenerRef.current) listenerRef.current.manual = true;
    pickerRef.current = makeFamilyPicker(langRef.current);
    eng.setMusicVolume(0.22); // keep the beat under the voice so recognition hears the player
    eng.start(bpmFor(diffRef.current, 1));
    phaseRef.current = 'playing'; setPhase('playing');
    startRound(0);
  }, [startRound, speech]);

  const endRunner = useCallback((r: RunnerResult) => {
    const s: Stats = { ...statsRef.current, score: r.score, level: r.level, bestPerfect: r.bestStreak, rounds: r.boards, lives: 0 };
    statsRef.current = s; setStats(s);
    endGame();
  }, [endGame]);

  const openCalibration = useCallback(async () => {
    setMicErr(''); setNewRecord(false); setCalibHeard('');
    teardownMic();
    if (!(await setupMic(deviceId, cloud, false))) return;
    phaseRef.current = 'calibrate'; setPhase('calibrate');
  }, [teardownMic, setupMic, deviceId, cloud]);

  const startGame = useCallback(async () => {
    setMicErr(''); setNewRecord(false);
    if (!IS_NATIVE && !loadCalib()) return openCalibration(); // first time: calibrate the mic (the app uses the phone's recognizer directly)
    teardownMic();
    if (!(await setupMic(deviceId, cloud, !trickRef.current))) return;
    beginGame();
  }, [openCalibration, teardownMic, setupMic, beginGame, deviceId, cloud]);

  const finishCalibration = useCallback(() => {
    saveCalib({ threshold: calibRef.current, gain: gainRef.current, deviceId, cloud });
    setCalibHeard('');
    beginGame(); // mic and recognizer are already running
  }, [beginGame, deviceId, cloud]);

  const quit = () => { engineRef.current?.stop(); teardownMic(); boardRef.current = null; phaseRef.current = 'menu'; setPhase('menu'); };

  useEffect(() => {
    if (speech.status !== 'denied') return;
    setMicErr(t.micDenied);
    if (phaseRef.current !== 'menu') { engineRef.current?.stop(); teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }
  }, [speech.status, teardownMic]); // eslint-disable-line react-hooks/exhaustive-deps

  const share = async () => {
    const words = missed.length ? missed[missed.length - 1].map((c) => c.word).join(' / ') : '';
    const url = location.origin + location.pathname;
    const text = t.shareText(stats.level, stats.score, words, url);
    try {
      if (navigator.share) await navigator.share({ text, title: t.shareTitle });
      else { await navigator.clipboard.writeText(text); setToast(t.shareCopied); }
    } catch {
      try { await navigator.clipboard.writeText(text); setToast(t.shareCopied); } catch { /* noop */ }
    }
    setTimeout(() => setToast(''), 2200);
  };

  const needsPreload = engine === 'whisper' && model.state !== 'ready' && !skipPreload;
  const pct = model.progress.total ? Math.min(100, (model.progress.loaded / model.progress.total) * 100) : 0;
  const micLevel = engine === 'whisper' ? (listenerRef.current?.level ?? 0) : speech.soundLevel;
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

      {/* ---------- PRELOADER ---------- */}
      {phase === 'menu' && needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-5 p-6 text-center">
          <Metro bpm={92} />
          <h2 className="text-2xl font-semibold">{t.preloadTitle}</h2>
          <p className="muted max-w-sm">{t.preloadText}</p>
          <div className="w-full max-w-sm">
            <div className="h-2 rounded-full bg-[var(--surface-2)] overflow-hidden" dir="ltr">
              <div className="h-full bg-[var(--amber)] transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-2 text-sm muted tabular-nums" dir="ltr">
              {model.state === 'error' ? '' : pct >= 99.9 ? 'Warming up…' : model.progress.total ? `${mb(model.progress.loaded)} / ${mb(model.progress.total)} MB` : 'Connecting…'}
            </div>
          </div>
          {model.state === 'error' && <p className="text-[var(--bad)] text-sm max-w-sm">{t.preloadError}</p>}
          {env.webSpeech && <button className="btn-link" onClick={() => { setSkipPreload(true); setEngine('browser'); }}>{t.playWithBrowser}</button>}
        </section>
      )}

      {/* ---------- MENU ---------- */}
      {phase === 'menu' && !needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-7 p-5">
          <div className="text-center">
            <Metro bpm={92} />
            <h1 className="title text-5xl sm:text-6xl mt-4" dir="ltr">Pronunciation <span className="text-[var(--amber)]">Challenge</span></h1>
            <p className="mt-3 text-lg">{t.subtitle}</p>
            <p className="mt-1 muted">{t.tagline}</p>
          </div>

          <div className="panel w-full max-w-md space-y-3">
            <p className="label">{t.wordsLang}</p>
            <div className="grid grid-cols-3 gap-2">
              {LANGS.map((l, i) => (
                <button key={l.lang} onClick={() => setLangIdx(i)} className={`chip ${i === langIdx ? 'chip-on' : ''}`}>{l.label}</button>
              ))}
            </div>
            <p className="label pt-1">{t.difficulty}</p>
            <div className="grid grid-cols-3 gap-2">
              {DIFFS.map((d) => <button key={d} onClick={() => setDiff(d)} className={`chip ${d === diff ? 'chip-on' : ''}`}>{t.diff[d]}</button>)}
            </div>
            <p className="text-xs muted">{t.needTiles(need)}</p>
            <p className="label pt-1">{t.mode}</p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setTrick(false)} className={`chip ${!trick ? 'chip-on' : ''}`}>{t.modeNormal}</button>
              <button onClick={() => setTrick(true)} className={`chip ${trick ? 'chip-on' : ''}`}>{t.modeTrick}</button>
            </div>
            {trick && <p className="text-xs muted">{t.trickHint}</p>}
            {!IS_NATIVE && !DESKTOP && <>
            <p className="label pt-1">{t.engine}</p>
            <div className="grid grid-cols-2 gap-2">
              <button disabled={!env.webSpeech} className={`chip ${engine === 'browser' ? 'chip-on' : ''} ${!env.webSpeech ? 'opacity-40' : ''}`} onClick={() => setEngine('browser')}>{t.browserEngine}</button>
              <button className={`chip ${engine === 'whisper' ? 'chip-on' : ''}`} onClick={() => { setEngine('whisper'); setSkipPreload(false); }}>
                Whisper AI {model.state === 'ready' ? '✓' : ''}
              </button>
            </div>
            </>}
          </div>

          <button onClick={startGame} className="btn-primary"><Play size={16} className="rtl:-scale-x-100" />{t.playNow}</button>
          {!IS_NATIVE && <button onClick={openCalibration} className="btn-link"><Mic size={15} />{t.calibrateLink}</button>}
          {micErr && <p className="panel text-[var(--bad)] text-sm text-center max-w-sm">{micErr}</p>}
          {best > 0 && <p className="muted inline-flex items-center gap-1.5"><Trophy size={15} />{t.bestScore} <b className="tabular-nums text-[var(--text)] font-semibold">{best}</b></p>}
        </section>
      )}

      {/* ---------- MIC CALIBRATION ---------- */}
      {phase === 'calibrate' && (
        <Calibration
          t={t} lang={L.lang} words={calibWords}
          onOtherWords={() => { const w = pickCalibWords(L.lang, calibWords); setCalibWords(w); setCalibHeard(''); if (desktopRef.current) desktopRef.current.prompt = w.map((c) => c.word).join(', ') + '.'; }}
          analyser={analyser} threshold={calibThr} onThreshold={setCalibThr} gain={micGain} onGain={setMicGain} heard={calibHeard}
          engineLabel={DESKTOP ? t.engineDesktop : engine === 'whisper'
            ? t.engineWhisper(model.device === 'webgpu' ? 'WebGPU' : 'WASM')
            : t.engineBrowser(speech.local)}
          devices={devices} deviceId={deviceId}
          onDevice={(id) => { setDeviceId(id); teardownMic(); void setupMic(id, cloud, false); }}
          showCloudToggle={engine === 'browser'} cloud={cloud}
          onCloud={(v) => { setCloud(v); teardownMic(); void setupMic(deviceId, v, false); }}
          switchLabel={DESKTOP ? '' : engine === 'whisper' ? t.tryBrowser : t.tryWhisper}
          onSwitchEngine={() => {
            teardownMic(); phaseRef.current = 'menu'; setPhase('menu');
            if (engine === 'whisper') { setSkipPreload(true); setEngine('browser'); } else { setSkipPreload(false); setEngine('whisper'); }
          }}
          onStart={finishCalibration}
          onBack={() => { teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }}
        />
      )}

      {/* ---------- DON'T READ: COLOR RUNNER ---------- */}
      {phase === 'runner' && (
        <ColorRunner
          t={t} lang={L.lang}
          listen={(h) => { runnerListen.current = h; }}
          onNextBoard={() => { speech.nextWord(); listenerRef.current?.nextWord(); }}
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
            <span>{t.level} {stats.level} · <span dir="ltr">{bpm} BPM</span></span>
            <span className="flex gap-1.5" dir="ltr">
              {Array.from({ length: ROUNDS_PER_LEVEL }).map((_, i) => (
                <span key={i} className={`h-1.5 w-6 rounded-full ${i + 1 < stats.round ? 'bg-[var(--ok)]' : i + 1 === stats.round ? 'bg-[var(--amber)]' : 'bg-[var(--line)]'}`} />
              ))}
            </span>
          </div>

          <div className="flex-1 flex flex-col items-center justify-center gap-5">
            <div key={board.key} className="grid grid-cols-4 gap-2 sm:gap-3 w-full max-w-2xl animate-fade" dir={t.dir}>
              {board.seq.map((ci, i) => {
                const card = board.cards[ci];
                const hit = hits[i];
                const cls = step === 'result' ? (hit ? 'tile-hit' : 'tile-miss') : i === active ? 'tile-active' : hit ? 'tile-hit' : '';
                return (
                  <div key={i} data-testid="tile" data-word={card.word} className={`tile aspect-square ${cls}`}>
                    <span className="emoji text-[2.5rem] sm:text-6xl leading-none">{card.emoji}</span>
                    {(board.labels || step === 'result') && <span className="mt-1.5 text-xs sm:text-base font-medium" dir="auto">{card.word}</span>}
                  </div>
                );
              })}
            </div>

            <div className="min-h-[5.5rem] text-center">
              {step === 'intro' && <div className="title text-6xl tabular-nums text-[var(--amber)]">{count}</div>}
              {step === 'say' && <div className="text-3xl font-semibold text-[var(--amber)]">{t.sayNow}</div>}
              {step === 'judging' && <div className="text-xl muted">{t.judging}</div>}
              {step === 'result' && verdict && (
                <div className="animate-fade">
                  <div className={`text-3xl font-semibold ${verdict.pass ? 'text-[var(--ok)]' : 'text-[var(--bad)]'}`}>{verdict.count === TILES ? t.perfect : verdict.pass ? t.passed : t.failed}</div>
                  <div className="mt-1 muted">
                    {t.score(verdict.count, TILES)}{verdict.onBeat !== null && <> · {t.onBeat(verdict.onBeat, TILES)}</>}
                  </div>
                </div>
              )}
              {step !== 'intro' && liveHeard && <p className="mt-1 muted text-sm" dir="auto">{t.heard} {liveHeard}</p>}
            </div>
          </div>

          <footer className="space-y-1">
            <Waveform analyser={analyser} level={micLevel} active={step === 'say'} getLevel={IS_NATIVE ? nativeLevel : undefined} />
            <div className="flex items-center justify-center gap-1.5 text-xs muted">
              <Mic size={13} />{DESKTOP ? t.footDesktop : engine === 'whisper' ? `Whisper · ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}` : speech.status === 'listening' || speech.status === 'restarting' ? t.footListening(speech.local) : t.footStarting}
            </div>
            {env.debug && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); applyTranscript(debugText, true); setDebugText(''); }}>
                <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2" placeholder="debug: type what you'd say" dir="auto" />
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
            <div className="stat"><div className="stat-n">{stats.bestPerfect}</div><div className="stat-l">{t.perfectStreak}</div></div>
          </div>
          {missed.length > 0 && (
            <div className="panel w-full max-w-md space-y-3">
              <p className="label inline-flex items-center gap-1.5"><Volume size={14} />{t.missedTitle}</p>
              {missed.slice(-3).map((cards, k) => (
                <div key={k} className="flex justify-center gap-2" dir="ltr">
                  {cards.map((cd) => (
                    <button key={cd.word} onClick={() => speak(cd.word, L.lang)} className="tile w-20 h-20 hover:border-[var(--amber)]">
                      <span className="emoji text-3xl leading-none">{cd.emoji}</span>
                      <span className="mt-1 text-xs font-medium" dir="auto">{cd.word}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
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
