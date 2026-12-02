'use client';
// Mic calibration: measure room noise, then the player's voice, and set the speech threshold.
// Also lets the player pick the input device and confirms the recognizer actually hears them.
import { useEffect, useRef, useState } from 'react';
import { clampThreshold, gainFrom, meterPos, rmsOf, thresholdFrom } from '../lib/calibration';

type Step = 'silence' | 'speak' | 'done';

export default function Calibration(props: {
  analyser: AnalyserNode | null;
  threshold: number;
  onThreshold: (t: number) => void;
  /** Mic boost measured from the player's voice (1 = none). */
  onGain: (g: number) => void;
  gain: number;
  heard: string;
  sayWord: string;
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
  const { analyser, threshold, onThreshold } = props;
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
      <h2 className="title text-4xl">معايرة الميكروفون 🎚️</h2>
      <p className="text-white font-bold max-w-sm min-h-[3rem]">
        {step === 'silence' && <>اسكت لحظة… نقيس ضجيج الغرفة ({secs})</>}
        {step === 'speak' && <>الآن قل بصوتك الطبيعي: <b className="text-white text-xl" dir="auto">{props.sayWord}</b> ({secs})</>}
        {step === 'done' && <>تم ✓ جرّب تقول أي كلمة وتأكد أن الشريط يصير أخضر وأن اللعبة تكتب ما قلته.</>}
      </p>

      <div className="w-full max-w-sm">
        <div className="relative h-5 rounded-full bg-black/40 border-2 border-black overflow-hidden" dir="ltr">
          <div ref={meterRef} className="h-full rounded-full transition-[width] duration-75" style={{ width: 0 }} />
          <div className="absolute top-0 bottom-0 w-0.5 bg-amber-300" style={{ left: `${meterPos(threshold) * 100}%` }} title="حد الالتقاط" />
        </div>
        <label className="mt-4 block text-sm text-white font-bold">الحساسية</label>
        <input type="range" min={0} max={100} dir="ltr" className="w-full accent-yellow-300"
          value={Math.round((1 - meterPos(threshold)) * 100)}
          onChange={(e) => onThreshold(clampThreshold(Math.pow(10, ((1 - Number(e.target.value) / 100) * 60 - 60) / 20)))} />
        <div className="flex justify-between text-xs text-white/80" dir="ltr"><span>أقل</span><span>أعلى</span></div>
      </div>

      <div className="w-full max-w-sm grid grid-cols-2 gap-2 text-sm">
        <div className={`rounded-xl px-3 py-2 ${voiceOk ? 'bg-emerald-300 text-black font-bold' : 'bg-black/30 text-white/80'}`}>{voiceOk ? '✓ المايك يلتقط صوتك' : '… بانتظار صوتك'}</div>
        <div className={`rounded-xl px-3 py-2 ${heardOk ? 'bg-emerald-300 text-black font-bold' : 'bg-black/30 text-white/80'}`} dir="auto">{heardOk ? <>✓ سمعنا: {props.heard}</> : '… لم يُكتب شيء بعد'}</div>
      </div>
      {step === 'done' && props.gain > 1.5 && <p className="text-xs text-yellow-200 font-bold">صوت المايك عندك ضعيف، فرفعناه تلقائياً ×{props.gain.toFixed(0)} 🔊</p>}
      <p className="text-xs text-white/80">{props.engineLabel}</p>

      {props.devices.length > 1 && (
        <select value={props.deviceId} onChange={(e) => props.onDevice(e.target.value)} className="w-full max-w-sm rounded-xl bg-white text-black border-2 border-black px-3 py-2 text-sm">
          {props.devices.map((d, i) => <option key={d.deviceId} value={d.deviceId} className="bg-slate-900">{d.label || `ميكروفون ${i + 1}`}</option>)}
        </select>
      )}
      {props.showCloudToggle && (
        <label className="flex items-center gap-2 text-sm text-white">
          <input type="checkbox" checked={props.cloud} onChange={(e) => props.onCloud(e.target.checked)} className="accent-yellow-300" />
          إذا لم يُكتب كلامك: جرّب التعرف السحابي بدل التعرف على الجهاز
        </label>
      )}

      {stuck && props.switchLabel && (
        <div className="panel max-w-sm space-y-2 text-sm">
          <p className="font-bold">المايك يلتقط صوتك لكن هذا المحرك لا يكتب شيئاً على جهازك.</p>
          <button onClick={props.onSwitchEngine} className="btn-secondary w-full">{props.switchLabel}</button>
        </div>
      )}

      <div className="flex gap-3">
        <button onClick={props.onStart} className="btn-primary">ابدأ الجولة ▶</button>
        <button onClick={props.onBack} className="btn-secondary">رجوع</button>
      </div>
    </section>
  );
}
