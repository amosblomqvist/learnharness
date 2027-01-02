import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { StickToBottom, type StickToBottomContext } from "use-stick-to-bottom";
import { DockOverlay, shouldFoldOnScroll } from "../components/chat.tsx";
import { DOCK_PIN_STORAGE_KEY, DockPinButton, readDockPinned, writeDockPinned } from "../components/dock-pin.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME, type PluginQuestionSnapshot } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const noop = () => {};
const refuse = async () => false;

const quizPending = {
	key: "q-key-1",
	tool: "quiz" as const,
	toolCallId: "call_q1",
	messageId: "m1",
	contentIndex: 0,
	input: {
		question: "Why does the base case matter in mathematical induction?",
		options: [
			{ value: "anchor", label: "It anchors the chain of implications" },
			{ value: "shorter", label: "It makes proofs shorter" },
		],
		correctAnswer: "anchor",
		explanation: "Without a base case, the inductive step holds vacuously.",
	},
};

const practiceProblem = {
	toolCallId: "call_p1",
	input: { statement: "Prove by induction that the sum of the first n odd integers is n^2." },
};

const pluginQuestionSnapshot: PluginQuestionSnapshot = {
	protocolVersion: 1,
	pluginId: "fixture",
	typeId: "code",
	label: "Code",
	variant: "probe",
	questionId: "pq1",
	contractVersion: 1,
	occurrence: { messageId: "pm1", contentIndex: 0, toolCallId: "call_pq1", toolName: "code" },
	input: { question: "Implement parity check", payload: {} },
	questionSchema: { type: "object" },
	answerSchema: { type: "string" },
	showThinking: true,
	requiresAnswerRefinement: false,
};

describe("shouldFoldOnScroll — pure fold policy", () => {
	it("folds when unpinned, expanded, away from bottom past threshold, and not revealing", () => {
		assert.equal(shouldFoldOnScroll({
			distanceFromBottom: 150,
			expanded: true,
			expandIntent: false,
			isAtBottom: false,
			pinned: false,
		}), true);
	});

	it("never folds when pinned, regardless of distance from bottom", () => {
		assert.equal(shouldFoldOnScroll({
			distanceFromBottom: 1200,
			expanded: true,
			expandIntent: false,
			isAtBottom: false,
			pinned: true,
		}), false);
	});

	it("respects COLLAPSE_DIST threshold, expandIntent, isAtBottom, and already-collapsed state", () => {
		assert.equal(shouldFoldOnScroll({ distanceFromBottom: 96, expanded: true, expandIntent: false, isAtBottom: false, pinned: false }), false);
		assert.equal(shouldFoldOnScroll({ distanceFromBottom: 97, expanded: true, expandIntent: false, isAtBottom: false, pinned: false }), true);
		assert.equal(shouldFoldOnScroll({ distanceFromBottom: 300, expanded: true, expandIntent: true, isAtBottom: false, pinned: false }), false);
		assert.equal(shouldFoldOnScroll({ distanceFromBottom: 300, expanded: true, expandIntent: false, isAtBottom: true, pinned: false }), false);
		assert.equal(shouldFoldOnScroll({ distanceFromBottom: 300, expanded: false, expandIntent: false, isAtBottom: false, pinned: false }), false);
	});
});

describe("readDockPinned / writeDockPinned — storage helpers", () => {
	it("defaults to false when absent or throwing, and round-trips boolean values", () => {
		const map = new Map<string, string>();
		const store = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => { map.set(k, v); },
		};
		assert.equal(readDockPinned(store), false);
		writeDockPinned(true, store);
		assert.equal(map.get(DOCK_PIN_STORAGE_KEY), "1");
		assert.equal(readDockPinned(store), true);
		writeDockPinned(false, store);
		assert.equal(map.get(DOCK_PIN_STORAGE_KEY), "0");
		assert.equal(readDockPinned(store), false);

		const broken = {
			getItem() { throw new Error("denied"); },
			setItem() { throw new Error("denied"); },
		};
		assert.equal(readDockPinned(broken), false);
		assert.doesNotThrow(() => writeDockPinned(true, broken));
	});
});

describe("DockPinButton — interaction and focus preservation", () => {
	it("preserves focus on primary pointerdown and stops Space from leaking to document listeners", async () => {
		let toggles = 0;
		const app = await mountPluginChrome({ activate() {} }, (
			<div>
				<div data-testid="editor" contentEditable suppressContentEditableWarning tabIndex={0}>draft</div>
				<DockPinButton pinned={false} onToggle={() => { toggles++; }} />
			</div>
		));
		try {
			const editor = app.document.querySelector<HTMLElement>('[data-testid="editor"]')!;
			const pin = app.document.querySelector<HTMLButtonElement>('[data-testid="dock-pin-toggle"]')!;
			assert.equal(pin.getAttribute("aria-pressed"), "false");
			assert.equal(pin.getAttribute("aria-label"), "Pin open while scrolling");

			editor.focus();
			assert.equal(app.document.activeElement, editor);

			const win = app.document.defaultView!;
			const pointerDown = Object.assign(new win.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0 });
			await act(async () => { pin.dispatchEvent(pointerDown); });
			assert.equal(pointerDown.defaultPrevented, true, "primary pointerdown prevents focus steal from active editor");
			assert.equal(app.document.activeElement, editor);

			await app.click(pin);
			assert.equal(toggles, 1);

			let leakedSpace = false;
			const onDocKey = (e: KeyboardEvent) => { if (e.key === " ") leakedSpace = true; };
			app.document.addEventListener("keydown", onDocKey);
			try {
				await act(async () => {
					pin.focus();
					pin.dispatchEvent(Object.assign(new win.Event("keydown", { bubbles: true, cancelable: true }), { key: " " }));
				});
				assert.equal(leakedSpace, false, "Space on keyboard-focused pin button does not bubble to document row shortcuts");
			} finally {
				app.document.removeEventListener("keydown", onDocKey);
			}
		} finally {
			await app.close();
		}
	});
});

async function mountDock({
	mode,
	requiresReveal = false,
	storedPinned,
}: {
	mode: "question" | "practice" | "plugin-question" | "composer";
	requiresReveal?: boolean;
	storedPinned?: string | null;
}) {
	const ctxRef: React.RefObject<StickToBottomContext | null> = { current: null };
	const storage = new Map<string, string>();
	if (storedPinned !== undefined && storedPinned !== null) storage.set(DOCK_PIN_STORAGE_KEY, storedPinned);
	const pluginDraft = { answer: { status: "empty" } as import("../src/core/index.ts").PluginQuestionAnswerState, thinking: "", readingThinking: "" };

	function Harness() {
		return (
			<AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={{ adaptiveQuestions: false }}>
				<StickToBottom initial={false} contextRef={ctxRef}>
					<StickToBottom.Content>{null}</StickToBottom.Content>
					<DockOverlay
						pending={mode === "question" ? (quizPending as never) : null}
						practice={mode === "practice" ? practiceProblem : null}
						pluginQuestion={mode === "plugin-question" ? pluginQuestionSnapshot : undefined}
						pluginDraft={mode === "plugin-question" ? pluginDraft : undefined}
						chatId="pin-fixture"
						pluginAvailable={true}
						pluginReady={true}
						unreadablePlugin={false}
						reconciliation="ready"
						onPluginMicAvailable={noop}
						onPluginSend={refuse}
						onPluginDismiss={async () => {}}
						onRetrySync={noop}
						onPrepareBuiltin={refuse}
						onBuiltinPendingInput={() => false}
						onPrepareThinking={refuse}
						onPreparePluginQuestion={refuse}
						pendingThinkingInput={false}
						preparing={false}
						preparationStatus={null}
						onSaveQuestionDraft={noop}
						compactionRunning={false}
						onSubmitThinking={noop}
						requiresReveal={requiresReveal}
						readingThinking=""
						readingThinkingRevision={0}
						onReadingThinking={noop}
						phase={requiresReveal ? "teach" : "probe"}
						turns={[]}
						contextTokens={null}
						cliContextWindow={null}
						composer={mode === "composer" ? <div data-testid="composer-slot">Composer</div> : null}
						onSubmitAnswer={noop}
						onModelChange={noop}
						onReserve={noop}
						onOpenPlan={noop}
						queuedSteers={[]}
					/>
				</StickToBottom>
			</AppearanceProvider>
		);
	}

	class NoopObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: NoopObserver });
	const restoreObserver = () => savedObserver
		? Object.defineProperty(globalThis, "ResizeObserver", savedObserver)
		: Reflect.deleteProperty(globalThis, "ResizeObserver");

	const app = await mountPluginChrome({ activate() {} }, <Harness />, {
		prepareDom(dom) {
			Object.defineProperty(dom.window, "localStorage", {
				configurable: true,
				value: {
					getItem: (k: string) => storage.get(k) ?? null,
					setItem: (k: string, v: string) => { storage.set(k, v); },
					removeItem: (k: string) => { storage.delete(k); },
				},
			});
			Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			dom.window.HTMLElement.prototype.getAnimations = () => [];
			dom.window.HTMLElement.prototype.animate = () => ({ playState: "finished", cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
		},
		fetch: async (input) => Response.json(String(input) === "/api/models" ? { providers: [], models: [], slots: {} } : {}),
	});

	// Give the StickToBottom scroll container deterministic dimensions so scroll
	// position math (scrollHeight - clientHeight - scrollTop) matches a real scroller.
	let scrollTopVal = 1500;
	const scrollEl = ctxRef.current?.scrollRef.current ?? null;
	assert.ok(scrollEl, "StickToBottom scrollRef attached");
	Object.defineProperty(scrollEl, "scrollHeight", { configurable: true, get: () => 2000 });
	Object.defineProperty(scrollEl, "clientHeight", { configurable: true, get: () => 500 });
	Object.defineProperty(scrollEl, "scrollTop", {
		configurable: true,
		get: () => scrollTopVal,
		set: (v: number) => { scrollTopVal = v; },
	});

	const win = app.document.defaultView!;
	const scrollTo = async (top: number) => {
		scrollTopVal = top;
		await act(async () => {
			scrollEl.dispatchEvent(new win.Event("scroll"));
			await new Promise((r) => setTimeout(r, 10));
		});
	};
	// Establish initial bottom position in StickToBottom before any scroll-up assertions.
	await scrollTo(1500);

	const setTimePastMute = () => {
		// Advance Date.now past the 400ms geometry/growth mute window in DockOverlay.
		const future = Date.now() + 1000;
		const orig = Date.now;
		Date.now = () => future;
		return () => { Date.now = orig; };
	};

	return {
		...app,
		win,
		storage,
		scrollEl,
		scrollTo,
		setTimePastMute,
		pinButton: () => app.document.querySelector<HTMLButtonElement>('[data-testid="dock-pin-toggle"]'),
		close: async () => {
			try { await app.close(); }
			finally { restoreObserver(); }
		},
	};
}

describe("DockOverlay pin behavior across collapsible docks", () => {
	it("QuestionDock: keeps expanded while scrolling when pinned, preserves draft, and collapses when unpinned away from bottom", async () => {
		const app = await mountDock({ mode: "question" });
		const restoreNow = app.setTimePastMute();
		try {
			const input = app.document.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
			assert.ok(input);
			await act(async () => {
				input.textContent = "Step 1: verify base case n = 1.";
				input.dispatchEvent(new app.win.Event("input", { bubbles: true }));
			});

			const pin = app.pinButton()!;
			assert.ok(pin, "pin button renders in QuestionDock");
			assert.equal(pin.getAttribute("aria-pressed"), "false");

			// Pin open, then scroll far up across multiple scroll frames (mirrors
			// browser scroll where StickToBottom clears isAtBottom after the first frame).
			await app.click(pin);
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "true");
			assert.equal(app.storage.get(DOCK_PIN_STORAGE_KEY), "1");

			await app.scrollTo(800);
			await app.scrollTo(200);
			assert.equal(app.document.querySelector('[data-testid="question-dock-bar"]'), null, "pinned dock does not collapse on scroll up");
			assert.equal(input.textContent, "Step 1: verify base case n = 1.", "draft survives scrolling while pinned");

			// Unpin while still scrolled up -> collapses immediately while preserving draft.
			await app.click(app.pinButton()!);
			assert.equal(app.storage.get(DOCK_PIN_STORAGE_KEY), "0");
			assert.ok(app.document.querySelector('[data-testid="question-dock-bar"]'), "unpinning while scrolled up folds immediately");
			assert.equal(input.textContent, "Step 1: verify base case n = 1.", "draft survives collapse");

			// Scrolling back to bottom re-expands and shows unpinned state.
			await app.scrollTo(1500);
			assert.equal(app.document.querySelector('[data-testid="question-dock-bar"]'), null);
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "false");

			// Scrolling up while unpinned restores normal auto-collapse.
			await app.scrollTo(800);
			await app.scrollTo(200);
			assert.ok(app.document.querySelector('[data-testid="question-dock-bar"]'), "unpinned dock auto-collapses on scroll up");
		} finally {
			restoreNow();
			await app.close();
		}
	});

	it("QuestionDock: unpinning while at the bottom keeps the dock expanded", async () => {
		const app = await mountDock({ mode: "question", storedPinned: "1" });
		try {
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "true", "restores persisted pinned state");
			await app.click(app.pinButton()!);
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "false");
			assert.equal(app.document.querySelector('[data-testid="question-dock-bar"]'), null, "stays expanded when unpinned at bottom");
		} finally {
			await app.close();
		}
	});

	it("teach-phase check still arrives behind Check your understanding even when pinned is persisted, and stays open once revealed", async () => {
		const app = await mountDock({ mode: "question", requiresReveal: true, storedPinned: "1" });
		const restoreNow = app.setTimePastMute();
		try {
			const reveal = app.document.querySelector<HTMLButtonElement>('[data-testid="teach-check-reveal"]');
			assert.ok(reveal, "teach check stays behind reveal invitation until learner opens it");
			await app.click(reveal!);
			assert.equal(app.document.querySelector('[data-testid="teach-check-reveal"]'), null);
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "true");

			await app.scrollTo(600);
			await app.scrollTo(100);
			assert.equal(app.document.querySelector('[data-testid="question-dock-bar"]'), null, "revealed teach check stays open on scroll while pinned");
		} finally {
			restoreNow();
			await app.close();
		}
	});

	it("PracticeDock: stays expanded while scrolling when pinned and collapses when unpinned away from bottom", async () => {
		const app = await mountDock({ mode: "practice" });
		const restoreNow = app.setTimePastMute();
		try {
			const input = app.document.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]')!;
			await act(async () => {
				input.textContent = "Inductive hypothesis: assume true for k.";
				input.dispatchEvent(new app.win.Event("input", { bubbles: true }));
			});

			await app.click(app.pinButton()!);
			assert.equal(app.pinButton()!.getAttribute("aria-pressed"), "true");

			await app.scrollTo(600);
			await app.scrollTo(150);
			assert.equal(app.document.querySelector('[data-testid="practice-dock-bar"]'), null, "pinned practice dock stays open on scroll up");
			assert.ok(app.document.querySelector('[data-testid="practice-dock"]'));

			await app.click(app.pinButton()!);
			assert.ok(app.document.querySelector('[data-testid="practice-dock-bar"]'), "unpinning while scrolled up collapses practice dock");

			// Re-expanding restores the draft.
			await app.click(app.document.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]')!);
			const restoredInput = app.document.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]')!;
			assert.equal(restoredInput.textContent, "Inductive hypothesis: assume true for k.");
		} finally {
			restoreNow();
			await app.close();
		}
	});

	it("PluginQuestionDockContent receives pin toggle inside DockOverlay; Composer does not", async () => {
		const pluginApp = await mountDock({ mode: "plugin-question" });
		const restoreNow = pluginApp.setTimePastMute();
		try {
			const pin = pluginApp.pinButton()!;
			assert.ok(pin, "pin button renders in PluginQuestionDockContent via DockOverlay");
			await pluginApp.click(pin);
			await pluginApp.scrollTo(600);
			await pluginApp.scrollTo(100);
			assert.equal(pluginApp.document.querySelector('[data-testid="question-dock-bar"]'), null, "pinned plugin question stays open on scroll up");
		} finally {
			restoreNow();
			await pluginApp.close();
		}

		const composerApp = await mountDock({ mode: "composer" });
		try {
			assert.equal(composerApp.pinButton(), null, "Composer does not auto-collapse and renders no pin button");
		} finally {
			await composerApp.close();
		}
	});
});
