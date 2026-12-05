import { fixFor, type ThaiGuess } from "./lib";

export type { ThaiGuess };

type Props = {
  word: string;
  guess: ThaiGuess;
  /** Закрыть подсказку */
  onDismiss: () => void;
};

/**
 * Подсказка под словом — только сообщает, ничего не меняет (исправить можно в редакторе слова):
 * — тайское написание подобрано уверенно, но слово записано неточно — «Возможно, вы имели в виду: mòt»;
 * — Gemini выбрал слово, которое звучит иначе, или это просто перевод значения — предупреждение.
 */
export function ThaiDoubt({ word, guess, onDismiss }: Props) {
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
      <button type="button" className="small link" onClick={onDismiss}>
        Скрыть
      </button>
    </span>
  );
}
