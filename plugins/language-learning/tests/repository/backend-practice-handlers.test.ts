// Practice progress, practice results, story lines, chat language and word meanings handlers.
import { acceptedProblems } from "./extraction/pipeline-harness.ts";
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { PluginTaskOutcome } from "learnharness-plugin-api";
import { dictoglossConclude, dictoglossPayload, dictoglossPose, dictoglossSubmit } from "./questions/dictogloss-fixtures.ts";
import { storyConclude, storyPayload, storyPose, storySubmit } from "./questions/story-fixtures.ts";
import { hingePayload, hingePose, hingeSubmit } from "./questions/hinge-fixtures.ts";
import { PRACTICE, flush, harness, spanishHinge } from "./backend-harness.ts";
import { posed } from "./practice-messages.ts";
import { addWord } from "./helpers.ts";

const ZH_PRACTICE = "language-learning:zh-practice";
/** A saved row on one word from one message: an answer, or a claim. */
const answerRow = (chatId: string, messageId: string, itemId: number, outcome: string, help = "none", quote = "q") => ({ modality: "wrote", task: "cued_recall", help, outcome, claim: null,
  used_form: quote, quote, fix: null, chat_id: chatId, message_id: messageId, occurred_at: "2026-11-18T00:00:00.000Z", item_id: itemId });
const claimRow = (chatId: string, messageId: string, itemId: number, claim: string) => ({ modality: null, task: null, help: null, outcome: null, claim,
  used_form: null, quote: '(pressed "I don\'t know")', fix: null, chat_id: chatId, message_id: messageId, occurred_at: "2026-11-18T00:00:00.000Z", item_id: itemId });

/** A Mandarin practice chat with the three judged words of the dictogloss fixtures saved. */
async function resultsHarness(t: TestContext, opts: { worker?: (definitionId: string) => PluginTaskOutcome["status"] } = {}) {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: ZH_PRACTICE }], { languages: ["zh"], ...opts });
  const insert = (form: string, meaning: string) => addWord(h.db(), "zh", form, meaning);
  const ids = { museum: await insert("博物馆", "museum"), visit: await insert("参观", "to visit"), cilantro: await insert("香菜", "cilantro") };
  const chat = (...messages: unknown[]) => { (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(...messages); };
  const results = (problemId: string) => h.handlers.get("practice-results")!({ chatId: "practice", problemId }) as Promise<any>;
  const words = (answer: any) => answer.words.map((w: any) => [w.form, w.result, w.owes]);
  return { ...h, ids, chat, results, words, insert };
}

it("tells the hinge card which questions the chat has answered, and gives the repository's meaning of the saved words of its text", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const insert = (form: string, meaning: string) => addWord(h.db(), "es", form, meaning);
  const ids: [number, number, number] = [await insert("café", "coffee"), await insert("vecino", "neighbour"), await insert("mesa", "table")];
  const ir = await insert("ir", "to go");
  await h.db().saveBatch("old", "b1", [], [{ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "fui", quote: "fui", fix: null,
    chat_id: "old", message_id: "m1", occurred_at: "2026-11-01T00:00:00.000Z", item_id: ir }], [], ["m1"]);
  const payload = spanishHinge(ids);
  const input = { statement: "?", payload: { ...payload, modelSolution: "x" } };
  const envelope = (id: string, submission: object, problemId = "p1") => ({ id, role: "custom", customType: "plugin-problem-submission", content: "", display: true, timestamp: 2,
    details: { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: "hinge_reading", contractVersion: 1, submission, thinking: "" } });
  const progress = (given: object) => h.handlers.get("practice-progress")!(given);
  assert.deepEqual(await progress({ chatId: "practice", problemId: "p1" }), { answered: [], spans: [] }, "nothing posed yet");
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "hinge_reading", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "hinge_reading", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "hinge_reading", contractVersion: 1, input }) },
    envelope("s1", { status: "answered", question: 1, choice: "A coffee", tapped: [] }),
    envelope("s3", { status: "answered", question: 3, dontKnow: true, tapped: [] }));
  // Where each question's word sits in the text, so the card lights an answered question's word.
  const spans = [{ sentence: 1, tokens: [3] }, { sentence: 2, tokens: [1] }, { sentence: 3, tokens: [1] }];
  assert.deepEqual(await progress({ chatId: "practice", problemId: "p1" }), { answered: ["1", "3"], spans }, "the questions answered, \"I don't know\" included");
  assert.deepEqual(await progress({ chatId: "practice", problemId: "p2" }), { answered: [], spans: [] }, "another problem");
  assert.deepEqual(await progress({ chatId: "gone", problemId: "p1" }), { answered: [], spans: [] }, "a chat that is gone");
  await assert.rejects(async () => progress({ chatId: "practice" }), /Expected chatId and problemId/);
  // A reload gets the look-ups back: those a saved answer carries, and those made since, which the card sends as they happen.
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(envelope("s4", { status: "answered", question: 2, choice: "A coffee", tapped: ["mesa"] }),
    envelope("other", { status: "answered", question: 1, choice: "A coffee", tapped: ["Ana"] }, "p2"));
  const tap = (given: object) => h.handlers.get("hinge-tap")!(given);
  await tap({ chatId: "practice", problemId: "p1", word: "vecino" });
  await tap({ chatId: "practice", problemId: "p1", word: "mesa" });
  await tap({ chatId: "practice", problemId: "p3", word: "café" });
  await tap({ chatId: "other", problemId: "p1", word: "café" });
  assert.deepEqual((await progress({ chatId: "practice", problemId: "p1" }) as { tapped: string[] }).tapped, ["mesa", "vecino"]);
  await assert.rejects(async () => tap({ chatId: "practice", problemId: "p1" }), /Expected word/);
  // The check at Submit counts them too, however short the list the card sends (a second window, progress that did not load).
  const graded = (question: number) => h.problemTypes.get("hinge_reading").processSubmission({ chatId: "practice", problemId: "p1", signal: new AbortController().signal, input,
    submission: { status: "answered", question, choice: "A coffee", tapped: [] } }) as Promise<{ lookedUp: boolean }>;
  assert.equal((await graded(2)).lookedUp, true, "a tap a saved answer carries");
  assert.equal((await graded(3)).lookedUp, true, "a tap made since");
  assert.equal((await graded(1)).lookedUp, false, "another chat's tap, and another problem's, do not count");
  const meanings = (given: object) => h.handlers.get("word-meanings")!(given);
  assert.deepEqual(await meanings({ language: "es", forms: ["café", "cafe", "fui", "Mesa", "Ana", "pidió"] }), {
    words: { "café": { itemIds: [ids[0]], meaning: "coffee" }, fui: { itemIds: [ir], meaning: "to go" }, Mesa: { itemIds: [ids[2]], meaning: "table" } },
  }, "by key and known spelling; nothing for an accent variant or a word that isn't saved");
  assert.deepEqual(await meanings({ language: "zh", forms: ["café"] }), { words: {} }, "only the given language");
  await assert.rejects(async () => meanings({ language: "es", forms: "café" }), /Expected language and forms/);
});

it("practice-progress places an answered hinge question's word by the word its saved processing names when the saved item the question names is gone, so the submitted card and the editor still light it", async t => {
  const h = await resultsHarness(t);
  h.chat(...hingePose(1, hingePayload([{ id: 9_991 }, { id: 9_992 }, { id: 9_993 }, { id: 9_994 }, { id: 9_995 }])),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }, { question: 1, word: "博物馆", correct: true, lookedUp: false }));
  const { answered, spans } = await h.handlers.get("practice-progress")!({ chatId: "practice", problemId: "hp1" }) as { answered: string[]; spans: unknown[] };
  assert.deepEqual(answered, ["1"]);
  assert.deepEqual(spans.slice(0, 2), [{ sentence: 2, tokens: [3] }, { sentence: 4, tokens: [] }], "the answered question's word lit; an unanswered one with no saved item has no word to light");
});

it("practice-results says Checking… for a dictogloss rebuild the background check has not read, with every judged word and its meaning, and refuses a request without chatId and problemId", async t => {
  const h = await resultsHarness(t);
  const target = [{ id: h.ids.museum }, { id: h.ids.visit }, { id: h.ids.cilantro }];
  const rebuild = { status: "answered", rebuild: "上周我和朋友去了上海。我们参观了博物馆。", listens: 2 };
  assert.deepEqual(await h.results("gp1"), { answers: [] }, "nothing posed yet");
  h.chat(...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, rebuild));
  const { answers } = await h.results("gp1");
  assert.equal(answers.length, 1);
  assert.deepEqual([answers[0].submission, answers[0].state], [rebuild, "checking"]);
  assert.deepEqual(answers[0].words, [
    { form: "博物馆", meaning: "museum", itemId: h.ids.museum, result: "checking", owes: false },
    { form: "参观", meaning: "to visit", itemId: h.ids.visit, result: "checking", owes: false },
    { form: "香菜", meaning: "cilantro", itemId: h.ids.cilantro, result: "checking", owes: false },
  ]);
  assert.deepEqual(await h.handlers.get("practice-results")!({ chatId: "gone", problemId: "gp1" }), { answers: [] }, "a chat that is gone");
  await assert.rejects(async () => h.handlers.get("practice-results")!({ chatId: "practice" }), /Expected chatId and problemId/);
});

it("practice-results names the conclusion of only the answers the app saved with it: not of one it stamped but did not accept, one after the close, or any while the question is open or closed twice", async t => {
  const h = await resultsHarness(t);
  const lhPracticeAttempt = { messageId: "ga1", contentIndex: 0, toolCallId: "gt1", toolName: "dictogloss" };
  const answer = (id: string, submission: object) => ({ ...dictoglossSubmit(id, 1, submission), lhPracticeAttempt });
  const rebuild = { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 };
  const occurrence = { messageId: "gk1", contentIndex: 0, toolCallId: "gkc1", toolName: "conclude_question" };
  const close = (attemptIds: string[]) => dictoglossConclude(1).map(m => ("lhPracticeClose" in m ? { ...m, lhPracticeClose: { ...(m.lhPracticeClose as object), occurrence, attemptIds } } : m));
  const concludedBy = async () => (await h.results("gp1")).answers.map((a: any) => a.concludedBy);
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum }])), answer("g1", { status: "answered", listens: 2 }), answer("g2", rebuild));
  assert.ok((await concludedBy()).every((by: unknown) => by === undefined), "open");
  h.chat(...close(["g2"]), answer("g3", rebuild));
  const answers = (await h.results("gp1")).answers;
  assert.deepEqual(answers.filter((a: any) => a.concludedBy).map((a: any) => [a.submission, a.concludedBy]), [[rebuild, occurrence]]);
  assert.equal(answers.at(-1).concludedBy, undefined, "after the close");
  h.chat(...close(["g2"]));
  assert.ok((await concludedBy()).every((by: unknown) => by === undefined), "closed twice");

  const none = await resultsHarness(t);
  none.chat(...dictoglossPose(1, dictoglossPayload([{ id: none.ids.museum }])), answer("g1", { status: "answered", listens: 2 }), answer("g2", rebuild), ...close([]));
  assert.ok((await none.results("gp1")).answers.every((a: any) => a.concludedBy === undefined), "a close with no accepted answer");
});

it("word-forms gives the saved form of each asked word, none for one that is gone", async t => {
  const h = await resultsHarness(t);
  const forms = (input: unknown) => h.handlers.get("word-forms")!(input);
  assert.deepEqual(await forms({ itemIds: [h.ids.museum, 9999] }), { forms: { [h.ids.museum]: "博物馆" } });
  await assert.rejects(async () => forms({ itemIds: ["1"] }), /Expected itemIds/);
});

it("practice-results reads a checked rebuild's saved rows: right unaided is Right, a code miss is a Miss, a judged word with no row is Said another way, a helped right is Right, with help, and each but Right owes a retest", async t => {
  const h = await resultsHarness(t);
  const target = [{ id: h.ids.museum }, { id: h.ids.visit }, { id: h.ids.cilantro }];
  h.chat(...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们去了博物馆。", listens: 2 }), ...dictoglossConclude(1),
    ...dictoglossPose(2, dictoglossPayload([{ id: h.ids.museum }])), dictoglossSubmit("g2", 2, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(2));
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "g1", h.ids.museum, "right"), answerRow("practice", "g1", h.ids.cilantro, "wrong", "none", "(left out of the rebuild)"),
    answerRow("practice", "g2", h.ids.museum, "right", "hinted")] as never, [], ["g1", "g2"]);
  const [first] = (await h.results("gp1")).answers;
  assert.equal(first.state, "checked");
  assert.deepEqual(h.words(first), [["博物馆", "right", false], ["参观", "saidAnotherWay", true], ["香菜", "miss", true]]);
  const [second] = (await h.results("gp2")).answers;
  assert.deepEqual(h.words(second), [["博物馆", "helped", true]], "a second rebuild is saved as helped");
});

it("practice-results gives a dictogloss answer where each judged word stands in the passage, read or not, and, once checked, where a right or missed word's written form stands in the rebuild; nothing in the rebuild for a word left out or said another way", async t => {
  const h = await resultsHarness(t);
  const target = [{ id: h.ids.museum }, { id: h.ids.visit }, { id: h.ids.cilantro }];
  const passage = [[{ start: 16, end: 19 }], [{ start: 13, end: 15 }], [{ start: 31, end: 33 }]];
  h.chat(...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们去了博物馆，不要香彩。", listens: 2 }),
    ...dictoglossPose(2, dictoglossPayload(target)), dictoglossSubmit("g2", 2, { status: "answered", dontKnow: true, listens: 2 }));
  const before = (await h.results("gp1")).answers[0];
  assert.deepEqual([before.state, before.passageSpans, before.rebuildSpans], ["checking", passage, [[], [], []]], "the passage is marked before the check");
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "g1", h.ids.museum, "right", "none", "博物馆"), answerRow("practice", "g1", h.ids.cilantro, "wrong", "none", "香彩")] as never, [], ["g1"]);
  const after = (await h.results("gp1")).answers[0];
  assert.deepEqual(h.words(after), [["博物馆", "right", false], ["参观", "saidAnotherWay", true], ["香菜", "miss", true]]);
  assert.deepEqual(after.passageSpans, passage);
  assert.deepEqual(after.rebuildSpans, [[{ start: 4, end: 7 }], [], [{ start: 10, end: 12 }]], "博物馆 and 香彩 where the learner wrote them");
  const dontKnow = (await h.results("gp2")).answers[0];
  assert.deepEqual([dontKnow.passageSpans, dontKnow.rebuildSpans], [passage, undefined], "\"I don't know\" has no rebuild");

  const left = await resultsHarness(t);
  left.chat(...dictoglossPose(1, dictoglossPayload([{ id: left.ids.cilantro }])), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }));
  await left.db().saveBatch("practice", "b1", [], [answerRow("practice", "g1", left.ids.cilantro, "wrong", "none", "(left out of the rebuild)")] as never, [], ["g1"]);
  assert.deepEqual((await left.results("gp1")).answers[0].rebuildSpans, [[]], "a word left out marks nothing in the rebuild");
});

it("a Mandarin passage with its words is coloured on whole words; a saved one without words by characters, as before", async t => {
  const h = await resultsHarness(t);
  const china = await h.insert("中国", "China");
  const text = "他是中国人。我去中国。";
  const rebuild = { status: "answered", rebuild: text, listens: 2 };
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: china }], text, "zh", ["他", "是", "中国人", "。", "我", "去", "中国", "。"])), dictoglossSubmit("g1", 1, rebuild), ...dictoglossConclude(1),
    ...dictoglossPose(2, dictoglossPayload([{ id: china }], text)), dictoglossSubmit("g2", 2, rebuild));
  const spans = async (problemId: string) => ((await h.results(problemId)).answers[0].passageSpans as { start: number; end: number }[][])[0]!.map(span => text.slice(span.start, span.end) + "@" + span.start);
  assert.deepEqual(await spans("gp1"), ["中国@8"], "中国 is not coloured inside 中国人");
  assert.deepEqual(await spans("gp2"), ["中国@2", "中国@8"], "an old pose colours by characters");
});

it("chat-language gives a language chat's language, null for a chat that is gone, and refuses a request without chatId", async t => {
  const h = await resultsHarness(t);
  assert.deepEqual(await h.handlers.get("chat-language")!({ chatId: "practice" }), { language: "zh" });
  assert.deepEqual(await h.handlers.get("chat-language")!({ chatId: "gone" }), { language: null });
  await assert.rejects(async () => h.handlers.get("chat-language")!({}), /Expected chatId/);
});

it("story-lines tells, per line of a story turn, who wrote it as the chat shows, the learner's sentence a tutor's fix replaced, and where the turn's word stands in a learner line or the struck sentence", async t => {
  const h = await resultsHarness(t);
  const stroll = await h.insert("逛", "to stroll"), recommend = await h.insert("推荐", "to recommend"), far = await h.insert("远", "far");
  const L1 = "周六早上，小明去了北京。", L2 = "晚上他饿了。", L3 = "饭馆很远。", own = "下午他去逛了公园。", missed = "朋友推荐他一家饭馆。", fix = "朋友给他推荐了一家饭馆。";
  const turn = (target: number, story: object[], line: string) => ({ target: [{ id: target }], form: "own_sentence", cue: "x", story, line, start: "他" });
  const t1 = turn(stroll, [], L1);
  const t2 = turn(recommend, [{ by: "tutor", text: L1 }, { by: "learner", text: own }], L2);
  const t3 = turn(far, [...t2.story, { by: "tutor", text: L2 }, { by: "tutor", text: fix }], L3);
  h.chat(...storyPose(1, t1), storySubmit("s1", 1, { status: "answered", text: own, startShown: false }), ...storyConclude(1),
    ...storyPose(2, t2), storySubmit("s2", 2, { status: "answered", text: missed, startShown: false }), ...storyConclude(2),
    ...storyPose(3, t3));
  const lines = (problemId: string) => h.handlers.get("story-lines")!({ chatId: "practice", problemId }) as Promise<any>;
  assert.deepEqual(await lines("sp3"), { lines: [
    { by: "tutor", bold: [] },
    { by: "learner", bold: [{ start: 4, end: 5 }] },
    { by: "tutor", bold: [] },
    { by: "tutor", struck: missed, bold: [{ start: 2, end: 4 }] },
  ] }, "逛 bold in the learner's line, 推荐 bold in the struck sentence, never in a tutor line");
  assert.deepEqual(await lines("sp2"), { lines: [{ by: "tutor", bold: [] }, { by: "learner", bold: [{ start: 4, end: 5 }] }] });
  assert.deepEqual(await lines("sp1"), { lines: [] }, "a new story");

  // A story posted before the change, its fix saved as the learner's, shows the fix as the tutor's.
  const old = await resultsHarness(t);
  const oldStroll = await old.insert("逛", "to stroll"), oldRecommend = await old.insert("推荐", "to recommend");
  const o1 = turn(oldStroll, [], L1);
  const o2 = turn(oldRecommend, [{ by: "tutor", text: L1 }, { by: "learner", text: fix }], L2);
  old.chat(...storyPose(1, o1), storySubmit("s1", 1, { status: "answered", text: "下午他去公园逛逛吗。", startShown: false }), ...storyConclude(1), ...storyPose(2, o2));
  assert.deepEqual(await old.handlers.get("story-lines")!({ chatId: "practice", problemId: "sp2" }), { lines: [{ by: "tutor", bold: [] }, { by: "tutor", struck: "下午他去公园逛逛吗。", bold: [{ start: 6, end: 7 }, { start: 7, end: 8 }] }] });

  // After "I don't know" the tutor's sentence is the tutor's, with nothing struck; a line the chat cannot place keeps its mark.
  const dk = await resultsHarness(t);
  const dkStroll = await dk.insert("逛", "to stroll"), dkRecommend = await dk.insert("推荐", "to recommend");
  dk.chat(...storyPose(1, turn(dkStroll, [], L1)), storySubmit("s1", 1, { status: "answered", dontKnow: true, startShown: false }), ...storyConclude(1),
    ...storyPose(2, turn(dkRecommend, [{ by: "learner", text: "别的开头。" }, { by: "tutor", text: own }], L2)));
  assert.deepEqual(await dk.handlers.get("story-lines")!({ chatId: "practice", problemId: "sp2" }), { lines: [{ by: "learner", bold: [] }, { by: "tutor", bold: [] }] },
    "the first line is not turn 1's line, so neither line can be placed");
  dk.chat(...storyPose(3, turn(dkRecommend, [{ by: "tutor", text: L1 }, { by: "tutor", text: own }], L2)));
  assert.deepEqual(await dk.handlers.get("story-lines")!({ chatId: "practice", problemId: "sp3" }), { lines: [{ by: "tutor", bold: [] }, { by: "tutor", bold: [] }] });
  assert.deepEqual(await dk.handlers.get("story-lines")!({ chatId: "gone", problemId: "sp2" }), { lines: [] }, "a chat that is gone");
  await assert.rejects(async () => dk.handlers.get("story-lines")!({ chatId: "practice" }), /Expected chatId and problemId/);
});

it("practice-results counts a dismissed problem's answers: Checking… until they are read, then each word's result and what it owes", async t => {
  const h = await resultsHarness(t);
  const target = [{ id: h.ids.museum }, { id: h.ids.visit }];
  h.chat(...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(1, "dismissed"),
    ...dictoglossPose(2, dictoglossPayload(target)), dictoglossSubmit("g2", 2, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(2, "dismissed"));
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "g2", h.ids.museum, "right"), answerRow("practice", "g2", h.ids.visit, "wrong")] as never, [], ["g2"]);
  const [unread] = (await h.results("gp1")).answers;
  assert.deepEqual([unread.state, h.words(unread)], ["checking", [["博物馆", "checking", false], ["参观", "checking", false]]]);
  const [read] = (await h.results("gp2")).answers;
  assert.deepEqual([read.state, h.words(read)], ["checked", [["博物馆", "right", false], ["参观", "miss", true]]]);
});

it("practice-results says Not checked. for an answer whose batch the background check skipped after three failures, also after a restart", async t => {
  const h = await resultsHarness(t, { worker: definitionId => (definitionId === "extract-v1" ? "failed" : "succeeded") });
  const messages = [...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum }])), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(1)];
  h.chat(...messages);
  const record = h.recordKinds.get("repository");
  const batch = () => record.extract({ recordKindId: "language-learning:repository", chatId: "practice", sessionKindId: ZH_PRACTICE, batchId: "b1", messages, context: { messages, practiceProblems: acceptedProblems(messages) }, signal: new AbortController().signal });
  await assert.rejects(batch);
  assert.equal((await h.results("gp1")).answers[0].state, "checking", "a batch that failed once is retried");
  await assert.rejects(batch);
  await batch();
  assert.equal(h.db().batchState("practice", "b1")?.outcome, "skipped");
  const [answer] = (await h.results("gp1")).answers;
  assert.deepEqual([answer.state, h.words(answer)], ["not_checked", [["博物馆", "not_checked", false]]]);
  h.restart();
  assert.equal((await h.results("gp1")).answers[0].state, "not_checked", "a restart still knows the batch was skipped");
});

it("practice-results says Not checked. for a rebuild that reached the background check as the open tail of the batch before, once the later batch that read it is skipped after three failures", async t => {
  const h = await resultsHarness(t, { worker: definitionId => (definitionId === "extract-v1" ? "failed" : "succeeded") });
  const messages = [...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum }])), dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), ...dictoglossConclude(1)];
  h.chat(...messages);
  const record = h.recordKinds.get("repository");
  const deliver = (ids: string[]) => record.extract({ recordKindId: "language-learning:repository", chatId: "practice", sessionKindId: ZH_PRACTICE, batchId: ids.join(","),
    messages: messages.filter(m => ids.includes(m.id)), context: { messages, practiceProblems: acceptedProblems(messages) }, signal: new AbortController().signal });
  // The host's first batch ends on the rebuild, before the tutor replies: an open tail, left for the next batch.
  await deliver(["ga1", "gr1", "g1"]);
  assert.equal(h.db().processedMessage("practice", "g1"), false, "the open tail is not saved with the first batch");
  // The next batch holds only the conclude, and reads the rebuild before it; its extraction fails three times.
  const later = ["gk1", "gkr1"];
  await assert.rejects(deliver(later));
  await assert.rejects(deliver(later));
  await deliver(later);
  assert.equal(h.db().batchState("practice", later.join(","))?.outcome, "skipped");
  const [answer] = (await h.results("gp1")).answers;
  assert.deepEqual([answer.state, h.words(answer)], ["not_checked", [["博物馆", "not_checked", false]]]);
});

it("practice-results says Didn't know, owed, for \"I don't know\" on a dismissed dictogloss or story turn", async t => {
  const h = await resultsHarness(t);
  const stroll = await h.insert("逛", "to stroll");
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum }, { id: h.ids.visit }])), dictoglossSubmit("g1", 1, { status: "answered", dontKnow: true, listens: 2 }), ...dictoglossConclude(1, "dismissed"),
    ...storyPose(1, storyPayload([{ id: stroll }], "own_sentence", "逛")), storySubmit("s1", 1, { status: "answered", dontKnow: true, startShown: false }), ...storyConclude(1, "dismissed"));
  const dictogloss = (await h.results("gp1")).answers[0];
  assert.deepEqual([dictogloss.state, h.words(dictogloss)], ["checked", [["博物馆", "didntKnow", true], ["参观", "didntKnow", true]]]);
  const story = (await h.results("sp1")).answers[0];
  assert.deepEqual([story.state, h.words(story)], ["checked", [["逛", "didntKnow", true]]]);
});

it("practice-results gives a judged word the repository's meaning before the one its entry carries, and the entry's for a word that isn't saved", async t => {
  const h = await resultsHarness(t);
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum, meaning: "a hall of old things" }, { form: "羊肉面", meaning: "lamb noodles" }])),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }));
  const words = (await h.results("gp1")).answers[0].words.map((w: any) => [w.form, w.meaning]);
  assert.deepEqual(words, [["博物馆", "museum"], ["羊肉面", "lamb noodles"]]);
});

it("practice-results says Didn't know at once for \"I don't know\" on every judged word, read or not, and it owes a retest", async t => {
  const h = await resultsHarness(t);
  const target = [{ id: h.ids.museum }, { id: h.ids.visit }, { id: h.ids.cilantro }];
  h.chat(...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "answered", dontKnow: true, listens: 2 }));
  const read = async () => (await h.results("gp1")).answers[0];
  assert.deepEqual([(await read()).state, h.words(await read())], ["checked", [["博物馆", "didntKnow", true], ["参观", "didntKnow", true], ["香菜", "didntKnow", true]]], "not read yet");
  await h.db().saveBatch("practice", "b1", [], [], [], ["g1"]);
  assert.deepEqual(h.words(await read()), [["博物馆", "didntKnow", true], ["参观", "didntKnow", true], ["香菜", "didntKnow", true]], "read, with no row");
});

it("practice-results reads a checked story turn: a partial row is a Miss, a dont_know claim is Didn't know, and a turn with no row on its word says Not checked. for it", async t => {
  const h = await resultsHarness(t);
  const stroll = await h.insert("逛", "to stroll"), recommend = await h.insert("推荐", "to recommend");
  h.chat(...storyPose(1, storyPayload([{ id: stroll }], "own_sentence", "逛")), storySubmit("s1", 1, { status: "answered", text: "下午他去逛公园了。", startShown: false }), ...storyConclude(1),
    ...storyPose(2, storyPayload([{ id: recommend }], "own_sentence", "推荐")), storySubmit("s2", 2, { status: "answered", text: "他说这个很好。", startShown: false }), ...storyConclude(2),
    ...storyPose(3, storyPayload([{ id: recommend }], "own_sentence", "推荐")), storySubmit("s3", 3, { status: "answered", dontKnow: true, startShown: false }), ...storyConclude(3));
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "s1", stroll, "partial"), claimRow("practice", "s3", recommend, "dont_know")] as never, [], ["s1", "s2", "s3"]);
  const word = async (problemId: string) => h.words((await h.results(problemId)).answers[0]);
  assert.deepEqual(await word("sp1"), [["逛", "miss", true]]);
  assert.deepEqual(await word("sp2"), [["推荐", "not_checked", false]]);
  assert.equal((await h.results("sp2")).answers[0].state, "checked");
  assert.deepEqual(await word("sp3"), [["推荐", "didntKnow", true]]);
});

it("practice-results finds a judged word's row by the declared-word rule, on a mark variant and a known spelling the extractor linked it to, and gives the repository's meaning and pronunciation", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["es"] });
  const insert = (form: string, meaning: string) => addWord(h.db(), "es", form, meaning);
  const coffee = await insert("café", "coffee"), neighbour = await insert("vecino", "neighbour");
  await h.db().saveBatch("old", "x1", [], [answerRow("old", "x1", neighbour, "right", "none", "vezino")] as never, [], ["x1"]);
  assert.deepEqual(h.db().aliases(neighbour), ["vezino"], "a right written answer taught the spelling");
  await h.db().replacePronunciations(coffee, [{ pronunciation: "ka-FE", notation: "respelling", meaning: "coffee" }], "2026-11-18T00:00:00.000Z");
  const target = [{ form: "ca\u00ADfé" }, { form: "vezino" }, { form: "perro", meaning: "dog" }];
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(...dictoglossPose(1, dictoglossPayload(target, "Ana pidió un café al vecino y al perro.", "es")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "Ana pidió un cafe al vecino.", listens: 2 }));
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "g1", coffee, "right"), answerRow("practice", "g1", neighbour, "wrong")] as never, [], ["g1"]);
  const [answer] = ((await h.handlers.get("practice-results")!({ chatId: "practice", problemId: "gp1" })) as any).answers;
  assert.deepEqual(answer.words, [
    { form: "ca\u00ADfé", meaning: "coffee", pronunciation: "ka-FE", itemId: coffee, result: "right", owes: false },
    { form: "vezino", meaning: "neighbour", itemId: neighbour, result: "miss", owes: true },
    { form: "perro", meaning: "dog", result: "saidAnotherWay", owes: true },
  ], "the mark variant (a soft hyphen) and the known spelling find their rows; a brought word shows its own meaning");
});

it("practice-results gives one entry per answer to one problem, in chat order, each with its submission value, and leaves out a submission that judges nothing", async t => {
  const h = await resultsHarness(t);
  const first = { status: "answered", rebuild: "我们去了博物馆。", listens: 2 }, second = { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 };
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum }])), dictoglossSubmit("g1", 1, first), dictoglossSubmit("g2", 1, second),
    ...dictoglossPose(2, dictoglossPayload([{ id: h.ids.museum }])), dictoglossSubmit("g3", 2, { status: "text_shown", listens: 1 }));
  await h.db().saveBatch("practice", "b1", [], [answerRow("practice", "g1", h.ids.museum, "right"), answerRow("practice", "g2", h.ids.museum, "right", "hinted")] as never, [], ["g1", "g2"]);
  const { answers } = await h.results("gp1");
  assert.deepEqual(answers.map((a: any) => [a.submission, h.words(a)]), [[first, [["博物馆", "right", false]]], [second, [["博物馆", "helped", true]]]]);
  assert.deepEqual(await h.results("gp2"), { answers: [] }, "the text shown is no answer");
});

it("practice-results shows a judged word's own pronunciation from its target entry before the repository's", async t => {
  const h = await resultsHarness(t);
  await h.db().replacePronunciations(h.ids.visit, [{ pronunciation: "cān guān", notation: "pinyin", meaning: "to visit" }], "2026-11-18T00:00:00.000Z");
  await h.db().replacePronunciations(h.ids.museum, [{ pronunciation: "bo wu guan", notation: "pinyin", meaning: "museum" }], "2026-11-18T00:00:00.000Z");
  h.chat(...dictoglossPose(1, dictoglossPayload([{ id: h.ids.museum, pronunciation: "bówùguǎn" }, { id: h.ids.visit }, { id: h.ids.cilantro }])),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }));
  const [answer] = (await h.results("gp1")).answers;
  assert.deepEqual(answer.words.map((w: any) => [w.form, w.pronunciation]), [["博物馆", "bówùguǎn"], ["参观", "cān guān"], ["香菜", undefined]]);
});

it("practice-results marks a split used form in the rebuild by its parts, \"kaufe\" and \"ein\" of \"kaufe … ein\" in \"Ich kaufe im Markt ein.\", not the words between; an unbroken used form as before", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:de-practice" }], { languages: ["de"] });
  const insert = (form: string, meaning: string) => addWord(h.db(), "de", form, meaning);
  const shop = await insert("einkaufen", "to shop"), market = await insert("Markt", "market");
  const rebuild = "Ich kaufe im Markt ein.";
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(...dictoglossPose(1, dictoglossPayload([{ id: shop }, { id: market }], "Ich kaufe im Markt ein.", "de")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild, listens: 2 }));
  await h.db().saveBatch("practice", "b1", [], [{ ...answerRow("practice", "g1", shop, "right", "none", rebuild), used_form: "kaufe … ein" }, { ...answerRow("practice", "g1", market, "right", "none", rebuild), used_form: "Markt" }] as never, [], ["g1"]);
  const [answer] = ((await h.handlers.get("practice-results")!({ chatId: "practice", problemId: "gp1" })) as any).answers;
  assert.deepEqual(answer.rebuildSpans, [[{ start: 4, end: 9 }, { start: 19, end: 22 }], [{ start: 13, end: 18 }]]);
});

it("practice-results marks each judged word's named form in the passage, both parts of a split form, and a word with no named form by its keys as before", async t => {
  const h = await harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }], { languages: ["de"] });
  const target = [{ form: "essen", meaning: "to eat", appears_as: "esse" }, { form: "einkaufen", meaning: "to shop", appears_as: "kaufe … ein" }, { form: "jetzt", meaning: "now" }];
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(...dictoglossPose(1, dictoglossPayload(target, "Ich esse ihn jetzt. Dann kaufe ich ein.", "de")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "Ich esse ihn jetzt.", listens: 2 }));
  const [answer] = ((await h.handlers.get("practice-results")!({ chatId: "practice", problemId: "gp1" })) as any).answers;
  assert.deepEqual(answer.passageSpans, [[{ start: 4, end: 8 }], [{ start: 25, end: 30 }, { start: 35, end: 38 }], [{ start: 13, end: 18 }]]);
});

it("word-meanings gives every saved meaning of a form's letters, first by id, joined by \" / \", and each asked id's own meaning", async t => {
  const h = await harness(t, [], { languages: ["ar", "es"], seed: async store => {
    await store.saveBatch("old", "x1", [
      { ref: "went", language: "ar", kind: "word", form: "ذهب", form_key: "ذهب", meaning: "went" },
      { ref: "gold", language: "ar", kind: "word", form: "ذهب", form_key: "ذهب", meaning: "gold" },
      { ref: "cafe", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" },
    ], []);
  } });
  await flush();
  const meanings = (given: object) => h.handlers.get("word-meanings")!(given);
  assert.deepEqual(await meanings({ language: "ar", forms: ["ذهب"], itemIds: [2] }), { words: { "ذهب": { itemIds: [1, 2], meaning: "went / gold" } }, items: { "2": "gold" } });
  assert.deepEqual(await meanings({ language: "es", forms: ["café"] }), { words: { "café": { itemIds: [3], meaning: "coffee" } } });
  assert.deepEqual(await meanings({ language: "es", forms: [], itemIds: [2] }), { words: {}, items: {} }, "an id of another language has no meaning here");
});
