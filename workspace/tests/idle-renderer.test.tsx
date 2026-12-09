/**
 * Low-resource idle mode, renderer half (components/idle-mode.ts): what a
 * quiescent desktop window actually stops — the events channel (and so its
 * server keepalives), the activity dock's 1 s ticker, CSS animations via
 * data-lh-idle — and that desktop input resumes it with a resync, plus the
 * throttled activity reporter shared by the desktop window and the phone UI.
 */
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { describe, it, type TestContext } from "node:test";
import { ACTIVITY_EVENTS, resetIdleStoreForTests, startActivityReporter, type DesktopIdleBridge } from "../components/idle-mode.ts";
import { ServerEventsProvider, useServerResync, type NotifySource } from "../components/server-events.tsx";
import { ActivitySection, type ActivityFeed } from "../components/activity-dock.tsx";

describe("activity reporter", () => {
	function target() {
		const listeners = new Map<string, Set<() => void>>();
		return {
			addEventListener(type: string, listener: () => void) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener); },
			removeEventListener(type: string, listener: () => void) { listeners.get(type)?.delete(listener); },
			fire(type: string) { for (const listener of listeners.get(type) ?? []) listener(); },
			count() { return [...listeners.values()].reduce((n, set) => n + set.size, 0); },
		};
	}

	it("counts pointer, key, wheel, touch and scroll input; throttles steady-state reports to one per 30 s", () => {
		assert.deepEqual([...ACTIVITY_EVENTS].sort(), ["keydown", "pointerdown", "scroll", "touchstart", "wheel"]);
		let now = 0; let reports = 0;
		const t = target();
		const detach = startActivityReporter({ target: t, report: () => reports++, now: () => now });
		t.fire("scroll");
		assert.equal(reports, 1, "the first input reports at once");
		for (let i = 0; i < 50; i++) { now += 500; t.fire(i % 2 ? "pointerdown" : "keydown"); }
		assert.equal(reports, 1, "25 s of input: still one report");
		now += 5_000; t.fire("wheel");
		assert.equal(reports, 2);
		detach();
		assert.equal(t.count(), 0);
	});

	it("reports every input while the window is quiescent, so waking is immediate", () => {
		let reports = 0; let quiescent = true;
		const t = target();
		startActivityReporter({ target: t, report: () => reports++, now: () => 0, urgent: () => quiescent });
		t.fire("pointerdown"); t.fire("keydown");
		assert.equal(reports, 2);
		quiescent = false;
		t.fire("keydown");
		assert.equal(reports, 2);
	});
});

function fakeBridge() {
	const listeners = new Set<(state: { quiescent: boolean }) => void>();
	let activity = 0;
	const bridge: DesktopIdleBridge = {
		state: async () => ({ quiescent: false }),
		onChange: cb => { listeners.add(cb); return () => listeners.delete(cb); },
		activity: () => { activity++; },
		settingsChanged: () => {},
	};
	return { bridge, set: (quiescent: boolean) => { for (const cb of listeners) cb({ quiescent }); }, activity: () => activity };
}

async function withDom(t: TestContext, run: (dom: ReturnType<typeof parseHTML>, root: ReturnType<typeof createRoot>, idle: ReturnType<typeof fakeBridge>) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const idle = fakeBridge();
	(dom.window as unknown as { lh: unknown }).lh = { idle: idle.bridge, expandWindow: () => {} };
	const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 200 }));
	const root = createRoot(dom.document.querySelector("#root")!);
	try { await run(dom, root, idle); }
	finally {
		await act(async () => root.unmount());
		resetIdleStoreForTests();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

describe("quiescent desktop window", () => {
	it("closes the events channel while idle and reopens it with a resync on wake", async (t) => {
		await withDom(t, async (dom, root, idle) => {
			const sources: Array<{ closed: boolean; open: () => void }> = [];
			const connect = (): NotifySource => {
				let onOpen = () => {};
				const source = { closed: false, open: () => onOpen() };
				sources.push(source);
				return { close: () => { source.closed = true; }, onOpen: cb => { onOpen = cb; }, onEvent: () => {} };
			};
			let resyncs = 0;
			function Consumer() { useServerResync(() => { resyncs++; }); return null; }
			await act(async () => { root.render(<ServerEventsProvider connect={connect}><Consumer /></ServerEventsProvider>); });
			assert.equal(sources.length, 1);
			assert.equal(dom.document.documentElement.hasAttribute("data-lh-idle"), false);

			await act(async () => idle.set(true));
			assert.equal(sources[0]!.closed, true, "idle closes the channel: no keepalives, no server fan-out");
			assert.equal(sources.length, 1, "and holds no replacement");
			assert.equal(dom.document.documentElement.hasAttribute("data-lh-idle"), true, "CSS animations pause");

			await act(async () => idle.set(false));
			assert.equal(sources.length, 2, "desktop input reopens the channel");
			assert.equal(dom.document.documentElement.hasAttribute("data-lh-idle"), false);
			await act(async () => sources[1]!.open());
			assert.equal(resyncs, 1, "the reopen resyncs every consumer, so nothing missed while idle is lost");
		});
	});

	it("stops the activity dock's 1 s ticker while idle (running work itself is untouched)", async (t) => {
		await withDom(t, async (_dom, root, idle) => {
			const live = new Set<unknown>();
			const realSet = globalThis.setInterval; const realClear = globalThis.clearInterval;
			t.mock.method(globalThis, "setInterval", ((fn: () => void, ms?: number) => { const id = realSet(fn, ms); if (ms === 1000) live.add(id); return id; }) as typeof setInterval);
			t.mock.method(globalThis, "clearInterval", ((id: ReturnType<typeof setInterval>) => { live.delete(id); realClear(id); }) as typeof clearInterval);
			const feed: ActivityFeed = { jobs: [{ id: "job-1", kind: "research", chatId: "c1", toolCallId: "t1", status: "running", activity: "web_search", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), title: "Lesson", contextLimit: null, costUsd: null } as unknown as ActivityFeed["jobs"][number]], pluginWorkers: [], extractions: [] };
			await act(async () => { root.render(<ActivitySection feed={feed} />); });
			assert.equal(live.size, 1, "awake: one 1 s ticker for the running job");
			await act(async () => idle.set(true));
			assert.equal(live.size, 0, "idle: no ticker");
			await act(async () => idle.set(false));
			assert.equal(live.size, 1, "wake: ticker back");
		});
	});
});
