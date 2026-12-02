// "Color rush": wooden boards ride toward the player on a track. Each board shows a color
// name written in another color, with a ball of a third color. The player says the ball's
// color before the board arrives. Reading the word (or its ink) aloud is the trap.
import { cardsHeard } from './game';
import type { Card } from './sets';

export type RushRule = 'ball' | 'ink' | 'word';
export interface RushColor { id: string; hex: string; names: Record<'en' | 'ar' | 'ko', string[]> }

// first name of each language is the one written on the boards; the rest are accepted when heard
export const RUSH_COLORS: RushColor[] = [
  { id: 'red', hex: '#ef4444', names: { en: ['red'], ar: ['أحمر', 'احمر', 'حمرا', 'حمراء'], ko: ['빨강', '빨간색', '빨간', '빨강색'] } },
  { id: 'blue', hex: '#3b82f6', names: { en: ['blue'], ar: ['أزرق', 'ازرق', 'زرقا', 'زرقاء'], ko: ['파랑', '파란색', '파란', '파랑색'] } },
  { id: 'green', hex: '#22c55e', names: { en: ['green'], ar: ['أخضر', 'اخضر', 'خضرا', 'خضراء'], ko: ['초록', '초록색', '녹색'] } },
  { id: 'yellow', hex: '#facc15', names: { en: ['yellow'], ar: ['أصفر', 'اصفر', 'صفرا', 'صفراء'], ko: ['노랑', '노란색', '노란', '노랑색'] } },
  { id: 'pink', hex: '#ec4899', names: { en: ['pink'], ar: ['وردي', 'زهري', 'بمبي', 'وردية'], ko: ['분홍', '분홍색', '핑크'] } },
  { id: 'orange', hex: '#f97316', names: { en: ['orange'], ar: ['برتقالي', 'برتقاني', 'برتقالية'], ko: ['주황', '주황색', '오렌지'] } },
  { id: 'purple', hex: '#a855f7', names: { en: ['purple', 'violet'], ar: ['بنفسجي', 'موف', 'بنفسجية'], ko: ['보라', '보라색'] } },
];

export const rushLang = (lang: string): 'en' | 'ar' | 'ko' => (lang.startsWith('ar') ? 'ar' : lang.startsWith('ko') ? 'ko' : 'en');

export interface Board { id: number; word: number; ink: number; ball: number }

/** A board whose word, ink and ball are three different colors. */
export function makeBoard(id: number, prev?: Board): Board {
  const n = RUSH_COLORS.length;
  const pick = (not: number[]) => { let x; do { x = Math.floor(Math.random() * n); } while (not.includes(x)); return x; };
  // the answer should not repeat the previous board's answer
  const ball = pick(prev ? [prev.ball] : []);
  const word = pick([ball]);
  const ink = pick([ball, word]);
  return { id, word, ink, ball };
}

export const answerOf = (b: Board, rule: RushRule) => (rule === 'ball' ? b.ball : rule === 'ink' ? b.ink : b.word);

/** Color cards for the matcher: word = written name, variants = other accepted names. */
export function rushCards(lang: string): Card[] {
  const l = rushLang(lang);
  return RUSH_COLORS.map((c) => ({ word: c.names[l][0], emoji: '', variants: [...c.names[l].slice(1), ...(l === 'en' ? [] : c.names.en)] }));
}

/** Color indices named in a transcript, in spoken order. */
export function colorsHeard(text: string, lang: string, cards = rushCards(lang)): number[] {
  return cardsHeard(text, cards, lang);
}

/** Seconds a board takes to ride from the horizon to the player. */
export const rideSeconds = (score: number) => Math.max(1.6, 3.4 - Math.floor(score / 5) * 0.2);
