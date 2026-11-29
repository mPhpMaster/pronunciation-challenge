import { WORDS } from './words';

export type Difficulty = 'easy' | 'medium' | 'hard';
export type Mode = 'progressive' | Difficulty;
export interface WordEntry { id: number; word: string; phonetic_variants: string[]; difficulty: Difficulty; beats: number }
export interface Category { category: string; label: string; lang: string; levels: WordEntry[] }

export const CATEGORIES = WORDS.categories;

export const START_BPM = 90;
export const BPM_STEP = 5;          // +5 BPM ...
export const CORRECT_PER_STEP = 5;  // ... every 5 correct answers
export const MAX_BPM = 170;
export const LIVES = 3;
/** Extra time allowed after the bar runs out while the player is still talking / the recognizer is still sending results (covers recognition latency). */
export const LATENCY_GRACE_S = 1.6;
export const THRESHOLD: Record<Difficulty, number> = { easy: 0.8, medium: 0.8, hard: 0.75 };
export const BASE_POINTS: Record<Difficulty, number> = { easy: 100, medium: 200, hard: 300 };

export const bpmFor = (correct: number) => Math.min(MAX_BPM, START_BPM + BPM_STEP * Math.floor(correct / CORRECT_PER_STEP));
export const levelFor = (correct: number) => Math.floor(correct / CORRECT_PER_STEP) + 1;

export function tierFor(mode: Mode, correct: number): Difficulty {
  if (mode !== 'progressive') return mode;
  if (correct < 8) return 'easy';
  if (correct < 18) return 'medium';
  return 'hard';
}

/** Random word picker that avoids repeats until a tier's pool is exhausted. */
export function makePicker(cat: Category) {
  const used = new Set<number>();
  let last = -1;
  return (tier: Difficulty): WordEntry => {
    let pool = cat.levels.filter((w) => w.difficulty === tier && !used.has(w.id));
    if (!pool.length) {
      cat.levels.filter((w) => w.difficulty === tier).forEach((w) => used.delete(w.id));
      pool = cat.levels.filter((w) => w.difficulty === tier && w.id !== last);
    }
    const w = pool[Math.floor(Math.random() * pool.length)];
    used.add(w.id); last = w.id;
    return w;
  };
}

export function pointsFor(w: WordEntry, elapsedFrac: number, streak: number) {
  const speed = Math.round(100 * Math.max(0, 1 - elapsedFrac));
  const mult = 1 + 0.5 * Math.floor(streak / 5);
  return Math.round((BASE_POINTS[w.difficulty] + speed) * mult);
}

export const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|Instagram|TikTok|musical_ly|BytedanceWebview|Snapchat|Line\/|Twitter|LinkedInApp|GSA\//i;
