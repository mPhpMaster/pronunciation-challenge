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

const AR: Card[][] = [
  [c('قلب', '❤️'), c('كلب', '🐶')],
  [c('بطة', '🦆', 'بطه'), c('قطة', '🐱', 'قطه')],
  [c('نار', '🔥'), c('فار', '🐭', 'فأر'), c('دار', '🏠'), c('قطار', '🚆')],
  [c('تاج', '👑'), c('دجاج', '🐔', 'دجاجة'), c('أمواج', '🌊', 'امواج')],
  [c('باب', '🚪'), c('كتاب', '📕'), c('سحاب', '☁️')],
  [c('جمل', '🐪'), c('جبل', '⛰️'), c('عسل', '🍯')],
  [c('قمر', '🌙'), c('شجر', '🌳', 'شجرة'), c('مطر', '🌧️')],
  [c('ورد', '🌹', 'وردة'), c('قرد', '🐒')],
  [c('موز', '🍌'), c('جوز', '🥥'), c('لوز', '🌰')],
  [c('خروف', '🐑'), c('حروف', '🔤')],
  [c('سمكة', '🐟', 'سمكه'), c('شبكة', '🕸️', 'شبكه')],
  [c('فيل', '🐘'), c('نخيل', '🌴'), c('منديل', '🧻')],
];

// Korean: one-syllable families that differ by a single sound (곰/공/콩), plus two-syllable rhymes.
// No homophones in a family: 개/게 and 배(pear)/배(boat) sound the same, so they are never together.
const KO: Card[][] = [
  [c('곰', '🐻'), c('공', '⚽'), c('콩', '🫘')],
  [c('말', '🐴'), c('발', '🦶'), c('알', '🥚'), c('쌀', '🍚')],
  [c('물', '💧'), c('불', '🔥'), c('풀', '🌿'), c('굴', '🦪')],
  [c('달', '🌙'), c('닭', '🐔', '닥'), c('탈', '🎭')],
  [c('배', '🍐'), c('개', '🐶'), c('새', '🐦'), c('해', '☀️')],
  [c('별', '⭐'), c('벌', '🐝'), c('뱀', '🐍')],
  [c('고래', '🐳'), c('노래', '🎵'), c('모래', '🏖️')],
  [c('사자', '🦁'), c('상자', '📦'), c('모자', '🧢')],
  [c('오이', '🥒'), c('오리', '🦆'), c('우유', '🥛')],
  [c('바다', '🌊'), c('바지', '👖'), c('나비', '🦋')],
  [c('가방', '🎒'), c('가위', '✂️'), c('가지', '🍆')],
  [c('꽃', '🌸', '꼿'), c('꿀', '🍯'), c('꿈', '💭')],
];
// "Don't read" runner: color names, painted in another color on the boards. `css` is the paint.
export type InkColor = 'red' | 'yellow' | 'blue' | 'green' | 'pink' | 'orange' | 'purple';
export interface RunnerColor { key: InkColor; css: string; card: Card }
const INK: Record<InkColor, string> = { red: '#ef4444', yellow: '#facc15', blue: '#3b82f6', green: '#22c55e', pink: '#f472b6', orange: '#fb923c', purple: '#a855f7' };
const rc = (key: InkColor, word: string, ...variants: string[]): RunnerColor => ({ key, css: INK[key], card: c(word, '', ...variants) });
export const RUNNER_COLORS: Record<string, RunnerColor[]> = {
  'en-US': [rc('red', 'red', 'read', 'rad'), rc('yellow', 'yellow'), rc('blue', 'blue', 'blew'), rc('green', 'green'), rc('pink', 'pink'), rc('orange', 'orange'), rc('purple', 'purple')],
  'ar-SA': [rc('red', 'أحمر', 'احمر', 'حمرا', 'حمراء'), rc('yellow', 'أصفر', 'اصفر', 'صفرا', 'صفراء'), rc('blue', 'أزرق', 'ازرق', 'زرقا', 'زرقاء'), rc('green', 'أخضر', 'اخضر', 'خضرا', 'خضراء'), rc('pink', 'وردي', 'زهري', 'بمبي'), rc('orange', 'برتقالي', 'برتقاني'), rc('purple', 'بنفسجي', 'موف')],
  'ko-KR': [rc('red', '빨강', '빨간색', '빨간'), rc('yellow', '노랑', '노란색', '노란'), rc('blue', '파랑', '파란색', '파란'), rc('green', '초록', '초록색'), rc('pink', '분홍', '분홍색', '핑크'), rc('orange', '주황', '주황색'), rc('purple', '보라', '보라색')],
};

export const FAMILIES: Family[] = [
  ...EN.map((cards, i) => ({ id: `en-${i}`, lang: 'en-US', cards })),
  ...AR.map((cards, i) => ({ id: `ar-${i}`, lang: 'ar-SA', cards })),
  ...KO.map((cards, i) => ({ id: `ko-${i}`, lang: 'ko-KR', cards })),
];

/** `ui` = interface language, `whisper` = whisper.cpp language code */
export const LANGS = [
  { lang: 'en-US', label: 'English', badge: 'EN', ui: 'en', whisper: 'en' },
  { lang: 'ar-SA', label: 'العربية', badge: 'ع', ui: 'ar', whisper: 'ar' },
  { lang: 'ko-KR', label: '한국어', badge: '한', ui: 'ko', whisper: 'ko' },
] as const;
