import type { PluginFrontendContext, PluginSelectProps } from "learnharness-plugin-api";
import { ALL, SORT_KEYS, type SortKey } from "./words-model.ts";
import { ALL_LANGUAGES, LANGUAGE_LABEL, SEARCH_LABEL, SHOW_PRONUNCIATION, SORT_LABEL, SORT_LABELS } from "./words-text.ts";
import { el } from "./words-nodes.ts";

// The same Languages glyph as the app's Lucide icon, without a frontend dependency.
const LANGUAGES_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"/></svg>';
const ALL_OPTION = { value: ALL, label: ALL_LANGUAGES };
const SORT_OPTIONS = SORT_KEYS.map(value => ({ value, label: SORT_LABELS[value] }));

/** Keeps all four toolbar controls together and mounted while the results redraw. */
export function mountWordsToolbar(slot: HTMLElement, ui: Pick<PluginFrontendContext["ui"], "mountSelect">, signal: AbortSignal,
  callbacks: { language(value: string): void; search(value: string): void; sort(value: SortKey): void; pronunciation(show: boolean): void }) {
  const document = slot.ownerDocument;
  const bar = el(document, "div", "lr-words-toolbar");
  const languageBox = el(document, "div", "lr-words-toolbar__language");
  const icon = el(document, "span", "lr-words-toolbar__language-icon");
  icon.innerHTML = LANGUAGES_ICON;
  const languageSlot = el(document, "div", "lr-words-menu");
  languageSlot.dataset.control = "language";
  languageBox.append(icon, languageSlot);

  const searchBox = el(document, "label", "lr-words-search");
  const search = el(document, "input", "lr-words-search__input");
  search.type = "search";
  search.dataset.control = "search";
  search.placeholder = SEARCH_LABEL;
  search.setAttribute("aria-label", SEARCH_LABEL);
  search.autocomplete = "off";
  search.addEventListener("input", () => callbacks.search(search.value), { signal });
  searchBox.append(search);

  const sortSlot = el(document, "div", "lr-words-menu");
  sortSlot.dataset.control = "sort";
  const switchLabel = el(document, "label", "lr-words-switch");
  const toggle = el(document, "input");
  toggle.type = "checkbox";
  toggle.dataset.control = "pronunciation";
  toggle.checked = false;
  toggle.addEventListener("change", () => callbacks.pronunciation(toggle.checked), { signal });
  switchLabel.append(toggle, SHOW_PRONUNCIATION);

  bar.append(languageBox, searchBox, sortSlot, switchLabel);
  slot.append(bar);
  const language = ui.mountSelect(languageSlot, { label: LANGUAGE_LABEL, value: ALL, options: [ALL_OPTION], disabled: true, onChange: callbacks.language }, { signal });
  const sort = ui.mountSelect(sortSlot, { label: SORT_LABEL, value: "seen", options: SORT_OPTIONS, disabled: true,
    onChange: value => { const key = SORT_KEYS.find(key => key === value); if (key) callbacks.sort(key); } }, { signal });
  return {
    setLanguage(value: string, options: PluginSelectProps["options"]) { language.update({ value, options: [...options, ALL_OPTION], disabled: false }); },
    setSort(value: SortKey) { sort.update({ value, disabled: false }); },
    clearSearch() { search.value = ""; },
  };
}
