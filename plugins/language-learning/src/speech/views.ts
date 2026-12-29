import type { PluginAnsweredOption, PluginConfidenceValue, PluginFrontendContext, PluginQuestionGradingOutcome, PluginUi } from "learnharness-plugin-api";
import type { MountContext } from "./question-props.ts";
import type { PlayerEnvironment } from "./audio-control.ts";
import { mountGatedAudio, type WhenOpen } from "./practice-audio.ts";
import { element } from "./dom.ts";
import { mountAnswerSection, mountLearnerText, mountSkippedAnswer, mountWhySection, type DisclosureUi, type LearnerAnswerUi } from "./answered-presentation.ts";
import { choiceEntries } from "./editor.ts";
import { optionKey, readGrading, type ListeningAnswer, type ListeningOption, type ListeningPayload } from "./contract.ts";
import type { PlaybackStore } from "./playback-state.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import { inLanguage, rightToLeftRow } from "../repository/page/words-nodes.ts";

export type Ui = Pick<PluginFrontendContext["ui"], "mountMarkdown" | "mountBadge" | "mountConfidenceReadout">;
export type AnsweredOptionUi = Pick<PluginUi, "mountAnsweredOptions">;
export type ChoiceCardUi = Ui & AnsweredOptionUi;
/** What the host hands `mountAnswered`. */
export type AnsweredContext<Q, A> = MountContext<Q> & {
  readonly answer: A; readonly grading?: PluginQuestionGradingOutcome;
  readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement;
};
type Load = (text: string, language: string, options?: LoadOptions) => Promise<LoadedAudio>;

/** Run each cleanup even if an earlier one throws. */
export function combine(cleanups: (() => void)[]): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    let failure: unknown;
    for (const cleanup of cleanups.splice(0).reverse()) { try { cleanup(); } catch (error) { failure ??= error; } }
    if (failure) throw failure;
  };
}

export function markdown(container: HTMLElement, ui: Pick<Ui, "mountMarkdown">, className: string, text: string, signal: AbortSignal): () => void {
  const root = element(container.ownerDocument, "div", className);
  container.append(root);
  const handle = ui.mountMarkdown(root, { text }, { signal });
  return () => { try { handle.dispose(); } finally { root.remove(); } };
}

/** The answered card's note when the learner continued without the audio. */
export function audioUnavailableNote(document: Document): HTMLElement {
  return element(document, "p", "lh-listening-note", "Audio was unavailable, so the learner continued another way. Listening was not assessed.");
}

/** What the listening cards play with. `environment` is the page's audio by default; tests give fakes. */
export type CardDeps = { ui: ChoiceCardUi; load: Load; loadCached?(text: string, language: string): Promise<LoadedAudio | undefined>; store: PlaybackStore; environment?: PlayerEnvironment; whenOpen?: WhenOpen };

/** Pending question: gated audio below the authored question. The player asks for the clip once the card is open,
 * once per question (a remount reuses it). */
export function mountQuestion(container: HTMLElement, props: MountContext<ListeningPayload>, deps: CardDeps): () => void {
  if (props.signal.aborted) return () => {};
  const { questionId, signal } = props;
  const { text, language } = props.input.payload.audio;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    cleanups.push(markdown(container, deps.ui, "lh-listening-prompt", props.input.question, signal));
    cleanups.push(mountGatedAudio(container, {
      load: options => deps.load(text, language, options), subject: "listening", id: questionId, chatId: props.chatId, store: deps.store,
      ...(deps.environment ? { environment: deps.environment } : {}), ...(deps.whenOpen ? { whenOpen: deps.whenOpen } : {}),
    }, "pending", signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

export function mountBadge(header: HTMLElement, ui: Ui, text: string, color: string | undefined, signal: AbortSignal): () => void {
  const slot = element(header.ownerDocument, "span", "lh-listening-badge");
  header.append(slot);
  const handle = ui.mountBadge(slot, { text, ...(color ? { color } : {}) }, { signal });
  return () => { try { handle.dispose(); } finally { slot.remove(); } };
}

/** The app's answered Confidence record under a picked answer. */
export function mountConfidenceRecord(container: HTMLElement, ui: Pick<Ui, "mountConfidenceReadout">, value: PluginConfidenceValue, label: string, signal: AbortSignal): () => void {
  const slot = element(container.ownerDocument, "div", "lh-listening-confidence-readout");
  container.append(slot);
  const handle = ui.mountConfidenceReadout(slot, { label, value }, { signal });
  return () => { try { handle.dispose(); } finally { slot.remove(); } };
}

export function mountOptionRecord(slot: HTMLElement, ui: AnsweredOptionUi, label: string, options: readonly PluginAnsweredOption[], signal: AbortSignal): () => void {
  const list = ui.mountAnsweredOptions(slot, { label, options }, { signal });
  return () => { try { list.dispose(); } finally { slot.remove(); } };
}

/** Listening and dialogue show the same shuffled rows as when open, with the pick and committed correct option. */
export function mountListeningOptions(container: HTMLElement, ui: AnsweredOptionUi, label: string, options: readonly ListeningOption[], correctAnswer: string, choice: string | undefined, seed: string, language: string, signal: AbortSignal, result: unknown): () => void {
  const document = container.ownerDocument;
  const slot = rightToLeftRow(document.createElement("div"), options.map(option => option.label).join(" "));
  container.append(slot);
  const rows = choiceEntries(document, options, seed, optionKey, { result }, language).map(({ row, value }) => ({
    ...row, correct: value === correctAnswer.trim(), selected: value === choice,
  }));
  return mountOptionRecord(slot, ui, label, rows, signal);
}

/** Answered card: the question and player keep their places; the transcript follows the answer. */
export function mountAnswered(container: HTMLElement, props: AnsweredContext<ListeningPayload, ListeningAnswer>, deps: CardDeps & { ui: DisclosureUi & LearnerAnswerUi }): () => void {
  if (props.signal.aborted) return () => {};
  deps.store.forgetClip(props.questionId);
  const document = container.ownerDocument;
  const { payload } = props.input;
  const { answer, signal } = props;
  const footer = props.footerContainer ?? container;
  const grading = props.grading && "result" in props.grading ? readGrading(props.grading.result) : {};
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const header = props.headerContainer ?? container;
    if (answer.status === "audio_unavailable") cleanups.push(mountBadge(header, deps.ui, "audio unavailable", undefined, signal));
    else if (grading.correct !== undefined) cleanups.push(mountBadge(header, deps.ui, grading.correct ? "correct" : "incorrect", grading.correct ? "var(--lh-success)" : "var(--lh-error)", signal));

    cleanups.push(markdown(container, deps.ui, "lh-listening-prompt", props.input.question, signal));
    cleanups.push(mountGatedAudio(container, {
      load: options => deps.load(payload.audio.text, payload.audio.language, options), subject: "listening", id: props.questionId, chatId: props.chatId, store: deps.store,
      ...(deps.loadCached ? { loadCached: () => deps.loadCached!(payload.audio.text, payload.audio.language) } : {}),
      ...(deps.environment ? { environment: deps.environment } : {}),
    }, "replay", signal));
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());

    const choice = payload.format === "choice" && "choice" in answer;
    const typed = "text" in answer || "dontKnow" in answer;
    if (answer.status === "audio_unavailable") body.append(audioUnavailableNote(document));
    else if (choice) cleanups.push(mountListeningOptions(body, deps.ui, "Answer options", payload.options ?? [], payload.correctAnswer, answer.choice, props.questionId, payload.audio.language, signal, grading));
    else if (typed) cleanups.push("dontKnow" in answer ? mountSkippedAnswer(body) : mountLearnerText(body, deps.ui, answer.text, signal, payload.audio.language));

    const transcript = element(document, "div", "lh-listening-transcript");
    transcript.append(element(document, "div", "lh-listening-transcript__label", "Transcript"));
    const transcriptText = element(document, "p", "lh-listening-transcript__text lh-prose", payload.audio.text);
    inLanguage(transcriptText, payload.audio.language);
    transcript.append(transcriptText);
    body.append(transcript);
    if (choice) {
      cleanups.push(mountConfidenceRecord(body, deps.ui, answer.confidence, "Confidence", signal));
      cleanups.push(mountWhySection(footer, deps.ui, payload.explanation, signal));
    } else if (typed) cleanups.push(mountAnswerSection(footer, deps.ui, "Answer", [{ markdown: payload.correctAnswer, dir: "auto" }], signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
