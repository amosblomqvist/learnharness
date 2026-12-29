import type { PluginAnsweredOption, PluginBadgeProps, PluginChoiceOption, PluginConfidencePickerProps, PluginConfidenceValue, PluginOptionListProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionGradingOutcome, PluginUi } from "learnharness-plugin-api";
import type { EditorProps, MountContext } from "../../speech/question-props.ts";
import { DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { displayOptions, displayedLetter, type Lettering } from "../../option-order.ts";
import { combine, markdown, mountConfidenceRecord } from "../../speech/views.ts";
import { bindConfidenceKeys } from "../../speech/editor-keys.ts";
import { lessonChoiceCorrect, lessonChoiceKey, type LessonChoiceAnswer, type LessonChoicePayload } from "../questions/lesson-choice.ts";

type ChoiceUi = Pick<PluginUi, "mountOptionList" | "mountAnsweredOptions" | "mountConfidencePicker" | "mountConfidenceReadout" | "mountMarkdown">;
const DONT_KNOW_KEY = "dont-know";
const DEFAULT_CONFIDENCE = 50;

function orderedOptions(payload: LessonChoicePayload, questionId: string, lettering: Lettering): { row: PluginChoiceOption; choice: string }[] {
  const displayed = displayOptions(payload.options, questionId, payload.multiSelect ? undefined : lettering);
  return displayed.options.map((option, index) => {
    const letter = displayedLetter(displayed.optionOrder, index);
    return {
      row: { key: `option:${index}`, label: option.label, markdown: option.label, ...(letter ? { letter } : {}) },
      choice: lessonChoiceKey(option),
    };
  });
}

function confidenceValue(value: unknown): PluginConfidenceValue {
  return value === 0 || value === 30 || value === 50 || value === 70 || value === 90 || value === 100 ? value : DEFAULT_CONFIDENCE;
}

function readDraft(state: PluginQuestionAnswerState, priorConfidence: PluginConfidenceValue = DEFAULT_CONFIDENCE): { choices?: string[]; dontKnow?: true; confidence: PluginConfidenceValue } {
  const value = state.status === "empty" ? null : state.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { confidence: DEFAULT_CONFIDENCE };
  if (value.dontKnow === true) return { dontKnow: true, confidence: priorConfidence };
  const choices = Array.isArray(value.choices) ? value.choices.filter((choice): choice is string => typeof choice === "string") : [];
  return { ...(choices.length ? { choices } : {}), confidence: confidenceValue(value.confidence) };
}

/** Controls own presentation and focus. The plugin publishes the draft and the host owns submission. */
export function mountLessonChoiceEditor(container: HTMLElement, props: EditorProps<LessonChoicePayload>, ui: ChoiceUi): PluginQuestionEditorHandle {
  const { signal } = props;
  if (signal.aborted) return { update() {}, focus() {}, dispose() {} };
  const choices = orderedOptions(props.input.payload, props.questionId, "assign");
  const options = [...choices.map(({ row }) => row), { key: DONT_KNOW_KEY, label: DONT_KNOW_LABEL }];
  const selection = container.ownerDocument.createElement("div"), confidence = container.ownerDocument.createElement("div");
  confidence.className = "lh-listening-confidence-picker";
  container.append(selection, confidence);
  const cleanups: (() => void)[] = [() => selection.remove(), () => confidence.remove()];
  const dispose = combine(cleanups);
  let draft = readDraft(props.answer), active = props.active, disposed = false;
  let apply = () => {};
  const live = () => active && !disposed && !signal.aborted;
  const publish = () => {
    if (disposed || signal.aborted) return;
    if (draft.dontKnow) props.onChange({ status: "ready", value: { dontKnow: true } });
    else if (draft.choices !== undefined) props.onChange({ status: "ready", value: { choices: draft.choices, confidence: draft.confidence } });
    else props.onChange({ status: "unready", value: { confidence: draft.confidence } });
  };
  const multiple = !!props.input.payload.multiSelect;
  /** The rows the draft selects, in the order shown. */
  const selectedKeys = () => draft.dontKnow ? [DONT_KNOW_KEY] : choices.filter(entry => draft.choices?.includes(entry.choice)).map(entry => entry.row.key);
  const select = (keys: readonly string[]) => {
    if (!live()) return;
    // I don't know stands alone: picking it clears the options, and picking an option clears it.
    const skip = keys.includes(DONT_KNOW_KEY) && !(draft.dontKnow && keys.length > 1);
    const picked = choices.filter(entry => keys.includes(entry.row.key)).map(entry => entry.choice);
    if (skip) draft = { dontKnow: true, confidence: draft.confidence };
    else draft = { ...(picked.length ? { choices: picked } : {}), confidence: draft.confidence };
    apply(); publish();
  };
  const setConfidence = (value: PluginConfidenceValue) => {
    if (!live() || draft.dontKnow) return;
    draft = { ...draft, confidence: value };
    apply(); publish();
  };
  const selectionProps = (): PluginOptionListProps => ({
    label: "Answer options", mode: multiple ? "multiple" : "single", options, selected: selectedKeys(), disabled: !active, onChange: select,
  });
  const confidenceProps = (): PluginConfidencePickerProps => ({ label: "Confidence", value: draft.confidence, onChange: setConfidence, disabled: !active || !!draft.dontKnow });
  const close = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", close);
    dispose();
  };
  try {
    const list = ui.mountOptionList(selection, selectionProps(), { signal });
    cleanups.push(() => list.dispose());
    const picker = ui.mountConfidencePicker(confidence, confidenceProps(), { signal });
    cleanups.push(() => picker.dispose(), bindConfidenceKeys(selection, confidenceProps));
    apply = () => { list.update(selectionProps()); picker.update(confidenceProps()); };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
    // A restored pick has to reach the host again, or Submit stays off until something changes.
    if (draft.dontKnow || draft.choices !== undefined) publish();
    return {
      update(next) {
        if (disposed) return;
        active = next.active;
        draft = readDraft(next.answer, draft.confidence);
        apply();
      },
      focus() { if (live()) list.focus(); },
      dispose: close,
    };
  } catch (error) { close(); throw error; }
}

export function lessonChoiceGradeBadge(grading: Readonly<PluginQuestionGradingOutcome>): PluginBadgeProps | undefined {
  if (!("result" in grading)) return undefined;
  const value = grading.result;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (value.dontKnow === true) return { text: "Didn't know" };
  if (value.correct === true) return { text: "Correct", color: "var(--lh-success)" };
  if (value.correct === false) return { text: "Incorrect", color: "var(--lh-error)" };
  return undefined;
}

export function mountLessonChoiceAnswered(container: HTMLElement, props: MountContext<LessonChoicePayload> & { readonly answer: LessonChoiceAnswer; readonly grading?: PluginQuestionGradingOutcome }, ui: ChoiceUi): () => void {
  const { signal, input: { question, payload }, answer } = props;
  if (signal.aborted) return () => {};
  const body = container.ownerDocument.createElement("div");
  body.className = "lh-listening-answered";
  container.append(body);
  const cleanups: (() => void)[] = [() => body.remove()];
  const dispose = combine(cleanups);
  const correct = lessonChoiceCorrect(payload);
  const result = props.grading && "result" in props.grading ? props.grading.result : undefined;
  const options: PluginAnsweredOption[] = orderedOptions(payload, props.questionId, { result }).map(({ row, choice }) => ({
    ...row, correct: correct.includes(choice), selected: "choices" in answer && answer.choices.includes(choice),
  }));
  if ("dontKnow" in answer) options.push({ key: DONT_KNOW_KEY, label: DONT_KNOW_LABEL, selected: true });
  try {
    cleanups.push(markdown(body, ui, "lh-listening-prompt", question, signal));
    const answered = body.ownerDocument.createElement("div");
    body.append(answered);
    const list = ui.mountAnsweredOptions(answered, { label: "Answer options", options }, { signal });
    cleanups.push(() => list.dispose());
    if ("confidence" in answer) cleanups.push(mountConfidenceRecord(body, ui, answer.confidence, "Confidence", signal));
    cleanups.push(markdown(body, ui, "lh-listening-committed", payload.explanation, signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
