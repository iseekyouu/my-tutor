import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "./db";
import { plainLatin } from "./gemini";
import { completionsFrom, fixFor, hasDoubt, isCorrect, parseBulk, searchKey, suggest, tokenAt } from "../src/lib";

describe("db", () => {
  test("добавление, правка, удаление", () => {
    const db = openDb(":memory:");
    const [a, b] = db.add([
      { word: " สวัสดี ", translation: "привет" },
      { word: "ม้า", translation: "лошадь" },
    ]);
    expect(a.word).toBe("สวัสดี");
    expect(b.hard).toBeNull();
    expect(db.list().map((w) => w.word)).toEqual(["ม้า", "สวัสดี"]);

    expect(db.update(a.id, { word: "สวัสดี", translation: "привет, здравствуй" })?.translation).toBe("привет, здравствуй");
    expect(db.update(999, { word: "x", translation: "y" })).toBeNull();

    const c = db.update(a.id, { word: "สวัสดี", english: "hello" });
    expect(c).toMatchObject({ translation: "", english: "hello" });

    expect(db.remove(b.id)).toBe(true);
    expect(db.remove(b.id)).toBe(false);
    expect(db.list()).toHaveLength(1);
  });

  test("трудное слово: ошибка — трудное; 3 раза подряд верно — уже нет; ошибка сбрасывает серию", () => {
    const db = openDb(":memory:");
    const [w, other] = db.add([{ word: "แมว", translation: "кошка" }, { word: "หมา", translation: "собака" }]);
    const hard = () => db.get(w.id)!.hard;
    db.saveResults([{ id: w.id, success: true }]);
    expect(hard()).toBeNull(); // верный ответ не делает слово трудным
    db.saveResults([{ id: w.id, success: false }, { id: other.id, success: true }]);
    expect(hard()).toBe(0);
    expect(db.get(other.id)!.hard).toBeNull();
    db.saveResults([{ id: w.id, success: true }]);
    db.saveResults([{ id: w.id, success: true }]);
    expect(hard()).toBe(2);
    db.saveResults([{ id: w.id, success: false }]);
    expect(hard()).toBe(0); // ошибка — серия с нуля
    for (let i = 0; i < 3; i++) db.saveResults([{ id: w.id, success: true }]);
    expect(hard()).toBeNull();
    db.saveResults([{ id: 999, success: false }]); // удалённое во время теста слово — пропускается
  });
});

describe("теги", () => {
  test("сохраняются, чистятся, правятся", () => {
    const db = openDb(":memory:");
    const [w] = db.add([{ word: "náam", translation: "вода", tags: [" Еда ", "еда", "", "напитки"] }]);
    expect(w.tags).toEqual(["еда", "напитки"]);
    expect(db.list()[0].tags).toEqual(["еда", "напитки"]);
    // без tags в правке — теги не трогаются
    expect(db.update(w.id, { word: "náam", translation: "вода!" })?.tags).toEqual(["еда", "напитки"]);
    expect(db.update(w.id, { word: "náam", translation: "вода", tags: [] })?.tags).toEqual([]);
  });
});

describe("дубли", () => {
  test("дубли пропускаются при добавлении и находятся", () => {
    const db = openDb(":memory:");
    db.add([{ word: "náam", translation: "вода" }]);
    const created = db.add([
      { word: " NÁAM ", translation: "x" }, // дубль: регистр и пробелы
      { word: "nàam", translation: "другой тон — не дубль" },
      { word: "maa", english: "come" },
      { word: "māa", english: "дубль внутри пачки (средний тон с чертой)" },
    ]);
    expect(created.map((w) => w.word)).toEqual(["nàam", "maa"]);
    expect(db.findDuplicate("Náam")?.translation).toBe("вода");
    expect(db.findDuplicate("náam", db.findDuplicate("náam")!.id)).toBeNull();
    expect(db.findDuplicate("ไม่มี")).toBeNull();
  });
});

describe("проверка ответа", () => {
  test("варианты и регистр", () => {
    expect(isCorrect("Здравствуй ", "привет, здравствуй", true)).toBe(true);
    expect(isCorrect("пока", "привет", true)).toBe(false);
    expect(isCorrect("", "x", true)).toBe(false);
  });
  test("русский или английский перевод", () => {
    expect(isCorrect("Hello", ["привет", "hello, hi"], true)).toBe(true);
    expect(isCorrect("hi", ["привет", "hello, hi"], true)).toBe(true);
    expect(isCorrect("привет", ["привет", ""], true)).toBe(true);
    expect(isCorrect("пока", ["привет", "hello"], true)).toBe(false);
    expect(isCorrect("", ["", ""], true)).toBe(false);
  });
  test("тоны", () => {
    expect(isCorrect("มา", "ม้า", true)).toBe(false);
    expect(isCorrect("มา", "ม้า", false)).toBe(true);
    expect(isCorrect("sa wat dii", "sà-wàt-dii", true)).toBe(false);
    expect(isCorrect("sa wat dii", "sà-wàt-dii", false)).toBe(true);
    expect(isCorrect("sà-wàt-dii", "sà-wàt-dii", true)).toBe(true);
  });
  test("средний тон: с чертой и без — одно и то же", () => {
    expect(isCorrect("nāam", "naam", true)).toBe(true);
    expect(isCorrect("naam", "nāam", true)).toBe(true);
    expect(isCorrect("nāam", "náam", true)).toBe(false);
  });
  test("массовый ввод", () => {
    expect(parseBulk("สวัสดี - привет\nплохая строка\nแมว\tкошка")).toEqual([
      { word: "สวัสดี", translation: "привет" },
      { word: "แมว", translation: "кошка" },
    ]);
    expect(parseBulk("สวัสดี - привет - hello\nแมว - - cat\nsà-wàt-dii - привет\nx - -")).toEqual([
      { word: "สวัสดี", translation: "привет", english: "hello" },
      { word: "แมว", translation: "", english: "cat" },
      { word: "sà-wàt-dii", translation: "привет" },
    ]);
  });
});

describe("миграция", () => {
  test("старая база без колонки english", () => {
    const { Database } = require("bun:sqlite");
    const path = `${require("os").tmpdir()}/slovarik-migrate-${Date.now()}.db`;
    const old = new Database(path);
    old.run("CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL, translation TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
    old.run("INSERT INTO words (word, translation) VALUES ('แมว', 'кошка')");
    old.close();
    const db = openDb(path);
    expect(db.list()[0]).toMatchObject({ word: "แมว", translation: "кошка", english: "", thai: "", tags: [] });
    db.close();
    require("fs").rmSync(path, { force: true });
  });
});

describe("озвучка", () => {
  test("слово тайскими буквами озвучивается как есть, без перевода", async () => {
    const { thaiText } = await import("./tts");
    expect(await thaiText({ word: "วันจันทร์", thai: "", english: "monday", translation: "" })).toEqual({ thai: "วันจันทร์", reading: "", sure: true, corrected: "", checked: false });
  });
  test("тайское написание озвучивается вместо перевода", async () => {
    const { thaiText } = await import("./tts");
    expect(await thaiText({ word: "wan jan", thai: " วันจันทร์ ", english: "monday", translation: "" })).toEqual({ thai: "วันจันทร์", reading: "", sure: true, corrected: "", checked: false });
  });
  describe("подбор без тайского написания", () => {
    const realFetch = globalThis.fetch;
    const realKey = process.env.GEMINI_API_KEY;
    beforeEach(() => (process.env.GEMINI_API_KEY = "test"));
    afterEach(() => {
      globalThis.fetch = realFetch;
      if (realKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = realKey;
    });
    const gemini = (answer: object) =>
      (globalThis.fetch = (async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] })) as any);

    test("Gemini подтвердил, что слово звучит так же, — можно сохранять", async () => {
      const { thaiText } = await import("./tts");
      gemini({ thai: "หมด", reading: "mòt", matches: true, corrected: "mòt" });
      expect(await thaiText({ word: "mot-1", thai: "", english: "finish", translation: "" })).toEqual({ thai: "หมด", reading: "mòt", sure: true, corrected: "mòt", checked: true });
    });
    test("Gemini выбрал слово, которое звучит иначе, — сомнительно", async () => {
      const { thaiText } = await import("./tts");
      gemini({ thai: "เผ็ด", reading: "phèt", matches: false, corrected: "phèt" });
      expect(await thaiText({ word: "aroi-1", thai: "", english: "spicy", translation: "" })).toEqual({ thai: "เผ็ด", reading: "phèt", sure: false, corrected: "phèt", checked: true });
    });
    test("flash упёрся в лимит — отвечает запасная lite", async () => {
      const { thaiText } = await import("./tts");
      const asked: string[] = [];
      globalThis.fetch = (async (url: string) => {
        asked.push(String(url).match(/models\/([^:]+)/)?.[1] ?? "");
        return String(url).includes("flash-lite")
          ? Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ thai: "หมด", reading: "mot", matches: true, corrected: "mot" }) }] } }] })
          : new Response("", { status: 429 });
      }) as any;
      // Ответила запасная lite — исправлению слова не верим
      expect(await thaiText({ word: "mot-3", thai: "", english: "finish", translation: "" })).toMatchObject({ thai: "หมด", checked: false });
      expect(asked).toEqual(["gemini-flash-latest", "gemini-flash-lite-latest"]);
    });
    test("flash завис — не ждём, отвечает lite", async () => {
      const { thaiText } = await import("./tts");
      process.env.GEMINI_TIMEOUT_MS = "50";
      try {
        globalThis.fetch = (async (url: string, init: RequestInit) =>
          String(url).includes("flash-lite")
            ? Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ thai: "เบื่อ", reading: "bùea", matches: false, corrected: "bùea" }) }] } }] })
            : new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as any;
        expect(await thaiText({ word: "bêua-2", thai: "", english: "", translation: "скучно" })).toMatchObject({ thai: "เบื่อ", reading: "bùea", sure: false, checked: false });
      } finally {
        delete process.env.GEMINI_TIMEOUT_MS;
      }
    });
    test("Gemini недоступен — перевод значения через Google только для звука", async () => {
      const { thaiText } = await import("./tts");
      globalThis.fetch = (async (url: string) =>
        String(url).includes("generativelanguage") ? new Response("", { status: 503 }) : Response.json([[["เสร็จ", "finish"]]])) as any;
      expect(await thaiText({ word: "mot-2", thai: "", english: "finish", translation: "" })).toEqual({ thai: "เสร็จ", reading: "", sure: false, corrected: "", checked: false });
    });
    test("запасной подбор не запоминается — в следующий раз снова спрашиваем Gemini", async () => {
      const { thaiText } = await import("./tts");
      let geminiUp = false;
      globalThis.fetch = (async (url: string) =>
        String(url).includes("generativelanguage")
          ? geminiUp
            ? Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ thai: "เบื่อ", reading: "bèua", matches: true, corrected: "bèua" }) }] } }] })
            : new Response("", { status: 503 })
          : Response.json([[["เบื่อ", "bored"]]])) as any;
      const w = { word: "bêua-1", thai: "", english: "bored", translation: "" };
      expect(await thaiText(w)).toMatchObject({ sure: false, reading: "" });
      geminiUp = true;
      expect(await thaiText(w)).toMatchObject({ sure: true, reading: "bèua", corrected: "bèua" });
    });
  });
  test("тайское написание сохраняется; правка без него его не стирает", () => {
    const db = openDb(":memory:");
    const [w] = db.add([{ word: "wan jan", thai: "วันจันทร์", english: "monday" }]);
    expect(w.thai).toBe("วันจันทร์");
    expect(db.update(w.id, { word: "wan jan", english: "Monday" })?.thai).toBe("วันจันทร์");
    expect(db.update(w.id, { word: "wan jan", english: "Monday", thai: "" })?.thai).toBe("");
    expect(isCorrect("วันจันทร์", ["wan jan", "วันจันทร์"], true)).toBe(true);
  });
  test("get по id", () => {
    const db = openDb(":memory:");
    const [w] = db.add([{ word: "wan jan", english: "monday" }]);
    expect(db.get(w.id)?.english).toBe("monday");
    expect(db.get(999)).toBeNull();
  });
});

describe("таблица тегов", () => {
  test("тег хранится один раз; ненужный тег исчезает", () => {
    const db = openDb(":memory:");
    const [a, b] = db.add([
      { word: "náam", translation: "вода", tags: ["еда", "урок 1"] },
      { word: "khâo", translation: "рис", tags: ["Еда"] },
    ]);
    expect(b.tags).toEqual(["еда"]);
    db.update(a.id, { word: "náam", translation: "вода", tags: ["еда"] });
    expect([...new Set(db.list().flatMap((w) => w.tags))]).toEqual(["еда"]);
    db.remove(a.id);
    db.remove(b.id);
    expect(db.add([{ word: "x", translation: "y" }])[0].tags).toEqual([]);
  });

  test("старая база: теги из колонки JSON переносятся в таблицы", () => {
    const { Database } = require("bun:sqlite");
    const path = `${require("os").tmpdir()}/slovarik-tags-${Date.now()}.db`;
    const old = new Database(path);
    old.run("CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL, translation TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), english TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]')");
    old.run(`INSERT INTO words (word, translation, tags) VALUES ('wan jan', 'понедельник', '["days","урок 1"]'), ('maa', 'идти', 'битое'), ('náam', 'вода', '["days"]')`);
    old.close();
    const db = openDb(path);
    expect(db.list().map((w) => [w.word, w.tags])).toEqual([
      ["náam", ["days"]],
      ["maa", []],
      ["wan jan", ["days", "урок 1"]],
    ]);
    db.close();
    const check = new Database(path);
    expect(check.query("PRAGMA table_info(words)").all().some((c: any) => c.name === "tags")).toBe(false);
    expect(check.query("SELECT name FROM tags ORDER BY name").all()).toEqual([{ name: "days" }, { name: "урок 1" }]);
    check.close();
    // повторный запуск — без изменений
    expect(openDb(path).list()[2].tags).toEqual(["days", "урок 1"]);
    require("fs").rmSync(path, { force: true });
  });
});

describe("комментарий", () => {
  test("сохраняется; правка без него его не стирает", () => {
    const db = openDb(":memory:");
    const [a] = db.add([{ word: "kâo", translation: "рис", note: " на деле звучит «као», в ресторане " }]);
    expect(a.note).toBe("на деле звучит «као», в ресторане");
    expect(db.update(a.id, { word: "kâo", translation: "рис, еда" })!.note).toBe("на деле звучит «као», в ресторане");
    expect(db.update(a.id, { word: "kâo", translation: "рис", note: "" })!.note).toBe("");
    db.close();
  });
});

describe("теги массово", () => {
  test("добавляются и убираются у выбранных слов", () => {
    const db = openDb(":memory:");
    const [a, b, c] = db.add([
      { word: "wan jan", translation: "понедельник", tags: ["урок 1"] },
      { word: "wan ang-kaan", translation: "вторник" },
      { word: "naam", translation: "вода", tags: ["урок 1"] },
    ]);
    let list = db.bulkTags([a.id, b.id, 999], ["Days", "days"], []);
    const tagsOf = (id: number) => list.find((w) => w.id === id)!.tags;
    expect(tagsOf(a.id)).toEqual(["урок 1", "days"]);
    expect(tagsOf(b.id)).toEqual(["days"]);
    expect(tagsOf(c.id)).toEqual(["урок 1"]);
    list = db.bulkTags([a.id, c.id], [], ["урок 1"]);
    expect(tagsOf(a.id)).toEqual(["days"]);
    expect(tagsOf(c.id)).toEqual([]);
    // тег «урок 1» больше ни у кого — исчез из таблицы
    expect(list.flatMap((w) => w.tags)).not.toContain("урок 1");
    db.close();
  });
});

describe("счётчики", () => {
  test("старая база (ok/fail в колонках words): трудными становятся слова, где ошибок больше", () => {
    const { Database } = require("bun:sqlite");
    const path = `${require("os").tmpdir()}/slovarik-scores-${Date.now()}.db`;
    const old = new Database(path);
    old.run("CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL, translation TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), english TEXT NOT NULL DEFAULT '', thai TEXT NOT NULL DEFAULT '')");
    old.run("INSERT INTO words (word, translation, ok, fail) VALUES ('naam', 'вода', 3, 1), ('maa', 'идти', 0, 2)");
    old.close();
    const db = openDb(path);
    expect(db.list().map((w) => [w.word, w.hard])).toEqual([["maa", 0], ["naam", null]]);
    db.close();
    const check = new Database(path);
    expect(check.query("PRAGMA table_info(words)").all().some((c: any) => c.name === "ok" || c.name === "fail")).toBe(false);
    check.close();
    require("fs").rmSync(path, { force: true });
  });

  test("база с таблицей scores: трудные — где ошибок больше, scores удаляется", () => {
    const { Database } = require("bun:sqlite");
    const path = `${require("os").tmpdir()}/slovarik-scores2-${Date.now()}.db`;
    openDb(path).close(); // свежая схема
    const old = new Database(path);
    old.run("INSERT INTO words (word, translation) VALUES ('naam', 'вода'), ('maa', 'идти'), ('pai', 'идти туда')");
    old.run("CREATE TABLE scores (word_id INTEGER PRIMARY KEY, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0)");
    old.run("INSERT INTO scores VALUES (1, 3, 1), (2, 1, 4), (3, 2, 2)");
    old.close();
    const db = openDb(path);
    expect(db.list().map((w) => [w.word, w.hard])).toEqual([["pai", null], ["maa", 0], ["naam", null]]);
    db.close();
    const check = new Database(path);
    expect(check.query("SELECT name FROM sqlite_master WHERE name = 'scores'").get()).toBeNull();
    check.close();
    require("fs").rmSync(path, { force: true });
  });
});

describe("подсказка тайского", () => {
  test("без ключа — понятная ошибка 503", async () => {
    const saved = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const { suggestThai } = await import("./gemini");
    await expect(suggestThai({ word: "wan jan" })).rejects.toMatchObject({ status: 503 });
    if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
  });
});

describe("замена базы при запуске (deploy --with-db)", () => {
  const fs = require("fs");
  const { join } = require("path");
  const tmp = () => fs.mkdtempSync(join(require("os").tmpdir(), "slovarik-import-"));

  test("подменяет базу импортом, прежнюю сохраняет копией (вместе с WAL)", async () => {
    const { applyPendingImport } = await import("./import");
    const dir = tmp();
    const path = join(dir, "data.db");
    const old = openDb(path); // открыта — данные в WAL, как на живом сервере
    old.add([{ word: "старое", translation: "x" }]);
    const fresh = openDb(join(dir, "fresh.db"));
    fresh.add([{ word: "новое", translation: "y", tags: ["t"] }]);
    fresh.close();
    old.close();
    // как scripts/deploy.ts: целостный снимок через VACUUM INTO
    const { Database } = require("bun:sqlite");
    const src = new Database(join(dir, "fresh.db"), { readonly: true });
    src.run(`VACUUM INTO '${path}.import'`);
    src.close();

    const backup = applyPendingImport(path)!;
    expect(fs.existsSync(`${path}.import`)).toBe(false);
    const db = openDb(path);
    expect(db.list().map((w) => [w.word, w.tags])).toEqual([["новое", ["t"]]]);
    db.close();
    const bak = openDb(backup);
    expect(bak.list().map((w) => w.word)).toEqual(["старое"]);
    bak.close();
    expect(applyPendingImport(path)).toBeNull(); // импорта нет — ничего не делает
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("не база словаря — откладывается, старая база остаётся", async () => {
    const { applyPendingImport } = await import("./import");
    const dir = tmp();
    const path = join(dir, "data.db");
    const db = openDb(path);
    db.add([{ word: "старое", translation: "x" }]);
    db.close();
    fs.writeFileSync(`${path}.import`, "не база");
    expect(applyPendingImport(path)).toBeNull();
    expect(fs.existsSync(`${path}.import-bad`)).toBe(true);
    expect(openDb(path).list()[0].word).toBe("старое");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("звуки на диске", () => {
  const dir = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "tts-"));
  const realFetch = globalThis.fetch;
  let calls = 0;
  beforeEach(() => {
    process.env.TTS_DIR = dir;
    calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.TTS_DIR;
  });
  afterAll(() => require("fs").rmSync(dir, { recursive: true, force: true }));

  test("скачанный звук сохраняется файлом и после перезапуска берётся с диска", async () => {
    const { speech, audioPath, forgetAudioMemory } = await import("./tts");
    expect(await speech(" ร้อน ")).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toBe(1);
    expect(await Bun.file(audioPath("ร้อน")).exists()).toBe(true);
    forgetAudioMemory(); // как после перезапуска сервера
    expect(await speech("ร้อน")).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toBe(1); // в Google второй раз не ходили
  });

  test("очистка: удаляются старые звуки, которых нет у слов; свежие и нужные остаются", async () => {
    const fs = require("fs");
    const { speech, audioPath, pruneAudio } = await import("./tts");
    for (const t of ["หมด", "เบื่อ", "เสร็จ"]) await speech(t);
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    fs.utimesSync(audioPath("หมด"), old, old);
    fs.utimesSync(audioPath("เบื่อ"), old, old);
    // หมด — у слова, เบื่อ — ни у кого и старый, เสร็จ — ни у кого, но свежий
    expect(pruneAudio([" หมด ", "", "wan jan"])).toBe(1);
    expect(fs.existsSync(audioPath("หมด"))).toBe(true);
    expect(fs.existsSync(audioPath("เบื่อ"))).toBe(false);
    expect(fs.existsSync(audioPath("เสร็จ"))).toBe(true);
  });

  test("другое тайское написание — другой файл", async () => {
    const { speech, audioPath } = await import("./tts");
    expect(audioPath("น้ำ")).not.toBe(audioPath("น้ำร้อน"));
    await speech("น้ำร้อน");
    expect(calls).toBe(1);
  });
});

describe("подсказка исправления слова", () => {
  test("значки фонетического алфавита — привычными буквами", () => {
    expect(plainLatin("khon lá nʉ̀ng rɔ́ɔi bàat")).toBe("khon lá nùeng róoi bàat");
    expect(plainLatin("lɛ́ɛo dəən sǎaŋ")).toBe("léeo doen sǎang");
    expect(plainLatin("mʉʉ")).toBe("mue");
    expect(plainLatin("mòt")).toBe("mòt");
  });
  const g = (o: Partial<Parameters<typeof fixFor>[1]>) => ({ thai: "หมด", reading: "", sure: true, corrected: "", checked: true, ...o });
  test("слово записано верно — подсказки нет", () => {
    expect(hasDoubt("mòt", g({ corrected: "mòt" }))).toBe(false);
    expect(hasDoubt("Mòt ", g({ corrected: "mòt" }))).toBe(false); // регистр и пробелы не в счёт
    expect(hasDoubt("mot", g({}))).toBe(false); // Gemini не прислал исправление
  });
  test("без тона — предлагается исправленное", () => {
    expect(fixFor("mot", g({ corrected: "mòt" }))).toBe("mòt");
    expect(hasDoubt("mot", g({ corrected: "mòt" }))).toBe(true);
  });
  test("ответила запасная модель — исправление не предлагаем, сомнение в тайском — показываем", () => {
    expect(hasDoubt("mot", g({ corrected: "mòt", checked: false }))).toBe(false);
    expect(hasDoubt("aroi", g({ sure: false, reading: "phèt", checked: false }))).toBe(true);
  });
  test("написание под сомнением — всегда подсказка; замена — исправленное или чтение", () => {
    expect(hasDoubt("aroi", g({ sure: false, reading: "phèt" }))).toBe(true);
    // Тайское из перевода (Gemini не ответил, прочтения нет) — предложить нечего
    expect(hasDoubt("bêua", g({ sure: false, reading: "", checked: false }))).toBe(false);
    expect(fixFor("aroi", g({ sure: false, reading: "phèt" }))).toBe("phèt");
    expect(fixFor("aroi", g({ sure: false, reading: "phèt", corrected: "phet" }))).toBe("phèt");
  });
});

describe("поиск и подсказки слов", () => {
  const dict = completionsFrom([
    { word: "kráng", translation: "раз", english: "" },
    { word: "baang kráng", translation: "иногда", english: "" },
    { word: "gin khâao", translation: "есть", english: "" },
    { word: "khâao", translation: "рис", english: "" },
    { word: "khun òk jàak bâan rêu yang", translation: "ты вышел?", english: "" },
  ]);

  test("поиск без тонов, русский и тайский как есть", () => {
    expect(searchKey("baang KRÁNG").includes(searchKey("krang"))).toBe(true);
    expect(searchKey("йод ёж")).toBe("йод ёж");
    expect(searchKey("gam-lang dii-jai").includes(searchKey("lang dii jai"))).toBe(true);
    expect(searchKey("เข้าใจ")).toBe("เข้าใจ");
  });

  test("слова из фраз — отдельно, без повторов; перевод — у слов-записей", () => {
    expect(dict.filter((c) => c.text === "kráng")).toEqual([{ text: "kráng", hint: "раз" }]);
    expect(dict.find((c) => c.text === "baang")).toEqual({ text: "baang", hint: "" });
  });

  test("набираемое слово — до курсора, после пробела", () => {
    expect(tokenAt("gin kh", 6)).toEqual({ start: 4, token: "kh" });
    expect(tokenAt("gin ", 4)).toEqual({ start: 4, token: "" });
  });

  test("по началу, без тонов; точное совпадение — без подсказок", () => {
    expect(suggest("kh", dict).map((c) => c.text)).toEqual(["khâao", "khun"]);
    expect(suggest("krang", dict).map((c) => c.text)).toEqual(["kráng"]);
    expect(suggest("kráng", dict)).toEqual([]);
    expect(suggest("", dict)).toEqual([]);
    expect(suggest("ang", dict)).toEqual([]);
  });
});
