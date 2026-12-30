/** What the hinge reading, dictogloss and story relay cards share to show a result: its badge, the lines under it
 * and the rule for when a card that waits for the background check asks the backend again. */
import { element } from "../../speech/dom.ts";
import { mountBadge, type Ui } from "../../speech/views.ts";
import type { WordOutcome } from "../results/practice-results.ts";

/** Each result, and each state of an answer that has none, as the app's quiz badge shows an outcome. */
export const RESULT_BADGES: Record<WordOutcome, { text: string; color?: string }> = {
  right: { text: "Correct", color: "var(--lh-success)" },
  helped: { text: "Correct with help", color: "var(--lh-warning)" },
  miss: { text: "Incorrect", color: "var(--lh-error)" },
  saidAnotherWay: { text: "Said another way" },
  didntKnow: { text: "Didn't know" },
  checking: { text: "Checking…" },
  not_checked: { text: "Not checked" },
};

/** The lines under a result. */
export const RESULT_LINES = {
  comesBack: (word: string) => `${word} comes back later.`,
  /** The word, its pronunciation and its meaning; a part that is missing is left out with its separator. */
  wordLine: (word: string, pronunciation: string | undefined, meaning: string | undefined) =>
    [word, pronunciation, meaning].map(part => part?.trim() ?? "").filter(Boolean).join(" · "),
} as const;

/** One result badge, in a card's top row or on a word's row. `show` replaces it; null shows none. */
export function mountResultBadge(container: HTMLElement, ui: Ui, signal: AbortSignal): { show(result: WordOutcome | null): void; dispose(): void } {
  let current: WordOutcome | null = null;
  let release = () => {};
  const show = (result: WordOutcome | null) => {
    if (result === current) return;
    release();
    release = () => {};
    current = result;
    if (result) release = mountBadge(container, ui, RESULT_BADGES[result].text, RESULT_BADGES[result].color, signal);
  };
  return { show, dispose: () => show(null) };
}

/** The line under a result that owes a retest. */
export function comesBackLater(container: HTMLElement, word: string): HTMLElement {
  const node = element(container.ownerDocument, "p", "lh-result-later", RESULT_LINES.comesBack(word));
  container.append(node);
  return node;
}

/** The host's live events a card can listen to (each returns its removal). A host may offer only some. */
export type ResultEvents = {
  onNotification(listener: (event: { topic: string; data?: unknown }) => void): () => void;
  onAppEvent(listener: (event: { type: string; chatId?: string }) => void): () => void;
  onResync(listener: () => void): () => void;
};

/** A card that waits for the background check looks again on the plugin's "changed" notice (sent
 * after each saved batch), when a turn of its own chat settles, and after a reconnect. No timer. The card looks once
 * by itself when it mounts. Nothing is called after `signal` aborts, and every listener is released then. */
export function watchResults(input: Partial<ResultEvents> & { chatId: string; signal: AbortSignal }, look: () => void): () => void {
  if (input.signal.aborted) return () => {};
  const live = () => { if (!input.signal.aborted) look(); };
  const offs = [
    input.onNotification?.(event => { if (event.topic === "changed") live(); }),
    input.onAppEvent?.(event => { if (event.type === "turn-settled" && event.chatId === input.chatId) live(); }),
    input.onResync?.(live),
  ].filter((off): off is () => void => typeof off === "function");
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    input.signal.removeEventListener("abort", release);
    for (const off of offs) off();
  };
  input.signal.addEventListener("abort", release, { once: true });
  return release;
}

/** Whether two saved values are the same, so a submitted card finds its own answer among a problem's
 * answers by its submission. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every(key => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
