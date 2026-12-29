import assert from "node:assert/strict";
import { test } from "node:test";
import { mountDrillEditor } from "../../src/speech/drill-editor.ts";
import { activate } from "../../src/speech/main.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { flush, newDocument, trackFocus } from "../repository/words-dom.ts";
import { optionButtons, optionWidgets } from "../option-widgets.ts";

const document = newDocument();
trackFocus(document);

/** The frontend as it registers itself, on a fake host whose audio never arrives, or fails at once. */
async function frontend(showQuestions: "start" | "after_playback", audio: "waits" | "fails" = "waits") {
  type Renderer = { id: string; mountQuestion(container: HTMLElement, props: unknown): void; mountAnswerEditor(container: HTMLElement, props: unknown): { focus(): void; handleKeyDown(key: string): string; dispose(): void } };
  const renderers = new Map<string, Renderer>();
  const off = () => () => {};
  const widget = () => ({ update() {}, dispose() {} });
  const ctx = {
    call: (operation: string) => operation.startsWith("synthesize") ? (audio === "waits" ? new Promise(() => {}) : Promise.reject(new Error("No audio."))) : Promise.resolve(operation === "get-status" ? { dialogue: { showQuestions } } : null),
    ui: {
      ...optionWidgets,
      mountMarkdown: (root: HTMLElement, { text }: { text: string }) => { root.textContent = text; return widget(); },
      mountBadge: widget,
      mountConfidencePicker: (root: HTMLElement, props: { disabled?: boolean }) => {
        const slider = Object.assign(root.ownerDocument.createElement("input"), { type: "range", disabled: !!props.disabled });
        slider.setAttribute("aria-label", "Confidence");
        root.append(slider);
        return { update(next: { disabled?: boolean }) { slider.disabled = !!next.disabled; }, dispose() { slider.remove(); } };
      },
    },
    registerQuestionRenderer: (renderer: Renderer) => { renderers.set(renderer.id, renderer); return () => {}; },
    onNotification: off, onAppEvent: off, onResync: off, registerProblemRenderer: off, registerConcludeRenderer: off, registerToolRenderer: off,
    registerSelectionAction: off, registerAction: off, placeAction: off,
  };
  const deactivate = activate(ctx as never);
  await flush();
  return { renderers, deactivate };
}

const name = () => {
  const node = document.activeElement as HTMLElement;
  if (node.hasAttribute("data-test-option")) return `option: ${node.closest("[role=radiogroup]")?.getAttribute("aria-label")}`;
  return node.getAttribute("data-testid") ?? node.getAttribute("aria-label") ?? node.getAttribute("placeholder") ?? node.textContent!;
};

/** Mounts an open card as the host does (its question slot, then its editor) and Tabs through the editor. */
async function card(typeId: string, payload: object, showQuestions: "start" | "after_playback" = "start") {
  const { renderers, deactivate } = await frontend(showQuestions);
  const renderer = renderers.get(typeId)!;
  const question = document.createElement("div"), editor = document.createElement("div");
  document.body.append(question, editor);
  const props = { chatId: "c1", questionId: `q-${typeId}`, contractVersion: 1, signal: new AbortController().signal, active: true, answer: { status: "empty" }, onChange() {},
    input: { question: "The prompt.", payload } };
  renderer.mountQuestion(question, props);
  const handle = renderer.mountAnswerEditor(editor, props);
  handle.focus();
  const stops = [name()];
  while (stops.length < 20 && handle.handleKeyDown("Tab") === "handled") stops.push(name());
  const text = editor.textContent!;
  const duplicate = question.textContent;
  handle.dispose();
  const left = editor.children.length;
  question.remove(); editor.remove(); deactivate();
  return { stops, text, duplicate, left };
}

const player = ["listening-play", "listening-rate-normal", "listening-slow", "listening-regenerate"];
const listening = { audio: { text: "Una casa grande.", language: "es" }, correctAnswer: "A big house" };
const dialogue = { language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "¿Té?" }, { speaker: "B", text: "Sí." }],
  questions: [{ format: "choice", prompt: "What is offered?", options: [{ label: "Tea" }, { label: "Coffee" }], correctAnswer: "Tea" }, { format: "recall", prompt: "The reply?", correctAnswer: "Yes" }] };

test("Tab reaches the player of an open listening or dialogue card from its answer, and the card shows its question once", async () => {
  const choice = await card("listening", { ...listening, format: "choice", options: [{ label: "A big house" }, { label: "A small dog" }] });
  assert.deepEqual(choice.stops, ["option: Answer options", ...player]);
  const recall = await card("listening", { ...listening, format: "recall" });
  assert.deepEqual(recall.stops, ["Your answer", ...player]);
  const talk = await card("listening-dialogue", dialogue);
  assert.deepEqual(talk.stops, ["option: What is offered?", "Answer in your own words", "I don't know", ...player]);
  for (const shown of [choice, recall, talk]) {
    assert.ok(shown.text.includes("The prompt."), "the editor shows the question");
    assert.equal(shown.duplicate, "", "the question slot stays empty");
    assert.equal(shown.left, 0, "disposing the editor takes the question with it");
  }
});

test("Tab from any row treats a dialogue option list as one stop, then reaches the next option list and the player", async () => {
  const payload = { ...dialogue, questions: [dialogue.questions[0], { ...dialogue.questions[0], prompt: "What comes next?" }] };
  const { editor, handle, close } = await open("listening-dialogue", payload);
  optionButtons(editor)[1]!.focus();
  assert.equal(handle.handleKeyDown("Tab"), "handled");
  assert.equal(name(), "option: What comes next?");
  assert.equal(handle.handleKeyDown("Tab"), "handled");
  assert.equal(name(), player[0]);
  assert.equal(handle.handleKeyDown("Enter"), "handled", "Enter can press a walked player control");
  close();
});

test("while a dialogue's questions wait for the first playback, the keyboard comes in at the player", async () => {
  const talk = await card("listening-dialogue", dialogue, "after_playback");
  assert.deepEqual(talk.stops, player);
});

/** Where the keyboard is after the host takes it away (its own fields) and Tabs back in, then everywhere Tab goes. */
function cameBack(handle: { focus(): void; handleKeyDown?(key: "Tab"): string }) {
  document.body.focus();
  handle.focus();
  const stops = [name()];
  while (stops.length < 20 && handle.handleKeyDown!("Tab") === "handled") stops.push(name());
  return stops;
}
const click = (root: HTMLElement, text: string) => {
  const button = [...root.querySelectorAll("button")].find(node => node.textContent === text);
  assert.ok(button, `${text} is shown`);
  button.dispatchEvent(new document.defaultView!.Event("click"));
};

async function open(typeId: string, payload: object, answer: object = { status: "empty" }, audio: "waits" | "fails" = "waits") {
  const { renderers, deactivate } = await frontend("start", audio);
  const editor = document.createElement("div");
  document.body.append(editor);
  const handle = renderers.get(typeId)!.mountAnswerEditor(editor, { chatId: "c1", questionId: `q-${typeId}`, contractVersion: 1, signal: new AbortController().signal, active: true, answer, onChange() {},
    input: { question: "The prompt.", payload } });
  await flush();
  return { editor, handle, close: () => { handle.dispose(); editor.remove(); deactivate(); } };
}

test("with \"I don't know\" pressed before the audio played, Tab still reaches the player", async () => {
  const recallFirst = { ...dialogue, questions: [dialogue.questions[1], dialogue.questions[0]] };
  const cases = [
    { typeId: "listening", payload: { ...listening, format: "recall" }, stops: ["I don't know", ...player], restored: { status: "unready", value: { status: "answered", dontKnow: true, playbackRates: [] } } },
    { typeId: "listening-dialogue", payload: recallFirst, stops: [...player, "I don't know", "option: What is offered?"],
      restored: { status: "unready", value: { status: "answered", answers: [{ dontKnow: true }, {}], playback: { playbackRates: [], lineReplays: [] } } } },
  ];
  for (const { typeId, payload, stops, restored } of cases) {
    const pressed = await open(typeId, payload);
    click(pressed.editor, "I don't know");
    assert.deepEqual(cameBack(pressed.handle), stops, `${typeId}: "I don't know" pressed`);
    pressed.close();
    const reloaded = await open(typeId, payload, restored);
    assert.deepEqual(cameBack(reloaded.handle), stops, `${typeId}: a saved draft restored`);
    reloaded.close();
  }
});

test("after Continue another way locks every answer, the keyboard still comes back in", async () => {
  const { editor, handle, close } = await open("listening-dialogue", dialogue, { status: "empty" }, "fails");
  for (let i = 0; i < 2; i++) { click(editor, ""); await flush(); }
  click(editor, "Continue another way");
  assert.deepEqual(cameBack(handle), player.slice(0, -1), "Regenerate is not a stop once audio was given up");
  close();
});

test("a hear drill with the dashed row selected still reaches the player from the list", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const handle = mountDrillEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" }, onChange() {},
    input: { statement: "Pick.", payload: { form: "hear_pick", target: [{ id: 1 }], audio: { text: "vecino", language: "es" }, options: [{ label: "neighbour" }, { label: "window" }], correctAnswer: "neighbour" } } } as never,
    { ui: { ...optionWidgets, mountBadge: () => ({ update() {}, dispose() {} }), mountMarkdown: () => ({ update() {}, dispose() {} }) } as never, store: createPlaybackStore(),
      load: () => new Promise(() => {}), loadDialogue: () => new Promise(() => {}) });
  click(container, "I don't know");
  handle.focus?.();
  assert.equal(document.activeElement?.textContent, "I don't know");
  assert.deepEqual(cameBack(handle), ["option: Answer options", ...player]);
  handle.dispose();
  container.remove();
});

test("a typed hear drill with \"I don't know\" beside Submit still reaches the player, pressed or restored", async () => {
  for (const submission of [{ status: "empty" }, { status: "unready", value: { status: "answered", dontKnow: true, playbackRates: [] } }]) {
    const container = document.createElement("div"), row = document.createElement("div");
    document.body.append(container, row);
    const handle = mountDrillEditor(container, { chatId: "c1", problemId: "p2", contractVersion: 1, signal: new AbortController().signal, active: true, submission, onChange() {}, submitRowContainer: row,
      input: { statement: "Type.", payload: { form: "hear_type", target: [{ id: 1 }], audio: { text: "vecino", language: "es" }, correctAnswer: "vecino" } } } as never,
      { ui: { ...optionWidgets, mountBadge: () => ({ update() {}, dispose() {} }), mountMarkdown: () => ({ update() {}, dispose() {} }) } as never, store: createPlaybackStore(),
        load: () => new Promise(() => {}), loadDialogue: () => new Promise(() => {}) });
    if (submission.status === "empty") click(row, "I don't know");
    assert.equal(row.querySelector("button")?.getAttribute("aria-pressed"), "true", submission.status);
    assert.deepEqual(cameBack(handle as never), ["I don't know", ...player], submission.status);
    handle.dispose();
    container.remove(); row.remove();
  }
});
