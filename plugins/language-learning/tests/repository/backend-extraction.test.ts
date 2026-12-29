// Extraction timers, extract on turn, Process now and purge.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { LESSON, PRACTICE, closedChat, flush, harness, teacher, user } from "./backend-harness.ts";
import { concluded, dismissed, posed } from "./practice-messages.ts";
import { addWord } from "./helpers.ts";
import { LIMITS } from "../../src/repository/store/files.ts";

it("asks the host to extract language chats at startup that have been quiet longer than the quiet period", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  const h = await harness(t, [
    { id: "old", updatedAt: "2026-11-18T11:00:00Z", messages: closedChat, kind: LESSON },
    { id: "recent", updatedAt: "2026-11-18T11:55:00Z", messages: closedChat, kind: PRACTICE },
    { id: "native", updatedAt: "2026-11-18T11:00:00Z", messages: closedChat },
    { id: "removed", updatedAt: "2026-11-18T11:00:00Z", messages: closedChat, kind: "language-learning:fr-lesson" },
  ], { languages: ["es"] });
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(h.extractNow, ["old"], "only quiet chats of a listed language");
  assert.equal(h.starts.length, 0, "the plugin extracts nothing by itself");
  t.mock.timers.tick(5 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["old", "recent"], "recent after the rest of its 10 quiet minutes");
});

it("a quiet run that fails, is aborted or throws waits for another quiet period and runs again; one that is done, busy or refused does not", async t => {
  for (const [first, again] of [
    [{ status: "failed", batches: 0, error: "provider down" }, true], [{ status: "aborted", batches: 0, error: "stopped" }, true], [new Error("host gone"), true],
    [{ status: "done", batches: 1 }, false], [{ status: "busy" }, false], [{ status: "refused", reason: "extraction-off" }, false],
  ] as const) {
    await t.test(String((first as { status?: string }).status ?? "thrown"), async t => {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
      let n = 0;
      const h = await harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"],
        extractNow: () => { n++; if (n > 1) return { status: "done", batches: 1 }; if (first instanceof Error) throw first; return first; } });
      t.mock.timers.tick(0);
      await flush();
      h.emit("turn-settled", "c1");
      t.mock.timers.tick(10 * 60_000);
      await flush();
      assert.deepEqual(h.extractNow, ["c1"]);
      t.mock.timers.tick(10 * 60_000);
      await flush();
      assert.deepEqual(h.extractNow, again ? ["c1", "c1"] : ["c1"]);
      t.mock.timers.tick(10 * 60_000);
      await flush();
      assert.deepEqual(h.extractNow, again ? ["c1", "c1"] : ["c1"], "a run that is done waits for the next turn");
    });
  }
});

it("a startup run that fails goes through the quiet run's retry, so the backlog is tried again after another quiet period", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  let n = 0;
  const h = await harness(t, [{ id: "old", updatedAt: "2026-11-18T11:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"],
    extractNow: () => (++n === 1 ? { status: "failed", batches: 0, error: "provider down" } : { status: "done", batches: 1 }) });
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(h.extractNow, ["old"], "run at startup");
  t.mock.timers.tick(10 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["old", "old"], "tried again after a quiet period");
  t.mock.timers.tick(10 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["old", "old"], "done: waits for the next turn");
});

it("asks the host to extract a language chat once it has been quiet, and waits again when a new turn starts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  const h = await harness(t, [
    { id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON },
    { id: "native", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat },
  ], { languages: ["es"] });
  t.mock.timers.tick(0);
  await flush();
  h.emit("turn-settled", "c1");
  h.emit("turn-settled", "native");
  t.mock.timers.tick(9 * 60_000);
  h.emit("turn-started", "c1");
  t.mock.timers.tick(5 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, []);
  h.emit("turn-settled", "c1");
  t.mock.timers.tick(10 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["c1"], "a native chat never");
});

it("asks the host to extract a practice chat right after a turn that concluded a problem", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  const input = { statement: "Say: I went", payload: { form: "write_free", target: [{ form: "ir", meaning: "to go" }], modelSolution: "Fui" } };
  const pose = [
    { id: "a0", role: "assistant", content: [{ type: "toolCall", id: "p1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r0", role: "toolResult", toolCallId: "p1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, input }) },
  ];
  const conclusionTurn = [
    user("u1", "Yo fui"),
    ...concluded("pp1", { outcome: "solved", verdict: "Right." }, { call: "a1", result: "r1", toolCall: "k1" }),
    teacher("a2", "¡Bien!"),
  ];
  const h = await harness(t, [
    { id: "drill", updatedAt: "2026-11-18T12:00:00Z", messages: [...pose], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [...pose, ...conclusionTurn], kind: LESSON },
  ], { languages: ["es"] });
  t.mock.timers.tick(0);
  await flush();
  const drill = h.records.get("drill")!;
  // A turn that only poses the next problem: no flush.
  h.emit("turn-started", "drill");
  h.emit("turn-settled", "drill");
  await flush();
  assert.deepEqual(h.extractNow, []);
  // A turn that concludes it: flushed at once, below the record's chunkTokens.
  h.emit("turn-started", "drill");
  (drill as { messages: unknown[] }).messages = [...pose, ...conclusionTurn];
  h.emit("turn-settled", "drill");
  await flush();
  assert.deepEqual(h.extractNow, ["drill"]);
  // The next turn does not flush again for the same conclude; a lesson never flushes.
  h.emit("turn-started", "drill");
  h.emit("turn-settled", "drill");
  h.emit("turn-started", "lesson");
  h.emit("turn-settled", "lesson");
  await flush();
  assert.deepEqual(h.extractNow, ["drill"]);
});

it("extracts a host batch through the record kind", async t => {
  const h = await harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: "language-learning:es-lesson" }], { languages: ["es"] });
  const record = h.recordKinds.get("repository");
  await record.extract({ recordKindId: "language-learning:repository", chatId: "c1", sessionKindId: "language-learning:es-lesson", batchId: "b1", messages: closedChat, context: { messages: closedChat }, signal: new AbortController().signal });
  assert.equal(h.starts.length, 1);
  assert.match(JSON.stringify(h.starts[0]!.input.evidence), /Es casa/);
  assert.equal(h.db().batchState("c1", "b1")?.outcome, "saved");
});

it("counts chats, items, due items and skipped batches per language, and Process now asks the host to extract each language chat", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  const h = await harness(t, [
    { id: "l1", updatedAt: "2026-11-18T16:59:00Z", messages: closedChat, kind: LESSON },
    { id: "p1", updatedAt: "2026-11-18T16:59:00Z", messages: closedChat, kind: PRACTICE },
    { id: "z1", updatedAt: "2026-11-18T16:59:00Z", messages: closedChat, kind: "language-learning:zh-lesson" },
    { id: "native", updatedAt: "2026-11-18T16:59:00Z", messages: closedChat },
  ], { languages: ["es", "zh"] });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await h.db().saveBatch("l1", "b1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ modality: "wrote", task: "free_recall", help: "none", outcome: "wrong", claim: null, used_form: "caza", quote: "caza", fix: "casa", chat_id: "l1", message_id: "u1", occurred_at: "2026-11-18T16:00:00.000Z", item_ref: "a" }]);
  for (let i = 0; i < 3; i++) await h.db().recordBatchFailure("z1", "b2", "u1", "rejected", 3);
  const data = await call("overview", {});
  assert.deepEqual(data.languages, [
    { code: "es", name: "Spanish", dueToday: 1, chats: 2, items: 1, skipped: 0 },
    { code: "zh", name: "Chinese", dueToday: 0, chats: 1, items: 0, skipped: 1 },
  ]);
  await call("process-now");
  assert.deepEqual(h.extractNow, ["l1", "p1", "z1"], "every language chat, no native one");
});

it("asks the host to extract a lesson right after the turn that showed the summary card", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  const h = await harness(t, [{ id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [...closedChat], kind: LESSON }], { languages: ["es"] });
  t.mock.timers.tick(0);
  await flush();
  const lesson = h.records.get("lesson") as unknown as { messages: unknown[] };
  h.emit("turn-started", "lesson");
  lesson.messages.push(teacher("a2", "Muy bien."));
  h.emit("turn-settled", "lesson");
  await flush();
  assert.deepEqual(h.extractNow, [], "an ordinary turn waits for the quiet timer");
  h.emit("turn-started", "lesson");
  lesson.messages.push(
    { id: "a3", role: "assistant", content: [{ type: "toolCall", id: "s1", name: "lesson_summary", arguments: { words: [], patterns: [], outcomes: [] } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r3", role: "toolResult", toolCallId: "s1", toolName: "lesson_summary", content: [], details: { language: "es" }, isError: false, timestamp: 1 },
  );
  h.emit("turn-settled", "lesson");
  await flush();
  assert.deepEqual(h.extractNow, ["lesson"]);
});

it("Process now runs each chat until nothing is left and says when extraction is off or a chat is busy", async t => {
  const chats = ["l1", "l2"].map(id => ({ id, updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }));
  let script: Record<string, unknown[]> = {};
  let paidCalls = 0;
  const h = await harness(t, chats, { languages: ["es"], extractNow: chatId => script[chatId]?.shift() ?? { status: "nothing" },
    complete: async () => { paidCalls++; throw new Error("unexpected paid call"); } });
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  await new Promise(resolve => setTimeout(resolve, 0)); // let the startup pass run first
  h.extractNow.length = 0;
  script = { l1: [{ status: "done", batches: 2 }, { status: "done", batches: 1 }, { status: "nothing" }], l2: [{ status: "nothing" }] };
  const done = await call("process-now");
  assert.deepEqual(h.extractNow, ["l1", "l1", "l1", "l2"], "one press runs each chat until nothing is left");
  assert.equal(done.notice, null);
  assert.equal(typeof done.lastRunAt, "string");
  h.extractNow.length = 0;
  script = { l1: [{ status: "busy" }], l2: [{ status: "nothing" }] };
  assert.equal((await call("process-now")).notice, "A chat is busy. Try again in a moment.");
  assert.deepEqual(h.extractNow, ["l1", "l2"], "a busy chat does not stop the others");
  h.extractNow.length = 0;
  await addWord(h.db(), "es", "casa", "house");
  await call("save-repository-settings", { autoPronunciations: true });
  script = { l1: [{ status: "refused", reason: "extraction-off" }] };
  assert.equal((await call("process-now")).notice, "Extraction is switched off.");
  assert.deepEqual(h.extractNow, ["l1"], "nothing else is tried while extraction is off");
  assert.equal(paidCalls, 0, "even with missing pronunciations and automatic generation on");
});

it("the repository record declares purge, and purging one chat leaves the others' traces", async t => {
  const h = await harness(t, [], { languages: ["es"] });
  const record = h.recordKinds.get("repository");
  assert.equal(typeof record.purge, "function");
  const db = h.db();
  const o = (chat: string, id: string) => ({ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "casa", quote: "casa", fix: null, chat_id: chat, message_id: id, occurred_at: "2026-11-15T00:00:00.000Z" });
  const { itemIds: [casa] } = await db.saveBatch("gone", "b1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }], [{ ...o("gone", "m1"), item_ref: "a" }]);
  await db.saveBatch("kept", "b2", [], [{ ...o("kept", "m2"), item_id: casa! }]);
  await record.purge("gone", new AbortController().signal);
  assert.deepEqual(db.allObservations(casa!).map(row => row.chat_id), ["kept"]);
  await record.purge("kept", new AbortController().signal);
  assert.equal(db.item(casa!), undefined, "an item left with no observation goes");
});

it("asks the host to extract a practice chat when the learner dismisses a question with no turn running", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  const h = await harness(t, [
    { id: "drill", updatedAt: "2026-11-18T12:00:00Z", messages: [dismissed("x1", "pp1")], kind: PRACTICE },
    { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [dismissed("x2", "pp2")], kind: LESSON },
    { id: "other", updatedAt: "2026-11-18T12:00:00Z", messages: [user("u1", "Hola")], kind: PRACTICE },
  ], { languages: ["es"] });
  t.mock.timers.tick(0);
  await flush();
  h.extractNow.length = 0; // the start's own run over old chats
  for (const chatId of ["drill", "lesson", "other"]) h.emit("record-changed", chatId);
  await flush();
  assert.deepEqual(h.extractNow, ["drill"]);
});

it("asks again after a quiet wait when a dismissal finds an extraction already running", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  let busy = false;
  const h = await harness(t, [{ id: "drill", updatedAt: "2026-11-18T12:00:00Z", messages: [dismissed("x1", "pp1")], kind: PRACTICE }],
    { languages: ["es"], extractNow: () => ({ status: busy ? "busy" : "done" }) });
  t.mock.timers.tick(60 * 60_000);
  await flush();
  h.extractNow.length = 0;
  busy = true;
  h.emit("record-changed", "drill");
  await flush();
  t.mock.timers.tick(10 * 60_000);
  await flush();
  busy = false;
  t.mock.timers.tick(10 * 60_000);
  await flush();
  t.mock.timers.tick(24 * 60 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["drill", "drill", "drill"], "until it is read, and no longer");
});

it("still reads a dismissal when an extraction started before it finishes done", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T12:00:00Z") });
  let answer: () => unknown = () => ({ status: "done" });
  const h = await harness(t, [{ id: "drill", updatedAt: "2026-11-18T12:00:00Z", messages: [dismissed("x1", "pp1")], kind: PRACTICE }],
    { languages: ["es"], extractNow: () => answer() });
  let finishOld!: (result: { status: string }) => void;
  answer = () => new Promise(resolve => { finishOld = resolve; });
  t.mock.timers.tick(60 * 60_000); // the old run starts and stays at work
  await flush();
  h.extractNow.length = 0;
  answer = () => ({ status: "busy" });
  h.emit("record-changed", "drill");
  await flush();
  finishOld({ status: "done" });
  await flush();
  t.mock.timers.tick(10 * 60_000);
  await flush();
  answer = () => ({ status: "done" });
  t.mock.timers.tick(10 * 60_000);
  await flush();
  assert.deepEqual(h.extractNow, ["drill", "drill", "drill"]);
});

it("reads nothing from a chat older than the repository, as a development build's chats are", async t => {
  const h = await harness(t, [{ id: "old", updatedAt: "2026-11-18T12:00:00Z", createdAt: "2026-11-15T00:00:00Z", messages: closedChat, kind: "language-learning:es-lesson" }], { languages: ["es"] });
  const record = h.recordKinds.get("repository");
  await record.extract({ recordKindId: "language-learning:repository", chatId: "old", sessionKindId: "language-learning:es-lesson", batchId: "b1", messages: closedChat, context: { messages: closedChat }, signal: new AbortController().signal });
  assert.equal(h.starts.length, 0);
  assert.equal(h.db().batchState("old", "b1"), undefined);
});

it("a removal keeps a word another session's saved question used, though its turn never settled", async t => {
  const input = { statement: "?", payload: { form: "write_cued", target: [{ form: "casa" }], modelSolution: "casa" } };
  const messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "d1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, input }) },
  ];
  const h = await harness(t, [{ id: "gone", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }, { id: "other", updatedAt: "2026-11-18T12:00:00Z", messages, kind: PRACTICE }], { languages: ["es"] });
  await h.db().saveBroughtWords("es", [{ form: "casa", meaning: "house" }], "gone");
  await h.recordKinds.get("repository").purge("gone", new AbortController().signal);
  assert.deepEqual(h.db().itemsIn("es").map(i => i.form), ["casa"]);
});

it("a removal drops the session's stuck write, and keeps a word another session used though there is no room to record the use", async t => {
  const input = { statement: "?", payload: { form: "write_cued", target: [{ form: "casa" }], modelSolution: "casa" } };
  const messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "d1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, input }) },
  ];
  const h = await harness(t, [{ id: "gone", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }, { id: "other", updatedAt: "2026-11-18T12:00:00Z", messages, kind: PRACTICE }], { languages: ["es"] });
  await h.db().saveBroughtWords("es", [{ form: "casa", meaning: "house" }], "gone");
  const limit = LIMITS.rows;
  t.after(() => { LIMITS.rows = limit; });
  LIMITS.rows = 1; // No room for the use row beside the word.
  await h.recordKinds.get("repository").purge("gone", new AbortController().signal);
  assert.deepEqual(h.db().itemsIn("es").map(i => i.form), ["casa"]);
});

/** One session saved a word, and another's saved question used it, though that turn never settled. */
async function sharedWord(t: TestContext) {
  const input = { statement: "?", payload: { form: "write_cued", target: [{ form: "casa" }], modelSolution: "casa" } };
  const messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "d1", toolName: "drill", content: [], isError: false, timestamp: 1,
      ...posed({ problemId: "p1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, input }) },
  ];
  const h = await harness(t, [{ id: "owner", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }, { id: "asked", updatedAt: "2026-11-18T12:00:00Z", messages, kind: PRACTICE }], { languages: ["es"] });
  await h.db().saveBroughtWords("es", [{ form: "casa", meaning: "house" }], "owner");
  return h;
}

for (const order of [["asked", "owner"], ["owner", "asked"]]) {
  it(`removing two sessions together, ${order[0]} first, leaves no trace of either while both can still be read`, async t => {
    const h = await sharedWord(t);
    for (const chatId of order) await h.recordKinds.get("repository").purge(chatId, new AbortController().signal);
    assert.deepEqual(h.db().itemsIn("es"), []);
  });
}

it("a session whose removal failed no longer keeps a word it used", async t => {
  const h = await sharedWord(t);
  const record = h.recordKinds.get("repository");
  await assert.rejects(record.purge("asked", AbortSignal.abort()));
  await record.purge("owner", new AbortController().signal);
  assert.deepEqual(h.db().itemsIn("es"), []);
});

it("finishes a removal at the next start without being asked again, and never records that session again", async t => {
  const h = await harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await h.db().saveBroughtWords("es", [{ form: "casa", meaning: "house" }], "c1");
  await assert.rejects(h.recordKinds.get("repository").purge("c1", AbortSignal.abort()));
  assert.deepEqual(h.db().itemsIn("es"), [], "not shown while the removal is pending");
  assert.equal(h.db().holdsTraces("c1"), true);
  await h.restart();
  assert.equal(h.db().holdsTraces("c1"), false);
  assert.equal(h.purged.at(-1), "c1", "the speech part is told too");
  assert.deepEqual(await h.db().saveBroughtWords("es", [{ form: "perro", meaning: "dog" }], "c1"), []);
  await h.recordKinds.get("repository").extract({ recordKindId: "language-learning:repository", chatId: "c1", sessionKindId: LESSON, batchId: "b1",
    messages: closedChat, context: { messages: closedChat }, signal: new AbortController().signal });
  assert.equal(h.starts.length, 0, "no model reads it");
  assert.equal(h.db().batchState("c1", "b1"), undefined);
});
