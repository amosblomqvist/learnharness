/** The plugin's question cards follow the app's font rule. Content (option texts, prompts, transcript lines,
 * answers, scene lines, the turn, the answer boxes) carries the app's reading-font classes, .lh-prose and .lh-input;
 * labels, tags and buttons carry neither, so they stay in the base font like the app's own cards. */
import type { EditorProps } from "../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { ListeningPayload } from "../../src/speech/contract.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { answerWidgets, optionWidgets } from "../option-widgets.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { mountTypedAnswered, mountTypedEditor } from "../../src/repository/cards/typed-views.ts";
import { mountSceneAnswered, mountSceneEditor, mountSceneQuestion } from "../../src/repository/cards/scene-views.ts";
import type { ScenePayload } from "../../src/repository/questions/correction-scene.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const ui = { ...optionWidgets, ...answerWidgets, mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never;
const pickers = { ...optionWidgets, mountConfidencePicker: () => ({ update() {}, focus() {}, dispose() {} }) };
const display: DisplaySettings = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} };
const load = async () => { throw new Error("no audio in tests"); };
const base = (payload: unknown) => ({ input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal });
const editor = (payload: unknown) => ({ ...base(payload), active: true, answer: { status: "empty" }, onChange() {} }) as unknown as EditorProps<never>;
const prose = (root: HTMLElement, selector: string) => [...root.querySelectorAll(selector)].map(node => node.classList.contains("lh-prose"));
const PLAIN = "button, .lh-scene-bubble__who, .lh-scene-turn__label, .lh-listening-transcript__label, .lh-skipped-answer, .lh-listening-dialogue-line__role";

function noReadingFontOnLabels(root: HTMLElement) {
  for (const node of root.querySelectorAll(PLAIN)) assert.ok(!node.classList.contains("lh-prose") && !node.closest(".lh-prose"), `${node.className}: base font`);
}

const choice: ListeningPayload = { target: [], audio: { text: "¿Quieres café?", language: "es" }, format: "choice", options: [{ label: "Sí" }, { label: "No" }], correctAnswer: "Sí" };
const dialogue = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Hola" }],
  questions: [{ format: "choice", prompt: "One?", options: [{ label: "x" }, { label: "y" }], correctAnswer: "x" }, { format: "recall", prompt: "Two?", correctAnswer: "z" }] } as DialoguePayload;

test("listening and dialogue cards: option texts, prompts, answers and transcript lines in the reading font; answer boxes in its input style", () => {
  const listening = document.createElement("div");
  mountAnswerEditor(listening, editor(choice), createPlaybackStore(), pickers);
  assert.deepEqual(prose(listening, "[data-test-option] > span"), [true, true]);
  const recall = document.createElement("div");
  mountAnswerEditor(recall, editor({ ...choice, format: "recall", options: undefined }), createPlaybackStore(), pickers);
  assert.ok(recall.querySelector("textarea")!.classList.contains("lh-input"));
  const dialogueRoot = document.createElement("div");
  mountDialogueEditor(dialogueRoot, editor(dialogue), createPlaybackStore(), display, pickers);
  assert.deepEqual(prose(dialogueRoot, ".lh-listening-dialogue-question__prompt"), [true, true]);
  assert.deepEqual(prose(dialogueRoot, "[data-test-option] > span"), [true, true]);
  assert.ok(dialogueRoot.querySelector("textarea")!.classList.contains("lh-input"));
  noReadingFontOnLabels(dialogueRoot);
  const answered = document.createElement("div");
  mountAnswered(answered, { ...base(choice), answer: { status: "answered", choice: "Sí", playbackRates: [1] } } as never, { ui, load, store: createPlaybackStore() });
  assert.deepEqual(prose(answered, "[data-test-answered] > span"), [true, true]);
  assert.deepEqual(prose(answered, ".lh-listening-transcript__text"), [true]);
  noReadingFontOnLabels(answered);
  const dialogueAnswered = document.createElement("div");
  mountDialogueAnswered(dialogueAnswered, { ...base(dialogue), answer: { status: "answered", answers: [{ choice: "x", confidence: 50 }, { text: "zz" }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui, load, store: createPlaybackStore() });
  assert.deepEqual(prose(dialogueAnswered, ".lh-listening-dialogue-question__prompt"), [true, true]);
  assert.equal(dialogueAnswered.querySelector("[data-test-learner-answer]")?.textContent, "zz", "the host gives learner text its font");
  assert.deepEqual(prose(dialogueAnswered, ".lh-listening-dialogue-line__text"), [true, true]);
  noReadingFontOnLabels(dialogueAnswered);
});

const scene: ScenePayload = {
  moment: "unnatural", target: [{ form: "café" }], language: "es", setting: "You are in a bar.",
  learnerLine: { kind: "wrote", text: "Quiero un café.", awkwardPart: "Quiero" }, learnerLineAt: 2,
  speakers: [{ role: "Camarero" }], lines: [{ speaker: "Camarero", text: "¡Hola!" }, { speaker: "Camarero", text: "¿Qué toma?" }, { speaker: "Camarero", text: "¿Me pone un café?", naturalPart: "¿Me pone un café?", why: "." }, { speaker: "Camarero", text: "¿Y su amiga?" }],
  naturalForms: ["¿Me pone un café?"], turn: "Pide un té.", correctAnswer: "¿Me pone un té?", explanation: ".",
};

test("typed and scene cards: lines, the turn, the reply and the answer box in the reading font; tags, labels and buttons in the base font", () => {
  const typed = document.createElement("div");
  mountTypedEditor(typed, editor({ kind: "construction", target: [], correctAnswer: "x", explanation: "." }));
  assert.ok(typed.querySelector("textarea")!.classList.contains("lh-input"));
  mountTypedAnswered(typed, { ...base({ kind: "construction", target: [], correctAnswer: "x", explanation: "." }), answer: { text: "y" } } as never, ui);
  assert.equal(typed.querySelector("[data-test-learner-answer]")?.textContent, "y", "the host gives learner text its font");
  noReadingFontOnLabels(typed);
  const open = document.createElement("div");
  mountSceneQuestion(open, base(scene) as never, { ui } as never);
  mountSceneEditor(open, editor(scene));
  assert.ok(prose(open, ".lh-scene-bubble__text").every(Boolean));
  assert.deepEqual(prose(open, ".lh-scene-turn__text"), [true]);
  noReadingFontOnLabels(open);
  const done = document.createElement("div");
  mountSceneAnswered(done, { ...base(scene), answer: { dontKnow: true } } as never, { ui } as never);
  assert.equal(done.querySelector(".lh-typed-dont-know")!.classList.contains("lh-prose"), false, "I don't know stays in the base font, as on the app's quiz");
});

test("the plugin's own styles leave the font of content to the app's classes, and the scene's title is no longer an uppercase label", () => {
  const scenes = readFileSync(new URL("../../src/repository/styles.css", import.meta.url), "utf8");
  const listening = readFileSync(new URL("../../src/speech/styles.css", import.meta.url), "utf8");
  const rule = (css: string, selector: string) => css.split("\n").find(line => line.startsWith(`${selector} {`)) ?? "";
  assert.doesNotMatch(rule(scenes, ".lh-scene__title"), /uppercase|font-size/);
  assert.match(rule(scenes, ".lh-scene__title"), /font-weight: 500/, "like the app's question line");
  assert.doesNotMatch(rule(scenes, ".lh-scene-bubble__text"), /font/);
  const recall = listening.slice(listening.indexOf(".lh-listening-recall {"), listening.indexOf("}", listening.indexOf(".lh-listening-recall {")));
  assert.doesNotMatch(recall, /font:|font-size|line-height/);
});
