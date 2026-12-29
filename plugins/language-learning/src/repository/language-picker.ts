/** The languages setting as a search box over every language the runtime can name, with the picked ones as removable chips. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { newDomId } from "../speech/dom.ts";
import { languageName, searchLanguages } from "./sessions/languages.ts";
import { profileOf, supported } from "./sessions/language-profiles.ts";

/** The part of the speech status the picker reads (the speech backend's get-status and status-changed). */
interface SpeechReadiness { ready: boolean; model?: { languages: string[] } }

/** Whether the chosen voice model speaks a language; undefined while speech is not set up. */
export function voiceNote(speech: SpeechReadiness | undefined, code: string): "speaks" | "cannot" | undefined {
  if (!speech?.ready || !speech.model) return undefined;
  return speech.model.languages.includes(code) ? "speaks" : "cannot";
}

/** What the voice mark checks, by the language's name. */
const NOTE_TEXT = { speaks: (name: string) => `The speech model supports ${name}`, cannot: (name: string) => `The speech model doesn't support ${name}` } as const;

/** The support mark on every chip and option, and the line under the box. */
const SUPPORT_TEXT = {
  supported: "Supported",
  untested: "Not tested",
  line: "Supported languages were tested in lessons and practice. A language marked Not tested still works, with the general rules only, so matching and judging may be less exact.",
} as const;

type Ctx = Pick<PluginFrontendContext, "call" | "onNotification">;

export interface LanguagePickerHandle { update(picked: readonly string[], regions?: Readonly<Record<string, string>>): void }

/** The region select's texts. */
const REGION_TEXT = { label: "Region", none: "No region", option: (name: string, code: string, region: string) => `${name} (${code}-${region})` } as const;

export function mountLanguagePicker(container: HTMLElement, ctx: Ctx, options: {
  picked: readonly string[];
  /** Saves the whole new list; a thrown error is shown under the box and the chips stay as they were. */
  save(codes: string[]): Promise<void>;
  /** The saved region per language, and the save of the whole new map. */
  regions?: Readonly<Record<string, string>>;
  saveRegions?(regions: Record<string, string>): Promise<void>;
  signal: AbortSignal;
}): LanguagePickerHandle {
  const document = container.ownerDocument;
  const { signal } = options;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const id = newDomId("lr-languages");
  const root = el("div", "lr-languages");
  const label = el("label", "lr-languages__label", "Languages");
  label.htmlFor = `${id}-input`;
  const hint = el("p", "lr-languages__hint", "Each language gets a lesson and a practice session. Search by name or code.");
  const chips = el("ul", "lr-languages__chips");
  chips.setAttribute("aria-label", "Picked languages");
  const box = el("div", "lr-languages__box");
  const input = el("input", "lr-languages__input");
  input.id = `${id}-input`;
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "Add a language…";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", `${id}-list`);
  const list = el("ul", "lr-languages__list");
  list.id = `${id}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Languages");
  list.hidden = true;
  box.append(input, list);
  const error = el("p", "lr-error");
  error.setAttribute("role", "alert");
  const supportLine = el("p", "lr-languages__hint", SUPPORT_TEXT.line);
  root.append(label, hint, chips, box, supportLine, error);
  container.append(root);

  let picked = [...options.picked];
  let regions: Record<string, string> = { ...options.regions };
  let speech: SpeechReadiness | undefined;
  let matches: { code: string; name: string }[] = [];
  let active = -1;
  let open = false;
  let busy = false;

  /** Supported for the twelve languages with a profile, Not tested for any other; nothing is blocked. */
  const supportMark = (code: string) => {
    const mark = el("span", "lr-languages__support", supported(code) ? SUPPORT_TEXT.supported : SUPPORT_TEXT.untested);
    mark.dataset.support = supported(code) ? "supported" : "untested";
    return mark;
  };
  const renderChips = () => {
    chips.replaceChildren();
    for (const code of picked) {
      const chip = el("li", "lr-languages__chip");
      // The name, code and mark stay together; the voice line and the region wrap as pieces.
      const head = el("span", "lr-languages__head");
      head.append(el("span", "lr-languages__name", languageName(code)), el("span", "lr-languages__code", code), supportMark(code));
      chip.append(head);
      const note = voiceNote(speech, code);
      if (note) {
        const mark = el("span", "lr-languages__voice", NOTE_TEXT[note](languageName(code)));
        mark.dataset.voice = note;
        chip.append(mark);
      }
      const regionSelect = regionPicker(code);
      if (regionSelect) {
        const group = el("span", "lr-languages__region-group");
        group.append(...regionSelect);
        chip.append(group);
      }
      const remove = el("button", "lr-languages__remove", "×");
      remove.type = "button";
      remove.disabled = busy;
      remove.setAttribute("aria-label", `Remove ${languageName(code)}`);
      remove.addEventListener("click", () => { void change(picked.filter(other => other !== code)); });
      chip.append(remove);
      chips.append(chip);
    }
    if (picked.length === 0) chips.append(el("li", "lr-muted", "No languages yet."));
  };
  /** A language whose profile lists regions: a "Region" label and its select, "No region" first. */
  const regionPicker = (code: string) => {
    const list = profileOf(code)?.regions ?? [];
    if (!list.length) return null;
    const select = el("select", "lr-languages__region");
    select.id = `${id}-region-${code}`;
    select.disabled = busy;
    const label = el("label", "lr-languages__region-label", REGION_TEXT.label);
    label.htmlFor = select.id;
    const choice = (value: string, text: string) => {
      const option = el("option", "", text);
      option.value = value;
      option.selected = value === (regions[code] ?? "");
      return option;
    };
    select.append(choice("", REGION_TEXT.none), ...list.map(region => choice(region.code, REGION_TEXT.option(region.name, code, region.code))));
    select.addEventListener("change", () => {
      const { [code]: _, ...rest } = regions;
      void changeRegions(select.value ? { ...rest, [code]: select.value } : rest);
    });
    return [label, select] as const;
  };
  const renderList = () => {
    list.replaceChildren();
    const shown = open && matches.length > 0;
    list.hidden = !shown;
    input.setAttribute("aria-expanded", String(shown));
    if (!shown) { input.removeAttribute("aria-activedescendant"); return; }
    matches.forEach((language, index) => {
      const option = el("li", "lr-languages__option");
      option.id = `${id}-option-${language.code}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(index === active));
      option.append(el("span", "lr-languages__name", language.name), el("span", "lr-languages__code", language.code), supportMark(language.code));
      // mousedown, not click: the input keeps focus, so the list stays open for the next pick.
      option.addEventListener("mousedown", event => { event.preventDefault(); void add(language.code); });
      list.append(option);
    });
    const current = matches[active];
    if (current) {
      input.setAttribute("aria-activedescendant", `${id}-option-${current.code}`);
      list.children[active]?.scrollIntoView?.({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const refresh = (show: boolean) => {
    open = show;
    matches = show ? searchLanguages(input.value, picked) : [];
    active = matches.length && input.value.trim() ? 0 : -1;
    renderList();
  };
  const change = async (next: string[]) => {
    if (busy) return;
    busy = true;
    input.disabled = true;
    renderChips();
    try { await options.save(next); picked = next; error.textContent = ""; }
    catch (cause) { if (!signal.aborted) error.textContent = cause instanceof Error && cause.message ? cause.message : "Couldn't save. Try again."; }
    finally {
      busy = false;
      input.disabled = false;
      if (!signal.aborted) { renderChips(); input.focus(); }
    }
  };
  const changeRegions = async (next: Record<string, string>) => {
    if (busy || !options.saveRegions) return;
    busy = true;
    renderChips();
    try { await options.saveRegions(next); regions = next; error.textContent = ""; }
    catch (cause) { if (!signal.aborted) error.textContent = cause instanceof Error && cause.message ? cause.message : "Couldn't save. Try again."; }
    finally {
      busy = false;
      if (!signal.aborted) renderChips();
    }
  };
  const add = async (code: string) => {
    if (picked.includes(code)) return;
    input.value = "";
    refresh(false);
    await change([...picked, code]);
  };

  input.addEventListener("input", () => refresh(input.value.trim() !== ""), { signal });
  input.addEventListener("blur", () => refresh(false), { signal });
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { refresh(true); if (event.key === "ArrowUp") { active = matches.length - 1; renderList(); } return; }
      if (!matches.length) return;
      active = event.key === "ArrowDown" ? (active + 1) % matches.length : (active <= 0 ? matches.length : active) - 1;
      renderList();
    } else if (event.key === "Enter") {
      const choice = matches[active];
      if (open && choice) { event.preventDefault(); void add(choice.code); }
    } else if (event.key === "Escape") {
      if (open) { event.preventDefault(); refresh(false); }
    } else if (event.key === "Backspace" && input.value === "" && picked.length) {
      event.preventDefault();
      void change(picked.slice(0, -1));
    }
  }, { signal });

  // The voice mark follows the speech settings; when they can't be read, nothing is shown.
  const adopt = (value: unknown) => {
    if (signal.aborted) return;
    speech = value && typeof value === "object" ? value as SpeechReadiness : undefined;
    renderChips();
  };
  let notified = false;
  const unsubscribe = ctx.onNotification(event => {
    if (event.topic === "status-changed") { notified = true; adopt(event.data); }
  });
  signal.addEventListener("abort", () => { unsubscribe(); root.remove(); }, { once: true });
  // A notification wins over the initial snapshot, even if the request eventually fails.
  const initial = (value: unknown) => { if (!notified) adopt(value); };
  void ctx.call<SpeechReadiness>("get-status").then(initial, () => initial(undefined));
  renderChips();

  return {
    update(next, nextRegions) {
      if (signal.aborted || busy) return;
      picked = [...next];
      if (nextRegions) regions = { ...nextRegions };
      renderChips();
      if (open) refresh(true);
    },
  };
}
