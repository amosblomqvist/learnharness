import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { CoverageMenuBlock, CoverageRing, type SessionCoverage } from "../components/extraction-coverage.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

/**
 * The ring popover's live chains (owner, 2026-12-01): one fresh coverage
 * read each time the popover opens, and Extract now — the POST, the dock
 * nudge, the optimistic "Running", and the stand-down at the coverage read
 * after the POST answers — and the sidebar context menu's block, which
 * follows the same rule, both saying "Extraction couldn't start" when an
 * accepted run never registers (the 202's `registered: false`; owner,
 * 2026-12-02). The static states are pinned in render-extraction-coverage;
 * the registration contract in extraction.test. In-memory fetch only:
 * no data directory, no model.
 */

function coverage(over: Partial<SessionCoverage> = {}): SessionCoverage {
	return {
		totalMessages: 8,
		coveredCount: 0,
		uncoveredCount: 8,
		coveredTokens: 0,
		uncoveredTokens: 2_233,
		running: false,
		lastFoldedAt: null,
		...over,
	};
}

function server(initial: SessionCoverage) {
	const state = {
		/** c1's coverage (the session both surfaces mount on). */
		coverage: initial,
		/** Other sessions' coverage, for the menu's retarget. */
		others: {} as Record<string, SessionCoverage>,
		coverageReads: 0,
		/** Non-200: every coverage read fails. */
		readStatus: 200,
		posts: [] as unknown[],
		postStatus: 202,
		/** The 202 body's `registered`: was the run in the registry as the
		 *  route answered (false = refused before it registered). */
		registered: true,
		postThrows: false,
		/** While set, the POST waits on it (the click-pending window). */
		postGate: null as Promise<void> | null,
		onPost: (): void => {},
		/** Every request in arrival order — "POST" for the extract POST. */
		log: [] as string[],
	};
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
		if (url === "/api/activity") {
			state.log.push("activity");
			return Response.json({ jobs: [], pluginWorkers: [], extractions: [] });
		}
		const chat = /^\/api\/chats\/([^/]+)$/.exec(url)?.[1];
		if (chat === "c1" || (chat !== undefined && chat in state.others)) {
			state.log.push("coverage");
			state.coverageReads++;
			if (state.readStatus !== 200) return Response.json({}, { status: state.readStatus });
			return Response.json({ id: chat, coverage: chat === "c1" ? state.coverage : state.others[chat] });
		}
		if (url === "/api/graph/coverage/extract" && init?.method === "POST") {
			state.log.push("POST");
			state.posts.push(JSON.parse(String(init.body)));
			if (state.postGate) await state.postGate;
			if (state.postThrows) throw new TypeError("network down");
			state.onPost();
			const body = state.postStatus === 202 ? { started: true, registered: state.registered } : {};
			return Response.json(body, { status: state.postStatus });
		}
		throw new Error(`Unexpected fixture request: ${url}`);
	}) as typeof globalThis.fetch;
	return { state, fetch };
}

/** Holds the next POST until `release()` (the click-pending window). */
function holdPost(state: ReturnType<typeof server>["state"]): () => void {
	let release!: () => void;
	state.postGate = new Promise<void>((resolve) => { release = resolve; });
	return () => release();
}

const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

/** The ring under the real activity feed (its refresh is the dock nudge),
 *  mounted with its first coverage read settled and the popover closed.
 *  `bump(k)` re-renders with refreshKey k (the chat view's turn-settle
 *  bump). */
async function mountRing(initial = coverage()) {
	const { state, fetch } = server(initial);
	const tree = (refreshKey: number) => (
		<ActivityProvider>
			<div data-testid="outside" />
			<CoverageRing chatId="c1" refreshKey={refreshKey} />
		</ActivityProvider>
	);
	const mounted = await mountPluginChrome({ activate() {} }, tree(0), { pathname: "/chat/c1", fetch });
	await settle();
	const q = <T extends Element>(testId: string) => mounted.document.querySelector<T>(`[data-testid="${testId}"]`);
	return {
		state,
		mounted,
		bump: async (refreshKey: number) => {
			await mounted.render(tree(refreshKey));
			await settle();
		},
		outside: () => q<HTMLElement>("outside")!,
		ring: () => q<HTMLElement>("coverage-ring")!,
		popover: () => q<HTMLElement>("coverage-ring-popover"),
		button: () => q<HTMLButtonElement>("coverage-ring-extract")!,
		statusLine: () => q<HTMLElement>("coverage-ring-running"),
		refusedLine: () => q<HTMLElement>("coverage-ring-refused"),
		pulses: () => /animate-pulse/.test(q<HTMLElement>("coverage-ring")!.querySelector("svg")!.getAttribute("class") ?? ""),
	};
}

async function openPopover(t: Awaited<ReturnType<typeof mountRing>>) {
	await t.mounted.click(t.ring());
	await settle();
	assert.ok(t.popover(), "the popover is open");
}

it("each popover open re-reads coverage once", async () => {
	const t = await mountRing();
	try {
		const before = t.state.coverageReads;
		// A new teacher message landed since the last read: opening shows it.
		t.state.coverage = coverage({ totalMessages: 9, uncoveredCount: 9, uncoveredTokens: 2_500 });
		await openPopover(t);
		assert.equal(t.state.coverageReads, before + 1, "one fresh read on open");
		assert.match(t.popover()!.textContent ?? "", /Messages0 \/ 9/);

		await t.mounted.click(t.ring()); // close
		await settle();
		assert.equal(t.popover(), null);
		assert.equal(t.state.coverageReads, before + 1, "closing reads nothing");
		await openPopover(t);
		assert.equal(t.state.coverageReads, before + 2, "reopening reads again");
	} finally {
		await t.mounted.close();
	}
});

it("Extract now posts once, nudges the dock after the POST, and shows the server's running state", async () => {
	const t = await mountRing();
	try {
		await openPopover(t);
		// The POST registers the run before it answers.
		t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.button().disabled, false, "under the threshold, still offered");
		assert.equal(t.pulses(), false);
		const release = holdPost(t.state);
		const logBefore = t.state.log.length;
		await t.mounted.click(t.button());
		await settle();
		assert.deepEqual(t.state.posts, [{ chatId: "c1" }]);
		assert.equal(t.state.log.slice(logBefore).includes("activity"), false, "no dock refresh while the POST is unanswered");
		release();
		await settle();
		const after = t.state.log.slice(logBefore);
		assert.equal(after.filter((r) => r === "activity").length, 1, "one dock refresh per click");
		assert.ok(after.indexOf("activity") > after.indexOf("POST"), "the dock refreshes after the run is registered");
		assert.equal(t.button().textContent, "Running");
		assert.equal(t.button().disabled, true, "no double-fire while the run is in flight");
		assert.ok(t.statusLine());
		assert.equal(t.pulses(), true, "the ring pulses while the server says running");
	} finally {
		await t.mounted.close();
	}
});

it("click pending (the POST not yet answered): Running, disabled, status line; the ring glyph waits for the server", async () => {
	const t = await mountRing();
	const release = holdPost(t.state);
	try {
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.state.posts.length, 1);
		assert.equal(t.button().textContent, "Running");
		assert.equal(t.button().disabled, true);
		assert.ok(t.statusLine(), "the status line shows at once");
		assert.equal(t.pulses(), false, "the glyph pulses only for a run the server reports");
		t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
		release();
		await settle();
		assert.equal(t.button().textContent, "Running");
		assert.equal(t.pulses(), true);
	} finally {
		release?.();
		await t.mounted.close();
	}
});

it("a run that never registers (refused after the 202): not stuck in Running, and the popover says it couldn't start (owner, 2026-12-02)", async () => {
	// The route answers 202 with `registered: false` and only logs the
	// refusal (e.g. no extractor or auditor key): the read after the POST
	// finds nothing running and the coverage as it was.
	const t = await mountRing();
	try {
		t.state.registered = false;
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.state.posts.length, 1);
		assert.equal(t.button().textContent, "Extract now", "the read after the POST is the truth: not running");
		assert.equal(t.button().disabled, false, "the learner can try again");
		assert.equal(t.statusLine(), null);
		assert.equal(t.refusedLine()?.textContent, "Extraction couldn't start");
		const reads = t.state.coverageReads;
		await settle(2_200);
		assert.equal(t.state.coverageReads, reads, "no poll: nothing is running");

		// The next click clears it at once (and shows it again if refused again).
		const release = holdPost(t.state);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.refusedLine(), null, "a new attempt starts clean");
		assert.equal(t.button().textContent, "Running");
		release();
		await settle();
		assert.ok(t.refusedLine(), "refused again");

		// Closing the popover clears it: reopening starts clean.
		await t.mounted.click(t.ring()); // close
		await settle();
		await openPopover(t);
		assert.equal(t.refusedLine(), null);

		// So does an outside-pointerdown dismiss.
		await t.mounted.click(t.button());
		await settle();
		assert.ok(t.refusedLine());
		const win = t.mounted.document.defaultView as unknown as { Event: typeof Event };
		await act(async () => { t.outside().dispatchEvent(new win.Event("pointerdown", { bubbles: true })); });
		await settle();
		assert.equal(t.popover(), null, "the outside pointerdown closed it");
		await openPopover(t);
		assert.equal(t.refusedLine(), null);
	} finally {
		await t.mounted.close();
	}
});

it("a refusal that lands after the popover closed shows when it reopens", async () => {
	const t = await mountRing();
	try {
		t.state.registered = false;
		await openPopover(t);
		const release = holdPost(t.state);
		await t.mounted.click(t.button());
		await settle();
		await t.mounted.click(t.ring()); // closed while the click is pending
		await settle();
		assert.equal(t.popover(), null);
		release();
		await settle();
		await openPopover(t);
		assert.equal(t.refusedLine()?.textContent, "Extraction couldn't start", "opening does not clear it");
		assert.equal(t.button().textContent, "Extract now");
	} finally {
		await t.mounted.close();
	}
});

it("a run that registered and then failed before the read did start: no refusal", async () => {
	// e.g. every batch failed at once (a bad base URL): the route saw it
	// registered; the read finds it over with the coverage as it was.
	const t = await mountRing();
	try {
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.refusedLine(), null);
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.button().disabled, false, "the learner can try again");
	} finally {
		await t.mounted.close();
	}
});

it("an accepted run with nothing left uncovered at the read is not a refusal (over already, or a no-op)", async () => {
	for (const registered of [true, false]) {
		const t = await mountRing();
		try {
			t.state.registered = registered;
			await openPopover(t);
			t.state.onPost = () => {
				t.state.coverage = coverage({ coveredCount: 8, uncoveredCount: 0, coveredTokens: 2_233, uncoveredTokens: 0 });
			};
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.refusedLine(), null, `registered: ${registered}`);
			assert.equal(t.button().disabled, true, "nothing uncovered: nothing to extract");
		} finally {
			await t.mounted.close();
		}
	}
});

it("a refusal line goes stale once a read finds a run in flight: it does not come back when that run ends", async () => {
	const t = await mountRing();
	try {
		t.state.registered = false;
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.ok(t.refusedLine());
		// A turn settles and the trigger starts a run (the popover still open).
		t.state.coverage = { ...t.state.coverage, running: true };
		await t.bump(1);
		assert.equal(t.refusedLine(), null);
		// That run merged one batch and failed the next: over, some left.
		t.state.coverage = coverage({ coveredCount: 4, uncoveredCount: 4, coveredTokens: 1_000, uncoveredTokens: 1_233 });
		await settle(2_200);
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.refusedLine(), null, "that run did start");
	} finally {
		await t.mounted.close();
	}
});

it("a failed POST (500 or transport) reverts to Extract now, with no refusal line and no poll", async () => {
	for (const fail of ["500", "transport"] as const) {
		const t = await mountRing();
		try {
			if (fail === "500") t.state.postStatus = 500;
			else t.state.postThrows = true;
			await openPopover(t);
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.state.posts.length, 1);
			assert.equal(t.button().textContent, "Extract now", fail);
			assert.equal(t.button().disabled, false, "the learner can try again");
			assert.equal(t.statusLine(), null);
			assert.equal(t.refusedLine(), null);
			const reads = t.state.coverageReads;
			await settle(2_200);
			assert.equal(t.state.coverageReads, reads, "no poll");
		} finally {
			await t.mounted.close();
		}
	}
});

it("an accepted run whose read after the POST fails: Extract now again, the numbers kept, no refusal line", async () => {
	const t = await mountRing();
	try {
		t.state.registered = false;
		await openPopover(t);
		t.state.readStatus = 500;
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.button().disabled, false);
		assert.equal(t.refusedLine(), null, "no read, no verdict");
		assert.match(t.popover()!.textContent ?? "", /Messages0 \/ 8/);
	} finally {
		await t.mounted.close();
	}
});

it("a 409 (a run already registered) is benign: Running", async () => {
	const t = await mountRing();
	try {
		await openPopover(t);
		// Another surface started a run after this ring's last read.
		t.state.postStatus = 409;
		t.state.coverage = { ...t.state.coverage, running: true };
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.button().textContent, "Running");
		assert.equal(t.button().disabled, true);
		assert.ok(t.statusLine());
		assert.equal(t.refusedLine(), null);
	} finally {
		await t.mounted.close();
	}
});

it("a finished run drains through the 2s poll: n / n, Extract now resting", async () => {
	const t = await mountRing();
	try {
		await openPopover(t);
		t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.button().textContent, "Running");
		t.state.coverage = coverage({
			coveredCount: 8,
			uncoveredCount: 0,
			coveredTokens: 2_233,
			uncoveredTokens: 0,
			lastFoldedAt: new Date().toISOString(),
		});
		await settle(2_200);
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.button().disabled, true, "nothing uncovered: nothing to extract");
		assert.equal(t.statusLine(), null);
		assert.equal(t.pulses(), false);
		assert.match(t.popover()!.textContent ?? "", /Messages8 \/ 8/);
	} finally {
		await t.mounted.close();
	}
});

// ─── the sidebar context menu's block: the ring's stand-down rule ──────────

/** The menu block under the real activity feed, its on-open read settled.
 *  `retarget(id)` re-renders it on another session in place (sidebar.tsx
 *  mounts it without a key); `retarget(null)` closes the menu. */
async function mountMenu(initial = coverage(), others: Record<string, SessionCoverage> = {}) {
	const { state, fetch } = server(initial);
	state.others = others;
	const tree = (chatId: string | null) => (
		<ActivityProvider>{chatId !== null && <CoverageMenuBlock chatId={chatId} />}</ActivityProvider>
	);
	const mounted = await mountPluginChrome({ activate() {} }, tree("c1"), { pathname: "/chat/c1", fetch });
	await settle();
	const q = <T extends Element>(testId: string) => mounted.document.querySelector<T>(`[data-testid="${testId}"]`);
	return {
		state,
		mounted,
		retarget: async (chatId: string | null) => {
			await mounted.render(tree(chatId));
			await settle();
		},
		block: () => q<HTMLElement>("ctx-coverage")!,
		button: () => q<HTMLButtonElement>("ctx-extract")!,
		runningLine: () => q<HTMLElement>("ctx-coverage-running"),
		refusedLine: () => q<HTMLElement>("ctx-coverage-refused"),
	};
}

describe("the context menu's coverage block (owner, 2026-12-02)", () => {
	it("Extract posts once, nudges the dock after the POST, and shows the server's running state", async () => {
		const t = await mountMenu();
		try {
			t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
			assert.equal(t.button().textContent, "Extract");
			const release = holdPost(t.state);
			const logBefore = t.state.log.length;
			await t.mounted.click(t.button());
			await settle();
			assert.deepEqual(t.state.posts, [{ chatId: "c1" }]);
			assert.equal(t.state.log.slice(logBefore).includes("activity"), false, "no dock refresh while the POST is unanswered");
			release();
			await settle();
			const after = t.state.log.slice(logBefore);
			assert.equal(after.filter((r) => r === "activity").length, 1, "one dock refresh per click");
			assert.ok(after.indexOf("activity") > after.indexOf("POST"), "the dock refreshes after the run is registered");
			assert.equal(t.button().textContent, "Running");
			assert.equal(t.button().disabled, true);
			assert.ok(t.runningLine());
			assert.equal(t.refusedLine(), null);
		} finally {
			await t.mounted.close();
		}
	});

	it("click pending (the POST not yet answered): Running at once", async () => {
		const t = await mountMenu();
		const release = holdPost(t.state);
		try {
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.button().textContent, "Running");
			assert.equal(t.button().disabled, true);
			assert.ok(t.runningLine());
		} finally {
			release?.();
			await t.mounted.close();
		}
	});

	it("a run that never registers (refused after the 202): Running ends at the read after the POST, no stuck poll, and the block says it couldn't start", async () => {
		const t = await mountMenu();
		try {
			t.state.registered = false;
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.state.posts.length, 1);
			assert.equal(t.button().textContent, "Extract");
			assert.equal(t.button().disabled, false, "the learner can try again");
			assert.equal(t.runningLine(), null);
			assert.match(t.block().textContent ?? "", /2\.2k tok uncovered/, "the numbers are back");
			assert.equal(t.refusedLine()?.textContent, "Extraction couldn't start");
			const reads = t.state.coverageReads;
			await settle(2_200);
			assert.equal(t.state.coverageReads, reads, "no poll: nothing is running");

			// The next click clears it at once.
			const release = holdPost(t.state);
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.refusedLine(), null, "a new attempt starts clean");
			t.state.registered = true;
			t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
			release();
			await settle();
			assert.equal(t.button().textContent, "Running");
			assert.equal(t.refusedLine(), null, "registered this time");
		} finally {
			await t.mounted.close();
		}
	});

	it("the menu closing takes the refused line with it", async () => {
		const t = await mountMenu();
		try {
			t.state.registered = false;
			await t.mounted.click(t.button());
			await settle();
			assert.ok(t.refusedLine());
			await t.retarget(null); // the menu closes
			await t.retarget("c1"); // and reopens on the same session
			assert.equal(t.refusedLine(), null);
			assert.equal(t.button().textContent, "Extract");
		} finally {
			await t.mounted.close();
		}
	});

	it("a run that registered and then failed before the read did start: no refusal", async () => {
		const t = await mountMenu();
		try {
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.refusedLine(), null);
			assert.equal(t.button().textContent, "Extract");
			assert.equal(t.button().disabled, false);
		} finally {
			await t.mounted.close();
		}
	});

	it("an accepted run with nothing left uncovered at the read is not a refusal (over already, or a no-op)", async () => {
		for (const registered of [true, false]) {
			const t = await mountMenu();
			try {
				t.state.registered = registered;
				t.state.onPost = () => {
					t.state.coverage = coverage({ coveredCount: 8, uncoveredCount: 0, coveredTokens: 2_233, uncoveredTokens: 0 });
				};
				await t.mounted.click(t.button());
				await settle();
				assert.equal(t.refusedLine(), null, `registered: ${registered}`);
				assert.match(t.block().textContent ?? "", /fully extracted/);
				assert.equal(t.button().disabled, true);
			} finally {
				await t.mounted.close();
			}
		}
	});

	it("a failed POST (500 or transport) reverts to Extract, with no refusal line and no poll", async () => {
		for (const fail of ["500", "transport"] as const) {
			const t = await mountMenu();
			try {
				if (fail === "500") t.state.postStatus = 500;
				else t.state.postThrows = true;
				await t.mounted.click(t.button());
				await settle();
				assert.equal(t.state.posts.length, 1);
				assert.equal(t.button().textContent, "Extract", fail);
				assert.equal(t.button().disabled, false, "the learner can try again");
				assert.equal(t.runningLine(), null);
				assert.equal(t.refusedLine(), null);
				const reads = t.state.coverageReads;
				await settle(2_200);
				assert.equal(t.state.coverageReads, reads, "no poll");
			} finally {
				await t.mounted.close();
			}
		}
	});

	it("an accepted run whose read after the POST fails: Extract again, the numbers kept, no refusal line", async () => {
		const t = await mountMenu();
		try {
			t.state.registered = false;
			t.state.readStatus = 500;
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.button().textContent, "Extract", "not stuck in Running");
			assert.equal(t.runningLine(), null);
			assert.equal(t.refusedLine(), null, "no read, no verdict");
			assert.match(t.block().textContent ?? "", /2\.2k tok uncovered/);
		} finally {
			await t.mounted.close();
		}
	});

	it("retargeted while a click is pending: that click's answer never lands on the new session", async () => {
		const t = await mountMenu(coverage(), { c2: coverage({ totalMessages: 3, uncoveredCount: 3, uncoveredTokens: 900 }) });
		try {
			t.state.registered = false; // c1's click is refused
			let release = holdPost(t.state);
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.button().textContent, "Running");
			await t.retarget("c2");
			assert.equal(t.button().textContent, "Extract", "the retarget resets the optimistic state");
			release();
			await settle();
			assert.equal(t.refusedLine(), null, "c1's refusal does not show on c2");
			assert.match(t.block().textContent ?? "", /900 tok uncovered/, "c2's numbers stay");
			assert.match(t.block().textContent ?? "", /3 messages unextracted/);

			// Nor does a late answer end c2's own pending click.
			await t.retarget("c1");
			release = holdPost(t.state);
			await t.mounted.click(t.button());
			await settle();
			await t.retarget("c2");
			const releaseC2 = holdPost(t.state);
			await t.mounted.click(t.button());
			await settle();
			release();
			await settle();
			assert.equal(t.button().textContent, "Running", "c2's click is still pending");
			assert.equal(t.refusedLine(), null);
			releaseC2();
			await settle();
			assert.deepEqual(t.state.posts, [{ chatId: "c1" }, { chatId: "c1" }, { chatId: "c2" }]);
		} finally {
			await t.mounted.close();
		}
	});

	it("a 409 (a run already registered) is benign: Running, no refusal", async () => {
		const t = await mountMenu();
		try {
			t.state.postStatus = 409;
			t.state.coverage = { ...t.state.coverage, running: true };
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.button().textContent, "Running");
			assert.equal(t.refusedLine(), null);
		} finally {
			await t.mounted.close();
		}
	});

	it("a finished run drains through the 2s poll and ends fully extracted", async () => {
		const t = await mountMenu();
		try {
			t.state.onPost = () => { t.state.coverage = { ...t.state.coverage, running: true }; };
			await t.mounted.click(t.button());
			await settle();
			assert.equal(t.button().textContent, "Running");
			t.state.coverage = coverage({ coveredCount: 8, uncoveredCount: 0, coveredTokens: 2_233, uncoveredTokens: 0 });
			await settle(2_200);
			assert.match(t.block().textContent ?? "", /fully extracted/);
			assert.equal(t.button().textContent, "Extract");
			assert.equal(t.button().disabled, true);
			assert.equal(t.refusedLine(), null);
		} finally {
			await t.mounted.close();
		}
	});
});
