/** "I don't know" is a draft answer, sent by the host's normal Submit button. */
import { element } from "./dom.ts";

export const DONT_KNOW_LABEL = "I don't know";
/** Whether a typed practice answer only says "I don't know", so it is sent as that and not checked as an attempt. Not when
 * the question itself is about "know", where the same words can be the answer. */
export function saysDontKnow(text: string, payload: { target?: readonly { form?: string }[]; modelSolution?: unknown }): boolean {
  const said = text.trim().toLowerCase().replace(/['’]/g, "").replace(/[.!…]+$/, "");
  if (!["i dont know", "dont know", "idk"].includes(said)) return false;
  const about = [payload.modelSolution, ...(payload.target ?? []).map(entry => entry.form)];
  return !about.some(part => typeof part === "string" && /\bknow\b/i.test(part));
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
