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

// Korean: one-syllable rhymes and two-syllable pairs that differ by one sound
const KO: Card[][] = [
  [c('곰', '🐻'), c('공', '⚽'), c('콩', '🫘')],
  [c('말', '🐴'), c('달', '🌙'), c('발', '🦶'), c('알', '🥚')],
  [c('불', '🔥'), c('물', '💧'), c('풀', '🌿')],
  [c('배', '🍐'), c('개', '🐶'), c('새', '🐦')],
  [c('고래', '🐳'), c('노래', '🎵')],
  [c('토끼', '🐰'), c('도끼', '🪓')],
  [c('모자', '🧢'), c('피자', '🍕')],
  [c('사과', '🍎'), c('사자', '🦁')],
  [c('귤', '🍊'), c('굴', '🦪')],
  [c('바다', '🌊'), c('바나나', '🍌')],
  [c('차', '🚗'), c('자', '📏')],
  [c('별', '⭐'), c('벌', '🐝'), c('뱀', '🐍')],
];

export const FAMILIES: Family[] = [
  ...EN.map((cards, i) => ({ id: `en-${i}`, lang: 'en-US', cards })),
  ...AR.map((cards, i) => ({ id: `ar-${i}`, lang: 'ar-SA', cards })),
  ...KO.map((cards, i) => ({ id: `ko-${i}`, lang: 'ko-KR', cards })),
];

export const LANGS = [
  { lang: 'en-US', label: 'English', badge: 'EN' },
  { lang: 'ar-SA', label: 'العربية', badge: 'ع' },
  { lang: 'ko-KR', label: '한국어', badge: '한' },
];
