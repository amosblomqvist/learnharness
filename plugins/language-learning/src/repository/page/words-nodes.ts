/** Small node helpers of the word page's grid and panel. The repository's cards and the speech part's cards use them
 * too, for the language and direction of their text. */
import { LEVEL_NAMES, NOT_ASSESSED } from "./words-text.ts";
import { SCRIPT_FACTS, UNICODE_SCRIPTS, languageScript } from "../sessions/language-profiles.ts";

export function el<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
/** A plain button in the page's own look. */
export function plainButton(document: Document, className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el(document, "button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}
/** Content in the language being learned: its language and its own direction (the reading font comes from CSS). */
export function inLanguage<T extends HTMLElement>(node: T, language: string): T {
  node.lang = language;
  node.setAttribute("dir", "auto");
  return node;
}
/** The compact pronunciation line shared by the tile and the panel heading. */
export function pronunciationLine(document: Document, className: string, language: string, rows: readonly { pronunciation: string }[]): HTMLSpanElement {
  const line = el(document, "span", className);
  rows.forEach((row, i) => {
    if (i) line.append(" / ");
    line.append(inLanguage(el(document, "bdi", undefined, row.pronunciation), language));
  });
  return line;
}
/** Text that may be in the language being learned or in another, such as a typed answer or an
 * answer box: its own direction only, with no language. */
export function ownDirection<T extends HTMLElement>(node: T): T {
  node.setAttribute("dir", "auto");
  return node;
}
/** Letters of the scripts written right to left (by the script facts' direction). */
const RTL = new RegExp(`[${UNICODE_SCRIPTS.filter(code => SCRIPT_FACTS[code]!.direction === "rtl").map(code => `\\p{Script=${code}}`).join("")}]`, "u");
/** The direction of a text by its first letter, as dir="auto" reads it: rtl for a script written
 * right to left, else ltr. */
export function textDirection(text: string): "rtl" | "ltr" {
  const first = text.match(/\p{L}/u)?.[0];
  return first !== undefined && RTL.test(first) ? "rtl" : "ltr";
}
/** A row of words in the language being learned (a flex row, or a list of lines) whose children
 * hold other text too, such as pronunciation: its language and the direction of its own words, set from them. */
export function inLanguageRow<T extends HTMLElement>(node: T, language: string | undefined, words: string): T {
  if (language) node.lang = language;
  node.setAttribute("dir", textDirection(words));
  return node;
}
/** True when every letter of a text is in the language's own script and that
 * script is not Latin, so the text is in the language being learned rather than a meaning in another (an Arabic
 * option beside an English one). A language written in Latin letters cannot be told from English this way: false. */
export function inOwnScript(text: string, language: string): boolean {
  const script = languageScript(language);
  if (!script || script === "Latn") return false;
  const scripts = SCRIPT_FACTS[script]?.combines ?? [script];
  const letters = text.match(/\p{L}/gu) ?? [];
  let tests: RegExp[];
  try { tests = scripts.map(code => new RegExp(`\\p{scx=${code}}`, "u")); } catch { return false; }
  return letters.length > 0 && letters.every(letter => tests.some(test => test.test(letter)));
}
/** An answer line or an option label: the language and its own direction when the text is in the language's
 * own script, else its own direction only. */
export function answerText<T extends HTMLElement>(node: T, text: string, language: string | undefined): T {
  return language && inOwnScript(text, language) ? inLanguage(node, language) : ownDirection(node);
}
/** A row (a flex row of options, a transcript line) that runs right
 * to left when its words are in a script written right to left; any other row is left as it is. */
export function rightToLeftRow<T extends HTMLElement>(node: T, words: string): T {
  if (textDirection(words) === "rtl") node.setAttribute("dir", "rtl");
  return node;
}
/** The level's name; null is a word never assessed. */
export const levelName = (level: string | null) => (level === null ? NOT_ASSESSED : (LEVEL_NAMES as Record<string, string>)[level] ?? level);
/** A date as the page shows it: "24 Nov", with the year when it is not this year. */
export function shortDate(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const thisYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }) });
}
