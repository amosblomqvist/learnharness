import type { PluginConfidenceValue, PluginFrontendContext, PluginQuestionGradingOutcome } from "learnharness-plugin-api";
import type { MountContext } from "./question-props.ts";
import type { PlayerEnvironment } from "./audio-control.ts";
import { mountGatedAudio, type WhenOpen } from "./practice-audio.ts";
import { element } from "./dom.ts";
import { DONT_KNOW_LABEL } from "./dont-know.ts";
import { listeningOptionSeed, shuffleOptions } from "./editor.ts";
import { optionKey, readGrading, type ListeningAnswer, type ListeningOption, type ListeningPayload } from "./contract.ts";
import type { PlaybackStore } from "./playback-state.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import { answerText, inLanguage, ownDirection, rightToLeftRow } from "../repository/page/words-nodes.ts";

export type Ui = Pick<PluginFrontendContext["ui"], "mountMarkdown" | "mountBadge" | "mountConfidenceReadout">;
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

/** A committed answer after its English label ("The answer: ", "Also
 * accepted: "), as markdown: its own direction and no language, since it may be a meaning in another language, so a
 * right-to-left answer reads right to left while the label stays as it is. */
function committedAnswer(row: HTMLElement, ui: Ui, text: string, signal: AbortSignal): () => void {
  const cleanup = markdown(row, ui, "lh-listening-committed__text", text, signal);
  const node = row.lastElementChild;
  if (node) ownDirection(node as HTMLElement);
  return cleanup;
}

/** A committed answer under its label ("The answer: " unless given), appended to `container`. */
export function mountCommittedRow(container: HTMLElement, ui: Ui, text: string, signal: AbortSignal, label = "The answer: "): () => void {
  const document = container.ownerDocument;
  const committed = element(document, "div", "lh-listening-committed");
  committed.append(element(document, "span", "lh-listening-committed__label", label));
  container.append(committed);
  return committedAnswer(committed, ui, text, signal);
}

/** The answered card's note when the learner continued without the audio. */
export function audioUnavailableNote(document: Document): HTMLElement {
  return element(document, "p", "lh-listening-note", "Audio was unavailable, so the learner continued another way. Listening was not assessed.");
}

/** What the listening cards play with. `environment` is the page's audio by default; tests give fakes. */
export type CardDeps = { ui: Ui; load: Load; store: PlaybackStore; environment?: PlayerEnvironment; whenOpen?: WhenOpen };

/** Pending question: gated audio above the authored question. The player asks for the clip once the card is open,
 * once per question (a remount reuses it). */
export function mountQuestion(container: HTMLElement, props: MountContext<ListeningPayload>, deps: CardDeps): () => void {
  if (props.signal.aborted) return () => {};
  const { questionId, signal } = props;
  const { text, language } = props.input.payload.audio;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    cleanups.push(mountGatedAudio(container, {
      load: options => deps.load(text, language, options), subject: "listening", id: questionId, chatId: props.chatId, store: deps.store,
      ...(deps.environment ? { environment: deps.environment } : {}), ...(deps.whenOpen ? { whenOpen: deps.whenOpen } : {}),
    }, "pending", signal));
    cleanups.push(markdown(container, deps.ui, "lh-listening-prompt", props.input.question, signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

export function mountBadge(header: HTMLElement, ui: Ui, text: string, color: string | undefined, signal: AbortSignal): () => void {
  const slot = element(header.ownerDocument, "span", "lh-listening-badge");
  header.append(slot);
  const handle = ui.mountBadge(slot, { text, ...(color ? { color } : {}) }, { signal });
  return () => { try { handle.dispose(); } finally { slot.remove(); } };
}

export function mountWhy(container: HTMLElement, ui: Ui, explanation: string, signal: AbortSignal): () => void {
  const document = container.ownerDocument;
  const root = element(document, "div", "lh-listening-why");
  const toggle = element(document, "button", "lh-listening-why__toggle", "Why");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  root.append(toggle);
  container.append(root);
  let body: (() => void) | undefined;
  const onClick = () => {
    if (body) { body(); body = undefined; toggle.textContent = "Why"; toggle.setAttribute("aria-expanded", "false"); return; }
    toggle.textContent = "Hide why";
    toggle.setAttribute("aria-expanded", "true");
    body = markdown(root, ui, "lh-listening-why__body", `**Why:** ${explanation}`, signal);
  };
  toggle.addEventListener("click", onClick);
  return () => { toggle.removeEventListener("click", onClick); try { body?.(); } finally { root.remove(); } };
}

/** The app's answered Confidence record under a picked answer. */
export function mountConfidenceRecord(container: HTMLElement, ui: Ui, value: PluginConfidenceValue, label: string, signal: AbortSignal): () => void {
  const slot = element(container.ownerDocument, "div", "lh-listening-confidence");
  container.append(slot);
  const handle = ui.mountConfidenceReadout(slot, { label, value }, { signal });
  return () => { try { handle.dispose(); } finally { slot.remove(); } };
}

/** Answered multiple choice: every option with ✓ for the correct one and ✗ for a wrong pick, in the order the learner
 * saw them, rebuilt from `seed`. */
export function answeredOptions(document: Document, options: readonly ListeningOption[], correctAnswer: string, choice: string | undefined, seed: string, language?: string, tagPick = false): HTMLElement {
  const list = rightToLeftRow(element(document, "div", "lh-listening-options lh-listening-options--answered"), options.map(option => option.label).join(" "));
  const correctKey = correctAnswer.trim();
  for (const option of shuffleOptions(options, seed)) {
    const key = optionKey(option);
    const selected = key === choice, correct = key === correctKey;
    const row = element(document, "div", "lh-listening-option");
    row.dataset.selected = String(selected);
    row.dataset.correct = String(correct);
    const mark = element(document, "span", "lh-listening-option__mark", correct ? "✓" : selected ? "✗" : "");
    mark.setAttribute("aria-hidden", "true");
    // A label in the language's own script carries the language.
    const text = answerText(element(document, "span", "lh-listening-option__label lh-prose", option.label), option.label, language);
    if (selected || correct) text.setAttribute("aria-label", `${option.label} (${[selected ? "your answer" : "", correct ? "correct" : ""].filter(Boolean).join(", ")})`);
    row.append(mark, text);
    // The listening card names the pick in words too; the label above already says it to a screen reader.
    if (tagPick && selected) {
      const tag = element(document, "span", "lh-listening-option__tag", "your answer");
      tag.setAttribute("aria-hidden", "true");
      row.append(tag);
    }
    list.append(row);
  }
  return list;
}

/** Answered card: verdict, options or answers, then the transcript with replay. */
export function mountAnswered(container: HTMLElement, props: AnsweredContext<ListeningPayload, ListeningAnswer>, deps: CardDeps): () => void {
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
    const body = element(document, "div", "lh-listening-answered lh-listening-plain");
    container.append(body);
    cleanups.push(() => body.remove());

    if (answer.status === "audio_unavailable") {
      body.append(audioUnavailableNote(document));
    } else if (payload.format === "choice" && "choice" in answer) {
      body.append(answeredOptions(document, payload.options ?? [], payload.correctAnswer, answer.choice, listeningOptionSeed(props.questionId), payload.audio.language, true));
      cleanups.push(mountConfidenceRecord(body, deps.ui, answer.confidence, "Confidence", signal));
      if (payload.explanation?.trim()) cleanups.push(mountWhy(footer, deps.ui, payload.explanation, signal));
    } else if ("text" in answer || "dontKnow" in answer) {
      body.append("dontKnow" in answer ? element(document, "p", "lh-listening-recall-answer lh-typed-dont-know", DONT_KNOW_LABEL) : answerText(element(document, "p", "lh-listening-recall-answer lh-prose", `“${answer.text}”`), answer.text, payload.audio.language));
      cleanups.push(mountCommittedRow(body, deps.ui, payload.correctAnswer, signal));
    }

    const transcript = element(document, "div", "lh-listening-transcript");
    transcript.append(element(document, "div", "lh-listening-transcript__label", "Transcript"));
    const transcriptText = element(document, "p", "lh-listening-transcript__text lh-prose", payload.audio.text);
    inLanguage(transcriptText, payload.audio.language);
    transcript.append(transcriptText);
    footer.append(transcript);
    cleanups.push(() => transcript.remove());
    cleanups.push(mountGatedAudio(transcript, {
      load: options => deps.load(payload.audio.text, payload.audio.language, options), subject: "listening", id: props.questionId, chatId: props.chatId, store: deps.store,
      ...(deps.environment ? { environment: deps.environment } : {}),
    }, "replay", signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
