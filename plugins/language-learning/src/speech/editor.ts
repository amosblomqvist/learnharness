import type { JsonValue, PluginConfidencePickerProps, PluginConfidenceValue, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginUi, PluginWidgetHandle } from "learnharness-plugin-api";
import type { EditorProps } from "./question-props.ts";
import { optionKey, type ListeningOption, type ListeningPayload } from "./contract.ts";
import type { PlaybackRecord, PlaybackStore } from "./playback-state.ts";
import { dontKnowButton } from "./dont-know.ts";
import { confidenceStop, DEFAULT_CONFIDENCE } from "./confidence.ts";
import { answerText, ownDirection, rightToLeftRow } from "../repository/page/words-nodes.ts";
import { editorEntry, editorKeys } from "./editor-keys.ts";
import { createOpenLatch, type WhenOpen } from "./practice-audio.ts";

/** mulberry32 seeded by a string, as the builtin quiz does: stable order per question. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seeds of the option order the learner sees, so the answered card shows the same order. A listening
 * question's options follow its question id; a dialogue question's, the id and the question's place. */
export const listeningOptionSeed = (questionId: string) => questionId;
export const dialogueOptionSeed = (questionId: string, index: number) => `${questionId}:${index}`;

export function shuffleOptions<T>(options: readonly T[], seed: string): T[] {
  const random = seededRandom(seed);
  const out = [...options];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** One question's unsent answer: a picked option, typed text, or a press of "I don't know". */
export type QuestionDraft = { choice?: string; text?: string; dontKnow?: boolean; confidence?: PluginConfidenceValue };
export type ConfidenceUi = Pick<PluginUi, "mountConfidencePicker">;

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
export function mountAnswerEditor(container: HTMLElement, props: EditorProps<ListeningPayload>, store: PlaybackStore, ui: ConfidenceUi, question?: (root: HTMLElement, whenOpen: WhenOpen) => () => void): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const root = document.createElement("div");
  // The open card's look: plain option rows, no outlines (the player's status line says what Submit waits for).
  root.className = "lh-listening-editor lh-listening-plain";
  container.append(root);
  const latch = createOpenLatch(props.active);
  const removeQuestion = question?.(root, latch.whenOpen);

  let disposed = false;
  let active = props.active;
  let draft = readDraft(props.answer);
  const radios: HTMLInputElement[] = [];
  let textarea: HTMLTextAreaElement | undefined;
  let picker: PluginWidgetHandle<PluginConfidencePickerProps> | undefined;
  let dontKnow: ReturnType<typeof dontKnowButton> | undefined;

  if (payload.format === "choice") {
    const group = document.createElement("div");
    group.className = "lh-listening-options";
    // Options in a right-to-left script run right to left.
    rightToLeftRow(group, (payload.options ?? []).map(option => option.label).join(" "));
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Answer options");
    const name = `lh-listening-${props.questionId}`;
    for (const option of shuffleOptions<ListeningOption>(payload.options ?? [], listeningOptionSeed(props.questionId))) {
      const label = document.createElement("label");
      label.className = "lh-listening-option";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = name;
      input.value = optionKey(option);
      const text = document.createElement("span");
      // Option texts in the app's reading font, as on its own cards.
      text.className = "lh-prose";
      text.textContent = option.label;
      // A label in the language's own script carries the language.
      answerText(text, option.label, payload.audio.language);
      label.append(input, text);
      group.append(label);
      radios.push(input);
      input.addEventListener("change", () => {
        if (!input.checked || !active) return;
        draft = { ...draft, choice: input.value };
        publish();
      });
    }
    root.append(group);
    // The app's Confidence slider on the picked answer, as on a quiz.
    const slot = document.createElement("div");
    slot.className = "lh-listening-confidence";
    root.append(slot);
    if (!props.signal.aborted) picker = ui.mountConfidencePicker(slot, pickerProps(), { signal: props.signal });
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
    dontKnow = dontKnowButton(document, () => {
      if (!active || !textarea || store.get(props.questionId).audioUnavailable) return;
      draft = draft.dontKnow ? { text: textarea.value } : { dontKnow: true };
      apply();
      publish();
    });
    const actions = document.createElement("div");
    actions.className = "lh-typed-actions";
    actions.append(dontKnow.button);
    root.append(actions);
  }

  function pickerProps(): PluginConfidencePickerProps {
    return {
      label: "Confidence", value: draft.confidence ?? DEFAULT_CONFIDENCE,
      // Nothing is picked once the audio is unavailable, so no confidence is sent.
      disabled: !active || store.get(props.questionId).audioUnavailable,
      onChange: value => {
        if (disposed || !active || store.get(props.questionId).audioUnavailable) return;
        draft = { ...draft, confidence: value };
        apply();
        publish();
      },
    };
  }

  const apply = () => {
    for (const radio of radios) { radio.checked = radio.value === draft.choice; radio.disabled = !active || store.get(props.questionId).audioUnavailable; }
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
    picker?.dispose();
    removeQuestion?.();
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish();
  }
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
      editorEntry(root, textarea ?? radios.find(radio => radio.checked) ?? radios[0])?.focus();
    },
    handleKeyDown: editorKeys(root, () => textarea ?? radios.find(radio => radio.checked) ?? radios[0]),
    dispose,
  };
}
