import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SpeakButton } from "./SpeakButton";
import { ThaiFillButton } from "./ThaiFillButton";
import { ToneInput, type ToneInputHandle } from "./ToneInput";
import { isCorrect, meaning, type NewWord, type Result, type Settings, type Word } from "./lib";
import { thaiLastOnTab } from "./tabOrder";
import { ThaiDoubt } from "./ThaiDoubt";
import { hasDoubt, type ThaiGuess } from "./lib";

type Props = {
  queue: Word[];
  settings: Settings;
  onFinish: (results: Result[]) => void;
  /** Сохранить правку слова в словарь; возвращает сохранённое слово или null при ошибке */
  onUpdate: (id: number, item: NewWord) => Promise<Word | null>;
};

type Phase = { kind: "ask" } | { kind: "answered"; success: boolean; revealed: boolean };

/** После верного ответа — короткая пауза, чтобы увидеть «Верно!», и дальше само */
const AUTO_NEXT_MS = 800;
/** После закрытия правки кнопки под пальцем не реагируют: экран сдвигается, и повторное
    касание «Сохранить» могло попасть в «Дальше» */
const AFTER_EDIT_LOCK_MS = 500;

/** Шрифт вопроса: крупный, а длинный текст уменьшается, пока не влезет в зону фиксированной высоты */
const PROMPT_MAX_PX = 40;
const PROMPT_MIN_PX = 16;

function useFitText(deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => {
      let size = PROMPT_MAX_PX;
      box.style.fontSize = `${size}px`;
      while (size > PROMPT_MIN_PX && box.scrollHeight > box.clientHeight) {
        size -= 2;
        box.style.fontSize = `${size}px`;
      }
    };
    fit();
    // Поворот экрана, смена ширины окна, зона стала ниже (открылась клавиатура)
    let width = box.clientWidth;
    let height = box.clientHeight;
    const ro = new ResizeObserver(() => {
      if (box.clientWidth === width && box.clientHeight === height) return;
      width = box.clientWidth;
      height = box.clientHeight;
      fit();
    });
    ro.observe(box);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- пересчёт при смене текста
  }, deps);
  return ref;
}

/** Высота зоны вопроса: обычно 200px; не хватает места (телефон с открытой клавиатурой) —
    меньше, но не ниже минимума, чтобы поле и кнопки были видны без прокрутки */
const PROMPT_H = 200;
const PROMPT_MIN_H = 90;

/**
 * Подгоняет экран теста под видимую высоту (visualViewport — без клавиатуры): сначала ужимает
 * отступы (класс compact), потом зону вопроса. Считается, пока открыта клавиатура: до ответа
 * и на перепечатке после неверного ответа (key — пересчитать при смене экрана). После верного
 * ответа высота не меняется, чтобы экран не прыгал.
 */
function useFitScreen(active: boolean, key: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const vv = window.visualViewport;
    const fit = () => {
      const visible = vv?.height ?? window.innerHeight;
      // Сколько экран теста вылезает за видимую часть (от верха страницы, без учёта прокрутки)
      const overflow = () => el.getBoundingClientRect().bottom + window.scrollY + 8 - visible;
      el.classList.remove("compact");
      el.style.setProperty("--prompt-h", `${PROMPT_H}px`);
      if (overflow() <= 0) return;
      el.classList.add("compact");
      const h = Math.max(PROMPT_MIN_H, Math.min(PROMPT_H, PROMPT_H - overflow()));
      el.style.setProperty("--prompt-h", `${h}px`);
      // Даже минимальная зона не помогла — прокрутить, чтобы поле и кнопки были над клавиатурой
      if (overflow() > 0) el.querySelector(".buttons")?.scrollIntoView({ block: "end" });
    };
    fit();
    vv?.addEventListener("resize", fit);
    window.addEventListener("resize", fit);
    return () => {
      vv?.removeEventListener("resize", fit);
      window.removeEventListener("resize", fit);
    };
  }, [active, key]);
  return ref;
}

export function Training({ queue, settings, onFinish, onUpdate }: Props) {
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "ask" });
  const [results, setResults] = useState<Result[]>([]);
  const [editing, setEditing] = useState(false);
  // Правка из подсказки: в поля — предложенное написание вместо записанного
  const [editInit, setEditInit] = useState<{ word: string; thai: string } | null>(null);
  // Озвучка подобрала тайское написание, но не уверена, что это то самое слово
  const [doubt, setDoubt] = useState<(ThaiGuess & { id: number }) | null>(null);
  // Перевод → слово, ответ неверный: правильное слово можно перепечатать — для запоминания, на счёт не влияет
  const [retype, setRetype] = useState("");
  const [retypeCheck, setRetypeCheck] = useState<"" | "ok" | "bad">("");
  // Слова, исправленные во время теста (очередь — снимок словаря на момент старта)
  const [edited, setEdited] = useState<Record<number, Word>>({});
  const inputRef = useRef<ToneInputHandle>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const lockedUntil = useRef(0);
  const openEditor = (init: { word: string; thai: string } | null = null) => {
    setEditInit(init);
    setEditing(true);
  };
  const closeEditor = () => {
    setEditing(false);
    lockedUntil.current = Date.now() + AFTER_EDIT_LOCK_MS;
  };
  /** Нажатие кнопки после ответа; сразу после закрытия правки — игнорируется */
  const guard = (fn: () => void) => () => {
    if (Date.now() < lockedUntil.current) return;
    fn();
  };

  const current = edited[queue[index].id] ?? queue[index];
  const foreign = settings.direction === "foreign";
  const prompt = foreign ? current.word : meaning(current);
  const expected = foreign ? meaning(current) : current.word;
  // Показываем слово — принимаем и русский, и английский перевод;
  // показываем перевод — слово можно написать и транслитерацией, и тайскими буквами
  const acceptedOf = (w: Word) => (foreign ? [w.translation, w.english] : [w.word, w.thai]);
  const okCount = results.filter((r) => r.success).length;
  const promptRef = useFitText([prompt, foreign, current.thai, current.note]);
  const retyping = !foreign && phase.kind === "answered" && !phase.success;
  const screenRef = useFitScreen(phase.kind === "ask" || retyping, `${index}:${phase.kind}`);
  // После правки слова ответ, сочтённый неверным, может подойти — засчитать решает пользователь
  const fitsNow = phase.kind === "answered" && !phase.success && !phase.revealed && isCorrect(answer, acceptedOf(current), settings.strictTones);

  useEffect(() => {
    if (editing) return;
    if (phase.kind === "ask" || retyping) inputRef.current?.focus();
    else nextRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retyping выводится из phase
  }, [phase, index, editing]);

  // Верный ответ — пауза и дальше. Таймер живёт, пока экран в этом состоянии:
  // ушли (Стоп) — отменяется, перезапуск компонента (hot reload) — заводится заново
  const autoNext = phase.kind === "answered" && (phase.success || retypeCheck === "ok");
  useEffect(() => {
    if (!autoNext) return;
    const t = setTimeout(() => next(), AUTO_NEXT_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- next() из этого же рендера: ответ уже в results
  }, [phase, index, retypeCheck]);

  /** Enter в поле после неверного ответа: пусто — дальше, иначе проверить перепечатанное слово. */
  function checkRetype() {
    if (retypeCheck === "ok") return;
    if (!retype.trim()) return next();
    setRetypeCheck(isCorrect(retype, acceptedOf(current), settings.strictTones) ? "ok" : "bad");
  }

  function settle(revealed: boolean) {
    if (phase.kind !== "ask") return;
    const success = !revealed && isCorrect(answer, acceptedOf(current), settings.strictTones);
    const list = [...results, { word: current, success, given: answer, revealed }];
    setResults(list);
    setEditing(false); // правка до ответа (только слово и тайское) — закрыть
    setPhase({ kind: "answered", success, revealed });
  }

  /** Слово точно знаю — засчитать без ввода. Как при верном ответе: в поле правильный вариант, пауза и дальше. */
  function know() {
    if (phase.kind !== "ask") return;
    setResults([...results, { word: current, success: true, given: "", revealed: false, known: true }]);
    setEditing(false);
    setPhase({ kind: "answered", success: true, revealed: false });
  }

  /** Последний ответ — засчитать как верный и сразу дальше. */
  function acceptLast(list: Result[]) {
    const updated = list.map((r, i) => (i === list.length - 1 ? { ...r, success: true, overruled: true } : r));
    setResults(updated);
    next(updated);
  }

  /** Ответ сочли неверным, но по смыслу он верный (опечатка, другая формулировка). */
  function overrule() {
    if (phase.kind !== "answered" || phase.success || phase.revealed) return;
    acceptLast(results);
  }

  /** Сохраняет правку слова и возвращает к экрану с «Дальше» (сам дальше не переходит). */
  async function saveEdit(item: NewWord) {
    const row = await onUpdate(current.id, item);
    if (!row) return false;
    setEdited((e) => ({ ...e, [row.id]: row }));
    setResults(results.map((r) => (r.word.id === row.id ? { ...r, word: row } : r)));
    closeEditor();
    return true;
  }

  /** Сохранить подобранное тайское написание в слово */
  function saveThai(thai: string) {
    setEdited((e) => ({ ...e, [current.id]: { ...current, thai } }));
    onUpdate(current.id, { word: current.word, translation: current.translation, english: current.english, thai });
  }
  /**
   * Озвучка нашла тайское написание, которого не было: уверена — сразу в словарь, иначе — только
   * предупредить. Слово записано неточно — подсказать, как правильнее (исправляет пользователь).
   */
  const fillThai = current.thai
    ? undefined
    : (g: ThaiGuess) => {
        if (g.sure) saveThai(g.thai);
        setDoubt(hasDoubt(current.word, g) ? { id: current.id, ...g } : null);
      };
  // Сомнительное написание — пока не сохранено; подсказка исправления — пока слово не поменяли
  const doubtNow = !editing && doubt?.id === current.id && (doubt.sure ? hasDoubt(current.word, doubt) : !current.thai) && (
    <ThaiDoubt
      word={current.word}
      guess={doubt}
      onDismiss={() => setDoubt(null)}
      onFix={(fix) => openEditor({ word: fix.word, thai: current.thai || fix.thai })}
    />
  );
  const editorWord = editInit ? { ...current, ...editInit } : current;

  function next(final = results) {
    setEditing(false);
    if (index + 1 >= queue.length) return onFinish(final);
    setIndex(index + 1);
    setAnswer("");
    setRetype("");
    setRetypeCheck("");
    setPhase({ kind: "ask" });
  }

  return (
    <div className="screen training" ref={screenRef}>
      <div className="progress">
        <span>
          {index + 1} / {queue.length}
        </span>
        <span>
          <b className="ok">✓ {okCount}</b> &nbsp; <b className="bad">✗ {results.length - okCount}</b>
        </span>
        <button className="stop" onClick={() => onFinish(results)}>Стоп</button>
      </div>
      <div className="bar"><div style={{ width: `${(results.length / queue.length) * 100}%` }} /></div>

      <section className="card prompt-card">
        <div className="prompt" ref={promptRef}>
          <div>
            {prompt}
            {foreign && <SpeakButton id={current.id} onThai={fillThai} />}
          </div>
          {foreign && current.thai && <div className="thai">{current.thai}</div>}
          {/* перевод → слово: комментарий (контекст) помогает понять, какое слово нужно */}
          {!foreign && current.note && <div className="note">{current.note}</div>}
        </div>
        {/* до ответа — правка только слова и тайского: перевод не показываем, это ответ */}
        {foreign && (editing && phase.kind === "ask" ? (
          <WordEditor word={editorWord} focusWord brief onSave={saveEdit} onCancel={closeEditor} />
        ) : doubtNow)}

        {retyping ? (
          // Неверно (перевод → слово): поле снова открыто — перепечатать правильное слово по желанию
          <ToneInput
            ref={inputRef}
            className={retypeCheck === "ok" ? "is-ok" : retypeCheck === "bad" ? "is-bad" : ""}
            value={retype}
            onChange={(v) => {
              setRetype(v);
              setRetypeCheck("");
            }}
            onEnter={checkRetype}
            placeholder="Напишите правильно…"
            disabled={retypeCheck === "ok"}
            tones={settings.strictTones}
            tonesOpen={false}
          />
        ) : (
          <ToneInput
            ref={inputRef}
            className={phase.kind === "answered" ? (phase.success ? "is-ok" : "is-bad") : ""}
            value={phase.kind === "answered" && phase.success ? expected : answer}
            onChange={setAnswer}
            onEnter={() => (phase.kind === "ask" ? settle(false) : next())}
            placeholder={foreign ? "Перевод (рус. или англ.)…" : "Слово…"}
            disabled={phase.kind !== "ask"}
            // Тоны нужны, только когда вводишь слово и они проверяются; таблица — по кнопке «тон»
            tones={!foreign && settings.strictTones}
            tonesOpen={false}
          />
        )}

        {/* Верный ответ — только зелёная рамка у поля и сразу дальше: кнопки остаются
            на месте, но неактивны, чтобы экран не прыгал; в поле — правильный вариант из словаря
            (слово с тонами или перевод), чтобы увидеть написание */}
        {phase.kind === "ask" || phase.success ? (
          <div className="buttons before-answer">
            {/* Один ряд: значок «Показать ответ» | «Проверить» | значок «Знаю» */}
            <button className="btn-icon reveal-btn" onClick={() => settle(true)} disabled={phase.kind !== "ask"} title="Показать ответ (засчитается как ошибка)" aria-label="Показать ответ">
              <Icon name="eye-off" />
            </button>
            <button className="primary" onClick={() => settle(false)} disabled={phase.kind !== "ask" || !answer.trim()}>Проверить</button>
            <button className="btn-icon know-btn" onClick={know} disabled={phase.kind !== "ask"} title="Знаю — засчитать без проверки" aria-label="Знаю">
              <Icon name="skip" />
            </button>
          </div>
        ) : (
          <>
            <div className="verdict bad">
              {phase.revealed ? "Ответ показан — засчитано как ошибка" : "Неверно"}
              {/* поле занято перепечаткой — свой ответ виден здесь */}
              {retyping && !phase.revealed && answer.trim() && <span className="given">: {answer}</span>}
            </div>
            {fitsNow && <div className="fits-now">Теперь ответ подходит — можно засчитать</div>}
            <div className="answer">
              {expected}
              {!foreign && <SpeakButton id={current.id} onThai={fillThai} />}
              {!foreign && current.thai && <div className="thai">{current.thai}</div>}
              {foreign && current.note && <div className="note">{current.note}</div>}
            </div>
            {!foreign && doubtNow}
            {editing ? (
              <WordEditor word={editorWord} focusWord={!foreign || !!editInit} onSave={saveEdit} onCancel={closeEditor} />
            ) : (
              <div className="buttons after-answer">
                {/* Один ряд, как до ответа: значок «Засчитать» | «Дальше» | значок «Изменить».
                    «Засчитать» нет (ответ подсмотрен) — пустое место того же размера, «Дальше» не сдвигается */}
                {!phase.success && !phase.revealed ? (
                  <button className="btn-icon overrule-btn" onClick={guard(overrule)} title="Засчитать: ответ верный по смыслу или с опечаткой" aria-label="Засчитать">
                    <Icon name="check" />
                  </button>
                ) : (
                  <span className="btn-icon-slot" aria-hidden="true" />
                )}
                <button ref={nextRef} className="primary next-btn" onClick={guard(() => next())}>
                  {index + 1 >= queue.length ? "Результаты" : "Дальше"}<span className="kbd-hint"> ↵</span>
                </button>
                <button className="btn-icon edit-btn" onClick={guard(() => openEditor())} title="Изменить слово или дописать вариант перевода — сохранится в словарь" aria-label="Изменить">
                  <Icon name="pencil" />
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

type EditorProps = {
  word: Word;
  /** Курсор сразу в поле слова (иначе — в переводы) */
  focusWord: boolean;
  /** Только слово и тайское написание — правка до ответа, перевод не раскрываем */
  brief?: boolean;
  onSave: (item: NewWord) => Promise<boolean>;
  onCancel: () => void;
};

/** Правка слова прямо в тесте: Enter — сохранить, Esc — отмена. */
function WordEditor({ word, focusWord, brief, onSave, onCancel }: EditorProps) {
  const [w, setW] = useState(word.word);
  const [th, setTh] = useState(word.thai);
  const [en, setEn] = useState(word.english);
  const [tr, setTr] = useState(word.translation);
  const [nt, setNt] = useState(word.note);
  const [saving, setSaving] = useState(false);
  const valid = !!w.trim() && !!(en.trim() || tr.trim());

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    // Теги не передаём — они не меняются
    const ok = await onSave({ word: w, thai: th, english: en, translation: tr, note: nt });
    if (!ok) setSaving(false);
  }

  return (
    <div className="word-editor" onKeyDown={(e) => (e.key === "Escape" ? onCancel() : thaiLastOnTab(e))}>
      <ToneInput value={w} onChange={setW} onEnter={save} placeholder="Слово" autoFocus={focusWord} tonesOpen={false} />
      <ThaiFillButton word={w} thai={th} english={en} translation={tr} onFill={setTh}>
        <ToneInput value={th} onChange={setTh} onEnter={save} placeholder="ไทย — тайское написание" tones={false} />
      </ThaiFillButton>
      {!brief && (
        <>
          <ToneInput value={en} onChange={setEn} onEnter={save} placeholder="English (варианты через запятую)" tones={false} autoFocus={!focusWord} />
          <ToneInput value={tr} onChange={setTr} onEnter={save} placeholder="Перевод (рус., варианты через запятую)" tones={false} />
          <ToneInput value={nt} onChange={setNt} onEnter={save} placeholder="Комментарий: произношение, контекст" tones={false} />
        </>
      )}
      <div className="buttons">
        <button className="primary" onClick={save} disabled={!valid || saving}>{saving ? "Сохраняю…" : "Сохранить ↵"}</button>
        <button onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}

/** Значки кнопок теста (контурные, в цвет текста кнопки) */
const ICONS = {
  "eye-off": (
    <>
      <path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-1.7 2.7" />
      <path d="M14.1 14.2a3 3 0 0 1-4.2-4.2" />
      <path d="M17.5 17.5A10.7 10.7 0 0 1 12 19c-7 0-10-7-10-7a13.2 13.2 0 0 1 4.5-5.5" />
      <path d="m2 2 20 20" />
    </>
  ),
  skip: (
    <>
      {/* ⏩ — две стрелки, быстрая перемотка */}
      <path d="M2.5 6v12l8.5-6z" fill="currentColor" />
      <path d="M12.5 6v12l8.5-6z" fill="currentColor" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  pencil: (
    <>
      <path d="M17 3a2.85 2.85 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
      <path d="m15 5 4 4" />
    </>
  ),
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg width="1.25em" height="1.25em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}
