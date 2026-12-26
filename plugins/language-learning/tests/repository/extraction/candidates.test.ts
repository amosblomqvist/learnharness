import assert from "node:assert/strict";
import { it } from "node:test";
import { LISTED_CAP, SPELLING_CAP, candidateBlock, findCandidates, lookAlikes, resolverListed, tokenSiblings } from "../../../src/repository/extraction/candidates.ts";
import type { Store } from "../../../src/repository/store/store.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { renderAll, selectBatch, type LhMessage } from "../../../src/repository/extraction/transcript.ts";
import { tempStore } from "../helpers.ts";

const L = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 1 });
const T = (id: string, text: string) => ({ id, role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 1 });
let n = 0;

/** Saves an item with one observation; `spelling` is a right answer that becomes an alias. */
async function save(store: Store, language: string, form: string, opts: { kind?: "word" | "expression"; spelling?: string; at?: string } = {}): Promise<number> {
  const id = `m${++n}`;
  const used = opts.spelling ?? form;
  const { itemIds } = await store.saveBatch("c1", id, [{ ref: "x", language, kind: opts.kind ?? "word", form, form_key: formKey(form, language), meaning: `${form} meaning` }],
    [{ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: used, quote: used, fix: null, chat_id: "c1", message_id: id,
      occurred_at: opts.at ?? "2026-11-01T00:00:00.000Z", item_ref: "x" }]);
  return itemIds[0]!;
}

async function setup(t: { after(fn: () => void): void }) {
  const temp = await tempStore(); t.after(temp.dispose);
  return temp.store;
}

const batchOf = (messages: unknown[]) => {
  const all = renderAll(messages as LhMessage[]);
  return selectBatch(all, new Set(all.map(m => m.id)))!;
};
const found = (store: Store, language: string, messages: unknown[], drill: { handedOut: number[] } | null = null) =>
  findCandidates(store, language, batchOf(messages), drill).map(c => [c.form, c.why]);

it("matches whole words in spaced scripts, exactly and without accents, and never inside a word", async t => {
  const store = await setup(t);
  await save(store, "es", "ir");
  await save(store, "es", "café");
  await save(store, "es", "tener ganas de");
  await save(store, "es", "mesa");
  assert.deepEqual(found(store, "es", [L("u1", "Quiero decir que tengo GANAS de un cafe"), T("a1", "Muy bien. Tener ganas de ir.")]), [
    ["café", 'spelling "café"'], // learner line, accent-free
    ["tener ganas de", 'spelling "tener ganas de"'], // teacher line, longer first
    ["ir", 'spelling "ir"'],
  ]);
});

it("matches a remembered spelling and names it", async t => {
  const store = await setup(t);
  await save(store, "es", "ir", { spelling: "fui" });
  assert.deepEqual(found(store, "es", [L("u1", "Ayer fui al cine"), T("a1", "Bien.")]), [["ir", 'spelling "fui"']]);
});

it("searches the text in scripts written without spaces", async t => {
  const store = await setup(t);
  await save(store, "zh", "把");
  await save(store, "zh", "书");
  await save(store, "zh", "猫");
  assert.deepEqual(found(store, "zh", [L("u1", "我把书放在桌子上"), T("a1", "很好")]).map(c => c[0]), ["把", "书"]);
});

it("matches a paired phrase only when its parts occur in order inside one message", async t => {
  const store = await setup(t);
  await save(store, "zh", "一…就", { kind: "expression" });
  await save(store, "es", "no solo…sino también", { kind: "expression" });
  assert.deepEqual(found(store, "zh", [L("u1", "我一到家就睡觉"), T("a1", "对")]).map(c => c[0]), ["一…就"]);
  assert.deepEqual(found(store, "zh", [L("u1", "我就一个"), T("a1", "对")]), [], "wrong order");
  assert.deepEqual(found(store, "zh", [L("u1", "我一到家"), T("a1", "就睡觉吗？")]), [], "split across messages");
  assert.deepEqual(found(store, "es", [L("u1", "No solo canta, sino también baila"), T("a1", "Sí")]).map(c => c[0]), ["no solo…sino también"]);
});

it("ignores context lines and the app's checks", async t => {
  const store = await setup(t);
  await save(store, "es", "perro");
  const messages = [L("u0", "un perro"), T("a0", "Bien."), L("u1", "hola"), T("a1", "Hola.")];
  const all = renderAll(messages as unknown as LhMessage[]);
  const second = selectBatch(all, new Set(["u1", "a1"]));
  assert.ok(second && second.context.length > 0);
  assert.deepEqual(findCandidates(store, "es", second, null), []);
});

it("keeps at most 50 spelling matches: learner lines first, then longer spellings, then the most recently observed", async t => {
  const store = await setup(t);
  const words = Array.from({ length: SPELLING_CAP + 5 }, (_, i) => `w${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
  for (const w of words) await save(store, "es", w);
  await save(store, "es", "old", { at: "2026-01-01T00:00:00.000Z" });
  await save(store, "es", "new", { at: "2026-11-10T00:00:00.000Z" });
  await save(store, "es", "longest", { at: "2026-01-01T00:00:00.000Z" });
  await save(store, "es", "teacherword");
  const list = findCandidates(store, "es", batchOf([L("u1", `${words.join(" ")} old new longest`), T("a1", "teacherword")]), null);
  assert.equal(list.length, SPELLING_CAP);
  assert.deepEqual(list.slice(0, 2).map(c => c.form), ["longest", "new"], "longer spellings first, then the most recently observed");
  assert.ok(!list.some(c => c.form === "teacherword"), "teacher-only matches come after learner matches");
  assert.ok(!list.some(c => c.form === "old"), "the oldest of equal length drops");
});

it("writes the candidate block", () => {
  assert.deepEqual(candidateBlock([]), ["Saved items found in this batch: none."]);
  assert.deepEqual(candidateBlock([{ id: 40, form: "ser", kind: "word", meaning: "to be", why: 'spelling "fue"' }]), [
    "Saved items found in this batch (answer with the id when the learner's word is one of these):",
    '[40] ser (word): to be. Found as: spelling "fue"',
  ]);
});

const quiz = (msgId: string, callId: string, target: unknown) =>
  ({ id: msgId, role: "assistant", content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { question: "?", target } }], stopReason: "toolUse", timestamp: 1 });

it("always lists declared and handed-out items first, also past the cap", async t => {
  const store = await setup(t);
  const ir = await save(store, "es", "ir"), ser = await save(store, "es", "ser"), casa = await save(store, "es", "casa");
  for (let i = 0; i < SPELLING_CAP + 2; i++) await save(store, "es", `p${i}`);
  const words = Array.from({ length: SPELLING_CAP + 2 }, (_, i) => `p${i}`).join(" ");
  const list = findCandidates(store, "es", batchOf([quiz("a0", "call_3", [{ id: ir }, { form: "Casa" }, { form: "nuevo" }, { id: 999 }]), L("u1", `${words} casa`), T("a1", "Bien.")]), null);
  assert.equal(list.length, SPELLING_CAP + 2);
  assert.deepEqual(list.slice(0, 2).map(c => [c.id, c.why]), [[ir, "declared in [call_3]"], [casa, "declared in [call_3]"]]);
  assert.ok(!list.slice(2).some(c => c.id === casa), "listed once");
  assert.ok(!list.some(c => c.id === ser));
});

it("reads declarations in the context lines too", async t => {
  const store = await setup(t);
  const ir = await save(store, "es", "ir");
  const all = renderAll([quiz("a0", "q1", [{ id: ir }]), L("u1", "fui"), T("a1", "Bien."), L("u2", "otra"), T("a2", "Bien.")] as unknown as LhMessage[]);
  const second = selectBatch(all, new Set(["u2", "a2"]))!;
  assert.ok(second.context.some(m => m.id === "a0"));
  assert.deepEqual(findCandidates(store, "es", second, null).map(c => [c.id, c.why]), [[ir, "declared in [q1]"]]);
});

it("in a drill, lists only declared and handed-out items, with no spelling scan", async t => {
  const store = await setup(t);
  const ir = await save(store, "es", "ir"), ser = await save(store, "es", "ser"), casa = await save(store, "es", "casa");
  const list = found(store, "es", [quiz("a0", "p1", [{ id: ir }]), L("u1", "ir ser casa"), T("a1", "Bien.")], { handedOut: [ir, ser] });
  assert.deepEqual(list, [["ir", "declared in [p1]"], ["ser", "handed out for this practice session"]]);
  assert.ok(casa);
});

it("lookAlikes still offers an accent variant to the background check", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const cafe = await save(store, "es", "café");
  assert.deepEqual(lookAlikes(store, "es", "cafe").map(c => [c.id, c.form, c.why]), [[cafe, "café", "accent"]]);
});

it("tokenSiblings finds the saved words that hold a form as whole words, splitting at apostrophes and never at hyphens, at most 5, none in a script written without spaces; lookAlikes offers them as a shared word", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const eau = await save(store, "fr", "l'eau");
  await save(store, "fr", "l'eau-de-vie");
  const casa = await save(store, "pt", "a casa");
  await save(store, "pt", "chamar-se");
  const cafe = await save(store, "es", "el café");
  await save(store, "ja", "日本人");
  const ids = (language: string, key: string) => tokenSiblings(store, language, key).map(item => item.id);
  assert.deepEqual(ids("fr", "eau"), [eau], "l'eau holds eau; l'eau-de-vie is not split at its hyphens");
  assert.deepEqual(ids("pt", "casa"), [casa]);
  assert.deepEqual(ids("pt", "chamar"), [], "no hyphen split");
  assert.deepEqual(ids("pt", "a casa"), [], "a saved word equal to the form is not its sibling");
  assert.deepEqual(ids("ja", "日本"), [], "a script written without spaces has no whole words to share");
  for (let i = 0; i < 7; i++) await save(store, "de", `das Haus ${i}`);
  assert.equal(tokenSiblings(store, "de", "haus").length, 5, "at most 5");
  assert.deepEqual(lookAlikes(store, "es", formKey("café", "es")).map(c => [c.id, c.form, c.why]), [[cafe, "el café", "shared word"]], "a new form inside a saved word");
});

it("a declared form lists every saved word with its letters, each by its id", async t => {
  const store = await setup(t);
  const went = await save(store, "ar", "ذهب"), gold = await save(store, "ar", "ذهب");
  await save(store, "ar", "ذهبي");
  assert.deepEqual(findCandidates(store, "ar", batchOf([quiz("a0", "q1", [{ form: "ذهب" }]), L("u1", "ذهب"), T("a1", "Bien.")]), { handedOut: [] }).map(c => [c.id, c.why]),
    [[went, "declared in [q1]"], [gold, "declared in [q1]"]]);
});

it("the resolver's listed words are the batch's declared words, never cut, then the others in order, cut after 50, each with its pronunciations", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const ids: number[] = [];
  for (let i = 0; i < 72; i++) ids.push(await save(store, "es", `palabra${i}`));
  await store.replacePronunciations(ids[2]!, [{ pronunciation: "pa", notation: "ipa", meaning: "x" }], "2026-11-28T10:00:00.000Z");
  const row = (id: number, why: string) => ({ id, form: store.item(id)!.form, kind: "word", meaning: store.item(id)!.meaning, why });
  const candidates = [row(ids[0]!, "declared in [c1]"), row(ids[1]!, "declared in [c1], [c2]"), ...ids.slice(2).map(id => row(id, "handed out for this practice session"))];
  const listed = resolverListed(store, candidates);
  assert.equal(LISTED_CAP, 50);
  assert.deepEqual(listed.map(c => [c.id, c.why]), [[ids[0], "declared"], [ids[1], "declared"], ...ids.slice(2, 52).map(id => [id, "listed"])]);
  assert.deepEqual(listed[2]!.pronunciations, [{ pronunciation: "pa", meaning: "x" }]);
  const declared = ids.slice(0, 60).map(id => row(id, "declared in [c1]"));
  assert.equal(resolverListed(store, declared).length, 60, "declared words are never cut");
});
