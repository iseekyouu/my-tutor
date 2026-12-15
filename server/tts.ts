// Озвучка слова голосом Google. Готовый mp3 сохраняется файлом (папка tts рядом с базой)
// и дальше отдаётся с диска — после перезапуска и деплоя в Google заново не ходим.
// Google читает только тайские буквы, а слова в словаре записаны латиницей,
// поэтому озвучиваем поле «тайское написание», а если оно пустое — тайский текст
// от Gemini (по транслитерации и значению), запасной вариант — Google Translate.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { suggestThai, type ThaiGuess } from "./gemini";

const THAI = /[\u0E00-\u0E7F]/; // тайский блок Unicode
const UA = { "User-Agent": "Mozilla/5.0" };
// Google (перевод и звук) отвечает за секунду; не ответил за 8 с — не ждём дальше
const GOOGLE_TIMEOUT_MS = 8_000;

/** Первый вариант из перевода «hello, hi» → «hello» */
const first = (s: string) => s.split(/[,;/]/)[0].trim();

export type SpeakSource = { word: string; thai: string; english: string; translation: string };

/**
 * Что озвучиваем: тайский текст и насколько он надёжен.
 * sure — написание из словаря или Gemini подтвердил, что слово звучит как введённое;
 * иначе (Gemini сомневается, или текст — перевод значения через Google) его не стоит сохранять молча.
 */
export type SpokenThai = { thai: string; reading: string; sure: boolean; corrected: string; checked: boolean };

// Ответ Gemini — в памяти до перезапуска: повторные нажатия не тратят лимит Gemini
const cache = new Map<string, SpokenThai>();
const CACHE_MAX = 1000;
const inFlight = new Map<string, Promise<SpokenThai | null>>();

/** Тайский текст для озвучки: тайское написание, само слово (если оно тайскими буквами), иначе подсказка Gemini / перевод. */
export async function thaiText(w: SpeakSource): Promise<SpokenThai | null> {
  if (w.thai.trim()) return { thai: w.thai.trim(), reading: "", sure: true, corrected: "", checked: false };
  if (THAI.test(w.word)) return { thai: w.word, reading: "", sure: true, corrected: "", checked: false };
  const key = [w.word, w.english, w.translation].map((s) => s.trim().toLowerCase()).join("\n");
  const cached = cache.get(key);
  if (cached) return cached;
  // Одновременные запросы одного слова (звук + узнать текст) ждут один ответ Gemini
  const running = inFlight.get(key);
  if (running) return running;

  const job = (async (): Promise<SpokenThai | null> => {
    try {
      const g: ThaiGuess = await suggestThai(w);
      const res = { thai: g.thai, reading: g.reading, sure: g.matches, corrected: g.corrected, checked: g.checked };
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(key, res);
      return res;
    } catch {
      // Перевод значения не учитывает само слово — только для звука, не для сохранения.
      // Не запоминаем: в следующий раз снова спросим Gemini — вдруг ответит
      const th = await googleTranslate(w).catch(() => null);
      return th ? { thai: th, reading: "", sure: false, corrected: "", checked: false } : null;
    }
  })();
  inFlight.set(key, job);
  try {
    return await job;
  } finally {
    inFlight.delete(key);
  }
}

/** Перевод значения на тайский через неофициальный Google Translate (бывает заблокирован). */
async function googleTranslate(w: SpeakSource): Promise<string | null> {
  const [sl, text] = w.english.trim() ? ["en", first(w.english)] : ["ru", first(w.translation)];
  if (!text) return null;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=th&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
  if (!res.ok) return null;
  const data: any = await res.json().catch(() => null);
  const th = (data?.[0] ?? []).map((part: any) => part?.[0] ?? "").join("").trim();
  return th || null;
}

// Свежие mp3 — ещё и в памяти. Нужно и для скорости, и для плеера Safari/WebKit: он качает
// звук кусками в нескольких запросах, и все куски должны быть из одного файла.
const audioCache = new Map<string, Uint8Array<ArrayBuffer>>();
const AUDIO_CACHE_MAX = 300; // ~8–25 КБ на слово → до ~5 МБ

/**
 * Папка со звуками: рядом с базой (на сервере /data/tts — на том же томе, переживает деплой
 * и замену базы). Файл называется по хэшу тайского текста: правка тайского написания даёт
 * новый файл, одинаковый текст у разных слов — один файл. В базе связь не хранится.
 */
const audioDir = () => process.env.TTS_DIR ?? join(dirname(resolve(process.env.DB_PATH ?? "data.db")), "tts");
const audioText = (thai: string) => thai.trim().normalize("NFC").slice(0, 200);
const audioName = (text: string) => createHash("sha256").update(text).digest("hex") + ".mp3";
export const audioPath = (text: string) => join(audioDir(), audioName(text));

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Удалить звуки, которых нет ни у одного слова словаря (тайское поправили, слово удалили).
 * Свежие (моложе суток) не трогаем: это может быть звук слова, тайское которого ещё не сохранено.
 * Удалённый нужный звук не теряется — при нажатии 🔊 скачается заново. Возвращает число удалённых.
 */
export function pruneAudio(thaiTexts: string[], now = Date.now()): number {
  const keep = new Set(thaiTexts.map(audioText).filter(Boolean).map(audioName));
  let removed = 0;
  let files: string[];
  try {
    files = readdirSync(audioDir());
  } catch {
    return 0; // папки ещё нет
  }
  for (const name of files) {
    if (keep.has(name) || !(name.endsWith(".mp3") || name.endsWith(".tmp"))) continue;
    const path = join(audioDir(), name);
    try {
      if (now - statSync(path).mtimeMs < DAY_MS) continue;
      unlinkSync(path);
      removed++;
    } catch {
      // файл уже удалён или нет прав — пропускаем
    }
  }
  return removed;
}

/** mp3 с тайской речью (Google ограничивает длину ~200 символов): память → файл → Google. */
export async function speech(thai: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const text = audioText(thai);
  if (!text) return null;
  const cached = audioCache.get(text);
  if (cached) {
    audioCache.delete(text); // свежее — в конец очереди
    audioCache.set(text, cached);
    return cached;
  }
  const mp3 = (await readSaved(text)) ?? (await download(text));
  if (!mp3) return null;
  if (audioCache.size >= AUDIO_CACHE_MAX) audioCache.delete(audioCache.keys().next().value!);
  audioCache.set(text, mp3);
  return mp3;
}

async function readSaved(text: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = Bun.file(audioPath(text));
  try {
    if (!(await file.exists())) return null;
    const mp3 = await file.bytes();
    return mp3.length ? mp3 : null;
  } catch {
    return null;
  }
}

async function download(text: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=th&client=tw-ob&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
  if (!res.ok) return null;
  const mp3 = new Uint8Array(await res.arrayBuffer());
  if (!mp3.length) return null;
  // Сохранить на диск; не вышло (нет места, нет прав) — звук всё равно отдаём
  try {
    const path = audioPath(text);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`; // через временный файл — недописанный mp3 не останется
    await Bun.write(tmp, mp3);
    renameSync(tmp, path);
  } catch (e) {
    console.warn("Не удалось сохранить звук:", e);
  }
  return mp3;
}

/** Для тестов: забыть звуки в памяти (файлы остаются). */
export const forgetAudioMemory = () => audioCache.clear();
