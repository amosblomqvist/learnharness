/** The lesson summary card, layout A: the title, then three stacked sections, "New words" (form, reading,
 * meaning; the first 8, then "Show all N"), "Patterns" (each with its example) and "You can now". No per-word marks.
 * A small Play and Slower on each word's row and each pattern's example line, only while speech can speak the chat's
 * language. */
import type { PluginToolRenderProps } from "learnharness-plugin-api";
import { mountAudioControl, type PlayerEnvironment } from "../../speech/audio-control.ts";
import { element } from "../../speech/dom.ts";
import type { PlaybackStore } from "../../speech/playback-state.ts";
import type { LoadedAudio, LoadOptions } from "../../speech/player.ts";
import { combine } from "../../speech/views.ts";
import { inLanguage } from "../page/words-nodes.ts";
import { SUMMARY_LABEL, type SummaryDetails, type SummaryInput, type SummaryPattern, type SummaryWord } from "../questions/lesson-summary.ts";

/** The words shown before "Show all N". */
const WORDS_SHOWN = 8;

interface SummaryDeps {
  load(text: string, language: string, options?: LoadOptions): Promise<LoadedAudio>;
  store: PlaybackStore;
  /** Whether speech is ready for this language now (the plugin's readiness check). */
  speaks(language: string): Promise<boolean>;
  /** The page's audio by default; tests give fakes. */
  environment?: PlayerEnvironment;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && /\S/.test(v)) : []);
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)) : []);
const optional = (value: unknown) => (typeof value === "string" && /\S/.test(value) ? value : undefined);

/** The card's content from a call's input, tolerating bad shapes from edited records. */
export function summaryContent(input: unknown): Pick<SummaryInput, "words" | "patterns" | "outcomes"> {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const words = records(value.words).flatMap((w): SummaryWord[] => {
    const form = optional(w.form), meaning = optional(w.meaning), reading = optional(w.reading);
    return form && meaning ? [{ form, meaning, ...(reading ? { reading } : {}) }] : [];
  });
  const patterns = records(value.patterns).flatMap((p): SummaryPattern[] => {
    const pattern = optional(p.pattern), example = optional(p.example), meaning = optional(p.meaning), reading = optional(p.reading);
    return pattern && example && meaning ? [{ pattern, example, meaning, ...(reading ? { reading } : {}) }] : [];
  });
  return { words, patterns, outcomes: strings(value.outcomes) };
}

/** The words shown, and the "Show all N" line while some are hidden. */
export function shownWords<T>(words: readonly T[], expanded: boolean): { shown: T[]; more: string | null } {
  if (expanded || words.length <= WORDS_SHOWN) return { shown: [...words], more: null };
  return { shown: words.slice(0, WORDS_SHOWN), more: `Show all ${words.length}` };
}

/** The language a shown card's result names, or null. */
export function summaryLanguage(output: unknown): string | null {
  const language = (output as Partial<SummaryDetails> | null | undefined)?.language;
  return typeof language === "string" && language ? language : null;
}

export function mountSummary(container: HTMLElement, tool: PluginToolRenderProps, deps: SummaryDeps): () => void {
  // Only a shown card is drawn; a call still streaming or a refused one draws nothing.
  if (tool.signal.aborted || tool.state !== "output-available" || tool.result?.isError) return () => {};
  const document = container.ownerDocument;
  const { words, patterns, outcomes } = summaryContent(tool.input);
  const language = summaryLanguage(tool.output ?? tool.result?.details);
  const cleanups: (() => void)[] = [];
  let disposed = false;
  const release = combine(cleanups);
  const dispose = () => { disposed = true; release(); };
  const plays: { slot: HTMLElement; text: string }[] = [];
  const playSlot = (parent: HTMLElement, text: string) => {
    const slot = element(document, "div", "lh-summary__play");
    parent.append(slot);
    plays.push({ slot, text });
  };
  const card = element(document, "div", "lh-summary");
  container.append(card);
  cleanups.push(() => card.remove());
  card.append(element(document, "div", "lh-summary__title", SUMMARY_LABEL));
  const section = (label: string) => {
    const root = element(document, "div", "lh-summary__section");
    root.append(element(document, "div", "lh-summary__label", label));
    card.append(root);
    return root;
  };

  if (words.length) {
    const root = section("New words");
    const list = element(document, "div", "lh-summary__words");
    root.append(list);
    const row = (word: SummaryWord) => {
      const item = element(document, "div", "lh-summary__word");
      const form = element(document, "span", "lh-summary__form", word.form);
      if (language) inLanguage(form, language);
      item.append(form, element(document, "span", "lh-summary__reading", word.reading ?? ""), element(document, "span", "lh-summary__meaning", word.meaning));
      playSlot(item, word.form);
      list.append(item);
    };
    const { shown, more } = shownWords(words, false);
    shown.forEach(row);
    if (more) {
      const button = element(document, "button", "lh-summary__more", more);
      button.type = "button";
      const expand = () => { button.remove(); words.slice(WORDS_SHOWN).forEach(row); void mountPlays(); };
      button.addEventListener("click", expand, { once: true });
      root.append(button);
      cleanups.push(() => button.removeEventListener("click", expand));
    }
  }
  if (patterns.length) {
    const root = section("Patterns");
    for (const pattern of patterns) {
      const item = element(document, "div", "lh-summary__pattern");
      item.append(element(document, "div", "lh-summary__pattern-head", pattern.pattern));
      const example = element(document, "div", "lh-summary__example");
      const text = element(document, "div", "lh-summary__example-text");
      const sentence = element(document, "div", "lh-summary__form", pattern.example);
      if (language) inLanguage(sentence, language);
      text.append(sentence);
      if (pattern.reading) text.append(element(document, "div", "lh-summary__reading", pattern.reading));
      text.append(element(document, "div", "lh-summary__meaning", pattern.meaning));
      example.append(text);
      playSlot(example, pattern.example);
      item.append(example);
      root.append(item);
    }
  }
  if (outcomes.length) {
    const list = element(document, "ul", "lh-summary__outcomes");
    for (const outcome of outcomes) list.append(element(document, "li", "", outcome));
    section("You can now").append(list);
  }

  // The buttons appear once speech is known to be ready for the language; slots stay empty otherwise.
  let ready: boolean | undefined;
  const mounted = new Set<HTMLElement>();
  const mountPlays = async () => {
    if (!language) return;
    ready ??= await deps.speaks(language).catch(() => false);
    if (!ready || disposed || tool.signal.aborted) return;
    for (const { slot, text } of plays) {
      if (mounted.has(slot) || !slot.isConnected) continue;
      mounted.add(slot);
      cleanups.push(mountAudioControl(slot, { load: options => deps.load(text, language, options), signal: tool.signal, slot: deps.store, mode: "replay", compact: true, ...(deps.environment ? { environment: deps.environment } : {}) }));
    }
  };
  void mountPlays();
  return dispose;
}
