import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { compile } from "tailwindcss";
import { Shimmer } from "../components/ai-elements/shimmer.tsx";
import { CommitInput, ThinSelect } from "../components/settings/controls.tsx";

const require = createRequire(import.meta.url);
const stylesheet = fileURLToPath(new URL("../app/globals.css", import.meta.url));
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function extractBraceBlocks(css: string, header: string): string[] {
	const blocks: string[] = [];
	let searchFrom = 0;
	while (searchFrom < css.length) {
		const idx = css.indexOf(header, searchFrom);
		if (idx === -1) break;
		const openBrace = css.indexOf("{", idx + header.length);
		if (openBrace === -1) break;
		// Ensure we matched an exact selector/at-rule header followed only by whitespace.
		if (css.slice(idx + header.length, openBrace).trim() !== "") {
			searchFrom = idx + header.length;
			continue;
		}
		let depth = 1;
		let pos = openBrace + 1;
		while (pos < css.length && depth > 0) {
			if (css[pos] === "{") depth++;
			else if (css[pos] === "}") depth--;
			pos++;
		}
		blocks.push(css.slice(openBrace + 1, pos - 1));
		searchFrom = pos;
	}
	return blocks;
}

describe("keyboard :focus-visible outline and Settings controls", () => {
	let rawCss = "";
	let compiledCss = "";

	before(async () => {
		rawCss = await fs.readFile(stylesheet, "utf8");
		const compiler = await compile(rawCss, {
			base: path.dirname(stylesheet),
			loadStylesheet: async (id, base) => {
				const resolved = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id, { paths: [base] });
				return { path: resolved, base: path.dirname(resolved), content: await fs.readFile(resolved, "utf8") };
			},
		});
		compiledCss = compiler.build([
			"outline-none",
			"focus-visible:outline-2",
			"focus-visible:outline-ring",
			"focus-visible:ring-2",
			"focus-visible:ring-ring/50",
			"focus-visible:border-ring",
		]);
	});

	it("declares @layer utilities after @layer base and removes the unlayered no-ring reset", () => {
		assert.match(compiledCss, /@layer theme,\s*base,\s*components,\s*utilities;/);
		assert.doesNotMatch(rawCss, /\*:focus\s*,\s*\*:focus-visible\s*\{/);
		assert.doesNotMatch(compiledCss, /\*:focus\s*,\s*\*:focus-visible\s*\{/);
	});

	it("places pointer-focus suppression and :focus-visible ring inside @layer base", () => {
		const baseCss = extractBraceBlocks(compiledCss, "@layer base").join("\n");
		assert.match(baseCss, /\*:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none;\s*\}/);
		assert.match(
			baseCss,
			/\*:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ring\);[^}]*outline-offset:\s*2px;/,
		);
	});

	it("keeps outline-none and focus-visible:outline-* utilities in @layer utilities above @layer base", () => {
		const utilitiesCss = extractBraceBlocks(compiledCss, "@layer utilities").join("\n");
		assert.match(utilitiesCss, /\.outline-none\s*\{[^}]*outline-style:\s*none;/);
		assert.match(utilitiesCss, /\.focus-visible\\:outline-2:focus-visible\s*\{[^}]*outline-width:\s*2px;/);
		assert.match(utilitiesCss, /\.focus-visible\\:outline-ring:focus-visible\s*\{[^}]*outline-color:\s*var\(--ring\);/);
	});

	it("keeps menu item :focus-visible on accent-fill without a duplicate outline", () => {
		const menuBlocks = extractBraceBlocks(
			compiledCss,
			':is([data-lh-menu-options] button, [role="menu"] [role="menuitem"]):not(:disabled):not([aria-disabled="true"]):focus-visible',
		);
		assert.equal(menuBlocks.length, 1);
		assert.match(menuBlocks[0]!, /background-color:\s*var\(--accent\);/);
		assert.match(menuBlocks[0]!, /outline:\s*none;/);
	});

	it("adds focus-visible ring and border classes to ThinSelect and CommitInput", () => {
		const selectHtml = renderToStaticMarkup(
			<ThinSelect value="a" options={[{ value: "a", label: "A" }]} onChange={() => {}} ariaLabel="Theme" />,
		);
		assert.match(selectHtml, /focus-visible:border-ring/);
		assert.match(selectHtml, /focus-visible:ring-2/);
		assert.match(selectHtml, /focus-visible:ring-ring\/50/);

		const inputHtml = renderToStaticMarkup(
			<CommitInput value="12" onCommit={() => true} ariaLabel="Font size" />,
		);
		assert.match(inputHtml, /focus-visible:border-ring/);
		assert.match(inputHtml, /focus-visible:ring-2/);
		assert.match(inputHtml, /focus-visible:ring-ring\/50/);
	});
});

let root: Root | undefined;
let cleanupDom: (() => void) | undefined;

function mountShimmer(element: React.ReactElement, initialReducedMotion: boolean) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	let matches = initialReducedMotion;
	const listeners = new Set<(event: MediaQueryListEvent) => void>();
	const pendingRafs = new Set<ReturnType<typeof setTimeout>>();

	const matchMediaStub = ((query: string) => ({
		get matches() {
			return query === REDUCED_MOTION_QUERY ? matches : false;
		},
		media: query,
		onchange: null,
		addEventListener(type: string, listener: (event: MediaQueryListEvent) => void) {
			if (type === "change" && query === REDUCED_MOTION_QUERY) listeners.add(listener);
		},
		removeEventListener(type: string, listener: (event: MediaQueryListEvent) => void) {
			if (type === "change" && query === REDUCED_MOTION_QUERY) listeners.delete(listener);
		},
		addListener() {},
		removeListener() {},
		dispatchEvent: () => false,
	})) as unknown as typeof window.matchMedia;

	dom.window.matchMedia = matchMediaStub;

	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		SVGElement: dom.window.SVGElement,
		Node: dom.window.Node,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		getComputedStyle: dom.window.getComputedStyle?.bind(dom.window),
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			const timer = setTimeout(() => {
				pendingRafs.delete(timer);
				cb(Date.now());
			}, 16);
			pendingRafs.add(timer);
			return timer as unknown as number;
		},
		cancelAnimationFrame: (id: number) => {
			const timer = id as unknown as ReturnType<typeof setTimeout>;
			pendingRafs.delete(timer);
			clearTimeout(timer);
		},
		IS_REACT_ACT_ENVIRONMENT: true,
	};

	const saved = new Map(
		Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	cleanupDom = () => {
		for (const timer of pendingRafs) clearTimeout(timer);
		pendingRafs.clear();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const container = dom.document.getElementById("root")!;
	root = createRoot(container);
	act(() => {
		root!.render(element);
	});

	const setReducedMotion = (next: boolean) => {
		matches = next;
		const event = { matches: next, media: REDUCED_MOTION_QUERY } as MediaQueryListEvent;
		act(() => {
			for (const listener of [...listeners]) listener(event);
		});
	};

	return { container, setReducedMotion };
}

afterEach(() => {
	if (root) {
		act(() => {
			root!.unmount();
		});
		root = undefined;
	}
	cleanupDom?.();
	cleanupDom = undefined;
});

describe("Shimmer reduced-motion support", () => {
	it("SSRs safely without window and preserves text", () => {
		assert.equal(typeof globalThis.window, "undefined");
		const html = renderToStaticMarkup(<Shimmer>Thinking…</Shimmer>);
		assert.match(html, /^<p[^>]*>Thinking…<\/p>$/);
		assert.match(html, /bg-clip-text/);
	});

	it("renders static muted text without gradient styles when prefers-reduced-motion: reduce matches", () => {
		const { container } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			true,
		);
		const el = container.firstElementChild!;
		assert.equal(el.tagName, "SPAN");
		assert.equal(el.textContent, "Thinking…");
		const className = el.getAttribute("class") ?? "";
		assert.match(className, /\btext-muted-foreground\b/);
		assert.match(className, /\btext-xs\b/);
		assert.doesNotMatch(className, /\bbg-clip-text\b/);
		assert.doesNotMatch(className, /\btext-transparent\b/);
		const styleAttr = el.getAttribute("style") ?? "";
		assert.doesNotMatch(styleAttr, /--spread/);
		assert.doesNotMatch(styleAttr, /background-image/i);
	});

	it("renders animated shimmer styles when prefers-reduced-motion does not match", () => {
		const { container } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			false,
		);
		const el = container.firstElementChild!;
		assert.equal(el.tagName, "SPAN");
		assert.equal(el.textContent, "Thinking…");
		const className = el.getAttribute("class") ?? "";
		assert.match(className, /\bbg-clip-text\b/);
		assert.match(className, /\btext-transparent\b/);
		const styleAttr = el.getAttribute("style") ?? "";
		assert.match(styleAttr, /--spread:\s*18px/);
	});

	it("reacts to live OS prefers-reduced-motion changes without hook-order errors", () => {
		const { container, setReducedMotion } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			false,
		);

		assert.match(container.firstElementChild!.getAttribute("class") ?? "", /\bbg-clip-text\b/);

		setReducedMotion(true);
		const reducedEl = container.firstElementChild!;
		assert.match(reducedEl.getAttribute("class") ?? "", /\btext-muted-foreground\b/);
		assert.doesNotMatch(reducedEl.getAttribute("class") ?? "", /\bbg-clip-text\b/);
		assert.doesNotMatch(reducedEl.getAttribute("style") ?? "", /--spread/);

		setReducedMotion(false);
		const animatedEl = container.firstElementChild!;
		assert.match(animatedEl.getAttribute("class") ?? "", /\bbg-clip-text\b/);
		assert.match(animatedEl.getAttribute("class") ?? "", /\btext-transparent\b/);
	});
});
