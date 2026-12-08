import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Element, Root, Text } from "hast";
import {
	applyInlineDecoratorsToTree,
	INLINE_DECORATOR_CLASS,
	MAX_INLINE_DECORATIONS_PER_NODE,
	type InlineDecoratorEntry,
} from "../components/md-inline-decorators.ts";
import type { PluginInlineDecoratorScope } from "../src/core/plugins.ts";

function textNode(value: string): Text {
	return { type: "text", value };
}

function el(tagName: string, properties: Element["properties"], children: Array<Element | Text>): Element {
	return { type: "element", tagName, properties, children };
}

function root(...children: Array<Element | Text>): Root {
	return { type: "root", children };
}

function entry(
	id: string,
	match: InlineDecoratorEntry["decorator"]["match"],
	options: {
		pluginId?: string;
		scopes?: readonly PluginInlineDecoratorScope[];
		onError?: (error: unknown) => void;
	} = {},
): InlineDecoratorEntry {
	const pluginId = options.pluginId ?? "test-plugin";
	return {
		qualifiedId: `${pluginId}/${id}`,
		pluginId,
		scopes: options.scopes ?? ["teaching:settled", "practice:settled"],
		decorator: { id, match },
		reportError: options.onError ?? (() => {}),
	};
}

function findSpans(tree: Root): Element[] {
	const out: Element[] = [];
	const walk = (node: Root | Element) => {
		for (const child of node.children) {
			if (child.type !== "element") continue;
			if (child.tagName === "span" && child.properties?.dataPluginDecorator !== undefined) {
				out.push(child);
			}
			walk(child);
		}
	};
	walk(tree);
	return out;
}

function collectText(node: Root | Element | Text): string {
	if (node.type === "text") return node.value;
	return node.children.map((c) => (c.type === "text" || c.type === "element" ? collectText(c) : "")).join("");
}

describe("md-inline-decorators HAST transformer", () => {
	it("splits prose text nodes into plain selectable spans with strict attribute allowlist", () => {
		const tree = root(el("p", {}, [textNode("ATP powers active transport of ions.")]));
		const dec = entry("glossary", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0 ? [{ start: idx, end: idx + 3, key: "atp" }] : [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [dec]);

		const spans = findSpans(tree);
		assert.equal(spans.length, 1);
		const span = spans[0]!;
		assert.equal(span.tagName, "span");
		assert.deepEqual(Object.keys(span.properties ?? {}).sort(), [
			"className",
			"dataDecoratorKey",
			"dataDecoratorScope",
			"dataPluginDecorator",
			"tabIndex",
		]);
		assert.deepEqual(span.properties?.className, [INLINE_DECORATOR_CLASS]);
		assert.equal(span.properties?.dataPluginDecorator, "test-plugin/glossary");
		assert.equal(span.properties?.dataDecoratorKey, "atp");
		assert.equal(span.properties?.dataDecoratorScope, "teaching:settled");
		assert.equal(span.properties?.tabIndex, 0);
		assert.equal(span.properties?.role, undefined);
		assert.equal(collectText(span), "ATP");
		assert.equal(collectText(tree), "ATP powers active transport of ions.");
	});

	it("skips KaTeX, math, code, pre, links, buttons, kbd, svg, form controls, lh-nobreak, and already-decorated spans", () => {
		const tree = root(
			el("p", {}, [
				el("code", {}, [textNode("ATP")]),
				el("pre", {}, [el("code", {}, [textNode("ATP")])]),
				el("a", { href: "https://example.com" }, [textNode("ATP")]),
				el("button", {}, [textNode("ATP")]),
				el("kbd", {}, [textNode("ATP")]),
				el("math", {}, [textNode("ATP")]),
				el("svg", {}, [textNode("ATP")]),
				el("script", {}, [textNode("ATP")]),
				el("style", {}, [textNode("ATP")]),
				el("textarea", {}, [textNode("ATP")]),
				el("input", {}, [textNode("ATP")]),
				el("select", {}, [textNode("ATP")]),
				el("span", { className: ["lh-nobreak"] }, [textNode("ATP")]),
				el("span", { className: ["katex"] }, [textNode("ATP")]),
				el("span", { className: "katex-display extra" as unknown as string[] }, [textNode("ATP")]),
				el("span", { className: ["math-inline"] }, [textNode("ATP")]),
				el("span", { dataPluginDecorator: "other/dec" }, [textNode("ATP")]),
				el("span", { "data-plugin-decorator": "other/dec2" }, [textNode("ATP")]),
				el("strong", {}, [textNode("Real ATP prose")]),
			]),
		);

		const dec = entry("glossary", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0 ? [{ start: idx, end: idx + 3, key: "atp" }] : [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [dec]);

		const spans = findSpans(tree).filter((s) => s.properties?.dataPluginDecorator === "test-plugin/glossary");
		assert.equal(spans.length, 1);
		assert.equal(collectText(spans[0]!), "ATP");
	});

	it("resolves overlaps deterministically by start asc, length desc, then registration order", () => {
		const tree = root(el("p", {}, [textNode("ATP synthase complex")]));
		const decA = entry("a", () => [
			{ start: 0, end: 3, key: "short-first" },
			{ start: 13, end: 20, key: "complex-a" },
		]);
		const decB = entry("b", () => [
			{ start: 0, end: 12, key: "longer-wins" },
			{ start: 4, end: 12, key: "overlapped-tail" },
			{ start: 13, end: 20, key: "complex-b" },
		]);

		applyInlineDecoratorsToTree(tree, "teaching:settled", [decA, decB]);

		const spans = findSpans(tree);
		assert.deepEqual(
			spans.map((s) => ({
				dec: s.properties?.dataPluginDecorator,
				key: s.properties?.dataDecoratorKey,
				text: collectText(s),
			})),
			[
				{ dec: "test-plugin/b", key: "longer-wins", text: "ATP synthase" },
				{ dec: "test-plugin/a", key: "complex-a", text: "complex" },
			],
		);
		assert.equal(collectText(tree), "ATP synthase complex");
	});

	it("validates integer bounds, empty/oversized keys, UTF-16 surrogate pairs, and caps at 200 spans per text node", () => {
		const emojiText = "🧬 ATP α-helix";
		const tree = root(el("p", {}, [textNode(emojiText)]));
		const badDec = entry("bounds", () => [
			{ start: -1, end: 2, key: "neg" },
			{ start: 2, end: 2, key: "empty" },
			{ start: 5, end: 3, key: "reversed" },
			{ start: 0, end: 999, key: "oob" },
			{ start: 0.5, end: 2, key: "float" },
			{ start: Number.NaN, end: 2, key: "nan" },
			{ start: 0, end: 1, key: "split-high-surrogate" }, // splits 🧬 (2 UTF-16 code units)
			{ start: 1, end: 2, key: "split-low-surrogate" },
			{ start: 3, end: 6, key: "" }, // empty key
			{ start: 3, end: 6, key: "bad\0nul" },
			{ start: 3, end: 6, key: "x".repeat(257) }, // > 256
			{ start: 0, end: 2, key: "emoji-valid" },
			{ start: 3, end: 6, key: "atp" },
			{ start: 7, end: 14, key: "alpha-helix" },
		]);

		applyInlineDecoratorsToTree(tree, "teaching:settled", [badDec]);
		const spans = findSpans(tree);
		assert.deepEqual(
			spans.map((s) => [s.properties?.dataDecoratorKey, collectText(s)]),
			[
				["emoji-valid", "🧬"],
				["atp", "ATP"],
				["alpha-helix", "α-helix"],
			],
		);

		// Per-node cap test (250 candidates -> capped to 200)
		const repeated = "a ".repeat(250);
		const capTree = root(el("p", {}, [textNode(repeated)]));
		const capDec = entry("cap", () =>
			Array.from({ length: 250 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, key: `k${i}` })),
		);
		applyInlineDecoratorsToTree(capTree, "teaching:settled", [capDec]);
		assert.equal(MAX_INLINE_DECORATIONS_PER_NODE, 200);
		assert.equal(findSpans(capTree).length, 200);
		assert.equal(collectText(capTree), repeated);
	});

	it("isolates throwing matchers and never injects extra properties or raw HTML", () => {
		const errors: unknown[] = [];
		const tree = root(el("p", {}, [textNode("ATP <img src=x onerror=alert(1)>")]));
		const throwing = entry(
			"broken",
			() => {
				throw new Error("matcher boom");
			},
			{ onError: (e) => errors.push(e) },
		);
		const healthy = entry("healthy", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0
				? [{ start: idx, end: idx + 3, key: '"><script>alert(1)</script>', extra: "ignored" } as unknown as { start: number; end: number; key: string }]
				: [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [throwing, healthy]);

		assert.equal(errors.length, 1);
		assert.match(String(errors[0]), /matcher boom/);
		const spans = findSpans(tree);
		assert.equal(spans.length, 1);
		assert.equal((spans[0]!.properties as Record<string, unknown>).extra, undefined);
		assert.equal(spans[0]!.properties?.dataDecoratorKey, '"><script>alert(1)</script>');
		assert.equal(collectText(tree), "ATP <img src=x onerror=alert(1)>");
	});
});
