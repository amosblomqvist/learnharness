import assert from "node:assert/strict";
import { it } from "node:test";
import { RELIABLE_ANSWERS, RELIABLE_DAYS, RELIABLE_TYPES, abilityStates, startTwoTypesOnce, type AbilityAnswer } from "../../../src/repository/ladder/abilities.ts";
import { HEARD, WRITTEN } from "../../../src/repository/ladder/abilities.ts";
import { nextHeard, nextTest } from "../../../src/repository/tools.ts";

// The worked cases of the ability ladder (all but the floor and ceiling columns). Times are built
// in local time, so the study day (starts at 04:00 local) is the same in every time zone.
const R = new Date(2026, 10, 1, 0, 0).toISOString();
const day = (n: number, hour = 10, minute = 0) => new Date(2026, 10, 1 + n, hour, minute).toISOString();

let id = 0;
type Shape = { modality: string; task: string; question_form: string | null; question_type: string | null };
const drill = (form: string): Shape => {
  const tests: Record<string, [string, string]> = { read_pick: ["read", "options"], write_cued: ["wrote", "cued_recall"], write_free: ["wrote", "free_recall"],
    own_sentence: ["wrote", "free_recall"], hear_pick: ["heard", "options"], hear_type: ["heard", "cued_recall"] };
  const [modality, task] = tests[form]!;
  return { modality, task, question_form: form, question_type: "drill" };
};
const answer = (shape: Shape, occurred_at: string, outcome = "right", help = "none"): AbilityAnswer => ({ ...shape, outcome, help, occurred_at, id: ++id });
const right = (shape: Shape, at: string) => answer(shape, at);
const wrong = (shape: Shape, at: string) => answer(shape, at, "wrong");
/** A lesson quiz pick of the meaning: read/options, no form (model-labelled). */
const quizPick: Shape = { modality: "read", task: "options", question_form: null, question_type: null };
/** A code-labelled Listening `choice` answer. */
const listenPick: Shape = { modality: "heard", task: "options", question_form: "hear_pick", question_type: "lesson" };

const MARK = { reliable: "R", passed: "P", not_passed: "N", not_tested: "–" } as const;
/** The first worked cases are answers given before the two-types rule turned on, so the rule without types
 * still decides them. A case about the rule itself passes its own time, or none. */
const RULE_ON = day(60);
/** The states easiest first, as the table lists them. */
const states = (track: typeof WRITTEN | typeof HEARD, answers: AbilityAnswer[], reliableSince = R) =>
  abilityStates(track, answers, { reliableSince, twoTypesSince: RULE_ON }).map(a => MARK[a.state]).reverse().join(" / ");
/** The states with the two-types rule turned on at `since`. */
const kept = (track: typeof WRITTEN | typeof HEARD, answers: AbilityAnswer[], since: string | undefined) =>
  abilityStates(track, answers, { reliableSince: R, twoTypesSince: since }).map(a => MARK[a.state]).reverse().join(" / ");
const keptBy = (answers: AbilityAnswer[], form: string, since: string | undefined, track = WRITTEN) =>
  abilityStates(track, answers, { reliableSince: R, twoTypesSince: since }).find(a => a.form === form)!;
const by = (answers: AbilityAnswer[], form: string, track = WRITTEN) => {
  const index = track.findIndex(s => s.form === form);
  return abilityStates(track, answers, { reliableSince: R, twoTypesSince: RULE_ON })[index]!;
};

it("the rule's numbers", () => {
  assert.deepEqual([RELIABLE_ANSWERS, RELIABLE_DAYS, RELIABLE_TYPES], [3, 2, 2]);
});

it("the March pass and the October miss keep every pass, the miss is open at write_cued, the next test stays there", () => {
  const answers = [right(drill("own_sentence"), "2026-03-15T10:00:00.000Z"), wrong(drill("write_cued"), "2026-10-15T10:00:00.000Z")];
  for (const since of [new Date(2026, 0, 1).toISOString(), new Date(2026, 10, 30).toISOString()]) {
    assert.equal(states(WRITTEN, answers, since), "P / P / P / P", since);
    const cued = abilityStates(WRITTEN, answers, { reliableSince: since })[2]!;
    assert.equal(cued.openMissAt, "2026-10-15T10:00:00.000Z");
    assert.equal(cued.lastMissAt, "2026-10-15T10:00:00.000Z");
    assert.equal(cued.wasReliable, false);
  }
  assert.equal(nextTest(answers).form, "write_cued");
});

it("three passes on three days make it reliable; a miss ends it there only; one pass since does not bring it back", () => {
  const two = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3))];
  assert.equal(states(WRITTEN, two), "R / R / – / –");
  assert.deepEqual(by(two, "write_cued").counted, { answers: 3, days: 3, types: ["drill"] });
  assert.equal(nextTest(two).form, "write_free");
  const twoB = [...two, wrong(drill("write_cued"), day(4))];
  assert.equal(states(WRITTEN, twoB), "R / P / – / –");
  const cued = by(twoB, "write_cued");
  assert.deepEqual([cued.openMissAt, cued.lastMissAt, cued.wasReliable, cued.counted.answers], [day(4), day(4), true, 0]);
  assert.equal(by(twoB, "read_pick").wasReliable, false, "no miss at read_pick");
  assert.equal(nextTest(twoB).form, "write_cued");
  const twoC = [...twoB, right(drill("write_cued"), day(5))];
  assert.equal(states(WRITTEN, twoC), "R / P / – / –");
  const after = by(twoC, "write_cued");
  assert.deepEqual([after.openMissAt, after.lastMissAt, after.wasReliable, after.counted.answers, after.passedAt], [null, day(4), true, 1, day(5)]);
  assert.equal(by(twoC, "read_pick").counted.answers, 4);
  assert.equal(nextTest(twoC).form, "write_free");
});

it("a miss at an easier ability leaves the harder one reliable (菜单)", () => {
  const answers = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3)), wrong(drill("read_pick"), day(4))];
  assert.equal(states(WRITTEN, answers), "P / R / – / –");
  assert.equal(by(answers, "read_pick").openMissAt, day(4));
  assert.equal(by(answers, "read_pick").wasReliable, true);
  assert.equal(nextTest(answers).form, "read_pick");
});

it("passes in one study day are one day, the day starts at 04:00", () => {
  const answers = [right(drill("write_cued"), day(1, 9)), right(drill("write_cued"), day(1, 12)), right(drill("write_cued"), day(1, 23, 30)),
    right(drill("write_cued"), day(2, 3, 30))];
  assert.equal(states(WRITTEN, answers), "P / P / – / –");
  assert.deepEqual(by(answers, "write_cued").counted, { answers: 4, days: 1, types: ["drill"] });
  assert.equal(nextTest(answers).form, "write_free");
  const fourB = [...answers, right(drill("write_cued"), day(2, 4, 30))];
  assert.equal(states(WRITTEN, fourB), "R / R / – / –");
  assert.equal(by(fourB, "write_cued").counted.days, 2);
});

it("an ability whose only answer was helped is not passed yet, and nothing else is tested", () => {
  const answers = [answer(drill("write_cued"), day(1), "right", "hinted")];
  assert.equal(states(WRITTEN, answers), "– / N / – / –");
  assert.equal(nextTest(answers).form, "write_cued");
});

it("unprompted uses sit on no ability", () => {
  const unprompted: Shape = { modality: "wrote", task: "unprompted", question_form: null, question_type: null };
  const answers = [right(unprompted, day(1)), right(unprompted, day(2))];
  assert.equal(states(WRITTEN, answers), "– / – / – / –");
  assert.equal(states(HEARD, answers), "– / –");
  assert.equal(nextTest(answers).form, "write_cued");
});

it("model-labelled answers pass but never count toward reliable", () => {
  const answers = [right(quizPick, day(1)), right(quizPick, day(2)), right(quizPick, day(3))];
  assert.equal(states(WRITTEN, answers), "P / – / – / –");
  assert.deepEqual(by(answers, "read_pick").counted, { answers: 0, days: 0, types: [] });
  assert.equal(nextTest(answers).form, "write_cued");
});

it("answers from before the upgrade pass but never count", () => {
  const answers = [right(drill("write_cued"), new Date(2026, 9, 1, 10).toISOString()), right(drill("write_cued"), new Date(2026, 9, 2, 10).toISOString()),
    right(drill("write_cued"), new Date(2026, 9, 3, 10).toISOString())];
  assert.equal(states(WRITTEN, answers), "P / P / – / –");
  assert.equal(by(answers, "write_cued").counted.answers, 0);
  assert.equal(nextTest(answers).form, "write_free");
});

it("an answer at the upgrade's own time counts; one a moment earlier does not", () => {
  const at = [right(drill("write_cued"), R), right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2))];
  assert.equal(by(at, "write_cued").counted.answers, 3);
  const before = [right(drill("write_cued"), new Date(Date.parse(R) - 1).toISOString()), ...at.slice(1)];
  assert.equal(by(before, "write_cued").counted.answers, 2);
});

it("code-labelled listening counts on the heard ladder, with its question types", () => {
  const answers = [right(listenPick, day(1)), right(listenPick, day(2)), right(drill("hear_pick"), day(3))];
  assert.equal(states(HEARD, answers), "R / –");
  assert.deepEqual(by(answers, "hear_pick", HEARD).counted, { answers: 3, days: 3, types: ["lesson", "drill"] });
  assert.equal(states(WRITTEN, answers), "– / – / – / –");
  assert.equal(nextHeard(answers)?.form, "hear_type");
});

it("a right answer at a harder ability counts for the easier ones", () => {
  const answers = [right(drill("write_free"), day(1)), right(drill("write_free"), day(2)), right(drill("write_cued"), day(3))];
  assert.equal(states(WRITTEN, answers), "R / R / P / –");
  assert.equal(nextTest(answers).form, "own_sentence");
});

it("a model-labelled miss ends reliable too", () => {
  const two = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3))];
  const lessonMiss = wrong({ modality: "wrote", task: "cued_recall", question_form: null, question_type: null }, day(4));
  const answers = [...two, lessonMiss];
  assert.equal(states(WRITTEN, answers), "R / P / – / –");
  assert.equal(by(answers, "write_cued").openMissAt, day(4));
  assert.equal(nextTest(answers).form, "write_cued");
  const oldMiss = wrong(drill("write_cued"), new Date(Date.parse(R) - 1).toISOString());
  assert.equal(by([oldMiss, ...two], "write_cued").state, "reliable", "an old miss restarts the count only from its own time");
  assert.equal(by([...two, wrong(drill("write_cued"), day(4)), right(drill("write_cued"), day(5))], "write_cued").state, "passed");
});

it("two open misses, the next test goes to the easier one", () => {
  const answers = [right(drill("write_free"), day(1)), wrong(drill("write_cued"), day(2)), wrong(drill("write_free"), day(3))];
  assert.equal(states(WRITTEN, answers), "P / P / P / –");
  assert.deepEqual([by(answers, "write_cued").openMissAt, by(answers, "write_free").openMissAt], [day(2), day(3)]);
  assert.equal(nextTest(answers).form, "write_cued");
});

it("a right pick, a helped partial sentence, a right pick; claims are not answers", () => {
  const answers = [right(quizPick, day(1)), answer({ modality: "wrote", task: "free_recall", question_form: "write_free", question_type: "drill" }, day(2), "partial", "hinted"), right(quizPick, day(3))];
  assert.equal(states(WRITTEN, answers), "P / – / N / –");
  assert.equal(by(answers, "write_free").openMissAt, null, "a helped partial is no miss");
  assert.equal(nextTest(answers).form, "write_cued");
});

it("one right pick; wrote/options rows with no form sit on no ability", () => {
  assert.equal(states(WRITTEN, [right(quizPick, day(1))]), "P / – / – / –");
  const wroteOptions: Shape = { modality: "wrote", task: "options", question_form: null, question_type: null };
  const answers = [right(quizPick, day(1)), right({ ...quizPick, modality: "heard" }, day(1)), right(wroteOptions, day(2)), right(wroteOptions, day(3))];
  assert.equal(states(WRITTEN, answers), "P / – / – / –");
  assert.equal(states(HEARD, answers), "P / –");
  assert.equal(nextTest(answers).form, "write_cued");
});

it("the two-types rule needs two question types per ability", () => {
  const oneType = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(2, 15))];
  assert.equal(abilityStates(WRITTEN, oneType, { reliableSince: R }).map(a => MARK[a.state]).reverse().join(" / "), "P / P / – / –");
  const typed = { modality: "wrote", task: "cued_recall", question_form: "recall", question_type: "lesson" };
  const twoTypes = [...oneType.slice(0, 2), right(typed, day(3))];
  assert.equal(kept(WRITTEN, twoTypes, undefined), "R / R / – / –");
  assert.deepEqual(by(twoTypes, "write_cued").counted.types, ["drill", "lesson"]);
  // With the time the rule turned on, an ability reliable by then keeps it.
  assert.equal(kept(WRITTEN, oneType, day(5)), "R / R / – / –", "reliable before the rule turned on stays reliable");
  assert.equal(kept(WRITTEN, oneType, day(2, 12)), "P / P / – / –", "not yet reliable when the rule turned on: the full rule");
});

it("a code-labelled answer with no question type counts with no type", () => {
  const typed = { modality: "wrote", task: "cued_recall", question_form: "recall", question_type: null };
  const answers = [right(typed, day(1)), right(typed, day(2)), right(typed, day(3))];
  assert.deepEqual(by(answers, "write_cued").counted, { answers: 3, days: 3, types: [] });
  assert.equal(by(answers, "write_cued").state, "reliable");
});

// The two-types rule on, turned on at S = day 5.
const S = day(5);
const typed = (form: string, type: string): Shape => ({ ...drill(form), question_type: type });
const story = (form: "own_sentence" | "write_cued") => typed(form, "story_relay");
/** A dictogloss rebuild written in the language: hear_type, modality wrote. */
const rebuild: Shape = { modality: "wrote", task: "cued_recall", question_form: "hear_type", question_type: "dictogloss" };

it("an ability reliable before the two-types rule turned on stays reliable after it, with one question type", () => {
  const t1 = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3))];
  assert.equal(kept(WRITTEN, t1, S), "R / R / – / –");
  assert.deepEqual(keptBy(t1, "write_cued", S).counted, { answers: 3, days: 3, types: ["drill"] });
  assert.equal(kept(WRITTEN, [...t1, right(drill("write_cued"), day(6))], S), "R / R / – / –", "a right answer after it keeps it too");
});

it("after its next miss the same ability needs two question types; a story turn makes it reliable again", () => {
  const t1 = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3))];
  const t2 = [...t1, wrong(drill("write_cued"), day(6)), right(drill("write_cued"), day(7)), right(drill("write_cued"), day(8)), right(drill("write_cued"), day(9))];
  assert.equal(kept(WRITTEN, t2, S), "R / P / – / –", "the miss ends it at write_cued only; read_pick keeps it");
  const cued = keptBy(t2, "write_cued", S);
  assert.deepEqual([cued.wasReliable, cued.counted], [true, { answers: 3, days: 3, types: ["drill"] }]);
  const t3 = [...t2, right(story("write_cued"), day(10))];
  assert.equal(kept(WRITTEN, t3, S), "R / R / – / –");
  assert.deepEqual(keptBy(t3, "write_cued", S).counted.types, ["drill", "story_relay"]);
});

it("a miss before the rule turned on is no miss after it: an ability reliable again by then keeps it", () => {
  const answers = [right(drill("write_cued"), day(1)), wrong(drill("write_cued"), day(1, 12)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(3)), right(drill("write_cued"), day(3, 15))];
  assert.equal(kept(WRITTEN, answers, S), "R / R / – / –");
  assert.equal(kept(WRITTEN, [...answers, wrong(drill("write_cued"), S)], S), "R / P / – / –", "a miss at the very time the rule turned on ends it");
});

it("an ability passed but not reliable when the rule turned on needs two question types after it", () => {
  const t4 = [right(drill("write_cued"), day(1)), right(drill("write_cued"), day(2)), right(drill("write_cued"), day(6))];
  assert.equal(kept(WRITTEN, t4, S), "P / P / – / –");
  assert.equal(kept(WRITTEN, [...t4, right(drill("write_cued"), day(7))], S), "P / P / – / –", "more drills alone never make it reliable");
  assert.equal(kept(WRITTEN, [...t4, right(story("write_cued"), day(7))], S), "R / R / – / –");
  assert.equal(kept(WRITTEN, [...t4, right(story("write_cued"), day(7))], undefined), "R / R / – / –", "with no time passed in, the full rule");
  assert.equal(kept(WRITTEN, t4, undefined), "P / P / – / –");
});

it("own_sentence becomes reliable through a drill and a story turn, and with it every easier written ability", () => {
  const drills = [right(drill("own_sentence"), day(6)), right(drill("own_sentence"), day(7))];
  assert.equal(kept(WRITTEN, drills, S), "P / P / P / P");
  const answers = [...drills, right(story("own_sentence"), day(7, 15))];
  assert.equal(kept(WRITTEN, answers, S), "R / R / R / R");
  assert.deepEqual(keptBy(answers, "own_sentence", S).counted.types, ["drill", "story_relay"]);
});

it("a heard ability becomes reliable through a drill and a dialogue drill, or a drill and a dictogloss rebuild", () => {
  const drills = [right(drill("hear_type"), day(6)), right(drill("hear_type"), day(7))];
  assert.equal(kept(HEARD, drills, S), "P / P");
  assert.equal(kept(HEARD, [...drills, right(typed("hear_type", "dialogue"), day(8))], S), "R / R");
  assert.equal(kept(HEARD, [...drills, right(rebuild, day(8))], S), "R / R");
  assert.deepEqual(keptBy([...drills, right(rebuild, day(8))], "hear_pick", S, HEARD).counted.types, ["drill", "dictogloss"]);
  assert.equal(kept(WRITTEN, [...drills, right(rebuild, day(8))], S), "– / – / – / –", "a rebuild sits on the heard ladder only");
});

it("read_pick becomes reliable through a drill and a hinge answer", () => {
  const answers = [right(drill("read_pick"), day(6)), right(drill("read_pick"), day(7)), right(typed("read_pick", "hinge_reading"), day(8))];
  assert.equal(kept(WRITTEN, answers, S), "R / – / – / –");
  assert.equal(kept(WRITTEN, answers.slice(0, 2).concat(right(drill("read_pick"), day(8))), S), "P / – / – / –");
});

it("question types count across harder-counts-for-easier on one ladder, never across the two ladders", () => {
  const sameLadder = [right(story("own_sentence"), day(6)), right(drill("write_cued"), day(7)), right(drill("write_cued"), day(8))];
  assert.equal(kept(WRITTEN, sameLadder, S), "R / R / P / P");
  assert.deepEqual(keptBy(sameLadder, "write_cued", S).counted.types, ["story_relay", "drill"]);
  const twoLadders = [right(drill("hear_type"), day(6)), right(drill("hear_type"), day(7)), right(drill("hear_type"), day(8)), right(story("write_cued"), day(8))];
  assert.equal(kept(HEARD, twoLadders, S), "P / P", "a story turn on the written ladder is no second type by ear");
  assert.deepEqual(keptBy(twoLadders, "hear_type", S, HEARD).counted.types, ["drill"]);
  assert.equal(kept(WRITTEN, twoLadders, S), "P / P / – / –");
});

it("the two-types start time is saved on the first start only; a later start keeps it", () => {
  const meta = new Map<string, string>();
  const store = { twoTypesSince: () => meta.get("two_types_since"), setMeta: (key: string, value: string) => { meta.set(key, value); } };
  startTwoTypesOnce(store, "2026-12-01T09:00:00.000Z");
  startTwoTypesOnce(store, "2026-12-02T09:00:00.000Z");
  assert.equal(store.twoTypesSince(), "2026-12-01T09:00:00.000Z");
});
