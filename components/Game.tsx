'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BeatEngine } from '../lib/audio';
import {
  INTRO_BEATS, IN_APP_BROWSER, LIVES, PASS_TILES, ROUNDS_PER_LEVEL, TILES, bpmFor, judge, makeFamilyPicker, makeRound, roundPoints,
  type Card, type Difficulty,
} from '../lib/game';
import { LANGS } from '../lib/sets';
import { IS_NATIVE, nativeLevel } from '../lib/nativeSpeech';
import { DESKTOP, DesktopWhisperWorker } from '../lib/desktopWhisper';
import { canListenToTrack, isSpeechSupported, prepareOnDevice, useSpeechGame } from '../hooks/useSpeechGame';
import { useWhisperModel, WHISPER_MODELS } from '../hooks/useWhisperModel';
import { WhisperListener } from '../lib/whisperListener';
import { loadCalib, rmsOf, saveCalib } from '../lib/calibration';
import Waveform from './Waveform';
import Calibration from './Calibration';

type Phase = 'menu' | 'calibrate' | 'playing' | 'over';
type Engine = 'whisper' | 'browser';
type Step = 'intro' | 'say' | 'judging' | 'result';
interface Stats { score: number; lives: number; level: number; round: number; perfect: number; bestPerfect: number; rounds: number }
interface Board { cards: Card[]; seq: number[]; labels: boolean; key: number }
interface Verdict { pass: boolean; count: number; onBeat: number | null; heard: string }

const DIFFS: { id: Difficulty; label: string }[] = [{ id: 'easy', label: 'سهل' }, { id: 'medium', label: 'متوسط' }, { id: 'hard', label: 'صعب' }];
const fresh = (): Stats => ({ score: 0, lives: LIVES, level: 1, round: 1, perfect: 0, bestPerfect: 0, rounds: 0 });
const mb = (b: number) => (b / 1048576).toFixed(1);

function speak(text: string, lang: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang; u.rate = 0.85;
  const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-').startsWith(lang.slice(0, 2)));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

export default function Game() {
  const [env, setEnv] = useState<{ ok: boolean; reason?: 'inapp' | 'insecure' | 'nospeech'; webSpeech: boolean; webgpu: boolean; debug: boolean } | null>(null);
  const [phase, setPhase] = useState<Phase>('menu');
  const [langIdx, setLangIdx] = useState(0);
  const [diff, setDiff] = useState<Difficulty>('medium');
  const [engine, setEngine] = useState<Engine>('browser');
  const [stats, setStats] = useState<Stats>(fresh);
  const [board, setBoard] = useState<Board | null>(null);
  const [step, setStep] = useState<Step>('intro');
  const [count, setCount] = useState(INTRO_BEATS);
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

  const L = LANGS[langIdx];
  const isEnglish = L.lang.startsWith('en');
  const whisperCfg = isEnglish ? (env?.webgpu ? WHISPER_MODELS.en : WHISPER_MODELS.enLite) : WHISPER_MODELS.ar;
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
  }, []);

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
  useEffect(() => { if (DESKTOP) void DESKTOP.ensure(isEnglish ? 'en' : 'ar'); }, [isEnglish]);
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

  const handleTranscript = useCallback((text: string, isFinal: boolean) => {
    if (phaseRef.current === 'calibrate') { if (text) setCalibHeard(text.split(' | ')[0]); return; }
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
    rt.current = { ...rt.current, startBeat, step: 'intro', finals: '', best: '', bestCount: 0, flushed: false, gotFinal: false, spoke: new Array<boolean>(TILES).fill(false), nextStart: 0, done: false, lastActive: -2, lastCount: -1 };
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
    const j = judge(r.best, b.seq, b.cards, langRef.current);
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
        } else {
          if (r.step !== 'judging') { r.step = 'judging'; setStep('judging'); setActive(-1); eng.accent = false; }
          const whisper = engineKindRef.current === 'whisper';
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
      dw.lang = isEnglish ? 'en' : 'ar';
      if (!manual) dw.prompt = isEnglish ? 'cat, hat, bat.' : 'قلب، كلب.'; // calibration words
      const st = await DESKTOP!.ensure(dw.lang);
      if (!st.ok) { setMicErr('تعذّر تشغيل محرك التعرف على الكلام في البرنامج. أغلق البرنامج وافتحه من جديد.'); DESKTOP!.log('ensure failed ' + st.error); return false; }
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
        if (engine === 'whisper') { setMicErr('لم نتمكن من الوصول للميكروفون. اسمح للمتصفح باستخدامه ثم أعد المحاولة.'); return false; }
      }
    }
    return true;
  }, [engine, L.lang, isEnglish, handleTranscript, model.worker, speech, whisperCfg]);

  const beginGame = useCallback(() => {
    const eng = engineRef.current!;
    if (listenerRef.current) listenerRef.current.manual = true;
    statsRef.current = fresh(); setStats(fresh());
    missedRef.current = []; setMissed([]);
    pickerRef.current = makeFamilyPicker(langRef.current);
    eng.setMusicVolume(0.22); // keep the beat under the voice so recognition hears the player
    eng.start(bpmFor(diffRef.current, 1));
    phaseRef.current = 'playing'; setPhase('playing');
    startRound(0);
  }, [startRound]);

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
    if (!(await setupMic(deviceId, cloud, true))) return;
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
    setMicErr('تم رفض إذن الميكروفون. فعّله من إعدادات المتصفح ثم أعد المحاولة.');
    if (phaseRef.current !== 'menu') { engineRef.current?.stop(); teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }
  }, [speech.status, teardownMic]);

  const share = async () => {
    const words = missed.length ? missed[missed.length - 1].map((c) => c.word).join(' / ') : '';
    const url = location.origin + location.pathname;
    const text = `وصلت للمستوى ${stats.level} في تحدي النطق على الإيقاع بـ ${stats.score} نقطة${words ? ` ولساني تلخبط عند (${words})` : ''}! تقدر تتعداني؟ ${url}`;
    try {
      if (navigator.share) await navigator.share({ text, title: 'تحدي النطق' });
      else { await navigator.clipboard.writeText(text); setToast('تم نسخ رسالة التحدي ✅'); }
    } catch {
      try { await navigator.clipboard.writeText(text); setToast('تم نسخ رسالة التحدي ✅'); } catch { /* noop */ }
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
          <div className="emoji text-6xl">🎤</div>
          <h1 className="text-2xl font-black">افتح الرابط في Safari أو Chrome للعب</h1>
          <p className="leading-relaxed">
            {env.reason === 'inapp' && 'متصفح التطبيق الذي فتحت منه الرابط لا يسمح باستخدام الميكروفون. اضغط على ⋯ واختر «فتح في المتصفح».'}
            {env.reason === 'insecure' && 'الميكروفون يعمل فقط على رابط آمن (HTTPS).'}
            {env.reason === 'nospeech' && 'هذا المتصفح لا يدعم التعرف على الصوت. جرّب أحدث نسخة من Chrome أو Edge أو Safari.'}
          </p>
          <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(location.href).then(() => setToast('تم نسخ الرابط'))}>نسخ رابط اللعبة</button>
          {toast && <p className="font-bold text-emerald-700">{toast}</p>}
        </div>
      </main>
    );
  }

  return (
    <main className={`relative min-h-dvh overflow-hidden select-none ${shake ? 'animate-shake' : ''}`} key={`shake-${shake}`}>
      <div ref={pulseRef} className="beat-bg pointer-events-none absolute inset-0" />
      {flash && <div key={flash.key} className={`pointer-events-none absolute inset-0 z-30 animate-flash ${flash.color === 'green' ? 'bg-emerald-300' : 'bg-rose-500'}`} />}

      {/* ---------- PRELOADER ---------- */}
      {phase === 'menu' && needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-6 p-6 text-center">
          <div className="emoji text-7xl animate-bounce">🧠</div>
          <h2 className="title text-3xl">نجهّز محرك الذكاء الاصطناعي الصوتي…</h2>
          <p className="text-white/80 max-w-sm">يتم تحميل نموذج Whisper داخل متصفحك مرة واحدة فقط، وبعدها يعمل فوراً.</p>
          <div className="w-full max-w-sm">
            <div className="h-5 rounded-full bg-white border-4 border-black overflow-hidden" dir="ltr">
              <div className="h-full bg-yellow-300 transition-all" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-2 text-sm text-white/80 tabular-nums" dir="ltr">
              {model.state === 'error' ? '' : pct >= 99.9 ? 'Warming up…' : model.progress.total ? `${mb(model.progress.loaded)} / ${mb(model.progress.total)} MB` : 'Connecting…'}
            </div>
          </div>
          {model.state === 'error' && <p className="text-yellow-200 text-sm max-w-sm">تعذّر تحميل النموذج على هذا الجهاز.</p>}
          {env.webSpeech && <button className="text-sm text-white underline" onClick={() => { setSkipPreload(true); setEngine('browser'); }}>العب الآن بمحرك المتصفح</button>}
        </section>
      )}

      {/* ---------- MENU ---------- */}
      {phase === 'menu' && !needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-6 p-5">
          <div className="text-center animate-pop">
            <div className="flex justify-center gap-2 mb-3" dir="ltr">
              {['🐱', '🎩', '🦇', '🐱'].map((e, i) => <div key={i} className={`tile w-16 h-16 text-4xl ${i === 1 ? 'tile-active' : ''}`}><span className="emoji">{e}</span></div>)}
            </div>
            <h1 className="title text-5xl sm:text-7xl" dir="ltr">Pronunciation <span className="text-yellow-300">Challenge</span></h1>
            <p className="title text-2xl mt-1">قلها على الإيقاع!</p>
            <p className="mt-2 text-white/90 font-bold">8 صور، كلمات متشابهة، وإيقاع ما يرحم 🎵</p>
          </div>

          <div className="panel w-full max-w-md space-y-3">
            <p className="label">لغة الكلمات</p>
            <div className="grid grid-cols-2 gap-2">
              {LANGS.map((l, i) => (
                <button key={l.lang} onClick={() => setLangIdx(i)} className={`chip ${i === langIdx ? 'chip-on' : ''}`}>
                  <span className="rounded-md bg-black text-white px-2 text-sm">{l.badge}</span>{l.label}
                </button>
              ))}
            </div>
            <p className="label">الصعوبة</p>
            <div className="grid grid-cols-3 gap-2">
              {DIFFS.map((d) => <button key={d.id} onClick={() => setDiff(d.id)} className={`chip ${d.id === diff ? 'chip-on' : ''}`}>{d.label}</button>)}
            </div>
            <p className="text-xs text-black/60">لازم تنطق {need} من 8 صح وبالترتيب لتعدّي الجولة.</p>
            {!IS_NATIVE && !DESKTOP && <>
            <p className="label">محرك التعرف على الصوت</p>
            <div className="grid grid-cols-2 gap-2">
              <button disabled={!env.webSpeech} className={`chip text-sm ${engine === 'browser' ? 'chip-on' : ''} ${!env.webSpeech ? 'opacity-40' : ''}`} onClick={() => setEngine('browser')}>محرك المتصفح ⚡</button>
              <button className={`chip text-sm ${engine === 'whisper' ? 'chip-on' : ''}`} onClick={() => { setEngine('whisper'); setSkipPreload(false); }}>
                Whisper AI {model.state === 'ready' ? `✓` : ''}
              </button>
            </div>
            </>}
          </div>

          <button onClick={startGame} className="btn-primary">العب الآن ▶</button>
          {!IS_NATIVE && <button onClick={openCalibration} className="text-sm text-white font-bold underline">🎚️ معايرة الميكروفون</button>}
          {micErr && <p className="panel text-rose-700 text-sm text-center max-w-sm">{micErr}</p>}
          {best > 0 && <p className="text-white font-bold">🏆 أفضل نتيجة: <b className="tabular-nums">{best}</b></p>}
        </section>
      )}

      {/* ---------- MIC CALIBRATION ---------- */}
      {phase === 'calibrate' && (
        <Calibration
          analyser={analyser} threshold={calibThr} onThreshold={setCalibThr} gain={micGain} onGain={setMicGain} heard={calibHeard}
          sayWord={isEnglish ? 'cat, hat, bat' : 'قلب، كلب'}
          engineLabel={DESKTOP ? 'المحرك: Whisper على الكمبيوتر' : engine === 'whisper'
            ? `المحرك: Whisper · ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}`
            : `المحرك: محرك المتصفح${speech.local ? ' · على الجهاز ⚡' : ' · سحابي'} `}
          devices={devices} deviceId={deviceId}
          onDevice={(id) => { setDeviceId(id); teardownMic(); void setupMic(id, cloud, false); }}
          showCloudToggle={engine === 'browser'} cloud={cloud}
          onCloud={(v) => { setCloud(v); teardownMic(); void setupMic(deviceId, v, false); }}
          switchLabel={DESKTOP ? '' : engine === 'whisper' ? 'جرّب محرك المتصفح' : 'جرّب Whisper AI (يعمل على جهازك)'}
          onSwitchEngine={() => {
            teardownMic(); phaseRef.current = 'menu'; setPhase('menu');
            if (engine === 'whisper') { setSkipPreload(true); setEngine('browser'); } else { setSkipPreload(false); setEngine('whisper'); }
          }}
          onStart={finishCalibration}
          onBack={() => { teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }}
        />
      )}

      {/* ---------- PLAYING ---------- */}
      {phase === 'playing' && board && (
        <section className="relative z-10 min-h-dvh flex flex-col p-3 sm:p-6">
          <header className="flex items-center justify-between">
            <div className="hud" aria-label="المحاولات">{Array.from({ length: LIVES }).map((_, i) => <span key={i} className={`emoji ${i < stats.lives ? '' : 'opacity-25 grayscale'}`}>❤️</span>)}</div>
            <div className="hud flex-col !py-1 text-center">
              <div className="text-2xl font-black tabular-nums leading-none">{stats.score}</div>
              <div className="text-[11px] font-bold">المستوى {stats.level} · <span dir="ltr">{bpmFor(diff, stats.level)} BPM</span></div>
            </div>
            <button onClick={quit} className="hud" aria-label="خروج">✕</button>
          </header>

          <div className="flex justify-center gap-2 mt-4" dir="ltr" aria-label="الجولات">
            {Array.from({ length: ROUNDS_PER_LEVEL }).map((_, i) => (
              <div key={i} className={`w-9 h-9 rounded-full border-4 border-black grid place-items-center font-black ${i + 1 < stats.round ? 'bg-emerald-300' : i + 1 === stats.round ? 'bg-yellow-300 scale-110' : 'bg-white/60'}`}>{i + 1}</div>
            ))}
          </div>

          <div className="flex-1 flex flex-col items-center justify-center gap-5">
            <div key={board.key} className="grid grid-cols-4 gap-2 sm:gap-4 w-full max-w-2xl" dir={isEnglish ? 'ltr' : 'rtl'}>
              {board.seq.map((ci, i) => {
                const card = board.cards[ci];
                const hit = hits[i];
                const cls = step === 'result' ? (hit ? 'tile-hit' : 'tile-miss') : i === active ? 'tile-active' : hit ? 'tile-hit' : '';
                return (
                  <div key={i} data-testid="tile" data-word={card.word} className={`tile aspect-square animate-pop ${cls}`} style={{ animationDelay: `${i * 35}ms` }}>
                    <span className="emoji text-[2.6rem] sm:text-7xl leading-none">{card.emoji}</span>
                    {(board.labels || step === 'result') && <span className="mt-1 text-xs sm:text-lg font-black" dir="auto">{card.word}</span>}
                  </div>
                );
              })}
            </div>

            <div className="min-h-[5.5rem] text-center">
              {step === 'intro' && <div key={count} className="title text-6xl animate-pop">{count}</div>}
              {step === 'say' && <div className="title text-4xl animate-pop">قلها الآن! 🎤</div>}
              {step === 'judging' && <div className="title text-2xl animate-pulse">نسمع نطقك…</div>}
              {step === 'result' && verdict && (
                <div className="animate-pop">
                  <div className={`title text-4xl ${verdict.pass ? 'text-yellow-300' : ''}`}>{verdict.count === TILES ? 'مثالي! 🔥' : verdict.pass ? 'عدّيتها! 👏' : 'لسانك تلخبط 😅'}</div>
                  <div className="mt-1 font-bold text-white">
                    النطق {verdict.count}/{TILES}{verdict.onBeat !== null && <> · على الإيقاع {verdict.onBeat}/{TILES}</>}
                  </div>
                </div>
              )}
              {step !== 'intro' && liveHeard && <p className="mt-1 text-white/90 text-sm" dir="auto">سمعنا: {liveHeard}</p>}
            </div>
          </div>

          <footer className="space-y-1">
            <Waveform analyser={analyser} level={micLevel} active={step === 'say'} getLevel={IS_NATIVE ? nativeLevel : undefined} />
            <div className="text-center text-xs text-white/80">
              🎙️ {DESKTOP ? 'Whisper · على الكمبيوتر' : engine === 'whisper' ? `Whisper · ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}` : speech.status === 'listening' || speech.status === 'restarting' ? `الميكروفون يستمع${speech.local ? ' · على الجهاز ⚡' : ''}` : 'جاري تشغيل الميكروفون…'}
            </div>
            {env.debug && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); applyTranscript(debugText, true); setDebugText(''); }}>
                <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded bg-white text-black px-3 py-2" placeholder="debug: type what you'd say" dir="auto" />
              </form>
            )}
          </footer>
        </section>
      )}

      {/* ---------- GAME OVER ---------- */}
      {phase === 'over' && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-5 p-5 text-center">
          <h2 className="title text-5xl animate-pop">انتهت اللعبة!</h2>
          {newRecord && <div className="animate-pop rounded-full bg-yellow-300 border-4 border-black px-4 py-1 font-black">🏆 رقم قياسي جديد!</div>}
          <div className="grid grid-cols-3 gap-3 w-full max-w-md">
            <div className="stat"><div className="stat-n">{stats.score}</div><div className="stat-l">النقاط</div></div>
            <div className="stat"><div className="stat-n">{stats.level}</div><div className="stat-l">المستوى</div></div>
            <div className="stat"><div className="stat-n">{stats.bestPerfect}</div><div className="stat-l">جولات مثالية متتالية</div></div>
          </div>
          {missed.length > 0 && (
            <div className="panel w-full max-w-md space-y-3">
              <p className="label">الكلمات التي لخبطتك · اضغط الصورة لتسمع النطق الصحيح 🔊</p>
              {missed.slice(-3).map((cards, k) => (
                <div key={k} className="flex justify-center gap-2" dir="ltr">
                  {cards.map((cd) => (
                    <button key={cd.word} onClick={() => speak(cd.word, L.lang)} className="tile w-20 h-20 active:scale-95">
                      <span className="emoji text-3xl leading-none">{cd.emoji}</span>
                      <span className="text-xs font-black" dir="auto">{cd.word}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-3">
            <button onClick={startGame} className="btn-primary">العب مرة أخرى ↻</button>
            <button onClick={share} className="btn-secondary">تحدّ صديقك 📣</button>
            <button onClick={() => { phaseRef.current = 'menu'; setPhase('menu'); }} className="btn-secondary">القائمة</button>
            {!IS_NATIVE && <button onClick={openCalibration} className="btn-secondary">🎚️ المايك</button>}
          </div>
          {toast && <p className="panel font-bold text-emerald-700">{toast}</p>}
        </section>
      )}
    </main>
  );
}
