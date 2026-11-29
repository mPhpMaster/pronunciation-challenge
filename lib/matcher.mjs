// Pronunciation matcher: normalization + phonetic (Metaphone) + Levenshtein similarity.
import { distance } from 'fastest-levenshtein';

const AR_DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

/** Lowercase, strip accents/punctuation/spaces; unify Arabic letter forms. */
export function normalize(text, lang = 'en') {
  if (!text) return '';
  let s = String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  if (lang.startsWith('ar')) {
    s = s.replace(AR_DIACRITICS, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
    s = s.split(/\s+/).map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w)).join(' ');
  }
  return s.replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Similarity 0..1 based on Levenshtein distance. */
export function similarity(a, b) {
  if (!a && !b) return 1;
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - distance(a, b) / max;
}

/** Compact Metaphone (Lawrence Philips, 1990) for English words. */
export function metaphone(word) {
  let w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  // initial exceptions
  if (/^(kn|gn|pn|ae|wr)/.test(w)) w = w.slice(1);
  if (w[0] === 'x') w = 's' + w.slice(1);
  if (w.startsWith('wh')) w = 'w' + w.slice(2);
  const vowels = 'aeiou';
  const isV = (c) => vowels.includes(c);
  let out = '';
  for (let i = 0; i < w.length; i++) {
    const c = w[i], prev = w[i - 1], next = w[i + 1] || '', next2 = w[i + 2] || '';
    if (c === prev && c !== 'c') continue;
    switch (c) {
      case 'a': case 'e': case 'i': case 'o': case 'u':
        if (i === 0) out += c.toUpperCase(); break;
      case 'b': if (!(prev === 'm' && i === w.length - 1)) out += 'B'; break;
      case 'c':
        if (next === 'i' && next2 === 'a') out += 'X';
        else if (next === 'h') { out += prev === 's' ? 'K' : 'X'; i++; }
        else if ('iey'.includes(next)) { if (prev !== 's') out += 'S'; }
        else out += 'K';
        break;
      case 'd': if (next === 'g' && 'eiy'.includes(next2)) { out += 'J'; i++; } else out += 'T'; break;
      case 'g':
        if (next === 'h' && !(i + 2 < w.length && !isV(next2))) { if (i + 2 >= w.length || isV(next2)) { out += 'K'; i++; } break; }
        if (next === 'h') break;
        if (next === 'n' && (i + 2 === w.length || (next2 === 'e' && w[i + 3] === 'd' && i + 4 === w.length))) break;
        if ('iey'.includes(next) && prev !== 'g') out += 'J'; else out += 'K';
        break;
      case 'h': if (isV(next) && !'cgpst'.includes(prev)) out += 'H'; break;
      case 'k': if (prev !== 'c') out += 'K'; break;
      case 'p': if (next === 'h') { out += 'F'; i++; } else out += 'P'; break;
      case 'q': out += 'K'; break;
      case 's':
        if (next === 'h') { out += 'X'; i++; }
        else if (next === 'i' && (next2 === 'o' || next2 === 'a')) out += 'X';
        else out += 'S';
        break;
      case 't':
        if (next === 'i' && (next2 === 'o' || next2 === 'a')) out += 'X';
        else if (next === 'h') { out += '0'; i++; }
        else if (!(next === 'c' && next2 === 'h')) out += 'T';
        break;
      case 'v': out += 'F'; break;
      case 'w': case 'y': if (isV(next)) out += c.toUpperCase(); break;
      case 'x': out += 'KS'; break;
      case 'z': out += 'S'; break;
      default: out += c.toUpperCase(); // f j l m n r
    }
  }
  return out;
}

/** Candidate phrases from a transcript: whole string plus every 1..3 word window. */
export function candidates(transcript) {
  const words = String(transcript || '').trim().split(/\s+/).filter(Boolean);
  const out = new Set();
  if (words.length) out.add(words.join(' '));
  for (let n = 1; n <= 3; n++)
    for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(' '));
  return [...out];
}

/**
 * Does the spoken transcript match the target word?
 * @returns {{ok:boolean, score:number, heard:string, via:string}}
 */
export function matchWord(transcript, target, { variants = [], lang = 'en', threshold = 0.8, maxExtraWords = 2 } = {}) {
  // Anti-spam: rattling off many words would otherwise pass if any 1..3-word window matches.
  const nWords = String(transcript || '').trim().split(/\s+/).filter(Boolean).length;
  const targetWords = Math.max(...[target, ...variants].map((t) => String(t).trim().split(/\s+/).length));
  if (nWords > targetWords + maxExtraWords) return { ok: false, score: 0, heard: String(transcript || ''), via: 'too-many-words' };
  const targets = [...new Set([target, ...variants].map((t) => normalize(t, lang)).filter(Boolean))];
  const phon = lang.startsWith('en') ? new Set(targets.map(metaphone)) : null;
  let best = { ok: false, score: 0, heard: '', via: 'none' };
  for (const cand of candidates(transcript)) {
    const c = normalize(cand, lang);
    if (!c) continue;
    for (const t of targets) {
      if (c === t) return { ok: true, score: 1, heard: cand, via: 'exact' };
      const s = similarity(c, t);
      if (s > best.score) best = { ok: s >= threshold, score: s, heard: cand, via: 'levenshtein' };
    }
    // Phonetic match: same Metaphone code and reasonably close spelling.
    if (phon && phon.has(metaphone(c))) {
      const s = Math.max(...targets.map((t) => similarity(c, t)));
      if (s + 1e-9 >= Math.max(0.6, threshold - 0.2) && c.length >= 4) return { ok: true, score: Math.max(s, threshold), heard: cand, via: 'phonetic' };
    }
  }
  return best;
}
