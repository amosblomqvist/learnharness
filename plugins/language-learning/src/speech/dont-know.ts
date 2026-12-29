/** The "I don't know" button on a typed answer (typed task, recall listening and dialogue questions). Like
 * the app quiz's own "I don't know", it is a toggle: pressed, the answer is the press and the text box is locked;
 * the host's submit button sends it. */
import { element } from "./dom.ts";

export const DONT_KNOW_LABEL = "I don't know";

export function dontKnowButton(document: Document, onToggle: () => void): { button: HTMLButtonElement; set(pressed: boolean, disabled: boolean): void } {
  const button = element(document, "button", "lh-listening-button lh-dont-know", DONT_KNOW_LABEL);
  button.type = "button";
  button.setAttribute("aria-pressed", "false");
  button.addEventListener("click", onToggle);
  return {
    button,
    set(pressed, disabled) { button.setAttribute("aria-pressed", String(pressed)); button.disabled = disabled; },
  };
}
