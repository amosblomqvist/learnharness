import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confidenceChoiceOf, confidenceValue } from "../components/confidence-choice.ts";

describe("three-way confidence", () => {
	it("maps choices to percentages", () => {
		assert.equal(confidenceValue("guess", 4), 35);
		assert.equal(confidenceValue("guess", 2), 60);
		assert.equal(confidenceValue("guess", 3), 44);
		assert.equal(confidenceValue("fairly", 4), 70);
		assert.equal(confidenceValue("certain", 4), 90);
	});

	it("a guess is always above chance, so the teacher never reads it as 'I think I'm wrong'", () => {
		for (let n = 2; n <= 9; n++) assert.ok(confidenceValue("guess", n) > 100 / n, `n=${n}`);
	});

	it("maps percentages back to the label the learner picked", () => {
		assert.equal(confidenceChoiceOf(35), "guess");
		assert.equal(confidenceChoiceOf(60), "guess");
		assert.equal(confidenceChoiceOf(70), "fairly");
		assert.equal(confidenceChoiceOf(90), "certain");
		assert.equal(confidenceChoiceOf(100), "certain");
	});
});
