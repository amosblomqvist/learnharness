// The get-pronunciations handler.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { PRONUNCIATION_INSTRUCTIONS } from "../../src/repository/words/pronunciation.ts";
import { LESSON, closedChat, ev, flush, harness } from "./backend-harness.ts";
import { addMeaning } from "./helpers.ts";

// ─── The get-pronunciations handler ─────
const reply = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text }], stopReason, timestamp: 1 });

async function pronunciationSetup(t: TestContext, opts: { pin?: unknown; complete?: (request: any) => Promise<unknown>; asked?: () => Promise<void> } = {}) {
  const requests: any[] = [];
  const pin = "pin" in opts ? opts.pin : { model: { provider: "fake", id: "extractor" }, thinkingLevel: "low" };
  const h = await harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es", "zh"],
    catalog: async () => { await opts.asked?.(); return { rolePins: { extractor: pin, auditor: { model: { provider: "fake", id: "auditor" } } } }; },
    complete: async request => { requests.push(request); return opts.complete ? opts.complete(request) : reply("{}"); } });
  await flush();
  const db = h.db();
  const word = (ref: string, form: string, language = "zh", meaning = `${form} meaning`) => ({ ref, language, kind: "word" as const, form, form_key: form, meaning });
  await db.saveBatch("c1", "b1", [word("xing", "行"), word("hao", "好"), word("chi", "吃"), word("haus", "haus", "es", "house")], [
    { ...ev("u1", { quote: "这个不行", used_form: "行" }), item_ref: "xing" },
    { ...ev("u2", { quote: "我们行了", used_form: "行", occurred_at: "2026-11-18T11:00:00.000Z" }), item_ref: "xing" },
    { ...ev("u3", { quote: "行不行", used_form: "行", outcome: "wrong", fix: "行", occurred_at: "2026-11-18T12:00:00.000Z" }), item_ref: "xing" },
    { ...ev("u4", { quote: "行", used_form: "行", occurred_at: "2026-11-18T09:00:00.000Z" }), item_ref: "xing" },
    { ...ev("u1", { quote: "好" }), item_ref: "hao" },
    { ...ev("u1", { quote: "吃" }), item_ref: "chi" },
    { ...ev("u1", { quote: "haus" }), item_ref: "haus" },
  ]);
  const ids = Object.fromEntries(db.itemSummaries(null).map(i => [i.form, i.id])) as Record<string, number>;
  const call = async (input: unknown) => await h.handlers.get("get-pronunciations")!(input) as any;
  return { h, db, ids, call, requests };
}
const answer = (words: { id: number; rows: [string, string][] }[]) =>
  JSON.stringify({ words: words.map(w => ({ id: w.id, pronunciations: w.rows.map(([pronunciation, meaning]) => ({ pronunciation, notation: "pinyin", meaning })) })) });

it("get-pronunciations makes one user call with the extractor's model, a timeout and a token cap, sends the notation in use and the right-answer sentences, and replaces each good word's rows", async t => {
  let s!: Awaited<ReturnType<typeof pronunciationSetup>>;
  s = await pronunciationSetup(t, { complete: async () => reply(`\`\`\`json\n${answer([{ id: s.ids["行"]!, rows: [["xíng", "to walk"], ["háng", "a row"]] }, { id: s.ids["好"]!, rows: [["hǎo", "good"]] }])}\n\`\`\``) });
  await s.db.replacePronunciations(s.ids["吃"]!, [{ pronunciation: "chī", notation: "pinyin", meaning: "eat" }], "2026-11-01T00:00:00.000Z");
  await s.db.replacePronunciations(s.ids["行"]!, [{ pronunciation: "old", notation: "pinyin", meaning: "old" }], "2026-11-01T00:00:00.000Z");
  const result = await s.call({ itemIds: [s.ids["行"], s.ids["好"]], regenerate: true });
  assert.equal(s.requests.length, 1, "one call for the batch");
  const request = s.requests[0];
  assert.equal(request.purpose, "user");
  assert.deepEqual(request.model, { provider: "fake", id: "extractor", thinkingLevel: "low" }, "the extractor's model, as the pipeline picks it");
  assert.ok(request.options.timeoutMs > 0 && request.options.maxTokens > 0);
  assert.equal(request.context.systemPrompt, PRONUNCIATION_INSTRUCTIONS);
  assert.equal(request.context.messages.length, 1);
  assert.equal(request.context.messages[0].role, "user");
  const sent = JSON.parse(request.context.messages[0].content);
  assert.deepEqual(sent, { language: "zh", languageName: "Chinese", notationInUse: "pinyin", words: [
    { id: s.ids["行"], form: "行", kind: "word", meaning: "行 meaning", sentences: ["我们行了", "这个不行"] },
    { id: s.ids["好"], form: "好", kind: "word", meaning: "好 meaning", sentences: ["好"] },
  ] }, "the notation of the other words; the two newest right answers holding the word");
  assert.equal(result.error, null);
  assert.deepEqual([result.saved, result.failed], [2, 0]);
  assert.deepEqual(result.results.map((r: any) => [r.itemId, r.ok, r.pronunciations.map((p: any) => p.pronunciation), r.stale]), [[s.ids["行"], true, ["xíng", "háng"], false], [s.ids["好"], true, ["hǎo"], false]]);
  assert.deepEqual(s.db.pronunciations(s.ids["行"]!).map(r => r.pronunciation), ["xíng", "háng"], "the old rows are replaced");
  assert.ok(s.db.item(s.ids["行"]!)!.pronunciations_fetched_at);
});

it("get-pronunciations saves the good words of a partly failed answer and reports how many failed", async t => {
  let s!: Awaited<ReturnType<typeof pronunciationSetup>>;
  s = await pronunciationSetup(t, { complete: async () => reply(answer([{ id: s.ids["行"]!, rows: [["xíng", "to walk"]] }, { id: s.ids["好"]!, rows: [] }])) });
  const result = await s.call({ itemIds: [s.ids["行"], s.ids["好"], s.ids["吃"]] });
  assert.equal(result.error, null);
  assert.deepEqual([result.saved, result.failed], [1, 2]);
  assert.deepEqual(result.results.map((r: any) => [r.itemId, r.ok]), [[s.ids["行"], true], [s.ids["好"], false], [s.ids["吃"], false]]);
  assert.ok(result.results.filter((r: any) => !r.ok).every((r: any) => r.reason));
  assert.deepEqual(s.db.pronunciations(s.ids["好"]!), [], "a failed word is untouched");
});

it("get-pronunciations never throws: no pinned model, a failed call, an error stop or a malformed answer each save nothing and keep the old rows", async t => {
  const cases: [string, { pin?: unknown; complete?: () => Promise<unknown> }, string, number][] = [
    ["no model pinned", { pin: null }, "no_model", 0],
    ["the call rejects", { complete: async () => { throw new Error("provider down"); } }, "call_failed", 1],
    ["the call ends in an error", { complete: async () => ({ ...reply(""), stopReason: "error", errorMessage: "overloaded" }) }, "call_failed", 1],
    ["the call is aborted", { complete: async () => reply("", "aborted") }, "call_failed", 1],
    ["the answer is not JSON", { complete: async () => reply("Sure! xíng") }, "malformed", 1],
    ["the answer has no words", { complete: async () => reply("{\"rows\": []}") }, "malformed", 1],
  ];
  for (const [name, opts, error, calls] of cases) {
    const s = await pronunciationSetup(t, opts);
    await s.db.replacePronunciations(s.ids["行"]!, [{ pronunciation: "xíng", notation: "pinyin", meaning: "old" }], "2026-11-01T00:00:00.000Z");
    const result = await s.call({ itemIds: [s.ids["行"], s.ids["好"]], regenerate: true });
    assert.equal(result.error, error, name);
    assert.ok(result.message, name);
    assert.equal(s.requests.length, calls, name);
    assert.deepEqual([result.saved, result.failed], [0, 2], name);
    assert.deepEqual(s.db.pronunciations(s.ids["行"]!).map(r => r.meaning), ["old"], `${name}: the old rows stay`);
    assert.equal(s.db.item(s.ids["行"]!)!.pronunciations_fetched_at, "2026-11-01T00:00:00.000Z", name);
    assert.deepEqual(s.db.pronunciations(s.ids["好"]!), [], name);
  }
});

it("with no model pinned, get-pronunciations points to the extractor model, the Cheap model in Settings → Agent", async t => {
  const s = await pronunciationSetup(t, { pin: null });
  const result = await s.call({ itemIds: [s.ids["行"]] });
  assert.equal(result.error, "no_model");
  assert.doesNotMatch(result.message, /Settings → Agents/);
  assert.match(result.message, /Cheap\**\)? ?.*Settings → Agent\b/);
});

it("get-pronunciations refuses no words, more than 50 and words of two languages, with no call", async t => {
  const s = await pronunciationSetup(t);
  const many = Array.from({ length: 51 }, (_, i) => `w${i}`);
  await s.db.saveBatch("c1", "many", many.map(form => ({ ref: form, language: "zh", kind: "word" as const, form, form_key: form, meaning: form })),
    many.map((form, i) => ({ ...ev(`m${i}`), item_ref: form })));
  const fifty = s.db.itemSummaries("zh").filter(i => i.form.startsWith("w")).map(i => i.id);
  for (const [name, input] of [["none", { itemIds: [] }], ["51 words", { itemIds: fifty }], ["no list", {}], ["not numbers", { itemIds: ["行"] }], [ "null", null],
    ["two languages", { itemIds: [s.ids["行"], s.ids.haus] }], ["two languages and a removed word", { itemIds: [99_999, s.ids["行"], s.ids.haus] }],
    ["not a boolean", { itemIds: [s.ids["行"]], regenerate: "true" }]] as const) {
    const result = await s.call(input);
    assert.equal(result.error, "invalid_request", name);
    assert.ok(result.message, name);
  }
  assert.equal(s.requests.length, 0);
  await s.call({ itemIds: fifty.slice(0, 50) });
  assert.equal(s.requests.length, 1, "50 words is one call");
});

it("get-pronunciations fails a word that is no longer in the repository on its own and fetches the rest of the batch", async t => {
  let s!: Awaited<ReturnType<typeof pronunciationSetup>>;
  s = await pronunciationSetup(t, { complete: async () => reply(answer([{ id: s.ids["行"]!, rows: [["xíng", "to walk"]] }])) });
  const result = await s.call({ itemIds: [99_999, s.ids["行"]] });
  assert.equal(result.error, null);
  assert.equal(s.requests.length, 1);
  assert.deepEqual(JSON.parse(s.requests[0].context.messages[0].content).words.map((w: any) => w.id), [s.ids["行"]], "only the words that exist are sent");
  assert.deepEqual([result.saved, result.failed], [1, 1]);
  const gone = result.results.find((r: any) => r.itemId === 99_999);
  assert.equal(gone.ok, false);
  assert.ok(gone.reason);
  assert.equal(gone.gone, true, "the page can tell a removed word from a failed one");
  assert.deepEqual(s.db.pronunciations(s.ids["行"]!).map(r => r.pronunciation), ["xíng"]);

  const none = await s.call({ itemIds: [99_998, 99_999] });
  assert.equal(none.error, null);
  assert.deepEqual([none.saved, none.failed], [0, 2]);
  assert.ok(none.results.every((r: any) => !r.ok && r.gone));
  assert.equal(s.requests.length, 1, "no call when no word is left");

  const failing = await pronunciationSetup(t, { complete: async () => { throw new Error("provider down"); } });
  const down = await failing.call({ itemIds: [99_999, failing.ids["行"]] });
  assert.equal(down.error, "call_failed");
  assert.deepEqual(down.results.map((r: any) => [r.itemId, r.ok, r.gone ?? false]), [[99_999, false, true], [failing.ids["行"], false, false]]);
});

it("get-pronunciations saves rows fetched for a meaning that grew during the call and leaves the word out of date", async t => {
  let s!: Awaited<ReturnType<typeof pronunciationSetup>>;
  s = await pronunciationSetup(t, { complete: async () => { await addMeaning(s.db, s.ids["行"]!, "a trade"); return reply(answer([{ id: s.ids["行"]!, rows: [["xíng", "to walk"]] }])); } });
  const result = await s.call({ itemIds: [s.ids["行"]] });
  assert.deepEqual(result.results.map((r: any) => [r.ok, r.stale]), [[true, true]]);
  assert.deepEqual(s.db.pronunciations(s.ids["行"]!).map(r => r.pronunciation), ["xíng"]);
  assert.equal(s.db.item(s.ids["行"]!)!.pronunciations_stale, 1);
});

it("get-pronunciations makes no call with words read before a removal was asked for", async t => {
  let asked: (() => Promise<void>) | undefined;
  const s = await pronunciationSetup(t, { asked: async () => asked?.() });
  asked = () => s.db.markRemoving("c1");
  const result = await s.call({ itemIds: [s.ids["行"]] });
  assert.equal(s.requests.length, 0);
  assert.equal(result.error, "call_failed");
  assert.match(result.results[0].reason, /removed while/);
});

it("get-pronunciations never sends a word that is already being fetched a second time: a later call waits for that one and pays only for the other words", async t => {
  const waiting: (() => void)[] = [];
  let fails = false;
  const s = await pronunciationSetup(t, { complete: async request => {
    await new Promise<void>(resolve => { waiting.push(resolve); });
    const words = JSON.parse(request.context.messages[0].content).words as { id: number }[];
    return fails ? reply("", "error") : reply(answer(words.map(w => ({ id: w.id, rows: [["x", "x"]] }))));
  } });
  const [xing, hao, chi] = [s.ids["行"]!, s.ids["好"]!, s.ids["吃"]!];
  const sent = () => s.requests.map(r => (JSON.parse(r.context.messages[0].content).words as { id: number }[]).map(w => w.id));
  const finish = async () => { await flush(); for (const resolve of waiting.splice(0)) resolve(); await flush(); };
  // One word's button, then the many-words button while that call runs.
  const one = s.call({ itemIds: [xing] });
  await flush();
  const many = s.call({ itemIds: [xing, hao] });
  const again = s.call({ itemIds: [hao] });
  await finish();
  assert.deepEqual(sent(), [[xing], [hao]]);
  const [first, second, third] = await Promise.all([one, many, again]);
  assert.deepEqual([first.error, first.saved], [null, 1]);
  assert.deepEqual([second.error, second.saved, second.failed, second.results.map((r: any) => [r.itemId, r.ok])], [null, 2, 0, [[xing, true], [hao, true]]]);
  assert.deepEqual([third.error, third.saved, third.results.map((r: any) => r.itemId)], [null, 1, [hao]]);
  // A call that fails fails the waiting one too, and the word can be asked for again.
  fails = true;
  const failing = s.call({ itemIds: [chi] });
  await flush();
  const joined = s.call({ itemIds: [chi] });
  await finish();
  assert.deepEqual([(await failing).error, (await joined).error, s.requests.length], ["call_failed", "call_failed", 3]);
  fails = false;
  const retried = s.call({ itemIds: [chi] });
  await finish();
  assert.deepEqual([(await retried).saved, s.requests.length], [1, 4]);
});
