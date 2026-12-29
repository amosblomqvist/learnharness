import type { PluginConfidencePickerProps, PluginQuestionEditorKey } from "learnharness-plugin-api";
import { CONFIDENCE_STOPS } from "./confidence.ts";

/** A native option list is one Tab stop; its widget handle, not the plugin, chooses the row to focus. */
export type OptionStop = { node: HTMLElement; focus(): void; enabled(): boolean };
type Stop = Pick<OptionStop, "node" | "focus">;

/** The host owns Up/Down in the list. Only plain Left/Right there adjusts this question's confidence. */
export function bindConfidenceKeys(options: HTMLElement, picker: () => PluginConfidencePickerProps): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { value, disabled, onChange } = picker();
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    const index = CONFIDENCE_STOPS.indexOf(value);
    const next = CONFIDENCE_STOPS[Math.max(0, Math.min(CONFIDENCE_STOPS.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)))]!;
    if (next !== value) void onChange(next);
  };
  options.addEventListener("keydown", keydown);
  return () => options.removeEventListener("keydown", keydown);
}

/** Where the keyboard comes into an editor: `preferred` if Tab can stop on it, else the first control it can, as when
 * "I don't know" or Continue another way has locked the answer before the player was used. `focus()` and Tab both use
 * it. */
export function editorEntry(root: HTMLElement, preferred: HTMLElement | null | undefined, options: readonly OptionStop[] = [], typedSkip?: HTMLButtonElement): Stop | undefined {
  if (typedSkip && preferred === typedSkip && !typedSkip.disabled && !typedSkip.closest("[hidden]")) return { node: typedSkip, focus: () => typedSkip.focus() };
  return firstStop(tabStops(root, options), preferred);
}

const firstStop = (stops: readonly Stop[], preferred: HTMLElement | null | undefined) => stops.find(stop => stop.node === preferred) ?? stops[0];

/** The keys of a custom editor while one of its own controls is focused. Tab walks the controls, starting from the
 * entry and going round once, so a player before the answer is reached too, then goes on to the host's next field.
 * Enter presses a button the keyboard walked to; after a click it is the page's Enter, which sends the answer.
 * `typedSkip`, the "I don't know" beside Submit, is not a stop. While it is pressed it is the entry in place of the
 * locked box, so Tab goes from it to whatever in the card still works, such as the player. */
export function editorKeys(root: HTMLElement, entry: () => HTMLElement | null | undefined, options: readonly OptionStop[] = [], typedSkip?: HTMLButtonElement): (key: PluginQuestionEditorKey) => "handled" | "pass" {
  let clicked: Element | null = null;
  root.addEventListener("pointerdown", event => { clicked = (event.target as Element).closest("button"); });
  if (typedSkip && !root.contains(typedSkip)) typedSkip.addEventListener("pointerdown", () => { clicked = typedSkip; });
  return key => {
    const focused = root.ownerDocument.activeElement as HTMLElement | null;
    if (key === "Tab") clicked = null;
    if (!focused || (!root.contains(focused) && focused !== typedSkip)) return "pass";
    const option = options.find(stop => stop.node.contains(focused));
    if (key === "Enter") {
      // Space picks the option; Enter still submits, just as on the host's questions.
      if (option || focused.tagName !== "BUTTON" || focused === clicked) return "pass";
      focused.click();
      return "handled";
    }
    if (key !== "Tab") return "pass";
    const stops = tabStops(root, options);
    if (focused === typedSkip) {
      if (entry() !== typedSkip || !stops.length) return "pass";
      stops[0]!.focus();
      return "handled";
    }
    const at = stops.findIndex(stop => stop.node === (option?.node ?? focused));
    if (at < 0) return "pass";
    const next = stops[(at + 1) % stops.length]!;
    if (next === firstStop(stops, entry())) return "pass";
    next.focus();
    return "handled";
  };
}

/** Tab stops in page order. Do not depend on the host widgets' internal markup. */
function tabStops(root: HTMLElement, options: readonly OptionStop[]): Stop[] {
  const stops: Stop[] = [];
  for (const node of root.querySelectorAll<HTMLElement>("button, input, textarea, [tabindex], [data-lh-option-editor]")) {
    if (node.closest("[hidden], .lh-listening-confidence-picker")) continue;
    const group = node.closest("[data-lh-option-editor]");
    if (group) {
      const stop = options.find(option => option.node === node);
      if (stop?.enabled()) stops.push(stop);
    } else if (!(node as HTMLButtonElement).disabled && node.getAttribute("tabindex") !== "-1") {
      stops.push({ node, focus: () => node.focus() });
    }
  }
  return stops;
}
