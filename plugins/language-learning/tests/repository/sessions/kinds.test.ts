import assert from "node:assert/strict";
import { it } from "node:test";
import { languageKind, languageKinds, lessonKindId } from "../../../src/repository/sessions/kinds.ts";
import { parseSpeechRequest } from "../../../src/speech/engine/service.ts";

it("reads the language and the shape from a kind id", () => {
  const table: [string | undefined, ReturnType<typeof languageKind>][] = [
    ["p:zh-lesson", { language: "zh", shape: "lesson" }],
    ["p:yue-lesson", { language: "yue", shape: "lesson" }],
    ["p:zh-practice", { language: "zh", shape: "practice" }],
    ["p:zh-lesson-a", null], ["p:zh-lesson-b", null], ["p:zh-lesson-c", null], ["p:zh-practice-b", null],
    ["p:xx-lesson", null], ["other:zh-lesson", null], ["zh-lesson", null], [undefined, null],
  ];
  for (const [id, want] of table) assert.deepEqual(languageKind("p", id), want, String(id));
  assert.equal(lessonKindId("zh"), "zh-lesson");
});

it("registers every kind in the Languages group: one row per language, Lesson and Practice actions, the code as badge", () => {
  const group = (action: string) => ({ id: "languages", label: "Languages", row: "Chinese", action });
  assert.deepEqual(languageKinds("p", "zh").map(({ id, label, group, badge }) => ({ id, label, group, badge })), [
    { id: "zh-lesson", label: "Chinese lesson", group: group("Lesson"), badge: "ZH" },
    { id: "zh-practice", label: "Chinese practice", group: group("Practice"), badge: "ZH" },
  ]);
  assert.deepEqual(languageKinds("p", "yue").map(kind => kind.badge), ["YUE", "YUE"]);
});

// A region keeps the kinds and ends the language's block with the region line.
const blockOf = (kinds: ReturnType<typeof languageKinds>, phase: "prober" | "teacher" | "practice") => {
  const parts = kinds.flatMap(kind => (kind.prompts as unknown as Record<string, { text?: string }[] | undefined>)[phase] ?? []);
  return parts.find(part => part.text?.includes("notation and spelling"))?.text ?? "";
};

it("with a region the kind ids stay, and the block ends with the region line", () => {
  const kinds = languageKinds("p", "pt", "BR");
  assert.deepEqual(kinds.map(kind => kind.id), ["pt-lesson", "pt-practice"]);
  const line = "- Use the words and spellings of Brazil. When the learner uses a word from another standard, say which standard it belongs to and give the word used in Brazil.\n";
  for (const phase of ["prober", "teacher", "practice"] as const) {
    assert.ok(blockOf(kinds, phase).endsWith(line), phase);
    assert.ok(blockOf(kinds, phase).startsWith("## Portuguese: notation and spelling\n"), phase);
  }
  assert.ok(!blockOf(languageKinds("p", "pt"), "practice").includes("spellings of"), "no region: no line");
  assert.ok(!blockOf(languageKinds("p", "pt", "XX"), "practice").includes("spellings of"), "a region the profile does not list: no line");
  assert.deepEqual(languageKinds("p", "nl", "BE").map(kind => kind.id), ["nl-lesson", "nl-practice"]);
  assert.equal(blockOf(languageKinds("p", "nl", "BE"), "practice"), "", "a language outside the twelve gets no block");
});

it("Taiwan adds the line on traditional characters after the region line", () => {
  const block = blockOf(languageKinds("p", "zh", "TW"), "teacher");
  assert.ok(block.endsWith("- Use the words and spellings of Taiwan. When the learner uses a word from another standard, say which standard it belongs to and give the word used in Taiwan.\n- Write traditional characters.\n"));
  assert.ok(!blockOf(languageKinds("p", "zh", "CN"), "teacher").includes("traditional characters."), "Mainland China: no such line");
});

it("the language read from a kind id, which speech is given, stays the base code with a region", () => {
  assert.deepEqual(languageKind("p", "p:pt-practice"), { language: "pt", shape: "practice" });
  assert.equal(parseSpeechRequest({ text: "Olá", language: "pt" }).language, "pt");
});
