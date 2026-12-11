import assert from "node:assert/strict";
import legacy from "node:assert";
import test from "node:test";
import { strictEqual as namedStrictEqual } from "node:assert";
import { parseHTML } from "linkedom";

function doc() {
	return parseHTML('<html><body><div data-testid="x"><p>hi</p></div><span></span></body></html>').document;
}

function failure(fn: () => void): InstanceType<typeof assert.AssertionError> {
	try {
		fn();
	} catch (error) {
		assert.ok(error instanceof assert.AssertionError);
		return error;
	}
	throw new Error("expected assertion to fail");
}

test("failing DOM node assertion throws a short message", () => {
	const document = doc();
	const started = Date.now();
	const error = failure(() => assert.equal(document.querySelector("div"), null));
	assert.ok(Date.now() - started < 1000);
	assert.ok(error.message.length < 2000, `message length ${error.message.length}`);
	assert.match(error.message, /<div data-testid="x">/);
	assert.equal(error.operator, "strictEqual");
});

test("DOM comparisons that hold still pass", () => {
	const document = doc();
	const div = document.querySelector("div");
	assert.equal(div, div);
	assert.strictEqual(div, document.querySelector("div"));
	assert.notEqual(div, null);
	assert.notStrictEqual(div, document.querySelector("span"));
	assert.deepStrictEqual(div, div);
	assert.equal(document.querySelector("section"), null);
	legacy.equal(div, div);
});

test("negated and deep variants fail compactly", () => {
	const document = doc();
	const div = document.querySelector("div");
	assert.ok(failure(() => assert.notStrictEqual(div, div)).message.length < 2000);
	assert.ok(failure(() => assert.deepStrictEqual(div, document.querySelector("span"))).message.length < 2000);
	assert.ok(failure(() => legacy.strictEqual(null, div)).message.length < 2000);
});

test("custom message is honored", () => {
	const div = doc().querySelector("div");
	assert.equal(failure(() => assert.equal(div, null, "menu should be closed")).message, "menu should be closed");
	const custom = new RangeError("boom");
	assert.throws(() => assert.equal(div, null, custom), (e) => e === custom);
});

test("non-DOM failures keep Node's normal diff", () => {
	const error = failure(() => assert.deepStrictEqual({ a: 1 }, { a: 2 }));
	assert.match(error.message, /Expected values to be strictly deep-equal/);
	assert.match(error.message, /\+ {3}a: 1/);
	assert.match(failure(() => assert.equal(1, 2, "nope")).message, /^nope/);
});

test("nodes nested in objects, arrays and maps fail compactly", () => {
	const document = doc();
	const body = document.body;
	const cases: Array<() => void> = [
		() => assert.deepStrictEqual({ a: body }, { a: null }),
		() => assert.deepStrictEqual([body], [null]),
		() => assert.deepStrictEqual(new Map([["k", body]]), new Map([["k", null]])),
		() => legacy.deepEqual({ a: { b: [body] } }, { a: { b: [] } }),
		() => assert.notDeepStrictEqual({ a: body }, { a: body }),
	];
	for (const run of cases) {
		const started = Date.now();
		const error = failure(run);
		assert.ok(Date.now() - started < 1000);
		assert.ok(error.message.length < 3000, `message length ${error.message.length}`);
	}
	assert.match(failure(cases[0]!).message, /<body> \(Element\)/);
});

test("deep comparisons holding the same nested node pass", () => {
	const body = doc().body;
	assert.deepStrictEqual({ a: body, b: [body] }, { a: body, b: [body] });
	assert.deepStrictEqual(new Map([["k", body]]), new Map([["k", body]]));
	assert.deepStrictEqual(new Set([body]), new Set([body]));
	legacy.deepEqual({ a: body }, { a: body });
});

test("partialDeepStrictEqual handles nested nodes when available", { skip: typeof (assert as { partialDeepStrictEqual?: unknown }).partialDeepStrictEqual !== "function" }, () => {
	const body = doc().body;
	const partial = (assert as unknown as { partialDeepStrictEqual: (a: unknown, b: unknown) => void }).partialDeepStrictEqual;
	partial({ a: body, b: 1 }, { a: body });
	assert.throws(() => partial({ a: body }, { a: null }), assert.AssertionError);
});

test("match with a node as the string is a short failure", () => {
	const div = doc().querySelector("div") as unknown as string;
	const error = failure(() => assert.match(div, /x/));
	assert.ok(error.message.length < 2000);
	assert.equal(error.operator, "match");
	assert.throws(() => assert.doesNotMatch(div, /x/), assert.AssertionError);
});

function fast(run: () => void): InstanceType<typeof assert.AssertionError> {
	const started = Date.now();
	const error = failure(run);
	assert.ok(Date.now() - started < 1000, "took too long");
	assert.ok(error.message.length < 3000, `message length ${error.message.length}`);
	return error;
}

test("audit repros fail fast with short messages", () => {
	const body = doc().body;
	let deep: unknown = body;
	for (let i = 0; i < 8; i++) deep = { next: deep };
	const wide: unknown[] = Array.from({ length: 2500 }, (_, i) => i);
	wide.push(body);
	class Holder {
		n = body;
	}
	const withError = Object.assign(new Error("e"), { el: body });
	fast(() => assert.deepStrictEqual(deep, null));
	fast(() => assert.deepStrictEqual({ w: wide }, null));
	fast(() => assert.deepStrictEqual(new Holder(), null));
	fast(() => assert.deepStrictEqual({ [Symbol.for("s")]: body }, {}));
	fast(() => assert.deepStrictEqual(withError, null));
	fast(() => assert.deepStrictEqual({ n: body, d: new Date(1) }, { n: body, d: new Date(2) }));
	fast(() => legacy.deepEqual({ w: wide }, null));
});

test("native semantics are kept with a node next to Dates and symbols", () => {
	const body = doc().body;
	assert.deepStrictEqual({ n: body, d: new Date(1) }, { n: body, d: new Date(1) });
	fast(() => assert.notDeepStrictEqual({ n: body, d: new Date(1) }, { n: body, d: new Date(1) }));
	const s = Symbol.for("k");
	fast(() => assert.deepStrictEqual({ n: body, [s]: 1 }, { n: body, [s]: 2 }));
	assert.notDeepStrictEqual({ n: body, [s]: 1 }, { n: body, [s]: 2 });
});

test("window-like objects count as node involved", () => {
	const document = doc();
	const win = { document, navigator: {} };
	const error = fast(() => assert.deepStrictEqual(win, {}));
	assert.ok(error.message.length < 3000);
});

test("throwing proxies are treated as node involved without hanging", () => {
	const trap = new Proxy({}, { ownKeys() { throw new Error("trap"); } });
	assert.throws(() => assert.deepStrictEqual(trap, { a: 1 }));
});

test("the walk never calls getters", () => {
	let called = false;
	const o = { get g() { called = true; return 1; } };
	assert.deepStrictEqual(o, o);
	assert.equal(called, false);
});

test("user Error and string messages", () => {
	const body = doc().body;
	const custom = new TypeError("mine");
	assert.throws(() => assert.deepStrictEqual({ a: body }, { a: null }, custom), (e) => e === custom);
	assert.equal(fast(() => assert.deepStrictEqual({ a: body }, { a: null }, "my text")).message, "my text");
});

test("named ESM imports are guarded", () => {
	const body = doc().body;
	assert.equal(fast(() => namedStrictEqual(body, null)).operator, "strictEqual");
});
