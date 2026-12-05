import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { SpeakButton } from "./SpeakButton";
import { ThaiDoubt } from "./ThaiDoubt";
import { hasDoubt, type ThaiGuess } from "./lib";

type Props = {
  word: string;
  english: string;
  translation: string;
  onFill: (thai: string) => void;
  /** Поле ввода, к которому пристыкована кнопка */
  children: ReactNode;
  /** Тайское написание из поля — для кнопки «Послушать» */
  thai: string;
};

/** Поле тайского написания с кнопками внутри: 🔊 — послушать, искра — подставить написание от Gemini по слову и переводу. */
export function ThaiFillButton({ word, english, translation, thai, onFill, children }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Подобранное написание под сомнением — пока поле не поменяли, показываем предупреждение
  const [doubt, setDoubt] = useState<ThaiGuess | null>(null);
  // Итог проверки слова на пару секунд: «✓ верно» или «проверка недоступна» (ответила запасная модель)
  const [okFor, setOkFor] = useState<{ word: string; checked: boolean } | null>(null);
  useEffect(() => {
    if (!okFor) return;
    const t = setTimeout(() => setOkFor(null), okFor.checked ? 2000 : 5000); // длинный текст — подольше
    return () => clearTimeout(t);
  }, [okFor]);

  function take(g: ThaiGuess) {
    onFill(g.thai);
    setDoubt(hasDoubt(word, g) ? g : null);
  }

  /** Искра: подобрать тайское написание по слову и проверить, верно ли записано само слово */
  async function fill() {
    if (!word.trim() || busy) return;
    setBusy(true);
    setError(null);
    setOkFor(null);
    try {
      const r = await api.suggestThai({ word, english, translation });
      const g: ThaiGuess = { thai: r.thai, reading: r.reading, sure: r.matches, corrected: r.corrected, checked: r.checked };
      take(g);
      if (!hasDoubt(word, g)) setOkFor({ word, checked: g.checked });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не получилось");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="thai-field">
      <div className="thai-box">
        {children}
        <div className="field-actions">
          <SpeakButton text={{ word, thai, english, translation }} className="field-btn" onThai={thai.trim() ? undefined : take} />
          <button
            type="button"
            className="field-btn fill-thai"
            tabIndex={-1} // Tab идёт по полям, минуя кнопку
            title={word.trim() ? "Подобрать тайское написание и проверить слово (Gemini)" : "Сначала введите слово"}
            onMouseDown={(e) => e.preventDefault()} // не забирает фокус — правка слова не закрывается
            onClick={fill}
            disabled={!word.trim() || busy}
            aria-busy={busy}
          >
            {busy ? "…" : <SparkIcon />}
          </button>
        </div>
      </div>
      {error && <p className="warn fill-error">{error}</p>}
      {okFor?.word === word &&
        (okFor.checked ? (
          <p className="fill-ok">✓ Написано верно</p>
        ) : (
          <p className="fill-note">Проверка недоступна (лимит Gemini) — тайское подобрано упрощённо</p>
        ))}
      {doubt && doubt.thai === thai && hasDoubt(word, doubt) && (
        <ThaiDoubt
          word={word}
          guess={doubt}
          onDismiss={() => setDoubt(null)}
        />
      )}
    </div>
  );
}

/** Значок «искры» в цвет акцента */
function SparkIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9z" />
      <path d="M19 14l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9z" opacity=".7" />
    </svg>
  );
}
