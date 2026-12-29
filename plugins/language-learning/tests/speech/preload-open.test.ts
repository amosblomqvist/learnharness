// An open card sends its text to Text-to-speech only once the learner has had it open. The host mounts a card that is
// collapsed, or waiting for its reveal, with `active` false.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activate } from "../../src/speech/main.ts";
import { flush, newDocument } from "../repository/words-dom.ts";

type Handle = { update(next: object): void; dispose(): void };
type Renderer = { id: string; mountAnswerEditor?(container: HTMLElement, props: unknown): Handle; mountSubmissionEditor?(container: HTMLElement, props: unknown): Handle };

/** The frontend as it registers itself, on a fake host that lists the text of every request for audio. */
async function frontend() {
  const renderers = new Map<string, Renderer>();
  const sent: string[] = [];
  const off = () => () => {};
  const widget = () => ({ update() {}, dispose() {} });
  const register = (renderer: Renderer) => { renderers.set(renderer.id, renderer); return () => {}; };
  const ctx = {
    call: (operation: string, input: { text?: string; lines?: { text: string }[] }) => {
      if (operation.startsWith("synthesize")) { sent.push(input.text ?? input.lines!.map(line => line.text).join(" ")); return new Promise(() => {}); }
      return Promise.resolve(operation === "dictogloss-listens" ? { listens: 0 } : operation === "get-status" ? { dialogue: { showQuestions: "start" } } : null);
    },
    ui: { mountOptionList: widget, mountMarkdown: widget, mountBadge: widget, mountConfidencePicker: widget },
    registerQuestionRenderer: register, registerProblemRenderer: register,
    onNotification: off, onAppEvent: off, onResync: off, registerConcludeRenderer: off, registerToolRenderer: off,
    registerSelectionAction: off, registerAction: off, placeAction: off,
  };
  const deactivate = activate(ctx as never);
  await flush();
  return { renderers, sent, deactivate };
}

const cards = [
  { name: "a listening question", type: "listening", text: "Una casa grande.", payload: { audio: { text: "Una casa grande.", language: "es" }, correctAnswer: "A big house" } },
  { name: "a dialogue question", type: "listening-dialogue", text: "¿Té? Sí.", payload: { language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }],
    lines: [{ speaker: "A", text: "¿Té?" }, { speaker: "B", text: "Sí." }], questions: [{ format: "recall", prompt: "The reply?", correctAnswer: "Yes" }] } },
  { name: "a hear drill", type: "drill", text: "casa", payload: { form: "hear_type", audio: { text: "casa", language: "es" }, target: [], modelSolution: "casa" } },
  { name: "a dictogloss", type: "dictogloss", text: "Ana pidió un café.", payload: { target: [], passage: { text: "Ana pidió un café.", language: "es" }, modelSolution: "x" } },
];

for (const card of cards) {
  test(`${card.name} mounted collapsed or before its reveal sends nothing to Text-to-speech until it is open, then asks once`, async () => {
    const { renderers, sent, deactivate } = await frontend();
    const renderer = renderers.get(card.type)!;
    const editor = newDocument().createElement("div");
    const empty = { status: "empty" };
    const props = { chatId: "c1", questionId: `q-${card.type}`, problemId: `p-${card.type}`, contractVersion: 1, signal: new AbortController().signal, active: false,
      answer: empty, submission: empty, onChange() {}, input: { question: "?", statement: "?", payload: card.payload } };
    const handle = (renderer.mountAnswerEditor ?? renderer.mountSubmissionEditor)!(editor, props);
    await flush();
    handle.update({ active: false, answer: empty, submission: empty });
    await flush();
    assert.deepEqual(sent, [], "nothing while it is not open");
    handle.update({ active: true, answer: empty, submission: empty });
    await flush();
    assert.deepEqual(sent, [card.text], "asked for once it is open, so Play starts without a wait");
    handle.update({ active: false, answer: empty, submission: empty });
    handle.update({ active: true, answer: empty, submission: empty });
    await flush();
    assert.deepEqual(sent, [card.text], "and only once");
    handle.dispose();
    deactivate();
  });
}
