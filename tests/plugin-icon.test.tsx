import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { BookOpenIcon, LayersIcon, type LucideIcon } from "lucide-react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PluginIcon } from "../components/plugin-icon.tsx";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";

test("plugin icons render a decorative Puzzle in the same slot before resolving", () => {
	for (const name of [undefined, "puzzle", "unknown-next-pack-icon", "book-open"]) {
		const html = renderToStaticMarkup(<PluginIcon name={name} className="size-4 shrink-0" />);
		assert.match(html, /lucide-puzzle/);
		assert.match(html, /size-4 shrink-0/);
		assert.match(html, /aria-hidden="true"/);
		assert.match(html, /focusable="false"/);
	}
});

function mountIcon() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const keys = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
	const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
	globals.window = dom.window;
	globals.document = dom.document;
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	const container = dom.document.querySelector("#root")!;
	const root = createRoot(container);
	return {
		container,
		render: (name: string) => act(async () => { root.render(<PluginIcon name={name} />); }),
		async close() {
			try { await act(async () => { root.unmount(); }); }
			finally {
				keys.forEach((key, index) => {
					const descriptor = previous[index];
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else delete globals[key];
				});
			}
		},
	};
}

test("plugin icons load a packaged Lucide name and never show a previous name after a change", async () => {
	const { container, render, close } = mountIcon();
	try {
		await render("axis-3d");
		assert.ok(await waitForPluginIcon(() => container.querySelector(".lucide-axis-3d")), "an ordinary packaged name resolves from the installed registry");
		await render("constructor");
		assert.ok(container.querySelector(".lucide-puzzle"));
		assert.equal(container.querySelector(".lucide-axis-3d"), null);
	} finally { await close(); }
});

test("plugin icon loads ignore stale results, recover from rejection, and never invoke inherited loaders", { timeout: 5000 }, async () => {
	const pendingIcon = () => ({ requested: Promise.withResolvers<void>(), chunk: Promise.withResolvers<{ default: LucideIcon }>() });
	const first = pendingIcon(), second = pendingIcon(), broken = pendingIcon();
	const loader = ({ requested, chunk }: ReturnType<typeof pendingIcon>) => () => { requested.resolve(); return chunk.promise; };
	const inheritedChecked = Promise.withResolvers<void>();
	let inheritedCalls = 0;
	const registry = new Proxy(Object.assign(Object.create({ constructor: () => { inheritedCalls++; return Promise.resolve({ default: LayersIcon }); } }), {
		layers: loader(first), "book-open": loader(second), "broken-chunk": loader(broken),
	}), {
		getOwnPropertyDescriptor(target, key) {
			if (key === "constructor") inheritedChecked.resolve();
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
		get(target, key, receiver) {
			if (key === "constructor") inheritedChecked.resolve();
			return Reflect.get(target, key, receiver);
		},
	});
	// Stub only this module edge. Do not mutate Lucide's registry or global prototype.
	const fixtureKey = Symbol.for("learnharness.plugin-icon-test.registry");
	const previous = Object.getOwnPropertyDescriptor(globalThis, fixtureKey);
	Object.defineProperty(globalThis, fixtureKey, { value: registry, configurable: true });
	const moduleUrl = `data:text/javascript,${encodeURIComponent('export const dynamicIconImports = globalThis[Symbol.for("learnharness.plugin-icon-test.registry")];')}`;
	const hook = registerHooks({ resolve(specifier, context, next) {
		return specifier === "lucide-react/dynamic" ? { url: moduleUrl, shortCircuit: true } : next(specifier, context);
	} });
	try {
		const { container, render, close } = mountIcon();
		try {
			await render("layers");
			await first.requested.promise;
			assert.ok(container.querySelector(".lucide-puzzle"), "first chunk is still pending");
			await render("book-open");
			await second.requested.promise;
			await act(async () => { second.chunk.resolve({ default: BookOpenIcon }); });
			assert.ok(container.querySelector(".lucide-book-open"));
			await act(async () => { first.chunk.resolve({ default: LayersIcon }); });
			assert.ok(container.querySelector(".lucide-book-open"), "late first chunk cannot replace the rendered second icon");
			assert.equal(container.querySelector(".lucide-layers"), null);

			await render("broken-chunk");
			await broken.requested.promise;
			await act(async () => { broken.chunk.reject(new Error("Fixture chunk did not load")); });
			assert.ok(container.querySelector(".lucide-puzzle"), "a rejected chunk leaves the fallback in place");

			await render("constructor");
			await act(async () => { await inheritedChecked.promise; });
			assert.equal(inheritedCalls, 0);
			assert.ok(container.querySelector(".lucide-puzzle"));
		} finally { await close(); }
	} finally {
		hook.deregister();
		if (previous) Object.defineProperty(globalThis, fixtureKey, previous);
		else Reflect.deleteProperty(globalThis, fixtureKey);
	}
});
