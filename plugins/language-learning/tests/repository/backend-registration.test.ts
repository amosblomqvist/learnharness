// Registration of kinds, notes, tools, settings, lesson question types and lesson summary.
import assert from "node:assert/strict";
import { it } from "node:test";
import { PROBER_NOTE, TOOL_NOTE } from "../../src/repository/sessions/instructions.ts";
import { phasePrompt } from "../../src/prompts/compose.ts";
import { profileBlock, profileOf } from "../../src/repository/sessions/language-profiles.ts";
import { LESSON, PRACTICE, harness } from "./backend-harness.ts";
import { addWord } from "./helpers.ts";

it("gives notes and tools to the language kinds only, due_items and the practice note to practice kinds only", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  const lesson = "language-learning:es-lesson", practice = "language-learning:es-practice";
  for (const agent of ["prober", "teacher"]) {
    const turn = h.turn(lesson, agent);
    assert.equal(turn.notes[0], TOOL_NOTE, agent);
  }
  assert.deepEqual(h.turn(lesson, "teacher").notes, [TOOL_NOTE]);
  assert.deepEqual(h.turn(lesson, "prober").notes, [TOOL_NOTE, PROBER_NOTE], "the prober's note on its read-only due_items");
  // The prober also reads due_items (to see what the learner is weak on); the teacher does not.
  // No agent has known_items.
  assert.deepEqual(h.turn(lesson, "prober").tools, ["lookup_items", "due_items"]);
  // The teacher also has lesson_summary.
  assert.deepEqual(h.turn(lesson, "teacher").tools, ["lookup_items", "lesson_summary"]);
  const drill = h.turn(practice, "practice");
  assert.equal(drill.notes.length, 2);
  assert.match(drill.notes[0]!, /lookup_items/);
  assert.match(drill.notes[1]!, /If you have the `due_items` tool/);
  assert.deepEqual(drill.tools, ["lookup_items", "due_items"]);
  for (const [kind, agent] of [["teach", "prober"], ["teach", "teacher"], ["practice", "practice"], ["other-plugin:es-lesson", "teacher"]] as const)
    assert.deepEqual(h.turn(kind, agent), { notes: [], tools: [] }, `${kind} ${agent}`);
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await call("save-repository-settings", { languages: ["zh"] });
  assert.deepEqual(h.turn(lesson, "teacher"), { notes: [], tools: [] }, "a removed language keeps nothing");
  assert.deepEqual(h.turn("language-learning:zh-lesson", "teacher").tools, ["lookup_items", "lesson_summary"]);
});

it("a lesson kind asks with the plugin's own question types, with the host's graded question tools off", async t => {
  const h = await harness(t, [{ id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON }, { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const lesson = h.sessionKinds.get("es-lesson");
  assert.deepEqual(lesson.quizTypes, ["choice", "choice-predict", "typed", "typed-predict", "listening", "listening-predict", "listening-dialogue", "listening-dialogue-predict", "correction-scene"]);
  assert.deepEqual(lesson.tools.prober, { list_sessions: false, list_propositions: false, probe: false, recall: false });
  assert.deepEqual(lesson.tools.teacher, { list_sessions: false, list_propositions: false, quiz: false, explain: false });
  assert.equal(h.sessionKinds.get("es-practice").quizTypes, undefined);
  // The harness activates the repository part alone; the speech part registers the listening and dialogue types.
  const own = lesson.quizTypes.filter((id: string) => !id.startsWith("listening"));
  for (const id of own) {
    const type = h.questionTypes.get(id);
    assert.ok(type, id);
    assert.equal(type.availability, "selected", id);
    assert.equal(type.sessionKinds, undefined, id);
    const predict = id.endsWith("-predict");
    assert.equal(type.teachPresentation, predict ? "open" : "reveal", id);
    assert.equal(!!type.probe, !predict && id !== "correction-scene", id);
  }
  const tools = own.flatMap((id: string) => [h.questionTypes.get(id).probe?.toolName, h.questionTypes.get(id).teach.toolName]).filter(Boolean);
  assert.equal(new Set(tools).size, tools.length, "no two variants share a tool name");
  assert.equal(h.questionTypes.get("typed-predict").teach.description,
    "The predict form of typed_question: the same arguments and rules, asked before you show something. Its card shows open.");

  const casa = await addWord(h.db(), "es", "casa", "house");
  const payload = { target: [{ id: casa }], options: [{ label: "house" }, { label: "horse" }], explanation: "casa = house.", correctAnswer: "house" };
  for (const id of ["choice", "choice-predict"]) {
    const choice = h.questionTypes.get(id);
    const pose = (chatId: string, over: object = {}) => choice.validateQuestion({ chatId, variant: "teach", contractVersion: 1, input: { question: "casa?", nodeId: "n1", payload: { ...payload, ...over } } });
    assert.deepEqual(pose("lesson"), [], id);
    assert.deepEqual(pose("lesson", { target: [{ id: 999 }] }), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]);
    assert.match(pose("lesson", { correctAnswer: "dog" })[0], /must match the key/);
    assert.deepEqual(pose("practice"), ["These questions are only available in language lessons."]);
    const answered = { questionId: "q", input: { question: "casa?", payload }, answer: { choices: ["house"], confidence: 70 } };
    assert.deepEqual(choice.validateAnswer(answered), []);
    assert.deepEqual(choice.gradeAnswer(answered), { correct: true, optionOrder: { A: 2, B: 1 }, letter: "B" });
    assert.deepEqual(choice.gradeAnswer({ ...answered, answer: { dontKnow: true } }), { dontKnow: true, optionOrder: { A: 2, B: 1 } });
    assert.deepEqual(choice.gradeAnswer({ ...answered, input: { ...answered.input, payload: { ...payload, multiSelect: true, correctAnswer: ["house"] } } }), { correct: true });
    const many = { ...payload, options: [...payload.options, ...Array.from({ length: 25 }, (_, n) => ({ label: `Choice ${n}` }))] };
    assert.deepEqual(choice.gradeAnswer({ ...answered, input: { ...answered.input, payload: many } }), { correct: true });
  }
});

it("saves the languages list and keeps it when the weights are reset", async t => {
  const h = await harness(t, []);
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  assert.deepEqual((await call("get-settings")).settings.languages, []);
  assert.deepEqual((await call("save-repository-settings", { languages: ["es", "zh"] })).settings.languages, ["es", "zh"]);
  await assert.rejects(async () => call("save-repository-settings", { languages: ["es", "es"] }), /listed twice/);
  await call("save-repository-settings", { threshold: 9 });
  const reset = (await call("reset-settings")).settings;
  assert.equal(reset.threshold, 6);
  assert.deepEqual(reset.languages, ["es", "zh"]);
});

it("registers one record kind and a lesson and a practice kind per listed language", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  assert.deepEqual([...h.recordKinds.values()].map(k => [k.id, k.label, k.chunkTokens, "purge" in k]), [["repository", "Language repository", 2000, true]]);
  assert.ok(!Object.hasOwn(h.recordKinds.get("repository")!, "composer"), "the host owns the record view layout");
  assert.deepEqual([...h.sessionKinds.values()].map(k => [k.id, k.label, k.shape ?? "teaching", k.record]), [
    ["es-lesson", "Spanish lesson", "teaching", "language-learning:repository"],
    ["es-practice", "Spanish practice", "practice", "language-learning:repository"],
  ]);
  const lesson = h.sessionKinds.get("es-lesson"), practice = h.sessionKinds.get("es-practice");
  // The language prompts, composed from the plugin's pieces and host pieces (pinned in tests/prompts.test.ts), with
  // Spanish's profile block.
  const es = profileBlock(profileOf("es")!);
  assert.deepEqual(lesson.prompts.prober, phasePrompt("prober", "Spanish", es));
  assert.deepEqual(lesson.prompts.teacher, phasePrompt("teacher", "Spanish", es));
  assert.deepEqual(practice.prompts.practice, phasePrompt("practice", "Spanish", es));
  // Only the two knowledge-map readers are removed, in every phase the kind runs.
  const mapReaders = { list_sessions: false, list_propositions: false };
  assert.deepEqual(lesson.tools, { prober: { ...mapReaders, probe: false, recall: false }, teacher: { ...mapReaders, quiz: false, explain: false } });
  // Practice poses every drill with the plugin's drill tool, so the host's problem tool is off; conclude stays.
  assert.deepEqual(practice.tools, { practice: { ...mapReaders, problem: false } });
  assert.ok(lesson.icon?.startsWith("<svg"));
  assert.equal(practice.icon, lesson.icon, "one shared icon");
});

it("save-repository-settings saves regions, and reset to defaults keeps them as it keeps the languages", async t => {
  const h = await harness(t, [], { languages: ["pt"] });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  assert.equal((await call("get-settings")).settings.regions, undefined);
  assert.deepEqual((await call("save-repository-settings", { regions: { pt: "BR" } })).settings.regions, { pt: "BR" });
  await assert.rejects(async () => call("save-repository-settings", { regions: { pt: "XX" } }), /Use a region from this list: BR, PT\./);
  assert.deepEqual((await call("reset-settings")).settings.regions, { pt: "BR" });
  assert.deepEqual((await call("get-settings")).settings.languages, ["pt"]);
});

it("a region change registers the language's kinds again with the new prompt, and leaves the languages before it alone", async t => {
  const h = await harness(t, [], { languages: ["es", "pt"] });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const practiceText = (id: string) => (h.sessionKinds.get(id).prompts.practice as { text?: string }[]).map(part => part.text ?? "").join("\n");
  const es = h.sessionKinds.get("es-practice");
  assert.ok(!practiceText("pt-practice").includes("spellings of"));
  await call("save-repository-settings", { regions: { pt: "BR" } });
  assert.deepEqual([...h.sessionKinds.keys()].sort(), ["es-lesson", "es-practice", "pt-lesson", "pt-practice"]);
  assert.ok(practiceText("pt-practice").includes("spellings of Brazil"));
  assert.equal(h.sessionKinds.get("es-practice"), es, "Spanish was not registered again");
  await call("save-repository-settings", { regions: { pt: "PT" } });
  assert.ok(practiceText("pt-practice").includes("spellings of Portugal") && !practiceText("pt-practice").includes("Brazil"));
  await call("save-repository-settings", { regions: {} });
  assert.ok(!practiceText("pt-practice").includes("spellings of"));
});

it("after a region change every language's kinds stay where the languages list has them, so the sidebar keeps its order", async t => {
  const h = await harness(t, [], { languages: ["ar", "zh", "de", "es", "pt"] });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const order = ["ar-lesson", "ar-practice", "zh-lesson", "zh-practice", "de-lesson", "de-practice", "es-lesson", "es-practice", "pt-lesson", "pt-practice"];
  assert.deepEqual([...h.sessionKinds.keys()], order);
  const ar = h.sessionKinds.get("ar-practice");
  await call("save-repository-settings", { regions: { zh: "TW" } });
  assert.deepEqual([...h.sessionKinds.keys()], order, "Chinese stays second");
  assert.equal(h.sessionKinds.get("ar-practice"), ar, "a language before the changed one is not registered again");
  await call("save-repository-settings", { regions: { zh: "TW", pt: "BR", es: "MX" } });
  assert.deepEqual([...h.sessionKinds.keys()], order);
  await call("save-repository-settings", { regions: {} });
  assert.deepEqual([...h.sessionKinds.keys()], order);
  await call("save-repository-settings", { languages: ["ar", "zh", "de", "es", "pt", "ja"] });
  assert.deepEqual([...h.sessionKinds.keys()], [...order, "ja-lesson", "ja-practice"], "a new language still comes last");
});

it("adds and removes the two kinds of a language when the languages setting changes", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await call("save-repository-settings", { languages: ["es", "zh"] });
  assert.deepEqual([...h.sessionKinds.keys()], ["es-lesson", "es-practice", "zh-lesson", "zh-practice"]);
  assert.equal(h.sessionKinds.get("zh-lesson").label, "Chinese lesson");
  await call("save-repository-settings", { languages: ["zh"] });
  assert.deepEqual([...h.sessionKinds.keys()], ["zh-lesson", "zh-practice"]);
  await call("save-repository-settings", { threshold: 7 });
  await call("reset-settings");
  assert.deepEqual([...h.sessionKinds.keys()], ["zh-lesson", "zh-practice"], "other settings leave the kinds alone");
  await call("save-repository-settings", { languages: [] });
  assert.deepEqual([...h.sessionKinds.keys()], []);
  assert.equal(h.recordKinds.size, 1, "the record kind stays");
});

it("has no Language button, chat-status or track-chat call any more", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  for (const name of ["chat-status", "track-chat"]) assert.equal(h.handlers.has(name), false, name);
  assert.equal("chats" in (await h.handlers.get("overview")!({}) as object), false, "no tracked chats in the overview");
});

// The repository now registers one question type, the typed task, so "no question type" became
// "only the typed task".
it("registers no word checklist question type, only the quiz, the typed task and the correction scene, in any language", async t => {
  const h = await harness(t, [], { languages: ["es", "zh"] });
  assert.deepEqual([...h.questionTypes.keys()].sort(), ["choice", "choice-predict", "correction-scene", "typed", "typed-predict"]);
  assert.equal(h.handlers.has("item-forms"), false);
  for (const agent of ["prober", "teacher", "practice"]) assert.ok(!h.turn(LESSON, agent).tools.includes("word_checklist"), agent);
});

it("offers the typed task to the prober and the teacher of the lesson kinds only, checked like target", async t => {
  const h = await harness(t, [
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
    { id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE },
    { id: "native", updatedAt: "2026-11-18T12:00:00Z", messages: [] },
  ], { languages: ["es"] });
  const casa = await addWord(h.db(), "es", "casa", "house");
  const typed = () => h.questionTypes.get("typed");
  assert.equal(typed().availability, "selected", "offered only where a kind lists it");
  assert.equal(typed().probe.toolName, "typed_probe");
  assert.equal(typed().teach.toolName, "typed_question");
  assert.equal(typed().showThinking, false);
  assert.equal(typed().gradeAnswer, undefined, "no code grading: the tutor grades");
  const pose = (chatId: string, payload: object) => typed().validateQuestion({ chatId, variant: "teach", contractVersion: 1, input: { question: "Say: my house", nodeId: "n1", payload } }) ?? [];
  const base = { kind: "construction", correctAnswer: "Mi casa.", explanation: "casa = house." };
  assert.deepEqual(pose("lesson", { ...base, target: [{ id: casa }] }), []);
  assert.deepEqual(pose("lesson", { ...base, target: [{ id: 999 }] }), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]);
  assert.deepEqual(pose("lesson", { ...base, target: [{ form: "casa" }, { form: "Casa" }] }), ["target entry 2 repeats an earlier entry."]);
  assert.deepEqual(pose("lesson", { ...base, target: [{ id: casa }], alsoAccepted: ["Mi casa.", "Es mi casa."] }), ['alsoAccepted[0] repeats "Mi casa."; list each other answer once and leave out correctAnswer.']);
  assert.deepEqual(pose("practice", { ...base, target: [{ id: casa }] }), ["Typed tasks are only available in language lessons."]);
  assert.deepEqual(pose("native", { ...base, target: [{ id: casa }] }), ["Typed tasks are only available in language lessons."]);
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await call("save-repository-settings", { languages: [] });
  assert.deepEqual(pose("lesson", { ...base, target: [{ id: casa }] }), ["Typed tasks are only available in language lessons."], "no language, no lesson");
});

it("a typed task's target takes a meaning and new by the practice rules, and a form that fits two saved words is refused with the text that offers new", async t => {
  const h = await harness(t, [{ id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:ar-lesson" }], { languages: ["ar"] });
  const insert = (meaning: string) => addWord(h.db(), "ar", "ذهب", meaning);
  await insert("went");
  const typed = () => h.questionTypes.get("typed");
  const pose = (target: object[]) => typed().validateQuestion({ chatId: "lesson", variant: "teach", contractVersion: 1, input: { question: "?", nodeId: "n1", payload: { kind: "construction", correctAnswer: "x", explanation: "x", target } } }) ?? [];
  assert.deepEqual(pose([{ form: "ذهب", meaning: "gold" }]), ['target entry 1: "ذهب" is already saved: [1] ذهب "went". Use its id. For another word with the same letters, add "new": true.']);
  assert.deepEqual(pose([{ form: "ذهب", meaning: "gold", new: true }]), []);
  assert.deepEqual(pose([{ form: "بركة", meaning: "pool", new: true }]), ['target entry 1: no saved item has the letters of "بركة". Send it without "new".']);
  await insert("gold");
  assert.deepEqual(pose([{ form: "ذهب" }]), ['target entry 1: "ذهب" fits more than one saved item: [1] ذهب "went", [2] ذهب "gold". Use the id of the one this question tests, or add "meaning" and "new": true for another word.']);
});

it("gives lesson_summary to the teacher of the lesson kinds only, and refuses it while a plan step was never reached", async t => {
  const quiz = (id: string, nodeId: string) => ({ id, role: "assistant", content: [{ type: "toolCall", id: `call-${id}`, name: "quiz", arguments: { type: "check", nodeId, question: "?" } }], stopReason: "toolUse", timestamp: 1 });
  const typed = (id: string, nodeId: string, variant = "teach") => ({ id, role: "assistant", content: [{ type: "toolCall", id: `call-${id}`, name: variant === "teach" ? "typed_question" : "typed_probe", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, variant, input: { question: "?", type: "check", nodeId, payload: {} } } }, stopReason: "toolUse", timestamp: 1 });
  const tree = { version: 1, edges: [], nodes: [{ id: "n1", title: "Greetings" }, { id: "n2", title: "Ordering" }, { id: "n3", title: "Paying" }] };
  const h = await harness(t, [
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [quiz("a1", "n1"), typed("a2", "n2"), typed("a3", "n3", "probe")], kind: LESSON },
    { id: "free", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON },
  ], { languages: ["es"] });
  (h.records.get("lesson") as unknown as { tree: unknown }).tree = tree;
  assert.ok(h.turn(LESSON, "teacher").tools.includes("lesson_summary"));
  assert.ok(!h.turn(LESSON, "prober").tools.includes("lesson_summary"));
  assert.ok(!h.turn(PRACTICE, "practice").tools.includes("lesson_summary"));
  assert.ok(!h.turn("teach", "teacher").tools.includes("lesson_summary"), "never a native lesson");
  const tool = (chatId: string) => (h.tools.get("teacher")!({ chatId, agent: "teacher", sessionKindId: LESSON }) as unknown as { name: string; execute(id: string, p: object): Promise<any> }[]).find(x => x.name === "lesson_summary")!;
  const card = { words: [{ form: "hola", meaning: "hello" }], patterns: [], outcomes: ["Greet a friend"] };
  // A probe question is not a teaching step, so n3 was never reached.
  await assert.rejects(tool("lesson").execute("x", card), { message: "These plan steps were never reached: n3 (Paying). Teach them first, or set endedEarly to true if the learner ended the lesson early." });
  const early = tool("lesson");
  assert.deepEqual((await early.execute("x", { ...card, endedEarly: true })).details, { language: "es" });
  await assert.rejects(early.execute("y", { ...card, endedEarly: true }), { message: "This lesson already has its summary card. Answer in plain text." }, "a second card in the same turn");
  assert.deepEqual((await tool("free").execute("x", card)).details, { language: "es" }, "no plan, no refusal");
  (h.records.get("free") as { messages: unknown[] }).messages.push({ id: "r9", role: "toolResult", toolCallId: "call-9", toolName: "lesson_summary", content: [], details: { language: "es" }, isError: false, timestamp: 2 });
  await assert.rejects(tool("free").execute("x", card), { message: "This lesson already has its summary card. Answer in plain text." }, "a card saved earlier in the chat");
});
