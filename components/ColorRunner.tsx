'use client';
// "Don't read" mode, like the color-word runner challenge videos: wooden boards come down a road,
// each with a color name painted in a different color (PINK in green). Say the paint color before
// the board reaches you: right and your ball goes through the hole, wrong or too slow and you crash.
import { useEffect, useRef, useState } from 'react';
import { cardsHeard, LIVES } from '../lib/game';
import { RUNNER_COLORS, type InkColor } from '../lib/sets';
import type { Strings } from '../lib/i18n';
import { Heart, X } from './Icons';

export interface RunnerResult { score: number; level: number; bestStreak: number; boards: number }

interface Board { word: InkColor; ink: InkColor; id: number }
type Outcome = 'pass' | 'wrong' | 'late' | null;

const START_SECS = 4.2;   // first boards take this long to reach you
const MIN_SECS = 1.7;
const FASTER_PER_BOARD = 0.12;
const BOARDS_PER_LEVEL = 5;
/** chance that the paint differs from the written word; the rest are easy "same color" boards */
const lieChance = (level: number) => Math.min(0.9, 0.65 + 0.05 * (level - 1));

export default function ColorRunner(props: {
  t: Strings;
  lang: string;
  /** Game routes every transcript here while the runner is on screen. */
  listen: (h: ((text: string, isFinal: boolean) => void) | null) => void;
  /** Forget what was heard for the previous board. */
  onNextBoard: () => void;
  sfx: (k: 'correct' | 'wrong' | 'timeout') => void;
  onEnd: (r: RunnerResult) => void;
  onQuit: () => void;
  /** ?debug: type what you would say */
  debug?: boolean;
}) {
  const { t, lang } = props;
  const colors = RUNNER_COLORS[lang] ?? RUNNER_COLORS['en-US'];
  const cards = colors.map((c) => c.card);

  const [board, setBoard] = useState<Board | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [heard, setHeard] = useState('');
  const [hud, setHud] = useState({ score: 0, lives: LIVES, level: 1, streak: 0 });
  const boardEl = useRef<HTMLDivElement>(null);
  const st = useRef({ score: 0, lives: LIVES, passed: 0, boards: 0, streak: 0, bestStreak: 0, start: 0, secs: START_SECS, done: false, ended: false, id: 0 });
  const boardRef = useRef<Board | null>(null);
  const propsRef = useRef(props); propsRef.current = props;
  const handlerRef = useRef<((text: string, isFinal: boolean) => void) | null>(null);
  const [debugText, setDebugText] = useState('');

  const level = () => 1 + Math.floor(st.current.passed / BOARDS_PER_LEVEL);

  const nextBoard = () => {
    const s = st.current;
    if (s.ended) return;
    const lv = level();
    const pool = colors.slice(0, Math.min(colors.length, 3 + lv)); // 4 colors at first, then up to all of them
    const word = pool[Math.floor(Math.random() * pool.length)].key;
    let ink = word;
    if (Math.random() < lieChance(lv)) {
      const others = pool.filter((c) => c.key !== word);
      ink = others[Math.floor(Math.random() * others.length)].key;
    }
    const b = { word, ink, id: ++s.id };
    s.secs = Math.max(MIN_SECS, START_SECS - FASTER_PER_BOARD * s.boards);
    s.start = performance.now(); s.done = false;
    boardRef.current = b; setBoard(b); setOutcome(null); setHeard('');
    propsRef.current.onNextBoard();
  };

  const finish = (o: Exclude<Outcome, null>) => {
    const s = st.current;
    if (s.done || s.ended) return;
    s.done = true; s.boards++;
    if (o === 'pass') {
      s.passed++; s.streak++; s.bestStreak = Math.max(s.bestStreak, s.streak);
      s.score += Math.round((10 + 2 * Math.min(s.streak, 10)) * level());
      propsRef.current.sfx('correct');
    } else {
      s.lives--; s.streak = 0;
      propsRef.current.sfx(o === 'late' ? 'timeout' : 'wrong');
    }
    setOutcome(o);
    setHud({ score: s.score, lives: s.lives, level: level(), streak: s.streak });
    setTimeout(() => {
      if (s.lives <= 0) {
        s.ended = true;
        propsRef.current.onEnd({ score: s.score, level: level(), bestStreak: s.bestStreak, boards: s.boards });
      } else nextBoard();
    }, o === 'pass' ? 450 : 900);
  };

  // what the player said: the last color they named decides
  useEffect(() => {
    const handler = (text: string, isFinal: boolean) => {
      const b = boardRef.current, s = st.current;
      if (!b || s.done || s.ended || !text) return;
      const alts = text.split(' | ');
      setHeard(alts[0]);
      let said: string | null = null;
      for (const alt of alts) {
        const found = cardsHeard(alt, cards, lang);
        if (!found.length) continue;
        const k = colors[found[found.length - 1]].key;
        if (k === b.ink) { said = k; break; }
        said ??= k;
      }
      if (said === b.ink) finish('pass');
      else if (said && isFinal) finish('wrong'); // a half-heard word may still change, so only a final one counts as wrong
    };
    handlerRef.current = handler;
    props.listen(handler);
    return () => props.listen(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the board travels down the road; reaching the player unanswered is a crash
  useEffect(() => {
    nextBoard();
    let raf = 0;
    const loop = () => {
      const s = st.current, el = boardEl.current;
      if (el && !s.ended) {
        const p = Math.min(1, (performance.now() - s.start) / (s.secs * 1000));
        const e = p * p;
        el.style.transform = `translate(-50%, ${-60 + e * 100}%) scale(${0.18 + e * 1.02})`;
        el.style.opacity = String(Math.min(1, p * 6));
        if (p >= 1 && !s.done) finish('late');
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); st.current.ended = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const word = board && colors.find((c) => c.key === board.word)!;
  const ink = board && colors.find((c) => c.key === board.ink)!;
  return (
    <section className="relative z-10 min-h-dvh flex flex-col p-3 sm:p-6">
      <header className="flex items-center justify-between gap-2">
        <div className="hud text-[var(--bad)]" aria-label={t.lives}>
          {Array.from({ length: LIVES }).map((_, i) => <Heart key={i} size={18} fill={i < hud.lives ? 'currentColor' : 'none'} className={i < hud.lives ? '' : 'opacity-40 text-[var(--muted)]'} />)}
        </div>
        <div className="hud flex-col !gap-0.5 !py-1.5 text-center">
          <div className="text-xl font-semibold tabular-nums leading-none">{hud.score}</div>
          <div className="text-[11px] muted">{t.level} {hud.level}{hud.streak > 1 ? ` · ×${hud.streak}` : ''}</div>
        </div>
        <button onClick={props.onQuit} className="hud muted hover:text-[var(--text)]" aria-label={t.quit}><X size={18} /></button>
      </header>

      <p className="mt-4 text-center text-lg font-semibold text-[var(--amber)]">{t.sayTheColor}</p>

      <div className="runner-stage relative flex-1 mt-2 overflow-hidden" dir="ltr">
        <div className="runner-road" />
        {board && word && ink && (
          <div ref={boardEl} key={board.id} data-testid="runner-board" data-word={word.key} data-ink={ink.key}
            className={`runner-board ${outcome === 'pass' ? 'is-pass' : outcome ? 'is-crash' : ''}`}>
            <span className="runner-word" style={{ color: ink.css }} dir="auto">{word.card.word}</span>
            <span className="runner-hole" />
          </div>
        )}
        <div className={`runner-ball ${outcome === 'pass' ? 'through' : outcome ? 'crash' : ''}`} />
      </div>

      <div className="min-h-[3rem] text-center">
        {outcome && outcome !== 'pass' && ink && (
          <p className="text-[var(--bad)] font-semibold">{outcome === 'late' ? t.tooSlow : t.wrongColor} · <span dir="auto">{t.itWas} {ink.card.word}</span></p>
        )}
        {heard && <p className="text-sm muted" dir="auto">{t.heard} {heard}</p>}
      </div>
      {props.debug && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); handlerRef.current?.(debugText, true); setDebugText(''); }}>
          <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded bg-white text-black px-3 py-2" placeholder="debug: type what you'd say" dir="auto" />
        </form>
      )}
    </section>
  );
}
