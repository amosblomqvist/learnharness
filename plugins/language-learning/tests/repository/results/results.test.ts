import assert from "node:assert/strict";
import { it } from "node:test";
import { RESULTS, owes, resultOf } from "../../../src/repository/results/results.ts";

const row = (outcome: string | null, help: string | null, claim: string | null = null) => ({ outcome, help, claim });

it("gives a saved row its result in the five result words: right unaided, right with any help, a miss for wrong or partial, didn't know for the dont_know claim", () => {
  assert.equal(resultOf(row("right", "none")), "right");
  for (const help of ["hinted", "after_correction", "primed"]) assert.equal(resultOf(row("right", help)), "helped", help);
  assert.equal(resultOf(row("wrong", "none")), "miss");
  assert.equal(resultOf(row("wrong", "hinted")), "miss", "a helped miss is a miss");
  assert.equal(resultOf(row("partial", "none")), "miss", "a partial answer shows Miss");
  assert.equal(resultOf(row(null, null, "dont_know")), "didntKnow");
  assert.equal(resultOf(row(null, null, "asked_meaning")), null, "a claim other than dont_know is no result");
  assert.equal(resultOf(row(null, null, "knows")), null);
  assert.deepEqual([...RESULTS], ["right", "helped", "miss", "saidAnotherWay", "didntKnow"], "the expected order");
});

it("owes a retest for every result but Right", () => {
  assert.deepEqual(RESULTS.map(result => [result, owes(result)]), [["right", false], ["helped", true], ["miss", true], ["saidAnotherWay", true], ["didntKnow", true]]);
});
