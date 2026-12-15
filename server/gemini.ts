// Тайское написание слова по транслитерации и переводу — через Gemini (бесплатный тариф).
// Ключ: GEMINI_API_KEY (https://aistudio.google.com/apikey), модель: GEMINI_MODEL.

const THAI = /[\u0E00-\u0E7F]/; // тайский блок Unicode
/**
 * Модели по очереди: flash знает тайские тоны (lite их путает и не замечает неточностей в слове);
 * упёрлись в лимит или модель недоступна — следующая. GEMINI_MODEL — одна своя модель.
 */
const MODELS = () => (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : ["gemini-flash-latest", "gemini-flash-lite-latest"]);

/** Значки фонетического алфавита (их иногда вставляет Gemini) → привычные буквы: nʉ̀ng rɔ́ɔi → nùeng róoi */
export function plainLatin(s: string): string {
  return s
    .normalize("NFD")
    .replace(/ʉ(\p{M}*)ʉ?/gu, "u$1e") // долгая ʉʉ — тоже ue: mʉʉ → mue
    .replace(/ə(\p{M}*)ə?/gu, "o$1e") // dəən → doen
    .replace(/ɔ/g, "o")
    .replace(/ɛ/g, "e")
    .replace(/ŋ/g, "ng")
    .normalize("NFC");
}

export type ThaiQuery = { word: string; english?: string; translation?: string };

export class ThaiError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

/** Подсказка: тайское написание, как оно читается и похоже ли оно на введённое слово */
export type ThaiGuess = {
  thai: string;
  /** Чтение выбранного тайского слова латиницей с тонами — в том же стиле, что слова в словаре */
  reading: string;
  /** Тайское слово звучит как введённое (тоны и мелкие различия в записи не в счёт) */
  matches: boolean;
  /** Введённая транслитерация, исправленная по произношению (тоны, долгота гласных); верная — без изменений */
  corrected: string;
  /** Ответила полноценная модель: исправлению можно верить. lite (запасная при лимите) тоны путает */
  checked: boolean;
};

const STYLE =
  "in the same transliteration style (tone marks: à low, â falling, á high, ǎ rising, no mark — mid; hyphens between syllables of one word, spaces between words, long vowels doubled: aa, ii, uu, ee, oo; plain Latin letters only — no IPA symbols such as ɔ, ɛ, ʉ, ə, ŋ)";
const CORRECTED =
  "Fix only what is wrong — missing or wrong tone marks, vowel length, wrong letters — and keep the learner's other spelling choices. If the given transliteration is already accurate, repeat it exactly, character for character.";

function prompt(q: ThaiQuery) {
  const lines = [
    "You convert a Thai word or phrase from Latin transliteration into Thai script.",
    "The transliteration is the main source: the Thai word you choose must be pronounced like it.",
    "Use the meaning only to choose between words that sound alike, or to decide what the learner meant if the transliteration is inaccurate.",
    "Tone marks in the transliteration: à low, â falling, á high, ǎ rising, no mark — mid. They may be missing or wrong.",
    "",
    "Answer in JSON:",
    "- thai: the Thai script only;",
    `- reading: how your Thai word is pronounced, ${STYLE};`,
    "- matches: true if your Thai word sounds like the given transliteration (ignore tone marks, vowel length and small spelling differences); false if you had to pick a word that sounds different, for example because the transliteration does not fit the meaning;",
    `- corrected: the given transliteration corrected to match the real pronunciation of your Thai word, in the same style as reading. ${CORRECTED}`,
    "",
    `Transliteration: ${q.word}`,
  ];
  if (q.english?.trim()) lines.push(`English meaning: ${q.english.trim()}`);
  if (q.translation?.trim()) lines.push(`Russian meaning: ${q.translation.trim()}`);
  return lines.join("\n");
}

export async function suggestThai(q: ThaiQuery): Promise<ThaiGuess> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ThaiError("На сервере не задан GEMINI_API_KEY", 503);

  const models = MODELS();
  let res: Response | null = null;
  let model = models[0];
  for (const [i, m] of models.entries()) {
    model = m;
    res = await ask(m, key, q).catch(() => null);
    // Не дождались, лимит, перегрузка, нет такой модели — пробуем следующую
    const retry = !res || res.status === 429 || res.status === 404 || res.status >= 500;
    if (!retry || i === models.length - 1) break;
  }
  if (!res) throw new ThaiError("Gemini недоступен");
  if (res.status === 429) throw new ThaiError("Лимит бесплатных запросов Gemini исчерпан, попробуйте позже", 429);
  if (!res.ok) throw new ThaiError(`Gemini ответил ошибкой (${res.status})`);
  return { ...parse(await res.json().catch(() => null)), checked: !model.includes("lite") };
}

/**
 * Сколько ждать ответа модели. Перегруженный flash иногда не отказывает сразу, а держит запрос
 * минуту — тогда переходим к lite. Вместе со звуком укладываемся в 30 с (idleTimeout сервера).
 */
const TIMEOUT_MS = (model: string) => Number(process.env.GEMINI_TIMEOUT_MS) || (model.includes("lite") ? 10_000 : 12_000);

function ask(model: string, key: string, q: ThaiQuery): Promise<Response> {
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS(model)),
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt(q) }] }],
      generationConfig: {
        temperature: 0,
        // flash — без «размышлений»: отвечает в разы быстрее, тоны на проверке не хуже.
        // lite и так не размышляет, а с этой настройкой отвечает ошибкой 400
        ...(model.includes("lite") ? {} : { thinkingConfig: { thinkingBudget: 0 } }),
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { thai: { type: "STRING" }, reading: { type: "STRING" }, matches: { type: "BOOLEAN" }, corrected: { type: "STRING" } },
          required: ["thai", "reading", "matches", "corrected"],
          propertyOrdering: ["thai", "reading", "matches", "corrected"],
        },
      },
    }),
  });
}

function parse(data: any): Omit<ThaiGuess, "checked"> {
  const text: string = data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? "").join("") ?? "";
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { thai: text };
  }
  const thai = String(parsed?.thai ?? "").trim();
  if (!THAI.test(thai)) throw new ThaiError("Gemini не вернул тайское написание");
  const latin = (v: unknown) => {
    const t = plainLatin(String(v ?? "").trim());
    return THAI.test(t) ? "" : t;
  };
  const reading = latin(parsed?.reading);
  // Без чтения сравнить не с чем — считаем сомнительным
  return { thai: thai.normalize("NFC"), reading, matches: parsed?.matches === true && !!reading, corrected: latin(parsed?.corrected) };
}
