import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { EXTRACT_INSTRUCTIONS, EXTRACT_SCHEMA, extractPrompt, validateExtract, type ExtractInput } from "../../../src/repository/extraction/workers/extract.ts";
import { REGION_LINE, profileBlock, profileOf } from "../../../src/repository/sessions/language-profiles.ts";

/** A batch with one dictogloss rebuild (g1) that judges 博物馆 (saved as 7, known spelling 博物館), 参观 (saved as 8) and 香菜
 * (not saved), and one chat line (u1). */
const input: ExtractInput = {
  language: "zh", languageName: "Chinese", candidateIds: [7, 8],
  evidence: { g1: "上周我去了上海。我去了博物馆。", u1: "我参观了博物馆。" },
  rebuilds: { g1: { ids: [7, 8], keys: ["博物馆", "博物館", "参观", "香菜"] } },
};
const said = (entry: object) => ({ items: [], said_another_way: [{ message_id: "g1", quote: "我去了博物馆。", ...entry }] });
const problems = (result: unknown) => {
  try { validateExtract(result, input); return []; } catch (error) { return (error as Error).message.split("\n- ").slice(1); }
};

it("the extractor's result may list words of a dictogloss rebuild said another way, each by id or form with a quote", () => {
  const schema = Compile(EXTRACT_SCHEMA as never);
  assert.ok(schema.Check({ items: [] }), "the list is optional");
  assert.ok(schema.Check(said({ id: 8 })));
  assert.ok(schema.Check(said({ form: "参观" })));
  assert.equal(schema.Check({ items: [], said_another_way: [{ message_id: "g1", id: 8 }] }), false, "a quote is required");
  assert.equal(schema.Check({ items: [], said_another_way: [{ message_id: "g1", id: 8, quote: "x", outcome: "right" }] }), false);
  assert.deepEqual(problems(said({ id: 8 })), [], "a saved judged word by id");
  assert.deepEqual(problems(said({ form: "香菜" })), [], "a judged word that isn't saved, by form");
  assert.deepEqual(problems(said({ form: "博物館" })), [], "a judged word by a known spelling");
});

it("refuses a said another way entry on another message, without id or form or with both, on a word the dictogloss does not judge, or with a quote not in the rebuild", () => {
  assert.deepEqual(problems({ items: [], said_another_way: [{ message_id: "u1", id: 8, quote: "我参观了博物馆。" }] }), ["said_another_way[0]: message u1 is not a dictogloss rebuild in this batch."]);
  assert.deepEqual(problems({ items: [], said_another_way: [{ message_id: "g9", id: 8, quote: "x" }] }), ["said_another_way[0]: message g9 is not a dictogloss rebuild in this batch."]);
  assert.deepEqual(problems(said({})), ["said_another_way[0]: give either id or form."]);
  assert.deepEqual(problems(said({ id: 8, form: "参观" })), ["said_another_way[0]: give either id or form."]);
  assert.deepEqual(problems(said({ form: "上海" })), ["said_another_way[0]: 上海 is not a judged word of that dictogloss."]);
  assert.deepEqual(problems(said({ id: 9 })), ["said_another_way[0]: id 9 is not a judged word of that dictogloss."]);
  assert.deepEqual(problems({ items: [], said_another_way: [{ message_id: "g1", id: 8, quote: "我参观了博物馆。" }] }), ["said_another_way[0]: quote must be copied exactly from message g1."]);
});

it("refuses an observation from a rebuild on a word the same result lists as said another way in that message", () => {
  const visit = { message_id: "g1", modality: "wrote", task: "cued_recall", help: "none", outcome: "wrong", used_form: "去", quote: "我去了博物馆。", fix: "参观" };
  assert.deepEqual(problems({ items: [{ id: 8, basis: "tested", observations: [visit] }], said_another_way: [{ message_id: "g1", id: 8, quote: "我去了博物馆。" }] }),
    ["items[0]: id 8 is in said_another_way for message g1, so record no observation for it from that message."]);
  assert.deepEqual(problems({ items: [{ kind: "word", form: "香菜", meaning: "cilantro", basis: "tested", observations: [{ ...visit, used_form: "博物", fix: "香菜" }] }],
    said_another_way: [{ message_id: "g1", form: "香菜", quote: "我去了博物馆。" }] }),
  ["items[0] (香菜): 香菜 is in said_another_way for message g1, so record no observation for it from that message."]);
  assert.deepEqual(problems({ items: [{ id: 7, basis: "tested", observations: [{ ...visit, outcome: "right", used_form: "博物馆", quote: "博物馆", fix: undefined }] }],
    said_another_way: [{ message_id: "g1", id: 8, quote: "我去了博物馆。" }] }), [], "another word of the same rebuild");
});

it("said_another_way and its observation check compare forms after markFold, so an accent variant is another word", () => {
  const es: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [], evidence: { g1: "Quiero un cafe." }, rebuilds: { g1: { ids: [], keys: ["café"] } } };
  const check = (result: unknown) => { try { validateExtract(result, es); return []; } catch (error) { return (error as Error).message.split("\n- ").slice(1); } };
  const entry = (form: string) => ({ message_id: "g1", form, quote: "Quiero un cafe." });
  assert.deepEqual(check({ items: [], said_another_way: [entry("café")] }), [], "the judged word by its form");
  assert.deepEqual(check({ items: [], said_another_way: [entry("cafe")] }), ["said_another_way[0]: cafe is not a judged word of that dictogloss."]);
  const row = { message_id: "g1", modality: "wrote", task: "cued_recall", help: "none", outcome: "partial", used_form: "cafe", quote: "cafe", fix: "café" };
  assert.deepEqual(check({ items: [{ kind: "word", form: "cafe", meaning: "?", basis: "tested", observations: [row] }], said_another_way: [entry("café")] }), [], "another word than the one said another way");
});

it("the extractor may mark a right answer the learner wrote or spoke as a spelling, and nothing else", () => {
  const schema = Compile(EXTRACT_SCHEMA as never);
  const de: ExtractInput = { language: "de", languageName: "German", candidateIds: [3], evidence: { u1: "Das ist schoen." } };
  const check = (result: unknown) => { try { validateExtract(result, de); return []; } catch (error) { return (error as Error).message.split("\n- ").slice(1); } };
  const row = (extra: object) => ({ items: [{ id: 3, basis: "tested", observations: [{ message_id: "u1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "schoen", quote: "schoen", ...extra }] }] });
  assert.ok(schema.Check(row({ spelling: true })), "the schema takes the mark");
  assert.equal(schema.Check(row({ spelling: "yes" })), false, "the mark is true or false");
  assert.deepEqual(check(row({ spelling: true })), [], "a right written answer");
  assert.deepEqual(check(row({ spelling: true, modality: "spoke" })), [], "a right spoken answer");
  assert.deepEqual(check(row({ spelling: false, outcome: "wrong", fix: "schön" })), [], "false goes anywhere");
  const refusal = "items[0].observations[0]: spelling goes only on a right answer the learner wrote or spoke, with used_form.";
  assert.deepEqual(check(row({ spelling: true, outcome: "partial", fix: "schön" })), [refusal], "partial");
  assert.deepEqual(check(row({ spelling: true, outcome: "wrong", fix: "schön" })), [refusal], "wrong");
  assert.deepEqual(check(row({ spelling: true, modality: "read" })), [refusal], "read");
  assert.deepEqual(check(row({ spelling: true, modality: "heard" })), [refusal], "heard");
  assert.deepEqual(check(row({ spelling: true, task: "options" })), [refusal], "options");
  assert.deepEqual(check({ items: [{ id: 3, basis: "self_report", observations: [{ message_id: "u1", claim: "knows", used_form: "schoen", quote: "schoen", spelling: true }] }] }), [refusal], "a claim");
});

it("a used_form split with … is accepted when each part stands in the quote, in order, as the German \"kaufe … ein\" in \"Ich kaufe im Markt ein.\"; an unbroken used_form is checked as before", () => {
  const german: ExtractInput = { language: "de", languageName: "German", candidateIds: [3], evidence: { d1: "Ich kaufe im Markt ein." }, rebuilds: { d1: { ids: [3], keys: ["einkaufen"] } } };
  const row = (used_form: string, quote = "Ich kaufe im Markt ein.") => ({ items: [{ id: 3, basis: "tested", observations: [{ message_id: "d1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form, quote }] }] });
  const refused = (result: unknown) => { try { validateExtract(result, german); return []; } catch (error) { return (error as Error).message.split("\n- ").slice(1); } };
  assert.deepEqual(refused(row("kaufe … ein")), [], "kaufe … ein: both parts, in order");
  assert.deepEqual(refused(row("kaufe ... ein")), [], "three dots for the gap");
  assert.deepEqual(refused(row("kaufe")), [], "an unbroken form, as before");
  assert.deepEqual(refused(row("ein … kaufe")), ["items[0].observations[0]: used_form must appear inside the quote."], "the parts out of order");
  assert.deepEqual(refused(row("kaufe … aus")), ["items[0].observations[0]: used_form must appear inside the quote."], "a part not in the quote");
  assert.deepEqual(refused(row("kaufe im Markt ein", "kaufe im Markt")), ["items[0].observations[0]: used_form must appear inside the quote."], "an unbroken form not in the quote, as before");
  assert.deepEqual(refused(row("kaufe … ein", "Ich kaufe im Markt aus.")), ["items[0].observations[0]: quote must be copied exactly from message d1.", "items[0].observations[0]: used_form must appear inside the quote."], "the quote still stands in the evidence");
});

// The background check's input carries the language's block after the
// target language line; a language outside the twelve gets none, and the instructions name no one language's cases.
const batchOf = (language: string, languageName: string): ExtractInput => ({ language, languageName, candidateIds: [], evidence: { u1: "x" } });

it("the extractor input for a Japanese batch holds the Japanese block", () => {
  const prompt = extractPrompt(batchOf("ja", "Japanese"), [], ["u1 ANSWER: ねこ"], []);
  assert.ok(prompt.includes(profileOf("ja")!.block.replaceAll("{language}", "Japanese").trimEnd()));
});

it("the extractor input for German, then for Dutch", () => {
  assert.equal(extractPrompt(batchOf("de", "German"), [], ["u1 ANSWER: schoen"], []), [
    "Target language: German (de). Record only items of this language.",
    "",
    "Notes on German:",
    "## German: notation and spelling",
    "- Pronunciation: IPA, such as Straße (ˈʃtʁaːsə).",
    "- Right, and a spelling: ae, oe, ue for ä, ö, ü, and ss for ß (\"schoen\", \"gross\").",
    "- Partly right: a noun without its capital; \"schon\" for schön, which is another word (\"already\").",
    "- A noun is saved with its article. A bare noun is the saved noun.",
    "",
    "Saved items found in this batch: none.",
    "Batch:",
    "u1 ANSWER: schoen",
    "",
    "Call submit_result with the items.",
  ].join("\n"));
  assert.equal(extractPrompt(batchOf("nl", "Dutch"), [], ["u1 ANSWER: huis"], []), [
    "Target language: Dutch (nl). Record only items of this language.",
    "",
    "Saved items found in this batch: none.",
    "Batch:",
    "u1 ANSWER: huis",
    "",
    "Call submit_result with the items.",
  ].join("\n"));
});

it("the extractor input with a region ends the block with the region line, as the tutor's does; with no region it is the plain block", () => {
  const block = (input: ExtractInput) => extractPrompt(input, [], ["u1 ANSWER: trem"], []).split("Notes on Portuguese:\n")[1]!.split("\n\n")[0]!;
  const plain = profileOf("pt")!.block.replaceAll("{language}", "Portuguese").trimEnd();
  assert.equal(block(batchOf("pt", "Portuguese")), plain);
  assert.equal(block({ ...batchOf("pt", "Portuguese"), region: "BR" }), profileBlock(profileOf("pt")!, "BR").replaceAll("{language}", "Portuguese").trimEnd());
  assert.ok(block({ ...batchOf("pt", "Portuguese"), region: "BR" }).endsWith(REGION_LINE.replaceAll("{region}", "Brazil").replaceAll("{language}", "Portuguese")));
  assert.equal(block({ ...batchOf("pt", "Portuguese"), region: "XX" }), plain, "a region the profile does not list is left out");
});

it("the extractor's instructions name no one language's substitutes or marks", () => {
  for (const example of ["German ae", "French oe", "Italian accent", "Hindi nukta", "Turkish ç", "kana for a kanji", "teşekkürler"])
    assert.ok(!EXTRACT_INSTRUCTIONS.includes(example), example);
  assert.ok(EXTRACT_INSTRUCTIONS.includes("- The notes on the language in the input name its own cases."));
});
