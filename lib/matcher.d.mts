export function normalize(text: string, lang?: string): string;
export function similarity(a: string, b: string): number;
export function metaphone(word: string): string;
export function candidates(transcript: string): string[];
export function matchWord(transcript: string, target: string, opts?: { variants?: string[]; lang?: string; threshold?: number }): { ok: boolean; score: number; heard: string; via: string };
