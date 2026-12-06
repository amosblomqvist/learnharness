import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { reachedNodes, summarySchema, unreachedNodes } from "../../../src/repository/questions/lesson-summary.ts";
import { shownWords, summaryContent, summaryLanguage } from "../../../src/repository/cards/summary-view.ts";
import type { LhMessage } from "../../../src/repository/extraction/transcript.ts";

it("the card's fields: words, patterns and outcomes, reading optional, endedEarly optional", () => {
  const schema = Compile(summarySchema);
  assert.ok(schema.Check({ words: [{ form: "碗", reading: "wǎn", meaning: "bowl" }], patterns: [{ pattern: "我要 + X: I'd like X", example: "我要一碗米饭。", reading: "Wǒ yào yì wǎn mǐfàn.", meaning: "I'd like a bowl of rice." }], outcomes: ["Order rice"] }));
  assert.ok(schema.Check({ words: [{ form: "casa", meaning: "house" }], patterns: [], outcomes: [], endedEarly: true }));
  for (const bad of [{ words: [], patterns: [] }, { words: [{ form: "x" }], patterns: [], outcomes: [] }, { words: [], patterns: [], outcomes: [" "] }, { words: [], patterns: [], outcomes: [], marks: [] }])
    assert.equal(schema.Check(bad), false, JSON.stringify(bad));
});

it("a step counts as reached once a teaching question was tagged with it, as the app derives it", () => {
  const messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "explain", arguments: { nodeId: "n1" } }] },
    { id: "a2", role: "assistant", content: [{ type: "toolCall", id: "c2", name: "listening_question", arguments: {} }], lhQuestions: { "0": { questionId: "q", variant: "teach", input: { nodeId: "n2" } } } },
    { id: "a3", role: "assistant", content: [{ type: "toolCall", id: "c3", name: "probe", arguments: { nodeId: "n3" } }] },
    { id: "a4", role: "assistant", content: [{ type: "toolCall", id: "c4", name: "typed_question", arguments: { nodeId: "n4" } }], lhQuestions: { "0": { typeId: "typed", variant: "teach" } } },
  ] as unknown as LhMessage[];
  assert.deepEqual([...reachedNodes(messages)].sort(), ["n1", "n2"], "a probe and an attempt that was never posed reach nothing");
  const tree = { version: 1, edges: [], nodes: ["n1", "n2", "n3", "n4"].map(id => ({ id, title: id.toUpperCase() })) };
  assert.deepEqual(unreachedNodes({ tree, messages }), ["n3 (N3)", "n4 (N4)"]);
  assert.deepEqual(unreachedNodes({ messages }), [], "no plan, nothing left");
  assert.deepEqual(unreachedNodes(null), []);
});

it("the card shows the first 8 words, then Show all N; bad shapes are dropped", () => {
  const words = Array.from({ length: 11 }, (_, i) => ({ form: `w${i}`, meaning: `m${i}` }));
  assert.deepEqual(shownWords(words, false).shown.length, 8);
  assert.equal(shownWords(words, false).more, "Show all 11");
  assert.deepEqual(shownWords(words, true), { shown: words, more: null });
  assert.deepEqual(shownWords(words.slice(0, 8), false).more, null);
  assert.deepEqual(summaryContent({ words: [{ form: "a", meaning: "b", reading: " " }, { form: "c" }, 3], patterns: [{ pattern: "p" }], outcomes: ["x", 2, ""] }),
    { words: [{ form: "a", meaning: "b" }], patterns: [], outcomes: ["x"] });
  assert.equal(summaryLanguage({ language: "zh" }), "zh");
  assert.equal(summaryLanguage(null), null);
});

it("draws the card's pinyin in the app's reading font, which has every tone letter; the app's mono font lacks ǐ, ǒ, ǔ and ǖ to ǜ", () => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  const rule = css.match(/\.lh-summary__reading \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /font-family: var\(--font-prose\);/);
});
