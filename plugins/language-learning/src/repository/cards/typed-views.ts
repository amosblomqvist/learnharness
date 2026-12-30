/** The typed task card: the task and a reply box while open, then the learner's reply and the host's Answer section. */
import type { EditorProps, MountContext } from "../../speech/question-props.ts";
import type { JsonValue, PluginQuestionAnswerState, PluginQuestionEditorHandle } from "learnharness-plugin-api";
import { element } from "../../speech/dom.ts";
import { DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { combine, markdown, type AnsweredContext, type Ui } from "../../speech/views.ts";
import { mountCommittedAnswer, mountLearnerText, mountSkippedAnswer, type DisclosureUi, type LearnerAnswerUi } from "../../speech/answered-presentation.ts";
import type { TypedAnswer, TypedPayload } from "../questions/typed-task.ts";
import { ownDirection } from "../page/words-nodes.ts";
import { editorKeys } from "../../speech/editor-keys.ts";

export const TYPED_PLACEHOLDER = "Type your answer…";

type TypedDraft = { text?: string };

/** A draft from when the card had an "I don't know" button comes back as those words, which the learner can edit. */
export function readTypedDraft(answer: PluginQuestionAnswerState): TypedDraft {
  if (answer.status === "empty" || !answer.value || typeof answer.value !== "object" || Array.isArray(answer.value)) return {};
  const value = answer.value as Record<string, JsonValue>;
  if (value.dontKnow === true) return { text: DONT_KNOW_LABEL };
  return typeof value.text === "string" ? { text: value.text } : {};
}

/** Ready with typed words. Blank text is kept as unready. */
export function typedAnswerState(draft: TypedDraft): PluginQuestionAnswerState {
  const text = draft.text ?? "";
  if (text === "") return { status: "empty" };
  return { status: /\S/.test(text) ? "ready" : "unready", value: { text } };
}

/** Open task: the host already supplies the card's heading. */
export function mountTypedQuestion(container: HTMLElement, props: MountContext<TypedPayload>, ui: Ui): () => void {
  if (props.signal.aborted) return () => {};
  return markdown(container, ui, "lh-listening-prompt", props.input.question, props.signal);
}

export function mountTypedEditor(container: HTMLElement, props: Pick<EditorProps<TypedPayload>, "signal" | "active" | "answer" | "onChange">): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const root = element(document, "div", "lh-listening-editor lh-typed-editor");
  const textarea = element(document, "textarea", "lh-listening-recall lh-input");
  textarea.rows = 3;
  textarea.placeholder = TYPED_PLACEHOLDER;
  textarea.setAttribute("aria-label", "Your answer");
  // An answer may be in the language being learned or a meaning in another: its own direction.
  ownDirection(textarea);
  root.append(textarea);
  container.append(root);
  let disposed = false;
  let active = props.active;
  let draft = readTypedDraft(props.answer);
  const publish = () => { if (!disposed && !props.signal.aborted) props.onChange(typedAnswerState(draft)); };
  textarea.addEventListener("input", () => { if (active) { draft = { text: textarea.value }; publish(); } });
  const apply = () => {
    if (textarea.value !== (draft.text ?? "")) textarea.value = draft.text ?? "";
    textarea.disabled = !active;
  };
  apply();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      // Adopt only a value that carries an answer; publishing here would echo the host's own answer back to it.
      const incoming = readTypedDraft(next.answer);
      if (incoming.text !== undefined) draft = incoming;
      apply();
    },
    focus() { if (!disposed && active) textarea.focus(); },
    handleKeyDown: editorKeys(root, () => textarea),
    dispose,
  };
}

/** Answered task: the task and the learner's words, with the Answer section below the host's thinking. */
export function mountTypedAnswered(container: HTMLElement, props: AnsweredContext<TypedPayload, TypedAnswer>, ui: Ui & DisclosureUi & LearnerAnswerUi): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { signal, answer } = props;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    cleanups.push(markdown(container, ui, "lh-listening-prompt", props.input.question, signal));
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());
    cleanups.push("dontKnow" in answer ? mountSkippedAnswer(body) : mountLearnerText(body, ui, answer.text, signal));
    cleanups.push(mountCommittedAnswer(props.footerContainer ?? container, ui, props.input.payload, signal));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
