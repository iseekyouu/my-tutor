import { Database } from "bun:sqlite";
import { cleanTags, wordKey } from "../src/lib";

export type WordRow = {
  id: number;
  word: string;
  translation: string; // русский перевод ("" — нет)
  english: string; // английский перевод ("" — нет)
  thai: string; // тайское написание ("" — нет), по нему озвучка
  note: string; // комментарий: как произносится на деле, где употребляется ("" — нет)
  tags: string[];
  ok: number;
  fail: number;
  created_at: string;
};

export type NewWord = { word: string; translation?: string; english?: string; thai?: string; note?: string; tags?: string[]; ok?: number; fail?: number };
// Запросы слов собирают теги слова в JSON-массив
type RawRow = Omit<WordRow, "tags"> & { tags: string };
export type ResultInput = { id: number; success: boolean };

export function openDb(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run(`CREATE TABLE IF NOT EXISTS words (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    word        TEXT    NOT NULL,
    translation TEXT    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  )`);
  // Теги — отдельная таблица; связь слово ↔ тег — word_tags
  db.run(`CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS word_tags (
    word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (word_id, tag_id)
  )`);
  db.run("CREATE INDEX IF NOT EXISTS word_tags_tag ON word_tags(tag_id)");
  // Счётчики ответов — отдельно от общего словаря (дальше — свои у каждого пользователя).
  // Строка появляется при первом ответе; нет строки — 0/0
  db.run(`CREATE TABLE IF NOT EXISTS scores (
    word_id INTEGER PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
    ok      INTEGER NOT NULL DEFAULT 0,
    fail    INTEGER NOT NULL DEFAULT 0
  )`);

  // Миграции: колонки, добавленные позже
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(words)").all();
  if (!cols.some((c) => c.name === "english")) db.run("ALTER TABLE words ADD COLUMN english TEXT NOT NULL DEFAULT ''");
  if (!cols.some((c) => c.name === "thai")) db.run("ALTER TABLE words ADD COLUMN thai TEXT NOT NULL DEFAULT ''");
  if (!cols.some((c) => c.name === "note")) db.run("ALTER TABLE words ADD COLUMN note TEXT NOT NULL DEFAULT ''");

  const t = {
    clear: db.query<null, { word: number }>("DELETE FROM word_tags WHERE word_id = $word"),
    tag: db.query<null, { name: string }>("INSERT OR IGNORE INTO tags (name) VALUES ($name)"),
    link: db.query<null, { word: number; name: string }>(
      "INSERT OR IGNORE INTO word_tags (word_id, tag_id) SELECT $word, id FROM tags WHERE name = $name",
    ),
    // Массово: только существующим словам
    linkIfWord: db.query<null, { word: number; name: string }>(
      "INSERT OR IGNORE INTO word_tags (word_id, tag_id) SELECT w.id, t.id FROM words w, tags t WHERE w.id = $word AND t.name = $name",
    ),
    unlink: db.query<null, { word: number; name: string }>(
      "DELETE FROM word_tags WHERE word_id = $word AND tag_id = (SELECT id FROM tags WHERE name = $name)",
    ),
    // Тег, которого не осталось ни у одного слова, исчезает
    prune: db.query<null, []>("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM word_tags)"),
  };

  /** Заменяет теги слова (порядок сохраняется). */
  function setTags(word: number, tags: string[]) {
    t.clear.run({ word });
    for (const name of cleanTags(tags)) {
      t.tag.run({ name });
      t.link.run({ word, name });
    }
  }

  // Миграция: раньше теги лежали JSON-строкой в колонке words.tags — переносим в таблицы
  if (cols.some((c) => c.name === "tags")) {
    db.transaction(() => {
      for (const r of db.query<{ id: number; tags: string }, []>("SELECT id, tags FROM words").all()) {
        try {
          setTags(r.id, cleanTags(JSON.parse(r.tags)));
        } catch {
          /* битое значение — без тегов */
        }
      }
      db.run("ALTER TABLE words DROP COLUMN tags");
    })();
  }

  // Миграция: раньше счётчики были колонками words.ok / words.fail — переносим в scores
  if (cols.some((c) => c.name === "ok")) {
    db.transaction(() => {
      db.run("INSERT OR IGNORE INTO scores (word_id, ok, fail) SELECT id, ok, fail FROM words WHERE ok + fail > 0");
      db.run("ALTER TABLE words DROP COLUMN ok");
      db.run("ALTER TABLE words DROP COLUMN fail");
    })();
  }

  // Теги слова — JSON-массив в порядке добавления; счётчики — из scores
  const SELECT = `SELECT w.*, COALESCE(s.ok, 0) AS ok, COALESCE(s.fail, 0) AS fail, (
      SELECT json_group_array(name) FROM (
        SELECT t.name FROM word_tags wt JOIN tags t ON t.id = wt.tag_id WHERE wt.word_id = w.id ORDER BY wt.rowid
      )
    ) AS tags FROM words w LEFT JOIN scores s ON s.word_id = w.id`;

  const row = (r: RawRow | null): WordRow | null => {
    if (!r) return null;
    let tags: unknown = [];
    try {
      tags = JSON.parse(r.tags);
    } catch {
      /* без тегов */
    }
    return { ...r, tags: cleanTags(tags) };
  };

  const q = {
    all: db.query<RawRow, []>(`${SELECT} ORDER BY w.id DESC`),
    get: db.query<RawRow, { id: number }>(`${SELECT} WHERE w.id = $id`),
    insert: db.query<{ id: number }, { word: string; translation: string; english: string; thai: string; note: string }>(
      "INSERT INTO words (word, translation, english, thai, note) VALUES ($word, $translation, $english, $thai, $note) RETURNING id",
    ),
    // thai / note = null — оставить как есть (клиент их не прислал)
    update: db.query<{ id: number }, { id: number; word: string; translation: string; english: string; thai: string | null; note: string | null }>(
      "UPDATE words SET word = $word, translation = $translation, english = $english, thai = COALESCE($thai, thai), note = COALESCE($note, note) WHERE id = $id RETURNING id",
    ),
    remove: db.query<null, { id: number }>("DELETE FROM words WHERE id = $id"),
    reset: db.query<null, { id: number }>("DELETE FROM scores WHERE word_id = $id"),
    // Прибавить к счётчикам; несуществующее слово (удалили во время теста) — пропускается
    score: db.query<null, { id: number; ok: number; fail: number }>(
      `INSERT INTO scores (word_id, ok, fail) SELECT id, $ok, $fail FROM words WHERE id = $id
       ON CONFLICT (word_id) DO UPDATE SET ok = ok + excluded.ok, fail = fail + excluded.fail`,
    ),
  };

  const clean = (s: string | undefined) => (s ?? "").trim().normalize("NFC");
  const get = (id: number) => row(q.get.get({ id }));
  const list = () => q.all.all().map((r) => row(r)!);

  return {
    list,
    get,

    /** Слово с таким же написанием (см. wordKey), кроме exceptId. */
    findDuplicate: (word: string, exceptId?: number) => {
      const key = wordKey(word);
      return list().find((w) => w.id !== exceptId && wordKey(w.word) === key) ?? null;
    },

    /** Добавляет слова; дубли (уже в базе или повторы внутри пачки) пропускает. */
    add: db.transaction((items: NewWord[]) => {
      const seen = new Set(list().map((w) => wordKey(w.word)));
      const created: WordRow[] = [];
      for (const w of items) {
        const key = wordKey(w.word);
        if (seen.has(key)) continue;
        seen.add(key);
        const { id } = q.insert.get({
          word: clean(w.word),
          translation: clean(w.translation),
          english: clean(w.english),
          thai: clean(w.thai),
          note: clean(w.note),
        })!;
        setTags(id, w.tags ?? []);
        // Импорт из файла приносит счётчики с собой
        const ok = Math.max(0, w.ok ?? 0);
        const fail = Math.max(0, w.fail ?? 0);
        if (ok + fail > 0) q.score.run({ id, ok, fail });
        created.push(get(id)!);
      }
      return created;
    }),

    /** Правка слова; без tags в правке теги не трогаются. */
    update: db.transaction((id: number, w: NewWord) => {
      const done = q.update.get({
        id,
        word: clean(w.word),
        translation: clean(w.translation),
        english: clean(w.english),
        thai: w.thai === undefined ? null : clean(w.thai),
        note: w.note === undefined ? null : clean(w.note),
      });
      if (!done) return null;
      if (w.tags !== undefined) {
        setTags(id, w.tags);
        t.prune.run();
      }
      return get(id);
    }),

    remove: db.transaction((id: number) => {
      const removed = q.remove.run({ id }).changes > 0;
      if (removed) t.prune.run();
      return removed;
    }),

    /** Массово добавляет и/или убирает теги у слов; возвращает весь словарь. */
    bulkTags: db.transaction((ids: number[], add: string[], remove: string[]) => {
      const plus = cleanTags(add);
      const minus = cleanTags(remove);
      for (const name of plus) t.tag.run({ name });
      for (const word of ids) {
        for (const name of plus) t.linkIfWord.run({ word, name });
        for (const name of minus) t.unlink.run({ word, name });
      }
      t.prune.run();
      return list();
    }),

    /** Обнуляет счётчики успехов/неудач у этих слов; возвращает весь словарь. */
    resetScores: db.transaction((ids: number[]) => {
      for (const id of ids) q.reset.run({ id });
      return list();
    }),

    /** Сохраняет итоги тренировки: +1 к ok или fail за каждый ответ. */
    saveResults: db.transaction((results: ResultInput[]) => {
      for (const r of results) q.score.run({ id: r.id, ok: r.success ? 1 : 0, fail: r.success ? 0 : 1 });
      return list();
    }),

    close: () => db.close(),
  };
}

export type Db = ReturnType<typeof openDb>;
