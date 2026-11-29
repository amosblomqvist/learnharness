import assert from "node:assert/strict";
import { it } from "node:test";
import { continueMeta } from "../components/continue-meta.ts";

const base = { busy: false, compacting: false, pendingQuestion: false, pendingProblem: false };
it("Continue rows say only what is useful", () => {
	assert.equal(continueMeta({ ...base, busy: true }), "Working");
	assert.equal(continueMeta({ ...base, compacting: true }), "Working");
	assert.equal(continueMeta({ ...base, pendingQuestion: true }), "Waiting for your answer");
	assert.equal(continueMeta({ ...base, pendingProblem: true }), "Problem waiting");
	assert.equal(continueMeta(base), "");
});
