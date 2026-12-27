/** The pronunciation controls. In the panel, the button's states: get, update with the old rows still shown,
 * loading, failed with "Try again", and no model pinned. Above the grid, the many-words
 * button: the words on screen that need one, a confirm with the count, batches of up to 50 of one language run one
 * after another with progress, and a Stop that skips the batches not yet started; a running call cannot be cancelled.
 * When the page goes away, the run starts no further batch. */
import type { GetPronunciationsOutput } from "../backend.ts";
import { pronunciationTable, type WordDetail } from "./word-panel.ts";
import { needsPronunciation, type WordSummary } from "./words-model.ts";
import { el, plainButton, shortDate } from "./words-nodes.ts";
import {
  MANY, PRONUNCIATION, couldNot, fetchedOn, manyButton, manyConfirm, manyDone, manyFailed, manyNeed, manyProgress, manyRetry, manyStopped, manyWhere, staleNote,
} from "./words-text.ts";

type Call = <T>(method: string, input?: unknown) => Promise<T>;
/** The most words one call takes; equal to the handler's limit (a test keeps them equal; the page must not import
 * the backend). */
export const PRONUNCIATION_BATCH = 50;

/** One call's words: one language, at most `size`. Languages in the order their words come. */
export function planBatches(words: readonly WordSummary[], size: number = PRONUNCIATION_BATCH): { language: string; words: WordSummary[] }[] {
  const byLanguage = new Map<string, WordSummary[]>();
  for (const word of words) byLanguage.set(word.language, [...(byLanguage.get(word.language) ?? []), word]);
  const batches: { language: string; words: WordSummary[] }[] = [];
  for (const [language, list] of byLanguage) for (let i = 0; i < list.length; i += size) batches.push({ language, words: list.slice(i, i + size) });
  return batches;
}

/** Why a call saved nothing for a word, in the page's words. */
function failureText(output: GetPronunciationsOutput | null, thrown?: unknown): string {
  if (thrown !== undefined) return couldNot(thrown instanceof Error ? thrown.message : String(thrown));
  if (output?.error === "call_failed") return PRONUNCIATION.callFailed;
  if (output?.error === "malformed") return PRONUNCIATION.malformed;
  if (output?.error) return couldNot(output.message ?? output.error);
  return PRONUNCIATION.wordFailed;
}

const button = (document: Document, text: string, onClick: () => void, primary = false) =>
  plainButton(document, primary ? "lr-words-button lr-words-button--primary" : "lr-words-button", text, onClick);

/** `signal` is the page's mount: once it aborts, no further call starts (the one in flight cannot be cancelled). */
export function createPronunciations(deps: { call: Call; changed(): void; signal: AbortSignal; /** Whether Play speaks the language. */ canPlay(language: string): boolean }) {
  /** Per word, while a click runs or after it failed: kept outside the panel so a redraw keeps it. */
  const states = new Map<number, { phase: "loading" } | { phase: "failed"; message: string } | { phase: "no_model" }>();

  async function fetchOne(id: number, redraw: () => void, reload: () => void): Promise<void> {
    if (states.get(id)?.phase === "loading") return;
    states.set(id, { phase: "loading" });
    redraw();
    try {
      const output = await deps.call<GetPronunciationsOutput>("get-pronunciations", { itemIds: [id] });
      const result = output.results.find(r => r.itemId === id);
      if (output.error === "no_model") states.set(id, { phase: "no_model" });
      else if (output.error === null && result?.ok) states.delete(id);
      else states.set(id, { phase: "failed", message: output.error === null && result && !result.ok ? PRONUNCIATION.wordFailed : failureText(output) });
    } catch (error) {
      states.set(id, { phase: "failed", message: failureText(null, error) });
    }
    redraw();
    // Not remembered: a model may be pinned later, and each read of the word says whether one is.
    if (states.get(id)?.phase === "no_model") states.delete(id);
    reload();
  }

  /** The panel's Pronunciation section for one word. */
  function section(node: HTMLElement, word: WordSummary, detail: WordDetail, reload: () => void): void {
    const document = node.ownerDocument;
    const box = el(document, "div", "lr-words-pbox");
    node.append(box);
    const draw = () => {
      const state = states.get(word.id);
      const rows = detail.pronunciations;
      const stale = detail.pronunciationsFetchedAt !== null && detail.pronunciationsStale;
      const noModel = !detail.extractorPinned || state?.phase === "no_model";
      const row = el(document, "div", "lr-words-pbox__row");
      const nodes: HTMLElement[] = [];
      box.dataset.state = state?.phase ?? (stale ? "stale" : "");
      const get = (text: string) => button(document, text, () => void fetchOne(word.id, draw, reload));
      // The old rows of an out-of-date word always come with the sentence that says so, whatever the button shows.
      if (stale) nodes.push(el(document, "p", "lr-words-pbox__message", staleNote(shortDate(detail.pronunciationsFetchedAt!))));
      if (state?.phase === "loading") {
        if (rows.length) nodes.push(pronunciationTable(document, word.language, rows, true));
        const spin = el(document, "span", "lr-words-spin");
        spin.setAttribute("aria-hidden", "true");
        row.append(spin, el(document, "span", "lr-words-pbox__message", PRONUNCIATION.loading));
        row.setAttribute("role", "status");
      } else if (noModel) {
        if (rows.length) nodes.push(pronunciationTable(document, word.language, rows, stale));
        row.append(el(document, "span", "lr-words-pbox__message", PRONUNCIATION.noModel));
      } else if (state?.phase === "failed") {
        if (rows.length) nodes.push(pronunciationTable(document, word.language, rows, stale));
        const message = el(document, "span", "lr-words-pbox__message lr-words-pbox__message--error", `${state.message} ${rows.length ? PRONUNCIATION.nothingSavedKept : PRONUNCIATION.nothingSaved}`);
        message.setAttribute("role", "alert");
        row.append(message, get(PRONUNCIATION.retry));
      } else if (detail.pronunciationsFetchedAt === null) {
        row.append(get(PRONUNCIATION.get), el(document, "span", "lr-words-small", PRONUNCIATION.getNote));
      } else if (stale) {
        nodes.push(pronunciationTable(document, word.language, rows, true));
        row.append(get(PRONUNCIATION.update), el(document, "span", "lr-words-small", PRONUNCIATION.updateNote));
      } else {
        nodes.push(pronunciationTable(document, word.language, rows, false));
        row.append(el(document, "span", "lr-words-small", fetchedOn(shortDate(detail.pronunciationsFetchedAt))),
          plainButton(document, "lr-words-more", PRONUNCIATION.again, () => void fetchOne(word.id, draw, reload)));
      }
      nodes.push(row);
      // One Play per word; the speech engine picks which pronunciation it says.
      if (rows.length > 1 && deps.canPlay(word.language)) nodes.push(el(document, "p", "lr-words-small lr-words-pbox__note", PRONUNCIATION.multiple));
      box.replaceChildren(...nodes);
    };
    draw();
  }

  type Run = {
    phase: "confirm" | "running" | "stopping" | "stopped" | "done" | "no_model";
    batches: { language: string; words: WordSummary[] }[]; current: number; total: number; done: number; saved: number; failed: WordSummary[];
    /** Of the failed words, those no longer in the repository: no retry for them. */
    gone: Set<number>;
  };
  let run: Run | null = null;

  /** The bar above the grid. `shown` are the words on screen; `names` gives language names. */
  let last: { slot: HTMLElement; shown: readonly WordSummary[]; names: (code: string) => string } | null = null;
  const redraw = () => { if (last) bar(last.slot, last.shown, last.names); };
  function bar(slot: HTMLElement, shown: readonly WordSummary[], names: (code: string) => string): void {
    last = { slot, shown, names };
    const document = slot.ownerDocument;
    const need = shown.filter(needsPronunciation);
    if (!run && !need.length) { slot.replaceChildren(); return; }
    const box = el(document, "div", "lr-words-many");
    const text = el(document, "span", "lr-words-many__text");
    const actions = el(document, "span", "lr-words-many__actions");
    box.append(text, actions);
    const confirm = (words: readonly WordSummary[]) => {
      const batches = planBatches(words);
      run = { phase: "confirm", batches, current: 0, total: words.length, done: 0, saved: 0, failed: [], gone: new Set() };
      redraw();
    };
    const failLine = () => (run!.failed.length ? ` ${manyFailed(run!.failed.length)}` : "");
    const retry = () => {
      const again = run!.failed.filter(w => !run!.gone.has(w.id));
      if (again.length) actions.append(button(document, manyRetry(again.length), () => confirm(again)));
    };
    const ok = button(document, MANY.ok, () => { run = null; redraw(); });
    if (!run) {
      text.textContent = manyNeed(need.length);
      actions.append(button(document, manyButton(need.length), () => confirm(need)));
    } else if (run.phase === "confirm") {
      const languages = [...new Set(run.batches.map(b => names(b.language)))];
      text.textContent = manyConfirm(run.total, run.batches.length, languages, PRONUNCIATION_BATCH);
      actions.append(button(document, MANY.go, () => void start(), true), button(document, MANY.cancel, () => { run = null; redraw(); }));
    } else if (run.phase === "running" || run.phase === "stopping") {
      const batch = run.batches[run.current]!;
      const ofLanguage = run.batches.filter(b => b.language === batch.language);
      const spin = el(document, "span", "lr-words-spin");
      spin.setAttribute("aria-hidden", "true");
      text.append(spin, manyProgress(run.done, run.total), " ", el(document, "span", "lr-words-small", manyWhere(names(batch.language), ofLanguage.indexOf(batch) + 1, ofLanguage.length)), failLine());
      if (run.phase === "stopping") actions.append(el(document, "span", "lr-words-small", MANY.stopping));
      else actions.append(button(document, MANY.stop, () => { if (run?.phase === "running") { run.phase = "stopping"; redraw(); } }));
    } else if (run.phase === "no_model") {
      box.dataset.state = "failed";
      text.textContent = PRONUNCIATION.noModel;
      actions.append(ok);
    } else {
      box.dataset.state = run.failed.length ? "failed" : "done";
      text.textContent = run.phase === "stopped" ? `${manyStopped(run.saved, run.total)}${failLine()} ${MANY.skipped}` : `${manyDone(run.saved, run.total)}${failLine()}`;
      retry();
      actions.append(ok);
    }
    if (run && run.phase !== "confirm") {
      const progress = el(document, "span", "lr-words-many__progress");
      progress.setAttribute("role", "progressbar");
      progress.setAttribute("aria-valuemin", "0");
      progress.setAttribute("aria-valuemax", String(run.total));
      progress.setAttribute("aria-valuenow", String(run.done));
      const fill = el(document, "i");
      fill.style.width = `${run.total ? Math.round((run.done / run.total) * 100) : 0}%`;
      progress.append(fill);
      box.append(progress);
    }
    box.setAttribute("aria-live", "polite");
    slot.replaceChildren(box);
  }

  /** Runs the confirmed batches one after another. Stop is seen between batches only. */
  async function start(): Promise<void> {
    const mine = run;
    if (!mine || mine.phase !== "confirm") return;
    mine.phase = "running";
    redraw();
    while (mine.current < mine.batches.length) {
      const batch = mine.batches[mine.current]!;
      const ids = batch.words.map(w => w.id);
      let output: GetPronunciationsOutput | null = null;
      try { output = await deps.call<GetPronunciationsOutput>("get-pronunciations", { itemIds: ids }); } catch { output = null; }
      if (run !== mine || deps.signal.aborted) return;
      if (output?.error === "no_model") { mine.phase = "no_model"; redraw(); deps.changed(); return; }
      const good = new Set(output && output.error === null ? output.results.filter(r => r.ok).map(r => r.itemId) : []);
      for (const r of output?.results ?? []) if (!r.ok && r.gone) mine.gone.add(r.itemId);
      mine.saved += good.size;
      mine.failed.push(...batch.words.filter(w => !good.has(w.id)));
      mine.done += batch.words.length;
      mine.current++;
      if (mine.current >= mine.batches.length) break;
      if ((mine.phase as Run["phase"]) === "stopping") { mine.phase = "stopped"; break; }
      redraw();
    }
    if ((mine.phase as Run["phase"]) !== "stopped") mine.phase = "done";
    redraw();
    deps.changed();
  }

  return { section, bar, busy: () => run !== null && (run.phase === "running" || run.phase === "stopping") };
}
