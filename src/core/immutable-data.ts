import { Format } from "typebox/format";
import { Settings } from "typebox/system";

// Only copies created here carry this proof. An arbitrary plugin object, even
// a frozen one, is not evidence of ownership or stable reads (e.g. proxies).
const immutable = new WeakSet<object>();
// Dense owned immutable arrays whose only own keys are standard 0..length-1
// indices and length — safe to copy/concat by index without descriptor reflection.
const plainImmutableArrays = new WeakSet<object>();
const container = (value: object) => Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
const immutableValue = (value: unknown): boolean => value === null || (typeof value === "object" ? immutable.has(value) : typeof value !== "function");

// Identity indexes are safe only for snapshots proven immutable by this module.
export function isOwnedImmutableData(value: object): boolean {
	return immutable.has(value);
}

/** Assign a dense array slot without invoking inherited accessors or failing
 * on non-writable prototype indices when Array.prototype/Object.prototype is tampered. */
function setArrayElement<T>(target: T[], index: number, value: T): void {
	if (index in target) {
		Object.defineProperty(target, index, { value, writable: true, enumerable: true, configurable: true });
	} else {
		target[index] = value;
	}
}

/** Detach host history at ingress, preserving undefined, sparse/malformed data
 * and TypeBox metadata for the existing parsers to judge. Never invoke getters
 * or freeze a caller's objects. Already owned subtrees retain their identity. */
export function copyImmutableData<T>(value: T): T {
	const copies = new WeakMap<object, object>();
	function copy(item: unknown): unknown {
		if (item === null || typeof item !== "object" || immutable.has(item) || !container(item)) return item;
		const previous = copies.get(item);
		if (previous) return previous;
		const isArray = Array.isArray(item);
		const result = isArray ? [] : Object.create(Object.getPrototypeOf(item));
		copies.set(item, result);
		let eligible = true;
		let plainDense = isArray;
		let indexCount = 0;
		const descriptors = Object.getOwnPropertyDescriptors(item);
		for (const key of Reflect.ownKeys(descriptors)) {
			const descriptor = Reflect.get(descriptors, key) as PropertyDescriptor;
			if ("value" in descriptor) {
				const child = copy(descriptor.value);
				if (!immutableValue(child)) eligible = false;
				if (isArray) {
					if (key === "length" && descriptor.writable && !descriptor.enumerable && !descriptor.configurable) {
						if ((result as unknown[]).length !== (child as number)) (result as unknown[]).length = child as number;
						continue;
					}
					if (typeof key === "string" && descriptor.writable && descriptor.enumerable && descriptor.configurable) {
						const idx = Number(key);
						if (Number.isInteger(idx) && idx >= 0 && idx < 0xffffffff && String(idx) === key) {
							setArrayElement(result as unknown[], idx, child);
							indexCount++;
							continue;
						}
					}
					plainDense = false;
				}
				Object.defineProperty(result, key, { ...descriptor, value: child });
			} else {
				eligible = false;
				plainDense = false;
				Object.defineProperty(result, key, descriptor);
			}
		}
		Object.freeze(result);
		if (eligible) {
			immutable.add(result);
			if (plainDense && indexCount === (result as unknown[]).length) plainImmutableArrays.add(result);
		}
		return result;
	}
	try { return copy(value) as T; }
	catch { return value; } // Unsupported runtime data must still reach the fail-closed readers.
}

/** Combine already-owned plain immutable arrays into a new owned immutable array
 * without per-element property-descriptor reflection. Falls back to
 * copyImmutableData if either side is not proven a plain owned immutable array. */
export function concatImmutableArrays<T>(left: readonly T[], right: readonly T[]): T[] {
	if (!plainImmutableArrays.has(left) || !plainImmutableArrays.has(right)) {
		return copyImmutableData([...left, ...right]);
	}
	const leftLen = left.length;
	const rightLen = right.length;
	const result = new Array<T>(leftLen + rightLen);
	for (let i = 0; i < leftLen; i++) setArrayElement(result, i, left[i]!);
	for (let i = 0; i < rightLen; i++) setArrayElement(result, leftLen + i, right[i]!);
	Object.freeze(result);
	immutable.add(result);
	plainImmutableArrays.add(result);
	return result;
}

/** Append an item to an owned plain immutable array without descriptor reflection
 * across existing elements. Caller-owned items are detached via copyImmutableData. */
export function appendImmutableItem<T>(items: readonly T[], item: T): T[] {
	const owned = copyImmutableData(item);
	if (!plainImmutableArrays.has(items) || !immutableValue(owned)) {
		return copyImmutableData([...items, owned]);
	}
	const len = items.length;
	const result = new Array<T>(len + 1);
	for (let i = 0; i < len; i++) setArrayElement(result, i, items[i]!);
	setArrayElement(result, len, owned);
	Object.freeze(result);
	immutable.add(result);
	plainImmutableArrays.add(result);
	return result;
}

/** Replace one element of an owned plain immutable array without descriptor
 * reflection across unchanged elements. */
export function replaceImmutableItem<T>(items: readonly T[], index: number, item: T): T[] {
	const owned = copyImmutableData(item);
	if (!plainImmutableArrays.has(items) || !immutableValue(owned) || !Number.isInteger(index) || index < 0 || index >= items.length) {
		return copyImmutableData(items.with(index, owned));
	}
	const len = items.length;
	const result = new Array<T>(len);
	for (let i = 0; i < len; i++) setArrayElement(result, i, items[i]!);
	setArrayElement(result, index, owned);
	Object.freeze(result);
	immutable.add(result);
	plainImmutableArrays.add(result);
	return result;
}

// A compiled/parsed result must not outlive a change to TypeBox's validation
// policy or format functions. Keep one current environment, not a registry of
// epochs. Reading entries also notices changes made outside the host's API.
let formats = Format.Entries();
let settings = Object.entries(Settings.Get());
let epoch = {};
export function currentValidationEpoch(): object {
	const nextFormats = Format.Entries(), nextSettings = Object.entries(Settings.Get());
	if (formats.length !== nextFormats.length || formats.some(([key, value], i) => key !== nextFormats[i]![0] || value !== nextFormats[i]![1]) ||
		settings.length !== nextSettings.length || settings.some(([key, value], i) => key !== nextSettings[i]![0] || value !== nextSettings[i]![1])) {
		formats = nextFormats; settings = nextSettings; epoch = {};
	}
	return epoch;
}

/** Internal identity cache for reads of host-owned immutable data. One context
 * per weak key, with no strong history retention, global content keys or capacity
 * policy. Unowned inputs/contexts always take the original validation path. */
export class ImmutableReadCache<T> {
	private entries = new WeakMap<object, { context: unknown; epoch: object; value: T }>();
	read(input: unknown, context: unknown, compute: () => T): T {
		if (input === null || typeof input !== "object" || !immutable.has(input) || !immutableValue(context)) return compute();
		const currentEpoch = currentValidationEpoch(), previous = this.entries.get(input);
		if (previous && previous.context === context && previous.epoch === currentEpoch) return previous.value;
		const value = copyImmutableData(compute());
		this.entries.set(input, { context, epoch: currentEpoch, value });
		return value;
	}
	seed(input: object, context: unknown, value: T): void {
		if (immutable.has(input) && immutableValue(context)) this.entries.set(input, { context, epoch: currentValidationEpoch(), value: copyImmutableData(value) });
	}
}
