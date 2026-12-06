// Saving the words a question brings when the turn settles.
import assert from "node:assert/strict";
import { it } from "node:test";
import { LESSON, PRACTICE, flush, harness } from "./backend-harness.ts";

it("saves the words a practice question brings, with their meanings, when the turn that posed it settles, even if the learner then dismisses it; a word saved by known spelling or mark variant saves nothing", async t => {
  const h = harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: PRACTICE }, { id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: LESSON }], { languages: ["es"] });
  const store = h.db();
  const answer = { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, usage: null, fix: null, chat_id: "old", occurred_at: "2026-11-15T00:00:00.000Z" };
  store.saveBatch("old", "b1", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }, { ref: "cafe", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }],
    [{ ...answer, message_id: "m1", used_form: "fui", quote: "fui", item_ref: "ir" }, { ...answer, message_id: "m2", used_form: "café", quote: "café", item_ref: "cafe" }]);
  const before = store.itemsIn("es").length;
  const turn = (chatId: string, n: number, target: object[], isError = false) => {
    const input = { statement: "?", mode: "recall", modelSolution: "x", payload: { form: "write_cued", target } };
    h.emit("turn-started", chatId);
    (h.records.get(chatId) as unknown as { messages: unknown[] }).messages.push(
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `d${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: `r${n}`, role: "toolResult", toolCallId: `d${n}`, toolName: "drill", content: [], isError, timestamp: 1,
        details: isError ? null : { pluginProblem: { problemId: `p${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1, input } } },
    );
    h.emit("turn-settled", chatId);
  };
  turn("practice", 1, [{ form: "vecino", meaning: "neighbour" }, { form: "fui", meaning: "I went" }, { form: "ca\u00ADfé", meaning: "coffee" }, { form: "ni…ni", meaning: "neither…nor" }]);
  await flush();
  const vecino = store.itemByKey("es", "vecino")!;
  assert.deepEqual([vecino.form, vecino.kind, vecino.meaning], ["vecino", "word", "neighbour"]);
  assert.equal(store.itemByKey("es", "ni…ni")!.kind, "expression");
  assert.equal(store.itemsIn("es").length, before + 2, "a known spelling and a mark variant of a saved word save nothing");
  assert.equal(store.schedule(vecino.id), undefined);
  assert.ok(!store.scheduledItems("es").some(item => item.id === vecino.id), "not due before its first rated answer");
  h.emit("turn-started", "practice");
  (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
    { id: "k1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "dismissed" } }], stopReason: "toolUse", timestamp: 1 },
    { id: "kr1", role: "toolResult", toolCallId: "c1", toolName: "conclude", content: [], details: null, isError: false, timestamp: 1 });
  h.emit("turn-settled", "practice");
  await flush();
  assert.ok(store.itemByKey("es", "vecino"), "it stays saved after a dismissal");
  turn("practice", 2, [{ form: "vecina", meaning: "neighbour" }], true);
  turn("lesson", 3, [{ form: "plaza", meaning: "square" }]);
  await flush();
  assert.equal(store.itemByKey("es", "vecina"), undefined, "a pose the host refused brings nothing");
  assert.equal(store.itemByKey("es", "plaza"), undefined, "only practice chats");
});

// ─── "new" at settle ────────────────
it("when the posing turn settles, a target entry and a hinge token marked new are saved beside the saved word, one word per letters per turn, and a later turn's second new saves another", async t => {
  const h = harness(t, [{ id: "practice", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:ar-practice" }], { languages: ["ar"] });
  const store = h.db();
  store.saveBatch("old", "b1", [{ ref: "went", language: "ar", kind: "word", form: "ذهب", form_key: "ذهب", meaning: "went" }, { ref: "ring", language: "ar", kind: "word", form: "خاتم", form_key: "خاتم", meaning: "ring" }], []);
  let n = 0;
  const pose = (typeId: string, toolName: string, payload: object) => {
    const input = { statement: "?", mode: "recall", modelSolution: "x", payload };
    n++;
    (h.records.get("practice") as unknown as { messages: unknown[] }).messages.push(
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `d${n}`, name: toolName, arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: `r${n}`, role: "toolResult", toolCallId: `d${n}`, toolName, content: [], isError: false, timestamp: 1,
        details: { pluginProblem: { problemId: `p${n}`, pluginId: "language-learning", typeId, contractVersion: 1, input } } });
  };
  const gold = { form: "ذهب", meaning: "gold", new: true };
  const hinge = { target: [{ id: 2 }], language: "ar", questions: [], text: [[{ w: "اشترى", meaning: "bought" }, { w: "خاتم", meaning: "ring" }, { w: "ذهب", meaning: "gold", new: true }, { w: "." }]] };
  h.emit("turn-started", "practice");
  pose("drill", "drill", { form: "write_cued", target: [gold] });
  pose("hinge_reading", "hinge_reading", hinge);
  h.emit("turn-settled", "practice");
  await flush();
  assert.deepEqual(store.itemsIn("ar").map(i => [i.id, i.form, i.meaning]), [[1, "ذهب", "went"], [2, "خاتم", "ring"], [3, "ذهب", "gold"]], "one word ذهب gold");
  h.emit("turn-started", "practice");
  pose("hinge_reading", "hinge_reading", hinge);
  h.emit("turn-settled", "practice");
  await flush();
  assert.deepEqual(store.itemsIn("ar").filter(i => i.form === "ذهب").map(i => i.meaning), ["went", "gold", "gold"], "a later turn's second new saves a third word");
  h.emit("turn-started", "practice");
  pose("hinge_reading", "hinge_reading", { ...hinge, text: [[{ w: "خاتم", meaning: "ring" }, { w: "ذهب", meaning: "gold" }]] });
  h.emit("turn-settled", "practice");
  await flush();
  assert.equal(store.itemsIn("ar").length, 4, "a token without new saves nothing");
});

it("when a lesson turn settles, a target entry marked new on a quiz, a typed task, a correction scene or a Listening question is saved beside the saved word, one word per letters per turn; a refused pose and an entry without new save nothing", async t => {
  const h = harness(t, [{ id: "lesson", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:ar-lesson" }], { languages: ["ar"] });
  const store = h.db();
  const word = (ref: string, form: string, meaning: string) => ({ ref, language: "ar", kind: "word" as const, form, form_key: form, meaning });
  store.saveBatch("old", "b1", [word("went", "ذهب", "went"), word("eye", "عين", "eye"), word("ring", "خاتم", "ring")], []);
  let n = 0;
  const messages = () => (h.records.get("lesson") as unknown as { messages: unknown[] }).messages;
  /** A host tool (quiz) with `target` in its arguments, and its result. */
  const quiz = (target: object[], isError = false) => {
    n++;
    messages().push({ id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `q${n}`, name: "quiz", arguments: { question: "?", type: "check", nodeId: "n1", target } }], stopReason: "toolUse", timestamp: 1 },
      { id: `r${n}`, role: "toolResult", toolCallId: `q${n}`, toolName: "quiz", content: [], details: null, isError, timestamp: 1 });
  };
  /** A plugin question (a typed task, a scene, a Listening question) with `target` in its payload. */
  const question = (name: string, target: object[]) => {
    n++;
    messages().push({ id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `q${n}`, name, arguments: {} }],
      lhQuestions: { "0": { questionId: `qq${n}`, variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { target } } } }, stopReason: "toolUse", timestamp: 1 });
  };
  const turn = async (pose: () => void) => { h.emit("turn-started", "lesson"); pose(); h.emit("turn-settled", "lesson"); await flush(); };
  const forms = () => store.itemsIn("ar").map(i => [i.form, i.meaning]);
  await turn(() => quiz([{ form: "ذهب", meaning: "gold", new: true }]));
  assert.deepEqual(forms().at(-1), ["ذهب", "gold"], "a quiz");
  await turn(() => question("typed_question", [{ form: "عين", meaning: "spring", new: true }]));
  await turn(() => question("correction_scene", [{ form: "خاتم", meaning: "seal", new: true }]));
  await turn(() => question("listening_question", [{ form: "عين", meaning: "spy", new: true }]));
  assert.deepEqual(forms().slice(3), [["ذهب", "gold"], ["عين", "spring"], ["خاتم", "seal"], ["عين", "spy"]], "a typed task, a scene and a Listening question");
  await turn(() => { quiz([{ form: "خاتم", meaning: "signet", new: true }]); question("typed_question", [{ form: "خاتم", meaning: "signet", new: true }]); });
  assert.deepEqual(forms().filter(([form]) => form === "خاتم").map(([, meaning]) => meaning), ["ring", "seal", "signet"], "one word per letters per turn");
  const count = store.itemsIn("ar").length;
  await turn(() => quiz([{ form: "ذهب", meaning: "coin", new: true }], true));
  assert.equal(store.itemsIn("ar").length, count, "a pose the host refused brings nothing");
  await turn(() => quiz([{ form: "بيت", meaning: "house" }]));
  assert.equal(store.itemsIn("ar").length, count, "a lesson entry without new saves nothing at settle");
});

it("a drill entry marked new saves Schloss \"lock\" beside Schloss \"castle\", and замо́к \"lock\" beside за́мок \"castle\" under its own key", async t => {
  const h = harness(t, [{ id: "de", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:de-practice" }, { id: "ru", updatedAt: "2026-11-18T12:00:00Z", messages: [], kind: "language-learning:ru-practice" }], { languages: ["de", "ru"] });
  const store = h.db();
  store.saveBatch("old", "b1", [{ ref: "s", language: "de", kind: "word", form: "Schloss", form_key: "schloss", meaning: "castle" }, { ref: "z", language: "ru", kind: "word", form: "за́мок", form_key: "за́мок", meaning: "castle" }], []);
  const turn = (chatId: string, target: object[]) => {
    const input = { statement: "?", mode: "recall", modelSolution: "x", payload: { form: "write_cued", target } };
    h.emit("turn-started", chatId);
    (h.records.get(chatId) as unknown as { messages: unknown[] }).messages.push(
      { id: `a-${chatId}`, role: "assistant", content: [{ type: "toolCall", id: `d-${chatId}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: `r-${chatId}`, role: "toolResult", toolCallId: `d-${chatId}`, toolName: "drill", content: [], isError: false, timestamp: 1,
        details: { pluginProblem: { problemId: `p-${chatId}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1, input } } });
    h.emit("turn-settled", chatId);
  };
  turn("de", [{ form: "Schloss", meaning: "lock", new: true }]);
  turn("ru", [{ form: "замо́к", meaning: "lock", new: true }]);
  await flush();
  assert.deepEqual(store.itemsIn("de").map(i => [i.form, i.meaning]), [["Schloss", "castle"], ["Schloss", "lock"]]);
  assert.deepEqual(store.itemsIn("ru").map(i => [i.form_key, i.meaning]), [["за́мок", "castle"], ["замо́к", "lock"]]);
});
