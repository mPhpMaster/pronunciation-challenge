'use client';
// Mic test: measure room noise, then the player's voice, and set the speech threshold.
// The player says the picture words shown; each word the recognizer hears turns green.
// Also lets the player pick the input device.
import { Check, Mic, Rotate } from './Icons';
import { useEffect, useRef, useState } from 'react';
import { clampThreshold, gainFrom, meterPos, rmsOf, thresholdFrom } from '../lib/calibration';
import { cardsHeard, type Card } from '../lib/game';
import type { Strings } from '../lib/i18n';

type Step = 'silence' | 'speak' | 'done';

/** Verdict on the last thing said in the mic test. */
export interface CalibResult {
  key: number;
  /** it was one of the shown words */
  ok: boolean;
  /** the word it was (or sounded closest to / the text heard) */
  said: string;
  /** match with each shown word, 0-100 */
  scores: number[];
  /** `said` is the recognizer's written text (browser), not a closest-sounding word */
  exact: boolean;
}

export default function Calibration(props: {
  t: Strings;
  lang: string;
  /** Words the player is asked to say. */
  words: Card[];
  onOtherWords: () => void;
  analyser: AnalyserNode | null;
  threshold: number;
  onThreshold: (t: number) => void;
  /** Mic boost measured from the player's voice (1 = none). */
  onGain: (g: number) => void;
  gain: number;
  heard: string;
  result: CalibResult | null;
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
  const { analyser, threshold, onThreshold, t, words } = props;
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
        meterRef.current.style.backgroundColor = rms > thrRef.current ? '#5fd08a' : '#9d958a';
      }
      if (rms > thrRef.current) { peakSeen.current = Math.max(peakSeen.current, rms); setVoiceOk(true); }
      if (phase === 'silence') {
        if (now - t0 > 300) { noiseSum += rms; noiseN++; }
        setSecs(Math.max(0, Math.ceil((2000 - (now - t0)) / 1000)));
        if (now - t0 > 2000) { phase = 'speak'; speakStart = now; setStep('speak'); }
      } else if (phase === 'speak') {
        peak = Math.max(peak, rms);
        setSecs(Math.max(0, Math.ceil((4000 - (now - speakStart)) / 1000)));
        if (now - speakStart > 4000) {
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

  // which of the asked words the recognizer has written so far
  const [got, setGot] = useState<boolean[]>([]);
  useEffect(() => { setGot(words.map(() => false)); }, [words]);
  useEffect(() => {
    const r = props.result;
    if (!r?.ok) return;
    const found = cardsHeard(r.said, words, props.lang);
    if (found.length) setGot((g) => words.map((_, i) => !!g[i] || found.includes(i)));
  }, [props.result, words, props.lang]);
  const res = props.result && props.result.scores.length === words.length ? props.result : null;
  const bestScore = res ? Math.max(...res.scores) : 0;
  const allGot = got.length > 0 && got.every(Boolean);

  const heardOk = props.heard.trim().length > 0;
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
      <Mic size={28} className="text-[var(--amber)]" />
      <h2 className="text-3xl font-semibold">{t.calTitle}</h2>
      <p className="muted max-w-sm min-h-[3rem]">
        {step === 'silence' && t.calSilence(secs)}
        {step === 'speak' && t.calSpeak(secs)}
        {step === 'done' && (allGot ? <span className="text-[var(--ok)]">{t.calAllHeard}</span> : t.calDone)}
      </p>

      {step !== 'silence' && (
        <div className="space-y-2">
          <div className="flex justify-center gap-2" dir={t.dir} data-testid="calib-words">
            {words.map((w, i) => (
              <div key={w.word} data-word={w.word} className={`tile w-20 h-20 sm:w-24 sm:h-24 ${got[i] ? 'tile-hit' : ''}`}>
                <span className="emoji text-3xl sm:text-4xl leading-none">{w.emoji}</span>
                <span className="mt-1 text-sm sm:text-base font-medium" dir="auto">{w.word}</span>
                {res && <span className={`text-[11px] tabular-nums ${res.scores[i] >= 60 ? 'text-[var(--ok)]' : 'muted'}`}>{t.calErr(100 - res.scores[i])}</span>}
              </div>
            ))}
          </div>
          {res && (
            <p key={res.key} data-testid="calib-result" className={`animate-fade text-lg font-semibold ${res.ok ? 'text-[var(--ok)]' : 'text-[var(--bad)]'}`}>
              {res.ok ? <>✓ {t.calRight} <b>{res.said}</b> · {t.calErr(100 - bestScore)}</>
                : <>✗ {t.calWrong} · {res.exact ? t.calHeardText(res.said) : t.calClosest(res.said)} · {t.calErr(100 - bestScore)}</>}
            </p>
          )}
          <button onClick={props.onOtherWords} className="btn-link"><Rotate size={14} />{t.calOther}</button>
        </div>
      )}

      <div className="w-full max-w-sm">
        <div className="relative h-2.5 rounded-full bg-[var(--surface-2)] overflow-hidden" dir="ltr">
          <div ref={meterRef} className="h-full rounded-full transition-[width] duration-75" style={{ width: 0 }} />
          <div className="absolute top-0 bottom-0 w-0.5 bg-[var(--text)]" style={{ left: `${meterPos(threshold) * 100}%` }} title={t.threshold} />
        </div>
        <label className="mt-4 block label">{t.sensitivity}</label>
        <input type="range" min={0} max={100} dir="ltr" className="w-full accent-[#f5b83d]"
          value={Math.round((1 - meterPos(threshold)) * 100)}
          onChange={(e) => onThreshold(clampThreshold(Math.pow(10, ((1 - Number(e.target.value) / 100) * 60 - 60) / 20)))} />
        <div className="flex justify-between text-xs muted" dir="ltr"><span>{t.less}</span><span>{t.more}</span></div>
      </div>

      <div className="w-full max-w-sm grid grid-cols-2 gap-2 text-sm">
        <div className={`rounded-xl border px-3 py-2 ${voiceOk ? 'border-[var(--ok)] text-[var(--ok)]' : 'border-[var(--line)] muted'}`}>{voiceOk ? <><Check size={14} className="inline -mt-0.5" /> {t.micHears}</> : t.waitingVoice}</div>
        <div className={`rounded-xl border px-3 py-2 ${heardOk ? 'border-[var(--ok)] text-[var(--ok)]' : 'border-[var(--line)] muted'}`} dir="auto">{heardOk ? <>{t.heard} {props.heard}</> : t.nothingYet}</div>
      </div>
      {step === 'done' && props.gain > 1.5 && <p className="text-xs text-[var(--amber)]">{t.gainBoost(props.gain.toFixed(0))}</p>}
      <p className="text-xs muted">{props.engineLabel}</p>

      {props.devices.length > 1 && (
        <select value={props.deviceId} onChange={(e) => props.onDevice(e.target.value)} className="w-full max-w-sm rounded-xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--text)] px-3 py-2 text-sm">
          {props.devices.map((d, i) => <option key={d.deviceId} value={d.deviceId} className="bg-[#1e1c19]">{d.label || t.micN(i + 1)}</option>)}
        </select>
      )}
      {props.showCloudToggle && (
        <label className="flex items-center gap-2 text-sm muted">
          <input type="checkbox" checked={props.cloud} onChange={(e) => props.onCloud(e.target.checked)} className="accent-[#f5b83d]" />
          {t.cloudToggle}
        </label>
      )}

      {stuck && props.switchLabel && (
        <div className="panel max-w-sm space-y-2 text-sm">
          <p>{t.stuck}</p>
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
