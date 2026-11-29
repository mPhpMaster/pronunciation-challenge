'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BeatEngine } from '../lib/audio';
import { matchWord, normalize } from '../lib/matcher.mjs';
import {
  CATEGORIES, LIVES, LATENCY_GRACE_S, START_BPM, THRESHOLD, bpmFor, levelFor, makePicker, pointsFor, tierFor, IN_APP_BROWSER,
  type Mode, type WordEntry,
} from '../lib/game';
import { isSpeechSupported, prepareOnDevice, useSpeechGame } from '../hooks/useSpeechGame';
import { useWhisperModel, WHISPER_MODELS } from '../hooks/useWhisperModel';
import { WhisperListener } from '../lib/whisperListener';
import Waveform from './Waveform';
import Calibration from './Calibration';
import { loadCalib, saveCalib } from '../lib/calibration';

type Phase = 'menu' | 'calibrate' | 'countdown' | 'playing' | 'over';
type Engine = 'whisper' | 'browser';
interface Miss { word: WordEntry; heard: string; reason: 'wrong' | 'timeout' }
interface Stats { score: number; streak: number; bestStreak: number; correct: number; lives: number }

const MODES: { id: Mode; label: string }[] = [
  { id: 'progressive', label: 'تدريجي' }, { id: 'easy', label: 'سهل' }, { id: 'medium', label: 'متوسط' }, { id: 'hard', label: 'صعب' },
];
const fresh = (): Stats => ({ score: 0, streak: 0, bestStreak: 0, correct: 0, lives: LIVES });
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
  const [calibThr, setCalibThr] = useState(0.01);
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [cloud, setCloud] = useState(false);
  const [calibHeard, setCalibHeard] = useState('');
  const [phase, setPhase] = useState<Phase>('menu');
  const [catIdx, setCatIdx] = useState(0);
  const [mode, setMode] = useState<Mode>('progressive');
  const [engine, setEngine] = useState<Engine>('whisper');
  const [word, setWord] = useState<WordEntry | null>(null);
  const [wordKey, setWordKey] = useState(0);
  const [stats, setStats] = useState<Stats>(fresh);
  const [count, setCount] = useState(3);
  const [flash, setFlash] = useState<{ color: 'green' | 'red'; key: number } | null>(null);
  const [shake, setShake] = useState(0);
  const [misses, setMisses] = useState<Miss[]>([]);
  const [best, setBest] = useState(0);
  const [newRecord, setNewRecord] = useState(false);
  const [heardW, setHeardW] = useState('');
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [micErr, setMicErr] = useState('');
  const [toast, setToast] = useState('');
  const [skipPreload, setSkipPreload] = useState(false);
  const [debugText, setDebugText] = useState('');
  const [lastMatch, setLastMatch] = useState('');

  const cat = CATEGORIES[catIdx];
  const isEnglish = cat.lang.startsWith('en');
  // English: whisper-base.en; Arabic: multilingual whisper-base with language='arabic'.
  const activeEngine: Engine = engine;
  // English on WASM (no WebGPU): whisper-tiny.en — a fraction of the size and much faster.
  const whisperCfg = isEnglish ? (env?.webgpu ? WHISPER_MODELS.en : WHISPER_MODELS.enLite) : WHISPER_MODELS.ar;
  const model = useWhisperModel(whisperCfg.id);
  const engineRef = useRef<BeatEngine | null>(null);
  const phaseRef = useRef<Phase>('menu');
  const wordRef = useRef<WordEntry | null>(null);
  const statsRef = useRef<Stats>(fresh());
  const wordStartRef = useRef(0);
  const wordDurRef = useRef(1);
  const lockRef = useRef(false);
  const graceRef = useRef(false);
  const calibRef = useRef(0.01);
  const pickerRef = useRef<ReturnType<typeof makePicker> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const listenerRef = useRef<WhisperListener | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const pulseRef = useRef<HTMLDivElement>(null);
  const ticksRef = useRef<HTMLDivElement>(null);
  const missesRef = useRef<Miss[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const voiceRef = useRef({ at: 0, noise: 0.01, buf: null as Float32Array | null });
  const [grace, setGrace] = useState(false);
  const modeRef = useRef(mode); modeRef.current = mode;
  const langRef = useRef(cat.lang); langRef.current = cat.lang;

  // ---- environment checks (client only) ----
  useEffect(() => {
    const ua = navigator.userAgent;
    const webSpeech = isSpeechSupported();
    const debug = new URLSearchParams(location.search).has('debug');
    let reason: 'inapp' | 'insecure' | 'nospeech' | undefined;
    if (!window.isSecureContext) reason = 'insecure';
    else if (IN_APP_BROWSER.test(ua)) reason = 'inapp';
    else if (!navigator.mediaDevices?.getUserMedia && !webSpeech) reason = 'nospeech';
    const finish = (webgpu: boolean) => {
      setEnv({ ok: !reason, reason, webSpeech, webgpu, debug });
      // Whisper by default only with a real WebGPU adapter; without one the browser engine is lighter.
      setEngine(webgpu || !webSpeech ? 'whisper' : 'browser');
    };
    const gpu = (navigator as any).gpu;
    if (gpu?.requestAdapter) Promise.race([gpu.requestAdapter(), new Promise((r) => setTimeout(() => r(null), 1500))]).then((a) => finish(!!a), () => finish(false));
    else finish(false);
    const c = loadCalib();
    if (c) { setCalibThr(c.threshold); setDeviceId(c.deviceId || ''); setCloud(!!c.cloud); }
    // Whisper on WebGPU is the most accurate; without WebGPU prefer the faster browser engine.
    setBest(Number(localStorage.getItem('pc_best') || 0));
  }, []);

  // Browser engine: download Chrome's on-device speech pack on the first tap (needs user activation),
  // so recognition runs locally with much lower latency than the cloud service.
  useEffect(() => {
    if (!env?.ok || !env.webSpeech) return;
    const go = () => { void prepareOnDevice(cat.lang); };
    window.addEventListener('pointerdown', go, { once: true });
    return () => window.removeEventListener('pointerdown', go);
  }, [env, cat.lang]);

  const slowSkipRef = useRef(false);
  // Preload the model on first visit when Whisper is the chosen engine.
  // Skip the automatic 150 MB+ download on data-saver / slow connections; the player can still opt in.
  useEffect(() => {
    if (!env?.ok || engine !== 'whisper') return;
    const c = (navigator as any).connection;
    const slow = c && (c.saveData || /(^|-)(2g|3g)$/.test(String(c.effectiveType || '')));
    // only once, so tapping "Whisper AI" afterwards still opts in
    if (slow && env.webSpeech && !slowSkipRef.current) { slowSkipRef.current = true; setSkipPreload(true); setEngine('browser'); return; }
    slowSkipRef.current = true;
    model.load();
  }, [env, engine, model.load]);

  // ---- game flow ----
  const showWord = useCallback(() => {
    const s = statsRef.current;
    const w = pickerRef.current!(tierFor(modeRef.current, s.correct));
    const eng = engineRef.current!;
    wordRef.current = w;
    wordStartRef.current = eng.now;
    wordDurRef.current = (w.beats * 60) / eng.bpm;
    setWord(w); setWordKey((k) => k + 1); setHeardW(''); setLastMatch('');
    graceRef.current = false; setGrace(false);
    speech.nextWord(); listenerRef.current?.nextWord();
    lockRef.current = false;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const endGame = useCallback(() => {
    phaseRef.current = 'over'; setPhase('over');
    engineRef.current?.stop();
    speech.stop();
    listenerRef.current?.stop(); listenerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    setAnalyser(null); analyserRef.current = null;
    const s = statsRef.current;
    const prevBest = Number(localStorage.getItem('pc_best') || 0);
    if (s.score > prevBest) {
      localStorage.setItem('pc_best', String(s.score)); setBest(s.score);
      if (prevBest > 0) { setNewRecord(true); engineRef.current?.sfx('record'); }
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onFail = useCallback((reason: 'wrong' | 'timeout', heard = '') => {
    if (lockRef.current || phaseRef.current !== 'playing') return;
    lockRef.current = true;
    const w = wordRef.current!;
    engineRef.current?.sfx(reason === 'timeout' ? 'timeout' : 'wrong');
    setFlash({ color: 'red', key: Date.now() }); setShake((x) => x + 1);
    if (navigator.vibrate) navigator.vibrate(120);
    const s = { ...statsRef.current, streak: 0, lives: statsRef.current.lives - 1 };
    statsRef.current = s; setStats(s);
    missesRef.current = [...missesRef.current, { word: w, heard, reason }]; setMisses(missesRef.current);
    if (s.lives <= 0) setTimeout(endGame, 450);
    else setTimeout(() => { if (phaseRef.current === 'playing') showWord(); }, 650);
  }, [endGame, showWord]);

  const onCorrect = useCallback(() => {
    if (lockRef.current || phaseRef.current !== 'playing') return;
    lockRef.current = true;
    const eng = engineRef.current!;
    const w = wordRef.current!;
    const frac = (eng.now - wordStartRef.current) / wordDurRef.current;
    const prev = statsRef.current;
    const streak = prev.streak + 1;
    const correct = prev.correct + 1;
    const s = { ...prev, streak, correct, bestStreak: Math.max(prev.bestStreak, streak), score: prev.score + pointsFor(w, frac, streak) };
    statsRef.current = s; setStats(s);
    eng.sfx('correct');
    setFlash({ color: 'green', key: Date.now() });
    const bpm = bpmFor(correct);
    if (bpm !== eng.bpm) eng.setBpm(bpm); // speed up every 5 correct answers
    setTimeout(showWord, 140);
  }, [showWord]);

  const handleTranscript = useCallback((text: string, isFinal: boolean) => {
    if (phaseRef.current === 'calibrate') { setCalibHeard(text.split(' | ')[0]); return; }
    if (phaseRef.current !== 'playing' || lockRef.current || !wordRef.current) return;
    const w = wordRef.current;
    const alts = text.split(' | ');
    setHeardW(alts[0]);
    for (const alt of alts) {
      const m = matchWord(alt, w.word, { variants: w.phonetic_variants, lang: langRef.current, threshold: THRESHOLD[w.difficulty] });
      setLastMatch(`${m.via} ${(m.score * 100).toFixed(0)}% «${m.heard}»`);
      if (m.ok) return onCorrect();
    }
    const elapsed = engineRef.current!.now - wordStartRef.current;
    if (isFinal && normalize(alts[0], langRef.current).length >= 2 && elapsed > 0.35) onFail('wrong', alts[0]);
  }, [onCorrect, onFail]);

  const speech = useSpeechGame(handleTranscript);

  // animation loop: timer bar, beat pulse, countdown, timeout
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const eng = engineRef.current;
      if (eng && eng.running) {
        const pos = eng.beatPosition();
        const frac = pos - Math.floor(pos);
        if (pulseRef.current) pulseRef.current.style.setProperty('--pulse', String(Math.max(0, 1 - frac * 2.2)));
        if (phaseRef.current === 'countdown') {
          const n = 3 - Math.floor(Math.max(0, pos));
          if (n <= 0) { phaseRef.current = 'playing'; setPhase('playing'); eng.sfx('go'); showWord(); }
          else setCount((c) => { if (c !== n) eng.sfx('tick'); return n; });
        } else if (phaseRef.current === 'playing' && wordRef.current) {
          // mic energy -> last time the player was audibly speaking
          const an = analyserRef.current, v = voiceRef.current;
          if (an) {
            if (!v.buf || v.buf.length !== an.fftSize) v.buf = new Float32Array(an.fftSize);
            an.getFloatTimeDomainData(v.buf as Float32Array<ArrayBuffer>);
            let rms = 0; for (let i = 0; i < v.buf.length; i++) rms += v.buf[i] * v.buf[i];
            rms = Math.sqrt(rms / v.buf.length);
            if (rms > calibRef.current) v.at = performance.now();
          }
          const p = Math.min(1, (eng.now - wordStartRef.current) / wordDurRef.current);
          if (barRef.current) {
            barRef.current.style.transform = `scaleX(${1 - p})`;
            barRef.current.style.backgroundColor = p > 0.75 ? '#f43f5e' : p > 0.5 ? '#facc15' : '#22d3ee';
          }
          if (ticksRef.current) {
            const beatsDone = Math.floor(p * wordRef.current.beats);
            Array.from(ticksRef.current.children).forEach((el, i) => el.classList.toggle('on', i < beatsDone));
          }
          if (p >= 1 && !lockRef.current) {
            // Latency grace: if the player is still talking or results are still arriving,
            // wait (up to LATENCY_GRACE_S) for the recognizer before calling it a timeout.
            const lastAct = Math.max(v.at, speech.lastActivityRef.current, listenerRef.current?.lastActivity ?? 0);
            const over = eng.now - (wordStartRef.current + wordDurRef.current);
            const talking = performance.now() - lastAct < 700 || !!listenerRef.current?.busy;
            if (talking && over < LATENCY_GRACE_S) { if (!graceRef.current) { graceRef.current = true; setGrace(true); } }
            else onFail('timeout');
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [onFail, showWord]);

  /** Mic + recognizer setup (shared by calibration and the round). Returns false on failure. */
  const setupMic = useCallback(async (devId: string, useCloud: boolean) => {
    if (!engineRef.current) engineRef.current = new BeatEngine();
    const eng = engineRef.current;
    void eng.resume();
    if (activeEngine === 'browser') speech.start(cat.lang, useCloud); // must start inside the tap (iOS)
    // Mic stream: needed for Whisper (raw PCM), the level meter and calibration. On Android, a second
    // capture conflicts with the browser recognizer, so the waveform falls back to activity there.
    const android = /Android/i.test(navigator.userAgent);
    if (activeEngine === 'whisper' || !android) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: {
          ...(devId ? { deviceId: { exact: devId } } : {}),
          echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
        } });
        streamRef.current = stream;
        const src = eng.ctx.createMediaStreamSource(stream);
        const an = eng.ctx.createAnalyser(); an.fftSize = 1024; src.connect(an); setAnalyser(an); analyserRef.current = an;
        navigator.mediaDevices.enumerateDevices().then((ds) => setDevices(ds.filter((d) => d.kind === 'audioinput' && d.deviceId))).catch(() => {});
        if (activeEngine === 'whisper' && model.worker.current) {
          const l = new WhisperListener(eng.ctx, stream, model.worker.current, handleTranscript, whisperCfg.id, whisperCfg.language);
          l.threshold = calibRef.current;
          l.partials = model.device === 'webgpu';
          await l.start(); listenerRef.current = l;
        }
      } catch {
        if (activeEngine === 'whisper') { setMicErr('لم نتمكن من الوصول للميكروفون. اسمح للمتصفح باستخدامه ثم أعد المحاولة.'); return false; }
      }
    }
    return true;
  }, [activeEngine, cat, handleTranscript, model.worker, model.device, speech, whisperCfg]);

  const teardownMic = useCallback(() => {
    speech.stop();
    listenerRef.current?.stop(); listenerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    setAnalyser(null); analyserRef.current = null;
  }, [speech]);

  const beginRound = useCallback(() => {
    const eng = engineRef.current!;
    statsRef.current = fresh(); setStats(fresh());
    missesRef.current = []; setMisses([]);
    pickerRef.current = makePicker(cat);
    wordRef.current = null; setWord(null);
    eng.setMusicVolume(0.25); // keep the beat under the voice so recognition hears the player
    eng.start(START_BPM);
    phaseRef.current = 'countdown'; setPhase('countdown'); setCount(3);
  }, [cat]);

  /** Open the calibration screen (mic live, no beat). */
  const openCalibration = useCallback(async () => {
    setMicErr(''); setNewRecord(false); setCalibHeard('');
    teardownMic();
    if (!(await setupMic(deviceId, cloud))) return;
    phaseRef.current = 'calibrate'; setPhase('calibrate');
  }, [teardownMic, setupMic, deviceId, cloud]);

  const startGame = useCallback(async () => {
    setMicErr(''); setNewRecord(false);
    if (!loadCalib()) return openCalibration(); // first time: calibrate the mic
    teardownMic();
    if (!(await setupMic(deviceId, cloud))) return;
    beginRound();
  }, [openCalibration, teardownMic, setupMic, beginRound, deviceId, cloud]);

  const finishCalibration = useCallback(() => {
    saveCalib({ threshold: calibRef.current, deviceId, cloud });
    setCalibHeard('');
    beginRound(); // mic and recognizer are already running
  }, [beginRound, deviceId, cloud]);

  // keep the calibrated threshold in sync everywhere
  useEffect(() => { calibRef.current = calibThr; if (listenerRef.current) listenerRef.current.threshold = calibThr; }, [calibThr]);

  const quit = () => { endGame(); phaseRef.current = 'menu'; setPhase('menu'); };

  useEffect(() => { if (speech.status === 'denied') { setMicErr('تم رفض إذن الميكروفون. فعّله من إعدادات المتصفح ثم أعد المحاولة.'); if (phaseRef.current !== 'menu') endGame(); } }, [speech.status, endGame]);

  const share = async () => {
    const lastMiss = misses[misses.length - 1];
    const url = location.origin + location.pathname;
    const text = `وصلت للمستوى ${levelFor(stats.correct)} في تحدي النطق بـ ${stats.score} نقطة${lastMiss ? ` ووقفت عند كلمة (${lastMiss.word.word})` : ''}! تقدر تتعداني؟ ${url}`;
    try {
      if (navigator.share) await navigator.share({ text, title: 'تحدي النطق' });
      else { await navigator.clipboard.writeText(text); setToast('تم نسخ رسالة التحدي ✅'); }
    } catch {
      try { await navigator.clipboard.writeText(text); setToast('تم نسخ رسالة التحدي ✅'); } catch { /* noop */ }
    }
    setTimeout(() => setToast(''), 2200);
  };

  const level = levelFor(stats.correct);
  const bpm = bpmFor(stats.correct);
  const needsPreload = activeEngine === 'whisper' && model.state !== 'ready' && !skipPreload;
  const pct = model.progress.total ? Math.min(100, (model.progress.loaded / model.progress.total) * 100) : 0;
  const listening = phase === 'playing' || phase === 'countdown';
  const micLevel = activeEngine === 'whisper' ? (listenerRef.current?.level ?? 0) : speech.soundLevel;

  const fontFor = useMemo(() => (w: string) => (w.length > 22 ? 'text-3xl sm:text-5xl' : w.length > 14 ? 'text-4xl sm:text-6xl' : 'text-6xl sm:text-8xl'), []);

  // ---------------- screens ----------------
  if (!env) return <main className="min-h-dvh" />;

  if (!env.ok) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-6 text-center">
        <div className="max-w-md space-y-5">
          <div className="text-6xl">🎤</div>
          <h1 className="text-2xl font-black">افتح الرابط في Safari أو Chrome للعب</h1>
          <p className="text-white/70 leading-relaxed">
            {env.reason === 'inapp' && 'متصفح التطبيق الذي فتحت منه الرابط لا يسمح باستخدام الميكروفون. اضغط على ⋯ واختر «فتح في المتصفح».'}
            {env.reason === 'insecure' && 'الميكروفون يعمل فقط على رابط آمن (HTTPS).'}
            {env.reason === 'nospeech' && 'هذا المتصفح لا يدعم التعرف على الصوت. جرّب أحدث نسخة من Chrome أو Edge أو Safari.'}
          </p>
          <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(location.href).then(() => setToast('تم نسخ الرابط'))}>نسخ رابط اللعبة</button>
          {toast && <p className="text-emerald-300">{toast}</p>}
        </div>
      </main>
    );
  }

  return (
    <main className={`relative min-h-dvh overflow-hidden select-none ${shake ? 'animate-shake' : ''}`} key={`shake-${shake}`}>
      <div ref={pulseRef} className="beat-bg pointer-events-none absolute inset-0" />
      {flash && <div key={flash.key} className={`pointer-events-none absolute inset-0 z-30 animate-flash ${flash.color === 'green' ? 'bg-emerald-400' : 'bg-rose-500'}`} />}

      {/* ---------- MENU ---------- */}
      {phase === 'menu' && needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-6 p-6 text-center">
          <div className="text-7xl animate-pulse">🧠</div>
          <h2 className="text-2xl sm:text-3xl font-black">نجهّز محرك الذكاء الاصطناعي الصوتي…</h2>
          <p className="text-white/60 max-w-sm">يتم تحميل نموذج Whisper داخل متصفحك مرة واحدة فقط. بعدها تعمل اللعبة فوراً وبدون إنترنت للتعرف على الصوت.</p>
          <div className="w-full max-w-sm">
            <div className="h-3 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full bg-gradient-to-l from-fuchsia-500 to-cyan-400 transition-all" style={{ width: `${model.state === 'loading' && pct >= 99.9 ? 100 : pct}%` }} />
            </div>
            <div className="mt-2 text-sm text-white/50 tabular-nums" dir="ltr">
              {model.state === 'error' ? '' : pct >= 99.9 ? 'Warming up…' : model.progress.total ? `${mb(model.progress.loaded)} / ${mb(model.progress.total)} MB` : 'Connecting…'}
            </div>
          </div>
          {model.state === 'error' && <p className="text-rose-300 text-sm max-w-sm">تعذّر تحميل النموذج على هذا الجهاز.</p>}
          {env.webSpeech && (
            <button className="text-sm text-white/50 underline" onClick={() => { setSkipPreload(true); setEngine('browser'); }}>
              العب الآن بمحرك المتصفح (أسرع تحميلاً، دقة أقل)
            </button>
          )}
        </section>
      )}

      {phase === 'menu' && !needsPreload && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-7 p-6">
          <div className="text-center animate-pop">
            <h1 className="text-5xl sm:text-7xl font-black tracking-tight">تحدي <span className="text-cyan-300">النطق</span></h1>
            <p className="mt-3 text-white/60">انطق الكلمة قبل ما يخلص الإيقاع 🎧</p>
          </div>

          <div className="w-full max-w-md space-y-3">
            <p className="text-white/50 text-sm">الفئة</p>
            <div className="grid grid-cols-2 gap-3">
              {CATEGORIES.map((c, i) => {
                const disabled = false;
                return (
                  <button key={c.category} disabled={disabled} onClick={() => setCatIdx(i)}
                    className={`chip ${i === catIdx ? 'chip-on' : ''} ${disabled ? 'opacity-40' : ''}`}>
                    <span className="rounded-lg bg-white/10 px-2 py-0.5 text-sm font-black">{c.lang.startsWith('en') ? 'EN' : 'ع'}</span>
                    <span>{c.label}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-white/50 text-sm pt-2">المستوى</p>
            <div className="grid grid-cols-4 gap-2">
              {MODES.map((m) => <button key={m.id} onClick={() => setMode(m.id)} className={`chip py-2 ${m.id === mode ? 'chip-on' : ''}`}>{m.label}</button>)}
            </div>
            {(
              <>
                <p className="text-white/50 text-sm pt-2">محرك التعرف على الصوت</p>
                <div className="grid grid-cols-2 gap-2">
                  <button className={`chip py-2 text-sm ${engine === 'whisper' ? 'chip-on' : ''}`} onClick={() => { setEngine('whisper'); setSkipPreload(false); }}>
                    Whisper AI {model.state === 'ready' ? `✓ ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}` : ''}
                  </button>
                  <button disabled={!env.webSpeech} className={`chip py-2 text-sm ${engine === 'browser' ? 'chip-on' : ''} ${!env.webSpeech ? 'opacity-40' : ''}`} onClick={() => setEngine('browser')}>
                    محرك المتصفح
                  </button>
                </div>
              </>
            )}
          </div>

          <button onClick={startGame} className="btn-primary">العب الآن ▶</button>
          <button onClick={openCalibration} className="text-sm text-white/50 hover:text-white underline">🎚️ معايرة الميكروفون</button>
          {micErr && <p className="text-rose-300 text-sm text-center max-w-sm">{micErr}</p>}
          {best > 0 && <p className="text-white/50 text-sm">🏆 أفضل نتيجة: <b className="text-white tabular-nums">{best}</b></p>}
        </section>
      )}

      {/* ---------- MIC CALIBRATION ---------- */}
      {phase === 'calibrate' && (
        <Calibration
          analyser={analyser}
          threshold={calibThr}
          onThreshold={setCalibThr}
          heard={calibHeard}
          sayWord={isEnglish ? 'Hello, testing' : 'مرحبا، تجربة'}
          engineLabel={activeEngine === 'whisper'
            ? `المحرك: Whisper · ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}`
            : `المحرك: محرك المتصفح${speech.local ? ' · على الجهاز ⚡' : ' · سحابي'} (يستخدم الميكروفون الافتراضي في النظام)`}
          devices={devices}
          deviceId={deviceId}
          onDevice={(id) => { setDeviceId(id); teardownMic(); void setupMic(id, cloud); }}
          showCloudToggle={activeEngine === 'browser'}
          cloud={cloud}
          onCloud={(v) => { setCloud(v); teardownMic(); void setupMic(deviceId, v); }}
          onStart={finishCalibration}
          onBack={() => { teardownMic(); phaseRef.current = 'menu'; setPhase('menu'); }}
        />
      )}

      {/* ---------- COUNTDOWN / PLAYING ---------- */}
      {(phase === 'countdown' || phase === 'playing') && (
        <section className="relative z-10 min-h-dvh flex flex-col p-4 sm:p-6">
          <header className="flex items-center justify-between text-lg">
            <div className="flex gap-1" aria-label="المحاولات">{Array.from({ length: LIVES }).map((_, i) => <span key={i} className={i < stats.lives ? '' : 'opacity-20 grayscale'}>❤️</span>)}</div>
            <div className="text-center">
              <div className="text-3xl font-black tabular-nums">{stats.score}</div>
              <div className="text-xs text-white/50">المستوى {level} · <span dir="ltr">{bpm} BPM</span></div>
            </div>
            <div className="flex items-center gap-3">
              <span className={`tabular-nums ${stats.streak >= 5 ? 'text-orange-300' : 'text-white/60'}`}>🔥 {stats.streak}</span>
              <button onClick={quit} className="text-white/40 hover:text-white text-sm" aria-label="خروج">✕</button>
            </div>
          </header>

          <div className="flex-1 flex flex-col items-center justify-center gap-8">
            {phase === 'countdown' ? (
              <div key={count} className="text-9xl font-black animate-pop text-cyan-300">{count}</div>
            ) : word && (
              <>
                <div className="text-xs uppercase tracking-widest text-white/40">{({ easy: 'سهل', medium: 'متوسط', hard: 'صعب' } as const)[word.difficulty]}</div>
                <h2 key={wordKey} dir="auto" className={`${fontFor(word.word)} font-black text-center break-all animate-pop leading-tight px-2`}>{word.word}</h2>
                <div className="w-full max-w-xl">
                  <div ref={ticksRef} className="flex gap-1.5 mb-2" dir="ltr">
                    {Array.from({ length: word.beats }).map((_, i) => <div key={`${wordKey}-${i}`} className="beat-tick flex-1 h-2 rounded-full" />)}
                  </div>
                  <div className="h-4 rounded-full bg-white/10 overflow-hidden" dir="ltr">
                    <div ref={barRef} className="h-full w-full origin-left rounded-full" />
                  </div>
                </div>
                <p className="min-h-[1.75rem] text-white/60 text-lg" dir="auto">{grace && !heardW ? <span className="text-amber-300 animate-pulse">لحظة… نتحقق من نطقك</span> : heardW ? <>سمعتك تقول: <span className="text-white" dir="auto">{heardW}</span></> : <span className="text-white/30">انطق الكلمة الآن…</span>}</p>
              </>
            )}
          </div>

          <footer className="space-y-2">
            <Waveform analyser={analyser} level={micLevel} active={listening} />
            <div className="text-center text-xs text-white/40">
              🎙️ {activeEngine === 'whisper' ? `Whisper · ${model.device === 'webgpu' ? 'WebGPU' : 'WASM'}` : speech.status === 'listening' || speech.status === 'restarting' ? `الميكروفون يستمع${speech.local ? ' · على الجهاز ⚡' : ''}` : 'جاري تشغيل الميكروفون…'}
            </div>
            {env.debug && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); handleTranscript(debugText, true); setDebugText(''); }}>
                <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded bg-white/10 px-3 py-2" placeholder="debug: type what you'd say" dir="auto" />
                <span className="text-xs text-white/40 self-center" dir="ltr">{lastMatch}</span>
              </form>
            )}
          </footer>
        </section>
      )}

      {/* ---------- GAME OVER ---------- */}
      {phase === 'over' && (
        <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-6 p-6 text-center">
          <h2 className="text-4xl font-black animate-pop">انتهت الجولة</h2>
          {newRecord && <div className="animate-pop rounded-full bg-yellow-400/20 text-yellow-300 px-4 py-1 font-bold">🏆 رقم قياسي جديد!</div>}
          <div className="grid grid-cols-3 gap-3 w-full max-w-md">
            <div className="stat"><div className="stat-n">{stats.score}</div><div className="stat-l">النقاط</div></div>
            <div className="stat"><div className="stat-n">{stats.bestStreak}</div><div className="stat-l">أعلى سلسلة</div></div>
            <div className="stat"><div className="stat-n">{level}</div><div className="stat-l">المستوى</div></div>
          </div>
          {misses.length > 0 && (
            <div className="w-full max-w-md space-y-2">
              <p className="text-white/50 text-sm">الكلمات التي أخطأت فيها</p>
              {[...misses].reverse().map((m, i) => (
                <div key={i} className={`flex items-center justify-between gap-3 rounded-2xl px-4 py-3 ${i === 0 ? 'bg-rose-500/15 ring-1 ring-rose-400/40' : 'bg-white/5'}`}>
                  <div className="text-right">
                    <div className="text-xl font-black" dir="auto">{m.word.word}</div>
                    <div className="text-xs text-white/50">{m.reason === 'timeout' ? 'انتهى الوقت' : <>سمعناها: <span dir="auto">{m.heard}</span></>}</div>
                  </div>
                  <button onClick={() => speak(m.word.word, cat.lang)} className="btn-secondary text-sm whitespace-nowrap">🔊 اسمع النطق الصحيح</button>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-3">
            <button onClick={startGame} className="btn-primary">العب مرة أخرى ↻</button>
            <button onClick={share} className="btn-secondary">تحدّ صديقك 📣</button>
            <button onClick={() => { phaseRef.current = 'menu'; setPhase('menu'); }} className="btn-secondary">القائمة</button>
            <button onClick={openCalibration} className="btn-secondary">🎚️ معايرة المايك</button>
          </div>
          {toast && <p className="text-emerald-300">{toast}</p>}
        </section>
      )}
    </main>
  );
}
