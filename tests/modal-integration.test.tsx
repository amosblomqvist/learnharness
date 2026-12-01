import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { HostDialog } from "../components/host-dialog.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { DeleteSourceDialog } from "../components/delete-source-dialog.tsx";
import { DeleteSessionDialog } from "../components/delete-session-dialog.tsx";
import { DeleteNodeDialog } from "../components/delete-node-dialog.tsx";
import { AbortTurnDialog } from "../components/abort-turn-dialog.tsx";
import { SetupDialog } from "../components/setup-dialog.tsx";
import { ChatGPTConnection, ChatGPTUIProvider } from "../components/settings/chatgpt-connection.tsx";
import { NativeSubscriptionConnection, NativeSubscriptionUIProvider, emptySubscriptionStatus } from "../components/settings/subscription-connections.tsx";
import type { ChatGPTStatus } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined, restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div><button id='launcher'>Launch</button></body></html>");
	const globals = { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);
	restore = () => {
		restoreModalDom();
		for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
	};
	root = createRoot(document.querySelector("#root")!);
	let controller!: InteractionLayersController;
	function Probe() { controller = useInteractionLayers(); return null; }
	return {
		dom,
		controller: () => controller,
		async render(children: React.ReactNode) { await act(async () => root!.render(<InteractionLayersProvider><Probe />{children}</InteractionLayersProvider>)); },
		async escape(target: EventTarget = document) {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(event, { key: "Escape" });
			await act(async () => { controller.captureKeyDown(event as unknown as KeyboardEvent); target.dispatchEvent(event); });
			return event;
		},
	};
}
const byTest = (id: string) => { const node = document.querySelector<HTMLElement>(`[data-testid='${id}']`); assert(node, `missing ${id}`); return node; };
async function click(node: HTMLElement) { await act(async () => node.click()); }
afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined; globalThis.fetch = originalFetch;
});

for (const kind of ["source", "session", "node"] as const) it(`${kind} deletion blocks and consumes Escape/return-to while accepted deletion is busy`, async () => {
	const f = fixture(), deletion = deferred<void>();
	let childClosed = 0, parentClosed = 0;
	globalThis.fetch = async () => { await deletion.promise; return Response.json({ ok: true, graphRevision: 1 }); };
	function Harness() {
		const [open, setOpen] = React.useState(true);
		const close = () => { childClosed++; setOpen(false); };
		return <HostDialog open layerId="parent" onClose={() => { parentClosed++; return "closed"; }}><h2>Parent</h2>
			{kind === "source" ? <DeleteSourceDialog open={open} sources={[]} folders={[]} onClose={close} onDelete={() => deletion.promise} />
				: kind === "session" ? <DeleteSessionDialog chat={open ? { id: "fixture", title: "Fixture session" } : null} onClose={close} onDeleted={close} />
					: <DeleteNodeDialog nodes={open ? [{ id: "fixture", name: "Fixture node" }] : null} onClose={close} onDeleted={close} />}
		</HostDialog>;
	}
	await f.render(<Harness />);
	const heading = byTest(`delete-${kind}-dialog`).querySelector("h2");
	assert.equal(document.activeElement, heading, "confirmations focus their heading, not an action or checkbox");
	await click(byTest(kind === "source" ? "source-delete-confirm" : kind === "session" ? "delete-confirm" : "node-delete-confirm"));
	const event = await f.escape();
	assert.equal(event.defaultPrevented, true); assert.equal(childClosed, 0); assert.equal(parentClosed, 0);
	assert.equal(f.controller().popTo("parent"), "blocked");
	assert.equal((byTest(kind === "source" ? "source-delete-cancel" : kind === "session" ? "delete-cancel" : "node-delete-cancel") as HTMLButtonElement).disabled, true);
	await act(async () => deletion.resolve());
	assert.equal(childClosed, 1); assert.equal(parentClosed, 0);
});

it("abort confirmation busy is informational and does not lock dismissal", async () => {
	const f = fixture(); let closed = 0;
	function Harness() {
		const [open, setOpen] = React.useState(true);
		return <AbortTurnDialog mode={open ? "question" : null} busy onClose={() => { closed++; setOpen(false); }} onConfirm={() => assert.fail("dismiss must not confirm")} />;
	}
	await f.render(<Harness />);
	assert.equal(document.activeElement, byTest("abort-turn-title"));
	assert.equal((byTest("abort-turn-cancel") as HTMLButtonElement).disabled, false);
	await f.escape(); assert.equal(closed, 1); assert.equal(document.querySelector('[role="dialog"]'), null);
});

it("setup remains dismissible while saving without cancelling its accepted settings write", async () => {
	const f = fixture(), write = deferred<Response>(); let closed = 0, completed = 0, writes = 0;
	const model = { provider: "fixture", id: "fixture-model", name: "Fixture", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	globalThis.fetch = async (input, init) => {
		if (init?.method === "PUT") { assert.equal(String(input), "/api/settings/models"); writes++; return write.promise; }
		return String(input) === "/api/keys" ? Response.json({ providers: [] }) : Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
	};
	function Harness() { const [open, setOpen] = React.useState(true); return <SetupDialog open={open} onClose={() => { closed++; setOpen(false); }} onDone={() => { completed++; }} />; }
	await f.render(<Harness />); await click(byTest("setup-save"));
	assert.equal(writes, 1); assert.equal((byTest("setup-save") as HTMLButtonElement).disabled, true);
	await f.escape(); assert.equal(closed, 1); assert.equal(document.querySelector("[data-testid='setup-dialog']"), null);
	await act(async () => write.resolve(Response.json({ ok: true })));
	assert.equal(completed, 1); assert.equal(writes, 1);
});

for (const provider of ["chatgpt", "native"] as const) it(`${provider} return-to stops at confirmation-back, pending cancellation, and busy refusal`, async () => {
	const f = fixture(), cancellation = deferred<void>();
	let cancelCalls = 0;
	const listeners = new Set<() => void>();
	let status: ChatGPTStatus = { available: true, pending: false, allowBackgroundUse: true, activeId: "fixture", accounts: [{ id: "fixture", email: "fixture@example.invalid", registration: "fixture", connected: true }], error: null };
	const native = { ...emptySubscriptionStatus("xai"), available: true, connected: true, connectionId: "fixture" };
	window.lh = { expandWindow() {}, chatgpt: {
		status: async () => status, onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
		cancel: async () => { cancelCalls++; await cancellation.promise; status = { ...status, pending: false }; return status; },
		login: async () => status, select: async () => status, disconnect: async () => status, consent: async () => status, logout: async () => status,
	}, subscriptions: {
		status: async () => [native], onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
		cancel: async () => { cancelCalls++; await cancellation.promise; native.pending = false; },
		login: async () => {}, consent: async () => {}, disconnect: async () => {}, retry: async () => {}, respond: async () => {}, open: async () => {},
	} };
	const button = (text: string) => { const node = [...document.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === text); assert(node, `missing ${text}`); return node; };
	await f.render(<HostDialog open layerId="settings" onClose={() => assert.fail("must not close target")}><h2>Settings</h2>
		{provider === "chatgpt" ? <ChatGPTUIProvider><ChatGPTConnection /></ChatGPTUIProvider> : <NativeSubscriptionUIProvider><NativeSubscriptionConnection providerId="xai" /></NativeSubscriptionUIProvider>}
	</HostDialog>);
	await click(button("Manage…")); await click(button("Disconnect"));
	let result: string | undefined;
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "handled-without-close"); assert.equal(cancelCalls, 0); assert.equal(f.controller().getSnapshot().length, 2);
	status = { ...status, pending: true }; native.pending = true;
	await act(async () => { for (const listener of listeners) listener(); });
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "pending"); assert.equal(cancelCalls, 1); assert.equal(f.controller().getSnapshot().length, 2);
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "blocked"); assert.equal(cancelCalls, 1);
	await act(async () => cancellation.resolve());
	assert.equal(f.controller().getSnapshot().length, 1);
	delete window.lh;
});
