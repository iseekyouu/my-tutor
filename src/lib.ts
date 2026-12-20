export type Word = {
  id: number;
  word: string; // иностранное слово
  translation: string; // русский перевод ("" — нет)
  english: string; // английский перевод ("" — нет)
  thai: string; // тайское написание ("" — нет), по нему озвучка
  note: string; // комментарий: как произносится на деле, где употребляется ("" — нет)
  tags: string[]; // теги-группы, в нижнем регистре
  hard: number | null; // трудное: сколько раз подряд верно (0…HARD_STREAK-1); null — не трудное
};

/** Сколько раз подряд (в разных тренировках) ответить верно, чтобы слово перестало быть трудным */
export const HARD_STREAK = 3;

export type NewWord = { word: string; translation?: string; english?: string; thai?: string; note?: string; tags?: string[] };

export type Direction = "foreign" | "native"; // что показываем
export type Settings = { direction: Direction; strictTones: boolean };

/**
 * overruled — ответ сочли неверным, но пользователь засчитал его (верно по смыслу, опечатка);
 * known — «Знаю»: засчитано без ввода
 */
export type Result = { word: Word; success: boolean; given: string; revealed: boolean; overruled?: boolean; known?: boolean };

// v2: «Учитывать тоны» по умолчанию выключено. Из v1 переносится только направление —
// там тоны были включены по умолчанию и сохранялись сразу при первом открытии
const SETTINGS_KEY = "lingo.settings.v2";
const OLD_SETTINGS_KEY = "lingo.settings.v1";
const DEFAULT_SETTINGS: Settings = { direction: "foreign", strictTones: false };

// Настройки — локально на устройстве; словарь — на сервере (см. api.ts)
export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
    const old = localStorage.getItem(OLD_SETTINGS_KEY);
    if (old) {
      const { direction } = JSON.parse(old) as Partial<Settings>;
      if (direction === "foreign" || direction === "native") return { ...DEFAULT_SETTINGS, direction };
    }
  } catch {
    /* хранилище недоступно или битое значение */
  }
  return DEFAULT_SETTINGS;
}
export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* хранилище недоступно */
  }
}

/**
 * Ключ для поиска дублей: без учёта регистра, лишних пробелов и черты среднего
 * тона (nāam = naam). Остальные тоны различаются: náam ≠ nàam.
 */
export const wordKey = (s: string) =>
  s.normalize("NFD").toLowerCase().replace(/\u0304/g, "").replace(/\s+/g, " ").trim().normalize("NFC");

/** Теги: без пробелов по краям, в нижнем регистре, без пустых и повторов. */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out = tags
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(out)];
}

/** Переводы слова для показа: «дом · house». */
export const meaning = (w: Pick<Word, "translation" | "english">) =>
  [w.translation, w.english].filter((s) => s?.trim()).join(" · ");

/**
 * Разбор массового ввода, по строке: «слово - перевод» или «слово - перевод - english»
 * (разделители — – = с пробелами вокруг, или Tab). Пустой русский: «слово - - house».
 */
export function parseBulk(text: string): NewWord[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+[-–—=](?=\s|$)|\t/).map((s) => s.trim());
      if (parts.length < 2 || parts.length > 3 || !parts[0]) return null;
      const w: NewWord = { word: parts[0], translation: parts[1] };
      if (parts[2]) w.english = parts[2];
      return w.translation || w.english ? w : null;
    })
    .filter((w): w is NewWord => !!w);
}

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Тайские тоновые знаки: ไม้เอก ไม้โท ไม้ตรี ไม้จัตวา
const THAI_TONES = /[่-๋]/g;
// Комбинируемые диакритики латиницы (тоны в транслитерации: à á â ǎ …)
const LATIN_DIACRITICS = /[̀-ͯ]/g;

// Средний тон: «ā» и «a» — одно и то же (черту можно ставить, а можно нет)
const MID_TONE = /\u0304/g;

function normalize(s: string, strictTones: boolean): string {
  let r = s.normalize("NFD").toLowerCase().replace(MID_TONE, "");
  if (!strictTones) r = r.replace(THAI_TONES, "").replace(LATIN_DIACRITICS, "");
  return r
    .replace(/[.,!?;:"«»()]/g, " ")
    .replace(/[-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFC");
}

/**
 * Ключ для поиска по словарю без учёта тонов и дефисов: «krang» находит «kráng», «dii jai» — «dii-jai».
 * Знаки снимаются только с латинских букв — «й» и «ё» в русском остаются собой.
 */
export const searchKey = (s: string) =>
  s
    .normalize("NFD")
    .toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .replace(/[-–—\s]+/g, " ") // дефис и пробел — одно и то же: «dii jai» находит «dii-jai»
    .normalize("NFC");

/** Подсказка при вводе слова: слово из словаря и, если оно есть отдельной записью, его перевод */
export type Completion = { text: string; hint: string };

// Границы слов в транслитерации: пробелы и знаки препинания (дефис — часть слова)
const WORD_SEP = /[\s,;.!?()«»"]+/;

/** Отдельные слова из записей словаря (и из фраз) — без повторов; перевод — у слов-записей. */
export function completionsFrom(words: Pick<Word, "word" | "translation" | "english">[]): Completion[] {
  const hints = new Map(words.map((w) => [w.word.trim().normalize("NFC"), meaning(w)]));
  const seen = new Set<string>();
  const out: Completion[] = [];
  for (const w of words)
    for (const part of w.word.normalize("NFC").split(WORD_SEP)) {
      if (!part || seen.has(part)) continue;
      seen.add(part);
      out.push({ text: part, hint: hints.get(part) ?? "" });
    }
  return out;
}

/** Слово, которое сейчас набирается: от последнего пробела (знака) до курсора. */
export function tokenAt(value: string, caret: number): { start: number; token: string } {
  const before = value.slice(0, caret);
  const m = before.match(/[^\s,;.!?()«»"]*$/);
  const token = m ? m[0] : "";
  return { start: caret - token.length, token };
}

/**
 * Подсказки к набираемому слову: начинаются с него без учёта тонов и регистра.
 * Набранное уже точно совпадает со словом из словаря — подсказок нет.
 */
export function suggest(token: string, all: Completion[], limit = 5): Completion[] {
  const t = searchKey(token);
  if (!t || all.some((c) => c.text === token.normalize("NFC"))) return [];
  return all
    .filter((c) => searchKey(c.text).startsWith(t))
    .sort((a, b) => Number(!a.hint) - Number(!b.hint) || a.text.length - b.text.length || a.text.localeCompare(b.text))
    .slice(0, limit);
}

/** Варианты правильного ответа: «дом, здание» или «дом / здание» или «дом; здание». */
export function variants(answer: string): string[] {
  return answer.split(/[,;/]/).map((s) => s.trim()).filter(Boolean);
}

/** Ответ верен, если совпал с любым вариантом любого из правильных ответов (рус. или англ.). */
export function isCorrect(given: string, answer: string | string[], strictTones: boolean): boolean {
  const g = normalize(given, strictTones);
  if (!g) return false;
  return (Array.isArray(answer) ? answer : [answer])
    .filter((a) => a.trim())
    .some((a) => variants(a).some((v) => normalize(v, strictTones) === g) || normalize(a, strictTones) === g);
}

/**
 * Тайский текст, подобранный сервером: как читается, уверен ли сервер, что это то самое слово,
 * и введённая транслитерация, исправленная по произношению (тоны, долгота гласных).
 */
export type ThaiGuess = {
  thai: string;
  reading: string;
  sure: boolean;
  corrected: string;
  /** Ответила полноценная модель — исправлению слова можно верить (запасная lite тоны путает) */
  checked: boolean;
};

const norm = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

/** Чем предложить заменить слово ("" — нечем или слово и так верное) */
export function fixFor(word: string, g: ThaiGuess): string {
  // Уверенно — исправленное слово; под сомнением — как читается подобранное тайское
  const fix = (g.sure ? g.corrected : g.reading || g.corrected).trim();
  return fix && norm(fix) !== norm(word) ? fix : "";
}

/** Есть о чём сказать: написание под сомнением или слово записано неточно */
/**
 * Есть что сказать пользователю: Gemini прочитал подобранное тайское иначе, чем записано слово,
 * или подсказал, как записать слово точнее. Тайское взято просто из перевода (Gemini не ответил,
 * прочтения нет) — предложить нечего, подсказку не показываем.
 */
export const hasDoubt = (word: string, g: ThaiGuess) => (!g.sure && !!g.reading.trim()) || (g.checked && !!fixFor(word, g));
