'use client';
// "Don't read": wooden boards rush toward your ball down a road. Each board has a color name
// painted in a different color (GREEN painted pink). Say the PAINT color before the board hits
// you: the board smashes open and the ball rolls through. Read the word instead and you crash.
// Gold "READ IT" boards flip the rule: say the written word. Levels of 10 boards, each faster,
// with a board-by-board report after every level and a full report at the end.
import { useCallback, useEffect, useRef, useState } from 'react';
import { cardsHeard, LIVES, type Difficulty } from '../lib/game';
import { pronAcc, type PronDetail } from '../lib/pron';
import { RUNNER_COLORS, type InkColor, type RunnerColor } from '../lib/sets';
import type { Strings } from '../lib/i18n';
import { normalize, similarity } from '../lib/matcher.mjs';
import { Heart, Play, X } from './Icons';

const COLORS = RUNNER_COLORS['en-US'];
const colorOf = (k: InkColor) => COLORS.find((c) => c.key === k)!;

export const BOARDS_PER_LEVEL = 10;

interface Tuning {
  colors: number;        // how many colors are in play at level 1 (one more every 2 levels)
  lie: number;           // chance the paint differs from the word
  secs: number;          // time for a board to reach you at level 1
  minSecs: number;
  readFrom: number;      // level where gold "READ IT" boards start (0 = never)
  readChance: number;
  tint: boolean;         // board background painted a third color (hard)
}
const TUNING: Record<Difficulty, Tuning> = {
  easy: { colors: 4, lie: 0.6, secs: 4.6, minSecs: 2.2, readFrom: 0, readChance: 0, tint: false },
  medium: { colors: 5, lie: 0.8, secs: 3.8, minSecs: 1.8, readFrom: 3, readChance: 0.2, tint: false },
  hard: { colors: 6, lie: 0.92, secs: 3.2, minSecs: 1.4, readFrom: 2, readChance: 0.3, tint: true },
};

export type Rule = 'ink' | 'read';
type Outcome = 'pass' | 'wrong' | 'late';
interface Board { id: number; word: InkColor; ink: InkColor; rule: Rule; tint: InkColor | null; pool: InkColor[]; secs: number }

/** One board in the report. */
export interface RunnerRow {
  level: number; word: InkColor; ink: InkColor; rule: Rule;
  /** what the player had to say */
  expected: InkColor;
  /** what we heard ('' = nothing) */
  said: string;
  outcome: Outcome;
  /** they named the other side of the board (read the word / said the paint on a READ IT board) */
  trap: boolean;
  ms: number | null;
  /** how close the voice was to the expected color, 0-100 */
  acc: number;
}
export interface RunnerResult { score: number; level: number; bestStreak: number; boards: number; rows: RunnerRow[] }

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

function textAcc(heard: string, word: string): number {
  const parts = normalize(heard, 'en').split(' ').filter(Boolean);
  return parts.length ? Math.round(100 * Math.max(...parts.map((x) => similarity(x, word)))) : 0;
}

export default function ColorRunner(props: {
  t: Strings;
  difficulty: Difficulty;
  /** Game routes every transcript here while the runner is on screen. */
  listen: (h: ((text: string, isFinal: boolean, detail?: PronDetail) => void) | null) => void;
  /** New board: forget earlier audio, and listen for these color words. */
  onNextBoard: (words: string[]) => void;
  /** 0..1 mic level, for the ring around the ball */
  getLevel: () => number;
  sfx: (k: 'correct' | 'wrong' | 'timeout' | 'tick' | 'go' | 'record') => void;
  onEnd: (r: RunnerResult) => void;
  onQuit: () => void;
  /** ?debug: type what you would say */
  debug?: boolean;
}) {
  const { t } = props;
  const tune = TUNING[props.difficulty];

  const [board, setBoard] = useState<Board | null>(null);
  const [outcome, setOutcome] = useState<{ o: Outcome; said: string; trap: boolean; ms: number | null; pts: number } | null>(null);
  const [heard, setHeard] = useState('');
  const [hud, setHud] = useState({ score: 0, lives: LIVES, level: 1, streak: 0, inLevel: 0 });
  const [countdown, setCountdown] = useState<number | null>(3);
  const [levelReport, setLevelReport] = useState<RunnerRow[] | null>(null);
  const boardEl = useRef<HTMLDivElement>(null);
  const ringEl = useRef<HTMLDivElement>(null);
  const st = useRef({
    score: 0, lives: LIVES, level: 1, inLevel: 0, boards: 0, streak: 0, bestStreak: 0,
    start: 0, done: true, ended: false, paused: true, id: 0, rows: [] as RunnerRow[], lastWord: '' as string,
  });
  const boardRef = useRef<Board | null>(null);
  const propsRef = useRef(props); propsRef.current = props;
  const handlerRef = useRef<((text: string, isFinal: boolean, detail?: PronDetail) => void) | null>(null);
  const [debugText, setDebugText] = useState('');

  const makeBoard = useCallback((): Board => {
    const s = st.current, lv = s.level;
    const n = Math.min(COLORS.length, tune.colors + Math.floor((lv - 1) / 2));
    const pool = COLORS.slice(0, n).map((c) => c.key);
    let word = pick(pool);
    if (word === s.lastWord && Math.random() < 0.7) word = pick(pool); // fewer repeats
    let ink = word;
    if (Math.random() < tune.lie) ink = pick(pool.filter((k) => k !== word));
    const rule: Rule = tune.readFrom && lv >= tune.readFrom && ink !== word && Math.random() < tune.readChance ? 'read' : 'ink';
    const tint = tune.tint && lv >= 2 ? pick(pool.filter((k) => k !== word && k !== ink)) ?? null : null;
    // faster each level, and a little faster within a level
    const secs = Math.max(tune.minSecs, tune.secs * Math.pow(0.88, lv - 1) - 0.04 * s.inLevel);
    return { id: ++s.id, word, ink, rule, tint, pool, secs };
  }, [tune]);

  const nextBoard = useCallback(() => {
    const s = st.current;
    if (s.ended || s.paused) return;
    const b = makeBoard();
    s.lastWord = b.word;
    s.start = performance.now(); s.done = false;
    boardRef.current = b; setBoard(b); setOutcome(null); setHeard('');
    propsRef.current.onNextBoard(b.pool.map((k) => colorOf(k).card.word));
  }, [makeBoard]);

  /** 3-2-1 then boards (game start and after each level report). */
  const runCountdown = useCallback(() => {
    const s = st.current;
    s.paused = true; boardRef.current = null; setBoard(null); setOutcome(null); setLevelReport(null);
    let n = 3;
    setCountdown(n); propsRef.current.sfx('tick');
    const id = setInterval(() => {
      n--;
      if (n > 0) { setCountdown(n); propsRef.current.sfx('tick'); return; }
      clearInterval(id); setCountdown(null); propsRef.current.sfx('go');
      s.paused = false; nextBoard();
    }, 700);
  }, [nextBoard]);

  const finish = useCallback((o: Outcome, said: string, detail?: PronDetail) => {
    const s = st.current, b = boardRef.current;
    if (!b || s.done || s.ended) return;
    s.done = true; s.boards++; s.inLevel++;
    const expected = b.rule === 'ink' ? b.ink : b.word;
    const other = b.rule === 'ink' ? b.word : b.ink;
    const saidKey = COLORS.find((c) => c.card.word === said)?.key ?? '';
    const ms = o === 'late' ? null : Math.round(performance.now() - s.start);
    let acc = o === 'pass' ? 100 : 0;
    if (detail?.match?.post) {
      const i = detail.words.indexOf(colorOf(expected).card.word);
      if (i >= 0) acc = pronAcc(detail.match, i);
    } else if (o !== 'pass' && said) acc = textAcc(said, colorOf(expected).card.word);
    acc = o === 'pass' ? Math.max(acc, 60) : Math.min(acc, 59);
    const trap = o === 'wrong' && saidKey === other;
    let pts = 0;
    if (o === 'pass') {
      s.streak++; s.bestStreak = Math.max(s.bestStreak, s.streak);
      // quick answers and long streaks pay more
      const speed = Math.max(0, 1 - (ms ?? 0) / (b.secs * 1000));
      pts = Math.round((10 + 20 * speed) * s.level * (1 + Math.min(s.streak, 10) * 0.1) * (b.rule === 'read' ? 1.5 : 1));
      s.score += pts;
      propsRef.current.sfx(s.streak > 0 && s.streak % 5 === 0 ? 'record' : 'correct');
    } else {
      s.lives--; s.streak = 0;
      propsRef.current.sfx(o === 'late' ? 'timeout' : 'wrong');
    }
    s.rows.push({ level: s.level, word: b.word, ink: b.ink, rule: b.rule, expected, said: saidKey || said, outcome: o, trap, ms, acc });
    setOutcome({ o, said: saidKey || said, trap, ms, pts });
    setHud({ score: s.score, lives: s.lives, level: s.level, streak: s.streak, inLevel: s.inLevel });
    setTimeout(() => {
      if (s.ended) return;
      if (s.lives <= 0) {
        s.ended = true;
        propsRef.current.onEnd({ score: s.score, level: s.level, bestStreak: s.bestStreak, boards: s.boards, rows: s.rows });
      } else if (s.inLevel >= BOARDS_PER_LEVEL) {
        // level done: show its report until the player continues
        s.paused = true; boardRef.current = null; setBoard(null); setOutcome(null);
        setLevelReport(s.rows.filter((r) => r.level === s.level));
      } else nextBoard();
    }, o === 'pass' ? 650 : 1500);
  }, [nextBoard]);

  const continueLevel = useCallback(() => {
    const s = st.current;
    if (!levelReport || s.ended) return;
    s.level++; s.inLevel = 0;
    setHud({ score: s.score, lives: s.lives, level: s.level, streak: s.streak, inLevel: 0 });
    runCountdown();
  }, [levelReport, runCountdown]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && levelReport) { e.preventDefault(); continueLevel(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [levelReport, continueLevel]);

  // what the player said
  useEffect(() => {
    const handler = (text: string, isFinal: boolean, detail?: PronDetail) => {
      const b = boardRef.current, s = st.current;
      if (!b || s.done || s.ended || s.paused) return;
      const expected = colorOf(b.rule === 'ink' ? b.ink : b.word).card.word;
      if (!text) { if (isFinal && detail) setHeard('?'); return; }
      const alts = text.split(' | ');
      let said = '';
      for (const alt of alts) {
        const found = cardsHeard(alt, COLORS.map((c) => c.card), 'en-US');
        if (!found.length) continue;
        const w = COLORS[found[found.length - 1]].card.word;
        if (w === expected) { said = w; break; }
        said ||= w;
      }
      setHeard(said || alts[0]);
      if (said === expected) finish('pass', said, detail);
      else if (said && isFinal) finish('wrong', said, detail); // a half-heard word may still change
    };
    handlerRef.current = handler;
    props.listen(handler);
    return () => props.listen(null);
  }, [finish]); // eslint-disable-line react-hooks/exhaustive-deps

  // start
  useEffect(() => {
    runCountdown();
    return () => { st.current.ended = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the board travels down the road; reaching the ball unanswered is a crash
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const s = st.current, el = boardEl.current, b = boardRef.current;
      if (el && b && !s.ended && !s.done) {
        const p = Math.min(1, (performance.now() - s.start) / (b.secs * 1000));
        // readable from the first moment (never a tiny far-away board), then it grows as it closes in
        const e = Math.pow(p, 1.6);
        el.style.transform = `translate(-50%, ${-88 + e * 120}%) scale(${0.42 + e * 0.68})`;
        el.style.opacity = String(Math.min(1, p * 8));
        el.style.setProperty('--danger', String(Math.max(0, (p - 0.6) / 0.4)));
        if (p >= 1) finish('late', '');
      }
      if (ringEl.current) ringEl.current.style.setProperty('--lvl', String(Math.min(1, propsRef.current.getLevel() * 1.6)));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [finish]);

  const word = board && colorOf(board.word), ink = board && colorOf(board.ink), tint = board?.tint ? colorOf(board.tint) : null;
  const expectedC = board && colorOf(board.rule === 'ink' ? board.ink : board.word);

  if (levelReport) {
    const ok = levelReport.filter((r) => r.outcome === 'pass').length;
    return (
      <section className="relative z-10 min-h-dvh flex flex-col items-center justify-center gap-4 p-4 text-center">
        <h2 className="title text-4xl">{t.levelDone(hud.level)}</h2>
        <RunnerSummary rows={levelReport} t={t} />
        <RunnerTable rows={levelReport} t={t} />
        <p className="muted text-sm">{t.nextLevelHint(ok, levelReport.length)}</p>
        <button onClick={continueLevel} className="btn-primary" autoFocus><Play size={16} />{t.nextLevel}</button>
      </section>
    );
  }

  return (
    <section className="relative z-10 min-h-dvh flex flex-col p-3 sm:p-6">
      <header className="flex items-center justify-between gap-2">
        <div className="hud text-[var(--bad)]" aria-label={t.lives}>
          {Array.from({ length: LIVES }).map((_, i) => <Heart key={i} size={18} fill={i < hud.lives ? 'currentColor' : 'none'} className={i < hud.lives ? '' : 'opacity-40 text-[var(--muted)]'} />)}
        </div>
        <div className="hud flex-col !gap-0.5 !py-1.5 text-center">
          <div className="text-xl font-semibold tabular-nums leading-none">{hud.score}</div>
          <div className="text-[11px] muted">{t.level} {hud.level} · {Math.min(hud.inLevel + 1, BOARDS_PER_LEVEL)}/{BOARDS_PER_LEVEL}</div>
        </div>
        <button onClick={props.onQuit} className="hud muted hover:text-[var(--text)]" aria-label={t.quit}><X size={18} /></button>
      </header>

      <div className="mt-3 flex items-center justify-center gap-3 min-h-[2.25rem]">
        {board?.rule === 'read'
          ? <span className="rule-chip rule-read">{t.ruleRead}</span>
          : <span className="rule-chip">{t.ruleInk}</span>}
        {hud.streak >= 2 && <span className={`combo ${hud.streak >= 5 ? 'combo-hot' : ''}`}>×{hud.streak}</span>}
      </div>

      <div className="runner-stage relative flex-1 mt-1 overflow-hidden" dir="ltr">
        <div className="runner-road" />
        <div className="runner-lines" />
        {countdown !== null && <div className="absolute inset-0 flex items-center justify-center title text-8xl text-[var(--amber)] animate-fade" key={countdown}>{countdown}</div>}
        {board && word && ink && (
          <div ref={boardEl} key={board.id} data-testid="runner-board" data-word={word.key} data-ink={ink.key} data-rule={board.rule}
            className={`runner-board ${board.rule === 'read' ? 'is-read' : ''} ${outcome?.o === 'pass' ? 'is-pass' : outcome ? 'is-crash' : ''}`}
            style={tint ? { backgroundColor: tint.css } : undefined}>
            {board.rule === 'read' && <span className="runner-stamp">{t.readIt}</span>}
            <span className="runner-word" style={{ color: ink.css }}>{word.card.word}</span>
            <span className="runner-hole" />
            {outcome?.o === 'pass' && <><span className="shard shard-l" /><span className="shard shard-r" /></>}
          </div>
        )}
        {outcome?.o === 'pass' && <div className="pts-pop" key={`p${board?.id}`}>+{outcome.pts}{outcome.ms !== null && <span className="block text-sm muted">{(outcome.ms / 1000).toFixed(2)}s</span>}</div>}
        <div ref={ringEl} className="runner-ring" />
        <div className={`runner-ball ${outcome?.o === 'pass' ? 'through' : outcome ? 'crash' : ''}`} />
      </div>

      <div className="min-h-[4.5rem] text-center">
        {outcome && outcome.o !== 'pass' && expectedC && (
          <div className="animate-fade">
            <p className="text-2xl font-semibold text-[var(--bad)]">
              {outcome.o === 'late' ? t.tooSlow : outcome.trap ? (board?.rule === 'read' ? t.trapInk : t.trapRead) : t.wrongColor}
            </p>
            <p className="mt-1">{t.youHadToSay} <b style={{ color: expectedC.css }}>{expectedC.card.word.toUpperCase()}</b>
              {outcome.said && <> · {t.youSaid} <b>{String(outcome.said).toUpperCase()}</b></>}</p>
          </div>
        )}
        {!outcome && <p className="text-sm muted min-h-[1.25rem]">{heard ? <>{t.heard} <b className="text-[var(--text)]">{heard === '?' ? t.notClear : heard}</b></> : board ? t.listening : ''}</p>}
      </div>
      {props.debug && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); handlerRef.current?.(debugText, true); setDebugText(''); }}>
          <input data-testid="debug-input" value={debugText} onChange={(e) => setDebugText(e.target.value)} className="flex-1 rounded bg-white text-black px-3 py-2" placeholder="debug: type what you'd say" />
        </form>
      )}
    </section>
  );
}

const cname = (k: string) => (COLORS.find((c) => c.key === k) as RunnerColor | undefined);
const errColor = (err: number) => (err <= 20 ? 'text-[var(--ok)]' : err <= 50 ? 'text-[var(--amber)]' : 'text-[var(--bad)]');

/** Accuracy, average reaction time and how often the player fell for the word. */
export function RunnerSummary({ rows, t }: { rows: RunnerRow[]; t: Strings }) {
  if (!rows.length) return null;
  const ok = rows.filter((r) => r.outcome === 'pass');
  const avgMs = ok.length ? Math.round(ok.reduce((a, r) => a + (r.ms ?? 0), 0) / ok.length) : null;
  const traps = rows.filter((r) => r.trap).length, late = rows.filter((r) => r.outcome === 'late').length;
  return (
    <div className="grid grid-cols-4 gap-2 w-full max-w-md">
      <div className="stat"><div className="stat-n">{Math.round((100 * ok.length) / rows.length)}%</div><div className="stat-l">{t.rightBoards}</div></div>
      <div className="stat"><div className="stat-n">{avgMs !== null ? (avgMs / 1000).toFixed(2) + 's' : '–'}</div><div className="stat-l">{t.avgTime}</div></div>
      <div className="stat"><div className={`stat-n ${traps ? 'text-[var(--bad)]' : ''}`}>{traps}</div><div className="stat-l">{t.fellForWord}</div></div>
      <div className="stat"><div className={`stat-n ${late ? 'text-[var(--bad)]' : ''}`}>{late}</div><div className="stat-l">{t.tooSlowN}</div></div>
    </div>
  );
}

/** Board by board: the board, what to say, what we heard, time, error %. */
export function RunnerTable({ rows, t }: { rows: RunnerRow[]; t: Strings }) {
  return (
    <div className="panel w-full max-w-md text-sm text-start max-h-[45vh] overflow-y-auto">
      <table className="w-full">
        <thead><tr className="muted text-xs">
          <th className="text-start font-normal">{t.colBoard}</th><th className="text-start font-normal">{t.colSay}</th>
          <th className="text-start font-normal">{t.colHeard}</th><th className="text-end font-normal">{t.colTime}</th><th className="text-end font-normal">{t.colError}</th>
        </tr></thead>
        <tbody>
          {rows.map((r, i) => {
            const w = cname(r.word)!, ink = cname(r.ink)!, ex = cname(r.expected)!;
            return (
              <tr key={i} className="border-t border-[var(--line)]">
                <td className="py-1"><b style={{ color: ink.css }}>{w.card.word.toUpperCase()}</b>{r.rule === 'read' && <span className="ms-1 text-[10px] text-[var(--amber)]">{t.readIt}</span>}</td>
                <td className="py-1" style={{ color: ex.css }}>{ex.card.word}</td>
                <td className={`py-1 ${r.outcome === 'pass' ? 'muted' : 'text-[var(--bad)]'}`}>
                  {r.outcome === 'pass' ? '✓' : r.outcome === 'late' ? t.tooSlow : r.said || t.nothingHeard}{r.trap ? ` (${r.rule === 'read' ? t.trapInkShort : t.trapReadShort})` : ''}
                </td>
                <td className="py-1 text-end tabular-nums muted">{r.ms !== null ? (r.ms / 1000).toFixed(2) : '–'}</td>
                <td className={`py-1 text-end tabular-nums ${errColor(100 - r.acc)}`}>{100 - r.acc}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Whole game, per color the player had to say: tries, misses, error %, what they said instead. */
export function RunnerColorReport({ rows, t }: { rows: RunnerRow[]; t: Strings }) {
  const by: Record<string, { n: number; miss: number; acc: number; said: Record<string, number> }> = {};
  for (const r of rows) {
    const x = (by[r.expected] ??= { n: 0, miss: 0, acc: 0, said: {} });
    x.n++; x.acc += r.acc;
    if (r.outcome !== 'pass') { x.miss++; const k = r.outcome === 'late' ? t.tooSlow : r.said || t.nothingHeard; x.said[k] = (x.said[k] ?? 0) + 1; }
  }
  const list = Object.entries(by).sort((a, b) => (b[1].n * 100 - b[1].acc) / b[1].n - (a[1].n * 100 - a[1].acc) / a[1].n);
  if (!list.length) return null;
  return (
    <div className="panel w-full max-w-md text-sm text-start">
      <p className="label mb-2">{t.colorReport}</p>
      <table className="w-full">
        <thead><tr className="muted text-xs">
          <th className="text-start font-normal">{t.colColor}</th><th className="font-normal">{t.colTries}</th><th className="font-normal">{t.colMisses}</th>
          <th className="font-normal">{t.colError}</th><th className="text-start font-normal">{t.colInstead}</th>
        </tr></thead>
        <tbody>
          {list.map(([k, x]) => {
            const c = cname(k)!, err = Math.round(100 - x.acc / x.n);
            const top = Object.entries(x.said).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([h, n]) => `${h}${n > 1 ? ` ×${n}` : ''}`).join(', ');
            return (
              <tr key={k} className="border-t border-[var(--line)]">
                <td className="py-1 font-semibold" style={{ color: c.css }}>{c.card.word}</td>
                <td className="py-1 text-center tabular-nums">{x.n}</td>
                <td className={`py-1 text-center tabular-nums ${x.miss ? 'text-[var(--bad)]' : 'muted'}`}>{x.miss}</td>
                <td className={`py-1 text-center tabular-nums ${errColor(err)}`}>{err}%</td>
                <td className="py-1 muted text-xs">{x.miss ? top : '✓'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

