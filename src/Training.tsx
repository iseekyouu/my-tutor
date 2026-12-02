import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SpeakButton } from "./SpeakButton";
import { ThaiFillButton } from "./ThaiFillButton";
import { ToneInput, type ToneInputHandle } from "./ToneInput";
import { isCorrect, meaning, type NewWord, type Result, type Settings, type Word } from "./lib";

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
 * отступы (класс compact), потом зону вопроса. Считается только до ответа — после ответа
 * высота не меняется, чтобы экран не прыгал.
 */
function useFitScreen(active: boolean) {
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
    };
    fit();
    vv?.addEventListener("resize", fit);
    window.addEventListener("resize", fit);
    return () => {
      vv?.removeEventListener("resize", fit);
      window.removeEventListener("resize", fit);
    };
  }, [active]);
  return ref;
}

export function Training({ queue, settings, onFinish, onUpdate }: Props) {
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "ask" });
  const [results, setResults] = useState<Result[]>([]);
  const [editing, setEditing] = useState(false);
  // Перевод → слово, ответ неверный: правильное слово можно перепечатать — для запоминания, на счёт не влияет
  const [retype, setRetype] = useState("");
  const [retypeCheck, setRetypeCheck] = useState<"" | "ok" | "bad">("");
  // Слова, исправленные во время теста (очередь — снимок словаря на момент старта)
  const [edited, setEdited] = useState<Record<number, Word>>({});
  const inputRef = useRef<ToneInputHandle>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const lockedUntil = useRef(0);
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
  const screenRef = useFitScreen(phase.kind === "ask");
  const retyping = !foreign && phase.kind === "answered" && !phase.success;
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
    setPhase({ kind: "answered", success, revealed });
  }

  /** Слово точно знаю — засчитать без ввода и сразу дальше. */
  function know() {
    if (phase.kind !== "ask") return;
    const list = [...results, { word: current, success: true, given: "", revealed: false, known: true }];
    setResults(list);
    next(list);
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

  /** Озвучка нашла тайское написание, которого не было, — в словарь. */
  const fillThai = current.thai
    ? undefined
    : (thai: string) => {
        setEdited((e) => ({ ...e, [current.id]: { ...current, thai } }));
        onUpdate(current.id, { word: current.word, translation: current.translation, english: current.english, thai });
      };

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
            value={phase.kind === "answered" && phase.success ? "Верно!" : answer}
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
            на месте, но неактивны, чтобы экран не прыгал; в поле — «Верно!» */}
        {phase.kind === "ask" || phase.success ? (
          <div className="buttons before-answer">
            {/* Компьютер — «Показать ответ» | «Проверить» | «Знаю»;
                телефон — «Проверить» во всю ширину, под ним «Показать ответ» | «Знаю» */}
            <button onClick={() => settle(true)} disabled={phase.kind !== "ask"}>Показать ответ</button>
            <button className="primary" onClick={() => settle(false)} disabled={phase.kind !== "ask" || !answer.trim()}>Проверить</button>
            <button onClick={know} disabled={phase.kind !== "ask"} title="Слово точно знаю — засчитать без проверки и перейти к следующему">Знаю</button>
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
            {editing ? (
              <WordEditor word={current} focusWord={!foreign} onSave={saveEdit} onCancel={closeEditor} />
            ) : (
              <div className="buttons after-answer">
                {/* Компьютер — один ряд: «Засчитать» | «Дальше» | «Изменить».
                    Телефон — пирамидка: «Дальше» во всю ширину, под ним «Засчитать» | «Изменить» */}
                {!phase.success && !phase.revealed && (
                  <button className="overrule-btn" onClick={guard(overrule)} title="Ответ верный по смыслу или с опечаткой — засчитать как верный и перейти к следующему">
                    Засчитать
                  </button>
                )}
                <button ref={nextRef} className="primary next-btn" onClick={guard(() => next())}>
                  {index + 1 >= queue.length ? "Результаты" : "Дальше"}<span className="kbd-hint"> ↵</span>
                </button>
                <button className="edit-btn" onClick={guard(() => setEditing(true))} title="Исправить слово или дописать вариант перевода — сохранится в словарь">
                  ✎ Изменить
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
  onSave: (item: NewWord) => Promise<boolean>;
  onCancel: () => void;
};

/** Правка слова прямо в тесте: Enter — сохранить, Esc — отмена. */
function WordEditor({ word, focusWord, onSave, onCancel }: EditorProps) {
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
    <div className="word-editor" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <ToneInput value={w} onChange={setW} onEnter={save} placeholder="Слово" autoFocus={focusWord} tonesOpen={false} />
      <ThaiFillButton word={w} thai={th} english={en} translation={tr} onFill={setTh}>
        <ToneInput value={th} onChange={setTh} onEnter={save} placeholder="ไทย — тайское написание" tones={false} />
      </ThaiFillButton>
      <ToneInput value={en} onChange={setEn} onEnter={save} placeholder="English (варианты через запятую)" tones={false} autoFocus={!focusWord} />
      <ToneInput value={tr} onChange={setTr} onEnter={save} placeholder="Перевод (рус., варианты через запятую)" tones={false} />
      <ToneInput value={nt} onChange={setNt} onEnter={save} placeholder="Комментарий: произношение, контекст" tones={false} />
      <div className="buttons">
        <button className="primary" onClick={save} disabled={!valid || saving}>{saving ? "Сохраняю…" : "Сохранить ↵"}</button>
        <button onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}
