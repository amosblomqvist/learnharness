import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { StudyReminderWatcher, StudyRoutineCard } from "../components/study-routine-card.tsx";
import type { StudyRoutineSummary } from "../src/core/study-schedule.ts";

let root: Root | null = null;
let cleanupGlobals: (() => void) | null = null;

function createSummary(overrides?: {
	config?: Partial<StudyRoutineSummary["config"]>;
	status?: Partial<StudyRoutineSummary["status"]>;
	suggestions?: Partial<StudyRoutineSummary["suggestions"]>;
}): StudyRoutineSummary {
	return {
		config: {
			version: 1,
			enabled: true,
			days: [1, 3, 5],
			time: "19:00",
			durationMinutes: 25,
			mix: { teaching: true, practice: true, flashcards: true },
			osNotifications: false,
			completedDates: ["2026-12-06"],
			...overrides?.config,
		},
		status: {
			todayKey: "2026-12-07",
			scheduledToday: true,
			completedToday: false,
			nextSessionDate: "2026-12-07",
			nextSessionDay: 1,
			completedThisWeek: 1,
			targetThisWeek: 3,
			streak: 2,
			...overrides?.status,
		},
		suggestions: {
			recentTeaching: { id: "chat-1", title: "Linear Algebra", updatedAt: "2026-12-07T01:00:00.000Z" },
			graphNodeCount: 5,
			flashcardsDue: 4,
			...overrides?.suggestions,
		},
	};
}

function setupDom(options?: { onFetch?: (url: string, init?: RequestInit) => Promise<Response> | Response }) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div><button id='launcher'>launch</button></body></html>");
	let active: Element = dom.document.querySelector("#launcher")!;
	Object.defineProperty(dom.document, "activeElement", { get: () => active, configurable: true });
	const prototype = dom.window.HTMLElement.prototype;
	const originalFocus = prototype.focus;
	const originalSetAttribute = prototype.setAttribute;
	const legacyDescriptors = new Map(["attachEvent", "detachEvent"].map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)]));
	Object.assign(prototype, { attachEvent() {}, detachEvent() {} });
	prototype.setAttribute = function (name: string, value: string) { originalSetAttribute.call(this, name.toLowerCase(), value); };
	let focusCalls = 0;
	prototype.focus = function () {
		if (this.closest("[inert]") || this.hasAttribute("disabled")) return;
		if (++focusCalls > 100) throw new Error("fixture focus recursion");
		active = this;
		this.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
	};
	const style = (element: HTMLElement) => ({
		display: element.style.display || "block",
		visibility: element.style.visibility || "visible",
		position: element.style.position || "static",
		overflow: element.style.overflow || "visible",
		paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
	});
	const pushed: string[] = [];
	const router = {
		bfcacheId: "study-routine-fixture",
		back() {},
		forward() {},
		refresh() {},
		push(href: string) { pushed.push(href); },
		replace(href: string) { pushed.push(href); },
		prefetch() {},
	};
	const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : String(input);
		if (options?.onFetch) return await options.onFetch(url, init);
		return new Response(JSON.stringify(createSummary()), { status: 200, headers: { "Content-Type": "application/json" } });
	};
	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		HTMLInputElement: dom.window.HTMLInputElement,
		MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
		getComputedStyle: style,
		fetch: mockFetch,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { getComputedStyle: style, innerWidth: 1200 });
	cleanupGlobals = () => {
		prototype.focus = originalFocus;
		prototype.setAttribute = originalSetAttribute;
		for (const [key, descriptor] of legacyDescriptors) {
			if (descriptor) Object.defineProperty(prototype, key, descriptor);
			else Reflect.deleteProperty(prototype, key);
		}
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(dom.document.querySelector("#root")!);
	let controller!: InteractionLayersController;
	function Probe() { controller = useInteractionLayers(); return null; }
	async function render(children: React.ReactNode) {
		await act(async () => {
			root!.render(
				<AppRouterContext.Provider value={router}>
					<InteractionLayersProvider><Probe />{children}</InteractionLayersProvider>
				</AppRouterContext.Provider>,
			);
		});
	}
	return { dom, pushed, render, controller: () => controller, pressEscape: () => {
		const target = (dom.document.activeElement as HTMLElement | null) ?? dom.document.body;
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "Escape" });
		controller.captureKeyDown(event as unknown as KeyboardEvent);
		target.dispatchEvent(event);
	} };
}

afterEach(async () => {
	if (root) {
		await act(async () => { root!.unmount(); });
		root = null;
	}
	cleanupGlobals?.();
	cleanupGlobals = null;
});

test("disabled StudyRoutineCard renders Set up CTA", async () => {
	const f = setupDom();
	await f.render(<StudyRoutineCard initialSummary={createSummary({
		config: { enabled: false, completedDates: [] },
		status: { scheduledToday: false, completedToday: false, completedThisWeek: 0, targetThisWeek: 3, streak: 0 },
	})} />);
	const configureBtn = f.dom.document.querySelector('[data-testid="study-routine-configure"]');
	assert.ok(configureBtn, "configure button renders");
	assert.match(configureBtn.textContent ?? "", /Set up/i);
	assert.equal(f.dom.document.querySelector('[data-testid="study-action-teaching"]'), null);
});

test("enabled StudyRoutineCard displays progress, navigates mixed actions, and marks today done", async () => {
	const requests: Array<{ url: string; method?: string; body?: unknown }> = [];
	const updated = createSummary({
		config: { completedDates: ["2026-12-06", "2026-12-07"] },
		status: { completedToday: true, completedThisWeek: 2, targetThisWeek: 3, streak: 3 },
	});
	const f = setupDom({
		onFetch: async (url, init) => {
			requests.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
			return new Response(JSON.stringify(updated), { status: 200, headers: { "Content-Type": "application/json" } });
		},
	});
	await f.render(<StudyRoutineCard initialSummary={createSummary()} />);

	const text = f.dom.document.body.textContent ?? "";
	assert.match(text, /1\/3 wk/);
	assert.match(text, /2d streak/);

	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-action-teaching"]')!.click();
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-action-practice"]')!.click();
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-action-flashcards"]')!.click();
	});
	assert.deepEqual(f.pushed, ["/chat/chat-1", "/chat/new?mode=practice", "/plugins/flashcards/library"]);

	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-routine-toggle-done"]')!.click();
	});
	assert.equal(requests.some(r => r.url === "/api/schedule" && r.method === "POST"), true);
	const postReq = requests.find(r => r.url === "/api/schedule" && r.method === "POST")!;
	assert.deepEqual(postReq.body, { op: "complete", completed: true });
	assert.match(f.dom.document.body.textContent ?? "", /2\/3 wk/);
	assert.match(f.dom.document.body.textContent ?? "", /3d streak/);
});

test("StudyRoutineDialog opens from card, shows all configuration fields and .ics export, and closes on Escape", async () => {
	const savedSummary = createSummary({
		config: { days: [1, 2, 3, 5], durationMinutes: 45, osNotifications: true },
		status: { targetThisWeek: 4 },
	});
	const putBodies: unknown[] = [];
	const f = setupDom({
		onFetch: async (url, init) => {
			if (url === "/api/schedule" && init?.method === "PUT") {
				putBodies.push(JSON.parse(String(init.body)));
				return new Response(JSON.stringify(savedSummary), { status: 200, headers: { "Content-Type": "application/json" } });
			}
			return new Response(JSON.stringify(createSummary()), { status: 200, headers: { "Content-Type": "application/json" } });
		},
	});
	await f.render(<StudyRoutineCard initialSummary={createSummary()} />);

	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-routine-configure"]')!.click();
	});

	for (let d = 0; d < 7; d++) {
		assert.ok(f.dom.document.querySelector(`[data-testid="schedule-day-${d}"]`), `day ${d} toggle exists`);
	}
	assert.ok(f.dom.document.querySelector('[data-testid="schedule-time"]'));
	for (const mins of [15, 25, 45, 60]) {
		assert.ok(f.dom.document.querySelector(`[data-testid="schedule-duration-${mins}"]`), `duration ${mins} exists`);
	}
	assert.ok(f.dom.document.querySelector('[data-testid="schedule-mix-teaching"]'));
	assert.ok(f.dom.document.querySelector('[data-testid="schedule-mix-practice"]'));
	assert.ok(f.dom.document.querySelector('[data-testid="schedule-mix-flashcards"]'));
	assert.ok(f.dom.document.querySelector('[data-testid="schedule-notifications-toggle"]'));
	const icsLink = f.dom.document.querySelector<HTMLAnchorElement>('[data-testid="study-routine-export-ics"]');
	assert.ok(icsLink);
	assert.equal(icsLink.getAttribute("href"), "/api/schedule/ics");

	// Escape closes dialog cleanly via HostDialog / InteractionLayersProvider
	await act(async () => { f.pressEscape(); });
	assert.equal(f.dom.document.querySelector('[data-testid="schedule-time"]'), null);

	// Re-open, toggle Tuesday + 45m preset + save across React commit boundaries
	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="study-routine-configure"]')!.click();
	});
	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="schedule-day-2"]')!.click();
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="schedule-duration-45"]')!.click();
	});
	assert.equal(
		f.dom.document.querySelector('[data-testid="schedule-day-2"]')?.getAttribute("aria-pressed"),
		"true",
	);
	assert.equal(
		f.dom.document.querySelector('[data-testid="schedule-duration-45"]')?.getAttribute("aria-pressed"),
		"true",
	);
	await act(async () => {
		f.dom.document.querySelector<HTMLButtonElement>('[data-testid="schedule-save"]')!.click();
	});
	assert.equal(putBodies.length, 1);
	assert.deepEqual((putBodies[0] as { days: number[]; durationMinutes: number }).days, [1, 2, 3, 5]);
	assert.equal((putBodies[0] as { durationMinutes: number }).durationMinutes, 45);
	assert.equal(f.dom.document.querySelector('[data-testid="schedule-time"]'), null);
	assert.match(f.dom.document.body.textContent ?? "", /1\/4 wk/);
});

test("StudyReminderWatcher fires Notification once per scheduled day and posts notified op", async () => {
	const notifications: Array<{ title: string; body?: string }> = [];
	const postBodies: Array<{ url: string; method?: string; body?: unknown }> = [];
	const fixedNow = new Date(2026, 11, 7, 19, 15, 0); // Monday 19:15 local
	const initialConfig = createSummary({
		config: {
			enabled: true,
			days: [1],
			time: "19:00",
			durationMinutes: 30,
			osNotifications: true,
			completedDates: [],
		},
	}).config;
	const updatedSummary = createSummary({
		config: { ...initialConfig, lastNotifiedDate: "2026-12-07" },
	});

	class MockNotification {
		static permission: NotificationPermission = "granted";
		static async requestPermission(): Promise<NotificationPermission> { return "granted"; }
		constructor(title: string, opts?: NotificationOptions) {
			notifications.push({ title, body: opts?.body });
		}
	}

	const f = setupDom({
		onFetch: async (url, init) => {
			postBodies.push({
				url,
				method: init?.method,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			return new Response(JSON.stringify(updatedSummary), { status: 200, headers: { "Content-Type": "application/json" } });
		},
	});
	const prevNotification = (globalThis as Record<string, unknown>).Notification;
	(globalThis as Record<string, unknown>).Notification = MockNotification;
	(f.dom.window as unknown as Record<string, unknown>).Notification = MockNotification;
	try {
		await f.render(<StudyReminderWatcher initialConfig={initialConfig} now={() => fixedNow} />);
		assert.equal(notifications.length, 1);
		assert.match(notifications[0]!.body ?? "", /30-minute/);
		assert.equal(postBodies.length, 1);
		assert.equal(postBodies[0]!.url, "/api/schedule");
		assert.equal(postBodies[0]!.method, "POST");
		assert.deepEqual(postBodies[0]!.body, { op: "notified", date: "2026-12-07" });
	} finally {
		if (prevNotification === undefined) Reflect.deleteProperty(globalThis, "Notification");
		else (globalThis as Record<string, unknown>).Notification = prevNotification;
	}
});
