'use client';
// Live mic waveform from an AnalyserNode; falls back to a speech-activity meter
// when the mic stream is unavailable (e.g. Android, where it conflicts with recognition).
import { useEffect, useRef } from 'react';

export default function Waveform({ analyser, level, active, getLevel }: { analyser: AnalyserNode | null; level: number; active: boolean; getLevel?: () => number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const levelRef = useRef(level);
  levelRef.current = level;

  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const g = cv.getContext('2d')!;
    const data = analyser ? new Uint8Array(analyser.fftSize) : null;
    let raf = 0; let smooth = 0;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const bars = 48, gap = 3, bw = (w - gap * (bars - 1)) / bars;
      let amp: (i: number) => number;
      if (analyser && data) {
        analyser.getByteTimeDomainData(data);
        let rms = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; rms += v * v; }
        rms = Math.sqrt(rms / data.length);
        smooth = smooth * 0.7 + Math.min(1, rms * 5) * 0.3;
        amp = (i) => { const idx = Math.floor((i / bars) * data.length); return Math.abs(data[idx] - 128) / 128 * 2.2 + smooth * 0.4; };
      } else {
        smooth = smooth * 0.85 + (getLevel ? getLevel() : levelRef.current) * 0.15;
        const t = performance.now() / 160;
        amp = (i) => smooth * (0.35 + 0.65 * Math.abs(Math.sin(t + i * 0.55) * Math.cos(t * 0.7 + i * 0.21)));
      }
      for (let i = 0; i < bars; i++) {
        const a = Math.min(1, amp(i));
        const bh = Math.max(3, a * h * 0.95);
        const x = i * (bw + gap), y = (h - bh) / 2;
        g.fillStyle = active ? `rgba(253, 224, 71, ${0.55 + a * 0.45})` : 'rgba(255,255,255,0.35)';
        g.beginPath(); (g as any).roundRect ? (g as any).roundRect(x, y, bw, bh, bw / 2) : g.rect(x, y, bw, bh); g.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [getLevel, analyser, active]);

  return <canvas ref={ref} className="w-full h-14" aria-label="مؤشر الميكروفون" />;
}
