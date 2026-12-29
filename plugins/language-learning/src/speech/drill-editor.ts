/** The drill's editor and submitted card. Hear drills carry the player in the editor, as plugin problems have no
 * problem mount of their own. The spoken text is never shown here: the learner sees it when the drill concludes, in
 * the host's conclusion, which shows modelSolution. A dialogue plays with two voices. */
import type { JsonValue, PluginProblemEditorHandle, PluginSelectedProblemEditorProps, PluginSelectedProblemRenderer, PluginProblemSubmissionState } from "learnharness-plugin-api";
import { voicedLines, type DialoguePayload } from "./dialogue-contract.ts";
import type { LoadCachedDialogue, LoadDialogue } from "./dialogue-views.ts";
import { element } from "./dom.ts";
import { mountTypedDontKnow } from "./dont-know.ts";
import { mountLearnerText, mountSkippedAnswer, type LearnerAnswerUi } from "./answered-presentation.ts";
import { choiceEntries, mountSingleChoice, type OptionUi } from "./editor.ts";
import type { PlaybackRecord, PlaybackStore } from "./playback-state.ts";
import { audioGate, createOpenLatch, mountGatedAudio, type WhenOpen } from "./practice-audio.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import type { PlayerEnvironment } from "./audio-control.ts";
import { audioUnavailableNote, combine, mountBadge, mountOptionRecord, type ChoiceCardUi } from "./views.ts";
import { DRILL_TYPE_ID, FORM_TESTS, type DrillPayload, type DrillSubmission } from "../repository/questions/drill.ts";
import { ownDirection } from "../repository/page/words-nodes.ts";
import { editorEntry, editorKeys } from "./editor-keys.ts";

type Load = (text: string, language: string, options?: LoadOptions) => Promise<LoadedAudio>;
export type DrillDeps = { ui: ChoiceCardUi & OptionUi & LearnerAnswerUi; load: Load; loadDialogue: LoadDialogue; loadCached?(text: string, language: string): Promise<LoadedAudio | undefined>; loadCachedDialogue?: LoadCachedDialogue; store: PlaybackStore; environment?: PlayerEnvironment };

/** What a hear drill plays: one voice or a two-voice dialogue. Null for read and write drills. */
export type DrillAudioSource =
  | { kind: "voice"; text: string; language: string }
  | { kind: "dialogue"; language: string; lines: { text: string; voiceId: string }[] }
  | null;

export function drillAudioSource(payload: DrillPayload): DrillAudioSource {
  if (!FORM_TESTS[payload.form].audio) return null;
  if (payload.audio) return { kind: "voice", text: payload.audio.text, language: payload.audio.language };
  if (payload.dialogue) return { kind: "dialogue", language: payload.dialogue.language, lines: voicedLines(payload.dialogue as unknown as DialoguePayload) };
  return null;
}

type Draft = { choice?: string; text?: string; dontKnow?: true };

/** Adopt the host's value when it carries a choice, text or a press of "I don't know"; its echo of audio unavailable
 * keeps the draft. */
export function readDrillDraft(submission: PluginProblemSubmissionState, current: Draft): Draft {
  if (submission.status === "empty" || !submission.value || typeof submission.value !== "object" || Array.isArray(submission.value)) return current;
  const value = submission.value as Record<string, JsonValue>;
  if (typeof value.choice === "string") return { choice: value.choice };
  if (typeof value.text === "string") return { text: value.text };
  if (value.dontKnow === true) return { dontKnow: true };
  return current;
}

/** A read or write drill is ready once answered; a hear drill also needs one full playback, or Continue another way.
 * "I don't know" is an answer, with the same gate. */
export function drillState(payload: DrillPayload, draft: Draft, record: PlaybackRecord): PluginProblemSubmissionState {
  const test = FORM_TESTS[payload.form];
  const gate = test.audio ? audioGate(record) : null;
  if (gate?.unavailable) return { status: "ready", value: { status: "audio_unavailable" } };
  const audio: Record<string, JsonValue> = gate ? { playbackRates: gate.playbackRates } : {};
  const listened = !gate || gate.listened;
  if (draft.dontKnow) return { status: listened ? "ready" : "unready", value: { status: "answered", dontKnow: true, ...audio } };
  if (test.answer === "pick") {
    if (draft.choice === undefined) return { status: "empty" };
    return { status: listened ? "ready" : "unready", value: { status: "answered", choice: draft.choice, ...audio } };
  }
  const text = draft.text ?? "";
  if (text === "") return { status: "empty" };
  return { status: listened && /\S/.test(text) ? "ready" : "unready", value: { status: "answered", text, ...audio } };
}

/** The player for a hear drill: gated while open, a plain replay on the submitted card, which lets the open drill's
 * kept clip go. */
function mountDrillAudio(container: HTMLElement, source: Exclude<DrillAudioSource, null>, problemId: string, chatId: string, mode: "pending" | "replay", signal: AbortSignal, deps: DrillDeps, whenOpen?: WhenOpen): () => void {
  const load = (options?: LoadOptions): Promise<LoadedAudio> => source.kind === "voice" ? deps.load(source.text, source.language, options) : deps.loadDialogue(source.lines, source.language, options);
  const subject = source.kind === "dialogue" ? "dialogue" as const : "listening" as const;
  if (mode === "replay") deps.store.forgetClip(problemId);
  const loadCached = source.kind === "voice"
    ? deps.loadCached && (() => deps.loadCached!(source.text, source.language))
    : deps.loadCachedDialogue && (() => deps.loadCachedDialogue!(source.lines, source.language));
  return mountGatedAudio(container, { load, ...(loadCached ? { loadCached } : {}), subject, id: problemId, chatId, store: deps.store, ...(deps.environment ? { environment: deps.environment } : {}), ...(whenOpen ? { whenOpen } : {}) }, mode, signal);
}

export function mountDrillEditor(container: HTMLElement, props: PluginSelectedProblemEditorProps<DrillPayload>, deps: DrillDeps): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const payload = props.input.payload;
  const test = FORM_TESTS[payload.form];
  const source = drillAudioSource(payload);
  const root = element(document, "div", "lh-listening-editor");
  container.append(root);
  const cleanups: (() => void)[] = [() => root.remove()];
  const release = combine(cleanups);
  let disposed = false;
  let active = props.active;
  let draft = readDrillDraft(props.submission, {});
  let choices: ReturnType<typeof mountSingleChoice> | undefined;
  let textarea: HTMLTextAreaElement | undefined;
  let dontKnow: ReturnType<typeof mountTypedDontKnow> | undefined;
  /** The text typed before "I don't know" was pressed, given back when the press is undone. */
  let typed = draft.text ?? "";
  const record = () => deps.store.get(props.problemId);
  const unavailable = () => !!source && record().audioUnavailable;
  const publish = () => {
    if (disposed || props.signal.aborted) return;
    props.onChange(drillState(payload, draft, record()));
  };

  const latch = createOpenLatch(props.active);
  if (source) cleanups.push(mountDrillAudio(root, source, props.problemId, props.chatId, "pending", props.signal, deps, latch.whenOpen));
  if (test.answer === "pick") {
    const group = document.createElement("div");
    root.append(group);
    if (!props.signal.aborted) {
      const entries = choiceEntries(document, payload.options ?? [], props.problemId, option => option.label, "assign");
      choices = mountSingleChoice(group, deps.ui, "Answer options", entries, () => ({ ...draft, disabled: disposed || !active || unavailable() }), choice => {
        draft = { choice };
        apply();
        publish();
      }, props.signal, selected => {
        draft = selected ? { dontKnow: true } : {};
        apply();
        publish();
      });
      cleanups.push(choices.dispose);
    }
  } else {
    textarea = document.createElement("textarea");
    textarea.className = "lh-listening-recall";
    textarea.rows = 3;
    textarea.placeholder = "Type your answer";
    textarea.setAttribute("aria-label", "Your answer");
    ownDirection(textarea);
    textarea.addEventListener("input", () => { if (active && textarea && !draft.dontKnow) { draft = { text: textarea.value }; typed = textarea.value; publish(); } });
    root.append(textarea);
    dontKnow = mountTypedDontKnow(root, textarea, props.submitRowContainer, () => {
      if (!active || unavailable()) return;
      draft = draft.dontKnow ? { text: typed } : { dontKnow: true };
      apply();
      publish();
    });
    cleanups.push(dontKnow.dispose);
  }

  const apply = () => {
    const disabled = !active || unavailable();
    choices?.update();
    if (textarea) {
      if (!draft.dontKnow && textarea.value !== (draft.text ?? "")) textarea.value = draft.text ?? "";
      textarea.disabled = disabled || !!draft.dontKnow;
    }
    dontKnow?.set(!!draft.dontKnow, disabled);
  };
  if (source) cleanups.push(deps.store.subscribe(props.problemId, () => { apply(); publish(); }));
  apply();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    release();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(); }
  const preferred = () => textarea && draft.dontKnow ? dontKnow?.button : textarea ?? choices?.node;
  const optionStops = choices ? [choices] : [];
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      draft = readDrillDraft(next.submission, draft);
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

/** A submitted answer: the options with the pick marked, the typed text or "I don't know", and for hear drills a replay. No verdict
 * and no transcript: the practice agent concludes the drill. */
export function mountDrillSubmitted(container: HTMLElement, props: Parameters<NonNullable<PluginSelectedProblemRenderer<DrillPayload, DrillSubmission>["mountSubmitted"]>>[1], deps: DrillDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { submission, signal } = props;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  try {
    const body = element(document, "div", "lh-listening-answered");
    container.append(body);
    cleanups.push(() => body.remove());
    if (submission.status === "audio_unavailable") {
      cleanups.push(mountBadge(props.headerContainer ?? container, deps.ui, "audio unavailable", undefined, signal));
      body.append(audioUnavailableNote(document));
    } else {
      const payload = props.input.payload;
      if (FORM_TESTS[payload.form].answer === "pick") {
        const slot = document.createElement("div");
        body.append(slot);
        const result = props.processing && "result" in props.processing ? props.processing.result : undefined;
        const entries = choiceEntries(document, payload.options ?? [], props.problemId, option => option.label, { result });
        const rows = entries.map(({ row, value }) => ({ ...row, selected: "choice" in submission && value.trim() === submission.choice.trim() }));
        cleanups.push(mountOptionRecord(slot, deps.ui, "Answer options", rows, signal));
      }
      if ("dontKnow" in submission) cleanups.push(mountSkippedAnswer(body));
      else if ("text" in submission) cleanups.push(mountLearnerText(body, deps.ui, submission.text, signal));
    }
    const source = drillAudioSource(props.input.payload);
    if (source) {
      const footer = props.footerContainer ?? container;
      const replay = element(document, "div", "lh-listening-transcript");
      footer.append(replay);
      cleanups.push(() => replay.remove());
      cleanups.push(mountDrillAudio(replay, source, props.problemId, props.chatId, "replay", signal, deps));
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

export function drillRenderer(deps: DrillDeps): PluginSelectedProblemRenderer<DrillPayload, DrillSubmission> {
  return {
    id: DRILL_TYPE_ID,
    supportedContractVersions: [1],
    availability: "selected",
    mountSubmissionEditor: (container, props) => mountDrillEditor(container, props, deps),
    mountSubmitted: (container, props) => mountDrillSubmitted(container, props, deps),
  };
}
