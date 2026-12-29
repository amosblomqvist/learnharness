/** The correction scene's card without audio: the bubbles, their tags, the marked pair and the why line, the reply
 * box in the scene, and the answered scene with the reply as a bubble. */
import type { EditorProps, MountContext } from "../../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PluginQuestionAnswerState } from "learnharness-plugin-api";
import type { SceneAnswer, ScenePayload } from "../../../src/repository/questions/correction-scene.ts";
import { mountSceneAnswered, mountSceneEditor, mountSceneQuestion } from "../../../src/repository/cards/scene-views.ts";
import type { AnsweredContext } from "../../../src/speech/views.ts";
import { answerParts, answerWidgets } from "../../option-widgets.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const ui = { ...answerWidgets, mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }) } as never;

const unnatural: ScenePayload = {
  moment: "unnatural", target: [{ form: "Verzögerung" }], language: "de", setting: "You work at a garage.",
  learnerLine: { kind: "wrote", text: "Die Reparatur hatte eine Verzögerung.", awkwardPart: "hatte eine Verzögerung" },
  learnerLineAt: 1,
  speakers: [{ role: "Chefin" }, { role: "Mechaniker" }],
  lines: [
    { speaker: "Chefin", text: "Und, ist der Wagen fertig?" },
    { speaker: "Mechaniker", text: "Ja, bei der Reparatur kommt es zu einer Verzögerung.", naturalPart: "kommt es zu einer Verzögerung", why: "Natives say es kommt zu einer Verzögerung." },
    { speaker: "Chefin", text: "Und beim Kombi?" },
  ],
  naturalForms: ["es kommt zu einer Verzögerung"],
  turn: "Antworte der Chefin: Auch beim Kombi dauert es länger.",
  correctAnswer: "Auch beim Kombi kommt es zu einer Verzögerung.",
  alsoAccepted: ["Beim Kombi kommt es auch zu einer Verzögerung."],
  explanation: "es kommt zu einer Verzögerung.",
};
const unknownWord: ScenePayload = {
  ...unnatural, moment: "unknown_word", learnerLine: { kind: "written_for", text: "Vorfall? Was bedeutet das?" }, learnerLineAt: 0,
  speakers: [{ role: "Kollegin" }],
  lines: [{ speaker: "Kollegin", text: "Ein Vorfall ist etwas Unangenehmes.", naturalPart: "Vorfall", why: "der Vorfall: incident." }, { speaker: "Kollegin", text: "Und heute?" }],
  alsoAccepted: [],
};

const base = (payload: ScenePayload) => ({ input: { question: "In der Werkstatt", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal });
const bubbles = (root: HTMLElement) => [...root.querySelectorAll(".lh-scene-bubble")] as HTMLElement[];
const tagOf = (bubble: HTMLElement) => bubble.querySelector(".lh-scene-bubble__who")!.textContent;
const textOf = (bubble: HTMLElement) => bubble.querySelector(".lh-scene-bubble__text")!.textContent;

test("the open scene shows its place as title and every bubble in order, the learner's line where learnerLineAt puts it, tagged You wrote", () => {
  const root = document.createElement("div");
  const dispose = mountSceneQuestion(root, base(unnatural) as MountContext<ScenePayload>, { ui });
  assert.equal(root.querySelector(".lh-scene__title")!.textContent, "In der Werkstatt");
  const setting = root.querySelector(".lh-scene__setting")!;
  assert.equal(setting.textContent, "You work at a garage.", "the setting, under the title");
  assert.equal(setting.previousElementSibling, root.querySelector(".lh-scene__title"));
  assert.ok(setting.compareDocumentPosition(root.querySelector(".lh-scene__bubbles")!) & 4, "above the bubbles");
  const all = bubbles(root);
  assert.deepEqual(all.map(tagOf), ["Chefin", "You wrote", "Mechaniker", "Chefin"]);
  assert.deepEqual(all.map(textOf), ["Und, ist der Wagen fertig?", "Die Reparatur hatte eine Verzögerung.", "Ja, bei der Reparatur kommt es zu einer Verzögerung.", "Und beim Kombi?"]);
  assert.ok(all[1]!.classList.contains("lh-scene-bubble--me"));
  assert.equal(all[1]!.querySelector(".lh-scene-mark--awkward")!.textContent, "hatte eine Verzögerung", "the awkward part is marked");
  assert.equal(all[2]!.querySelector(".lh-scene-mark--natural")!.textContent, "kommt es zu einer Verzögerung", "the natural part is marked, as its pair");
  assert.equal(all[2]!.querySelector(".lh-scene-bubble__why")!.textContent, "Natives say es kommt zu einer Verzögerung.", "the why line shows on open");
  assert.equal(all[3]!.querySelector(".lh-scene-mark"), null, "the cue has no mark");
  for (const bubble of all) assert.equal(bubble.querySelector(".lh-scene-bubble__text")!.getAttribute("lang"), "de");
  assert.ok(!root.textContent!.includes(unnatural.correctAnswer), "the committed reply stays hidden");
  dispose();
  assert.equal(root.children.length, 0);
});

test("a line written for the learner is tagged Written for you and has no awkward mark", () => {
  const root = document.createElement("div");
  mountSceneQuestion(root, base(unknownWord) as MountContext<ScenePayload>, { ui });
  const all = bubbles(root);
  assert.deepEqual(all.map(tagOf), ["Written for you", "Kollegin", "Kollegin"]);
  assert.equal(all[0]!.querySelector(".lh-scene-mark"), null);
  assert.equal(all[1]!.querySelector(".lh-scene-mark--natural")!.textContent, "Vorfall");
});

test("the reply box sits in the scene under Your turn and the tutor's turn, with I don't know", () => {
  const root = document.createElement("div");
  const states: PluginQuestionAnswerState[] = [];
  const submitRowContainer = document.createElement("div");
  const props = { ...base(unnatural), submitRowContainer, active: true, answer: { status: "empty" }, onChange: (state: PluginQuestionAnswerState) => states.push(state), mountConfidence() { throw new Error("no confidence on a typed reply"); } };
  const handle = mountSceneEditor(root, props as unknown as EditorProps<ScenePayload>);
  assert.equal(root.querySelector(".lh-scene-turn__label")!.textContent, "Your turn");
  assert.equal(root.querySelector(".lh-scene-turn__text")!.textContent, unnatural.turn);
  const textarea = root.querySelector("textarea")!;
  assert.equal(textarea.placeholder, "Type your answer…");
  textarea.value = "Auch beim Kombi.";
  textarea.dispatchEvent(new document.defaultView!.Event("input"));
  assert.deepEqual(states.at(-1), { status: "ready", value: { text: "Auch beim Kombi." } });
  const dontKnow = submitRowContainer.querySelector("button")!;
  assert.equal(dontKnow.textContent, "I don't know");
  assert.equal(root.querySelector("button"), null, "the host's submit row owns the toggle");
  dontKnow.click();
  assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
  handle.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(submitRowContainer.childElementCount, 0);
});

function answered(payload: ScenePayload, answer: SceneAnswer) {
  const root = document.createElement("div");
  const footer = document.createElement("div");
  mountSceneAnswered(root, { ...base(payload), answer, footerContainer: footer } as unknown as AnsweredContext<ScenePayload, SceneAnswer>, { ui });
  return { root, footer };
}

test("the answered scene keeps every bubble and adds the reply as a bubble tagged Your reply, then the answer, the other answers and why", () => {
  const { root, footer } = answered(unnatural, { text: "Auch beim Kombi kommt es zu einer Verzögerung." });
  const all = bubbles(root);
  assert.deepEqual(all.map(tagOf), ["Chefin", "You wrote", "Mechaniker", "Chefin", "Your reply"]);
  assert.equal(textOf(all[4]!), "Auch beim Kombi kommt es zu einer Verzögerung.");
  assert.ok(all[4]!.classList.contains("lh-scene-bubble--me"));
  assert.ok(all[2]!.querySelector(".lh-scene-bubble__why"), "the why line stays");
  assert.equal(root.querySelector(".lh-scene__audio")?.nextElementSibling, root.querySelector(".lh-scene__bubbles"));
  assert.equal(root.querySelector("[data-test-disclosure]"), null);
  assert.equal(footer.querySelector("[data-test-disclosure]")?.getAttribute("data-test-disclosure"), "Answer");
  assert.deepEqual(answerParts(footer), [["", unnatural.correctAnswer], ["Also accepted", unnatural.alsoAccepted![0]], ["Why", unnatural.explanation]]);
});

test("an I don't know reply shows as that press, and Also accepted only when given", () => {
  const { root, footer } = answered(unknownWord, { dontKnow: true });
  const reply = bubbles(root).at(-1)!;
  assert.equal(tagOf(reply), "Your reply");
  assert.equal(textOf(reply), "I don't know");
  assert.deepEqual(answerParts(footer), [["", unknownWord.correctAnswer], ["Why", unknownWord.explanation]]);
});
