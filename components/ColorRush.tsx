'use client';
// Color rush screen: boards ride down a track toward the player; say the ball's color before
// each board arrives. Transcripts come from the game's recognizer through `heard`.
import { useEffect, useMemo, useRef, useState } from 'react';
import { RUSH_COLORS, answerOf, colorsHeard, makeBoard, rideSeconds, rushCards, rushLang, type Board, type RushRule } from '../lib/colorRush';
import { Heart, Rotate, X } from './Icons';

const LIVES = 3;
const T = {
  en: { say: { ball: 'Say the ball’s color', ink: 'Say the color of the letters', word: 'Say the word' }, read: 'You read it', late: 'Too late', over: 'Game over', score: 'Score', streak: 'Best streak', again: 'Play again', menu: 'Menu', quit: 'Quit', heard: 'Heard:' },
  ar: { say: { ball: 'قل لون الكرة', ink: 'قل لون الكتابة', word: 'قل الكلمة' }, read: 'قريت الكلمة', late: 'تأخرت', over: 'انتهت اللعبة', score: 'النقاط', streak: 'أطول سلسلة', again: 'العب مرة ثانية', menu: 'القائمة', quit: 'خروج', heard: 'سمعنا:' },
  ko: { say: { ball: '공의 색을 말하세요', ink: '글자 색을 말하세요', word: '단어를 말하세요' }, read: '글자를 읽었어요', late: '늦었어요', over: '게임 오버', score: '점수', streak: '최고 연속', again: '다시 하기', menu: '메뉴', quit: '나가기', heard: '들은 말:' },
};

export interface RushHeard { text: string; n: number }
interface Live extends Board { born: number; ride: number; state: 'coming' | 'hit' | 'miss'; hitAt?: number }

export default function ColorRush(props: {
  lang: string;
  rule?: RushRule;
  heard: RushHeard;
  sfx?: (k: 'correct' | 'wrong' | 'timeout' | 'go') => void;
  onExit: () => void;
  onOver?: (score: number) => void;
}) {
  const rule = props.rule ?? 'ball';
  const ul = rushLang(props.lang);
  const t = T[ul];
  const dir = ul === 'ar' ? 'rtl' : 'ltr';
  const cards = useMemo(() => rushCards(props.lang), [props.lang]);

  const [boards, setBoards] = useState<Live[]>([]);
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(LIVES);
  const [streak, setStreak] = useState(0);
  const [best, setBest] = useState(0);
  const [note, setNote] = useState<{ text: string; ok: boolean; k: number } | null>(null);
  const [over, setOver] = useState(false);
  const [now, setNow] = useState(0);
  const [game, setGame] = useState(0);
  const st = useRef({ boards: [] as Live[], score: 0, lives: LIVES, streak: 0, next: 0, id: 0, lastText: '', over: false });

  const say = (s: string) => setNote({ text: s, ok: false, k: performance.now() });

  // start / restart
  useEffect(() => {
    const s = st.current;
    Object.assign(s, { boards: [], score: 0, lives: LIVES, streak: 0, next: performance.now() + 900, id: 0, lastText: '', over: false });
    setBoards([]); setScore(0); setLives(LIVES); setStreak(0); setBest(0); setOver(false); setNote(null);
    props.sfx?.('go');
    let raf = 0;
    const loop = () => {
      const t0 = performance.now();
      const s = st.current;
      if (!s.over) {
        // spawn: the next board appears when the front one is a bit more than half way
        if (t0 >= s.next) {
          const prev = s.boards[s.boards.length - 1];
          const ride = rideSeconds(s.score) * 1000;
          s.boards = [...s.boards, { ...makeBoard(++s.id, prev), born: t0, ride, state: 'coming' }];
          s.next = t0 + ride * 0.55;
        }
        // a board that reached the player unanswered costs a life
        let changed = false;
        s.boards = s.boards.map((b) => {
          if (b.state === 'coming' && t0 - b.born >= b.ride) { changed = true; loseLife(t.late); return { ...b, state: 'miss' as const }; }
          return b;
        }).filter((b) => b.state === 'coming' || t0 - b.born < b.ride + 450);
        if (changed) props.sfx?.('timeout');
        setBoards(s.boards);
      }
      setNow(t0);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [game]); // eslint-disable-line react-hooks/exhaustive-deps

  function loseLife(msg: string) {
    const s = st.current;
    s.lives -= 1; s.streak = 0;
    setLives(s.lives); setStreak(0); say(msg);
    if (s.lives <= 0) { s.over = true; setOver(true); props.onOver?.(s.score); }
  }

  // what the player said: only the new part of a growing transcript counts
  useEffect(() => {
    const s = st.current;
    if (s.over) return;
    const text = props.heard.text || '';
    const fresh = s.lastText && text.startsWith(s.lastText) ? text.slice(s.lastText.length) : text;
    s.lastText = text;
    for (const c of colorsHeard(fresh, props.lang, cards)) {
      const front = s.boards.find((b) => b.state === 'coming');
      if (!front) break;
      if (c === answerOf(front, rule)) {
        front.state = 'hit'; front.hitAt = performance.now();
        s.score += 1; s.streak += 1;
        setScore(s.score); setStreak(s.streak); setBest((x) => Math.max(x, s.streak));
        setNote({ text: '+1', ok: true, k: performance.now() });
        props.sfx?.('correct');
      } else {
        front.state = 'miss';
        props.sfx?.('wrong');
        loseLife(c === front.word || c === front.ink ? t.read : RUSH_COLORS[c].names[ul][0]);
      }
      s.boards = [...s.boards];
      setBoards(s.boards);
    }
  }, [props.heard.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = (i: number) => RUSH_COLORS[i].names[ul][0];

  return (
    <section className="relative z-10 min-h-dvh flex flex-col p-3 sm:p-6" dir={dir}>
      <header className="flex items-center justify-between gap-2">
        <div className="hud text-[var(--bad)]" aria-label="lives">
          {Array.from({ length: LIVES }).map((_, i) => <Heart key={i} size={18} fill={i < lives ? 'currentColor' : 'none'} className={i < lives ? '' : 'opacity-40 text-[var(--muted)]'} />)}
        </div>
        <div className="hud flex-col !gap-0 !py-1.5 text-center min-w-[4.5rem]">
          <div className="text-xl font-semibold tabular-nums leading-none">{score}</div>
          <div className="text-[11px] muted tabular-nums">×{streak}</div>
        </div>
        <button onClick={props.onExit} className="hud muted hover:text-[var(--text)]" aria-label={t.quit}><X size={18} /></button>
      </header>

      <p className="mt-4 text-center text-lg font-medium text-[var(--amber)]">{t.say[rule]}</p>

      {/* the track */}
      <div className="relative flex-1 min-h-[420px] overflow-hidden" style={{ perspective: '700px', perspectiveOrigin: '50% 30%' }} dir="ltr">
        <div className="absolute left-1/2 top-[34%] w-[340px] h-[1600px] -translate-x-1/2 origin-top"
          style={{ transform: 'translateX(-50%) rotateX(78deg)', background: 'linear-gradient(#26231f, #2e2a25)', borderLeft: '3px solid rgba(245,184,61,.5)', borderRight: '3px solid rgba(245,184,61,.5)' }} />
        {[...boards].reverse().map((b) => {
          const p = Math.min(1.1, (now - b.born) / b.ride); // 0 far .. 1 at the player
          const z = -1500 + p * 1500;
          const fade = b.state === 'coming' ? 1 : Math.max(0, 1 - (now - b.born - b.ride * Math.min(1, p)) / 450);
          // passed: the barrier splits and slides open; crashed: it stays, outlined red
          const open = b.state === 'hit' ? Math.min(1, (now - (b.hitAt ?? now)) / 260) * 150 : 0;
          const face = (
            <div className={`relative w-[200px] h-[200px] rounded-md border-2 ${b.state === 'hit' ? 'border-[var(--ok)]' : b.state === 'miss' ? 'border-[var(--bad)]' : 'border-[#8a6a3d]'}`}
              style={{ background: 'repeating-linear-gradient(92deg, #d9b77e 0 9px, #cfa96b 9px 15px, #dcbd88 15px 26px)', boxShadow: '0 18px 30px rgba(0,0,0,.45)' }}>
              <div className="pt-4 text-center text-4xl font-bold tracking-wide" style={{ color: RUSH_COLORS[b.ink].hex, fontFamily: 'var(--font-ui), var(--font-kr), sans-serif' }} dir="auto">{name(b.word)}</div>
              <div className="absolute left-1/2 top-[58%] -translate-x-1/2 -translate-y-1/2 w-[76px] h-[76px] rounded-full" style={{ background: RUSH_COLORS[b.ball].hex, boxShadow: 'inset -8px -10px 0 rgba(0,0,0,.18)' }} />
            </div>
          );
          return (
            <div key={b.id} data-testid="rush-board" data-answer={name(answerOf(b, rule))} className="absolute left-1/2 top-[34%]" style={{ transform: `translateX(-50%) translate3d(0, 0, ${z}px)`, opacity: b.state === 'coming' ? 1 : 0.9 * fade }}>
              <div className="relative w-[200px] h-[200px]">
                <div className="absolute inset-0" style={{ clipPath: 'inset(0 50% 0 0)', transform: `translateX(${-open}px)` }}>{face}</div>
                <div className="absolute inset-0" style={{ clipPath: 'inset(0 0 0 50%)', transform: `translateX(${open}px)` }}>{face}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="min-h-[3.5rem] text-center">
        {note && <div key={note.k} className={`text-2xl font-semibold animate-fade ${note.ok ? 'text-[var(--ok)]' : 'text-[var(--bad)]'}`} dir="auto">{note.text}</div>}
        {props.heard.text && <p className="muted text-sm" dir="auto">{t.heard} {props.heard.text.slice(-60)}</p>}
      </div>

      {over && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[rgba(22,21,19,.92)] p-6 text-center animate-fade">
          <h2 className="title text-5xl">{t.over}</h2>
          <div className="grid grid-cols-2 gap-3 w-full max-w-xs">
            <div className="stat"><div className="stat-n text-[var(--amber)]">{score}</div><div className="stat-l">{t.score}</div></div>
            <div className="stat"><div className="stat-n">{best}</div><div className="stat-l">{t.streak}</div></div>
          </div>
          <div className="flex gap-3">
            <button className="btn-primary" onClick={() => setGame((g) => g + 1)}><Rotate size={16} />{t.again}</button>
            <button className="btn-secondary" onClick={props.onExit}>{t.menu}</button>
          </div>
        </div>
      )}
    </section>
  );
}
