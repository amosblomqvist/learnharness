import assert, { AssertionError } from "node:assert/strict";
import loose, { equal as namedEqual } from "node:assert";
import { it } from "node:test";
import "./helpers/short-element-diffs.mjs";

// Stub nodes and small values only. If the helper breaks, a real page here could use up the machine's memory.
const node = (id: string) => ({ nodeType: 1, nodeName: "H2", getAttribute: (key: string) => key === "id" ? id : null });
const failure = (run: () => void): AssertionError => {
	try { run(); } catch (error) { if (error instanceof AssertionError) return error; throw error; }
	throw Error("the comparison passed");
};
const isShort = (error: AssertionError) => error.message.includes("(Shortened:") && error.message.length < 5_000
	&& typeof error.actual === "string" && typeof error.expected === "string";

it("fails comparisons of DOM nodes with a short message", () => {
	const error = failure(() => assert.equal(node("a"), node("b"), "focus moved"));
	assert.ok(isShort(error));
	assert.match(error.message, /^focus moved\nstrictEqual failed\n {2}actual: {3}<h2 id="a">\n {2}expected: <h2 id="b">\n/);
	assert.ok(isShort(failure(() => assert.deepEqual({ a: [node("a")] }, { a: [node("b")] }))));
	assert.ok(isShort(failure(() => assert.deepEqual(new Map([["a", node("a")]]), new Map()))));
	const same = node("a");
	assert.ok(isShort(failure(() => assert.notEqual(same, same))));
	assert.equal(same, same);
	assert.deepEqual([same], [same]);
});

it("covers the loose methods and named imports, with their own rules", () => {
	assert.ok(isShort(failure(() => loose.equal(node("a"), null))));
	assert.ok(isShort(failure(() => namedEqual(node("a"), null))));
	loose.equal(1, "1");
	namedEqual(1, "1");
	assert.equal(failure(() => loose.equal(1, 2)).operator, "==");
});

it("keeps cyclic, repeated, long and unreadable values short", () => {
	const cycle: unknown[] = [node("a")];
	cycle.push(cycle);
	assert.ok(isShort(failure(() => assert.deepEqual(cycle, []))));
	let repeated: unknown = "leaf";
	for (let level = 0; level < 30; level++) repeated = Array(10).fill(repeated);
	assert.ok(isShort(failure(() => assert.deepEqual(repeated, []))));
	assert.ok(isShort(failure(() => assert.equal(node("\n".repeat(100_000)), null, "m".repeat(100_000)))));
	assert.ok(isShort(failure(() => assert.deepEqual({ ["k".repeat(1_000_000)]: 1 }, {}))));
	assert.ok(isShort(failure(() => assert.deepEqual(new Proxy({}, { getOwnPropertyDescriptor() { throw Error("unreadable"); } }), []))));
	const long = failure(() => assert.equal(`${"a".repeat(5_000)}b`, `${"a".repeat(5_000)}c`));
	assert.ok(isShort(long));
	assert.match(long.message, /shown from character 4960\n {2}actual: {3}"a{40}b"\n {2}expected: "a{40}c"\n/);
});

it("only lets Node print plain data", () => {
	const unread = () => { throw Error("the helper ran the value's own code"); };
	class Entries extends Map { override forEach = unread; override [Symbol.iterator] = unread; }
	const held = node("a");
	for (const value of [
		Object.assign(new Uint8Array(0), { page: held }), Object.assign(new ArrayBuffer(0), { page: held }), Object.assign(new Date(0), { page: held }),
		Object.assign(Error("a"), { page: held }), Object.setPrototypeOf(Error("a"), null), new Entries([["a", 1]]), new (class Page { a = 1; })(), { run() {} },
		Object.defineProperty({}, Symbol.toStringTag, { get: () => "a" }),
	]) assert.ok(isShort(failure(() => assert.deepEqual(value, 1))));
	// Each of these characters is printed as four.
	assert.ok(isShort(failure(() => assert.equal("\x01".repeat(400), "\x02".repeat(400)))));
});

it("cuts the caller's message short", () => {
	assert.ok(failure(() => assert.equal(1, 2, "m".repeat(1_000_000))).message.length < 5_000);
	assert.ok(failure(() => assert.equal(1, 2, () => "m".repeat(1_000_000))).message.length < 5_000);
	assert.ok(failure(() => assert.equal(1, 2, "%s", "m".repeat(1_000_000))).message.length < 5_000);
	assert.match(failure(() => assert.equal(1, 2, "%j", { toJSON() { throw Error("formatted"); } })).message, /^%j \(values left out\)/);
});

it("compares once", () => {
	const counter = () => { let reads = 0; return { get x() { return ++reads; } }; };
	assert.deepEqual(counter(), { x: 1 });
	assert.ok(isShort(failure(() => assert.deepEqual(counter(), { x: 2 }))));
});

it("leaves other failures as Node reports them", () => {
	const plain = failure(() => assert.deepEqual({ a: 1 }, { a: 2 }));
	assert.match(plain.message, /^Expected values to be strictly deep-equal:/);
	assert.match(plain.message, /\+ {3}a: 1/);
	assert.equal(plain.operator, "deepStrictEqual");
	assert.equal(plain.generatedMessage, true);
	assert.match(failure(() => assert.equal(1, 2, "told %s", "why")).message, /^told why/);
	for (const [actual, expected] of [[new Map([["a", 1]]), new Map()], [new Set([1]), new Set()], [new Date(0), new Date(1)], [Buffer.from("a"), Buffer.from("b")]]) {
		assert.ok(!isShort(failure(() => assert.deepEqual(actual, expected))));
	}
	assert.match(failure(() => assert.equal(1, 2, () => "made")).message, /^made/);
	assert.throws(() => assert.equal(1, 2, undefined), { code: "ERR_INVALID_ARG_TYPE" });
	const own = Error("mine");
	assert.throws(() => assert.equal(1, 2, own), error => error === own);
});
