import type { PluginFrontendContext, PluginSelectProps, PluginWidgetHandle, PluginPopoverProps } from "learnharness-plugin-api";
import { ALL, SORT_KEYS, type SortKey } from "./words-model.ts";
import { ALL_LANGUAGES, LANGUAGE_LABEL, SEARCH_LABEL, SHOW_PRONUNCIATION, SORT_LABEL, SORT_LABELS } from "./words-text.ts";
import { el } from "./words-nodes.ts";

// The same glyphs as the app's Lucide icons, without a frontend dependency.
const LANGUAGES_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"/></svg>';
const SEARCH_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>';
const CONTROLS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 21V14m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M2 14h4m4-6h4m4 8h4"/></svg>';
const CONTROLS_LABEL = "Word controls";
const ALL_OPTION = { value: ALL, label: ALL_LANGUAGES };
const SORT_OPTIONS = SORT_KEYS.map(value => ({ value, label: SORT_LABELS[value] }));
// Compact minima: language 48 + search 100 + sort 32 + switch 24 + three 6px gaps.
const MIN_INLINE_WIDTH = 222;

type Options = PluginSelectProps["options"];
interface ControlsState { language: string; query: string; sort: SortKey; pronunciation: boolean; languages: Options | null }
type Listener = (state: ControlsState, before: ControlsState) => void;

/** Only the choices shared by the separate top bar and word page. Neither mount owns this state. */
export function createWordsControls() {
  let state: ControlsState = { language: ALL, query: "", sort: "seen", pronunciation: false, languages: null };
  const listeners = new Set<Listener>();
  function update(patch: Partial<ControlsState>): boolean {
    if (!(Object.keys(patch) as (keyof ControlsState)[]).some(key => state[key] !== patch[key])) return false;
    const before = state;
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state, before);
    return true;
  }
  return {
    get: () => state,
    update,
    setLanguages(language: string, options: Options): boolean {
      const same = state.languages?.length === options.length + 1 && options.every((option, i) =>
        option.value === state.languages![i]!.value && option.label === state.languages![i]!.label);
      return update({ language, languages: same ? state.languages : [...options, ALL_OPTION] });
    },
    subscribe(listener: Listener, signal: AbortSignal): void {
      if (signal.aborted) return;
      listeners.add(listener);
      signal.addEventListener("abort", () => { listeners.delete(listener); }, { once: true });
    },
  };
}
export type WordsControls = ReturnType<typeof createWordsControls>;

/** Each visit has fresh state; the host aborts both mounts before starting either one again. */
export function wordsControlsForVisit() {
  let visit: { controls: WordsControls; signals: AbortSignal[] } | undefined;
  return (signal: AbortSignal) => {
    if (!visit || visit.signals.every(previous => previous.aborted)) visit = { controls: createWordsControls(), signals: [] };
    visit.signals.push(signal);
    return visit.controls;
  };
}

type ControlKey = "language" | "search" | "sort" | "pronunciation";
type ToolbarUi = Pick<PluginFrontendContext["ui"], "mountButton" | "mountSelect" | "openPopover">;
interface ControlsPopover { handle?: PluginWidgetHandle<PluginPopoverProps>; fields?: ReturnType<typeof mountFields> }

function mountFields(slot: HTMLElement, ui: ToolbarUi, parentSignal: AbortSignal, controls: WordsControls, inPopover: boolean) {
  const document = slot.ownerDocument;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([parentSignal, lifetime.signal]);
  const fields = el(document, "div", `lr-words-toolbar__fields${inPopover ? " lr-words-toolbar__fields--popover" : ""}`);
  const languageBox = el(document, "div", "lr-words-toolbar__language");
  const icon = el(document, "span", "lr-words-toolbar__language-icon");
  icon.innerHTML = LANGUAGES_ICON;
  const languageSlot = el(document, "div", "lr-words-menu");
  languageSlot.dataset.control = "language";
  languageBox.append(icon, languageSlot);

  const searchBox = el(document, "label", "lr-words-search");
  const searchIcon = el(document, "span", "lr-words-search__icon");
  searchIcon.innerHTML = SEARCH_ICON;
  const search = el(document, "input", "lr-words-search__input");
  search.type = "search";
  search.dataset.control = "search";
  search.placeholder = SEARCH_LABEL;
  search.setAttribute("aria-label", SEARCH_LABEL);
  search.autocomplete = "off";
  search.value = controls.get().query;
  search.addEventListener("input", () => { controls.update({ query: search.value }); }, { signal });
  searchBox.append(searchIcon, search);

  const sortSlot = el(document, "div", "lr-words-menu");
  sortSlot.dataset.control = "sort";
  const switchLabel = el(document, "label", "lr-words-switch");
  const toggle = el(document, "input");
  toggle.type = "checkbox";
  toggle.dataset.control = "pronunciation";
  toggle.checked = controls.get().pronunciation;
  toggle.addEventListener("change", () => { controls.update({ pronunciation: toggle.checked }); }, { signal });
  switchLabel.append(toggle, el(document, "span", "lr-words-switch__label", SHOW_PRONUNCIATION));

  fields.append(languageBox, searchBox, sortSlot, switchLabel);
  slot.append(fields);
  const initial = controls.get();
  const language = ui.mountSelect(languageSlot, { label: LANGUAGE_LABEL, value: initial.language,
    options: initial.languages ?? [ALL_OPTION], disabled: initial.languages === null, onChange: language => { controls.update({ language }); } }, { signal });
  const sort = ui.mountSelect(sortSlot, { label: SORT_LABEL, value: initial.sort, options: SORT_OPTIONS,
    onChange: value => { const sort = SORT_KEYS.find(key => key === value); if (sort) controls.update({ sort }); } }, { signal });
  controls.subscribe((state, before) => {
    // Updating result counts or language metadata never rewrites an in-progress search or moves its caret.
    if (state.query !== before.query && search.value !== state.query) search.value = state.query;
    if (state.language !== before.language || state.languages !== before.languages) {
      language.update({ value: state.language, options: state.languages ?? [ALL_OPTION], disabled: state.languages === null });
    }
    if (state.sort !== before.sort) sort.update({ value: state.sort });
    if (state.pronunciation !== before.pronunciation) toggle.checked = state.pronunciation;
  }, signal);
  signal.addEventListener("abort", () => { fields.remove(); }, { once: true });

  const buttons = () => ({ language: languageSlot.querySelector("button"), search, sort: sortSlot.querySelector("button"), pronunciation: toggle });
  return {
    node: fields,
    button(key: ControlKey) { return buttons()[key]; },
    active(): ControlKey | undefined {
      const focused = document.activeElement;
      const elements = buttons();
      return (Object.keys(elements) as ControlKey[]).find(key => {
        const control = elements[key];
        const menuId = control?.getAttribute("aria-controls");
        return !!control && (control === focused || (menuId && document.getElementById(menuId)?.contains(focused)));
      });
    },
    dispose: () => lifetime.abort(),
  };
}

/** The bar and its narrow overflow are two presentations of the same four controls. */
export function mountWordsToolbar(slot: HTMLElement, ui: ToolbarUi, signal: AbortSignal, controls: WordsControls): void {
  const document = slot.ownerDocument;
  const bar = el(document, "div", "lr-words-toolbar");
  slot.append(bar);
  const overflow = el(document, "div", "lr-words-toolbar__overflow");
  overflow.hidden = true;
  bar.append(overflow);
  let fields: ReturnType<typeof mountFields> | undefined = mountFields(bar, ui, signal, controls, false);
  let compact = false;
  let popover: ControlsPopover | undefined;
  let pendingFocus: MutationObserver | undefined;
  const overflowButton = () => overflow.querySelector<HTMLButtonElement>("button");
  const closePopover = () => { const handle = popover?.handle; popover = undefined; handle?.dispose(); };
  ui.mountButton(overflow, { label: CONTROLS_LABEL, title: CONTROLS_LABEL, icon: CONTROLS_ICON, iconOnly: true,
    variant: "ghost", size: "icon-sm", onClick: () => {
      if (popover) { closePopover(); return; }
      const anchor = overflowButton();
      if (!compact || !anchor) return;
      const open: ControlsPopover = {};
      popover = open;
      const forget = () => { if (popover === open) popover = undefined; };
      open.handle = ui.openPopover(anchor, { title: CONTROLS_LABEL, align: "right", onClose: forget,
        content: (target, contentSignal) => {
          // The host may mount the same content again, and run the first mount's cleanup before or after that.
          const mounted = mountFields(target, ui, contentSignal, controls, true);
          popover = open;
          open.fields = mounted;
          return () => { if (open.fields === mounted) forget(); };
        },
      }, { signal });
    },
  }, { signal });

  function transferFocus(find: () => HTMLElement | null | undefined): void {
    const original = document.activeElement;
    const focus = () => {
      const active = document.activeElement;
      if (signal.aborted || (active !== original && active !== document.body)) return true;
      const target = find();
      if (!target) return false;
      target.focus({ preventScroll: true });
      return true;
    };
    if (focus()) return;
    // The host may not have rendered a button yet. Do not steal newer focus once it appears.
    const Observer = document.defaultView?.MutationObserver;
    if (!Observer) return;
    pendingFocus = new Observer(() => { if (focus()) pendingFocus?.disconnect(); });
    pendingFocus.observe(bar, { childList: true, subtree: true });
  }

  const Resize = document.defaultView?.ResizeObserver;
  const resize = Resize ? new Resize(([entry]) => {
    const next = entry!.contentRect.width < MIN_INLINE_WIDTH;
    if (compact === next || signal.aborted) return;
    compact = next;
    pendingFocus?.disconnect();
    if (compact) {
      const focused = fields?.active();
      fields?.dispose();
      fields = undefined;
      overflow.hidden = false;
      if (focused) transferFocus(overflowButton);
    } else {
      const active = document.activeElement;
      const from = popover?.fields?.active();
      const inPopover = !!popover?.fields && !!active?.closest('[role="dialog"]')?.contains(popover.fields.node);
      const move = from || inPopover || active === overflowButton();
      closePopover();
      overflow.hidden = true;
      fields = mountFields(bar, ui, signal, controls, false);
      if (move) transferFocus(() => fields?.button(from ?? "search"));
    }
  }) : undefined;
  resize?.observe(bar);
  signal.addEventListener("abort", () => {
    resize?.disconnect();
    pendingFocus?.disconnect();
    closePopover();
    bar.remove();
  }, { once: true });
}
