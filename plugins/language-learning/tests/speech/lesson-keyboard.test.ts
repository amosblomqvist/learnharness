import assert from "node:assert/strict";
import { test } from "node:test";
import { activate } from "../../src/speech/main.ts";
import { flush, newDocument, trackFocus } from "../repository/words-dom.ts";

const document = newDocument();
trackFocus(document);
// trackFocus stubs some element kinds; the answer box takes the same stub.
Object.defineProperty(Object.getPrototypeOf(document.createElement("textarea")), "focus", { configurable: true, writable: true, value: document.createElement("button").focus });

/** The frontend as it registers itself, on a fake host whose audio never arrives. */
async function frontend(showQuestions: "start" | "after_playback") {
  type Renderer = { id: string; mountQuestion(container: HTMLElement, props: unknown): void; mountAnswerEditor(container: HTMLElement, props: unknown): { focus(): void; handleKeyDown(key: string): string; dispose(): void } };
  const renderers = new Map<string, Renderer>();
  const off = () => () => {};
  const widget = () => ({ update() {}, dispose() {} });
  const ctx = {
    call: (operation: string) => operation.startsWith("synthesize") ? new Promise(() => {}) : Promise.resolve(operation === "get-status" ? { dialogue: { showQuestions } } : null),
    ui: {
      mountMarkdown: (root: HTMLElement, { text }: { text: string }) => { root.textContent = text; return widget(); },
      mountBadge: widget,
      mountConfidencePicker: (root: HTMLElement) => {
        const slider = Object.assign(root.ownerDocument.createElement("input"), { type: "range" });
        slider.setAttribute("aria-label", "Confidence");
        root.append(slider);
        return { update() {}, dispose() { slider.remove(); } };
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
  return node.getAttribute("data-testid") ?? node.getAttribute("aria-label") ?? node.getAttribute("placeholder") ?? (node.getAttribute("type") === "radio" ? "option" : node.textContent!);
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

const player = ["listening-play", "listening-rate-normal", "listening-slow"];
const listening = { audio: { text: "Una casa grande.", language: "es" }, correctAnswer: "A big house" };
const dialogue = { language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "¿Té?" }, { speaker: "B", text: "Sí." }],
  questions: [{ format: "choice", prompt: "What is offered?", options: [{ label: "Tea" }, { label: "Coffee" }], correctAnswer: "Tea" }, { format: "recall", prompt: "The reply?", correctAnswer: "Yes" }] };

test("Tab reaches the player of an open listening or dialogue card from its answer, and the card shows its question once", async () => {
  const choice = await card("listening", { ...listening, format: "choice", options: [{ label: "A big house" }, { label: "A small dog" }] });
  assert.deepEqual(choice.stops, ["option", "Confidence", ...player]);
  const recall = await card("listening", { ...listening, format: "recall" });
  assert.deepEqual(recall.stops, ["Your answer", "I don't know", ...player]);
  const talk = await card("listening-dialogue", dialogue);
  assert.deepEqual(talk.stops, ["option", "Confidence", "Answer in your own words", "I don't know", ...player]);
  for (const shown of [choice, recall, talk]) {
    assert.ok(shown.text.includes("The prompt."), "the editor shows the question");
    assert.equal(shown.duplicate, "", "the question slot stays empty");
    assert.equal(shown.left, 0, "disposing the editor takes the question with it");
  }
});

test("while a dialogue's questions wait for the first playback, the keyboard comes in at the player", async () => {
  const talk = await card("listening-dialogue", dialogue, "after_playback");
  assert.deepEqual(talk.stops, player);
});
