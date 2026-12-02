'use client';
// Mic calibration: measure room noise, then the player's voice, and set the speech threshold.
// Also lets the player pick the input device and confirms the recognizer actually hears them.
import { useEffect, useRef, useState } from 'react';
import { clampThreshold, gainFrom, meterPos, rmsOf, thresholdFrom } from '../lib/calibration';
import type { Strings } from '../lib/i18n';
import { normalize, similarity } from '../lib/matcher.mjs';

const SPEAK_MS = 6000;

/** Which of the test words appear in what the recognizer wrote. */
export function wordsHeard(text: string, words: string[], lang: string): boolean[] {
  if (lang.startsWith('ko')) {
    const all = normalize(text, lang);
    return words.map((w) => { const n = normalize(w, lang); return !!n && all.includes(n); });
  }
  const toks = text.split(/[\s,.!?،؟;:|]+/).map((x) => normalize(x, lang)).filter(Boolean);
  return words.map((w) => { const n = normalize(w, lang); return toks.some((x) => x === n || (n.length > 3 && similarity(x, n) >= 0.8)); });
}

type Step = 'silence' | 'speak' | 'done';

export default function Calibration(props: {
  analyser: AnalyserNode | null;
  threshold: number;
  onThreshold: (t: number) => void;
  /** Mic boost measured from the player's voice (1 = none). */
  onGain: (g: number) => void;
  gain: number;
  heard: string;
  /** Words the player is asked to say; each lights up when the recognizer writes it. */
  words: string[];
  lang: string;
  t: Strings;
  engineLabel: string;
  devices: MediaDeviceInfo[];
  deviceId: string;
  onDevice: (id: string) => void;
  showCloudToggle: boolean;
  cloud: boolean;
  onCloud: (v: boolean) => void;
  /** Offered when the mic picks up the voice but the recognizer writes nothing. */
  onSwitchEngine: () => void;
  switchLabel: string;
  onStart: () => void;
  onBack: () => void;
}) {
  const { analyser, threshold, onThreshold, t, words, lang } = props;
  const [step, setStep] = useState<Step>('silence');
  const [secs, setSecs] = useState(2);
  const meterRef = useRef<HTMLDivElement>(null);
  const peakSeen = useRef(0);
  const [voiceOk, setVoiceOk] = useState(false);
  const thrRef = useRef(threshold); thrRef.current = threshold;

  // live meter + auto calibration sequence
  useEffect(() => {
    if (!analyser) return;
    const buf = new Float32Array(analyser.fftSize);
    let raf = 0;
    let phase: Step = 'silence';
    const t0 = performance.now();
    let noiseSum = 0, noiseN = 0, peak = 0, speakStart = 0;
    setStep('silence'); setVoiceOk(false); peakSeen.current = 0;
    const loop = () => {
      const rms = rmsOf(analyser, buf);
      const now = performance.now();
      if (meterRef.current) {
        meterRef.current.style.width = `${meterPos(rms) * 100}%`;
        meterRef.current.style.backgroundColor = rms > thrRef.current ? '#34d399' : '#fde047';
      }
      if (rms > thrRef.current) { peakSeen.current = Math.max(peakSeen.current, rms); setVoiceOk(true); }
      if (phase === 'silence') {
        if (now - t0 > 300) { noiseSum += rms; noiseN++; }
        setSecs(Math.max(0, Math.ceil((2000 - (now - t0)) / 1000)));
        if (now - t0 > 2000) { phase = 'speak'; speakStart = now; setStep('speak'); }
      } else if (phase === 'speak') {
        peak = Math.max(peak, rms);
        setSecs(Math.max(0, Math.ceil((SPEAK_MS - (now - speakStart)) / 1000)));
        if (now - speakStart > SPEAK_MS) {
          const noise = noiseN ? noiseSum / noiseN : 0.005;
          onThreshold(thresholdFrom(noise, peak));
          props.onGain(gainFrom(noise, peak));
          phase = 'done'; setStep('done');
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [analyser]); // eslint-disable-line react-hooks/exhaustive-deps

  // remember every word heard so far (the recognizer text is replaced as you speak)
  const [got, setGot] = useState<boolean[]>(() => words.map(() => false));
  const [lastHeard, setLastHeard] = useState('');
  useEffect(() => { setGot(words.map(() => false)); }, [words.join('|'), lang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = props.heard.trim();
    if (!h) return;
    setLastHeard(h);
    const now = wordsHeard(h, words, lang);
    setGot((g) => g.map((v, i) => v || now[i]));
  }, [props.heard]); // eslint-disable-line react-hooks/exhaustive-deps
  const allGot = got.length > 0 && got.every(Boolean);
  const heardOk = lastHeard.length > 0;
  // the mic clearly hears the player but no text arrived for a while: this recognizer is not working here
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    setStuck(false);
    if (!voiceOk || heardOk || step !== 'done') return;
    const id = setTimeout(() => setStuck(true), 6000);
    return () => clearTimeout(id);
  }, [voiceOk, heardOk, step, props.engineLabel]);
  return (
    <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-5 p-6 text-center">
      <h2 className="title text-4xl">{t.calibTitle}</h2>
      <p className="text-white font-bold max-w-sm min-h-[3rem]">
        {step === 'silence' && t.calibSilence(secs)}
        {step === 'speak' && t.calibSpeak(secs)}
        {step === 'done' && (allGot ? t.calibAllHeard : t.calibDone)}
      </p>
      {step !== 'silence' && (
        <div className="flex flex-wrap justify-center gap-2 max-w-md" data-testid="calib-words">
          {words.map((w, i) => (
            <span key={w} dir="auto" className={`rounded-2xl border-4 border-black px-4 py-2 text-3xl font-black transition-colors ${got[i] ? 'bg-emerald-300 text-black' : 'bg-white text-black'}`}>
              {got[i] ? '✓ ' : ''}{w}
            </span>
          ))}
        </div>
      )}

      <div className="w-full max-w-sm">
        <div className="relative h-5 rounded-full bg-black/40 border-2 border-black overflow-hidden" dir="ltr">
          <div ref={meterRef} className="h-full rounded-full transition-[width] duration-75" style={{ width: 0 }} />
          <div className="absolute top-0 bottom-0 w-0.5 bg-amber-300" style={{ left: `${meterPos(threshold) * 100}%` }} title={t.threshold} />
        </div>
        <label className="mt-4 block text-sm text-white font-bold">{t.sensitivity}</label>
        <input type="range" min={0} max={100} dir="ltr" className="w-full accent-yellow-300"
          value={Math.round((1 - meterPos(threshold)) * 100)}
          onChange={(e) => onThreshold(clampThreshold(Math.pow(10, ((1 - Number(e.target.value) / 100) * 60 - 60) / 20)))} />
        <div className="flex justify-between text-xs text-white/80" dir="ltr"><span>{t.less}</span><span>{t.more}</span></div>
      </div>

      <div className="w-full max-w-sm grid grid-cols-2 gap-2 text-sm">
        <div className={`rounded-xl px-3 py-2 ${voiceOk ? 'bg-emerald-300 text-black font-bold' : 'bg-black/30 text-white/80'}`}>{voiceOk ? t.micHears : t.waitingVoice}</div>
        <div className={`rounded-xl px-3 py-2 ${heardOk ? 'bg-emerald-300 text-black font-bold' : 'bg-black/30 text-white/80'}`} dir="auto">{heardOk ? <>{t.heardPrefix} {lastHeard}</> : t.nothingYet}</div>
      </div>
      {step === 'done' && props.gain > 1.5 && <p className="text-xs text-yellow-200 font-bold">{t.boosted(props.gain.toFixed(0))}</p>}
      <p className="text-xs text-white/80">{props.engineLabel}</p>

      {props.devices.length > 1 && (
        <select value={props.deviceId} onChange={(e) => props.onDevice(e.target.value)} className="w-full max-w-sm rounded-xl bg-white text-black border-2 border-black px-3 py-2 text-sm">
          {props.devices.map((d, i) => <option key={d.deviceId} value={d.deviceId} className="bg-slate-900">{d.label || t.micN(i + 1)}</option>)}
        </select>
      )}
      {props.showCloudToggle && (
        <label className="flex items-center gap-2 text-sm text-white">
          <input type="checkbox" checked={props.cloud} onChange={(e) => props.onCloud(e.target.checked)} className="accent-yellow-300" />
          {t.cloudToggle}
        </label>
      )}

      {stuck && props.switchLabel && (
        <div className="panel max-w-sm space-y-2 text-sm">
          <p className="font-bold">{t.stuck}</p>
          <button onClick={props.onSwitchEngine} className="btn-secondary w-full">{props.switchLabel}</button>
        </div>
      )}

      <div className="flex gap-3">
        <button onClick={props.onStart} className="btn-primary">{t.startRound}</button>
        <button onClick={props.onBack} className="btn-secondary">{t.back}</button>
      </div>
    </section>
  );
}
