// Preloaded by the test scripts. When a comparison fails, node:assert prints both values in full and diffs them line by
// line. For a DOM element that is the whole page and React's tree, and the diff can take over 100 GB of memory. So a
// failed comparison of anything that holds a DOM node fails here instead, with a short message.
import assert from "node:assert";
import { isDeepStrictEqual } from "node:util";

const isNode = value => typeof value?.nodeType === "number" && typeof value.nodeName === "string";
const LIMIT = 10_000;

/** Whether the value is, or holds, a DOM node. A value too large to search counts as one. */
function holdsNode(value) {
	const seen = new Set([value]);
	for (const item of seen) {
		if (item === null || typeof item !== "object" && typeof item !== "function") continue;
		if (isNode(item) || seen.size > LIMIT) return true;
		if (item instanceof Map) for (const [key, entry] of item) seen.add(key).add(entry);
		else if (item instanceof Set) for (const entry of item) seen.add(entry);
		if (ArrayBuffer.isView(item)) continue;
		for (const { value: child } of Object.values(Object.getOwnPropertyDescriptors(item))) seen.add(child);
	}
	return false;
}

function name(value) {
	if (isNode(value)) {
		const attributes = ["id", "role", "data-testid", "aria-label"].flatMap(key => {
			const text = value.getAttribute?.(key);
			return text ? [` ${key}=${JSON.stringify(text.slice(0, 80))}`] : [];
		});
		return `<${value.nodeName.toLowerCase()}${attributes.join("")}>`;
	}
	if (Array.isArray(value)) return `[${value.slice(0, 10).map(name).join(", ")}${value.length > 10 ? `, … ${value.length} items` : ""}]`;
	if (value !== null && typeof value === "object") return `{${Object.keys(value).slice(0, 10).join(", ")}} (${value.constructor?.name ?? "no prototype"})`;
	return typeof value === "function" ? "a function" : String(typeof value === "string" ? JSON.stringify(value) : value).slice(0, 200);
}

function guard(method, passes) {
	const original = assert.strict[method];
	const guarded = function (actual, expected, message) {
		if (arguments.length < 2 || message instanceof Error || passes(actual, expected) || !(holdsNode(actual) || holdsNode(expected))) {
			return Reflect.apply(original, this, arguments);
		}
		// Strings only: the error must not hold the elements, because the test reporter prints and copies it.
		const values = { actual: name(actual), expected: name(expected) };
		const comparison = `${method} failed\n  actual:   ${values.actual}\n  expected: ${values.expected}\n(Shortened: a value holds a DOM node or is very large.)`;
		throw new assert.AssertionError({
			...values, stackStartFn: guarded,
			message: typeof message === "string" ? `${message}\n${comparison}` : comparison,
		});
	};
	for (const target of [assert, assert.strict]) if (target[method] === original) target[method] = guarded;
}

const not = passes => (actual, expected) => !passes(actual, expected);
for (const method of ["equal", "strictEqual"]) guard(method, Object.is);
for (const method of ["notEqual", "notStrictEqual"]) guard(method, not(Object.is));
for (const method of ["deepEqual", "deepStrictEqual"]) guard(method, isDeepStrictEqual);
for (const method of ["notDeepEqual", "notDeepStrictEqual"]) guard(method, not(isDeepStrictEqual));
