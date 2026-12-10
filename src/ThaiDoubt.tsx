import { fixFor, type ThaiGuess } from "./lib";

export type { ThaiGuess };

type Props = {
  word: string;
  guess: ThaiGuess;
  /** Закрыть подсказку */
  onDismiss: () => void;
  /** Открыть правку слова; в поля — предложенное написание */
  onFix?: (suggest: { word: string; thai: string }) => void;
};

/**
 * Подсказка под словом — сама ничего не меняет; «Исправить» открывает правку слова с предложенным написанием:
 * — тайское написание подобрано уверенно, но слово записано неточно — «Возможно, вы имели в виду: mòt»;
 * — Gemini выбрал слово, которое звучит иначе, или это просто перевод значения — предупреждение.
 */
export function ThaiDoubt({ word, guess, onDismiss, onFix }: Props) {
  const reading = guess.reading.trim();
  const fix = fixFor(word, guess);
  const meant = fix && (
    <>
      {" "}Возможно, вы имели в виду: <b>{fix}</b>
    </>
  );
  return (
    // span — можно класть и внутрь строки словаря; клик не открывает правку строки
    <span className={"thai-doubt" + (guess.sure ? " soft" : "")} role="status" onClick={(e) => e.stopPropagation()}>
      <span className="thai-doubt-text">
        {guess.sure ? (
          meant
        ) : reading ? (
          <>⚠ <span className="th">{guess.thai}</span> читается «{reading}» — не похоже на «{word}».{fix !== reading && meant}</>
        ) : (
          <>⚠ <span className="th">{guess.thai}</span> — перевод значения, не проверено, что это слово «{word}».</>
        )}
      </span>
      {/* обычные кнопки, не ссылки — на телефоне по мелким не попасть */}
      <span className="thai-doubt-actions">
        {onFix && (
          <button type="button" onClick={() => onFix({ word: fix || word, thai: guess.thai })}>
            Исправить
          </button>
        )}
        <button type="button" onClick={onDismiss}>
          Скрыть
        </button>
      </span>
    </span>
  );
}
