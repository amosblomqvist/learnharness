import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { STORY_BROKEN, STORY_LABEL, STORY_PRACTICE_ONLY, storyByRefusal, STORY_TARGET_DESCRIPTION, STORY_TOOL, STORY_TYPE_ID, lastStoryTurn, processStory, storyDefinition, storyProblems, storySubmissionProblems, type StoryContext, type StoryPayload } from "../../../src/repository/questions/story-relay.ts";
import { holdsWord, itemOf } from "../../../src/repository/words/word-match.ts";
import { storyLines } from "../../../src/repository/results/story-lines.ts";
import { isWord, wordKeys } from "../../../src/repository/words/word-match.ts";
import { wordMatcher } from "../../../src/repository/questions/hinge-reading.ts";
import { nextTest } from "../../../src/repository/tools.ts";
import { TARGET_PRONUNCIATION_DESCRIPTION, practiceTargetProblems } from "../../../src/repository/questions/practice-target.ts";
import type { Store } from "../../../src/repository/db/store.ts";
import { tempStore } from "../helpers.ts";
import { formKey, spacedScript } from "../../../src/repository/words/normalize.ts";
import { posed as stamped } from "../practice-messages.ts";

/** A new turn in a language written without spaces gives the words of its line, its start and its story
 * lines. These tests split them per character, which finds a short word where the character search found it. */
const charWords = (text: string) => [...text].filter(char => /\S/u.test(char));
const withWords = (payload: StoryPayload): StoryPayload => ({ ...payload, lineWords: charWords(payload.line), startWords: charWords(payload.start),
  story: payload.story.map(line => ({ ...line, words: charWords(line.text) })) });
const posedTurn = (payload: StoryPayload, context: StoryContext) => storyProblems(spacedScript(context.language) ? payload : withWords(payload), context);

const problem = Compile(storyDefinition.problemSchema as never);

const answer = { help: "none", claim: null, usage: null, fix: null, chat_id: "old", occurred_at: "2026-11-15T00:00:00.000Z" };

/** 逛 next test own_sentence, 推荐 write_cued, 要 read_pick (an open miss), 喝 write_free; in Spanish ir (known spelling
 * fui) and café, both own_sentence. */
function setup(t: { after(fn: () => void): void }) {
  const temp = tempStore(); t.after(temp.dispose);
  const item = (ref: string, language: string, form: string, meaning: string) => ({ ref, language, kind: "word" as const, form, form_key: form, meaning });
  const { itemIds } = temp.store.saveBatch("old", "b1", [
    item("guang", "zh", "逛", "to stroll"), item("tuijian", "zh", "推荐", "to recommend"), item("yao", "zh", "要", "to want"), item("he", "zh", "喝", "to drink"),
    item("ir", "es", "ir", "to go"), item("cafe", "es", "café", "coffee"), item("hund", "de", "Hund", "dog"), item("gehen", "de", "gehen", "to go"),
  ], [
    { ...answer, message_id: "m1", modality: "wrote", task: "free_recall", outcome: "right", used_form: "逛", quote: "逛", item_ref: "guang" },
    { ...answer, message_id: "m2", modality: "read", task: "options", outcome: "right", used_form: "推荐", quote: "推荐", item_ref: "tuijian" },
    { ...answer, message_id: "m3", modality: "read", task: "options", outcome: "wrong", used_form: "要", quote: "要", item_ref: "yao" },
    { ...answer, message_id: "m4", modality: "wrote", task: "cued_recall", outcome: "right", used_form: "喝", quote: "喝", item_ref: "he", question_form: "write_cued" },
    { ...answer, message_id: "m5", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fui", quote: "fui", item_ref: "ir" },
    { ...answer, message_id: "m6", modality: "wrote", task: "free_recall", outcome: "right", used_form: "café", quote: "café", item_ref: "cafe" },
    { ...answer, message_id: "m7", modality: "wrote", task: "free_recall", outcome: "right", used_form: "Hund", quote: "Hund", item_ref: "hund" },
    { ...answer, message_id: "m8", modality: "wrote", task: "free_recall", outcome: "right", used_form: "gehen", quote: "gehen", item_ref: "gehen" },
  ]);
  const [guang, tuijian, yao, he, ir, cafe, hund, gehen] = itemIds as [number, number, number, number, number, number, number, number];
  return { store: temp.store, guang, tuijian, yao, he, ir, cafe, hund, gehen };
}

const context = (store: Store, language: string, messages: unknown[] = []): StoryContext => ({
  store, language, messages, target: target => practiceTargetProblems(store, language, target), nextTest: id => nextTest(store.datedAttempts(id)).form,
});

/** A story turn posed and acknowledged earlier in the chat. */
const posed = (n: number, payload: object, isError = false) => [
  { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: STORY_TOOL, arguments: { statement: "?", payload: { ...payload, modelSolution: "x" } } }], stopReason: "toolUse", timestamp: 1 },
  { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: STORY_TOOL, content: [], isError, timestamp: 1,
    ...(isError ? { details: null } : stamped({ protocolVersion: 1, problemId: `p${n}`, pluginId: "language-learning", typeId: STORY_TYPE_ID, label: STORY_LABEL, contractVersion: 1,
      input: { statement: "?", payload: { ...payload, modelSolution: "x" } } })) },
];

/** The learner's answer to story turn `n` (problem `p<n>`): their sentence, or "I don't know". */
const answered = (n: number, answer: string | "dontKnow") => ({ id: `m${n}`, role: "custom", customType: "plugin-problem-submission", display: true, timestamp: 1, content: "",
  details: { kind: "plugin-problem-submission", problemId: `p${n}`, pluginId: "language-learning", typeId: STORY_TYPE_ID, contractVersion: 1,
    submission: answer === "dontKnow" ? { status: "answered", dontKnow: true, startShown: false } : { status: "answered", text: answer, startShown: false }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" } });

const first = (guang: number): StoryPayload => ({ target: [{ id: guang }], form: "own_sentence", cue: "逛", story: [], line: "周六早上，小明去了北京。", start: "下午他去" });

it("is its own practice problem type, the story_relay tool labelled Story", () => {
  assert.equal(storyDefinition.id, "story_relay");
  assert.equal(STORY_TYPE_ID, "story_relay");
  assert.equal(storyDefinition.tool.toolName, "story_relay");
  assert.equal(storyDefinition.label, "Story");
  assert.equal(storyDefinition.contractVersion, 1);
  assert.equal(STORY_PRACTICE_ONLY, "Story relay is only available in language practice sessions.");
});

it("problem schema: target, form own_sentence or write_cued, cue, the story so far with who wrote each line, the tutor's line and a hidden start", () => {
  assert.ok(problem.Check(first(1)));
  assert.ok(problem.Check({ ...first(1), story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "他去逛了公园。" }] }));
  for (const key of ["target", "form", "cue", "story", "line", "start"]) {
    const value: Record<string, unknown> = { ...first(1) };
    delete value[key];
    assert.equal(problem.Check(value), false, `${key} is required`);
  }
  assert.equal(problem.Check({ ...first(1), form: "read_pick" }), false, "story relay takes own_sentence or write_cued only");
  assert.equal(problem.Check({ ...first(1), story: [{ by: "narrator", text: "x" }] }), false);
  assert.equal(problem.Check({ ...first(1), hint: "x" }), false);
});

it("accepts a first turn with an empty story and a later turn that keeps the last turn's story and line and adds one learner line", t => {
  const { store, guang, tuijian } = setup(t);
  assert.deepEqual(posedTurn(first(guang), context(store, "zh")), []);
  const second: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }],
    line: "晚上他饿了。", start: "朋友给他" };
  assert.deepEqual(posedTurn(second, context(store, "zh", [...posed(1, first(guang)), answered(1, "下午他去逛了公园。")])), []);
  const third: StoryPayload = { ...second, story: [...second.story, { by: "tutor", text: "晚上他饿了。" }, { by: "learner", text: "朋友给他推荐了一家饭馆。" }], line: "饭馆很远。", start: "他" };
  assert.deepEqual(posedTurn({ ...third, target: [{ id: guang }], form: "own_sentence", cue: "逛" },
    context(store, "zh", [...posed(1, first(guang)), answered(1, "下午他去逛了公园。"), ...posed(2, second), answered(2, "朋友给他推荐了一家饭馆。")])), []);
  assert.deepEqual(posedTurn({ ...first(guang), line: "另一个故事。" }, context(store, "zh", posed(1, first(guang)))), [], "an empty story starts a new one");
});

it("refuses each broken story turn with its own message", t => {
  const { store, guang, tuijian, yao, he } = setup(t);
  const zh = (messages: unknown[] = []) => context(store, "zh", messages);
  const cued: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [], line: "小明到了北京。", start: "朋友给他" };
  assert.deepEqual(posedTurn({ ...first(guang), target: [{ id: guang }, { id: tuijian }] }, zh()), ["A story turn tests exactly one word."]);
  assert.deepEqual(posedTurn({ ...first(guang), target: [] }, zh()), ["A story turn tests exactly one word."]);
  assert.deepEqual(posedTurn({ ...cued, cue: "推荐 a place" }, zh()), ["For write_cued, cue gives the meaning and must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn({ ...first(guang), cue: "stroll" }, zh()), ["For own_sentence, cue must be the word itself."]);
  assert.deepEqual(posedTurn({ ...first(guang), line: "小明喜欢逛街。" }, zh()), ["line must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn({ ...first(guang), start: "下午他去逛" }, zh()), ["start must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn({ ...first(guang), form: "write_cued", cue: "to stroll" }, zh()), ["form must be the word's next_test, own_sentence."]);
  assert.deepEqual(posedTurn({ ...cued, form: "own_sentence", cue: "推荐" }, zh()), ["form must be the word's next_test, write_cued."]);
  assert.deepEqual(posedTurn({ ...cued, target: [{ id: yao }] }, zh()), ["A word whose next test is read_pick stays out of stories. Story relay tests own_sentence or write_cued."]);
  assert.deepEqual(posedTurn({ ...cued, target: [{ id: he }] }, zh()), ["A word whose next test is write_free stays out of stories. Story relay tests own_sentence or write_cued."]);
  const broken = "story must keep the last turn's story and line as they were, then add one line: the learner's sentence, your fix after a miss, or your sentence after \"I don't know\". After a turn with no answer, add nothing.";
  assert.equal(STORY_BROKEN, broken);
  const before: StoryPayload = { ...cued, story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }] };
  const earlier = [...posed(1, first(guang)), answered(1, "下午他去逛了公园。"), ...posed(2, before), answered(2, "朋友给他推荐了一家饭馆。")];
  const kept = [...before.story, { by: "tutor" as const, text: "小明到了北京。" }];
  assert.deepEqual(posedTurn({ ...first(guang), story: [...kept, { by: "learner", text: "朋友给他推荐了一家饭馆。" }] }, zh(earlier)), []);
  assert.deepEqual(posedTurn({ ...first(guang), story: [...kept.slice(1), { by: "learner", text: "朋友给他推荐了一家饭馆。" }] }, zh(earlier)), [broken], "drops an earlier line");
  assert.deepEqual(posedTurn({ ...first(guang), story: [...kept, { by: "learner", text: "朋友给他推荐了一家饭馆。" }, { by: "learner", text: "他很高兴。" }] }, zh(earlier)), [broken], "adds two learner lines");
  assert.deepEqual(posedTurn({ ...first(guang), story: [...kept, { by: "tutor", text: "他很高兴。" }] }, zh(earlier)), [], "a tutor line that is not the learner's sentence is the tutor's fix");
  assert.deepEqual(posedTurn({ ...first(guang), story: [...kept, { by: "tutor", text: "朋友给他推荐了一家饭馆。" }] }, zh(earlier)), [storyByRefusal("tutor", "learner")], "the learner's own sentence marked tutor");
  assert.deepEqual(posedTurn({ ...first(guang), story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了一个公园。" }, ...kept.slice(2), { by: "learner", text: "他很高兴。" }] }, zh(earlier)), [broken], "changes an earlier line");
  assert.deepEqual(posedTurn({ ...first(guang), story: [{ by: "learner", text: "他很高兴。" }] }, zh()), [broken], "a story with no turn before it");
  assert.deepEqual(posedTurn({ ...first(guang), story: kept.concat({ by: "learner", text: "朋友给他推荐了一家饭馆。" }) }, zh([...earlier, ...posed(3, { ...first(guang), line: "y" }, true)])), [],
    "a pose the host refused is not the last turn");
});

it("the added line is the learner's only when it is their submitted sentence, spaces ignored, and the tutor's otherwise, also after \"I don't know\"; the check refuses the other mark", t => {
  const { store, guang, tuijian } = setup(t);
  const zh = (messages: unknown[]) => context(store, "zh", messages);
  const one = first(guang);
  const next = (added: { by: "tutor" | "learner"; text: string }[]): StoryPayload => ({ target: [{ id: tuijian }], form: "write_cued", cue: "to recommend",
    story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, ...added], line: "晚上他饿了。", start: "朋友给他" });
  const wrote = [...posed(1, one), answered(1, "下午他去逛了公园。")];
  assert.deepEqual(posedTurn(next([{ by: "learner", text: "下午他去逛了公园。" }]), zh(wrote)), []);
  assert.deepEqual(posedTurn(next([{ by: "tutor", text: "下午他去逛了公园。" }]), zh(wrote)), [storyByRefusal("tutor", "learner")]);
  assert.deepEqual(posedTurn(next([{ by: "learner", text: "下午他去 逛了公园。" }]), zh(wrote)), [], "spaces are ignored");
  const missed = [...posed(1, one), answered(1, "下午他去逛公园了吗。")];
  assert.deepEqual(posedTurn(next([{ by: "tutor", text: "下午他去逛了公园。" }]), zh(missed)), [], "the tutor's fix as the tutor's");
  assert.deepEqual(posedTurn(next([{ by: "learner", text: "下午他去逛了公园。" }]), zh(missed)), [storyByRefusal("learner", "tutor")]);
  const dontKnow = [...posed(1, one), answered(1, "dontKnow")];
  assert.deepEqual(posedTurn(next([{ by: "tutor", text: "下午他去逛了公园。" }]), zh(dontKnow)), [], "the tutor's sentence after \"I don't know\"");
  assert.deepEqual(posedTurn(next([{ by: "learner", text: "下午他去逛了公园。" }]), zh(dontKnow)), [storyByRefusal("learner", "tutor")]);
  assert.equal(storyByRefusal("learner", "tutor"), "The line you added is marked learner, but it must be marked tutor: learner only for the learner's sentence as they wrote it, tutor for a fix or for your sentence after \"I don't know\".");
});

it("in a language written with spaces, a fix that only splits two run-together words is the tutor's line and story-lines shows the learner's sentence struck before it; runs of spaces still count as one, and in a language written without spaces every space is ignored, as the word check ignores it", t => {
  const { store, cafe, ir, guang, tuijian } = setup(t);
  const one: StoryPayload = { target: [{ id: cafe }], form: "own_sentence", cue: "café", story: [], line: "Ana llegó a Madrid.", start: "Pidió" };
  const next = (added: { by: "tutor" | "learner"; text: string }): StoryPayload => ({ target: [{ id: ir }], form: "own_sentence", cue: "ir", story: [{ by: "tutor", text: "Ana llegó a Madrid." }, added], line: "Fueron a cenar.", start: "Después" });
  const learner = "Pidióun café.", fix = "Pidió un café.";
  const ranTogether = [...posed(1, one), answered(1, learner)];
  const es = context(store, "es", ranTogether);
  assert.deepEqual(posedTurn(next({ by: "tutor", text: fix }), es), [], "the fix is the tutor's");
  assert.deepEqual(posedTurn(next({ by: "learner", text: fix }), es), [storyByRefusal("learner", "tutor")]);
  const lines = storyLines(store, { problemId: "p2", language: "es", messages: [...ranTogether, ...posed(2, next({ by: "tutor", text: fix }))] as never }).lines;
  assert.deepEqual([lines[1]!.by, lines[1]!.struck], ["tutor", learner], "the learner's run-together sentence is struck before the fix");
  const spaced = [...posed(1, one), answered(1, " Pidió  un café. ")];
  assert.deepEqual(posedTurn(next({ by: "learner", text: fix }), context(store, "es", spaced)), [], "runs of spaces are squashed and the ends trimmed");
  assert.deepEqual(storyLines(store, { problemId: "p2", language: "es", messages: [...spaced, ...posed(2, next({ by: "learner", text: fix }))] as never }).lines[1]!.by, "learner");
  const zhNext: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }], line: "晚上他饿了。", start: "朋友给他" };
  const zhChat = [...posed(1, first(guang)), answered(1, "下午 他去 逛了 公园。")];
  assert.deepEqual(posedTurn(zhNext, context(store, "zh", zhChat)), [], "in a language written without spaces, every space is ignored");
  assert.deepEqual(storyLines(store, { problemId: "p2", language: "zh", messages: [...zhChat, ...posed(2, zhNext)] as never }).lines[1]!.by, "learner");
});

it("the added line is compared with the learner's sentence ignoring punctuation in any script and the case of the sentence's first letter only, so a right sentence the tutor only re-punctuates or starts with a capital is the learner's and is not struck; a changed letter, umlaut or capital inside the sentence is still the tutor's fix", t => {
  const { store, guang, tuijian, ir, cafe, hund, gehen } = setup(t);
  const lineOf = (language: string, messages: unknown[]) => storyLines(store, { problemId: "p2", language, messages: messages as never }).lines[1]!;
  /** The learner wrote `learner` to turn 1; turn 2 adds `added` marked `by`: the check's problems, and story-lines' mark of the line. */
  const check = (language: string, one: StoryPayload, second: (added: { by: "tutor" | "learner"; text: string }) => StoryPayload, learner: string, added: string) => {
    const chat = [...posed(1, one), answered(1, learner)];
    return {
      asLearner: posedTurn(second({ by: "learner", text: added }), context(store, language, chat)),
      asTutor: posedTurn(second({ by: "tutor", text: added }), context(store, language, chat)),
      lineAsLearner: lineOf(language, [...chat, ...posed(2, second({ by: "learner", text: added }))]),
      lineAsTutor: lineOf(language, [...chat, ...posed(2, second({ by: "tutor", text: added }))]),
    };
  };
  const kept = (result: ReturnType<typeof check>, why: string) => {
    assert.deepEqual(result.asLearner, [], `${why}: accepted marked learner`);
    assert.deepEqual(result.asTutor, [storyByRefusal("tutor", "learner")], `${why}: refused marked tutor`);
    assert.equal(result.lineAsLearner.by, "learner", `${why}: the line is the learner's`);
    assert.equal(result.lineAsLearner.struck, undefined, `${why}: nothing struck`);
    assert.equal(result.lineAsTutor.by, "learner", `${why}: the line is the learner's even marked tutor`);
    assert.equal(result.lineAsTutor.struck, undefined, `${why}: nothing struck even marked tutor`);
  };
  const fixed = (result: ReturnType<typeof check>, learner: string, why: string) => {
    assert.deepEqual(result.asTutor, [], `${why}: accepted marked tutor`);
    assert.deepEqual(result.asLearner, [storyByRefusal("learner", "tutor")], `${why}: refused marked learner`);
    assert.deepEqual([result.lineAsTutor.by, result.lineAsTutor.struck], ["tutor", learner], `${why}: the learner's sentence is struck`);
  };

  const zhNext = (added: { by: "tutor" | "learner"; text: string }): StoryPayload => ({ target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, added], line: "晚上他饿了。", start: "朋友给他" });
  kept(check("zh", first(guang), zhNext, "下午他去逛了公园", "下午他去逛了公园。"), "Mandarin, 。 added");
  kept(check("zh", first(guang), zhNext, "下午他去逛了公园", "「下午，他去逛了公园！」"), "Mandarin, full-width marks added");
  kept(check("zh", first(guang), zhNext, "「下午他去逛了公园」", "下午，他去逛了公园。"), "Mandarin, a script without case, unchanged");
  fixed(check("zh", first(guang), zhNext, "下午他去逛公园", "下午他去逛了公园。"), "下午他去逛公园", "Mandarin, a script without case, a character added is still the fix");

  const deOne: StoryPayload = { target: [{ id: hund }], form: "own_sentence", cue: "Hund", story: [], line: "Anna wohnt in Berlin.", start: "Sie hat" };
  const deNext = (added: { by: "tutor" | "learner"; text: string }): StoryPayload => ({ target: [{ id: gehen }], form: "own_sentence", cue: "gehen", story: [{ by: "tutor", text: "Anna wohnt in Berlin." }, added], line: "Es regnet heute.", start: "Trotzdem" });
  kept(check("de", deOne, deNext, "sie hat einen großen Hund", "Sie hat einen großen Hund."), "German, a capital and a full stop added");
  kept(check("de", deOne, deNext, "Sie sagt „mein Hund“", "Sie sagt: \"mein Hund.\""), "German, quotes changed");
  fixed(check("de", deOne, deNext, "Sie sagt „mein Hund“", "Sie sagt: \"Mein Hund.\""), "Sie sagt „mein Hund“", "German, quotes changed and a capital inside the sentence");
  kept(check("de", deOne, deNext, "danach bin ich sehr müde", "Danach bin ich sehr müde."), "German, \"danach bin ich sehr müde\" kept as \"Danach bin ich sehr müde.\"");
  fixed(check("de", deOne, deNext, "Jetzt ist das essen fertig.", "Jetzt ist das Essen fertig."), "Jetzt ist das essen fertig.", "German, \"Jetzt ist das essen fertig.\" fixed to \"Jetzt ist das Essen fertig.\"");
  fixed(check("de", deOne, deNext, "Ich bin heute Müde.", "Ich bin heute müde."), "Ich bin heute Müde.", "German, only a capital inside the sentence taken away");
  kept(check("de", deOne, deNext, "„sie hat einen Hund“", "„Sie hat einen Hund.“"), "German, the first letter after a leading quote");
  fixed(check("de", deOne, deNext, "Sie hat einen grosen Hund.", "Sie hat einen großen Hund."), "Sie hat einen grosen Hund.", "German, one letter changed");
  fixed(check("de", deOne, deNext, "Sie hat einen Hund, er ist mude.", "Sie hat einen Hund, er ist müde."), "Sie hat einen Hund, er ist mude.", "German, an umlaut added");
  fixed(check("de", deOne, deNext, "Sie hat einen Hund in der Strasse.", "Sie hat einen Hund in der Straße."), "Sie hat einen Hund in der Strasse.", "German, ss written ß");

  const esOne: StoryPayload = { target: [{ id: cafe }], form: "own_sentence", cue: "café", story: [], line: "Ana llegó a Madrid.", start: "Pidió" };
  const esNext = (added: { by: "tutor" | "learner"; text: string }): StoryPayload => ({ target: [{ id: ir }], form: "own_sentence", cue: "ir", story: [{ by: "tutor", text: "Ana llegó a Madrid." }, added], line: "Fueron a cenar.", start: "Después" });
  kept(check("es", esOne, esNext, "quieres un café", "¿Quieres un café?"), "Spanish, ¿…? and a capital added");
  fixed(check("es", esOne, esNext, "¿Quieres un cafe?", "¿Quieres un café?"), "¿Quieres un cafe?", "Spanish, an accent added");
  fixed(check("es", esOne, esNext, "¿Quieres una café?", "¿Quieres un café?"), "¿Quieres una café?", "Spanish, one letter removed");
});

it("in an old story the tutor's sentence after \"I don't know\" stored as the learner's shows as the tutor's, with no bold", t => {
  const { store, guang, tuijian } = setup(t);
  const own = "下午他去公园逛了逛。";
  const old: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: own }], line: "晚上他饿了。", start: "朋友给他" };
  const messages = [...posed(1, first(guang)), answered(1, "dontKnow"), ...posed(2, old)];
  assert.deepEqual(storyLines(store, { problemId: "p2", language: "zh", messages: messages as never }).lines, [{ by: "tutor", bold: [] }, { by: "tutor", bold: [] }]);
});

it("after a turn with no answer the next turn keeps the story and the tutor's last line and adds no line", t => {
  const { store, guang, tuijian } = setup(t);
  const dismissed = context(store, "zh", posed(1, first(guang)));
  const kept: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }], line: "晚上他饿了。", start: "朋友给他" };
  assert.deepEqual(posedTurn(kept, dismissed), []);
  assert.deepEqual(posedTurn({ ...kept, story: [...kept.story, { by: "tutor", text: "下午他去逛了公园。" }] }, dismissed), [STORY_BROKEN], "no line is added");
  assert.deepEqual(posedTurn({ ...kept, story: [...kept.story, { by: "learner", text: "下午他去逛了公园。" }] }, dismissed), [STORY_BROKEN]);
});

it("checks the word by the declared-word rule: a cue written as a known spelling or a mark variant is the word itself, and a line holding either holds the word, while an accent variant is another word", t => {
  const { store, ir, cafe } = setup(t);
  const es = context(store, "es");
  const pose = (id: number, cue: string, line = "El sábado Ana llegó a Madrid.", start = "Por la tarde"): StoryPayload => ({ target: [{ id }], form: "own_sentence", cue, story: [], line, start });
  assert.deepEqual(posedTurn(pose(ir, "fui"), es), [], "a known spelling of ir");
  assert.deepEqual(posedTurn(pose(cafe, "cafe"), es), ["For own_sentence, cue must be the word itself."], "an accent variant of café is another word");
  assert.deepEqual(posedTurn(pose(cafe, "ca\u00ADfé"), es), [], "a mark variant of café (a soft hyphen)");
  assert.deepEqual(posedTurn(pose(ir, "Ir"), es), []);
  assert.deepEqual(posedTurn(pose(ir, "andar"), es), ["For own_sentence, cue must be the word itself."]);
  assert.deepEqual(posedTurn(pose(ir, "ir", "Ayer fui al mercado."), es), ["line must not contain the word or the form in appears_as."], "a known spelling in the line");
  assert.deepEqual(posedTurn(pose(cafe, "café", "Pidió un cafe."), es), [], "an accent variant in the line is another word");
  assert.deepEqual(posedTurn(pose(cafe, "café", "Pidió un café."), es), ["line must not contain the word or the form in appears_as."], "the word in the line");
  assert.deepEqual(posedTurn(pose(ir, "ir", "Ana mira el fuego."), es), [], "a word inside another word is not the word, in a language written with spaces");
  assert.deepEqual(posedTurn({ target: [{ form: "café" }], form: "own_sentence", cue: "café", story: [], line: "Hola.", start: "Pidió" }, es), [], "declared by its saved form");
});

it("finds a word in a language written without spaces when a space is typed inside it, in the text or in the key", () => {
  assert.equal(holdsWord("我要了一碗 羊肉 面。", ["羊肉面"], "zh"), true, "羊肉 面 in the text");
  assert.equal(holdsWord("我要了一碗羊肉面。", ["羊肉 面"], "zh"), true, "a key with a space");
  assert.equal(holdsWord("一 下课 就 走", ["一…就"], "zh"), true, "a paired phrase");
  assert.equal(holdsWord("我要了一碗羊肉。", ["羊肉面"], "zh"), false);
  assert.equal(holdsWord("Pidió un café con leche.", ["café con leche"], "es"), true, "a language written with spaces is unchanged");
  assert.equal(holdsWord("Pidió un ca fé.", ["café"], "es"), false);
});

it("gives a word that isn't saved the next test write_cued and needs its meaning", t => {
  const { store } = setup(t);
  const zh = context(store, "zh");
  const brought: StoryPayload = { target: [{ form: "当地", meaning: "local" }], form: "write_cued", cue: "local", story: [], line: "小明到了北京。", start: "他想吃" };
  assert.deepEqual(posedTurn(brought, zh), []);
  assert.deepEqual(posedTurn({ ...brought, form: "own_sentence", cue: "当地" }, zh), ["form must be the word's next_test, write_cued."]);
  assert.deepEqual(posedTurn({ ...brought, target: [{ form: "当地" }] }, zh), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "当地", "meaning": "…"}.']);
  assert.deepEqual(posedTurn({ ...brought, line: "他喜欢当地的菜。" }, zh), ["line must not contain the word or the form in appears_as."]);
});

it("reads the last story turn posed in the chat, skipping refused poses and other problems", t => {
  const { guang } = setup(t);
  assert.equal(lastStoryTurn([]), null);
  const one = first(guang), two = { ...first(guang), line: "two" };
  assert.deepEqual(lastStoryTurn([...posed(1, one), ...posed(2, two), ...posed(3, { ...one, line: "refused" }, true)]), { ...two, modelSolution: "x" });
});

it("submission: the learner's sentence or \"I don't know\", each saying whether the start was shown; a blank sentence is refused with the learner's message; processing gives no verdict", () => {
  const submission = Compile(storyDefinition.submissionSchema as never);
  for (const value of [{ status: "answered", text: "下午他去逛了公园。", startShown: false }, { status: "answered", text: "x", startShown: true }, { status: "answered", dontKnow: true, startShown: true }])
    assert.ok(submission.Check(value), JSON.stringify(value));
  for (const value of [{ status: "answered", text: "x" }, { status: "answered", dontKnow: false, startShown: false }, { status: "audio_unavailable" }, { status: "answered", text: "x", startShown: false, choice: "y" }])
    assert.equal(submission.Check(value), false, JSON.stringify(value));
  assert.deepEqual(storySubmissionProblems({ status: "answered", text: "  ", startShown: false }), ["Write your sentence."]);
  assert.deepEqual(storySubmissionProblems({ status: "answered", text: "他去逛了。", startShown: false }), []);
  assert.deepEqual(storySubmissionProblems({ status: "answered", dontKnow: true, startShown: false }), []);
  const own = first(1), cued: StoryPayload = { ...first(1), form: "write_cued", cue: "to stroll" };
  assert.deepEqual(processStory(own, { status: "answered", text: "他去逛了。", startShown: false }), { form: "own_sentence", modality: "wrote", task: "free_recall", startShown: false });
  assert.deepEqual(processStory(cued, { status: "answered", text: "他去逛了。", startShown: true }), { form: "write_cued", modality: "wrote", task: "cued_recall", startShown: true });
  assert.deepEqual(processStory(own, { status: "answered", dontKnow: true, startShown: false }), { form: "own_sentence", modality: "wrote", task: "free_recall", startShown: false, dontKnow: true });
});

it("lets the turn's word carry its pronunciation for the card and refuses an empty one", t => {
  const { store, guang } = setup(t);
  const turn = { ...first(guang), target: [{ id: guang, pronunciation: "guàng" }] };
  assert.ok(problem.Check({ ...turn }));
  const items = storyDefinition.problemSchema.properties.target.items;
  assert.deepEqual([items.properties.pronunciation.description, items.additionalProperties], [TARGET_PRONUNCIATION_DESCRIPTION, false]);
  assert.ok(STORY_TARGET_DESCRIPTION.includes(' Add "pronunciation" to each entry.'), "the named form's sentence follows it");
  assert.deepEqual(posedTurn(turn, context(store, "zh")), []);
  assert.deepEqual(posedTurn({ ...turn, target: [{ id: guang, pronunciation: "  " }] }, context(store, "zh")), ["target entry 1: pronunciation is empty. Leave it out, or give it."]);
});

it("holdsWord compares exact letters after markFold, so a letter mark is a letter while a reading aid is not", () => {
  assert.equal(holdsWord("Pane e burro.", ["è"], "it"), false, "e is not è");
  assert.equal(holdsWord("Ich bin schon da.", ["schön"], "de"), false, "schon is not schön");
  assert.equal(holdsWord("Er ist schön.", ["schön"], "de"), true);
  assert.equal(holdsWord("أَكَلَ الخبز", ["أكل"], "ar"), true, "Arabic vowel marks are dropped");
  assert.equal(holdsWord("هذا بيت كـبير.", ["كبير"], "ar"), true, "a tatweel is dropped");
  assert.equal(holdsWord("यह कि‍ताब है।", ["किताब"], "hi"), true, "a zero-width joiner is dropped");
  assert.equal(holdsWord("Это за́мок.", ["замок"], "ru"), true, "a stress mark is dropped");
  assert.equal(holdsWord("Это мой дом.", ["мои"], "ru"), false, "й is a letter");
});

it("Mandarin: a Han text with a zero-width space inside a word now holds it, the one deliberate change; 日本 inside 日本人 still matches (out of scope) and 一…就 keeps its order", () => {
  assert.equal(holdsWord("我们参观了博​物馆。", ["博物馆"], "zh"), true);
  assert.equal(holdsWord("他是日本人。", ["日本"], "zh"), true);
  assert.equal(holdsWord("他一到家就睡觉。", ["一…就"], "zh"), true);
  assert.equal(holdsWord("他就一到家", ["一…就"], "zh"), false, "order kept for a saved key");
});

it("itemOf ties a form to the one saved word it fits by its key, a spelling or markVariants, so an accent, a hamza, a dakuten or a vowel sign makes another word, and a form that fits two words ties to none", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const save = (language: string, form: string, used = form) => store.saveBatch("c1", `${language}${form}`, [{ ref: "x", language, kind: "word", form, form_key: form.normalize("NFC").toLocaleLowerCase(language), meaning: "m" }],
    [{ ...answer, modality: "wrote", task: "free_recall", outcome: "right", used_form: form, quote: form, message_id: `${language}${form}`, item_ref: "x" }]).itemIds[0]!;
  const spelling = (id: number, alias: string, language: string) => {
    const { id: observation } = store.db.prepare("SELECT id FROM observation WHERE item_id = ?").get(id) as { id: number };
    store.db.prepare("INSERT INTO item_alias (language, alias_key, item_id, alias, observation_id) VALUES (?, ?, ?, ?, ?)").run(language, alias, id, alias, observation);
  };
  save("pt", "a avó"); save("ja", "かぎ"); save("hi", "काम"); save("ar", "أكل");
  const kataba = save("ar", "كَتَبَ");
  assert.equal(itemOf(store, "ar", { form: "كتب" }), kataba, "kataba alone: the one fit");
  const kutub = save("ar", "كُتُب");
  assert.equal(itemOf(store, "pt", { form: "a avô" }), null);
  assert.equal(itemOf(store, "ja", { form: "かき" }), null);
  assert.equal(itemOf(store, "hi", { form: "कमी" }), null);
  assert.equal(itemOf(store, "ar", { form: "إكل" }), null, "hamza kept");
  assert.equal(itemOf(store, "ar", { form: "أَكَلَ" }), store.itemByKey("ar", "أكل")!.id, "Arabic vowel marks dropped");
  assert.equal(itemOf(store, "ar", { form: "كتب" }), null, "kataba and kutub both fit, so the form ties to neither");
  spelling(kutub, "كتب", "ar");
  assert.equal(itemOf(store, "ar", { form: "كتب" }), null, "a spelling of kutub does not make it the one fit");
  assert.equal(itemOf(store, "ar", { form: "كَتَبَ" }), null, "the marked form fits both too, after markFold");
});

// ─── One rule for a form's words ────────────
/** ar: ذهب "went" [1] and ذهب "gold" [2], each with one answer. */
function twoDhahab(t: { after(fn: () => void): void }) {
  const temp = tempStore(); t.after(temp.dispose);
  const word = (ref: string, meaning: string) => ({ ref, language: "ar", kind: "word" as const, form: "ذهب", form_key: "ذهب", meaning });
  const { itemIds } = temp.store.saveBatch("old", "b1", [word("went", "went"), word("gold", "gold")], [
    { ...answer, message_id: "m1", modality: "wrote", task: "free_recall", outcome: "right", used_form: "ذهب", quote: "ذهب إلى البيت", item_ref: "went" },
    { ...answer, message_id: "m2", modality: "wrote", task: "free_recall", outcome: "right", used_form: "ذهب", quote: "خاتم ذهب", item_ref: "gold" },
  ]);
  return { store: temp.store, went: itemIds[0]!, gold: itemIds[1]! };
}

it("a bare form that fits two words ties to none, an id to its word, and a form marked new to the newest fit only once a second word is saved", t => {
  const { store, went, gold } = twoDhahab(t);
  assert.deepEqual([went, gold], [1, 2]);
  assert.equal(itemOf(store, "ar", { form: "ذهب" }), null);
  assert.equal(itemOf(store, "ar", { id: 2 }), 2);
  assert.equal(itemOf(store, "ar", { form: "ذهب", new: true }), 2, "the newest fit");
  const one = tempStore(); t.after(one.dispose);
  one.store.saveBatch("old", "b1", [{ ref: "w", language: "ar", kind: "word", form: "ذهب", form_key: "ذهب", meaning: "went" }], []);
  assert.equal(itemOf(one.store, "ar", { form: "ذهب", new: true }), null, "one fit means its word is not saved yet");
  assert.equal(itemOf(one.store, "ar", { form: "ذهب" }), 1, "one fit, no new: that word");
});

it("Mandarin with one fit is as before; a spelling of two Spanish verbs ties to neither", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  store.saveBatch("old", "b1", [
    { ref: "wan", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" },
    { ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" },
    { ref: "ser", language: "es", kind: "word", form: "ser", form_key: "ser", meaning: "to be" },
  ], [
    { ...answer, message_id: "m1", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fue", quote: "fue", item_ref: "ir" },
    { ...answer, message_id: "m2", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fue", quote: "fue", item_ref: "ser" },
  ]);
  assert.equal(itemOf(store, "zh", { form: "碗" }), store.itemsIn("zh")[0]!.id);
  assert.deepEqual(store.markVariants("es", "fue").map(i => i.form), ["ir", "ser"], "fue is a spelling of both");
  assert.equal(itemOf(store, "es", { form: "fue" }), null);
});

it("a text fits a word named by id when its letters fit any saved word, that one included", t => {
  const { store } = twoDhahab(t);
  const matcher = wordMatcher(store, "ar", { id: 2 });
  assert.equal(matcher.matches("ذهب"), true, "lit on ذهب in اشترى خاتم ذهب");
  assert.equal(matcher.matches("ذَهَب"), true, "a marked form fits [1, 2], which includes 2");
  assert.equal(matcher.matches("خاتم"), false);
  const keys = wordKeys(store, "ar", { id: 2 }, 2);
  assert.equal(isWord(store, "ar", "ذَهَب", keys, 2), true, "the cue fits [1, 2], which includes 2");
  assert.equal(isWord(store, "ar", "ذهبي", keys, 2), false);
  assert.deepEqual(wordKeys(store, "ar", { form: "ذهب" }, null), ["ذهب"], "a form with no single word unions the fits' keys");
});

it("a form with no single word unions the keys and spellings of every word it fits, also when they differ: ذهب gives ذَهَبَ and ذهب, fue gives ir and ser; a form marked new adds none", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  store.saveBatch("old", "b1", [
    { ref: "went", language: "ar", kind: "word", form: "ذَهَبَ", form_key: "ذَهَبَ", meaning: "went" },
    { ref: "gold", language: "ar", kind: "word", form: "ذهب", form_key: "ذهب", meaning: "gold" },
    { ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" },
    { ref: "ser", language: "es", kind: "word", form: "ser", form_key: "ser", meaning: "to be" },
  ], [
    { ...answer, message_id: "m1", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fue", quote: "fue", item_ref: "ir" },
    { ...answer, message_id: "m2", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fue", quote: "fue", item_ref: "ser" },
  ]);
  assert.deepEqual(wordKeys(store, "ar", { form: "ذهب" }, null).sort(), ["ذهب", "ذَهَبَ"].sort(), "both fits' keys");
  assert.deepEqual(wordKeys(store, "es", { form: "fue" }, null).sort(), ["fue", "ir", "ser"], "the declared spelling and both fits' keys");
  assert.deepEqual(wordKeys(store, "ar", { form: "ذهب", new: true }, null), ["ذهب"], "a form marked new adds none");
});

it("a write_cued cue, the line and the start hold neither the word nor the form its appears_as names", t => {
  const { store } = setup(t);
  const fr = context(store, "fr");
  const pose = (fields: Partial<StoryPayload>, entry: object = { form: "le livre", meaning: "the book", appears_as: "livre" }): StoryPayload =>
    ({ target: [entry], form: "write_cued", cue: "the book", story: [], line: "Paul arrive à la maison.", start: "Il prend", ...fields }) as StoryPayload;
  assert.deepEqual(posedTurn(pose({}), fr), []);
  assert.deepEqual(posedTurn(pose({ line: "Mon ami pose un livre sur la table." }), fr), ["line must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn(pose({ cue: "livre (book)" }), fr), ["For write_cued, cue gives the meaning and must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn(pose({ start: "Il lit un livre" }), fr), ["start must not contain the word or the form in appears_as."]);
  assert.deepEqual(posedTurn(pose({ line: "Il lit le livre." }), fr), ["line must not contain the word or the form in appears_as."], "the word by its key");
  assert.deepEqual(posedTurn(pose({ line: "Mon ami pose un livre sur la table." }, { form: "le livre", meaning: "the book" }), fr), [], "without appears_as another form is not seen by code");
  const split = { form: "einkaufen", meaning: "to shop", appears_as: "kaufe … ein" };
  assert.deepEqual(posedTurn(pose({ line: "Ich kaufe heute ein." }, split), context(store, "de")), ["line must not contain the word or the form in appears_as."], "a split form, in either order");
});

it("an own_sentence cue is still the word itself, not its named form, and the line must not hold that form", t => {
  const { store, gehen } = setup(t);
  const de = context(store, "de");
  const pose = (fields: Partial<StoryPayload>): StoryPayload => ({ target: [{ id: gehen, appears_as: "ging" }], form: "own_sentence", cue: "gehen", story: [], line: "Anna wohnt in Berlin.", start: "Gestern", ...fields });
  assert.deepEqual(posedTurn(pose({}), de), []);
  assert.deepEqual(posedTurn(pose({ cue: "ging" }), de), ["For own_sentence, cue must be the word itself."]);
  assert.deepEqual(posedTurn(pose({ line: "Anna ging nach Hause." }), de), ["line must not contain the word or the form in appears_as."]);
});

it("story-lines bolds the turn's word in the learner's line by its keys and by the form the turn names in appears_as", t => {
  const { store, gehen, hund } = setup(t);
  const one: StoryPayload = { target: [{ id: gehen, appears_as: "ging" }], form: "own_sentence", cue: "gehen", story: [], line: "Anna wohnt in Berlin.", start: "Gestern" };
  const own = "Gestern ging ich nach Hause.";
  const next: StoryPayload = { target: [{ id: hund }], form: "own_sentence", cue: "Hund", story: [{ by: "tutor", text: "Anna wohnt in Berlin." }, { by: "learner", text: own }], line: "Es regnet.", start: "Dann" };
  const lines = storyLines(store, { problemId: "p2", language: "de", messages: [...posed(1, one), answered(1, own), ...posed(2, next)] as never }).lines;
  assert.deepEqual(lines[1], { by: "learner", bold: [{ start: 8, end: 12 }] });
});

it("a story turn saved before appears_as, in today's shape, still validates, takes its answer and marks its lines as before", t => {
  const { store, guang, tuijian } = setup(t);
  assert.ok(problem.Check(first(guang)));
  assert.deepEqual(posedTurn(first(guang), context(store, "zh")), []);
  assert.deepEqual(storySubmissionProblems({ status: "answered", text: "下午他去逛了公园。", startShown: false }), []);
  assert.deepEqual(processStory(first(guang), { status: "answered", text: "下午他去逛了公园。", startShown: false }), { form: "own_sentence", modality: "wrote", task: "free_recall", startShown: false });
  const own = "下午他去逛了公园。";
  const zhNext: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: own }], line: "晚上他饿了。", start: "朋友给他" };
  const lines = storyLines(store, { problemId: "p2", language: "zh", messages: [...posed(1, first(guang)), answered(1, own), ...posed(2, zhNext)] as never }).lines;
  assert.deepEqual(lines[1], { by: "learner", bold: [{ start: 4, end: 5 }] });
});

// In a script written without spaces a new turn gives its words, and the line
// and the start are checked by whole words.
it("a Japanese line or start that holds a longer word holding the turn's word is accepted", t => {
  const { store } = setup(t);
  const ja = context(store, "ja");
  const turn = (target: object, line: string, lineWords: string[], start: string, startWords: string[]): StoryPayload =>
    ({ target: [target], form: "write_cued", cue: "Japan", story: [], line, start, lineWords, startWords } as StoryPayload);
  assert.deepEqual(storyProblems(turn({ form: "日本", meaning: "Japan" }, "日本人です。", ["日本人", "です", "。"], "私は", ["私", "は"]), ja), []);
  assert.deepEqual(storyProblems(turn({ form: "月", meaning: "moon" }, "それはいい。", ["それ", "は", "いい", "。"], "月曜日に", ["月曜日", "に"]), ja), []);
  assert.deepEqual(storyProblems(turn({ form: "日本", meaning: "Japan" }, "日本は大きい。", ["日本", "は", "大きい", "。"], "私は", ["私", "は"]), ja),
    ["line must not contain the word or the form in appears_as."], "the word as a whole word");
  assert.deepEqual(storyProblems(turn({ form: "日本", meaning: "Japan", appears_as: "日本人" }, "日本人です。", ["日本人", "です", "。"], "私は", ["私", "は"]), ja),
    ["line must not contain the word or the form in appears_as."], "the named form as a whole word");
});

it("a new Mandarin turn without lineWords, startWords or the words of a line it adds is refused, and words that do not give their text too", t => {
  const { store, guang, tuijian } = setup(t);
  const zh = (messages: unknown[] = []) => context(store, "zh", messages);
  const bare = first(guang);
  assert.deepEqual(storyProblems(bare, zh()), [
    "line is written without spaces here, so give lineWords: its words and punctuation marks, in order.",
    "start is written without spaces here, so give startWords: its words and punctuation marks, in order.",
  ]);
  assert.deepEqual(storyProblems({ ...bare, lineWords: ["周六", "早上", "，", "小明", "去", "了", "北京"], startWords: ["下午", "他", "去"] } as StoryPayload, zh()),
    ["lineWords must give line in order, with nothing left out or added."]);
  assert.deepEqual(storyProblems({ ...bare, lineWords: ["周六", "早上", "，", "小明", "去", "了", "北京", "。"], startWords: ["下午", "他"] } as StoryPayload, zh()),
    ["startWords must give start in order, with nothing left out or added."]);
  const lists = { lineWords: ["晚上", "他", "饿", "了", "。"], startWords: ["朋友", "给", "他"] };
  const second = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", line: "晚上他饿了。", start: "朋友给他", ...lists,
    story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }] } as StoryPayload;
  const chat = [...posed(1, first(guang)), answered(1, "下午他去逛了公园。")];
  assert.deepEqual(storyProblems(second, zh(chat)), [
    "story[0] is written without spaces here, so give story[0].words: its words and punctuation marks, in order.",
    "story[1] is written without spaces here, so give story[1].words: its words and punctuation marks, in order.",
  ], "the two lines the turn adds: the last turn's line and the learner's sentence");
  const words = (texts: string[][]) => ({ ...second, story: second.story.map((line, i) => ({ ...line, words: texts[i]! })) });
  assert.deepEqual(storyProblems(words([["周六", "早上", "，", "小明", "去", "了", "北京", "。"], ["下午", "他", "去", "逛", "了", "公园", "。"]]), zh(chat)), []);
  assert.deepEqual(storyProblems(words([["周六", "早上", "，", "小明", "去", "了", "北京", "。"], ["下午", "他", "去", "逛", "了", "公园"]]), zh(chat)),
    ["story[1].words must give story[1] in order, with nothing left out or added."]);
});

it("a turn after an old turn without word lists needs words only on the lines it adds, and STORY_BROKEN still compares the text alone", t => {
  const { store, guang, tuijian } = setup(t);
  const lists = { lineWords: ["饭馆", "很", "远", "。"], startWords: ["他"] };
  const old: StoryPayload = { target: [{ id: tuijian }], form: "write_cued", cue: "to recommend", line: "晚上他饿了。", start: "朋友给他",
    story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }] };
  const chat = [...posed(1, first(guang)), answered(1, "下午他去逛了公园。"), ...posed(2, old), answered(2, "朋友给他推荐了一家饭馆。")];
  const third = { target: [{ id: guang }], form: "own_sentence", cue: "逛", line: "饭馆很远。", start: "他", ...lists,
    story: [...old.story, { by: "tutor", text: "晚上他饿了。", words: ["晚上", "他", "饿", "了", "。"] }, { by: "learner", text: "朋友给他推荐了一家饭馆。", words: ["朋友", "给", "他", "推荐", "了", "一", "家", "饭馆", "。"] }] } as StoryPayload;
  assert.deepEqual(storyProblems(third, context(store, "zh", chat)), [], "the old turn's lines keep no words");
  const regrouped = { ...third, story: third.story.map((line, i) => (i === 2 ? { ...line, words: ["晚上", "他饿了", "。"] } : line)) } as StoryPayload;
  assert.deepEqual(storyProblems(regrouped, context(store, "zh", chat)), [], "other words for the same text do not break the story");
});

it("the schema takes lineWords, startWords and a story line's words as optional lists, and an old turn without them", () => {
  assert.ok(problem.Check(first(1)), "an old turn");
  assert.ok(problem.Check({ ...first(1), lineWords: ["周六"], startWords: ["下午"], story: [{ by: "tutor", text: "x", words: ["x"] }] }));
  assert.equal(problem.Check({ ...first(1), lineWords: ["周六", " "] }), false, "a blank word");
  assert.equal(problem.Check({ ...first(1), startWords: "下午 他" }), false);
  const properties = storyDefinition.problemSchema.properties;
  assert.deepEqual([properties.lineWords.description, properties.startWords.description, properties.story.items.properties.words.description], [
    "For a language written without spaces: your line split into its words and punctuation marks, in order.",
    "For a language written without spaces: the start split into its words, in order.",
    "For a language written without spaces: this line split into its words and punctuation marks, in order. Keep the words an earlier turn gave.",
  ]);
});

// Story bold reads a line's words where it carries them, and the form the background
// check quoted from the learner's sentence; in a script written without spaces the learner's own text is bolded by that
// quoted form only, by characters.
const row = (message_id: string, item_ref: string, used_form: string, outcome = "right") =>
  ({ ...answer, chat_id: "c1", message_id, modality: "wrote", task: "free_recall", outcome, used_form, quote: used_form, item_ref, spelling: false });
const boldOf = (text: string, spans: { start: number; end: number }[]) => spans.map(span => text.slice(span.start, span.end));

it("a struck Japanese sentence is bolded by the form the background check quoted, 日本人, not by 日本 inside it", t => {
  const { store } = setup(t);
  store.saveBatch("c1", "b2", [{ ref: "nihon", language: "ja", kind: "word", form: "日本", form_key: "日本", meaning: "Japan" }], [row("m1", "nihon", "日本人", "partial")]);
  const turn1: StoryPayload = { target: [{ form: "日本" }], form: "write_cued", cue: "Japan", story: [], line: "田中さんは学生です。", start: "来年" };
  const learner = "来年、日本人に会いたい。", fix = "来年、日本人に会いたいです。";
  const turn2: StoryPayload = { target: [{ form: "月", meaning: "moon" }], form: "write_cued", cue: "moon", line: "x。", start: "y",
    story: [{ by: "tutor", text: turn1.line }, { by: "tutor", text: fix }] };
  const messages = [...posed(1, turn1), answered(1, learner), ...posed(2, turn2)] as never;
  const struck = storyLines(store, { chatId: "c1", problemId: "p2", language: "ja", messages }).lines[1]!;
  assert.equal(struck.struck, learner);
  assert.deepEqual(boldOf(learner, struck.bold), ["日本人"]);
  assert.deepEqual(boldOf(learner, storyLines(store, { problemId: "p2", language: "ja", messages }).lines[1]!.bold), ["日本"], "with no chat to read rows from, as before");
  assert.deepEqual(boldOf(learner, storyLines(store, { chatId: "other", problemId: "p2", language: "ja", messages }).lines[1]!.bold), ["日本"], "no saved row: by characters, as before");
});

it("a German learner line is bolded on ging, the form the background check quoted, also with no appears_as", t => {
  const { store, gehen } = setup(t);
  store.saveBatch("c1", "b2", [], [{ ...row("m1", "", "ging"), item_ref: undefined, item_id: gehen } as never]);
  const sentence = "Also ging ich schnell zum Bäcker.";
  const turn1: StoryPayload = { target: [{ id: gehen }], form: "own_sentence", cue: "gehen", story: [], line: "Es war früh.", start: "Also" };
  const turn2: StoryPayload = { ...turn1, story: [{ by: "tutor", text: "Es war früh." }, { by: "learner", text: sentence }], line: "Er war zu.", start: "Ich" };
  const messages = [...posed(1, turn1), answered(1, sentence), ...posed(2, turn2)] as never;
  const line = storyLines(store, { chatId: "c1", problemId: "p2", language: "de", messages }).lines[1]!;
  assert.deepEqual(store.aliases(gehen), [], "ging is no spelling of gehen");
  assert.deepEqual([line.by, boldOf(sentence, line.bold)], ["learner", ["ging"]]);
});

it("a German learner line is bolded on kaufe and ein, the split form the background check quoted for einkaufen", t => {
  const { store } = setup(t);
  store.saveBatch("c1", "b3", [{ ref: "ek", language: "de", kind: "word", form: "einkaufen", form_key: "einkaufen", meaning: "to shop" }], [row("m1", "ek", "kaufe … ein")]);
  const shop = store.itemByKey("de", "einkaufen")!.id;
  const sentence = "Also kaufe ich heute im Supermarkt ein.";
  const turn1: StoryPayload = { target: [{ id: shop }], form: "own_sentence", cue: "einkaufen", story: [], line: "Es war früh.", start: "Also" };
  const turn2: StoryPayload = { ...turn1, story: [{ by: "tutor", text: "Es war früh." }, { by: "learner", text: sentence }], line: "Er war zu.", start: "Ich" };
  const messages = [...posed(1, turn1), answered(1, sentence), ...posed(2, turn2)] as never;
  const line = storyLines(store, { chatId: "c1", problemId: "p2", language: "de", messages }).lines[1]!;
  assert.deepEqual([line.by, boldOf(sentence, line.bold)], ["learner", ["kaufe", "ein"]]);
});

it("a learner line that carries its words is bolded on whole words, by the keys, the named form and the quoted form", t => {
  const { store } = setup(t);
  const china = { form: "中国", meaning: "China" };
  const turn1: StoryPayload = { target: [china], form: "write_cued", cue: "China", story: [], line: "他是学生。", start: "他" };
  const sentence = "他是中国人，也去过中国。";
  const turn2 = { ...turn1, line: "好。", story: [{ by: "tutor", text: "他是学生。" }, { by: "learner", text: sentence, words: ["他", "是", "中国人", "，", "也", "去", "过", "中国", "。"] }] } as StoryPayload;
  const messages = [...posed(1, turn1), answered(1, sentence), ...posed(2, turn2)] as never;
  const line = storyLines(store, { chatId: "c1", problemId: "p2", language: "zh", messages }).lines[1]!;
  assert.deepEqual(boldOf(sentence, line.bold), ["中国"], "中国 the word, not 中国 inside 中国人");
  const old = { ...turn2, story: turn2.story.map(({ words: _, ...rest }) => rest) } as StoryPayload;
  const before = storyLines(store, { chatId: "c1", problemId: "p2", language: "zh", messages: [...posed(1, turn1), answered(1, sentence), ...posed(2, old)] as never }).lines[1]!;
  assert.deepEqual(boldOf(sentence, before.bold), ["中国", "中国"], "a line without words: by characters, as before");
});

it("itemOf and markVariants ignore punctuation at the ends of a form, so cuánto es finds ¿Cuánto es?, and the saved key stays as it was", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const save = (language: string, form: string) => store.saveBatch("c1", `${language}${form}`, [{ ref: "x", language, kind: "expression", form, form_key: formKey(form, language), meaning: "m" }],
    [{ ...answer, modality: "wrote", task: "free_recall", outcome: "right", used_form: form, quote: form, message_id: `${language}${form}`, item_ref: "x" }]).itemIds[0]!;
  const cuanto = save("es", "¿Cuánto es?");
  const perche = save("it", "perche'");
  assert.equal(itemOf(store, "es", { form: "cuánto es" }), cuanto);
  assert.equal(itemOf(store, "es", { form: "Cuánto es" }), cuanto);
  assert.equal(itemOf(store, "es", { form: "¡cuánto es!" }), cuanto);
  assert.equal(itemOf(store, "es", { form: "cuanto es" }), null, "an accent is still a letter");
  assert.deepEqual(store.markVariants("es", "cuánto es").map(item => item.id), [cuanto]);
  assert.equal(store.item(cuanto)!.form_key, "¿cuánto es?", "the key is unchanged");
  assert.equal(itemOf(store, "it", { form: "perche" }), null, "an apostrophe at the end is part of the word");
  assert.equal(itemOf(store, "it", { form: "perche'" }), perche);
  assert.deepEqual(store.markVariants("es", "¿?"), [], "a form of punctuation only matches nothing new");
});
