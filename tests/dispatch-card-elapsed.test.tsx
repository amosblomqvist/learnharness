import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { JobsContext } from "../components/jobs-context.ts";
import type { JobRecord } from "../src/core/contracts/jobs.ts";

(globalThis as { React?: typeof React }).React = React;

function setupDom() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const root = createRoot(dom.document.querySelector("#root")!);
	return {
		dom,
		root,
		cleanup: async () => {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function setupClock(t: { mock: { method: Function } }, startMs: number) {
	let now = startMs;
	let nextId = 1;
	const active = new Map<number, { fn: () => void; ms: number }>();

	t.mock.method(Date, "now", () => now);
	t.mock.method(globalThis, "setInterval", (fn: TimerHandler, ms?: number) => {
		const id = nextId++;
		active.set(id, { fn: fn as () => void, ms: ms ?? 0 });
		return id as unknown as ReturnType<typeof setInterval>;
	});
	t.mock.method(globalThis, "clearInterval", (id: ReturnType<typeof setInterval>) => {
		active.delete(id as unknown as number);
	});

	return {
		active,
		advanceSeconds: async (seconds: number) => {
			for (let i = 0; i < seconds; i++) {
				now += 1000;
				await act(async () => {
					for (const { fn } of [...active.values()]) fn();
				});
			}
		},
	};
}

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
	const iso = new Date(Date.now()).toISOString();
	return {
		id: "job-1",
		kind: "demo",
		chatId: "chat-1",
		toolCallId: "call-1",
		status: "running",
		activity: "building interactive demo",
		createdAt: iso,
		updatedAt: iso,
		...overrides,
	};
}

describe("DispatchCard elapsed timer", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	it("ticks elapsed seconds while running without JobsContext updates and clears interval on done", async (t) => {
		const startMs = Date.parse("2026-11-29T12:00:00.000Z");
		const clock = setupClock(t, startMs);
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		const runningJob = makeJob({ status: "running", createdAt: new Date(startMs).toISOString() });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[runningJob]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});

		const card = () => dom.document.querySelector('[data-testid="dispatch-card"]');
		assert.ok(card(), "dispatch-card should render while running");
		assert.match(card()!.textContent!, /· 0s/);
		assert.equal(clock.active.size, 1, "should register a 1s interval while running");
		assert.equal([...clock.active.values()][0]!.ms, 1000);

		// Advance 5 seconds without changing JobsContext
		await clock.advanceSeconds(5);
		assert.match(card()!.textContent!, /· 5s/, "elapsed timer must advance on its own without JobsContext updates");

		// Transition job to done -> card settles and interval must clear
		await act(async () => {
			root.render(
				<JobsContext.Provider value={[{ ...runningJob, status: "done" }]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(clock.active.size, 0, "interval must clear when job becomes done");
		assert.ok(dom.document.querySelector('[data-testid="dispatch-settled"]'));
	});

	it("starts ticking with the current elapsed time when a running job arrives", async (t) => {
		const startMs = Date.parse("2026-11-29T12:00:00.000Z");
		const clock = setupClock(t, startMs);
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});
		const card = () => dom.document.querySelector('[data-testid="dispatch-card"]');
		assert.match(dom.document.querySelector('[data-testid="dispatch-unavailable"]')!.textContent!, /Status unavailable/);
		assert.equal(card(), null);
		assert.equal(clock.active.size, 0);
		await clock.advanceSeconds(5);

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[makeJob({ createdAt: new Date(startMs).toISOString() })]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});
		assert.equal(dom.document.querySelector('[data-testid="dispatch-unavailable"]'), null);
		assert.match(card()!.textContent!, /· 5s/);
		assert.equal(clock.active.size, 1);
		await clock.advanceSeconds(2);
		assert.match(card()!.textContent!, /· 7s/);
	});

	it("does not display elapsed time or schedule a timer for an invalid creation date", async (t) => {
		const startMs = Date.parse("2026-11-29T12:00:00.000Z");
		const clock = setupClock(t, startMs);
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[makeJob({ createdAt: "invalid" })]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});
		const card = dom.document.querySelector('[data-testid="dispatch-card"]');
		assert.ok(card);
		assert.doesNotMatch(card.textContent!, /· \d+s\b/);
		const progress = card.querySelector('[data-testid="dispatch-activity-line"]');
		assert.equal(progress?.parentElement, card, "progress shares the worker's row");
		assert.equal(progress?.textContent, "· building interactive demo");
		assert.equal(clock.active.size, 0);
	});

	it("clears interval when job transitions to error", async (t) => {
		const startMs = Date.parse("2026-11-29T12:00:00.000Z");
		const clock = setupClock(t, startMs);
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		const runningJob = makeJob({ status: "running", createdAt: new Date(startMs).toISOString() });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[runningJob]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(clock.active.size, 1);

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "boom" }]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(clock.active.size, 0, "interval must clear when job becomes error");
		assert.match(dom.document.querySelector('[data-testid="dispatch-settled"]')!.textContent!, /failed/);
	});

	it("clears interval on unmount while running", async (t) => {
		const startMs = Date.parse("2026-11-29T12:00:00.000Z");
		const clock = setupClock(t, startMs);
		const { root, cleanup } = setupDom();
		cleanupDom = cleanup;

		const runningJob = makeJob({ status: "running", createdAt: new Date(startMs).toISOString() });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[runningJob]}>
					<DispatchCard toolCallId="call-1" kind="demo" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(clock.active.size, 1);

		await cleanup();
		cleanupDom = null;

		assert.equal(clock.active.size, 0, "interval must clear on unmount");
	});
});
