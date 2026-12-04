/**
 * THE INTAKE LOCK SCREEN (components/intake-lock.tsx), mounted in linkedom
 * with a stubbed fetch and router: the card's copy and actions (Start vs
 * Continue), that nothing dismisses it, that the page beside it goes inert
 * and comes back, that it waits while no provider is connected, and that
 * the hook follows the server's state live.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import type { IntakeLockState } from "../src/core/index.ts";

const LOCKED: IntakeLockState = { locked: true, resumeChatId: null };

const catalog = (keyPresent: boolean) => ({
	providers: [{ id: "a", label: "A", keyPresent }],
	models: [],
	slots: {},
});

async function fixture(
	options: { keyPresent?: boolean; lockResponses?: IntakeLockState[] },
	run: (f: {
		render: (node: React.ReactNode) => Promise<void>;
		$: (testid: string) => HTMLElement | null;
		click: (testid: string) => Promise<void>;
		settle: () => Promise<void>;
		pushed: string[];
		lockReads: () => number;
		dom: ReturnType<typeof parseHTML>;
		unmount: () => Promise<void>;
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const pushed: string[] = [];
	const lockResponses = [...(options.lockResponses ?? [])];
	let reads = 0;
	const globals = {
		window: dom.window, self: dom.window, document: dom.document,
		HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		CustomEvent: dom.window.CustomEvent, MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: (async (url: unknown) => {
			const u = String(url);
			if (u === "/api/models") return Response.json(catalog(options.keyPresent ?? true));
			if (u === "/api/memory/intake-lock") {
				reads++;
				return Response.json(lockResponses.length > 1 ? lockResponses.shift() : lockResponses[0] ?? LOCKED);
			}
			throw new Error(`unexpected fetch: ${u}`);
		}) as typeof fetch,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const { createRoot } = await import("react-dom/client");
	const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(href: string) { pushed.push(href); }, replace() {}, async prefetch() {} };
	const root = createRoot(document.querySelector("#root")!);
	const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
	const $ = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	let mounted = true;
	const unmount = async () => { if (mounted) { mounted = false; await act(async () => { root.unmount(); }); } };
	try {
		await run({
			render: async (node) => {
				await act(async () => {
					root.render(<AppRouterContext.Provider value={router as never}><InteractionLayersProvider>{node}</InteractionLayersProvider></AppRouterContext.Provider>);
				});
				await settle();
			},
			$,
			click: async (testid) => {
				const el = $(testid);
				assert.ok(el, `missing ${testid}`);
				await act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
				await settle();
			},
			settle,
			pushed,
			lockReads: () => reads,
			dom,
			unmount,
		});
	} finally {
		await unmount();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

const { IntakeLock, useIntakeLock } = await import("../components/intake-lock.tsx");
const { useOptionalInteractionLayers } = await import("../components/interaction-layers.tsx");

/** A locked page in miniature: its own content beside the lock, as on home. */
function Page({ initial }: { initial?: IntakeLockState }) {
	const lock = useIntakeLock(initial);
	return (
		<div data-testid="page" className="relative">
			<div data-testid="page-body"><textarea data-testid="composer" /></div>
			<IntakeLock state={lock} />
		</div>
	);
}

it("locked: the card names the intake, lists the steps and starts a new intake", async () => {
	await fixture({}, async ({ render, $, click, pushed }) => {
		await render(<Page initial={LOCKED} />);
		const lock = $("intake-lock");
		assert.ok(lock, "the lock is shown");
		assert.equal(lock.getAttribute("role"), "dialog");
		assert.match(lock.textContent!, /Finish your intake to start learning/);
		assert.match(lock.textContent!, /Model provider connected \(done\)/);
		assert.match(lock.textContent!, /Models chosen \(done\)/);
		assert.match(lock.textContent!, /Intake saved to Memory \(to do\)/);
		assert.match(lock.textContent!, /Settings → Memory/);
		assert.equal($("intake-lock-primary")!.textContent, "Start intake");
		assert.equal($("intake-lock-start-new"), null, "nothing to continue");
		assert.equal(lock.querySelector("[aria-label='Close'], [aria-label='close']"), null, "no close control");
		await click("intake-lock-primary");
		assert.deepEqual(pushed, ["/chat/new?mode=intake"]);
	});
});

it("an unsaved intake: Continue reopens it, Start a new intake starts fresh", async () => {
	const resume: IntakeLockState = { locked: true, resumeChatId: "chat_intake1" };
	await fixture({ lockResponses: [resume] }, async ({ render, $, click, pushed }) => {
		await render(<Page initial={resume} />);
		assert.equal($("intake-lock-primary")!.textContent, "Continue intake");
		await click("intake-lock-primary");
		await click("intake-lock-start-new");
		assert.deepEqual(pushed, ["/chat/chat_intake1", "/chat/new?mode=intake"]);
	});
});

it("the page beside the lock is inert while it shows, and restored after", async () => {
	await fixture({ lockResponses: [LOCKED, { locked: false, resumeChatId: null }] }, async ({ render, $, dom, settle }) => {
		await render(<Page initial={LOCKED} />);
		assert.equal($("page-body")!.hasAttribute("inert"), true);
		assert.equal($("intake-lock")!.hasAttribute("inert"), false);
		// An intake commits elsewhere: the memory-changed path is the hub's;
		// a saved memory setting re-reads the same way.
		await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("lh:settings-saved", { detail: { section: "memory" } })); });
		await settle();
		assert.equal($("intake-lock"), null, "unlocked");
		assert.equal($("page-body")!.hasAttribute("inert"), false);
	});
});

it("Escape reaches the lock first and is refused: nothing dismisses it", async () => {
	await fixture({}, async ({ render, $ }) => {
		let controller: ReturnType<typeof useOptionalInteractionLayers> = null;
		function Probe() { controller = useOptionalInteractionLayers(); return null; }
		await render(<><Probe /><Page initial={LOCKED} /></>);
		const top = controller!.getTopLayer();
		assert.ok(top, "the lock registers an interaction layer");
		assert.equal(top.rootRef.current, $("intake-lock"));
		let outcome: string | undefined;
		await act(async () => { outcome = controller!.requestClose(top.id, "escape"); });
		assert.equal(outcome, "blocked");
		assert.ok($("intake-lock"));
	});
});

it("waits while no provider is connected: the setup flow comes first", async () => {
	await fixture({ keyPresent: false }, async ({ render, $ }) => {
		await render(<Page initial={LOCKED} />);
		assert.equal($("intake-lock"), null);
	});
});

it("re-reads on mount: a stale server value is corrected", async () => {
	await fixture({ lockResponses: [{ locked: false, resumeChatId: null }] }, async ({ render, $, lockReads }) => {
		await render(<Page initial={LOCKED} />);
		assert.equal(lockReads(), 1);
		assert.equal($("intake-lock"), null);
	});
});

it("an intake page never reads and is never locked", async () => {
	await fixture({}, async ({ render, $, dom, settle, lockReads }) => {
		await render(<Page initial={undefined} />);
		await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("lh:settings-saved", { detail: { section: "memory" } })); });
		await settle();
		assert.equal(lockReads(), 0);
		assert.equal($("intake-lock"), null);
	});
});
