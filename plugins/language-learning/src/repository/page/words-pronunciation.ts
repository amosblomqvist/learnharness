/** The word panel's manual pronunciation request; the old rows stay visible throughout a refresh. */
import type { GetPronunciationsOutput } from "../backend.ts";
import { pronunciationTable, type WordDetail } from "./word-panel.ts";
import type { WordSummary } from "./words-model.ts";
import { el, plainButton } from "./words-nodes.ts";
import { PRONUNCIATION, STALE_MARK, couldNot } from "./words-text.ts";

type Call = <T>(method: string, input?: unknown) => Promise<T>;

/** Why a call saved nothing for a word, in the page's words. */
function failureText(output: GetPronunciationsOutput): string {
  if (output.error === "call_failed") return PRONUNCIATION.callFailed;
  if (output.error === "malformed") return PRONUNCIATION.malformed;
  if (output.error) return couldNot(output.message ?? output.error);
  return PRONUNCIATION.wordFailed;
}

export function createPronunciations(deps: { call: Call; signal: AbortSignal; /** Whether Play speaks the language. */ canPlay(language: string): boolean }) {
  /** Per word, while a click runs or after it failed: kept outside the panel so a redraw keeps it. */
  const states = new Map<number, { phase: "loading" } | { phase: "failed"; message: string; regenerate: boolean } | { phase: "no_model" }>();

  async function fetchOne(id: number, regenerate: boolean, redraw: () => void, reload: () => void): Promise<void> {
    if (deps.signal.aborted || states.get(id)?.phase === "loading") return;
    states.set(id, { phase: "loading" });
    redraw();
    try {
      const request: { itemIds: number[]; regenerate?: true } = { itemIds: [id] };
      if (regenerate) request.regenerate = true;
      const output = await deps.call<GetPronunciationsOutput>("get-pronunciations", request);
      if (output.error === "no_model") states.set(id, { phase: "no_model" });
      else if (output.error === null && output.results.some(r => r.itemId === id && r.ok)) states.delete(id);
      else states.set(id, { phase: "failed", message: failureText(output), regenerate });
    } catch (error) {
      states.set(id, { phase: "failed", message: couldNot(error instanceof Error ? error.message : String(error)), regenerate });
    }
    if (deps.signal.aborted) return;
    redraw();
    // Not remembered: a model may be pinned later, and each read of the word says whether one is.
    if (states.get(id)?.phase === "no_model") states.delete(id);
    reload();
  }

  return function mountPronunciation(node: HTMLElement, word: WordSummary, detail: WordDetail, reload: () => void): void {
    const document = node.ownerDocument;
    const rows = detail.pronunciations;
    const stale = detail.pronunciationsFetchedAt !== null && detail.pronunciationsStale;
    const draw = () => {
      const state = states.get(word.id);
      const noModel = !detail.extractorPinned || state?.phase === "no_model";
      const row = el(document, "div", "lr-words-pbox__row");
      const nodes: HTMLElement[] = [];
      const get = (text: string, { regenerate = false, className = "lr-words-button" } = {}) =>
        plainButton(document, className, text, () => void fetchOne(word.id, regenerate, draw, reload));
      // Keep stale rows and identify them even if a refresh fails.
      if (stale) nodes.push(el(document, "p", "lr-words-pbox__message", STALE_MARK));
      if (rows.length) nodes.push(pronunciationTable(document, word.language, rows, stale || state?.phase === "loading"));
      if (state?.phase === "loading") {
        const spin = el(document, "span", "lr-words-spin");
        spin.setAttribute("aria-hidden", "true");
        row.append(spin, el(document, "span", "lr-words-pbox__message", PRONUNCIATION.loading));
        row.setAttribute("role", "status");
      } else if (noModel) {
        row.append(el(document, "span", "lr-words-pbox__message", PRONUNCIATION.noModel));
      } else if (state?.phase === "failed") {
        const message = el(document, "span", "lr-words-pbox__message lr-words-pbox__message--error", `${state.message} ${rows.length ? PRONUNCIATION.nothingSavedKept : PRONUNCIATION.nothingSaved}`);
        message.setAttribute("role", "alert");
        row.append(message, get(PRONUNCIATION.retry, { regenerate: state.regenerate }));
      } else if (!rows.length) {
        row.append(get(PRONUNCIATION.get));
      } else if (stale) {
        row.append(get(PRONUNCIATION.update));
      } else {
        row.append(get(PRONUNCIATION.again, { regenerate: true, className: "lr-words-regenerate" }));
      }
      nodes.push(row);
      // One Play per word; the speech engine picks which pronunciation it says.
      if (rows.length > 1 && deps.canPlay(word.language)) nodes.push(el(document, "p", "lr-words-small lr-words-pbox__note", PRONUNCIATION.multiple));
      node.replaceChildren(...nodes);
    };
    draw();
  };
}
