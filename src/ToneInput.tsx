import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { suggest, tokenAt, type Completion } from "./lib";

// Гласные транслитерации и пять тонов: средний (черта, ā), низкий, нисходящий,
// высокий, восходящий. Кнопка вставляет гласную с тоном в позицию курсора.
const VOWELS = ["a", "e", "i", "o", "u"];
const TONES = [
  { mark: "\u0304", name: "средний" },
  { mark: "̀", name: "низкий" },
  { mark: "̂", name: "нисходящий" },
  { mark: "́", name: "высокий" },
  { mark: "̌", name: "восходящий" },
];

type Props = {
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** Показывать панель гласных с тонами (не нужна для полей с русским переводом) */
  tones?: boolean;
  /** Таблица тонов раскрыта сразу (иначе — по кнопке «тон») */
  tonesOpen?: boolean;
  /** Слова для подсказок при вводе: по началу набираемого слова, без учёта тонов */
  completions?: Completion[];
};

export type ToneInputHandle = { focus: () => void };

export const ToneInput = forwardRef<ToneInputHandle, Props>(function ToneInput(
  { value, onChange, onEnter, placeholder, disabled, autoFocus, className, tones = true, tonesOpen = true, completions },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(tonesOpen);
  // Подсказки: позиция курсора, выбранная стрелками, закрыты ли (Esc, потеря фокуса)
  const [caret, setCaret] = useState(value.length);
  const [active, setActive] = useState(-1);
  const [hidden, setHidden] = useState(true);
  const { start, token } = tokenAt(value, Math.min(caret, value.length));
  const list = completions && !hidden && !disabled ? suggest(token, completions) : [];
  const syncCaret = () => setCaret(input.current?.selectionStart ?? value.length);

  /** Заменить набираемое слово подсказкой (с тонами) и поставить пробел */
  function pick(c: Completion) {
    const el = input.current;
    const end = Math.min(caret, value.length);
    const rest = value.slice(end);
    const before = value.slice(0, start) + c.text + (rest.startsWith(" ") ? "" : " ");
    onChange(before + rest);
    setActive(-1);
    setCaret(before.length);
    el?.focus();
    requestAnimationFrame(() => {
      if (el && document.activeElement === el) el.setSelectionRange(before.length, before.length);
    });
  }
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  function insert(text: string) {
    const el = input.current;
    if (!el) return;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const before = (value.slice(0, start) + text).normalize("NFC");
    onChange(before + value.slice(end));
    setCaret(before.length);
    el.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === el) el.setSelectionRange(before.length, before.length);
    });
  }

  return (
    <div className={"tone-input " + (className ?? "")}>
      <div className="tone-row">
        <input
          ref={input}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => {
            onChange(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setActive(-1);
            setHidden(false);
          }}
          onSelect={syncCaret}
          onFocus={() => setHidden(false)}
          onBlur={() => setHidden(true)}
          onKeyDown={(e) => {
            if (list.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              const n = list.length;
              setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : (a - 1 + n) % n));
              return;
            }
            if (list.length && e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation(); // не закрывать форму — только список
              setHidden(true);
              return;
            }
            if (e.key === "Enter" && list[active]) {
              e.preventDefault();
              pick(list[active]);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              onEnter?.();
            }
          }}
        />
        {tones && (
          <button
            type="button"
            tabIndex={-1} // Tab идёт сразу к следующему полю, минуя кнопки тонов
            className={"tone-toggle" + (open ? " active" : "")}
            title="Гласные с тонами"
            onClick={() => setOpen(!open)}
            disabled={disabled}
          >
            тон
          </button>
        )}
        {list.length > 0 && (
          <ul className="completions" role="listbox">
            {list.map((c, i) => (
              <li
                key={c.text}
                role="option"
                aria-selected={i === active}
                className={i === active ? "active" : ""}
                onMouseDown={(e) => e.preventDefault()} // фокус остаётся в поле
                onClick={() => pick(c)}
              >
                <span className="completion-word">{c.text}</span>
                {c.hint && <span className="completion-hint">{c.hint}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {tones && open && !disabled && (
        <div className="tone-grid">
          {VOWELS.flatMap((v) =>
            TONES.map((t) => {
              const letter = (v + t.mark).normalize("NFC");
              return (
                <button
                  key={letter}
                  type="button"
                  tabIndex={-1}
                  title={`${v} — ${t.name} тон`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert(letter)}
                >
                  {letter}
                </button>
              );
            }),
          )}
        </div>
      )}
    </div>
  );
});
