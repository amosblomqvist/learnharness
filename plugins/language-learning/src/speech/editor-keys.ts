import type { PluginQuestionEditorKey } from "learnharness-plugin-api";

/** Where the keyboard comes into an editor: `preferred` if Tab can stop on it, else the first control it can, as when
 * "I don't know" or Continue another way has locked the answer before the player was used. `focus()` and Tab both use
 * it. */
export function editorEntry(root: HTMLElement, preferred: HTMLElement | null | undefined): HTMLElement | undefined {
  const stops = tabStops(root);
  return preferred && stops.includes(preferred) ? preferred : stops[0];
}

/** The keys of a custom editor while one of its own controls is focused. Tab walks the controls, starting from the
 * entry and going round once, so a player before the answer is reached too, then goes on to the host's next field.
 * Enter presses a button the keyboard walked to; after a click it is the page's Enter, which sends the answer. */
export function editorKeys(root: HTMLElement, entry: () => HTMLElement | null | undefined): (key: PluginQuestionEditorKey) => "handled" | "pass" {
  let clicked: Element | null = null;
  root.addEventListener("pointerdown", event => { clicked = (event.target as Element).closest("button"); });
  return key => {
    const focused = root.ownerDocument.activeElement as HTMLElement | null;
    if (key === "Tab") clicked = null;
    if (!focused || !root.contains(focused)) return "pass";
    if (key === "Enter") {
      if (focused.tagName !== "BUTTON" || focused === clicked) return "pass";
      focused.click();
      return "handled";
    }
    if (key !== "Tab") return "pass";
    const stops = tabStops(root);
    const group = radioGroup(focused);
    const at = stops.findIndex(node => node === focused || (group !== null && radioGroup(node) === group));
    if (at < 0) return "pass";
    const next = (at + 1) % stops.length;
    if (next === stops.indexOf(editorEntry(root, entry())!)) return "pass";
    stops[next]!.focus();
    return "handled";
  };
}

const radioGroup = (node: HTMLElement) => node.tagName === "INPUT" && (node as HTMLInputElement).type === "radio" ? (node as HTMLInputElement).name : null;

/** The controls Tab stops at, in page order. A radio group is one stop: its checked option, else its first. */
function tabStops(root: HTMLElement): HTMLElement[] {
  const open = [...root.querySelectorAll<HTMLElement>("button, input, textarea, [tabindex]")].filter(node =>
    !(node as HTMLButtonElement).disabled && !node.closest("[hidden]") && node.getAttribute("tabindex") !== "-1");
  return open.filter(node => {
    const group = radioGroup(node);
    if (group === null) return true;
    const radios = open.filter(other => radioGroup(other) === group);
    return node === (radios.find(radio => (radio as HTMLInputElement).checked) ?? radios[0]);
  });
}
