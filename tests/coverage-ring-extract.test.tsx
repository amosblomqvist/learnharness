import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { CoverageRing, type SessionCoverage } from "../components/extraction-coverage.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

/**
 * The ring popover's live chains (owner, 2026-12-01): one fresh coverage
 * read each time the popover opens, and Extract now — the POST, the dock
 * nudge, the optimistic "Running", and the stand-down at the coverage read
 * after the POST answers. The static states are pinned in
 * render-extraction-coverage. In-memory fetch only: no data directory, no
 * model.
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
		coverage: initial,
		coverageReads: 0,
		posts: [] as unknown[],
		postStatus: 202,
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
		if (url === "/api/chats/c1") {
			state.log.push("coverage");
			state.coverageReads++;
			return Response.json({ id: "c1", coverage: state.coverage });
		}
		if (url === "/api/graph/coverage/extract" && init?.method === "POST") {
			state.log.push("POST");
			state.posts.push(JSON.parse(String(init.body)));
			if (state.postGate) await state.postGate;
			state.onPost();
			return Response.json({}, { status: state.postStatus });
		}
		throw new Error(`Unexpected fixture request: ${url}`);
	}) as typeof globalThis.fetch;
	return { state, fetch };
}

const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

/** The ring under the real activity feed (its refresh is the dock nudge),
 *  mounted with its first coverage read settled and the popover closed. */
async function mountRing(initial = coverage()) {
	const { state, fetch } = server(initial);
	const mounted = await mountPluginChrome(
		{ activate() {} },
		<ActivityProvider><CoverageRing chatId="c1" /></ActivityProvider>,
		{ pathname: "/chat/c1", fetch },
	);
	await settle();
	const q = <T extends Element>(testId: string) => mounted.document.querySelector<T>(`[data-testid="${testId}"]`);
	return {
		state,
		mounted,
		ring: () => q<HTMLElement>("coverage-ring")!,
		popover: () => q<HTMLElement>("coverage-ring-popover"),
		button: () => q<HTMLButtonElement>("coverage-ring-extract")!,
		statusLine: () => q<HTMLElement>("coverage-ring-running"),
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
		const logBefore = t.state.log.length;
		await t.mounted.click(t.button());
		await settle();
		assert.deepEqual(t.state.posts, [{ chatId: "c1" }]);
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
	let release!: () => void;
	t.state.postGate = new Promise<void>((resolve) => { release = resolve; });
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

it("a run that never registers (refused after the 202) does not leave the ring stuck in Running", async () => {
	// PROVISIONAL: the refused run reverts silently to Extract now (the
	// route only logs the refusal). What a refused manual run should show,
	// and whether the menu block should follow this stand-down rule, is
	// still the owner's call.
	const t = await mountRing();
	try {
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.state.posts.length, 1);
		assert.equal(t.button().textContent, "Extract now", "the read after the POST is the truth: not running");
		assert.equal(t.button().disabled, false);
		assert.equal(t.statusLine(), null);
	} finally {
		await t.mounted.close();
	}
});

it("a failed POST (500) reverts to Extract now", async () => {
	const t = await mountRing();
	try {
		t.state.postStatus = 500;
		await openPopover(t);
		await t.mounted.click(t.button());
		await settle();
		assert.equal(t.state.posts.length, 1);
		assert.equal(t.button().textContent, "Extract now");
		assert.equal(t.button().disabled, false, "the learner can try again");
		assert.equal(t.statusLine(), null);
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
