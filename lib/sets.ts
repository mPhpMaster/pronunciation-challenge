// Picture-word families: words inside a family sound alike (that is what twists the tongue).
// `variants` are other spellings a speech recogniser may write for the same sound (homophones).
export interface Card { word: string; emoji: string; variants: string[] }
export interface Family { id: string; lang: string; cards: Card[] }

const c = (word: string, emoji: string, ...variants: string[]): Card => ({ word, emoji, variants });

const EN: Card[][] = [
  [c('cat', '🐱', 'kat', 'cats'), c('hat', '🎩', 'hats'), c('bat', '🦇', 'bats'), c('rat', '🐀', 'rats')],
  [c('bee', '🐝', 'be', 'b'), c('tree', '🌳'), c('key', '🔑', 'ki'), c('tea', '🍵', 'tee', 't')],
  [c('rock', '🪨', 'rok'), c('clock', '⏰'), c('sock', '🧦', 'sox', 'socks'), c('lock', '🔒', 'lok')],
  [c('cake', '🍰'), c('snake', '🐍'), c('steak', '🥩', 'stake')],
  [c('star', '⭐'), c('car', '🚗'), c('guitar', '🎸')],
  [c('moon', '🌙'), c('spoon', '🥄'), c('balloon', '🎈')],
  [c('fox', '🦊'), c('box', '📦'), c('socks', '🧦', 'sox', 'sock')],
  [c('bear', '🐻', 'bare'), c('pear', '🍐', 'pair', 'pare'), c('chair', '🪑'), c('hair', '💇', 'hare')],
  [c('dog', '🐶'), c('frog', '🐸'), c('hog', '🐗')],
  [c('goat', '🐐'), c('boat', '⛵'), c('coat', '🧥'), c('note', '🎵')],
  [c('whale', '🐳', 'wail', 'wale'), c('snail', '🐌'), c('mail', '📧', 'male')],
  [c('duck', '🦆'), c('truck', '🚚'), c('luck', '🍀')],
  [c('parrot', '🦜'), c('carrot', '🥕', 'carat', 'karat')],
  [c('eye', '👁️', 'i', 'aye'), c('pie', '🥧', 'pi'), c('tie', '👔', 'thai'), c('fly', '🪰')],
  [c('king', '👑'), c('ring', '💍', 'wring'), c('sing', '🎤')],
  [c('mouse', '🐭'), c('house', '🏠')],
  [c('rain', '🌧️', 'reign'), c('train', '🚆'), c('brain', '🧠'), c('plane', '🛩️', 'plain')],
  [c('bell', '🔔'), c('shell', '🐚')],
  [c('corn', '🌽'), c('horn', '📯'), c('unicorn', '🦄')],
  [c('fish', '🐟'), c('dish', '🍽️')],
];

// "Don't read" runner: color names, painted in another color on the boards. `css` is the paint.
export type InkColor = 'red' | 'yellow' | 'blue' | 'green' | 'pink' | 'orange' | 'purple';
export interface RunnerColor { key: InkColor; css: string; card: Card }
const INK: Record<InkColor, string> = { red: '#ef4444', yellow: '#facc15', blue: '#3b82f6', green: '#22c55e', pink: '#f472b6', orange: '#fb923c', purple: '#a855f7' };
const rc = (key: InkColor, word: string, ...variants: string[]): RunnerColor => ({ key, css: INK[key], card: c(word, '', ...variants) });
export const RUNNER_COLORS: Record<string, RunnerColor[]> = {
  'en-US': [rc('red', 'red', 'read', 'rad'), rc('yellow', 'yellow'), rc('blue', 'blue', 'blew'), rc('green', 'green'), rc('pink', 'pink'), rc('orange', 'orange'), rc('purple', 'purple')],
};

export const FAMILIES: Family[] = [
  ...EN.map((cards, i) => ({ id: `en-${i}`, lang: 'en-US', cards })),
];

/** The game is English only. */
export const LANG = 'en-US';
