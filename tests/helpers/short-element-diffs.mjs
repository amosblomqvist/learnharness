// Preloaded by `npm test` and `npm run test:file`. When a comparison fails, node:assert prints both values in full and
// diffs them line by line. For a DOM element that can be the whole page and React's tree, and the diff's memory grows
// with the square of its length. So Node still compares, but only prints small plain data. The rest gets a short message.
import assert from "node:assert";
import { syncBuiltinESMExports } from "node:module";
import { inspect } from "node:util";

/** The most lines a printed value may have, or characters for a string compared on its own. */
const LIMIT = 1_000;
/** Given to Node as the message. Node throws it as it is when a comparison fails, before printing anything. */
const failed = new Error("comparison failed");
const OPERATORS = { equal: "==", notEqual: "!=" };
const PLAIN = new Set([null, ...[Object, Array, Map, Set, Date, Uint8Array, Buffer, Function].map(type => type.prototype)]);

/** Whether the value is small and holds only plain data, so not a DOM node or another class's object. */
function printable(root) {
	// Node may compare two strings character by character, after escaping them.
	if (typeof root === "string") return inspect(root).length <= LIMIT;
	let left = LIMIT;
	// Repeated values are counted each time, as Node prints them each time. A cycle uses up the limit.
	const stack = [root];
	while (stack.length) {
		const value = stack.pop();
		left -= typeof value === "string" ? value.split("\n").length + value.length / 100 : 1;
		if (left < 0) return false;
		if (Object(value) !== value) continue;
		if (!PLAIN.has(Object.getPrototypeOf(value))) return false;
		left--; // The closing bracket.
		const held = [...Object.values(value), ...(value instanceof Map ? [...value].flat() : value instanceof Set ? value : [])];
		if (held.length > left) return false;
		stack.push(...held);
	}
	return true;
}

function describe(value) {
	if (typeof value?.nodeType !== "number" || typeof value.nodeName !== "string") {
		return inspect(value, { depth: 0, customInspect: false, maxArrayLength: 10, maxStringLength: 200 }).slice(0, 1_000);
	}
	const attributes = ["id", "role", "data-testid", "aria-label"].filter(key => value.getAttribute?.(key));
	return `<${[value.nodeName.toLowerCase(), ...attributes.map(key => `${key}=${JSON.stringify(value.getAttribute(key))}`)].join(" ")}>`;
}

function shortError(operator, actual, expected, message, stackStartFn) {
	let start = 0;
	if (typeof actual === "string" && typeof expected === "string") {
		while (start < actual.length && actual[start] === expected[start]) start++;
		start = Math.max(0, start - 40);
		[actual, expected] = [actual.slice(start), expected.slice(start)];
	}
	// Strings only: the error must not hold the values, because the test reporter prints and copies it.
	const values = { actual: describe(actual), expected: describe(expected) };
	return new assert.AssertionError({
		...values, stackStartFn,
		message: `${message ? `${message}\n` : ""}${operator} failed${start ? `, shown from character ${start}` : ""}\n`
			+ `  actual:   ${values.actual}\n  expected: ${values.expected}\n(Shortened: a value is large, or isn't plain data.)`,
	});
}

function guard(native) {
	const operator = OPERATORS[native.name] ?? native.name;
	const guarded = function (actual, expected, ...message) {
		if (arguments.length < 2 || message.length > 1 || message.length && typeof message[0] !== "string") return native.apply(this, arguments);
		try {
			return native.call(this, actual, expected, failed);
		} catch (error) {
			if (error !== failed) throw error;
		}
		if (!printable(actual) || !printable(expected)) throw shortError(operator, actual, expected, message[0], guarded);
		throw new assert.AssertionError({ actual, expected, operator, stackStartFn: guarded, message: message[0] });
	};
	return Object.defineProperty(guarded, "name", { value: native.name });
}

const METHODS = ["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"];
for (const target of [assert, assert.strict]) for (const method of METHODS) target[method] = guard(target[method]);
// Named imports of node:assert are separate copies until this runs.
syncBuiltinESMExports();
