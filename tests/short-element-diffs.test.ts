import assert, { AssertionError } from "node:assert/strict";
import { it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import "./helpers/short-element-diffs.mjs";

// Stub nodes and small values only. If the helper breaks, a real page here could use up the machine's memory.
class Heading {
	nodeType = 1;
	nodeName = "H2";
	constructor(readonly id: string) {}
	getAttribute(key: string) { return key === "id" ? this.id : null; }
}
const failure = (run: () => void): AssertionError => {
	try { run(); } catch (error) { if (error instanceof AssertionError) return error; throw error; }
	throw Error("the comparison passed");
};
const isShort = (error: AssertionError) => error.message.includes("(Shortened:") && typeof error.actual === "string" && typeof error.expected === "string";

it("names compared DOM nodes instead of printing them", () => {
	const [a, b] = [new Heading("a"), new Heading("b")];
	assert.equal(a, a);
	assert.deepEqual([a], [a]);
	const error = failure(() => assert.equal(a, b, "focus moved"));
	assert.ok(isShort(error));
	assert.match(error.message, /^focus moved\nstrictEqual failed\n {2}actual: {3}<h2 id="a">\n {2}expected: <h2 id="b">\n/);
	assert.ok(isShort(failure(() => assert.notEqual(a, a))));
	assert.ok(isShort(failure(() => assert.deepEqual({ held: [a] }, { held: [b] }))));
	assert.ok(isShort(failure(() => assert.deepEqual(new Map([["held", a]]), new Map()))));
});

it("keeps large and cyclic values short", () => {
	const cycle: unknown[] = [];
	cycle.push(cycle);
	assert.ok(isShort(failure(() => assert.deepEqual(cycle, []))));
	assert.ok(isShort(failure(() => assert.deepEqual(Array(2_000).fill(0), []))));
	const long = "a".repeat(2_000);
	assert.match(failure(() => assert.equal(`${long}b`, `${long}c`)).message, /shown from character 1960\n {2}actual: {3}'a{40}b'\n {2}expected: 'a{40}c'\n/);
});

it("leaves ordinary failures as Node reports them", () => {
	const error = failure(() => assert.deepEqual({ a: 1 }, { a: 2 }));
	assert.match(stripVTControlCharacters(error.message), /^Expected values to be strictly deep-equal:[^]*\+ {3}a: 1/);
	assert.deepEqual([error.actual, error.expected, error.operator, error.generatedMessage], [{ a: 1 }, { a: 2 }, "deepStrictEqual", true]);
	assert.match(failure(() => assert.equal(1, 2, "why")).message, /^why/);
});
