/** "I don't know" is a draft answer, sent by the host's normal Submit button. */
import { element } from "./dom.ts";

export const DONT_KNOW_LABEL = "I don't know";
const SAYINGS = ["i dont know", "dont know", "idk"];
const isSaying = (text: string) => SAYINGS.includes(text.trim().toLowerCase().replace(/['’]/g, "").replace(/[.!…]+$/, ""));
const hasKnow = (text: unknown) => typeof text === "string" && /\bknow\b/i.test(text);

type Tested = { id?: number; form?: string; appears_as?: string };
/** What a question says about its answer, as far as it bears on the words "I don't know". */
export type DontKnowQuestion = { target?: readonly Tested[]; cue?: string; modelSolution?: unknown };

const idOnly = (entry: Tested) => entry.form === undefined && entry.appears_as === undefined;

/** Whether a typed practice answer only says "I don't know", so it is sent as that and not checked as an attempt. Not when
 * the same words can be the answer: they are the solution, or the word being tested is "know". A tested word named only by
 * its id may be "know" when the solution holds it; until its form is known the words are sent as typed. */
export function saysDontKnow(text: string, question: DontKnowQuestion): boolean {
  if (!isSaying(text)) return false;
  const { target = [], cue, modelSolution } = question;
  if (typeof modelSolution === "string" && isSaying(modelSolution)) return false;
  return !hasKnow(cue) && !target.some(entry => hasKnow(entry.form) || hasKnow(entry.appears_as) || (idOnly(entry) && hasKnow(modelSolution)));
}

/** The question with the saved forms of the words it names only by id, asked for only when the solution holds "know".
 * `changed` runs once they are there; when they can't be read the question stays as it was posed. */
export function dontKnowQuestion(posed: DontKnowQuestion, call: ((operation: string, input?: unknown) => Promise<unknown>) | undefined, changed: () => void): () => DontKnowQuestion {
  let question = posed;
  const ids = (posed.target ?? []).flatMap(entry => (idOnly(entry) && entry.id !== undefined ? [entry.id] : []));
  if (ids.length && hasKnow(posed.modelSolution)) void call?.("word-forms", { itemIds: ids })?.then(reply => {
    const forms = (reply as { forms?: Record<string, string> } | null)?.forms ?? {};
    question = { ...posed, target: posed.target!.map(entry => (idOnly(entry) && forms[String(entry.id)] !== undefined ? { ...entry, form: forms[String(entry.id)]! } : entry)) };
    changed();
  }, () => {});
  return () => question;
}

export const DONT_KNOW_OPTION = { key: "dont-know", label: DONT_KNOW_LABEL, dontKnow: true } as const;

export function dontKnowButton(document: Document, onToggle: () => void): { button: HTMLButtonElement; set(pressed: boolean, disabled: boolean): void } {
  const button = element(document, "button", "lh-listening-button lh-dont-know-toggle", DONT_KNOW_LABEL);
  button.type = "button";
  button.setAttribute("aria-pressed", "false");
  button.addEventListener("click", () => { if (!button.disabled) onToggle(); });
  return {
    button,
    set(pressed, disabled) { button.setAttribute("aria-pressed", String(pressed)); button.disabled = disabled; },
  };
}

/** A single typed answer's toggle goes beside Submit, or under its box when the host gives no such place. It is not a Tab stop.
 * Plain Down at the end of the box visits it; Up returns when the box is unlocked. */
export function mountTypedDontKnow(root: HTMLElement, box: HTMLTextAreaElement, submitRow: HTMLElement | undefined, onToggle: () => void) {
  const { button, set } = dontKnowButton(root.ownerDocument, onToggle);
  button.setAttribute("tabindex", "-1");
  if (!submitRow) button.classList.add("lh-dont-know-fallback");
  (submitRow ?? root).append(button);
  const plain = (event: KeyboardEvent) => !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  const fromBox = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" || !plain(event) || box.disabled || button.disabled || box.selectionStart !== box.value.length || box.selectionEnd !== box.value.length) return;
    event.preventDefault();
    event.stopPropagation();
    button.focus();
  };
  const fromButton = (event: KeyboardEvent) => {
    if (!plain(event)) return;
    if (event.key === " ") event.stopPropagation(); // Leave the native Space click intact.
    if (event.key !== "ArrowUp" || box.disabled || button.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    box.focus();
  };
  box.addEventListener("keydown", fromBox);
  button.addEventListener("keydown", fromButton);
  return { button, set, dispose() {
    box.removeEventListener("keydown", fromBox);
    button.removeEventListener("keydown", fromButton);
    button.disabled = true;
    button.remove();
  } };
}
