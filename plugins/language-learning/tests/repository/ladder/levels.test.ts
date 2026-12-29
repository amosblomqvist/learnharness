import assert from "node:assert/strict";
import { it } from "node:test";
import { LEVELS } from "../../../src/repository/ladder/weights.ts";
import { clampLevel, levelBounds, wordStates, type AbilityAnswer } from "../../../src/repository/ladder/abilities.ts";
import { ASSESS_INSTRUCTIONS } from "../../../src/repository/extraction/workers/assess.ts";
import { EXTRACT_INSTRUCTIONS } from "../../../src/repository/extraction/workers/extract.ts";
import { nextHeard, nextTest } from "../../../src/repository/tools.ts";
import { tempStore } from "../helpers.ts";

// The level's floor and ceiling from the ability states. Times are built in local time, so the
// study day (starts at 04:00 local) is the same in every time zone.
const R = new Date(2026, 10, 1, 0, 0).toISOString();
const day = (n: number, hour = 10) => new Date(2026, 10, 1 + n, hour).toISOString();
let seq = 0;
type Shape = { modality: string; task: string; question_form: string | null; question_type: string | null };
const TESTS: Record<string, [string, string]> = { read_pick: ["read", "options"], write_cued: ["wrote", "cued_recall"], write_free: ["wrote", "free_recall"],
  own_sentence: ["wrote", "free_recall"], hear_pick: ["heard", "options"], hear_type: ["heard", "cued_recall"] };
const drill = (form: string): Shape => ({ modality: TESTS[form]![0], task: TESTS[form]![1], question_form: form, question_type: "drill" });
const quizPick: Shape = { modality: "read", task: "options", question_form: null, question_type: null };
const unprompted: Shape = { modality: "wrote", task: "unprompted", question_form: null, question_type: null };
const answer = (shape: Shape, occurred_at: string, outcome = "right", help = "none"): AbilityAnswer => ({ ...shape, outcome, help, occurred_at, id: ++seq });
const right = (shape: Shape, at: string) => answer(shape, at);
const wrong = (shape: Shape, at: string) => answer(shape, at, "wrong");
/** The worked cases are answers given before the two-types rule turned on, so the rule without types decides them. */
const RULE_ON = day(60);
const bounds = (answers: AbilityAnswer[], claims: string[] = [], reliableSince = R) => {
  const b = levelBounds(wordStates(answers, reliableSince, RULE_ON), answers, claims);
  return `${b.lowest} / ${b.highest}`;
};

it("the worked cases' floor and ceiling", () => {
  const march = [right(drill("own_sentence"), "2026-03-15T10:00:00.000Z"), wrong(drill("write_cued"), "2026-10-15T10:00:00.000Z")];
  assert.equal(bounds(march, [], new Date(2026, 0, 1).toISOString()), "understands / produces");
  assert.equal(bounds(march, [], new Date(2026, 10, 30).toISOString()), "understands / produces");
  const two = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3))];
  assert.equal(bounds(two), "produces / produces", "write_cued reliable");
  const twoB = [...two, wrong(drill("write_cued"), day(4))];
  assert.equal(bounds(twoB), "understands / produces");
  assert.equal(bounds([...twoB, right(drill("write_cued"), day(5))]), "understands / produces");
  assert.equal(bounds([...two, wrong(drill("read_pick"), day(4))]), "produces / produces", "a miss at read_pick leaves write_cued reliable");
  assert.equal(bounds([answer(drill("write_cued"), day(1), "right", "hinted")]), "unknown / produces_with_help");
  assert.equal(bounds([right(unprompted, day(1)), right(unprompted, day(2))], ["knows"]), "unknown / understands", "unprompted use lifts no ceiling");
  assert.equal(bounds([right(quizPick, day(1)), right(quizPick, day(2)), right(quizPick, day(3))]), "recognizes / understands");
  const listening = { modality: "heard", task: "options", question_form: "hear_pick", question_type: "lesson" };
  assert.equal(bounds([right(listening, day(1)), right(listening, day(2)), right(drill("hear_pick"), day(3))]), "recognizes / understands");
  assert.equal(bounds([right(drill("write_free"), day(1)), right(drill("write_free"), day(2)), right(drill("write_cued"), day(3))]), "produces / produces");
  const helpedPartial = answer({ modality: "wrote", task: "free_recall", question_form: "write_free", question_type: "drill" }, day(2), "partial", "hinted");
  assert.equal(bounds([right(quizPick, day(1)), helpedPartial, right(quizPick, day(3))], ["dont_know", "dont_know", "dont_know"]), "recognizes / produces_with_help");
  assert.equal(bounds([right(quizPick, day(1))], ["dont_know", "dont_know", "dont_know"]), "recognizes / understands");
  const wroteOptions: Shape = { modality: "wrote", task: "options", question_form: null, question_type: null };
  assert.equal(bounds([right(quizPick, day(1)), right({ ...quizPick, modality: "heard" }, day(1)), right(wroteOptions, day(2)), right(wroteOptions, day(3))]),
    "recognizes / understands", "wrote/options rows sit on no ability and lift no ceiling");
});

it("the rows of the floor and the ceiling one by one", () => {
  assert.equal(bounds([], ["knows"]), "unknown / claimed", "no answer and a knows claim");
  assert.equal(bounds([], ["dont_know"]), "unknown / unknown", "no answer and no knows claim");
  assert.equal(bounds([]), "unknown / unknown", "nothing at all");
  assert.equal(bounds([wrong(quizPick, day(1))]), "unknown / understands", "a wrong pick: asked, never asked to recall it");
  assert.equal(bounds([right(drill("hear_pick"), day(1))]), "recognizes / understands", "any ability passed: recognizes");
  assert.equal(bounds([right(drill("hear_type"), day(1))]), "understands / understands", "hear_type passed: understands; no written recall asked");
  assert.equal(bounds([wrong(drill("write_cued"), day(1))]), "unknown / produces_with_help", "recall asked, missed, not passed (推荐)");
  assert.equal(bounds([right(quizPick, day(1)), wrong(drill("own_sentence"), day(2))]), "recognizes / produces_with_help", "a miss at own_sentence asks for recall");
  assert.equal(bounds([right(drill("write_free"), day(1))]), "understands / produces", "a pass harder than write_cued passes write_cued");
  const old = [right(drill("write_cued"), day(-30)), right(drill("write_cued"), day(-29)), right(drill("write_cued"), day(-28))];
  assert.equal(bounds(old), "understands / produces", "old answers never make it reliable");
  const free = [right(drill("write_free"), day(1)), right(drill("write_free"), day(2)), right(drill("write_free"), day(3)), wrong(drill("write_cued"), day(4))];
  assert.equal(bounds(free), "produces / produces", "write_free reliable is recall with a cue or harder reliable, with write_cued's miss open");
});

it("the floor is never above the ceiling, over a table of answer sequences", () => {
  const shapes = [quizPick, unprompted, ...Object.keys(TESTS).map(drill), { modality: "wrote", task: "options", question_form: null, question_type: null },
    { modality: "wrote", task: "cued_recall", question_form: "recall", question_type: "lesson" }];
  const kinds: [string, string][] = [["right", "none"], ["wrong", "none"], ["partial", "none"], ["right", "hinted"], ["wrong", "hinted"]];
  const claimSets = [[], ["knows"], ["dont_know"], ["knows", "asked_meaning"]];
  let state = 7;
  const next = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return state % n; };
  for (let run = 0; run < 2000; run++) {
    const answers = Array.from({ length: next(9) }, (_, i) => { const [outcome, help] = kinds[next(kinds.length)]!; return answer(shapes[next(shapes.length)]!, day(1 + i + next(2)), outcome, help); });
    const claims = claimSets[next(claimSets.length)]!;
    const b = levelBounds(wordStates(answers, R), answers, claims);
    assert.ok(LEVELS.indexOf(b.lowest) <= LEVELS.indexOf(b.highest), JSON.stringify({ answers, claims, b }));
  }
});

it("moves a level outside its bounds to the nearest bound, and keeps one inside", () => {
  const range = { lowest: "recognizes", highest: "produces_with_help" } as const;
  assert.equal(clampLevel("unknown", range), "recognizes");
  assert.equal(clampLevel("claimed", range), "recognizes");
  for (const level of ["recognizes", "understands", "produces_with_help"] as const) assert.equal(clampLevel(level, range), level);
  assert.equal(clampLevel("produces", range), "produces_with_help");
  assert.equal(clampLevel("produces", { lowest: "unknown", highest: "claimed" }), "claimed");
  // The assessor's line on the range replaces the cap line. Reliable needs two question types.
  assert.ok(ASSESS_INSTRUCTIONS.includes("- abilities gives the state of each ability on the item's two ladders: not_tested, not_passed_yet, passed (right without help at least once) or reliable (right without help three times, on more than one day and in more than one question type since the last miss, counting only answers given since this rule was added whose ability the app set; an ability that was already reliable when question types started to count keeps it until its next miss). level_range gives the lowest and the highest level these states allow. Pick a level inside level_range. The app moves a level outside it to the nearest end."));
  assert.ok(!ASSESS_INSTRUCTIONS.includes("The app allows \"produces\" only when"), "the cap line is gone");
});

it("a word used unprompted is recorded, is never a pass on the ladder and never raises the level above understands by itself", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const own = { modality: "wrote", task: "unprompted", help: "none", outcome: "right", claim: null, used_form: "casa", quote: "mi casa", fix: null, chat_id: "c1", message_id: "m1", occurred_at: "2026-11-01T00:00:00.000Z" };
  const { itemIds: [casa] } = await store.saveBatch("c1", "b1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }], [{ ...own, item_ref: "a" } as never]);
  assert.equal(store.allObservations(casa!)[0]!.task, "unprompted");
  const answers = store.datedAttempts(casa!);
  assert.equal(clampLevel("produces", levelBounds(wordStates(answers, store.reliableSince()), answers, [])), "understands");
  assert.deepEqual(nextTest(store.datedAttempts(casa!)), { modality: "wrote", task: "cued_recall", form: "write_cued" }, "no pass: write_cued");
  assert.deepEqual(nextHeard([{ modality: "heard", task: "unprompted", outcome: "right", help: "none" }]), { modality: "heard", task: "cued_recall", form: "hear_type" });
  // A wrong unprompted use cancels nothing either.
  assert.deepEqual(nextTest([{ modality: "wrote", task: "free_recall", outcome: "right", help: "none", question_form: "own_sentence" }, { modality: "wrote", task: "unprompted", outcome: "wrong", help: "none" }]).form, "own_sentence");
  assert.ok(EXTRACT_INSTRUCTIONS.includes("- incidental: the learner used it on their own, without being asked. A correct use of this kind is recorded with task unprompted. Skip trivial words."));
});
