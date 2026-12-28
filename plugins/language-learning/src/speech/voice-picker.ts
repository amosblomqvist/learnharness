/** A voice setting: a row like the app's settings rows, whose menu lists each voice on two lines, the name and then
 * gender, age and accent. It opens in the host's anchored popover, since the host's dropdowns take one line of text. */
import type { PluginFrontendContext, PluginWidgetHandle, PluginPopoverProps } from "learnharness-plugin-api";
import { element } from "./dom.ts";
import type { VoiceRef } from "./engine/provider.ts";

/** The character's name. ElevenLabs names many voices "Roger - Laid-Back, Casual"; what follows the dash is left out. */
export function voiceName(voice: VoiceRef): string {
  return voice.name?.split(/\s+[-–—]\s+/)[0]?.trim() || `Voice ID ${voice.voiceId}`;
}

/** "male, middle aged, spanish": what the provider says of gender, age and accent. */
export function voiceTraits(voice: VoiceRef): string {
  return ["gender", "age", "accent"].map(key => voice.labels?.[key]?.replaceAll("_", " ")).filter(Boolean).join(", ");
}

/** The two lines that show a voice. */
export function voiceLines(document: Document, voice: VoiceRef): HTMLElement {
  const node = element(document, "span", "lh-voice");
  node.append(element(document, "span", "lh-voice__name", voiceName(voice)));
  const traits = voiceTraits(voice);
  if (traits) node.append(element(document, "span", "lh-voice__traits", traits));
  return node;
}

export type VoiceOption = { value: string; voice: VoiceRef } | { value: string; text: string };

export interface VoiceRow {
  /** Names the row for tests and styles. */
  key: string;
  label: string;
  hint?: string;
  value: string;
  options: readonly VoiceOption[];
  /** Shown while no option has the value. */
  placeholder?: string;
  disabled?: boolean;
  /** A thrown error is shown under the row. */
  onChange(value: string): Promise<void>;
}

export interface VoiceRowHandle { node: HTMLElement; update(row: VoiceRow): void; focus(): void }

export function mountVoiceRow(document: Document, ui: PluginFrontendContext["ui"], signal: AbortSignal, first: VoiceRow): VoiceRowHandle {
  const node = element(document, "div", "lh-row");
  node.dataset.pluginSetting = first.key;
  const line = element(document, "div", "lh-row__line");
  const text = element(document, "span", "lh-row__text");
  const label = element(document, "span", "lh-row__label");
  const hint = element(document, "span", "lh-row__hint");
  text.append(label, hint);
  const trigger = element(document, "button", "lh-voice-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "listbox");
  const shown = element(document, "span", "lh-voice-trigger__value");
  const arrow = element(document, "span", "lh-voice-trigger__arrow", "▾");
  arrow.setAttribute("aria-hidden", "true");
  trigger.append(shown, arrow);
  const error = element(document, "p", "lh-row__error");
  error.setAttribute("role", "alert");
  line.append(text, trigger);
  node.append(line, error);

  let row = first;
  let busy = false;
  let popover: PluginWidgetHandle<PluginPopoverProps> | undefined;
  const textOf = (option: VoiceOption) => "text" in option ? option.text : voiceName(option.voice);
  const render = () => {
    node.dataset.value = row.value;
    label.textContent = row.label;
    hint.textContent = row.hint ?? "";
    hint.hidden = !row.hint;
    const current = row.options.find(option => option.value === row.value);
    shown.textContent = current ? textOf(current) : row.placeholder ?? "";
    trigger.setAttribute("aria-label", `${row.label}: ${shown.textContent}`);
    trigger.disabled = busy || row.disabled === true;
  };
  const close = () => { popover?.dispose(); popover = undefined; };
  /** Closes the list and takes focus back at once. Left to the host, a popover inside a dialog loses its focused option
   * first, the dialog's focus trap takes focus, and the button does not get it back. */
  const leave = () => { close(); trigger.focus(); };
  const choose = async (value: string) => {
    leave();
    if (value === row.value || busy) return;
    busy = true;
    error.textContent = "";
    render();
    try { await row.onChange(value); }
    catch (cause) { if (!signal.aborted) error.textContent = cause instanceof Error && cause.message ? cause.message : "Couldn't save. Try again."; }
    busy = false;
    if (signal.aborted) return;
    render();
    // The popover no longer covers the button, and the button is enabled again.
    trigger.focus();
  };
  const list = (container: HTMLElement) => {
    const box = element(document, "div", "lh-voices");
    box.setAttribute("role", "listbox");
    box.setAttribute("aria-label", row.label);
    const items = row.options.map(option => {
      const item = element(document, "button", "lh-voice-option");
      item.type = "button";
      item.dataset.value = option.value;
      item.setAttribute("role", "option");
      const selected = option.value === row.value;
      item.setAttribute("aria-selected", String(selected));
      item.append("text" in option ? element(document, "span", "lh-voice__name", option.text) : voiceLines(document, option.voice));
      if (selected) { const mark = element(document, "span", "", "✓"); mark.setAttribute("aria-hidden", "true"); item.append(mark); }
      item.addEventListener("click", () => { void choose(option.value); });
      return item;
    });
    box.append(...items);
    container.append(box);
    const start = Math.max(0, row.options.findIndex(option => option.value === row.value));
    let active = start;
    const move = (next: number) => {
      active = Math.max(0, Math.min(items.length - 1, next));
      items.forEach((item, index) => { item.tabIndex = index === active ? 0 : -1; });
      items[active]?.focus();
    };
    box.addEventListener("keydown", event => {
      // Handled here, so the host neither closes the list a second time nor closes the dialog around it.
      if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); leave(); return; }
      const to = event.key === "ArrowDown" ? active + 1 : event.key === "ArrowUp" ? active - 1 : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : undefined;
      if (to === undefined) return;
      event.preventDefault();
      move(to);
    });
    items.forEach((item, index) => { item.tabIndex = index === start ? 0 : -1; });
    queueMicrotask(() => move(start));
    // The host shows the popover after that and focuses its first button, so go to the chosen voice once more.
    box.addEventListener("focusin", () => queueMicrotask(() => move(start)), { once: true });
  };
  const open = () => {
    if (trigger.disabled || !row.options.length) return;
    // The host closes this anchor's popover when it is asked to open it again.
    popover = ui.openPopover(trigger, { title: row.label, align: "right", content: list, onClose: () => { popover = undefined; } }, { signal });
  };
  trigger.addEventListener("click", open, { signal });
  trigger.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); }
  }, { signal });
  signal.addEventListener("abort", close, { once: true });
  render();

  return {
    node,
    update(next) { row = next; render(); },
    focus() { trigger.focus(); },
  };
}
