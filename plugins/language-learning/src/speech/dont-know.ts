/** "I don't know" is a draft answer, sent by the host's normal Submit button. */
import { element } from "./dom.ts";

export const DONT_KNOW_LABEL = "I don't know";
const SAYINGS = ["i dont know", "dont know", "idk"];
const isSaying = (text: string) => SAYINGS.includes(text.trim().toLowerCase().replace(/['’]/g, "").replace(/[.!…]+$/, ""));
const hasKnow = (text: unknown) => typeof text === "string" && /\bknow\b/i.test(text);

/** What a question says about its answer, as far as it bears on the words "I don't know". */
export type DontKnowQuestion = { target?: readonly { form?: string; appears_as?: string }[]; cue?: string; modelSolution?: unknown };

/** Whether a typed practice answer only says "I don't know", so it is sent as that and not checked as an attempt. Not when
 * the same words can be the answer: they are the solution, or the word being tested is "know". A tested word named only by
 * its id may be "know" when the solution holds it; then the words are sent as typed, for the tutor to read. */
export function saysDontKnow(text: string, question: DontKnowQuestion): boolean {
  if (!isSaying(text)) return false;
  const { target = [], cue, modelSolution } = question;
  if (typeof modelSolution === "string" && isSaying(modelSolution)) return false;
  return !hasKnow(cue) && !target.some(entry => hasKnow(entry.form) || hasKnow(entry.appears_as) || (entry.form === undefined && hasKnow(modelSolution)));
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
