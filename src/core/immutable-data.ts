// Only copies created here carry this proof. An arbitrary object, even
// a frozen one, is not evidence of ownership or stable reads (e.g. proxies).
const immutable = new WeakSet<object>();
const container = (value: object) => Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
const immutableValue = (value: unknown): boolean => value === null || (typeof value === "object" ? immutable.has(value) : typeof value !== "function");

/** Detach host history at ingress, preserving undefined, sparse/malformed data
 * and TypeBox metadata for the existing parsers to judge. Never invoke getters
 * or freeze a caller's objects. Already owned subtrees retain their identity. */
export function copyImmutableData<T>(value: T): T {
	const copies = new WeakMap<object, object>();
	function copy(item: unknown): unknown {
		if (item === null || typeof item !== "object" || immutable.has(item) || !container(item)) return item;
		const previous = copies.get(item);
		if (previous) return previous;
		const result = Array.isArray(item) ? [] : Object.create(Object.getPrototypeOf(item));
		copies.set(item, result);
		let eligible = true;
		const descriptors = Object.getOwnPropertyDescriptors(item);
		for (const key of Reflect.ownKeys(descriptors)) {
			const descriptor = Reflect.get(descriptors, key) as PropertyDescriptor;
			if ("value" in descriptor) {
				const child = copy(descriptor.value);
				if (!immutableValue(child)) eligible = false;
				Object.defineProperty(result, key, { ...descriptor, value: child });
			} else {
				eligible = false;
				Object.defineProperty(result, key, descriptor);
			}
		}
		Object.freeze(result);
		if (eligible) immutable.add(result);
		return result;
	}
	try { return copy(value) as T; }
	catch { return value; } // Unsupported runtime data must still reach the fail-closed readers.
}
