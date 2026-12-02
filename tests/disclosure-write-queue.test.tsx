import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { DEFAULT_THEME, type AppearanceSettings } from "../src/core/index.ts";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

async function withDialog(
	respond: (body: AppearanceSettings, index: number) => Promise<Response>,
	run: (ctx: { writes: AppearanceSettings[]; toggle: (label: string) => HTMLButtonElement }) => Promise<void>,
) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const writes: AppearanceSettings[] = [];
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (init?.method === "PUT") {
				const next = JSON.parse(String(init.body)) as AppearanceSettings;
				writes.push(next);
				return respond(next, writes.length - 1);
			}
			if (url === "/api/settings") return Response.json({ settings: { version: 1, appearance: { proseFontSize: 20 } } });
			return Response.json({ themes: [DEFAULT_THEME] });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(
			<InteractionLayersProvider><AppearanceProvider initialAppearance={{ proseFontSize: 20 }} initialTheme={DEFAULT_THEME}>
				<SettingsDialogBody initialSection="appearance" onClose={() => {}} />
			</AppearanceProvider></InteractionLayersProvider>,
		));
		await run({ writes, toggle: (label) => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)! });
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
}

it("a Start expanded click waits for an unacknowledged appearance write instead of reverting it", async () => {
	let acknowledge!: () => void;
	await withDialog(async (body, index) => {
		if (index === 0) await new Promise<void>((resolve) => { acknowledge = resolve; });
		return Response.json({ settings: { version: 1, appearance: body } });
	}, async ({ writes, toggle }) => {
		await act(async () => toggle("Code ligatures").click());
		assert.equal(writes.length, 1);
		assert.equal(writes[0]!.codeLigatures, true);
		await act(async () => toggle("Why explanations").click());
		assert.equal(writes.length, 1, "the disclosure save is held until the font-style write is acknowledged");
		await act(async () => acknowledge());
		assert.equal(writes.length, 2);
		assert.deepEqual(writes[1], { proseFontSize: 20, codeLigatures: true, expandByDefault: { why: true } });
	});
});

it("a rejected Start expanded save does not stall later clicks", async () => {
	await withDialog(async (body, index) => {
		if (index === 0) return Response.json({ error: "nope" }, { status: 400 });
		return Response.json({ settings: { version: 1, appearance: body } });
	}, async ({ writes, toggle }) => {
		await act(async () => toggle("Why explanations").click());
		assert.equal(writes.length, 1);
		await act(async () => toggle("Agent thinking").click());
		assert.equal(writes.length, 2, "the queue keeps going after a rejected save");
		assert.deepEqual(writes[1], { proseFontSize: 20, expandByDefault: { agentThinking: true } });
	});
});

it("a queued disclosure save that throws does not kill the queue", async () => {
	await withDialog(async (body, index) => {
		if (index === 0) throw new Error("network down");
		return Response.json({ settings: { version: 1, appearance: body } });
	}, async ({ writes, toggle }) => {
		await act(async () => toggle("Why explanations").click());
		await act(async () => toggle("Agent thinking").click());
		assert.equal(writes.length, 2);
	});
});
