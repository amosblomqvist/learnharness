import assert from "node:assert";
import strictAssert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";

const MAX_WALK = 200_000;
const MAX_RENDER = 2000;
const RENDER_DEPTH = 3;
const RENDER_ITEMS = 12;

const OPERATORS = [
	"equal",
	"notEqual",
	"strictEqual",
	"notStrictEqual",
	"deepEqual",
	"deepStrictEqual",
	"notDeepEqual",
	"notDeepStrictEqual",
	"partialDeepStrictEqual",
	"match",
	"doesNotMatch",
] as const;
const NEGATED: ReadonlySet<string> = new Set(["notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual", "doesNotMatch"]);
const STRICT_NAME: Readonly<Record<string, string>> = {
	equal: "strictEqual",
	notEqual: "notStrictEqual",
	deepEqual: "deepStrictEqual",
	notDeepEqual: "notDeepStrictEqual",
};

const SENTINEL = new Error("dom-safe-assert sentinel");

function isDomNode(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	return "nodeType" in value && "nodeName" in value && "ownerDocument" in value;
}

function isWindowLike(value: object): boolean {
	return "document" in value && "navigator" in value;
}

function involvesNode(roots: readonly unknown[]): boolean {
	try {
		const seen = new Set<unknown>();
		const stack: unknown[] = [...roots];
		let visits = 0;
		while (stack.length > 0) {
			const value = stack.pop();
			if (typeof value !== "object" || value === null || seen.has(value)) continue;
			seen.add(value);
			if (++visits > MAX_WALK) return true;
			if (isDomNode(value) || isWindowLike(value)) return true;
			if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) continue;
			if (value instanceof Map) {
				Map.prototype.forEach.call(value, (v: unknown, k: unknown) => {
					stack.push(k, v);
				});
			} else if (value instanceof Set) {
				Set.prototype.forEach.call(value, (v: unknown) => {
					stack.push(v);
				});
			}
			for (const key of Reflect.ownKeys(value)) {
				const desc = Reflect.getOwnPropertyDescriptor(value, key);
				if (desc && "value" in desc) stack.push(desc.value);
			}
		}
		return false;
	} catch {
		return true;
	}
}

function safeAttr(node: object, name: string): string | null {
	try {
		const getAttribute = (node as { getAttribute?: (n: string) => unknown }).getAttribute;
		const v = typeof getAttribute === "function" ? getAttribute.call(node, name) : null;
		return typeof v === "string" && v ? (v.length > 40 ? `${v.slice(0, 40)}...` : v) : null;
	} catch {
		return null;
	}
}

function describeNode(node: object): string {
	try {
		const n = node as { nodeType?: unknown; nodeName?: unknown; localName?: unknown };
		if (n.nodeType !== 1) return `${String(n.nodeName)} (nodeType ${String(n.nodeType)})`;
		let attrs = "";
		for (const name of ["id", "data-testid"]) {
			const v = safeAttr(node, name);
			if (v) attrs += ` ${name}="${v}"`;
		}
		return `<${String(n.localName ?? n.nodeName).toLowerCase()}${attrs}> (Element)`;
	} catch {
		return "[DOM node]";
	}
}

function render(value: unknown): string {
	const seen = new Set<unknown>();
	const go = (v: unknown, depth: number): string => {
		try {
			if (v === null || v === undefined || typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
			if (typeof v === "string") return JSON.stringify(v.length > 80 ? `${v.slice(0, 80)}...` : v);
			if (typeof v === "symbol") return v.toString();
			if (typeof v === "function") return "[Function]";
			if (typeof v !== "object") return String(v);
			if (isDomNode(v)) return describeNode(v);
			if (isWindowLike(v)) return "[Window-like]";
			if (seen.has(v)) return "[Circular]";
			if (depth >= RENDER_DEPTH) return Array.isArray(v) ? "[Array]" : "[Object]";
			seen.add(v);
			let out: string;
			if (Array.isArray(v)) {
				const items: string[] = [];
				for (let i = 0; i < Math.min(v.length, RENDER_ITEMS); i++) {
					const d = Reflect.getOwnPropertyDescriptor(v, i);
					items.push(d && "value" in d ? go(d.value, depth + 1) : "<hole>");
				}
				out = `[${items.join(", ")}${v.length > RENDER_ITEMS ? `, ... ${v.length} items` : ""}]`;
			} else if (v instanceof Map) {
				out = `Map(${v.size})`;
			} else if (v instanceof Set) {
				out = `Set(${v.size})`;
			} else if (v instanceof Date) {
				out = `Date(${Number.isNaN(v.getTime()) ? "Invalid" : v.toISOString()})`;
			} else if (v instanceof RegExp) {
				out = String(v);
			} else {
				const keys = Reflect.ownKeys(v);
				const parts: string[] = [];
				for (const key of keys.slice(0, RENDER_ITEMS)) {
					const d = Reflect.getOwnPropertyDescriptor(v, key);
					const name = typeof key === "symbol" ? `[${key.toString()}]` : key;
					parts.push(`${name}: ${d && "value" in d ? go(d.value, depth + 1) : "[Getter]"}`);
				}
				const proto = Object.getPrototypeOf(v) as { constructor?: { name?: unknown } } | null;
				const ctor = proto === Object.prototype || proto === null ? "" : `${String(proto.constructor?.name ?? "Object")} `;
				out = `${ctor}{${parts.join(", ")}${keys.length > RENDER_ITEMS ? ", ..." : ""}}`;
			}
			seen.delete(v);
			return out;
		} catch {
			return "[Unrenderable]";
		}
	};
	const text = go(value, 0);
	return text.length > MAX_RENDER ? `${text.slice(0, MAX_RENDER)}...` : text;
}

type Fn = (...args: unknown[]) => unknown;

function patch(target: Record<string, unknown>, strict: boolean): void {
	for (const op of OPERATORS) {
		const original = target[op];
		if (typeof original !== "function") continue;
		const operator = strict ? (STRICT_NAME[op] ?? op) : op;
		const wrapped = function (this: unknown, ...args: unknown[]) {
			const [actual, expected, message] = args;
			if (message instanceof Error || !involvesNode([actual, expected])) return (original as Fn).apply(this, args);
			try {
				return (original as Fn).call(this, actual, expected, SENTINEL);
			} catch (error) {
				if (error !== SENTINEL) throw error;
			}
			const negated = NEGATED.has(op);
			const error = new assert.AssertionError({
				message: typeof message === "string" ? message : `${render(actual)} ${negated ? "unexpectedly satisfied" : "failed"} ${op} against ${render(expected)}`,
			});
			error.operator = operator;
			error.actual = render(actual);
			error.expected = render(expected);
			throw error;
		};
		Object.defineProperty(wrapped, "name", { value: op });
		target[op] = wrapped;
	}
}

const strictTargets = new Set<unknown>([strictAssert, (assert as unknown as { strict: unknown }).strict, (strictAssert as unknown as { strict: unknown }).strict]);
const targets = new Set<unknown>([assert, ...strictTargets]);
for (const t of targets) patch(t as Record<string, unknown>, strictTargets.has(t));
syncBuiltinESMExports();
