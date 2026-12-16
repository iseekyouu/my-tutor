import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ToneInput, type ToneInputHandle } from "./ToneInput";
import { SpeakButton } from "./SpeakButton";
import { TagInput } from "./TagInput";
import { ThaiFillButton } from "./ThaiFillButton";
import { ThaiDoubt } from "./ThaiDoubt";
import { hasDoubt, type ThaiGuess } from "./lib";
import { cleanTags, completionsFrom, meaning, parseBulk, searchKey, wordKey, type NewWord, type Settings, type Word } from "./lib";
import { thaiLastOnTab } from "./tabOrder";

type Props = {
  words: Word[];
  onAdd: (items: NewWord[]) => Promise<number | null>; // сколько добавлено
  onUpdate: (id: number, item: NewWord) => Promise<Word | null>;
  onDelete: (id: number) => Promise<boolean>;
  onResetScores: (ids: number[]) => Promise<boolean>;
  /** Добавить/убрать теги у многих слов */
  onBulkTags: (ids: number[], add: string[], remove: string[]) => Promise<boolean>;
  /** Начать тренировку по этим словам */
  onStart: (list: Word[]) => void;
  settings: Settings;
  onSettings: (s: Settings) => void;
};

/** Сколько слов списка показывать сразу и сколько добавляет «Показать ещё» */
const PAGE = 25;

export function Dictionary({ words, onAdd, onUpdate, onDelete, onResetScores, onBulkTags, onStart, settings, onSettings }: Props) {
  const [word, setWord] = useState("");
  const [tr, setTr] = useState("");
  const [en, setEn] = useState("");
  const [th, setTh] = useState("");
  const [note, setNote] = useState("");
  const [tags, setTags] = useState<string[]>([]); // остаются после добавления — удобно вводить группу
  const [editId, setEditId] = useState<number | null>(null);
  const [editWord, setEditWord] = useState("");
  const [editTr, setEditTr] = useState("");
  const [editEn, setEditEn] = useState("");
  const [editTh, setEditTh] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editTags, setEditTags] = useState<string[]>([]);
  // Фильтр по тегам — общий для обучения и списка: включённые теги, исключённые теги,
  // и как сочетать несколько включённых — любой из них или все сразу
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [tagExclude, setTagExclude] = useState<string[]>([]);
  const [tagMode, setTagMode] = useState<"any" | "all">("any");
  const [filter, setFilter] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // Озвучка подобрала тайское написание, но не уверена, что это то самое слово
  const [doubt, setDoubt] = useState<(ThaiGuess & { id: number }) | null>(null);
  const [delId, setDelId] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // Выбор слов для массовых тегов. Выбор не сбрасывается поиском, фильтром и «Показать ещё»
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkTagList, setBulkTagList] = useState<string[]>([]);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  // Сколько показано — для текущего поиска/фильтра; сменили их — снова первые PAGE
  const [more, setMore] = useState({ key: "", n: PAGE });
  const wordRef = useRef<ToneInputHandle>(null);
  const trRef = useRef<ToneInputHandle>(null);
  const enRef = useRef<ToneInputHandle>(null);
  const thRef = useRef<ToneInputHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const openIdRef = useRef<number | null>(null); // открытая правка — для обработчиков, сработавших после закрытия
  // Отложенное сохранение после клика вне строки; если раньше него кликнули по другому слову —
  // выполняется сразу, до открытия новой правки (иначе правка старого слова потерялась бы)
  const pendingSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  function flushPendingSave() {
    if (pendingSaveRef.current === null) return;
    clearTimeout(pendingSaveRef.current);
    pendingSaveRef.current = null;
    saveEditRef.current(true);
  }
  const openEdit = (id: number | null) => {
    openIdRef.current = id;
    setEditId(id);
  };
  function startEdit(w: Word) {
    flushPendingSave(); // сначала сохранить правку, которую покинули кликом
    openEdit(w.id);
    setEditWord(w.word);
    setEditTr(w.translation);
    setEditEn(w.english);
    setEditTh(w.thai);
    setEditNote(w.note);
    setEditTags(w.tags);
  }

  /** Все теги словаря с количеством слов, по алфавиту. */
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of words) for (const t of w.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b, "ru"));
  }, [words]);
  const tagNames = allTags.map(([t]) => t);
  // Подсказки при добавлении: слова словаря, в том числе из фраз
  const completions = useMemo(() => completionsFrom(words), [words]);
  // Недавние теги: по словам от новых к старым (словарь отсортирован так с сервера)
  const recentTags = useMemo(() => [...new Set(words.flatMap((w) => w.tags))], [words]);
  // Выбранный тег мог исчезнуть (последнее слово удалили или переименовали тег)
  const activeTags = tagFilter.filter((t) => tagNames.includes(t));
  const excludedTags = tagExclude.filter((t) => tagNames.includes(t));
  const tagFiltered = activeTags.length + excludedTags.length > 0;
  // Без учёта тонов в транслитерации: «krang» находит «kráng»
  const q = searchKey(filter.trim());
  const matchesSearch = (w: Word) => !q || [w.word, w.thai, w.translation, w.english, w.note, ...w.tags].some((s) => searchKey(s).includes(q));
  const byTags = (inc: string[], exc: string[], mode: "any" | "all") =>
    words.filter((w) => {
      if (exc.some((t) => w.tags.includes(t))) return false;
      if (!inc.length) return true;
      return mode === "all" ? inc.every((t) => w.tags.includes(t)) : inc.some((t) => w.tags.includes(t));
    });
  const toTrain = byTags(activeTags, excludedTags, tagMode);
  /**
   * Меняет фильтр по тегам. В режиме выбора выбор следует за фильтром: слова, которые
   * появились в списке, отмечаются, пропавшие — снимаются (остальные отметки не трогаются).
   */
  function setTags3(inc: string[], exc: string[], mode = tagMode) {
    if (selecting) {
      const before = new Set(shown.map((w) => w.id));
      const after = new Set(byTags(inc, exc, mode).filter(matchesSearch).map((w) => w.id));
      const n = new Set(selected);
      for (const id of before) if (!after.has(id)) n.delete(id);
      for (const id of after) if (!before.has(id)) n.add(id);
      setSelected(n);
    }
    setTagFilter(inc);
    setTagExclude(exc);
    setTagMode(mode);
  }
  /** Чип тега: нет → включён → исключён → нет */
  function toggleTag(t: string) {
    if (activeTags.includes(t)) setTags3(activeTags.filter((x) => x !== t), [...excludedTags, t]);
    else if (excludedTags.includes(t)) setTags3(activeTags, excludedTags.filter((x) => x !== t));
    else setTags3([...activeTags, t], excludedTags);
  }
  /** Только этот тег (клик по тегу у слова) или вовсе без фильтра */
  const onlyTag = (t?: string) => setTags3(t ? [t] : [], []);
  /** Фильтр словами: «урок 1 или дни, без фраз» */
  const filterText = [
    activeTags.join(tagMode === "all" ? " и " : " или "),
    excludedTags.length ? `без ${excludedTags.join(", ")}` : "",
  ].filter(Boolean).join(", ");
  // Слова с ненулевыми счётчиками — их обнуляет «Сбросить счётчики» (с учётом тега)
  const scored = toTrain.filter((w) => w.ok + w.fail > 0);
  /** Уже существующее слово с таким же написанием (кроме exceptId). */
  const findDup = (text: string, exceptId?: number) => {
    const key = wordKey(text);
    return key ? (words.find((w) => w.id !== exceptId && wordKey(w.word) === key) ?? null) : null;
  };
  const dup = findDup(word);
  const editDup = editId === null ? null : findDup(editWord, editId);
  const canAdd = !!word.trim() && !!(tr.trim() || en.trim()) && !dup;
  const [notice, setNotice] = useState<string | null>(null);

  /** Сообщение после импорта: сколько добавлено и сколько дублей пропущено. */
  function report(sent: number, added: number) {
    const skipped = sent - added;
    setNotice(`Добавлено: ${added}` + (skipped ? `, пропущено дублей: ${skipped}` : ""));
  }

  async function add() {
    if (!canAdd) return;
    setNotice(null);
    if ((await onAdd([{ word, thai: th, translation: tr, english: en, note, tags }])) === null) return;
    setWord("");
    setNote("");
    setTr("");
    setEn("");
    setTh("");
    wordRef.current?.focus();
  }

  /**
   * Сохраняет правку. leaving — правку покидают (Esc или фокус ушёл из строки):
   * тогда незаполненная правка отбрасывается, а не держит строку открытой.
   */
  async function saveEdit(leaving = false) {
    const id = editId;
    if (id === null || savingRef.current || openIdRef.current !== id) return;
    // Закрываем только «свою» правку: пока шёл запрос, могли открыть другое слово
    const close = () => openIdRef.current === id && openEdit(null);
    const orig = words.find((w) => w.id === id);
    const valid = !!editWord.trim() && !!(editTr.trim() || editEn.trim()) && !findDup(editWord, id);
    if (!valid) return leaving ? close() : undefined;
    const sameTags = orig && orig.tags.join("\n") === editTags.join("\n");
    if (orig && orig.word === editWord && orig.translation === editTr && orig.english === editEn && orig.thai === editTh && orig.note === editNote && sameTags) return close();
    savingRef.current = true;
    try {
      if (await onUpdate(id, { word: editWord, thai: editTh, translation: editTr, english: editEn, note: editNote, tags: editTags })) close();
    } finally {
      savingRef.current = false;
    }
  }

  // Последняя версия saveEdit — для отложенного вызова после потери фокуса
  const saveEditRef = useRef(saveEdit);
  useLayoutEffect(() => {
    saveEditRef.current = saveEdit;
  });

  // Клик за пределами строки правки — сохранить и закрыть. Отложенно: поле тегов
  // при потере фокуса само дописывает набранный тег, ждём это обновление
  const editRowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (editId === null) return;
    const onDown = (e: MouseEvent) => {
      if (editRowRef.current?.contains(e.target as Node)) return;
      clearTimeout(pendingSaveRef.current ?? undefined);
      pendingSaveRef.current = setTimeout(flushPendingSave);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [editId]);

  function exportJSON() {
    const blob = new Blob([JSON.stringify(words, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dictionary.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function importFile(file: File) {
    const text = await file.text();
    let incoming: NewWord[] = [];
    try {
      const data = JSON.parse(text);
      if (Array.isArray(data))
        incoming = data
          .map((d) => ({
            word: typeof d?.word === "string" ? d.word : "",
            translation: typeof d?.translation === "string" ? d.translation : "",
            english: typeof d?.english === "string" ? d.english : "",
            thai: typeof d?.thai === "string" ? d.thai : "",
            note: typeof d?.note === "string" ? d.note : "",
            tags: cleanTags(d?.tags),
            ok: Number(d?.ok) || 0,
            fail: Number(d?.fail) || 0,
          }))
          .filter((d) => d.word.trim() && (d.translation.trim() || d.english.trim()));
    } catch {
      incoming = parseBulk(text);
    }
    if (!incoming.length) return setNotice("В файле не найдено слов");
    const added = await onAdd(incoming);
    if (added !== null) report(incoming.length, added);
  }

  const shown = toTrain.filter(matchesSearch);
  const listKey = [q, tagMode, ...activeTags, "-", ...excludedTags].join("\n");
  const limit = more.key === listKey ? more.n : PAGE;
  const visible = shown.slice(0, limit);

  // Выбранные — только существующие слова (выбранное могли удалить)
  const selectedIds = words.filter((w) => selected.has(w.id)).map((w) => w.id);
  const shownIds = new Set(shown.map((w) => w.id));
  const hiddenSelected = selectedIds.filter((id) => !shownIds.has(id)).length;
  const allShownSelected = shown.length > 0 && shown.every((w) => selected.has(w.id));
  const toggleSelect = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  function toggleAllShown() {
    const n = new Set(selected);
    for (const w of shown) {
      if (allShownSelected) n.delete(w.id);
      else n.add(w.id);
    }
    setSelected(n);
  }
  function startSelecting() {
    setBulkNotice(null);
    setSelecting(true);
    // Включён фильтр по тегам — сразу отмечены все найденные слова
    setSelected(tagFiltered ? new Set(shown.map((w) => w.id)) : new Set());
  }
  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
    setBulkTagList([]);
    setBulkNotice(null);
  }
  const canBulk = selectedIds.length > 0 && bulkTagList.length > 0;
  async function applyBulk(mode: "add" | "remove") {
    if (!canBulk) return;
    const tagsText = bulkTagList.map((t) => `«${t}»`).join(", ");
    const had = words.filter((w) => selected.has(w.id) && w.tags.some((t) => bulkTagList.includes(t))).length;
    const ok = await onBulkTags(selectedIds, mode === "add" ? bulkTagList : [], mode === "remove" ? bulkTagList : []);
    if (!ok) return;
    setBulkNotice(mode === "add" ? `Добавлено ${tagsText}, слов: ${selectedIds.length}` : `Убрано ${tagsText}, слов: ${had}`);
    setBulkTagList([]);
  }

  // Фильтр по тегам — одни и те же чипы в блоке обучения и над списком (состояние общее)
  const tagFilterChips = allTags.length > 0 && (
    <div className="tag-filter" title="Нажатие на тег: включить → исключить → снять. Фильтр действует и на обучение, и на список">
      <span>Теги:</span>
      <button className={tagFiltered ? "" : "active"} onClick={() => onlyTag()}>
        Все · {words.length}
      </button>
      {allTags.map(([t, n]) => {
        const state = activeTags.includes(t) ? "active" : excludedTags.includes(t) ? "excluded" : "";
        return (
          <button key={t} className={state} aria-pressed={!!state} title={state === "active" ? "Нажмите — исключить" : state ? "Нажмите — снять" : "Нажмите — включить"} onClick={() => toggleTag(t)}>
            {state === "active" ? "✓ " : state ? "✕ " : ""}
            {t} · {n}
          </button>
        );
      })}
      {activeTags.length > 1 && (
        <span className="tag-mode" role="group" aria-label="Как сочетать теги">
          <button className={tagMode === "any" ? "on" : ""} onClick={() => setTags3(activeTags, excludedTags, "any")} title="Слова, у которых есть хотя бы один из тегов">любой</button>
          <button className={tagMode === "all" ? "on" : ""} onClick={() => setTags3(activeTags, excludedTags, "all")} title="Слова, у которых есть все выбранные теги">все</button>
        </span>
      )}
    </div>
  );

  return (
    <div className="screen">
      <section className="card train-box">
        {tagFilterChips}
        <div className="settings">
          <label title="Что показывается на карточке и что нужно вводить">
            <span>Показывать:</span>
            <select value={settings.direction} onChange={(e) => onSettings({ ...settings, direction: e.target.value as Settings["direction"] })}>
              <option value="foreign">слово → вводить перевод</option>
              <option value="native">перевод → вводить слово</option>
            </select>
          </label>
          <label className="check" title="Включено: náam и naam — разные ответы. Выключено: знаки тонов не проверяются">
            <input type="checkbox" checked={settings.strictTones} onChange={(e) => onSettings({ ...settings, strictTones: e.target.checked })} />
            Учитывать тоны
          </label>
        </div>
        <button className="start" onClick={() => onStart(toTrain)} disabled={!toTrain.length}>
          Начать обучение {toTrain.length ? `(${toTrain.length})` : ""}
          {tagFiltered && <span className="start-tag"> · {filterText}</span>}
        </button>
      </section>

      <section className="card">
        <h2>Добавить слово</h2>
        <div className="add-form" onKeyDown={thaiLastOnTab}>
          <div className="translations">
            <ToneInput ref={wordRef} value={word} onChange={setWord} placeholder="Слово (иностранное)" onEnter={() => thRef.current?.focus()} completions={completions} />
            <ThaiFillButton word={word} thai={th} english={en} translation={tr} onFill={setTh}>
              <ToneInput ref={thRef} value={th} onChange={setTh} placeholder="ไทย — тайское написание" onEnter={() => enRef.current?.focus()} tones={false} />
            </ThaiFillButton>
          </div>
          <div className="translations">
            <ToneInput ref={enRef} value={en} onChange={setEn} placeholder="English" onEnter={() => trRef.current?.focus()} tones={false} />
            <ToneInput ref={trRef} value={tr} onChange={setTr} placeholder="Перевод (рус.)" onEnter={add} tones={false} />
            <ToneInput value={note} onChange={setNote} placeholder="Комментарий: произношение, контекст" onEnter={add} tones={false} />
            <TagInput value={tags} onChange={setTags} suggestions={tagNames} recent={recentTags} onEnter={add} placeholder="Теги (Enter или запятая)" />
          </div>
          {/* Не disabled, а aria-disabled: иначе Tab перепрыгивает кнопку. tabIndex — для Safari */}
          <button className="primary" onClick={add} aria-disabled={!canAdd} tabIndex={0}>
            Добавить
          </button>
        </div>
        {dup && (
          <p className="warn">
            Уже есть в словаре: <b>{dup.word}</b> — {meaning(dup)}
          </p>
        )}
        {notice && <p className="notice">{notice}</p>}
        <p className="hint">Достаточно одного перевода — русского или английского; в тренировке засчитывается любой. Тайское написание необязательно: по нему работает 🔊 (и в самом поле), без него — тайский текст, который подскажет Gemini. Кнопка-искра в поле заполняет его по слову и переводу (Gemini) — проверьте результат. Несколько вариантов — через запятую: «дом, здание». Гласные с тонами — в таблице под полем слова: строка — гласная, столбец — тон (средний, низкий, нисходящий, высокий, восходящий).</p>

        <div className="row-actions">
          <button className="link" onClick={() => fileRef.current?.click()}>Импорт</button>
          <button className="link" onClick={exportJSON} disabled={!words.length}>Экспорт</button>
          <input ref={fileRef} type="file" accept=".json,.txt,.csv,.tsv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ""; }} />
        </div>

      </section>

      <section className="card">
        <div className="list-head">
          <h2>Словарь · {tagFiltered ? `${toTrain.length} из ${words.length}` : words.length}</h2>
          <div className="list-tools">
            {scored.length > 0 &&
              (confirmReset ? (
                <button
                  className="small danger"
                  autoFocus
                  onBlur={() => setConfirmReset(false)}
                  onClick={async () => {
                    await onResetScores(scored.map((w) => w.id));
                    setConfirmReset(false);
                  }}
                >
                  Сбросить у {scored.length}?
                </button>
              ) : (
                <button
                  className="link"
                  title={tagFiltered ? `Обнулить успехи/неудачи у слов по фильтру: ${filterText}` : "Обнулить успехи/неудачи у всех слов"}
                  onClick={() => setConfirmReset(true)}
                >
                  Сбросить счётчики
                </button>
              ))}
            {words.length > 0 &&
              (selecting ? (
                <button className="link" onClick={stopSelecting}>Готово</button>
              ) : (
                <button
                  className="link"
                  title={tagFiltered ? "Отметить слова (найденные по тегам — сразу отмечены) и добавить или убрать у них тег" : "Отметить слова и добавить или убрать у них тег"}
                  onClick={startSelecting}
                >
                  Выбрать
                </button>
              ))}
            {words.length > 5 && (
              <div className="search-box">
                <input
                  ref={searchRef}
                  className="search"
                  placeholder="Поиск"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && filter && (e.preventDefault(), setFilter(""))}
                />
                {filter && (
                  <button
                    type="button"
                    className="search-clear"
                    title="Очистить поиск (Esc)"
                    aria-label="Очистить поиск"
                    onMouseDown={(e) => e.preventDefault()} // фокус остаётся в поле
                    onClick={() => {
                      setFilter("");
                      searchRef.current?.focus();
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        {!words.length && <p className="empty">Словарь пуст. Добавьте первые слова выше.</p>}
        {words.length > 0 && <div className="list-filter">{tagFilterChips}</div>}
        {!selecting && bulkNotice && <p className="notice">{bulkNotice}</p>}
        {selecting && shown.length > 0 && (
          <label className="check select-all">
            <input type="checkbox" checked={allShownSelected} onChange={toggleAllShown} />
            {q || tagFiltered ? "Все найденные" : "Все слова"} · {shown.length}
          </label>
        )}
        <ul className={"words" + (selecting ? " selecting" : "")}>
          {visible.map((w) =>
            selecting ? (
              <li key={w.id} className={"selectable" + (selected.has(w.id) ? " selected" : "")} onClick={() => toggleSelect(w.id)}>
                <input type="checkbox" checked={selected.has(w.id)} onChange={() => toggleSelect(w.id)} onClick={(e) => e.stopPropagation()} aria-label={w.word} />
                <span className="w">
                  {w.word}
                  {w.thai && <span className="thai">{w.thai}</span>}
                </span>
                <span className="t">
                  {meaning(w)}
                  {w.note && <span className="note">{w.note}</span>}
                  {w.tags.length > 0 && (
                    <span className="tags">
                      {w.tags.map((t) => (
                        <span key={t} className="tag">{t}</span>
                      ))}
                    </span>
                  )}
                </span>
              </li>
            ) : editId === w.id ? (
              <li
                key={w.id}
                ref={editRowRef}
                className="editing"
                onKeyDown={(e) => {
                  if (e.key === "Escape") saveEdit(true);
                  else thaiLastOnTab(e);
                }}
                onMouseDown={(e) => {
                  // Клик по пустому месту внутри строки не забирает фокус у поля — правка остаётся открытой
                  if (!(e.target as HTMLElement).closest("input, textarea, select, button, label")) e.preventDefault();
                }}
                onBlur={(e) => {
                  // Tab увёл фокус за пределы строки — сохраняем (клики снаружи ловит обработчик выше)
                  const to = e.relatedTarget as Node | null;
                  if (to && !e.currentTarget.contains(to)) setTimeout(() => saveEditRef.current(true));
                }}
              >
                <div className="translations">
                  <ToneInput value={editWord} onChange={setEditWord} onEnter={saveEdit} autoFocus />
                  <ThaiFillButton word={editWord} thai={editTh} english={editEn} translation={editTr} onFill={setEditTh}>
                    <ToneInput value={editTh} onChange={setEditTh} onEnter={saveEdit} placeholder="ไทย — тайское написание" tones={false} />
                  </ThaiFillButton>
                  {editDup && (
                    <p className="warn">
                      Уже есть: <b>{editDup.word}</b> — {meaning(editDup)}. Правка не сохранится.
                    </p>
                  )}
                </div>
                <div className="translations">
                  <ToneInput value={editEn} onChange={setEditEn} onEnter={saveEdit} placeholder="English" tones={false} />
                  <ToneInput value={editTr} onChange={setEditTr} onEnter={saveEdit} placeholder="Перевод (рус.)" tones={false} />
                  <ToneInput value={editNote} onChange={setEditNote} onEnter={saveEdit} placeholder="Комментарий: произношение, контекст" tones={false} />
                  <TagInput value={editTags} onChange={setEditTags} suggestions={tagNames} recent={recentTags} onEnter={saveEdit} />
                </div>
                {/* Сохранить и закрыть — без поиска, куда тапнуть мимо строки (неудобно на телефоне) */}
                <div className="edit-done">
                  <button type="button" className="primary" onClick={() => saveEdit(true)}>
                    Закрыть
                  </button>
                </div>
              </li>
            ) : (
              <li key={w.id} className="editable" title="Нажмите, чтобы изменить" onClick={() => startEdit(w)}>
                <span className="w">
                  {w.word}
                  <SpeakButton
                    id={w.id}
                    onThai={
                      w.thai
                        ? undefined
                        : (g) => {
                            if (g.sure) onUpdate(w.id, { word: w.word, translation: w.translation, english: w.english, thai: g.thai });
                            setDoubt(hasDoubt(w.word, g) ? { id: w.id, ...g } : null);
                          }
                    }
                  />
                  {w.thai && <span className="thai">{w.thai}</span>}
                </span>
                <span className="t">
                  {meaning(w)}
                  {w.note && <span className="note">{w.note}</span>}
                  {w.tags.length > 0 && (
                    <span className="tags">
                      {w.tags.map((t) => (
                        <button
                          key={t}
                          className="tag"
                          title="Показать слова с этим тегом"
                          onClick={(e) => {
                            e.stopPropagation(); // клик по тегу — фильтр, а не правка
                            onlyTag(t);
                          }}
                        >
                          {t}
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                <span className="score" title="успехи / неудачи">
                  {w.ok + w.fail > 0 && (<><b className="ok">{w.ok}</b>/<b className="bad">{w.fail}</b></>)}
                </span>
                {/* Удаление не открывает правку */}
                <span className="item-actions" onClick={(e) => e.stopPropagation()}>
                  {delId === w.id ? (
                    <button className="small danger" onClick={async () => { await onDelete(w.id); setDelId(null); }} onBlur={() => setDelId(null)} autoFocus>Удалить?</button>
                  ) : (
                    <button className="icon" title="Удалить" onClick={() => setDelId(w.id)}>✕</button>
                  )}
                </span>
                {doubt?.id === w.id && (doubt.sure ? hasDoubt(w.word, doubt) : !w.thai) && (
                  <ThaiDoubt
                    word={w.word}
                    guess={doubt}
                    onDismiss={() => setDoubt(null)}
                    onFix={(fix) => {
                      startEdit(w);
                      setEditWord(fix.word);
                      setEditTh(w.thai || fix.thai);
                      setDoubt(null);
                    }}
                  />
                )}
              </li>
            ),
          )}
        </ul>
        {shown.length > limit && (
          <button className="link show-more" onClick={() => setMore({ key: listKey, n: limit + PAGE })}>
            Показать ещё · осталось {shown.length - limit}
          </button>
        )}
        {selecting && (
          <div className="bulk-bar">
            <div className="bulk-info">
              Выбрано: <b>{selectedIds.length}</b>
              {hiddenSelected > 0 && <span className="muted"> ({hiddenSelected} не видно в списке)</span>}
              {selectedIds.length > 0 && (
                <button className="link" onClick={() => setSelected(new Set())}>Снять выбор</button>
              )}
            </div>
            <TagInput value={bulkTagList} onChange={setBulkTagList} suggestions={tagNames} recent={recentTags} onEnter={() => applyBulk("add")} placeholder="Тег (Enter или запятая)" />
            {/* aria-disabled, а не disabled: тег, набранный без Enter, дописывается при уходе из поля —
                к моменту клика он уже в списке */}
            <div className="buttons bulk-actions">
              <button className="primary" aria-disabled={!canBulk} onClick={() => applyBulk("add")}>Добавить тег</button>
              <button aria-disabled={!canBulk} onClick={() => applyBulk("remove")}>Убрать тег</button>
              <button className="bulk-done" onClick={stopSelecting}>Готово</button>
            </div>
            {bulkNotice && <p className="notice">{bulkNotice}</p>}
          </div>
        )}
      </section>
    </div>
  );
}
