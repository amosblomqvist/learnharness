import type {
  PluginAnsweredOption, PluginBadgeProps, PluginChoiceOption, PluginConfidencePickerProps, PluginConfidenceValue,
  PluginOptionListProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps,
  PluginQuestionGradingOutcome, PluginQuestionMountContext, PluginUi,
} from "learnharness-plugin-api";
import { DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { shuffleOptions } from "../../speech/editor.ts";
import { combine, markdown } from "../../speech/views.ts";
import { lessonChoiceKey, type LessonChoiceAnswer, type LessonChoicePayload } from "../questions/lesson-choice.ts";

type ChoiceUi = Pick<PluginUi, "mountOptionList" | "mountAnsweredOptions" | "mountConfidencePicker" | "mountConfidenceReadout" | "mountMarkdown">;
const DONT_KNOW_KEY = "dont-know";
const DEFAULT_CONFIDENCE = 50;

function orderedOptions(payload: LessonChoicePayload, questionId: string): { row: PluginChoiceOption; choice: string }[] {
  return shuffleOptions(payload.options, questionId).map((option, index) => ({
    row: { key: `option:${index}`, label: option.label, markdown: option.label },
    choice: lessonChoiceKey(option),
  }));
}

function confidenceValue(value: unknown): PluginConfidenceValue {
  return value === 0 || value === 30 || value === 50 || value === 70 || value === 90 || value === 100 ? value : DEFAULT_CONFIDENCE;
}

function readDraft(state: PluginQuestionAnswerState, priorConfidence: PluginConfidenceValue = DEFAULT_CONFIDENCE): { choice?: string; dontKnow?: true; confidence: PluginConfidenceValue } {
  const value = state.status === "empty" ? null : state.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { confidence: DEFAULT_CONFIDENCE };
  if (value.dontKnow === true) return { dontKnow: true, confidence: priorConfidence };
  return { ...(typeof value.choice === "string" ? { choice: value.choice } : {}), confidence: confidenceValue(value.confidence) };
}

/** Controls own presentation and focus. The plugin publishes the draft and the host owns submission. */
export function mountLessonChoiceEditor(container: HTMLElement, props: PluginQuestionEditorProps<LessonChoicePayload>, ui: ChoiceUi): PluginQuestionEditorHandle {
  const { signal } = props;
  if (signal.aborted) return { update() {}, focus() {}, dispose() {} };
  const choices = orderedOptions(props.input.payload, props.questionId);
  const options = [...choices.map(({ row }) => row), { key: DONT_KNOW_KEY, label: DONT_KNOW_LABEL }];
  const selection = container.ownerDocument.createElement("div"), confidence = container.ownerDocument.createElement("div");
  container.append(selection, confidence);
  const cleanups: (() => void)[] = [() => selection.remove(), () => confidence.remove()];
  const dispose = combine(cleanups);
  let draft = readDraft(props.answer), active = props.active, disposed = false;
  let apply = () => {};
  const live = () => active && !disposed && !signal.aborted;
  const publish = () => {
    if (!live()) return;
    if (draft.dontKnow) props.onChange({ status: "ready", value: { dontKnow: true } });
    else if (draft.choice !== undefined) props.onChange({ status: "ready", value: { choice: draft.choice, confidence: draft.confidence } });
    else props.onChange({ status: "unready", value: { confidence: draft.confidence } });
  };
  const select = ([key]: readonly string[]) => {
    if (!live()) return;
    const choice = choices.find(entry => entry.row.key === key)?.choice;
    if (key !== DONT_KNOW_KEY && choice === undefined) return;
    draft = key === DONT_KNOW_KEY ? { dontKnow: true, confidence: draft.confidence } : { choice, confidence: draft.confidence };
    apply(); publish();
  };
  const setConfidence = (value: PluginConfidenceValue) => {
    if (!live() || draft.dontKnow) return;
    draft = { ...draft, confidence: value };
    apply(); publish();
  };
  const selectionProps = (): PluginOptionListProps => {
    const key = draft.dontKnow ? DONT_KNOW_KEY : choices.find(entry => entry.choice === draft.choice)?.row.key;
    return { label: "Answer options", mode: "single", options, selected: key === undefined ? [] : [key], disabled: !active, onChange: select };
  };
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
    cleanups.push(() => picker.dispose());
    apply = () => { list.update(selectionProps()); picker.update(confidenceProps()); };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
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

export function mountLessonChoiceAnswered(container: HTMLElement, props: PluginQuestionMountContext<LessonChoicePayload> & { readonly answer: LessonChoiceAnswer }, ui: ChoiceUi): () => void {
  const { signal, input: { question, payload }, answer } = props;
  if (signal.aborted) return () => {};
  const body = container.ownerDocument.createElement("div");
  body.className = "lh-listening-answered";
  container.append(body);
  const cleanups: (() => void)[] = [() => body.remove()];
  const dispose = combine(cleanups);
  const options: PluginAnsweredOption[] = orderedOptions(payload, props.questionId).map(({ row, choice }) => ({
    ...row, correct: choice === payload.correctAnswer.trim(), selected: "choice" in answer && choice === answer.choice,
  }));
  if ("dontKnow" in answer) options.push({ key: DONT_KNOW_KEY, label: DONT_KNOW_LABEL, selected: true });
  try {
    cleanups.push(markdown(body, ui, "lh-listening-prompt", question, signal));
    const answered = body.ownerDocument.createElement("div");
    body.append(answered);
    const list = ui.mountAnsweredOptions(answered, { label: "Answer options", options }, { signal });
    cleanups.push(() => list.dispose());
    if ("confidence" in answer) {
      const slot = body.ownerDocument.createElement("div");
      body.append(slot);
      const readout = ui.mountConfidenceReadout(slot, { label: "Confidence", value: answer.confidence }, { signal });
      cleanups.push(() => readout.dispose());
    }
    cleanups.push(markdown(body, ui, "lh-listening-committed", payload.explanation, signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
