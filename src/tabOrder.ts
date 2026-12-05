import type { KeyboardEvent } from "react";

/** Элементы, до которых доходит Tab, в порядке документа (видимые, не disabled, без tabIndex=-1) */
const tabbable = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>("input, textarea, select, button, a[href], [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLInputElement).disabled && el.getClientRects().length > 0,
  );

/**
 * Tab в форме слова: поле тайского написания (.thai-field) — последним из полей, перед кнопками формы.
 * На экране поле остаётся на своём месте, меняется только порядок Tab / Shift+Tab.
 * Вешается на onKeyDown контейнера формы.
 */
export function thaiLastOnTab(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
  const inDom = tabbable(e.currentTarget);
  const thai = inDom.filter((el) => el.closest(".thai-field"));
  if (!thai.length) return;
  const rest = inDom.filter((el) => !thai.includes(el));
  let at = rest.length; // после последнего поля, перед кнопками в конце формы
  while (at > 0 && rest[at - 1].tagName === "BUTTON") at--;
  const order = [...rest.slice(0, at), ...thai, ...rest.slice(at)];
  const i = order.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const j = i + (e.shiftKey ? -1 : 1);
  if (j >= 0 && j < order.length) return order[j].focus();
  // Выход за пределы формы — к соседнему элементу страницы, как при обычном Tab
  const all = tabbable(document);
  const next = all[e.shiftKey ? all.indexOf(inDom[0]) - 1 : all.indexOf(inDom[inDom.length - 1]) + 1];
  if (next) next.focus();
  else (document.activeElement as HTMLElement).blur();
}
