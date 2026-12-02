'use client';
// Signature element: four metronome lights. The lit one follows the beat (index 0 is the downbeat).
import { useEffect, useState } from 'react';

export default function Metro({ beat, bpm, size = 'md' }: { beat?: number; bpm?: number; size?: 'sm' | 'md' }) {
  // without a game beat (menu), tick on its own at the given tempo
  const [own, setOwn] = useState(0);
  useEffect(() => {
    if (beat !== undefined || !bpm) return;
    const id = setInterval(() => setOwn((b) => b + 1), 60000 / bpm);
    return () => clearInterval(id);
  }, [beat, bpm]);
  const b = beat ?? own;
  const lit = b < 0 ? -1 : ((b % 4) + 4) % 4;
  return (
    <div className={`metro metro-${size}`} dir="ltr" aria-hidden>
      {[0, 1, 2, 3].map((i) => <span key={i} className={`${i === lit ? 'on' : ''} ${i === 0 ? 'down' : ''}`} />)}
    </div>
  );
}
