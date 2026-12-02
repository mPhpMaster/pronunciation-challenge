// "Say it on the beat" rules: a level is a family of similar-sounding words shown as pictures.
// Each round shows 8 tiles; after a 4-beat count-in the highlight moves one tile per beat and
// the player says each word on its beat. 5 rounds per level, then a new family and a faster beat.
import { normalize, similarity } from './matcher.mjs';
import { COLORS, FAMILIES, type Card, type Family } from './sets';

export type { Card, Family };
export type Difficulty = 'easy' | 'medium' | 'hard';

export const TILES = 8;
export const ROUNDS_PER_LEVEL = 5;
export const INTRO_BEATS = 4;
export const LIVES = 3;
export const START_BPM: Record<Difficulty, number> = { easy: 80, medium: 92, hard: 104 };
export const BPM_PER_LEVEL = 6;
export const MAX_BPM = 150;
/** tiles (out of 8) that must be said correctly, in order, to pass a round */
export const PASS_TILES: Record<Difficulty, number> = { easy: 5, medium: 6, hard: 8 };

export const bpmFor = (d: Difficulty, level: number) => Math.min(MAX_BPM, START_BPM[d] + BPM_PER_LEVEL * (level - 1));
export const wordsInLevel = (level: number) => (level <= 2 ? 2 : level <= 5 ? 3 : 4);

const shuffle = <T,>(a: T[]) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

/** Endless supply of families for a language; avoids repeats until all were used. */
export function makeFamilyPicker(lang: string) {
  const pool = FAMILIES.filter((f) => f.lang === lang);
  let queue: Family[] = [];
  return (level: number): Card[] => {
    const n = wordsInLevel(level);
    if (!queue.length) queue = shuffle(pool);
    // prefer a family that has enough words for this level
    let i = queue.findIndex((f) => f.cards.length >= n);
    if (i < 0) i = 0;
    const [fam] = queue.splice(i, 1);
    return shuffle(fam.cards).slice(0, Math.min(n, fam.cards.length));
  };
}

/**
 * Trick mode ("say what you see, not what you read"): odd levels are colored circles with the wrong
 * color written on them, even levels are the picture families with a wrong word under the picture.
 */
export function makeTrickPicker(lang: string) {
  const families = makeFamilyPicker(lang);
  const colors = COLORS[lang] ?? COLORS['en-US'];
  return (level: number): Card[] => {
    if (level % 2 === 0) return families(level);
    return shuffle(colors).slice(0, Math.min(colors.length, wordsInLevel(level) + 1));
  };
}

/**
 * The word written on each tile in trick mode (index into cards). Most tiles lie, more as the levels go up;
 * a lying tile always names another card of the round, so reading it out loud is a mistake.
 */
export function makeDecoys(seq: number[], nCards: number, level: number): number[] {
  const p = Math.min(0.9, 0.6 + 0.1 * (level - 1));
  return seq.map((ci) => {
    if (nCards < 2 || Math.random() >= p) return ci;
    let d = Math.floor(Math.random() * (nCards - 1));
    if (d >= ci) d++;
    return d;
  });
}

/** 8-tile sequence (indices into cards). Early rounds are regular patterns, later ones random. */
export function makeRound(nCards: number, round: number): number[] {
  const order = shuffle([...Array(nCards).keys()]);
  if (round === 1) return Array.from({ length: TILES }, (_, i) => order[Math.floor(i / 2) % nCards]); // A A B B ...
  if (round === 2) return Array.from({ length: TILES }, (_, i) => order[i % nCards]);                  // A B A B ...
  const seq: number[] = [];
  while (seq.length < TILES) {
    const c = Math.floor(Math.random() * nCards);
    const l = seq.length;
    if (l >= 2 && seq[l - 1] === c && seq[l - 2] === c) continue; // never 3 in a row
    seq.push(c);
  }
  // every word appears at least once
  for (let c = 0; c < nCards; c++) if (!seq.includes(c)) seq[Math.floor(Math.random() * TILES)] = c;
  return seq;
}

/** Arabic letters that dialects pronounce alike, folded to one letter (input must be normalized). */
export function foldArabic(s: string): string {
  return s.replace(/[قكجغگ]/g, 'ك').replace(/[ثتس]/g, 'س').replace(/[ذدزظض]/g, 'ز');
}

/** Which card (index) does a recognised token name? -1 = none. Rhymes must not be confused, so matching is strict. */
export function classify(token: string, cards: Card[], lang: string): number {
  const t = normalize(token, lang);
  if (!t) return -1;
  for (let i = 0; i < cards.length; i++) {
    const names = [cards[i].word, ...cards[i].variants].map((x) => normalize(x, lang));
    if (names.includes(t)) return i;
  }
  // Gulf and other dialects say ق as g (written ك, ج or گ by the recognizer: قمر -> كمر), ث as t/s, ذ/ظ as d/z.
  // Accept such a spelling only when it points to exactly one card, so قلب/كلب stay apart.
  if (lang.startsWith('ar')) {
    const f = foldArabic(t);
    const m = cards.map((c, i) => ([c.word, ...c.variants].some((x) => foldArabic(normalize(x, lang)) === f) ? i : -1)).filter((i) => i >= 0);
    if (m.length === 1) return m[0];
  }
  // tolerant match only for longer words, and only when one card clearly wins
  if (t.length < 5) return -1;
  const sims = cards.map((c) => similarity(t, normalize(c.word, lang)));
  const best = Math.max(...sims);
  if (best < 0.75 || sims.filter((s) => s === best).length > 1) return -1;
  return sims.indexOf(best);
}

/**
 * Korean recognizers often write quick short words without spaces ("곰공콩") or with a particle ("곰이").
 * Split such a token into the card words it starts with, longest name first; other syllables are skipped.
 */
export function splitKorean(token: string, cards: Card[]): string[] {
  const t = token.normalize('NFC');
  const names = cards.flatMap((c) => [c.word, ...c.variants]).map((n) => n.normalize('NFC')).sort((a, b) => b.length - a.length);
  const out: string[] = [];
  for (let p = 0; p < t.length;) {
    const n = names.find((x) => t.startsWith(x, p));
    if (n) { out.push(n); p += n.length; } else p++;
  }
  return out;
}

export interface Judgement { hits: boolean[]; count: number; heard: number[] }

/** The cards (indices, in spoken order) named in a transcript. */
export function cardsHeard(transcript: string, cards: Card[], lang: string): number[] {
  let tokens = String(transcript || '').split(/[\s,.;!?،؛、。]+/).filter(Boolean).slice(0, 24);
  if (lang.startsWith('ko')) tokens = tokens.flatMap((t) => (classify(t, cards, lang) >= 0 ? [t] : splitKorean(t, cards)));
  const heard: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    // two-token names first ("ice cream"), then single tokens
    const two = i + 1 < tokens.length ? classify(tokens[i] + ' ' + tokens[i + 1], cards, lang) : -1;
    if (two >= 0 && classify(tokens[i], cards, lang) < 0) { heard.push(two); i++; continue; }
    const one = classify(tokens[i], cards, lang);
    if (one >= 0) heard.push(one);
  }
  return heard;
}

/** Align what was heard with the expected sequence (longest common subsequence, order matters). */
export function judge(transcript: string, seq: number[], cards: Card[], lang: string): Judgement {
  const heard = cardsHeard(transcript, cards, lang);
  const n = seq.length, m = heard.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = seq[i] === heard[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const hits = new Array<boolean>(n).fill(false);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (seq[i] === heard[j]) { hits[i] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { hits, count: dp[0][0], heard };
}

export function roundPoints(count: number, onBeat: number, level: number, perfectStreak: number) {
  return (count * 10 + onBeat * 5 + (count === TILES ? 50 : 0)) * level * (1 + Math.min(perfectStreak, 5) * 0.2);
}

export const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|Instagram|TikTok|musical_ly|BytedanceWebview|Snapchat|Line\/|Twitter|LinkedInApp|GSA\//i;
