import type { JsonValue, PluginConfidencePickerProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginWidgetHandle } from "learnharness-plugin-api";
import type { EditorProps } from "./question-props.ts";
import { optionKey } from "./contract.ts";
import { type DialoguePayload, type DialogueQuestion } from "./dialogue-contract.ts";
import { element } from "./dom.ts";
import { dialogueOptionSeed, readQuestionDraft, shuffleOptions, type ConfidenceUi, type QuestionDraft } from "./editor.ts";
import { DEFAULT_CONFIDENCE } from "./confidence.ts";
import type { PlaybackRecord, PlaybackStore } from "./playback-state.ts";
import type { ShowQuestions } from "./settings-shape.ts";
import { dontKnowButton } from "./dont-know.ts";
import { answerText, ownDirection, rightToLeftRow } from "../repository/page/words-nodes.ts";
import { editorEntry, editorKeys } from "./editor-keys.ts";
import { createOpenLatch, type WhenOpen } from "./practice-audio.ts";

/** The live display preferences; they apply to pending cards too. */
export interface DisplaySettings {
  /** "Show questions"; undefined until known. */
  showQuestions(): ShowQuestions | undefined;
  /** "Show who's speaking"; the default (on) until known. */
  showSpeaker(): boolean;
  subscribe(listener: () => void): () => void;
}

export function readDrafts(answer: PluginQuestionAnswerState, count: number): QuestionDraft[] {
  const drafts: QuestionDraft[] = Array.from({ length: count }, () => ({}));
  if (answer.status === "empty" || !answer.value || typeof answer.value !== "object" || Array.isArray(answer.value)) return drafts;
  const answers = (answer.value as Record<string, unknown>).answers;
  if (Array.isArray(answers)) answers.slice(0, count).forEach((value, index) => { drafts[index] = readQuestionDraft(value); });
  return drafts;
}

/** Controlled update: adopt the host's answer only when it carries a choice or text. After
 * Continue another way the host echoes {status: "audio_unavailable"}, which has neither; the
 * drafts must survive it so a later full playback brings the answers back. */
export function adoptDrafts(current: readonly QuestionDraft[], answer: PluginQuestionAnswerState, count: number): QuestionDraft[] {
  const incoming = readDrafts(answer, count);
  return incoming.some(draft => draft.choice !== undefined || draft.text !== undefined || draft.dontKnow || draft.confidence !== undefined) ? incoming : [...current];
}

/** Whether the questions show. With "after playback" they appear after the first full playback
 * and stay shown when a new take resets the gate. Hidden while the preference is unknown. */
export function questionsShown(showQuestions: ShowQuestions | undefined, record: PlaybackRecord): boolean {
  return showQuestions === "start" || record.listenedOnce || record.audioUnavailable;
}

const answered = (question: DialogueQuestion, draft: QuestionDraft | undefined) =>
  question.format === "choice" ? draft?.choice !== undefined : !!draft?.dontKnow || /\S/.test(draft?.text ?? "");

/** Ready needs one full playback of the whole dialogue and an answer to every question, or the
 * learner's Continue another way. Partial drafts are kept as unready. */
export function dialogueAnswerState(questions: readonly DialogueQuestion[], drafts: readonly QuestionDraft[], record: PlaybackRecord): PluginQuestionAnswerState {
  if (record.audioUnavailable) return { status: "ready", value: { status: "audio_unavailable" } };
  const started = drafts.some(draft => draft.choice !== undefined || draft.dontKnow || (draft.text ?? "") !== "" || (draft.confidence ?? DEFAULT_CONFIDENCE) !== DEFAULT_CONFIDENCE);
  if (!started) return { status: "empty" };
  const answers = questions.map((question, index): JsonValue => {
    const draft = drafts[index];
    if (question.format === "choice") {
      const confidence = draft?.confidence ?? DEFAULT_CONFIDENCE;
      if (draft?.choice !== undefined) return { choice: draft.choice, confidence };
      return confidence === DEFAULT_CONFIDENCE ? {} : { confidence };
    }
    if (draft?.dontKnow) return { dontKnow: true };
    return draft?.text !== undefined ? { text: draft.text } : {};
  });
  const playback: JsonValue = {
    playbackRates: [...record.rates],
    lineReplays: record.lineReplays.map(replay => ({ line: replay.line, count: replay.count, playbackRates: [...replay.rates] })),
  };
  const listened = record.completed && record.rates.length > 0;
  const complete = questions.every((question, index) => answered(question, drafts[index]));
  return { status: listened && complete ? "ready" : "unready", value: { status: "answered", answers, playback } };
}

/** `question` puts the open card's prompt, speakers and player at the top of the editor, so the keyboard reaches the
 * player (see `mountAnswerEditor`). */
export function mountDialogueEditor(container: HTMLElement, props: EditorProps<DialoguePayload>, store: PlaybackStore, display: DisplaySettings, ui: ConfidenceUi, question?: (root: HTMLElement, whenOpen: WhenOpen) => () => void): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const { questions } = props.input.payload;
  const root = element(document, "div", "lh-listening-editor lh-listening-dialogue-editor");
  const list = element(document, "ol", "lh-listening-dialogue-questions");
  const waiting = element(document, "p", "lh-listening-editor__hint", "The questions appear after you listen to the whole dialogue once.");
  container.append(root);
  const latch = createOpenLatch(props.active);
  const removeQuestion = question?.(root, latch.whenOpen);
  root.append(waiting, list);

  let disposed = false;
  let active = props.active;
  let drafts = readDrafts(props.answer, questions.length);
  const radios: HTMLInputElement[][] = [];
  const textareas: (HTMLTextAreaElement | undefined)[] = [];
  const pickers: { index: number; handle: PluginWidgetHandle<PluginConfidencePickerProps> }[] = [];
  const dontKnows: (ReturnType<typeof dontKnowButton> | undefined)[] = [];

  questions.forEach((question, index) => {
    const item = element(document, "li", "lh-listening-dialogue-question");
    const promptId = `lh-dialogue-${props.questionId}-${index}-prompt`;
    const prompt = element(document, "p", "lh-listening-dialogue-question__prompt lh-prose", question.prompt);
    prompt.id = promptId;
    item.append(prompt);
    const group: HTMLInputElement[] = [];
    if (question.format === "choice") {
      const options = rightToLeftRow(element(document, "div", "lh-listening-options"), question.options.map(option => option.label).join(" "));
      options.setAttribute("role", "radiogroup");
      options.setAttribute("aria-labelledby", promptId);
      for (const option of shuffleOptions(question.options, dialogueOptionSeed(props.questionId, index))) {
        const label = element(document, "label", "lh-listening-option");
        const input = document.createElement("input");
        input.type = "radio";
        input.name = `lh-dialogue-${props.questionId}-${index}`;
        input.value = optionKey(option);
        // A label in the language's own script carries the language.
        label.append(input, answerText(element(document, "span", "lh-prose", option.label), option.label, props.input.payload.language));
        options.append(label);
        group.push(input);
        input.addEventListener("change", () => {
          if (!input.checked || !active) return;
          drafts = drafts.map((draft, at) => at === index ? { ...draft, choice: input.value } : draft);
          publish();
        });
      }
      item.append(options);
      // One app Confidence slider per choice question; typed answers have none.
      const slot = element(document, "div", "lh-listening-confidence");
      item.append(slot);
      if (!props.signal.aborted) pickers.push({ index, handle: ui.mountConfidencePicker(slot, pickerProps(index), { signal: props.signal }) });
      textareas.push(undefined);
    } else {
      const textarea = element(document, "textarea", "lh-listening-recall lh-input");
      textarea.rows = 2;
      textarea.placeholder = "Answer in your own words";
      textarea.setAttribute("aria-labelledby", promptId);
      // An answer may be in the language being learned or a meaning in another: its own direction.
      ownDirection(textarea);
      textarea.addEventListener("input", () => {
        if (!active || drafts[index]?.dontKnow) return;
        drafts = drafts.map((draft, at) => at === index ? { text: textarea.value } : draft);
        publish();
      });
      // One "I don't know" per recall question.
      const dontKnow = dontKnowButton(document, () => {
        if (!active || store.get(props.questionId).audioUnavailable) return;
        drafts = drafts.map((draft, at) => at === index ? (draft.dontKnow ? { text: textarea.value } : { dontKnow: true }) : draft);
        apply();
        publish();
      });
      const actions = element(document, "div", "lh-typed-actions");
      actions.append(dontKnow.button);
      item.append(textarea, actions);
      textareas.push(textarea);
      dontKnows[index] = dontKnow;
    }
    radios.push(group);
    list.append(item);
  });

  function pickerProps(index: number): PluginConfidencePickerProps {
    return {
      label: `Confidence for question ${index + 1}`, value: drafts[index]?.confidence ?? DEFAULT_CONFIDENCE,
      // Nothing is picked once the audio is unavailable, so no confidence is sent.
      disabled: !active || store.get(props.questionId).audioUnavailable,
      onChange: value => {
        if (disposed || !active || store.get(props.questionId).audioUnavailable) return;
        drafts = drafts.map((draft, at) => at === index ? { ...draft, confidence: value } : draft);
        apply();
        publish();
      },
    };
  }

  const shown = () => questionsShown(display.showQuestions(), store.get(props.questionId));
  const apply = () => {
    const record = store.get(props.questionId);
    const locked = !active || record.audioUnavailable;
    for (const { index, handle } of pickers) handle.update(pickerProps(index));
    const visible = shown();
    list.hidden = !visible;
    // While the preference is still loading, show nothing rather than a misleading note.
    waiting.hidden = visible || display.showQuestions() === undefined;
    questions.forEach((_, index) => {
      const draft = drafts[index];
      for (const radio of radios[index]!) { radio.checked = radio.value === draft?.choice; radio.disabled = locked; }
      const textarea = textareas[index];
      if (textarea) {
        if (!draft?.dontKnow && textarea.value !== (draft?.text ?? "")) textarea.value = draft?.text ?? "";
        textarea.disabled = locked || !!draft?.dontKnow;
      }
      dontKnows[index]?.set(!!draft?.dontKnow, locked);
    });
  };
  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(dialogueAnswerState(questions, drafts, store.get(props.questionId)));
  };
  const unsubscribe = store.subscribe(props.questionId, () => { apply(); publish(); });
  const unsubscribeDisplay = display.subscribe(apply);
  apply();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    unsubscribe();
    unsubscribeDisplay();
    for (const { handle } of pickers) handle.dispose();
    removeQuestion?.();
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish();
  }
  const firstControl = () => textareas[0] ?? radios[0]?.find(radio => radio.checked) ?? radios[0]?.[0];
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      // Adopt only: publishing here would echo the host's own answer back to it.
      drafts = adoptDrafts(drafts, next.answer, questions.length);
      apply();
      if (active) latch.open();
    },
    focus() {
      if (disposed || !active) return;
      editorEntry(root, firstControl())?.focus();
    },
    handleKeyDown: editorKeys(root, firstControl),
    dispose,
  };
}
