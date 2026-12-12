import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PluginIcon } from "../components/plugin-icon.tsx";

test("plugin icons render a decorative Puzzle in the same slot before resolving", () => {
	for (const name of [undefined, "puzzle", "unknown-next-pack-icon", "book-open"]) {
		const html = renderToStaticMarkup(<PluginIcon name={name} className="size-4 shrink-0" />);
		assert.match(html, /lucide-puzzle/);
		assert.match(html, /size-4 shrink-0/);
		assert.match(html, /aria-hidden="true"/);
		assert.match(html, /focusable="false"/);
	}
});

test("plugin icons load a packaged Lucide name and never show a previous name after a change", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const keys = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
	const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
	globals.window = dom.window;
	globals.document = dom.document;
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	const container = dom.document.querySelector("#root")!;
	const root = createRoot(container);
	const render = (name: string) => act(async () => { root.render(<PluginIcon name={name} />); });
	try {
		await render("axis-3d");
		for (let i = 0; i < 100 && !container.querySelector(".lucide-axis-3d"); i++) await act(() => pause(10));
		assert.ok(container.querySelector(".lucide-axis-3d"), "an ordinary packaged name resolves from the installed registry");
		await render("constructor");
		assert.ok(container.querySelector(".lucide-puzzle"));
		assert.equal(container.querySelector(".lucide-axis-3d"), null);
	} finally {
		await act(async () => { root.unmount(); });
		keys.forEach((key, index) => {
			const descriptor = previous[index];
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		});
	}
});
