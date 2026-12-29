// Practice problem types: drill, story relay, hinge reading and dictogloss registration and checks.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createPracticeProblems } from "../../src/repository/questions-backend.ts";
import { declaredOnce } from "../../src/repository/questions/practice-target.ts";
import { tempStore, addWord } from "./helpers.ts";
import { LESSON, PRACTICE, harness, spanishHinge } from "./backend-harness.ts";
import { posed } from "./practice-messages.ts";

/** The session kinds that offer a practice problem type: those whose lifecycle pairs it with the conclude tool. */
/** One listen of a passage, played: asked for, then reported as started. */
const playListen = async (h: Awaited<ReturnType<typeof harness>>, problemId: string) => {
  const { listen } = await h.handlers.get("dictogloss-listen")!({ chatId: "practice", problemId }) as { listen: number };
  await h.handlers.get("dictogloss-started")!({ problemId, listen });
};
const offeredIn = (h: Awaited<ReturnType<typeof harness>>, typeId: string) => [...h.sessionKinds]
  .filter(([, kind]) => kind.practiceLifecycle?.problems.some((pair: { problemTypeId: string; concludeTypeId: string }) => pair.problemTypeId === typeId && pair.concludeTypeId === "conclude"))
  .map(([id]) => id).sort();

it("offers the drill in the language practice kinds only, checked like target, with hear forms checked by the speech part", async t => {
  const h = await harness(t, [
    { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
    { id: "native", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "practice" },
  ], { languages: ["es"] });
  const casa = await addWord(h.db(), "es", "casa", "house");
  const drill = () => h.problemTypes.get("drill");
  assert.deepEqual(offeredIn(h, "drill"), ["es-practice"], "practice kinds only, never lessons or native practice");
  assert.equal(drill().availability, "selected", "no kind gets it without listing it");
  assert.equal(drill().tool.toolName, "drill");
  const pose = (chatId: string, payload: object, modelSolution = "casa") => drill().validateProblem({ chatId, contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution } } }) ?? [];
  assert.deepEqual(pose("practice", { form: "write_free", target: [{ id: casa }] }), []);
  assert.deepEqual(pose("practice", { form: "write_free", target: [{ id: 999 }] }), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]);
  assert.deepEqual(pose("practice", { form: "write_free", target: [{ form: "casa" }, { id: casa }] }), [], "a form and an id are two entries");
  assert.deepEqual(pose("practice", { form: "write_free", target: [{ form: "casa" }, { form: "Casa" }] }), ["target entry 2 repeats an earlier entry."]);
  assert.deepEqual(pose("lesson", { form: "write_free", target: [{ id: casa }] }), ["Drills are only available in language practice sessions."]);
  assert.deepEqual(pose("native", { form: "write_free", target: [{ id: casa }] }), ["Drills are only available in language practice sessions."]);
  // Without the speech part, a hear drill is refused and a text drill is not.
  assert.deepEqual(pose("practice", { form: "hear_type", target: [{ id: casa }], audio: { text: "casa", language: "es" } }), ["Text-to-speech isn't set up, so hear drills are unavailable. Use a read or write form."]);
  const submit = (payload: object, submission: object) => drill().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "casa" } }, submission }) ?? [];
  const picked = { form: "read_pick", target: [{ id: casa }], options: [{ label: "house" }, { label: "dog" }], correctAnswer: "house" };
  assert.deepEqual(submit(picked, { status: "answered", choice: "dog" }), []);
  assert.deepEqual(submit(picked, { status: "answered", choice: "cat" }), ["That option is not part of this drill."]);
  const signal = new AbortController().signal;
  const drillContext = { chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal, input: { statement: "?", payload: { ...picked, modelSolution: "house" } } };
  assert.deepEqual(await drill().processSubmission({ ...drillContext, submission: { status: "answered", choice: " dog " } }),
    { form: "read_pick", modality: "read", task: "options", correct: false, optionOrder: { A: 2, B: 1 }, letter: "A" });
  assert.deepEqual(await drill().processSubmission({ ...drillContext, submission: { status: "answered", dontKnow: true } }),
    { form: "read_pick", modality: "read", task: "options", dontKnow: true, optionOrder: { A: 2, B: 1 } });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await call("save-repository-settings", { languages: ["es", "zh"] });
  assert.deepEqual(offeredIn(h, "drill"), ["es-practice", "zh-practice"], "each listed language's practice kind lists it");
  await call("save-repository-settings", { languages: [] });
  assert.deepEqual(offeredIn(h, "drill"), [], "no language, no drill");
});

it("offers story relay in the language practice kinds only, checks each turn against the word's next test and the chat's last story turn, and refuses a blank sentence", async t => {
  const h = await harness(t, [
    { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
  ], { languages: ["es"] });
  const vecino = await addWord(h.db(), "es", "vecino", "neighbour");
  const story = () => h.problemTypes.get("story_relay");
  assert.deepEqual(offeredIn(h, "story_relay"), ["es-practice"], "practice kinds only");
  assert.equal(story().availability, "selected", "no kind gets it without listing it");
  assert.equal(story().tool.toolName, "story_relay");
  assert.equal(story().label, "Story");
  const payload = { target: [{ id: vecino }], form: "write_cued", cue: "neighbour", story: [], line: "Ana llegó a Madrid.", start: "Su" };
  const pose = (chatId: string, given: object) => story().validateProblem({ chatId, contractVersion: 1, input: { statement: "?", payload: { ...given, modelSolution: "Su vecino la ayudó." } } }) ?? [];
  assert.deepEqual(pose("practice", payload), [], "a word with no answers is tested write_cued");
  assert.deepEqual(pose("practice", { ...payload, form: "own_sentence", cue: "vecino" }), ["form must be the word's next_test, write_cued."]);
  assert.deepEqual(pose("lesson", payload), ["Story relay is only available in language practice sessions."]);
  const later = { ...payload, story: [{ by: "tutor", text: "Ana llegó a Madrid." }, { by: "learner", text: "Su vecino la ayudó." }], line: "Fueron a cenar." };
  assert.deepEqual(pose("practice", later), ["story must keep the last turn's story and line as they were, then add one line: the learner's sentence, your fix after a miss, or your sentence after \"I don't know\". After a turn with no answer, add nothing."], "no story turn in the chat yet");
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "s1", name: "story_relay", arguments: {} }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "s1", toolName: "story_relay", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "story_relay", contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "x" } } }) },
    { id: "u1", role: "custom", customType: "plugin-problem-submission", content: "", display: true, timestamp: 1,
      details: { kind: "plugin-problem-submission", problemId: "p1", pluginId: "language-learning", typeId: "story_relay", contractVersion: 1, submission: { status: "answered", text: "Su vecino la ayudó.", startShown: false } } });
  assert.deepEqual(pose("practice", later), [], "read from the saved chat, with the learner's answer");
  const submit = (submission: object) => story().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission }) ?? [];
  assert.deepEqual(submit({ status: "answered", text: " ", startShown: false }), ["Write your sentence."]);
  assert.deepEqual(submit({ status: "answered", text: "Su vecino la ayudó.", startShown: true }), []);
  const signal = new AbortController().signal;
  assert.deepEqual(await story().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal, input: { statement: "?", payload: { ...payload, modelSolution: "x" } }, submission: { status: "answered", text: "Su vecino la ayudó.", startShown: true } }),
    { form: "write_cued", modality: "wrote", task: "cued_recall", startShown: true });
  await h.handlers.get("save-repository-settings")!({ languages: [] });
  assert.deepEqual(offeredIn(h, "story_relay"), [], "no language, no story relay");
});

it("offers hinge reading in the language practice kinds only, checks it against the repository, and processes each answer with its word and whether it was looked up", async t => {
  const h = await harness(t, [
    { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
  ], { languages: ["es"] });
  const insert = (form: string, meaning: string) => addWord(h.db(), "es", form, meaning);
  const ids: [number, number, number] = [await insert("café", "coffee"), await insert("vecino", "neighbour"), await insert("mesa", "table")];
  const hinge = () => h.problemTypes.get("hinge_reading");
  assert.deepEqual(offeredIn(h, "hinge_reading"), ["es-practice"], "practice kinds only");
  assert.equal(hinge().availability, "selected", "no kind gets it without listing it");
  assert.equal(hinge().tool.toolName, "hinge_reading");
  assert.equal(hinge().label, "Read and answer");
  const payload = spanishHinge(ids);
  const pose = (chatId: string, given: object) => hinge().validateProblem({ chatId, contractVersion: 1, input: { statement: "?", payload: { ...given, modelSolution: "x" } } }) ?? [];
  assert.deepEqual(pose("practice", payload), []);
  assert.deepEqual(pose("lesson", payload), ["Hinge reading is only available in language practice sessions."]);
  assert.deepEqual(pose("practice", { ...payload, questions: payload.questions.slice(0, 2), target: payload.target.slice(0, 2) }), ["A hinge reading has 3 to 5 questions."]);
  assert.deepEqual(pose("practice", { ...payload, target: [payload.target[0], payload.target[0], payload.target[2]] }), ["target entry 2 repeats an earlier entry."]);
  const input = { statement: "?", payload: { ...payload, modelSolution: "x" } };
  const submit = (submission: object) => hinge().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input, submission }) ?? [];
  assert.deepEqual(submit({ status: "answered", question: 4, choice: "A coffee", tapped: [] }), ["That question is not part of this text."]);
  assert.deepEqual(submit({ status: "answered", question: 1, choice: "Her neighbour", tapped: [] }), ["That option is not part of this question."]);
  assert.deepEqual(submit({ status: "answered", question: 1, choice: "A coffee", tapped: [] }), []);
  const signal = new AbortController().signal;
  const processed = (submission: object) => hinge().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal, input, submission });
  assert.deepEqual(await processed({ status: "answered", question: 1, choice: "A coffee", tapped: ["Ana", "Café"] }), { question: 1, word: "café", correct: true, lookedUp: true, optionOrder: { A: 2, B: 1 }, letter: "B" }, "the word was tapped, with a capital");
  assert.deepEqual(await processed({ status: "answered", question: 1, choice: "A coffee", tapped: ["Ana", "cafe"] }), { question: 1, word: "café", correct: true, lookedUp: false, optionOrder: { A: 2, B: 1 }, letter: "B" }, "cafe is another word");
  assert.deepEqual(await processed({ status: "answered", question: 2, dontKnow: true, tapped: ["Ana"] }), { question: 2, word: "vecino", dontKnow: true, lookedUp: false, optionOrder: { A: 1, B: 2 } });
  await h.handlers.get("save-repository-settings")!({ languages: [] });
  assert.deepEqual(offeredIn(h, "hinge_reading"), [], "no language, no hinge reading");
});

it("remembers \"Give me a start\" on a story turn in the backend, per problem, so a submission that lost the flag in a reload is processed as helped", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const vecino = await addWord(h.db(), "es", "vecino", "neighbour");
  const payload = { target: [{ id: vecino }], form: "write_cued", cue: "neighbour", story: [], line: "Ana llegó a Madrid.", start: "Su" };
  const input = { statement: "?", payload: { ...payload, modelSolution: "Su vecino la ayudó." } };
  const signal = new AbortController().signal;
  const processed = (problemId: string) => h.problemTypes.get("story_relay").processSubmission({ chatId: "practice", problemId, contractVersion: 1, thinking: "", signal, input,
    submission: { status: "answered", text: "Su vecino la ayudó.", startShown: false } });
  const start = (value: unknown) => h.handlers.get("story-start")!(value);
  const started = (value: unknown) => h.handlers.get("story-start-shown")!(value);
  assert.deepEqual(await started({ problemId: "p1" }), { startShown: false });
  assert.deepEqual(await start({ problemId: "p1" }), { startShown: true });
  assert.deepEqual(await started({ problemId: "p1" }), { startShown: true }, "the card reads the press back on mount");
  assert.deepEqual(await processed("p1"), { form: "write_cued", modality: "wrote", task: "cued_recall", startShown: true }, "the submission says false, the backend saw the press");
  assert.deepEqual(await processed("p2"), { form: "write_cued", modality: "wrote", task: "cued_recall", startShown: false }, "another turn");
  await assert.rejects(async () => start({}), /Expected problemId/);
});

it("offers dictogloss in the language practice kinds only, refuses it while speech isn't set up, and processes each submission with the listens used", async t => {
  const h = await harness(t, [
    { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
  ], { languages: ["es"] });
  const dictogloss = () => h.problemTypes.get("dictogloss");
  assert.deepEqual(offeredIn(h, "dictogloss"), ["es-practice"], "practice kinds only");
  assert.equal(dictogloss().availability, "selected", "no kind gets it without listing it");
  assert.equal(dictogloss().tool.toolName, "dictogloss");
  assert.equal(dictogloss().label, "Listen and write it down");
  const payload = { target: [{ form: "café", meaning: "coffee" }], passage: { text: "Ana pidió un café.", language: "es" } };
  const pose = (chatId: string) => dictogloss().validateProblem({ chatId, contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "Ana pidió un café." } } }) ?? [];
  assert.deepEqual(pose("lesson"), ["Dictogloss is only available in language practice sessions."]);
  assert.deepEqual(pose("practice"), ["Text-to-speech isn't set up, so dictogloss is unavailable. Use a drill in writing."], "no speech part here");
  const input = { statement: "?", payload: { ...payload, modelSolution: "x" } };
  const submit = (submission: object) => dictogloss().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input, submission }) ?? [];
  assert.deepEqual(submit({ status: "answered", rebuild: "Ana pidió un café.", listens: 1 }), ["Write your rebuild after the second listen."]);
  // The backend counts the listens.
  for (let i = 0; i < 2; i++) await playListen(h, "p1");
  assert.deepEqual(submit({ status: "answered", rebuild: "Ana pidió un café.", listens: 2 }), []);
  const signal = new AbortController().signal;
  const processed = (submission: object) => dictogloss().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "café", signal, input, submission });
  assert.deepEqual(await processed({ status: "answered", rebuild: "Ana pidió un café.", listens: 2 }), { rebuild: "Ana pidió un café.", listens: 2 });
  assert.deepEqual(await processed({ status: "text_shown", listens: 2 }), { textShown: true, listens: 2 });
  await h.handlers.get("save-repository-settings")!({ languages: [] });
  assert.deepEqual(offeredIn(h, "dictogloss"), [], "no language, no dictogloss");
});

it("counts a dictogloss's two listens in the backend, per problem: listen 1, then 2, then refused, and reads the count without spending one", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  const listen = (input: unknown) => h.handlers.get("dictogloss-listen")!(input);
  const listens = (input: unknown) => h.handlers.get("dictogloss-listens")!(input);
  assert.deepEqual(await listens({ problemId: "p1" }), { listens: 0 });
  assert.deepEqual(await listen({ chatId: "practice", problemId: "p1" }), { listens: 1, listen: 1 });
  assert.deepEqual(await listens({ problemId: "p1" }), { listens: 1, pending: true }, "reading spends nothing; the listen may still come back");
  await h.handlers.get("dictogloss-started")!({ problemId: "p1", listen: 1 });
  assert.deepEqual(await listen({ chatId: "practice", problemId: "p1" }), { listens: 2, listen: 2 });
  assert.deepEqual(await listen({ chatId: "practice", problemId: "p1" }), { listens: 2, refused: "Both listens are used.", pending: true });
  await h.handlers.get("dictogloss-started")!({ problemId: "p1", listen: 2 });
  assert.deepEqual(await listen({ chatId: "practice", problemId: "p1" }), { listens: 2, refused: "Both listens are used." }, "a third listen is refused with an answer, not an error the host turns into a 500");
  assert.deepEqual(await listens({ problemId: "p1" }), { listens: 2 }, "a refused listen spends nothing");
  assert.deepEqual(await listen({ chatId: "practice", problemId: "p2" }), { listens: 1, listen: 3 }, "each passage has its own");
  // Every change is announced to open cards; a read and a refusal change nothing.
  h.announced.length = 0;
  const taken = await listen({ chatId: "practice", problemId: "p3" }) as { listen: number };
  await h.handlers.get("dictogloss-started")!({ problemId: "p3", listen: taken.listen });
  await h.handlers.get("dictogloss-unlisten")!({ problemId: "p3", listen: taken.listen });
  await listens({ problemId: "p3" });
  await listen({ chatId: "practice", problemId: "p1" });
  assert.deepEqual(h.announced, Array(3).fill("dictogloss-listens"));
  assert.deepEqual(await listens({ problemId: "p3" }), { listens: 0 });
  await assert.rejects(async () => listen({}), /Expected chatId and problemId/);
  await assert.rejects(async () => listens({ problemId: 3 }), /Expected problemId/);
});

it("checks a dictogloss submission against the backend's own listen count and saves that count, so a submission cannot claim listens that were not played or fewer than were", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const input = { statement: "?", payload: { target: [{ form: "café", meaning: "coffee" }], passage: { text: "Ana pidió un café.", language: "es" }, modelSolution: "Ana pidió un café." } };
  const dictogloss = () => h.problemTypes.get("dictogloss");
  const submit = (submission: object) => dictogloss().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input, submission }) ?? [];
  const signal = new AbortController().signal;
  const processed = (submission: object) => dictogloss().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal, input, submission });
  const listen = () => playListen(h, "p1");
  const rebuild = { status: "answered", rebuild: "Ana pidió un café.", listens: 2 };
  assert.deepEqual(submit(rebuild), ["Write your rebuild after the second listen."], "no listen played, whatever the submission claims");
  await listen();
  assert.deepEqual(submit(rebuild), ["Write your rebuild after the second listen."], "one listen played");
  assert.deepEqual(await processed({ status: "text_shown", listens: 0 }), { textShown: true, listens: 1 }, "the backend's count is saved");
  await listen();
  assert.deepEqual(submit({ ...rebuild, listens: 1 }), [], "both listens played, whatever the submission claims");
  assert.deepEqual(await processed({ ...rebuild, listens: 1 }), { rebuild: "Ana pidió un café.", listens: 2 });
  assert.deepEqual(await processed({ status: "answered", dontKnow: true, listens: 0 }), { dontKnow: true, listens: 2 });
  assert.deepEqual(await processed({ status: "audio_unavailable" }), { outcome: "audio_unavailable" });
});

it("refuses a rebuild of a dictogloss whose text was shown, as the chat holds it", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  // The backend counts the listens.
  for (const problemId of ["p1", "p1", "p2", "p2"]) await playListen(h, problemId);
  const input = { statement: "?", payload: { target: [{ form: "café", meaning: "coffee" }], passage: { text: "Ana pidió un café.", language: "es" }, modelSolution: "Ana pidió un café." } };
  const submit = (problemId: string, submission: object) => h.problemTypes.get("dictogloss").validateSubmission({ chatId: "practice", problemId, contractVersion: 1, input, submission }) ?? [];
  const envelope = (id: string, problemId: string, submission: object) => ({ id, role: "custom", customType: "plugin-problem-submission", display: true, timestamp: 1, content: "",
    details: { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: "dictogloss", contractVersion: 1, submission, thinking: "" } });
  const rebuild = { status: "answered", rebuild: "Ana pidió un café.", listens: 2 };
  assert.deepEqual(submit("p1", rebuild), []);
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "dictogloss", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "dictogloss", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "dictogloss", contractVersion: 1, input }) },
    envelope("s1", "p1", { status: "text_shown", listens: 1 }));
  assert.deepEqual(submit("p1", rebuild), ["The text of this passage was shown, so it takes no rebuild."]);
  assert.deepEqual(submit("p1", { status: "answered", dontKnow: true, listens: 2 }), ["The text of this passage was shown, so it takes no rebuild."], "nor \"I don't know\"");
  assert.deepEqual(submit("p1", { status: "text_shown", listens: 1 }), [], "the text shown again takes nothing");
  assert.deepEqual(submit("p2", rebuild), [], "another passage");
  // Sending an answer puts the passage on the card, so there is no second rebuild to copy it into.
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(envelope("s2", "p2", rebuild));
  assert.deepEqual(submit("p2", rebuild), ["The text of this passage was shown, so it takes no rebuild."]);
  // Nor does the passage play again, for a card that has not seen it on screen (a second window on the chat).
  for (const problemId of ["p1", "p2"]) assert.deepEqual(await h.handlers.get("dictogloss-listen")!({ chatId: "practice", problemId }),
    { listens: 2, shown: true, refused: "The text of this passage was shown, so it takes no rebuild." });
});

it("remembers a dictogloss's Show text in the backend, per problem, so after a reload that loses the card's draft a rebuild or \"I don't know\" is still refused", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const input = { statement: "?", payload: { target: [{ form: "café", meaning: "coffee" }], passage: { text: "Ana pidió un café.", language: "es" }, modelSolution: "Ana pidió un café." } };
  const submit = (problemId: string, submission: object) => h.problemTypes.get("dictogloss").validateSubmission({ chatId: "practice", problemId, contractVersion: 1, input, submission }) ?? [];
  const show = (value: unknown) => h.handlers.get("dictogloss-show")!(value);
  const listens = (value: unknown) => h.handlers.get("dictogloss-listens")!(value);
  for (const problemId of ["p1", "p1", "p2", "p2"]) await playListen(h, problemId);
  assert.deepEqual(await listens({ problemId: "p1" }), { listens: 2 }, "nothing shown yet");
  assert.deepEqual(await show({ problemId: "p1" }), { shown: true });
  assert.deepEqual(await listens({ problemId: "p1" }), { listens: 2, shown: true }, "the card reads the press back on mount");
  const rebuild = { status: "answered", rebuild: "Ana pidió un café.", listens: 2 };
  assert.deepEqual(submit("p1", rebuild), ["The text of this passage was shown, so it takes no rebuild."], "a submission without the flag, the chat holding no text_shown");
  assert.deepEqual(submit("p1", { status: "answered", dontKnow: true, listens: 2 }), ["The text of this passage was shown, so it takes no rebuild."]);
  assert.deepEqual(submit("p1", { status: "text_shown", listens: 2 }), [], "the text shown takes nothing");
  assert.deepEqual(submit("p2", rebuild), [], "another passage");
  await assert.rejects(async () => show({}), /Expected problemId/);
  // "Show text" ends the passage's audio too, before the chat holds anything.
  await show({ problemId: "p3" });
  assert.deepEqual(await h.handlers.get("dictogloss-listen")!({ chatId: "practice", problemId: "p3" }),
    { listens: 0, shown: true, refused: "The text of this passage was shown, so it takes no rebuild." });
});

it("refuses a second answer to a hinge question already answered in the chat, and takes the first answer to each other question", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const insert = (form: string) => addWord(h.db(), "es", form, "m");
  const payload = spanishHinge([await insert("café"), await insert("vecino"), await insert("mesa")]);
  const input = { statement: "?", payload: { ...payload, modelSolution: "x" } };
  const envelope = (submission: object) => ({ kind: "plugin-problem-submission", problemId: "p1", pluginId: "language-learning", typeId: "hinge_reading", contractVersion: 1, submission, thinking: "" });
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "hinge_reading", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "hinge_reading", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "hinge_reading", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: "", display: true, timestamp: 2, details: envelope({ status: "answered", question: 1, choice: "A tea", tapped: [] }) });
  const submit = (submission: object, problemId = "p1") => h.problemTypes.get("hinge_reading").validateSubmission({ chatId: "practice", problemId, contractVersion: 1, input, submission }) ?? [];
  assert.deepEqual(submit({ status: "answered", question: 1, choice: "A coffee", tapped: [] }), ["That question is already answered."]);
  assert.deepEqual(submit({ status: "answered", question: 1, dontKnow: true, tapped: [] }), ["That question is already answered."], "\"I don't know\" is an answer too");
  assert.deepEqual(submit({ status: "answered", question: 2, choice: "Her neighbour", tapped: [] }), []);
  assert.deepEqual(submit({ status: "answered", question: 1, choice: "A coffee", tapped: [] }, "p2"), [], "another card's question 1 is its own");
});

it("refuses a drill on a word that isn't saved without a meaning", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const pose = (payload: object) => h.problemTypes.get("drill").validateProblem({ chatId: "practice", contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "vecino" } } }) ?? [];
  assert.deepEqual(pose({ form: "write_cued", target: [{ form: "vecino" }] }), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "vecino", "meaning": "…"}.']);
  assert.deepEqual(pose({ form: "write_cued", target: [{ form: "vecino", meaning: "neighbour" }] }), []);
});

// Every practice problem type goes through one registration helper (the drill above is one of them).
it("registers a practice problem type through one helper: offered only where a session kind lists it, refused outside practice with its own message, its target checked like target, and released on dispose", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const casa = await addWord(temp.store, "es", "casa", "house");
  const registered = new Map<string, any>();
  const ctx = { manifest: { id: "language-learning" }, registerProblemType(definition: { id: string }) {
    if (registered.has(definition.id)) throw new Error(`Duplicate problem type: ${definition.id}`);
    registered.set(definition.id, definition);
    return () => { if (registered.get(definition.id) === definition) registered.delete(definition.id); };
  } } as unknown as PluginBackendContext;
  const chats = new Map([["practice", "es"]]);
  const practice = createPracticeProblems(ctx, { practiceLanguage: chatId => chats.get(chatId) ?? null, declaredOnce: (language, target) => declaredOnce(temp.store, language, target) });
  const definition = { id: "fake_questions", label: "Fake", contractVersion: 1, tool: { toolName: "fake_questions", description: "Pose a fake card." }, problemSchema: { type: "object" }, submissionSchema: { type: "object" } };
  const seen: unknown[] = [];
  assert.equal(registered.size, 0, "nothing is offered before it is registered");
  practice.registerPracticeProblem<{ target: unknown; long?: boolean }, { pick: string }>(definition, {
    practiceOnly: "Fake cards are only for practice.",
    problems: (input, context) => { seen.push(context.language); return [...context.target(input.payload.target), ...(input.payload.long ? ["Too long."] : [])]; },
    submissionProblems: (payload, submission) => (submission.pick === "none" ? ["Pick one."] : []),
    process: (payload, submission) => ({ picked: submission.pick }),
  });
  const fake = () => registered.get("fake_questions");
  assert.equal(fake().availability, "selected", "no kind gets it without listing it");
  assert.deepEqual(fake().problemSchema.required, ["modelSolution"], "the solution is committed with the pose");
  assert.equal(fake().tool.toolName, "fake_questions");
  assert.equal(fake().label, "Fake");
  const pose = (chatId: string, payload: object) => fake().validateProblem({ chatId, contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution: "x" } } }) ?? [];
  assert.deepEqual(pose("practice", { target: [{ id: casa }] }), []);
  assert.deepEqual(seen, ["es"], "the checks get the chat's language");
  assert.deepEqual(pose("practice", { target: [{ form: "casa" }, { form: "Casa" }], long: true }), ["target entry 2 repeats an earlier entry.", "Too long."]);
  assert.deepEqual(pose("practice", { target: [{ id: 999 }] }), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]);
  assert.deepEqual(pose("lesson", { target: [{ id: casa }] }), ["Fake cards are only for practice."], "refused outside a language practice session");
  const input = { statement: "?", payload: { target: [{ id: casa }], modelSolution: "x" } };
  assert.deepEqual(fake().validateSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, input, submission: { pick: "none" } }), ["Pick one."]);
  const controller = new AbortController();
  assert.deepEqual(fake().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal: controller.signal, input, submission: { pick: "a" } }), { picked: "a" });
  controller.abort();
  assert.throws(() => fake().processSubmission({ chatId: "practice", problemId: "p1", contractVersion: 1, thinking: "", signal: controller.signal, input, submission: { pick: "a" } }));
  practice.dispose();
  assert.equal(fake(), undefined, "released on dispose");
});
