// Word database (generated into the JSON shape from the spec: category → levels[]).
import type { Category, Difficulty, WordEntry } from './game';

// Beats per word (time shrinks as BPM rises): at 90 BPM easy=4.0s, medium=4.7s, hard=5.3s.
const BEATS: Record<Difficulty, number> = { easy: 6, medium: 7, hard: 8 };

const EN: Record<Difficulty, string> = {
  easy: 'apple banana chocolate elephant guitar pizza window yellow summer rabbit purple garden tomato camera butterfly pencil mountain doctor orange jacket monkey rocket coffee sandwich ocean dragon planet kitchen puzzle lemon',
  medium: 'february library wednesday vegetable comfortable temperature chimney pronunciation especially environment restaurant jewelry espresso almond salmon receipt subtle yacht choir queue genre aisle cupboard sword tongue muscle castle island knight knife often schedule psychology thoroughly squirrel',
  hard: 'worcestershire colonel quinoa epitome hyperbole anemone onomatopoeia phenomenon rural mischievous entrepreneur isthmus synecdoche prestidigitation ignominious gnocchi pneumonia choreography cacophony antidisestablishmentarianism supercalifragilisticexpialidocious massachusetts arkansas leicester edinburgh gloucester quay conscientious idiosyncratic otorhinolaryngologist',
};
// phonetic_variants: how a recognizer may spell the spoken word (homophones, splits)
const EN_VARIANTS: Record<string, string[]> = {
  worcestershire: ['worcester shire', 'wooster shire', 'woostershire', 'wustershire', 'woostersher'],
  colonel: ['kernel'], quay: ['key'], choir: ['quire'], aisle: ['isle', "i'll"], knight: ['night'], queue: ['q', 'cue'],
  leicester: ['lester'], gloucester: ['gloster'], edinburgh: ['edinborough', 'edinboro'], arkansas: ['arkansaw'],
  gnocchi: ['nyoki', 'nokey', 'yokey'], quinoa: ['keenwah', 'keen wah'], epitome: ['epitomy'], hyperbole: ['hyperbolee'],
  anemone: ['anemoni'], yacht: ['yaht'], salmon: ['sammon'], genre: ['jonra'], jewelry: ['jewellery'], pneumonia: ['newmonia'],
  isthmus: ['ismus', 'isthmas'], synecdoche: ['sinekdoki', 'synecdochy'], knife: ['nife'], schedule: ['skedule'],
  mischievous: ['mischevious'], sword: ['sord'], often: ['offen'], cupboard: ['cubbard'], receipt: ['receit'],
  massachusetts: ['massachusets'], supercalifragilisticexpialidocious: ['super califragilistic expialidocious'],
  otorhinolaryngologist: ['otolaryngologist'], muscle: ['mussel'], rural: ['rurel'],
};

const AR: Record<Difficulty, string> = {
  easy: 'كتاب مدرسة شمس قمر بحر سيارة تفاحة برتقال حديقة طائرة فراشة نافذة',
  medium: 'مستشفى مكتبة استراحة تلفزيون بطاطس مثلثات مستقبل اجتماع استقبال مغناطيس كهرباء ثلاجة',
  hard: 'مستشفيات استقلالية مسؤوليات استراتيجية ديمقراطية بيروقراطية أخطبوط القسطنطينية استثنائية المتخصصون تكنولوجيا سيكولوجية',
};
const AR_VARIANTS: Record<string, string[]> = {
  'مستشفى': ['مستشفي'], 'تلفزيون': ['تلفاز', 'تليفزيون'], 'تكنولوجيا': ['تكنلوجيا'], 'استراتيجية': ['إستراتيجية'], 'كهرباء': ['الكهربا'],
};

function build(src: Record<Difficulty, string>, variants: Record<string, string[]>, english: boolean): WordEntry[] {
  let id = 0;
  return (Object.keys(src) as Difficulty[]).flatMap((d) =>
    src[d].split(' ').map((w) => ({
      id: ++id,
      word: english ? w[0].toUpperCase() + w.slice(1) : w,
      phonetic_variants: english ? [w, ...(variants[w] ?? [])] : variants[w] ?? [],
      difficulty: d,
      beats: BEATS[d],
    })),
  );
}

export const WORDS: { categories: Category[] } = {
  categories: [
    { category: 'tricky_english', label: 'كلمات إنجليزية صعبة', lang: 'en-US', levels: build(EN, EN_VARIANTS, true) },
    { category: 'arabic_tongue', label: 'كلمات عربية طويلة', lang: 'ar-SA', levels: build(AR, AR_VARIANTS, false) },
  ],
};
