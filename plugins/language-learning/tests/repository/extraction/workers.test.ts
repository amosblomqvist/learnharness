// The resolver's and the auditor's answer checks, on their own.
import assert from "node:assert/strict";
import { it } from "node:test";
import { validateAssess, type AssessInput } from "../../../src/repository/extraction/workers/assess.ts";
import { validateResolve, type ResolveInput } from "../../../src/repository/extraction/workers/resolve.ts";

const candidate = (id: number) => ({ id, form: "casa", kind: "word", meaning: "house", why: "accent" as const });
const resolveInput: ResolveInput = {
  language: "es",
  items: [
    { index: 0, kind: "word", form: "casa", meaning: "house", quote: "casa", candidates: [candidate(1)] },
    { index: 1, kind: "word", form: "perro", meaning: "dog", quote: "perro", candidates: [] },
  ],
  listed: [],
};

it("the resolver's answer needs a decisions list", () => {
  assert.throws(() => validateResolve({}, resolveInput), /result\.decisions must be an array\./);
  assert.throws(() => validateResolve(null, resolveInput), /result\.decisions must be an array\./);
});

it("the resolver answers every item once, by its index, with a candidate id or new", () => {
  assert.doesNotThrow(() => validateResolve({ decisions: [{ index: 0, match: 1 }, { index: 1, match: "new" }] }, resolveInput));
  assert.throws(() => validateResolve({ decisions: [{ index: 0, match: 1 }] }, resolveInput), /index 1 has no decision\./);
  assert.throws(() => validateResolve({ decisions: [{ index: 0, match: 1 }, { index: 0, match: "new" }, { index: 1, match: "new" }] }, resolveInput), /index 0 is answered twice\./);
  assert.throws(() => validateResolve({ decisions: [{ index: 0, match: 1 }, { index: 1, match: "new" }, { index: 7, match: "new" }] }, resolveInput), /index 7 is not one of the items\./);
  assert.throws(() => validateResolve({ decisions: [{ index: 0, match: 1 }, { index: 1, match: 1 }] }, resolveInput), /index 1: 1 is not one of its candidate ids\./, "another item's candidate");
});

it("the auditor's answer needs a known level, a reason and shown observations it cites", () => {
  const input = { shownIds: [1, 2] } as AssessInput;
  const ok = { level: "produces", reason: "ok", cited_observation_ids: [1] };
  assert.doesNotThrow(() => validateAssess(ok, input));
  assert.throws(() => validateAssess({ ...ok, level: "fluent" }, input), /level is not one of the allowed levels\./);
  assert.throws(() => validateAssess({ ...ok, reason: "  " }, input), /reason is empty\./);
  assert.throws(() => validateAssess({ ...ok, cited_observation_ids: [] }, input), /cite at least one observation id\./);
  assert.throws(() => validateAssess({ ...ok, cited_observation_ids: [1, 3] }, input), /observation 3 was not shown to you\./);
});
