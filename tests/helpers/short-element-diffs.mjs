// Preloaded by `npm test` and `npm run test:file`. When a comparison fails, node:assert prints both values in full and
// diffs them line by line. For a DOM element that can be the whole page and React's tree, and the diff's memory grows
// with the square of its length. So Node still compares, but a failure it can't print cheaply gets a short message.
import assert from "node:assert";
import { syncBuiltinESMExports } from "node:module";
import { format, types } from "node:util";

/** The most a value may cost to print: about one per line, or one per character for a string compared on its own. */
const LIMIT = 2_000;
/** Given to Node as the message. Node throws it as it is when a comparison fails, before printing anything. */
const failed = new Error("comparison failed");
const OPERATORS = { equal: "==", notEqual: "!=" };

const isNode = value => typeof value.nodeType === "number" && typeof value.nodeName === "string";

/** Whether Node can print the value cheaply. No for DOM nodes, cycles, getters and anything else that can't be told. */
function printable(root) {
	let left = typeof root === "string" ? LIMIT - root.length : LIMIT;
	// Shared values are counted each time they appear, because Node prints them each time.
	const stack = [root];
	while (stack.length) {
		const value = stack.pop();
		if (--left < 0) return false;
		if (typeof value === "string") {
			if ((left -= value.length / 100) < 0) return false;
			left -= value.split("\n").length;
		}
		if (value === null || typeof value !== "object" && typeof value !== "function") continue;
		if (types.isProxy(value) || types.isPromise(value) || types.isMapIterator(value) || types.isSetIterator(value) || types.isDataView(value) || isNode(value)) return false;
		if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) {
			left -= value.byteLength;
			continue;
		}
		if ((Array.isArray(value) ? value.length : types.isMap(value) || types.isSet(value) ? value.size : 0) > left) return false;
		if (types.isMap(value)) for (const entry of value) stack.push(...entry);
		if (types.isSet(value)) stack.push(...value);
		if (types.isNativeError(value)) stack.push(value.stack, value.message, value.cause, value.errors);
		const keys = [...Object.keys(value), ...Object.getOwnPropertySymbols(value)];
		if (keys.length > left) return false;
		for (const key of keys) {
			const property = Object.getOwnPropertyDescriptor(value, key);
			if (!property.enumerable) continue;
			if (!("value" in property)) return false;
			left -= String(key).length / 100;
			stack.push(property.value);
		}
	}
	return left >= 0;
}

/** One short line about the value. It never looks inside what the value holds. */
function describe(value) {
	if (typeof value === "string") return JSON.stringify(value.slice(0, 200));
	if (typeof value === "function") return "a function";
	if (value === null || typeof value !== "object") return String(value).slice(0, 200);
	if (types.isProxy(value)) return "a proxy";
	if (isNode(value)) {
		const attributes = ["id", "role", "data-testid", "aria-label"].flatMap(key => {
			const text = value.getAttribute?.(key);
			return text ? [` ${key}=${JSON.stringify(String(text).slice(0, 80))}`] : [];
		});
		return `<${value.nodeName.slice(0, 80).toLowerCase()}${attributes.join("")}>`;
	}
	if (Array.isArray(value)) return `an array of ${value.length}`;
	if (types.isMap(value) || types.isSet(value)) return `a ${types.isMap(value) ? "map" : "set"} of ${value.size}`;
	const keys = Object.keys(value);
	return `an object with ${keys.slice(0, 10).map(key => key.slice(0, 80)).join(", ") || "no keys"}${keys.length > 10 ? `, … ${keys.length} keys` : ""}`;
}

/** The result, or the fallback if a value's own code throws while it's being read. */
function attempt(read, fallback) {
	try { return read(); } catch { return fallback; }
}

function shortError(operator, actual, expected, message, stackStartFn) {
	let start = 0;
	if (typeof actual === "string" && typeof expected === "string") {
		while (start < actual.length && actual[start] === expected[start]) start++;
		start = Math.max(0, start - 40);
		[actual, expected] = [actual.slice(start), expected.slice(start)];
	}
	// Strings only: the error must not hold the values, because the test reporter prints and copies it.
	const values = { actual: attempt(() => describe(actual), "a value"), expected: attempt(() => describe(expected), "a value") };
	return new assert.AssertionError({
		...values, stackStartFn,
		message: `${message === undefined ? "" : `${message.slice(0, 1_000)}\n`}${operator} failed${start ? `, shown from character ${start}` : ""}\n`
			+ `  actual:   ${values.actual}\n  expected: ${values.expected}\n(Shortened: a value holds a DOM node, or is too large or unusual to print.)`,
	});
}

function guard(native) {
	const operator = OPERATORS[native.name] ?? native.name;
	const guarded = function (actual, expected, ...message) {
		const [text] = message;
		if (arguments.length < 2 || text !== undefined && typeof text !== "string") return Reflect.apply(native, this, arguments);
		try {
			return Reflect.apply(native, this, [actual, expected, failed]);
		} catch (error) {
			if (error !== failed) throw error;
		}
		if (!attempt(() => printable(actual) && printable(expected), false)) throw shortError(operator, actual, expected, text, guarded);
		// Node's own error, built without comparing again: a value with getters could give another result.
		throw new assert.AssertionError({ actual, expected, operator, stackStartFn: guarded, message: message.length > 1 ? format(...message) : text });
	};
	return Object.defineProperty(guarded, "name", { value: native.name });
}

const METHODS = ["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"];
for (const target of [assert, assert.strict]) for (const method of METHODS) if (target[method]) target[method] = guard(target[method]);
// Named imports of node:assert are separate copies until this runs.
syncBuiltinESMExports();
