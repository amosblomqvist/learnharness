/** The typed task's card: the kind's label and the task while open; a text box with "I don't know";
 * after answering, the learner's text, then "The answer", "Also accepted" (only when given) and "Why". No right or
 * wrong mark: the tutor grades in its next message. The look reuses the listening card's committed answer. */
import type { EditorProps, MountContext } from "../../speech/question-props.ts";
import type { JsonValue, PluginQuestionAnswerState, PluginQuestionEditorHandle } from "learnharness-plugin-api";
import { element } from "../../speech/dom.ts";
import { dontKnowButton, DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { combine, markdown, mountCommittedRow, type Ui } from "../../speech/views.ts";
import { KIND_LABELS, isDontKnow, typedKind, type TypedAnswer, type TypedPayload } from "../questions/typed-task.ts";
import { ownDirection } from "../page/words-nodes.ts";
import { editorKeys } from "../../speech/editor-keys.ts";

export const TYPED_PLACEHOLDER = "Type your answer…";

type TypedDraft = { text?: string; dontKnow?: boolean };

export function readTypedDraft(answer: PluginQuestionAnswerState): TypedDraft {
  if (answer.status === "empty" || !answer.value || typeof answer.value !== "object" || Array.isArray(answer.value)) return {};
  const value = answer.value as Record<string, JsonValue>;
  if (value.dontKnow === true) return { dontKnow: true };
  return typeof value.text === "string" ? { text: value.text } : {};
}

/** Ready with typed words or the "I don't know" press. Blank text is kept as unready. */
export function typedAnswerState(draft: TypedDraft): PluginQuestionAnswerState {
  if (draft.dontKnow) return { status: "ready", value: { dontKnow: true } };
  const text = draft.text ?? "";
  if (text === "") return { status: "empty" };
  return { status: /\S/.test(text) ? "ready" : "unready", value: { text } };
}

/** The label above the task: "Recall" or "Sentence construction". */
export function kindLabel(payload: unknown): string {
  const kind = typedKind(payload);
  return kind ? KIND_LABELS[kind] : "";
}

/** What the answered card shows, in order. `alsoAccepted` is null when the tutor gave none. */
export function answeredParts(payload: TypedPayload, answer: TypedAnswer): { given: string; dontKnow: boolean; answer: string; alsoAccepted: string | null; why: string } {
  const dontKnow = isDontKnow(answer);
  const others = (payload.alsoAccepted ?? []).map(text => text.trim()).filter(Boolean);
  return {
    given: dontKnow ? DONT_KNOW_LABEL : (answer as { text: string }).text,
    dontKnow,
    answer: payload.correctAnswer,
    alsoAccepted: others.length ? others.join("; ") : null,
    why: payload.explanation,
  };
}

/** Open task: the kind's label above the task text. */
export function mountTypedQuestion(container: HTMLElement, props: MountContext<TypedPayload>, ui: Ui): () => void {
  if (props.signal.aborted) return () => {};
  const label = element(container.ownerDocument, "div", "lh-typed-kind", kindLabel(props.input.payload));
  container.append(label);
  const cleanups: (() => void)[] = [() => label.remove()];
  const dispose = combine(cleanups);
  try { cleanups.push(markdown(container, ui, "lh-listening-prompt", props.input.question, props.signal)); }
  catch (error) { dispose(); throw error; }
  return dispose;
}

export function mountTypedEditor(container: HTMLElement, props: EditorProps<TypedPayload>): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const root = element(document, "div", "lh-listening-editor lh-typed-editor");
  const textarea = element(document, "textarea", "lh-listening-recall lh-input");
  textarea.rows = 3;
  textarea.placeholder = TYPED_PLACEHOLDER;
  textarea.setAttribute("aria-label", "Your answer");
  // An answer may be in the language being learned or a meaning in another: its own direction.
  ownDirection(textarea);
  const actions = element(document, "div", "lh-typed-actions");
  let disposed = false;
  let active = props.active;
  let draft = readTypedDraft(props.answer);
  const publish = () => { if (!disposed && !props.signal.aborted) props.onChange(typedAnswerState(draft)); };
  const dontKnow = dontKnowButton(document, () => {
    if (!active) return;
    draft = draft.dontKnow ? { text: textarea.value } : { dontKnow: true };
    apply();
    publish();
  });
  actions.append(dontKnow.button);
  root.append(textarea, actions);
  container.append(root);
  textarea.addEventListener("input", () => { if (active && !draft.dontKnow) { draft = { text: textarea.value }; publish(); } });
  const apply = () => {
    if (!draft.dontKnow && textarea.value !== (draft.text ?? "")) textarea.value = draft.text ?? "";
    textarea.disabled = !active || !!draft.dontKnow;
    dontKnow.set(!!draft.dontKnow, !active);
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
      if (incoming.dontKnow || incoming.text !== undefined) draft = incoming;
      apply();
    },
    focus() { if (!disposed && active) (draft.dontKnow ? dontKnow.button : textarea).focus(); },
    handleKeyDown: editorKeys(root, () => draft.dontKnow ? dontKnow.button : textarea),
    dispose,
  };
}

/** The committed answer, the other accepted answers (when given) and why, as rows under `body`; their cleanups go
 * to `cleanups`. The typed task and the correction scene show them the same way. */
export function appendCommitted(body: HTMLElement, ui: Ui, signal: AbortSignal, parts: { answer: string; alsoAccepted: string | null; why: string }, cleanups: (() => void)[]): void {
  cleanups.push(mountCommittedRow(body, ui, parts.answer, signal));
  if (parts.alsoAccepted) cleanups.push(mountCommittedRow(body, ui, parts.alsoAccepted, signal, "Also accepted: "));
  const why = element(body.ownerDocument, "div", "lh-listening-committed");
  why.append(element(body.ownerDocument, "span", "lh-listening-committed__label", "Why: "));
  body.append(why);
  cleanups.push(markdown(why, ui, "lh-listening-committed__text", parts.why, signal));
}

/** Answered task: the task, the learner's words, then the committed answer, the other accepted answers and why. */
export function mountTypedAnswered(container: HTMLElement, props: MountContext<TypedPayload> & { readonly answer: TypedAnswer; readonly footerContainer?: HTMLElement }, ui: Ui): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { signal } = props;
  const parts = answeredParts(props.input.payload, props.answer);
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const label = element(document, "div", "lh-typed-kind", kindLabel(props.input.payload));
    container.append(label);
    cleanups.push(() => label.remove());
    cleanups.push(markdown(container, ui, "lh-listening-prompt", props.input.question, signal));
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());
    const given = element(document, "p", parts.dontKnow ? "lh-listening-recall-answer lh-typed-dont-know" : "lh-listening-recall-answer lh-prose", parts.dontKnow ? parts.given : `“${parts.given}”`);
    body.append(parts.dontKnow ? given : ownDirection(given));
    appendCommitted(body, ui, signal, parts, cleanups);
  } catch (error) { dispose(); throw error; }
  return dispose;
}
