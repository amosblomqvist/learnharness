import type { JsonValue, PluginChoiceOption, PluginConfidencePickerProps, PluginConfidenceValue, PluginOptionListProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginUi, PluginWidgetHandle } from "learnharness-plugin-api";
import type { EditorProps } from "./question-props.ts";
import { optionKey, type ListeningPayload } from "./contract.ts";
import type { PlaybackRecord, PlaybackStore } from "./playback-state.ts";
import { DONT_KNOW_OPTION, mountTypedDontKnow } from "./dont-know.ts";
import { confidenceStop, DEFAULT_CONFIDENCE } from "./confidence.ts";
import { answerText, ownDirection, rightToLeftRow } from "../repository/page/words-nodes.ts";
import { bindConfidenceKeys, editorEntry, editorKeys, type OptionStop } from "./editor-keys.ts";
import { createOpenLatch, type WhenOpen } from "./practice-audio.ts";
import { displayOptions, displayedLetter, type Lettering } from "../option-order.ts";

type ChoiceEntry = { row: PluginChoiceOption; value: string };
export type OptionUi = Pick<PluginUi, "mountOptionList">;
type ChoiceEditorUi = OptionUi & Pick<PluginUi, "mountConfidencePicker">;

/** A widget key names the displayed occurrence; the learner's existing answer value is kept separately. */
export function choiceEntries<T extends { label: string }>(document: Document, options: readonly T[], seed: string, valueOf: (option: T) => string, lettering: Lettering, language?: string): ChoiceEntry[] {
  const displayed = displayOptions(options, seed, lettering);
  return displayed.options.map((option, index) => {
    const content = document.createElement("span");
    content.className = "lh-listening-choice-text lh-prose";
    content.textContent = option.label;
    answerText(content, option.label, language);
    const letter = displayedLetter(displayed.optionOrder, index);
    return { row: { key: `option:${index}`, label: option.label, content, ...(letter ? { letter } : {}) }, value: valueOf(option) };
  });
}

/** A controlled single pick, keeping the host's mount and focus handles together. */
export function mountSingleChoice(node: HTMLElement, ui: OptionUi, label: string, entries: readonly ChoiceEntry[], state: () => { choice?: string; disabled: boolean; dontKnow?: boolean }, select: (value: string) => void, signal: AbortSignal, skip?: (selected: boolean) => void): OptionStop & { update(): void; dispose(): void } {
  const options = entries.map(({ row }) => row);
  if (skip) options.push(DONT_KNOW_OPTION);
  let disposed = false;
  const enabled = () => !disposed && !signal.aborted && !state().disabled && options.length > 0;
  const props = (): PluginOptionListProps => {
    const { choice, disabled, dontKnow } = state();
    const selected = entries.find(entry => entry.value === choice);
    return {
      label, mode: "single", options, selected: skip && dontKnow ? [DONT_KNOW_OPTION.key] : selected ? [selected.row.key] : [], disabled,
      onChange: ([key]) => {
        if (!enabled()) return;
        if (skip && (key === DONT_KNOW_OPTION.key || key === undefined)) { skip(key === DONT_KNOW_OPTION.key); return; }
        const picked = entries.find(entry => entry.row.key === key);
        if (picked) select(picked.value);
      },
    };
  };
  node.setAttribute("data-lh-option-editor", "");
  const handle = ui.mountOptionList(node, props(), { signal });
  return {
    node,
    enabled,
    focus: () => { if (enabled()) handle.focus(); },
    update: () => { if (!disposed && !signal.aborted) handle.update(props()); },
    dispose: () => { if (!disposed) { disposed = true; handle.dispose(); } },
  };
}

/** One question's unsent answer: a picked option, typed text, or a press of "I don't know". */
export type QuestionDraft = { choice?: string; text?: string; dontKnow?: boolean; confidence?: PluginConfidenceValue };

/** A draft from a saved answer value; anything unreadable is an empty draft. */
export function readQuestionDraft(value: unknown): QuestionDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, JsonValue>;
  if (record.dontKnow === true) return { dontKnow: true };
  const confidence = confidenceStop(record.confidence);
  return {
    ...(typeof record.choice === "string" ? { choice: record.choice } : {}),
    ...(typeof record.text === "string" ? { text: record.text } : {}),
    ...(confidence === undefined ? {} : { confidence }),
  };
}

function readDraft(answer: PluginQuestionAnswerState): QuestionDraft {
  return answer.status === "empty" ? {} : readQuestionDraft(answer.value);
}

/** Controlled update: adopt the host's answer only when it carries a choice or text. After
 * Continue another way the host echoes {status: "audio_unavailable"}, which has neither; the
 * draft must survive it so a later full playback brings the answer back. */
export function adoptDraft(current: QuestionDraft, answer: PluginQuestionAnswerState): QuestionDraft {
  const incoming = readDraft(answer);
  if (incoming.choice !== undefined || incoming.text !== undefined || incoming.dontKnow) return incoming;
  return incoming.confidence === undefined ? current : { ...current, confidence: incoming.confidence };
}

/** Readiness requires one full playback and an answer, or the learner's Continue another way. */
export function answerState(format: ListeningPayload["format"], draft: QuestionDraft, record: PlaybackRecord): PluginQuestionAnswerState {
  if (record.audioUnavailable) return { status: "ready", value: { status: "audio_unavailable" } };
  const rates = [...record.rates];
  const listened = record.completed && rates.length > 0;
  if (format === "choice") {
    const confidence = draft.confidence ?? DEFAULT_CONFIDENCE;
    // A slider moved before the pick is still part of the draft.
    if (draft.choice === undefined) return confidence === DEFAULT_CONFIDENCE ? { status: "empty" } : { status: "unready", value: { status: "answered", confidence, playbackRates: rates } };
    return { status: listened ? "ready" : "unready", value: { status: "answered", choice: draft.choice, confidence, playbackRates: rates } };
  }
  // "I don't know" also waits for one full playback: it says what was not understood on hearing.
  if (draft.dontKnow) return { status: listened ? "ready" : "unready", value: { status: "answered", dontKnow: true, playbackRates: rates } };
  const text = draft.text ?? "";
  if (text === "") return { status: "empty" };
  return { status: listened && /\S/.test(text) ? "ready" : "unready", value: { status: "answered", text, playbackRates: rates } };
}

/** `question` puts the open card's prompt and player at the top of the editor: the host's Tab goes only to the
 * editor's own controls, so a player mounted outside it can't be reached by keyboard. */
export function mountAnswerEditor(container: HTMLElement, props: EditorProps<ListeningPayload>, store: PlaybackStore, ui: ChoiceEditorUi, question?: (root: HTMLElement, whenOpen: WhenOpen) => () => void): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const root = document.createElement("div");
  root.className = "lh-listening-editor";
  container.append(root);
  const latch = createOpenLatch(props.active);
  const removeQuestion = question?.(root, latch.whenOpen);

  let disposed = false;
  let active = props.active;
  let draft = readDraft(props.answer);
  let choices: ReturnType<typeof mountSingleChoice> | undefined;
  let textarea: HTMLTextAreaElement | undefined;
  let picker: PluginWidgetHandle<PluginConfidencePickerProps> | undefined;
  let unbindConfidence: (() => void) | undefined;
  let dontKnow: ReturnType<typeof mountTypedDontKnow> | undefined;
  const locked = () => disposed || !active || store.get(props.questionId).audioUnavailable;

  if (payload.format === "choice") {
    const group = document.createElement("div");
    const options = payload.options ?? [];
    rightToLeftRow(group, options.map(option => option.label).join(" "));
    const slot = document.createElement("div");
    slot.className = "lh-listening-confidence-picker";
    root.append(group, slot);
    if (!props.signal.aborted) {
      const entries = choiceEntries(document, options, props.questionId, optionKey, "assign", payload.audio.language);
      choices = mountSingleChoice(group, ui, "Answer options", entries, () => ({ ...draft, disabled: locked() }), choice => {
        draft = { ...draft, choice };
        apply();
        publish();
      }, props.signal);
      picker = ui.mountConfidencePicker(slot, pickerProps(), { signal: props.signal });
      unbindConfidence = bindConfidenceKeys(group, pickerProps);
    }
  } else {
    textarea = document.createElement("textarea");
    textarea.className = "lh-listening-recall lh-input";
    textarea.rows = 3;
    textarea.placeholder = "Answer in your own words";
    textarea.setAttribute("aria-label", "Your answer");
    // An answer may be in the language being learned or a meaning in another: its own direction.
    ownDirection(textarea);
    textarea.addEventListener("input", () => {
      if (!active || !textarea || draft.dontKnow) return;
      draft = { text: textarea.value };
      publish();
    });
    root.append(textarea);
    dontKnow = mountTypedDontKnow(root, textarea, props.submitRowContainer, () => {
      if (locked() || !textarea) return;
      draft = draft.dontKnow ? { text: textarea.value } : { dontKnow: true };
      apply();
      publish();
    });
  }

  function pickerProps(): PluginConfidencePickerProps {
    return {
      label: "Confidence", value: draft.confidence ?? DEFAULT_CONFIDENCE,
      // Nothing is picked once the audio is unavailable, so no confidence is sent.
      disabled: locked(),
      onChange: value => {
        if (locked() || props.signal.aborted) return;
        draft = { ...draft, confidence: value };
        apply();
        publish();
      },
    };
  }

  const apply = () => {
    choices?.update();
    if (textarea) {
      if (!draft.dontKnow && textarea.value !== (draft.text ?? "")) textarea.value = draft.text ?? "";
      textarea.disabled = !active || store.get(props.questionId).audioUnavailable || !!draft.dontKnow;
    }
    dontKnow?.set(!!draft.dontKnow, !active || store.get(props.questionId).audioUnavailable);
    picker?.update(pickerProps());
  };
  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(answerState(payload.format, draft, store.get(props.questionId)));
  };
  const unsubscribe = store.subscribe(props.questionId, () => { apply(); publish(); });
  apply();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    unsubscribe();
    unbindConfidence?.();
    dontKnow?.dispose();
    choices?.dispose();
    picker?.dispose();
    removeQuestion?.();
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish();
  }
  const preferred = () => draft.dontKnow ? dontKnow?.button : textarea ?? choices?.node;
  const optionStops = choices ? [choices] : [];
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      // Adopt only: publishing here would echo the host's own answer back to it.
      draft = adoptDraft(draft, next.answer);
      apply();
      if (active) latch.open();
    },
    focus() {
      if (disposed || !active) return;
      editorEntry(root, preferred(), optionStops, dontKnow?.button)?.focus();
    },
    handleKeyDown: editorKeys(root, preferred, optionStops, dontKnow?.button),
    dispose,
  };
}
