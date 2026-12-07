import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { StorageHealthBanner } from "../components/storage-health-banner.tsx";
import type { StorageHealthSnapshot } from "../src/core/storage-health.ts";

let root: Root | null = null;
let cleanupGlobals: (() => void) | null = null;

function setupDom(onFetch?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : String(input);
		if (onFetch) return await onFetch(url, init);
		return new Response(JSON.stringify({ incidents: [], lockHeld: false }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	};
	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		fetch: mockFetch,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	cleanupGlobals = () => {
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(dom.document.querySelector("#root")!);
	async function render(snapshot?: StorageHealthSnapshot | null) {
		await act(async () => {
			root!.render(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<StorageHealthBanner initialSnapshot={snapshot} />
				</ServerEventsProvider>,
			);
		});
	}
	return { dom, render };
}

afterEach(async () => {
	if (root) {
		await act(async () => { root!.unmount(); });
		root = null;
	}
	cleanupGlobals?.();
	cleanupGlobals = null;
});

test("StorageHealthBanner renders nothing when there are no incidents", async () => {
	const f = setupDom();
	await f.render({ incidents: [], lockHeld: false });
	assert.equal(f.dom.document.querySelector('[data-testid="storage-health-banner"]'), null);
});

test("StorageHealthBanner displays safe incident messages and dismisses via POST /api/storage/health", async () => {
	const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
	const f = setupDom(async (url, init) => {
		calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
		return new Response(JSON.stringify({ incidents: [], lockHeld: false }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	});
	await f.render({
		lockHeld: false,
		incidents: [
			{
				id: "sources:restored_from_backup:sources.json",
				store: "sources",
				fileName: "sources.json",
				kind: "restored_from_backup",
				quarantineFile: "sources.json.corrupt-2026-12-07",
				message: "sources.json was corrupt and restored from backup.",
				recordedAt: "2026-12-07T00:00:00.000Z",
			},
			{
				id: "graph-ledger:corrupt_lines:nodes.jsonl",
				store: "graph-ledger",
				fileName: "nodes.jsonl",
				kind: "corrupt_lines",
				corruptLineCount: 2,
				message: "nodes.jsonl skipped 2 corrupt lines.",
				recordedAt: "2026-12-07T00:00:00.000Z",
			},
		],
	});

	const banner = f.dom.document.querySelector('[data-testid="storage-health-banner"]');
	assert.ok(banner);
	assert.match(banner.textContent ?? "", /sources\.json was corrupt and restored from backup/);
	assert.match(banner.textContent ?? "", /nodes\.jsonl skipped 2 corrupt lines/);

	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="storage-health-dismiss"]')!.click();
	});

	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0], {
		url: "/api/storage/health",
		method: "POST",
		body: { op: "dismiss" },
	});
	assert.equal(f.dom.document.querySelector('[data-testid="storage-health-banner"]'), null);
});
