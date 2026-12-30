// Preloaded by `npm test` and `npm run test:file`. When a comparison fails, node:assert prints both values in full and
// diffs them line by line. For a DOM element that can be the whole page and React's tree, and the diff's memory grows
// with the square of its length. So Node still compares, but a failure it can't print cheaply gets a short message.
import assert from "node:assert";
import { syncBuiltinESMExports } from "node:module";
import { format, inspect, types } from "node:util";

/** The most lines a printed value may have, or characters for a string compared on its own. */
const LIMIT = 1_000;
/** Given to Node as the message. Node throws it as it is when a comparison fails, before printing anything. */
const failed = new Error("comparison failed");
const OPERATORS = { equal: "==", notEqual: "!=" };

const { get: mapSize } = Object.getOwnPropertyDescriptor(Map.prototype, "size");
const { get: setSize } = Object.getOwnPropertyDescriptor(Set.prototype, "size");
const { forEach: eachInMap } = Map.prototype;
const { forEach: eachInSet } = Set.prototype;

/** The built-in types that count as plain data, besides plain objects. */
const PLAIN = [[Array.isArray, Array], [types.isMap, Map], [types.isSet, Set], [types.isDate, Date], [types.isUint8Array, Uint8Array], [types.isUint8Array, Buffer]];

function isPlain(value) {
	const prototype = Object.getPrototypeOf(value);
	// An error, for example, can be given a plain prototype, and Node still prints it as an error.
	if (prototype === null || prototype === Object.prototype) return !Array.isArray(value) && !Object.values(types).some(check => check(value));
	return PLAIN.some(([check, type]) => prototype === type.prototype && check(value));
}

/**
 * Whether Node can print the value cheaply. Only plain data can: primitives, and plain objects, arrays, maps, sets,
 * dates and byte arrays that hold nothing else. It never runs a value's own code.
 */
function printable(root) {
	// Node may compare two strings character by character, after escaping them.
	if (typeof root === "string") return root.length <= LIMIT && inspect(root).length <= LIMIT;
	let left = LIMIT;
	// Shared values are counted each time they appear, because Node prints them each time. A cycle uses up the limit.
	const stack = [root];
	while (stack.length) {
		const value = stack.pop();
		if (--left < 0 || typeof value === "function") return false;
		if (typeof value === "string") {
			if ((left -= value.length / 100) < 0) return false;
			left -= value.split("\n").length - 1;
		}
		if (value === null || typeof value !== "object") continue;
		if (types.isProxy(value) || !isPlain(value)) return false;
		left--; // The closing bracket.
		if (types.isMap(value)) {
			if (Reflect.apply(mapSize, value, []) > left) return false;
			Reflect.apply(eachInMap, value, [(entry, key) => stack.push(key, entry)]);
		}
		if (types.isSet(value)) {
			if (Reflect.apply(setSize, value, []) > left) return false;
			Reflect.apply(eachInSet, value, [entry => stack.push(entry)]);
		}
		const keys = Reflect.ownKeys(value);
		if (keys.length > left + 1) return false; // An array's length is a key too, but isn't printed.
		for (const key of keys) {
			const property = Object.getOwnPropertyDescriptor(value, key);
			// Node reads these two for the value's name.
			if (!("value" in property) || key === "constructor" || key === Symbol.toStringTag) return false;
			if (!property.enumerable) continue;
			left -= String(key).length / 100;
			stack.push(property.value);
		}
	}
	return left >= 0;
}

const isNode = value => typeof value.nodeType === "number" && typeof value.nodeName === "string";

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
	if (types.isMap(value)) return `a map of ${Reflect.apply(mapSize, value, [])}`;
	if (types.isSet(value)) return `a set of ${Reflect.apply(setSize, value, [])}`;
	if (types.isNativeError(value)) return `an error: ${JSON.stringify(String(value.message).slice(0, 200))}`;
	const keys = Object.keys(value);
	return `an object with ${keys.slice(0, 10).map(key => key.slice(0, 80)).join(", ") || "no keys"}${keys.length > 10 ? `, … ${keys.length} keys` : ""}`;
}

/** The caller's message, as Node would make it but cut short. Substitutions that aren't primitives are left out. */
function messageText([text, ...values], actual, expected) {
	if (typeof text === "function") text = attempt(() => text(actual, expected));
	if (typeof text !== "string") return undefined;
	text = text.slice(0, 1_000);
	if (!values.length) return text;
	if (values.length > 10 || values.some(value => value !== null && ["object", "function"].includes(typeof value))) return `${text} (values left out)`;
	return format(text, ...values.map(value => typeof value === "string" ? value.slice(0, 1_000) : value));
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
		message: `${message === undefined ? "" : `${message}\n`}${operator} failed${start ? `, shown from character ${start}` : ""}\n`
			+ `  actual:   ${values.actual}\n  expected: ${values.expected}\n(Shortened: a value holds a DOM node, or is too large or unusual to print.)`,
	});
}

function guard(native) {
	const operator = OPERATORS[native.name] ?? native.name;
	const guarded = function (actual, expected, ...message) {
		// Node throws for any other message before it prints the values.
		const usable = !message.length || typeof message[0] === "string" || typeof message[0] === "function" && message.length === 1;
		if (arguments.length < 2 || !usable) return Reflect.apply(native, this, arguments);
		try {
			return Reflect.apply(native, this, [actual, expected, failed]);
		} catch (error) {
			if (error !== failed) throw error;
		}
		const text = messageText(message, actual, expected);
		if (!attempt(() => printable(actual) && printable(expected), false)) throw shortError(operator, actual, expected, text, guarded);
		// Node's own error, built without comparing again: a value with getters could give another result.
		throw new assert.AssertionError({ actual, expected, operator, stackStartFn: guarded, message: text });
	};
	return Object.defineProperty(guarded, "name", { value: native.name });
}

const METHODS = ["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"];
for (const target of [assert, assert.strict]) for (const method of METHODS) if (target[method]) target[method] = guard(target[method]);
// Named imports of node:assert are separate copies until this runs.
syncBuiltinESMExports();
