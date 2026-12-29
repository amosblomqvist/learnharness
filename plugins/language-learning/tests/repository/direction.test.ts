import assert from "node:assert/strict";
import { it } from "node:test";
import { mountHingeEditor, mountHingeSubmitted } from "../../src/repository/cards/hinge-card.ts";
import { mountStoryEditor, mountStorySubmitted } from "../../src/repository/cards/story-card.ts";
import { mountDictoglossSubmitted, type DictoglossDeps } from "../../src/speech/dictogloss-card.ts";
import { mountTypedAnswered, mountTypedEditor } from "../../src/repository/cards/typed-views.ts";
import { mountSceneAnswered, mountSceneEditor } from "../../src/repository/cards/scene-views.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered, mountDialogueQuestion } from "../../src/speech/dialogue-views.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDrillEditor, mountDrillSubmitted } from "../../src/speech/drill-editor.ts";
import { mountSummary } from "../../src/repository/cards/summary-view.ts";
import type { DrillPayload } from "../../src/repository/questions/drill.ts";
import { mountDialogueEditor } from "../../src/speech/dialogue-editor.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { textDirection } from "../../src/repository/page/words-nodes.ts";
import type { HingePayload } from "../../src/repository/questions/hinge-reading.ts";
import { flush, mountDisclosure, newDocument } from "./words-dom.ts";
import { answerWidgets, optionWidgets } from "../option-widgets.ts";

// Text in the language being learned carries its language and its own direction; the
// English labels around it carry neither. Synthetic Arabic data.
const tokens = (words: string) => words.split(" ").map(w => (/\p{L}/u.test(w) ? { w, pronunciation: "x", meaning: "m" } : { w }));
const HINGE: HingePayload = {
  target: [{ form: "كتاب", meaning: "book" }], language: "ar",
  text: [tokens("عندي كتاب جديد ."), tokens("هو كبير .")],
  questions: [{ sentence: 1, question: "What is new?", options: [{ label: "A book" }, { label: "A pen" }], correctAnswer: "A book" }],
} as never;
const pickers = { ...optionWidgets, mountConfidencePicker: () => ({ update() {}, focus() {}, dispose() {} }) };
const base = { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal };
const unmarked = (node: Element | null) => [node?.getAttribute("lang") ?? null, node?.getAttribute("dir") ?? null];

it("textDirection reads the first letter: rtl for Arabic and Hebrew, ltr for any other", () => {
  assert.equal(textDirection("عندي كتاب"), "rtl");
  assert.equal(textDirection("שלום"), "rtl");
  assert.equal(textDirection("123 كتاب"), "rtl", "digits are not letters");
  assert.equal(textDirection("Hallo كتاب"), "ltr");
  assert.equal(textDirection("我们"), "ltr");
});

it("the hinge card: the text runs in the text's direction with its language, the meaning line and the submitted sentence carry them too, and the labels carry neither", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const call = async (op: string) => (op === "practice-progress" ? { answered: [], spans: [{ sentence: 1, tokens: [1] }] } : op === "word-meanings" ? { words: {} } : {});
  mountHingeEditor(container, { ...base, active: true, submission: { status: "empty" }, input: { statement: "Read.", payload: { ...HINGE, modelSolution: "x" } }, onChange() {} } as never, { ui: optionWidgets as never, call });
  await flush();
  const text = container.querySelector(".lh-hinge__text")!;
  assert.deepEqual([text.getAttribute("lang"), text.getAttribute("dir")], ["ar", "rtl"]);
  assert.deepEqual(unmarked(container.querySelector(".lh-hinge__heading")), [null, null], "an English label");
  assert.deepEqual(unmarked(container.querySelector(".lh-hinge__question")), [null, null]);
  const word = [...container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")].find(b => b.dataset.word === "جديد")!;
  word.dispatchEvent(new document.defaultView!.Event("click"));
  await flush();
  const meaning = container.querySelector(".lh-hinge__meaning")!;
  assert.deepEqual([meaning.getAttribute("lang"), meaning.getAttribute("dir")], ["ar", "auto"]);

  const done = newDocument().createElement("div");
  mountHingeSubmitted(done, { ...base, input: { statement: "?", payload: { ...HINGE, modelSolution: "x" } }, submission: { status: "answered", question: 1, choice: "A book", tapped: [] },
    processing: { result: { question: 1, word: "كتاب", correct: true, lookedUp: false } } } as never, { ui: { ...optionWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never, call });
  await flush();
  done.querySelector<HTMLButtonElement>(".host-disclosure")!.click();
  assert.deepEqual(unmarked(done.querySelector(".lh-hinge__text")), ["ar", "rtl"], "the reopened text follows the composer");
  const shown = done.querySelector(".lh-hinge__shown")!;
  assert.deepEqual([shown.getAttribute("lang"), shown.getAttribute("dir")], ["ar", "rtl"]);
  const wordLine = done.querySelector(".lh-hinge__wordline")!;
  assert.deepEqual([wordLine.getAttribute("lang"), wordLine.getAttribute("dir")], ["ar", "auto"]);
});

it("the story card: the story runs in its own direction, and so does every line of it; the cue, the box and the submitted sentence take their own direction; the labels take none", () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const payload = { target: [{ form: "كتاب", meaning: "book" }], form: "own_sentence", cue: "كتاب", story: [{ by: "tutor", text: "ذهب أحمد إلى السوق." }, { by: "learner", text: "اشترى قلما." }],
    line: "ثم عاد إلى البيت.", start: "قرأ" };
  mountStoryEditor(container, { ...base, active: true, submission: { status: "empty" }, input: { statement: "Go on.", payload: { ...payload, modelSolution: "x" } }, onChange() {} } as never);
  assert.equal(container.querySelector(".lh-story__text")!.getAttribute("dir"), "rtl");
  assert.deepEqual([...container.querySelectorAll(".lh-story__said")].map(node => node.getAttribute("dir")), ["rtl", "rtl", "rtl"]);
  assert.equal(container.querySelector(".lh-story__chip")!.getAttribute("dir"), "auto");
  assert.equal(container.querySelector("textarea")!.getAttribute("dir"), "auto");
  assert.deepEqual(unmarked(container.querySelector(".lh-story__task")), [null, null]);
  assert.deepEqual(unmarked(container.querySelector(".lh-story__who")), [null, null]);
  const done = newDocument().createElement("div");
  mountStorySubmitted(done, { ...base, input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission: { status: "answered", text: "عندي كتاب.", startShown: false } } as never, { ui: { ...answerWidgets, mountDisclosure } as never });
  assert.equal(done.querySelector("[data-test-learner-answer]")!.getAttribute("dir"), "auto");
});

it("the story card learns the chat's language from the backend: the lines and an own_sentence cue carry it, a line that starts with a Latin name in a right-to-left story still runs right to left, and the submitted card's word line carries it; a left-to-right story's lines keep their own direction", async () => {
  const mountStory = (payload: object, language: string) => {
    const container = newDocument().createElement("div");
    const calls: [string, unknown][] = [];
    const call = async (op: string, input?: unknown) => { calls.push([op, input]); return op === "chat-language" ? { language } : op === "story-lines" ? { lines: [] } : {}; };
    mountStoryEditor(container, { ...base, active: true, submission: { status: "empty" }, input: { statement: "Go on.", payload: { ...payload, modelSolution: "x" } }, onChange() {} } as never, { call });
    return { container, calls };
  };
  const arabic = { target: [{ form: "كتاب", meaning: "book" }], form: "own_sentence", cue: "كتاب", story: [{ by: "tutor", text: "ذهب أحمد إلى السوق." }, { by: "learner", text: "Tom اشترى قلما." }],
    line: "ثم عاد إلى البيت.", start: "قرأ" };
  const ar = mountStory(arabic, "ar");
  await flush();
  assert.deepEqual(ar.calls.find(([op]) => op === "chat-language")?.[1], { chatId: "c1" });
  const lines = [...ar.container.querySelectorAll(".lh-story__said")];
  assert.deepEqual(lines.map(node => [node.getAttribute("lang"), node.getAttribute("dir")]), [["ar", "rtl"], ["ar", "rtl"], ["ar", "rtl"]], "the \"Tom …\" line runs right to left too");
  assert.deepEqual(unmarked(ar.container.querySelector(".lh-story__text")), [null, "rtl"], "the list keeps no language: its labels are English");
  assert.deepEqual([ar.container.querySelector(".lh-story__chip")!.getAttribute("lang"), ar.container.querySelector(".lh-story__chip")!.getAttribute("dir")], ["ar", "auto"], "an own_sentence cue is the word");
  const cued = mountStory({ ...arabic, form: "write_cued", cue: "a book" }, "ar");
  await flush();
  assert.deepEqual(unmarked(cued.container.querySelector(".lh-story__chip")), [null, "auto"], "a write_cued cue is a meaning: no language");
  const german = mountStory({ target: [{ form: "Buch", meaning: "book" }], form: "own_sentence", cue: "Buch", story: [{ by: "tutor", text: "Anna geht in die Stadt." }], line: "Dann kauft sie Brot.", start: "Sie" }, "de");
  await flush();
  assert.equal(german.container.querySelector(".lh-story__text")!.getAttribute("dir"), "ltr");
  assert.deepEqual([...german.container.querySelectorAll(".lh-story__said")].map(node => [node.getAttribute("lang"), node.getAttribute("dir")]), [["de", "auto"], ["de", "auto"]], "a left-to-right story: unchanged directions");
  const done = newDocument().createElement("div");
  const reply = { answers: [{ submission: { status: "answered", text: "عندي كتاب.", startShown: false }, state: "checked", words: [{ form: "كتاب", pronunciation: "kitāb", meaning: "book", result: "right", owes: false }] }] };
  mountStorySubmitted(done, { ...base, input: { statement: "?", payload: { ...arabic, modelSolution: "x" } }, submission: { status: "answered", text: "عندي كتاب.", startShown: false } } as never,
    { ui: { ...answerWidgets, mountDisclosure, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never, call: async (op: string) => (op === "practice-results" ? reply : op === "chat-language" ? { language: "ar" } : {}) });
  await flush();
  done.querySelector<HTMLButtonElement>(".host-disclosure")!.click();
  assert.deepEqual([...done.querySelectorAll(".lh-story__said")].map(unmarked), [["ar", "rtl"], ["ar", "rtl"], ["ar", "rtl"]]);
  const wordLine = done.querySelector(".lh-story-result__word")!;
  assert.deepEqual([wordLine.getAttribute("lang"), wordLine.getAttribute("dir")], ["ar", "auto"]);
  assert.deepEqual(unmarked(done.querySelector("[data-test-learner-answer]")), [null, "auto"], "the learner's sentence: its own direction only, as before");
});

it("the dictogloss card: the passage, the rebuild and the word rows carry the passage's language and their own direction; the headings carry neither", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const passage = "عندي كتاب جديد.";
  const deps: DictoglossDeps = {
    ui: { mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never, load: async () => { throw new Error("no audio"); }, store: createPlaybackStore(),
    call: async () => ({ answers: [{ submission: { status: "answered", rebuild: passage, listens: 2 }, state: "checked", words: [{ form: "كتاب", result: "right", owes: false }], passageSpans: [[{ start: 5, end: 9 }]], rebuildSpans: [[{ start: 5, end: 9 }]] }] }),
    onNotification: () => () => {}, onAppEvent: () => () => {}, onResync: () => () => {},
  };
  mountDictoglossSubmitted(container, { ...base, input: { statement: "?", payload: { target: [{ form: "كتاب" }], passage: { text: passage, language: "ar" }, modelSolution: passage } },
    submission: { status: "answered", rebuild: passage, listens: 2 } } as never, deps);
  await flush();
  const texts = [...container.querySelectorAll(".lh-dictogloss__text")];
  assert.deepEqual(texts.map(node => [node.getAttribute("lang"), node.getAttribute("dir")]), [["ar", "auto"], ["ar", "auto"]], "the passage and the rebuild");
  const row = container.querySelector(".lh-dictogloss__wordline")!;
  assert.deepEqual([row.getAttribute("lang"), row.getAttribute("dir")], ["ar", "auto"]);
  assert.deepEqual(unmarked(container.querySelector(".lh-dictogloss__heading")), [null, null]);
});

it("the typed task's box takes its own direction and no language, since an answer may be a meaning in another language", () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  mountTypedEditor(container, { ...base, active: true, answer: { status: "empty" }, input: { question: "?", payload: { kind: "recall", target: [{ form: "كتاب" }], correctAnswer: "book" } }, onChange() {} } as never);
  assert.deepEqual(unmarked(container.querySelector("textarea")), [null, "auto"]);
});

it("the correction scene: the lines and the tutor's turn carry the scene's language and their own direction; the reply box its own direction only; the labels neither", () => {
  const document = newDocument();
  const root = document.createElement("div");
  document.body.append(root);
  const payload = { moment: "unnatural", target: [{ form: "كتاب" }], language: "ar", setting: "A shop.", learnerLine: { kind: "wrote", text: "أريد كتاب.", awkwardPart: "كتاب" }, learnerLineAt: 1,
    speakers: [{ role: "البائع" }], lines: [{ speaker: "البائع", text: "ماذا تريد؟" }, { speaker: "البائع", text: "تفضل الكتاب.", naturalPart: "الكتاب" }], turn: "قل ذلك مرة أخرى." };
  mountSceneEditor(root, { ...base, input: { question: "?", payload }, active: true, answer: { status: "empty" }, onChange() {} } as never);
  const turn = root.querySelector(".lh-scene-turn__text")!;
  assert.deepEqual([turn.getAttribute("lang"), turn.getAttribute("dir")], ["ar", "auto"]);
  assert.deepEqual(unmarked(root.querySelector("textarea")), [null, "auto"]);
  assert.deepEqual(unmarked(root.querySelector(".lh-scene-turn__label")), [null, null]);
});

// The answer parts passed to the host disclosure on the typed, scene, listening and dialogue cards.
const markdownUi = { ...optionWidgets, ...answerWidgets, mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never;
const noAudio = async () => { throw new Error("no audio in tests"); };
const answeredBase = (payload: unknown) => ({ input: { question: "?", payload }, chatId: "c1", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal });
const committed = (root: Element) => [...root.querySelectorAll("[data-test-answer-part]")].map(part => [part.getAttribute("data-test-answer-part"), part.textContent, ...unmarked(part)]);

it("committed answer parts on the typed, scene, listening and dialogue cards keep their own direction without assuming a language", () => {
  const typed = newDocument().createElement("div");
  mountTypedAnswered(typed, { ...answeredBase({ kind: "recall", target: [], correctAnswer: "عندي كتاب.", alsoAccepted: ["لدي كتاب."], explanation: "Why." }), answer: { text: "عندي كتاب" } } as never, markdownUi);
  assert.deepEqual(committed(typed), [["", "عندي كتاب.", null, "auto"], ["Also accepted", "لدي كتاب.", null, "auto"], ["Why", "Why.", null, "auto"]]);
  const scene = newDocument().createElement("div");
  const payload = { moment: "unnatural", target: [{ form: "قهوة" }], language: "ar", setting: "In a café.", learnerLine: { kind: "wrote", text: "أريد قهوة.", awkwardPart: "أريد" }, learnerLineAt: 1,
    speakers: [{ role: "النادل" }], lines: [{ speaker: "النادل", text: "مرحبا!" }, { speaker: "النادل", text: "ماذا تريد؟", naturalPart: "ماذا تريد؟", why: "." }],
    naturalForms: ["ماذا تريد؟"], turn: "اطلب شايا.", correctAnswer: "أريد شايا من فضلك.", alsoAccepted: ["شاي من فضلك."], explanation: "." };
  mountSceneAnswered(scene, { ...answeredBase(payload), answer: { text: "شاي" } } as never, { ui: markdownUi });
  assert.deepEqual(committed(scene).slice(0, 2), [["", "أريد شايا من فضلك.", null, "auto"], ["Also accepted", "شاي من فضلك.", null, "auto"]]);
  const listening = newDocument().createElement("div");
  mountAnswered(listening, { ...answeredBase({ target: [], audio: { text: "عندي كتاب.", language: "ar" }, format: "recall", correctAnswer: "عندي كتاب." }), answer: { status: "answered", text: "عندي", playbackRates: [1] } } as never,
    { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(committed(listening), [["", "عندي كتاب.", null, "auto"]]);
  const dialogue = newDocument().createElement("div");
  const dialoguePayload = { target: [], language: "ar", speakers: [{ role: "الزبون", voiceId: "v1" }, { role: "النادل", voiceId: "v2" }], lines: [{ speaker: "الزبون", text: "قهوة من فضلك." }, { speaker: "النادل", text: "حاضر." }],
    questions: [{ format: "recall", prompt: "What did he order?", correctAnswer: "قهوة" }] };
  mountDialogueAnswered(dialogue, { ...answeredBase(dialoguePayload), answer: { status: "answered", answers: [{ text: "قهوة" }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(committed(dialogue), [["", "قهوة", null, "auto"]]);
});

// The hinge lookup line, the arrow keys, the options rows, the dialogue roles and
// the screen-reader name of a lit word, in a right-to-left text; a left-to-right one as before.
const GERMAN_HINGE: HingePayload = {
  target: [{ form: "Buch", meaning: "book" }], language: "de",
  text: [tokens("Ich habe ein Buch ."), tokens("Es ist neu .")],
  questions: [{ sentence: 1, question: "What do I have?", options: [{ label: "A book" }, { label: "A pen" }], correctAnswer: "A book" }],
} as never;
async function hingeEditor(payload: HingePayload, answered: string[] = []) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const call = async (op: string) => (op === "practice-progress" ? { answered, spans: [{ sentence: 1, tokens: [payload.language === "ar" ? 1 : 3] }] } : op === "word-meanings" ? { words: {} } : {});
  mountHingeEditor(container, { ...base, active: true, submission: { status: "empty" }, input: { statement: "Read.", payload: { ...payload, modelSolution: "x" } }, onChange() {} } as never, { ui: optionWidgets as never, call });
  await flush();
  const words = () => [...container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")];
  const key = (node: HTMLElement, name: string) => node.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key: name }));
  const focused = () => words().filter(b => b.getAttribute("tabindex") === "0").map(b => b.dataset.word);
  return { container, words, key, focused, click: (node: Element) => node.dispatchEvent(new document.defaultView!.Event("click")) };
}

it("the hinge lookup line in a right-to-left text runs right to left, so it sits on the side the text starts, with the English helped line in its own direction; in a left-to-right text it is as before", async () => {
  const ar = await hingeEditor(HINGE);
  ar.click(ar.words().find(b => b.dataset.word === "كتاب")!);
  await flush();
  const lookup = ar.container.querySelector(".lh-hinge__lookup")!;
  assert.equal(lookup.getAttribute("dir"), "rtl");
  assert.deepEqual(unmarked(lookup.querySelector(".lh-hinge__helped")), [null, "auto"], "You looked up …: its own direction, no language");
  const de = await hingeEditor(GERMAN_HINGE);
  de.click(de.words().find(b => b.dataset.word === "Buch")!);
  await flush();
  const deLookup = de.container.querySelector(".lh-hinge__lookup")!;
  assert.deepEqual([deLookup.getAttribute("dir"), deLookup.querySelector(".lh-hinge__helped")!.getAttribute("dir")], [null, null], "left to right: unchanged");
});

it("the arrow keys in a right-to-left hinge text move in screen order: → to the word on the right, ← to the word on the left; in a left-to-right text → moves to the next word as before", async () => {
  const ar = await hingeEditor(HINGE);
  const words = ar.words();
  assert.deepEqual(words.slice(0, 3).map(b => b.dataset.word), ["عندي", "كتاب", "جديد"], "reading order, which runs right to left on screen");
  ar.key(words[0]!, "ArrowLeft");
  assert.deepEqual(ar.focused(), ["كتاب"], "← goes to the word on the left: the next in reading order");
  ar.key(words[1]!, "ArrowRight");
  assert.deepEqual(ar.focused(), ["عندي"], "→ goes to the word on the right");
  ar.key(words[0]!, "ArrowDown");
  assert.deepEqual(ar.focused(), ["كتاب"], "↓ still goes to the next word");
  const de = await hingeEditor(GERMAN_HINGE);
  de.key(de.words()[0]!, "ArrowRight");
  assert.deepEqual(de.focused(), ["habe"], "left to right: unchanged");
});

it("a lit hinge word's screen-reader name \"…, answered\" in a right-to-left text is not marked with the text's language, while the word inside it is; in a left-to-right text it is as before", async () => {
  const ar = await hingeEditor(HINGE, ["1"]);
  const sr = ar.container.querySelector(".lh-hinge__sr")!;
  assert.equal(sr.textContent, "كتاب, answered");
  assert.notEqual(sr.getAttribute("lang"), null, "it sets its own language");
  assert.notEqual(sr.getAttribute("lang"), "ar");
  assert.equal(sr.querySelector("[lang=ar]")?.textContent, "كتاب", "the word keeps the text's language");
  const de = await hingeEditor(GERMAN_HINGE, ["1"]);
  const deSr = de.container.querySelector(".lh-hinge__sr")!;
  assert.deepEqual([deSr.textContent, deSr.getAttribute("lang"), deSr.children.length], ["Buch, answered", null, 0], "left to right: unchanged");
});

it("the listening and dialogue options rows run right to left when their options are in a right-to-left script, on the editor and the answered card, and the dialogue transcript lines with their role labels follow the dialogue's direction; English options and a left-to-right dialogue are as before", () => {
  const editorProps = (payload: unknown) => ({ ...answeredBase(payload), active: true, answer: { status: "empty" }, onChange() {} }) as never;
  const arChoice = { target: [], audio: { text: "أريد قهوة بدون سكر.", language: "ar" }, format: "choice", options: [{ label: "ماء بارد" }, { label: "قهوة بدون سكر" }], correctAnswer: "قهوة بدون سكر" };
  const enChoice = { ...arChoice, options: [{ label: "Cold water" }, { label: "Coffee" }], correctAnswer: "Coffee" };
  const listen = newDocument().createElement("div");
  mountAnswerEditor(listen, editorProps(arChoice), createPlaybackStore(), pickers);
  assert.equal(listen.querySelector("[role=radiogroup]")!.parentElement!.getAttribute("dir"), "rtl", "the listening editor");
  const listenEn = newDocument().createElement("div");
  mountAnswerEditor(listenEn, editorProps(enChoice), createPlaybackStore(), pickers);
  assert.equal(listenEn.querySelector("[role=radiogroup]")!.parentElement!.getAttribute("dir"), null, "English options: unchanged");
  const answered = newDocument().createElement("div");
  mountAnswered(answered, { ...answeredBase(arChoice), answer: { status: "answered", choice: "قهوة بدون سكر", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.equal(answered.querySelector("[role=list]")!.parentElement!.getAttribute("dir"), "rtl", "the answered listening card");
  const answeredEn = newDocument().createElement("div");
  mountAnswered(answeredEn, { ...answeredBase(enChoice), answer: { status: "answered", choice: "Coffee", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.equal(answeredEn.querySelector("[role=list]")!.parentElement!.getAttribute("dir"), null);
  const dialogue = { target: [], language: "ar", speakers: [{ role: "الزبون", voiceId: "v1" }, { role: "النادل", voiceId: "v2" }], lines: [{ speaker: "الزبون", text: "الحساب من فضلك." }, { speaker: "النادل", text: "Tom، عشرون جنيها." }],
    questions: [{ format: "choice", prompt: "What?", options: [{ label: "الحساب" }, { label: "القائمة" }], correctAnswer: "الحساب" }] };
  const display = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} } as never;
  const dialogueEditor = newDocument().createElement("div");
  mountDialogueEditor(dialogueEditor, editorProps(dialogue), createPlaybackStore(), display, pickers);
  assert.equal(dialogueEditor.querySelector("[role=radiogroup]")!.parentElement!.getAttribute("dir"), "rtl", "the dialogue editor");
  const dialogueAnswered = newDocument().createElement("div");
  mountDialogueAnswered(dialogueAnswered, { ...answeredBase(dialogue), answer: { status: "answered", answers: [{ choice: "الحساب", confidence: 50 }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.equal(dialogueAnswered.querySelector("[role=list]")!.parentElement!.getAttribute("dir"), "rtl", "the answered dialogue card");
  assert.deepEqual([...dialogueAnswered.querySelectorAll(".lh-listening-dialogue-line")].map(row => row.getAttribute("dir")), ["rtl", "rtl"], "every line, also one that starts with a Latin name");
  assert.deepEqual(unmarked(dialogueAnswered.querySelector(".lh-listening-dialogue-line__role")), ["ar", null], "the role takes the line's direction (and the language of its Arabic text)");
  const ltr = newDocument().createElement("div");
  const spanish = { ...dialogue, language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Hola" }],
    questions: [{ format: "choice", prompt: "?", options: [{ label: "x" }, { label: "y" }], correctAnswer: "x" }] };
  mountDialogueAnswered(ltr, { ...answeredBase(spanish), answer: { status: "answered", answers: [{ choice: "x", confidence: 50 }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual([...ltr.querySelectorAll(".lh-listening-dialogue-line")].map(row => row.getAttribute("dir")), [null, null], "a left-to-right dialogue: unchanged");
  assert.equal(ltr.querySelector("[role=list]")!.parentElement!.getAttribute("dir"), null);
});

// The drill, listening, dialogue and summary cards with an Arabic payload.
it("the drill card: the option labels, the answer box and the submitted answer take their own direction and no language", () => {
  const document = newDocument();
  const deps = { ui: { ...optionWidgets, ...answerWidgets, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) }, load: noAudio, loadDialogue: noAudio, store: createPlaybackStore() } as never;
  const mount = (payload: DrillPayload) => {
    const container = document.createElement("div");
    mountDrillEditor(container, { ...base, problemId: `p-${payload.form}`, active: true, submission: { status: "empty" }, input: { statement: "?", payload: { ...payload, modelSolution: "كتاب" } }, onChange() {} } as never, deps);
    return container;
  };
  const picked = mount({ form: "read_pick", target: [{ id: 1 }], options: [{ label: "كتاب" }, { label: "قلم" }], correctAnswer: "كتاب" } as DrillPayload);
  assert.deepEqual(unmarked(picked.querySelector("[data-test-option] > span")), [null, "auto"]);
  const typed = mount({ form: "write_cued", target: [{ id: 1 }] } as DrillPayload);
  assert.deepEqual(unmarked(typed.querySelector("textarea")), [null, "auto"]);
  const submitted = document.createElement("div");
  mountDrillSubmitted(submitted, { ...base, problemId: "p9", input: { statement: "?", payload: { form: "write_cued", target: [{ id: 1 }], modelSolution: "كتاب" } }, submission: { status: "answered", text: "كتاب" } } as never, deps);
  assert.deepEqual(unmarked(submitted.querySelector("[data-test-learner-answer]")), [null, "auto"]);
});

it("the listening card: the transcript carries its language and its own direction; the options and the typed answer in Arabic letters too; the labels neither", () => {
  const choice = { target: [], audio: { text: "أريد قهوة.", language: "ar" }, format: "choice", options: [{ label: "قهوة" }, { label: "شاي" }], correctAnswer: "قهوة" };
  const picked = newDocument().createElement("div");
  mountAnswered(picked, { ...answeredBase(choice), answer: { status: "answered", choice: "قهوة", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual([...picked.querySelectorAll("[data-test-answered] > span")].map(unmarked), [["ar", "auto"], ["ar", "auto"]]);
  assert.deepEqual(unmarked(picked.querySelector(".lh-listening-transcript__text")), ["ar", "auto"]);
  assert.deepEqual(unmarked(picked.querySelector(".lh-listening-transcript__label")), [null, null]);
  const typed = newDocument().createElement("div");
  mountAnswered(typed, { ...answeredBase({ ...choice, format: "recall", options: undefined }), answer: { status: "answered", text: "قهوة", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(unmarked(typed.querySelector("[data-test-learner-answer]")), ["ar", "auto"]);
});

it("the dialogue card: each transcript line's words carry the dialogue's language and their own direction, and so do a typed answer and the role labels in Arabic letters; the prompts carry no language", () => {
  const dialogue = { target: [], language: "ar", speakers: [{ role: "الزبون", voiceId: "v1" }, { role: "النادل", voiceId: "v2" }], lines: [{ speaker: "الزبون", text: "قهوة من فضلك." }, { speaker: "النادل", text: "حاضر." }],
    questions: [{ format: "recall", prompt: "What did he order?", correctAnswer: "قهوة" }] };
  const answered = newDocument().createElement("div");
  mountDialogueAnswered(answered, { ...answeredBase(dialogue), answer: { status: "answered", answers: [{ text: "قهوة" }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual([...answered.querySelectorAll(".lh-listening-dialogue-line__text")].map(unmarked), [["ar", "auto"], ["ar", "auto"]]);
  assert.deepEqual(unmarked(answered.querySelector("[data-test-learner-answer]")), ["ar", "auto"]);
  assert.deepEqual(unmarked(answered.querySelector(".lh-listening-dialogue-question__prompt")), [null, null]);
  assert.equal(answered.querySelector(".lh-listening-dialogue-line__role")!.getAttribute("lang"), "ar");
});

it("the lesson summary card: each new word and each pattern's example carry the lesson's language and their own direction; the readings, meanings, labels and outcomes carry neither", () => {
  const container = newDocument().createElement("div");
  const tool = { signal: new AbortController().signal, state: "output-available", input: { words: [{ form: "كتاب", reading: "kitāb", meaning: "book" }], patterns: [{ pattern: "عندي + noun", example: "عندي كتاب.", reading: "ʿindī kitāb", meaning: "I have a book." }], outcomes: ["Say what you have."] },
    output: { language: "ar" } } as never;
  mountSummary(container, tool, { load: noAudio, store: createPlaybackStore(), speaks: async () => false });
  assert.deepEqual([...container.querySelectorAll(".lh-summary__form")].map(unmarked), [["ar", "auto"], ["ar", "auto"]], "the word and the example");
  for (const selector of [".lh-summary__reading", ".lh-summary__meaning", ".lh-summary__label", ".lh-summary__title", ".lh-summary__outcomes li"])
    assert.deepEqual(unmarked(container.querySelector(selector)), [null, null], selector);
});

// The typed boxes of the listening and dialogue cards take their own direction, and
// an answer line, an option label or a role label written in the language's own script carries that language.
it("Arabic listening and dialogue typed boxes have dir auto; Arabic answer lines, option labels and role labels carry lang ar, while English ones carry no language", () => {
  const editorProps = (payload: unknown) => ({ ...answeredBase(payload), active: true, answer: { status: "empty" }, onChange() {} }) as never;
  const recall = { target: [], audio: { text: "أريد قهوة.", language: "ar" }, format: "recall", correctAnswer: "قهوة" };
  const listen = newDocument().createElement("div");
  mountAnswerEditor(listen, editorProps(recall), createPlaybackStore(), pickers);
  assert.deepEqual(unmarked(listen.querySelector("textarea")), [null, "auto"], "the listening box");
  const choice = { ...recall, format: "choice", options: [{ label: "قهوة" }, { label: "Tea" }], correctAnswer: "قهوة" };
  const listenChoice = newDocument().createElement("div");
  mountAnswerEditor(listenChoice, editorProps(choice), createPlaybackStore(), pickers);
  assert.deepEqual([...listenChoice.querySelectorAll("[data-test-option] > span")].map(node => [node.textContent, ...unmarked(node)]).sort(),
    [["Tea", null, "auto"], ["قهوة", "ar", "auto"]], "the listening editor's options");
  const answered = newDocument().createElement("div");
  mountAnswered(answered, { ...answeredBase(choice), answer: { status: "answered", choice: "قهوة", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual([...answered.querySelectorAll("[data-test-answered] > span")].map(node => [node.textContent, ...unmarked(node)]).sort(), [["Tea", null, "auto"], ["قهوة", "ar", "auto"]]);
  const typed = newDocument().createElement("div");
  mountAnswered(typed, { ...answeredBase(recall), answer: { status: "answered", text: "قهوة", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(unmarked(typed.querySelector("[data-test-learner-answer]")), ["ar", "auto"], "the recall answer");
  const english = newDocument().createElement("div");
  mountAnswered(english, { ...answeredBase(recall), answer: { status: "answered", text: "coffee", playbackRates: [1] } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(unmarked(english.querySelector("[data-test-learner-answer]")), [null, "auto"], "a meaning in English carries no language");

  const dialogue = { target: [], language: "ar", speakers: [{ role: "الزبون", voiceId: "v1" }, { role: "Waiter", voiceId: "v2" }], lines: [{ speaker: "الزبون", text: "قهوة من فضلك." }, { speaker: "Waiter", text: "حاضر." }],
    questions: [{ format: "recall", prompt: "What did he order?", correctAnswer: "قهوة" }, { format: "choice", prompt: "Who?", options: [{ label: "الزبون" }, { label: "The waiter" }], correctAnswer: "الزبون" }] };
  const display = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} } as never;
  const dialogueEditor = newDocument().createElement("div");
  mountDialogueEditor(dialogueEditor, editorProps(dialogue), createPlaybackStore(), display, pickers);
  assert.deepEqual(unmarked(dialogueEditor.querySelector("textarea")), [null, "auto"], "the dialogue box");
  assert.deepEqual([...dialogueEditor.querySelectorAll("[data-test-option] > span")].map(node => [node.textContent, ...unmarked(node)]).sort(), [["The waiter", null, "auto"], ["الزبون", "ar", "auto"]]);
  const done = newDocument().createElement("div");
  mountDialogueAnswered(done, { ...answeredBase(dialogue), answer: { status: "answered", answers: [{ text: "قهوة" }, { choice: "الزبون", confidence: 50 }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  assert.deepEqual(unmarked(done.querySelector("[data-test-learner-answer]")), ["ar", "auto"]);
  assert.deepEqual([...done.querySelectorAll("[data-test-answered] > span")].map(node => [node.textContent, ...unmarked(node)]).sort(), [["The waiter", null, "auto"], ["الزبون", "ar", "auto"]]);
  assert.deepEqual([...done.querySelectorAll(".lh-listening-dialogue-line__role")].map(node => [node.textContent, node.getAttribute("lang")]), [["الزبون: ", "ar"], ["Waiter: ", null]], "role labels");
});

it("on the dialogue audio rows the speaker's name carries the language when it is written in the language's script, and the row reads as before", () => {
  const dialogue = { target: [], language: "ar", speakers: [{ role: "الزبون", voiceId: "v1" }, { role: "Waiter", voiceId: "v2" }], lines: [{ speaker: "الزبون", text: "قهوة من فضلك." }, { speaker: "Waiter", text: "حاضر." }],
    questions: [{ format: "recall", prompt: "What did he order?", correctAnswer: "قهوة" }] };
  const display = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} } as never;
  const pending = newDocument().createElement("div");
  mountDialogueQuestion(pending, answeredBase(dialogue) as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore(), display });
  const done = newDocument().createElement("div");
  mountDialogueAnswered(done, { ...answeredBase(dialogue), answer: { status: "answered", answers: [{ text: "قهوة" }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui: markdownUi, load: noAudio, store: createPlaybackStore() });
  for (const [name, card] of [["pending", pending], ["answered", done]] as const) {
    assert.deepEqual([...card.querySelectorAll(".lh-listening-lines__label")].map(node => node.textContent), ["Line 1 · الزبون", "Line 2 · Waiter"], name);
    assert.deepEqual([...card.querySelectorAll(".lh-listening-lines__label .lh-listening-lines__speaker")].map(node => [node.textContent, node.getAttribute("lang")]), [["الزبون", "ar"], ["Waiter", null]], name);
  }
});

it("the hinge card's option labels carry the text's language when they are written in its script", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const payload = { ...HINGE, questions: [{ sentence: 1, question: "What is new?", options: [{ label: "كتاب" }, { label: "A pen" }], correctAnswer: "كتاب" }] };
  const call = async (op: string) => (op === "practice-progress" ? { answered: [], spans: [{ sentence: 1, tokens: [1] }] } : op === "word-meanings" ? { words: {} } : {});
  mountHingeEditor(container, { ...base, active: true, submission: { status: "empty" }, input: { statement: "Read.", payload: { ...payload, modelSolution: "x" } }, onChange() {} } as never, { ui: optionWidgets as never, call });
  await flush();
  assert.deepEqual([...container.querySelectorAll("[data-test-option] > span")].map(node => [node.textContent, ...unmarked(node)]).sort(), [["A pen", null, "auto"], ["كتاب", "ar", "auto"]]);
});
