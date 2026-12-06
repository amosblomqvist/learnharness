/**
 * Session-row render tests — the picker's status language (owner,
 * minimal-color round): ONE indicator, the braille spinner, present ONLY
 * while a teach turn is in flight; every other state (idle, question
 * pending) renders nothing — phases only advance, so phase-as-signal was
 * decoration, and question-pending is the dominant RESTING state (the
 * meta line's text carries it). Pure function of the list item, so SSR of
 * <SessionRow> pins every visible state. Same tsx classic-JSX shim as
 * render-cards.test.tsx.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FilterTabLabel, KindFilterTabs, SessionRow, timeAgo } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";
import type { CatalogSessionKind } from "../components/session-kind-catalog.ts";
import { SidebarKindGroup } from "../components/sidebar-kind-group.tsx";

function item(overrides: Partial<ChatListItem>): ChatListItem {
	return {
		id: "c1",
		title: "Test session",
		kind: "teach",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		messageCount: 4,
		phase: "probe",
		pendingQuestion: false,
		pendingProblem: false,
		busy: false,
		compacting: false,
		...overrides,
	};
}

function render(chat: ChatListItem, active = false) {
	return renderToStaticMarkup(<SessionRow chat={chat} active={active} onOpen={() => {}} />);
}

describe("SessionRow", () => {
	it("no phase strips, no phase colors — the retired decoration", () => {
		const html = render(item({ phase: "teach" }));
		assert.ok(!html.includes("phase-strip"), "strip removed by design (too busy)");
		assert.ok(!html.includes("bg-phase-"), "phase fills are retired app-wide");
		assert.ok(!html.includes("border-phase-"), "phase rings are retired app-wide");
	});

	it("compact rows use monospace, hide metadata and preserve the practice icon and spinner", () => {
		const chat = item({ kind: "practice", pendingQuestion: true, busy: true });
		const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} compact onOpen={() => {}} />);
		assert.match(html, /\bh-8\b/);
		assert.match(html, /\bfont-ui\b[^>]*>Test session/);
		assert.match(html, /hover:bg-accent/);
		assert.doesNotMatch(html, /transition-colors|duration-\d/);
		assert.doesNotMatch(html, /Waiting for input|2026-01-02|session-dot/);
		assert.match(html, /braille-spinner/);
		assert.match(html, /aria-label="Practice session"/);
	});

	it("idle session: NO indicator — absence is the state", () => {
		for (const phase of ["probe", "plan", "teach"] as const) {
			const html = render(item({ phase }));
			assert.ok(!html.includes("session-dot"), "no dots — the status language is spinner-only");
			assert.ok(!html.includes("braille-spinner"), "idle never shows the spinner");
		}
	});

	it("a pending question renders NO indicator — resting state, carried by the meta text", () => {
		const html = render(item({ phase: "teach", pendingQuestion: true }));
		assert.ok(!html.includes("session-dot"), "no dots");
		assert.ok(!html.includes("braille-spinner"), "motion is reserved for working");
		assert.ok(html.includes("Waiting for input"), "the meta line's text");
		assert.ok(!html.includes("Waiting for your answer"), "old wording is gone");
	});

	it("a working session (turn in flight) renders the braille spinner — the ONLY indicator", () => {
		const html = render(item({ phase: "plan", busy: true }));
		assert.ok(html.includes('data-testid="braille-spinner"'), "the spinner");
		assert.ok(html.includes("braille-frame"), "CSS-animated frames");
		assert.ok((html.match(/class="braille-frame"/g) ?? []).length === 10, "all ten frames");
		assert.ok(html.includes('data-frame="0"'), "frame 0 leads (static fallback)");
		assert.ok(html.includes("Working"), "accessible label");
		assert.ok(!html.includes("bg-attention"), "no colored state fill — monochrome by design");
	});

	it("busy does not double-signal background agents (that is the sidebar section's channel)", () => {
		// The narrowing lives in the API route (busy = isTurnRunning only);
		// the row itself just renders busy faithfully. Pinned here so the
		// contract can't silently re-widen: an extraction-only "working"
		// row would be a double signal.
		const html = render(item({ busy: true, pendingQuestion: false }));
		assert.ok(html.includes("Working"), "the spinner's label names the turn, not agents");
	});

	it("the meta line: state replaces the count when the state is the useful fact", () => {
		// Local noon: timeAgo renders the local date, so a fixed UTC instant
		// lands on 2026-01-01 west of UTC.
		const awaiting = render(item({ pendingQuestion: true, updatedAt: new Date(2026, 0, 2, 12).toISOString() }));
		assert.ok(awaiting.includes("Waiting for input · 2026-01-02"), "awaiting meta keeps the existing date");
		assert.ok(!awaiting.includes("messages"), "count yields to the state");
		assert.ok(!awaiting.includes("braille-spinner"), "…and the spinner stays off");

		const working = render(item({ busy: true }));
		assert.ok(working.includes("Working…"), "working meta");

		// Owner, typography round 5: the message count is dropped — it
		// informed no decision. Idle meta is just how long ago.
		const idle = render(item({ title: "Partial derivatives", messageCount: 7 }));
		assert.ok(idle.includes("Partial derivatives"));
		assert.ok(!idle.includes("messages"), "the count is gone (flip-flop: one line in sessionMeta)");
		assert.match(idle, /\d{4}-\d{2}-\d{2}/, "idle shows the ISO date");
	});

	it("pending questions use the same wording for teach and practice with recent and old dates", () => {
		for (const kind of ["teach", "practice"] as const) {
			for (const updatedAt of [new Date().toISOString(), "2025-06-02T12:00:00.000Z"]) {
				const html = render(item({ kind, pendingQuestion: true, updatedAt }));
				assert.ok(html.includes(`Waiting for input · ${timeAgo(updatedAt)}`));
				assert.ok(!html.includes("Waiting for your answer"));
			}
		}
	});

	it("compacting retains priority over pending input", () => {
		const html = render(item({ compacting: true, pendingQuestion: true }));
		assert.match(html, /Compacting context ·/);
		assert.doesNotMatch(html, /Waiting for input/);
	});

	it("active row is visually marked by the background alone (owner, round 5: no weight change)", () => {
		const html = render(item({}), true);
		assert.ok(html.includes("bg-accent"), "active background");
		assert.ok(!html.includes("font-medium"), "weight is not a second channel doing the same job");
	});
});

describe("timeAgo", () => {
	const now = new Date("2026-01-02T12:00:00.000Z");

	it("just now / minutes / hours / days, then the ISO date (owner, round 5)", () => {
		assert.equal(timeAgo("2026-01-02T11:59:30.000Z", now), "just now");
		assert.equal(timeAgo("2026-01-02T11:55:00.000Z", now), "5m ago");
		assert.equal(timeAgo("2026-01-02T09:00:00.000Z", now), "3h ago");
		assert.equal(timeAgo("2025-12-31T12:00:00.000Z", now), "2d ago");
		// Local noon, so the local date is 2025-06-02 in every time zone.
		const old = new Date(2025, 5, 2, 12).toISOString();
		assert.equal(timeAgo(old, now), "2025-06-02", "beyond a week: ISO — unambiguous, sortable");
	});

	it("negative drift (clock skew) reads as just now, never a future date", () => {
		assert.equal(timeAgo("2026-01-02T12:01:00.000Z", now), "just now");
	});
});

describe("SessionRow practice badge (practice sessions, 2026-10-04)", () => {
	it("a practice row carries the dumbbell badge and the unified Working meta while busy (owner, 2026-10-10)", () => {
		const html = render(item({ kind: "practice", busy: true }));
		assert.match(html, /Working…/);
		assert.doesNotMatch(html, /Practicing…/);
		assert.match(html, /aria-label="Practice session"/);
	});

	it("a teaching row carries neither", () => {
		const html = render(item({}));
		assert.doesNotMatch(html, /Practice session/);
		assert.doesNotMatch(html, /Practicing…/);
	});

	it("busy teaching rows say the same unified Working", () => {
		const html = render(item({ busy: true }));
		assert.match(html, /Working…/);
	});

	it("a practice row with a posed problem says the problem is waiting", () => {
		const html = render(item({ kind: "practice", pendingProblem: true }));
		assert.match(html, /Problem waiting ·/);
	});
});

describe("kind badges and groups", () => {
	const kind = (extra: Partial<CatalogSessionKind>): CatalogSessionKind => ({ id: "lh:zh-lesson", label: "Chinese lesson", record: "lh:repository", shape: "teaching", icon: "<svg data-kind-icon/>", pluginId: "lh", pluginName: "LH", ...extra });

	it("a chat of a kind with a badge shows the badge in place of the icon, after the dumbbell for practice", () => {
		const lesson = renderToStaticMarkup(<SessionRow chat={item({ kind: "lh:zh-lesson" as never })} kind={kind({ badge: "ZH" })} active={false} onOpen={() => {}} />);
		assert.match(lesson, /data-testid="session-kind-badge"[^>]*>ZH</);
		assert.doesNotMatch(lesson, /data-kind-icon|lucide-dumbbell/);
		const practice = renderToStaticMarkup(<SessionRow chat={item({ kind: "lh:zh-practice" as never })} kind={kind({ id: "lh:zh-practice", label: "Chinese practice", shape: "practice", badge: "ZH" })} active={false} onOpen={() => {}} />);
		assert.match(practice, /lucide-dumbbell[\s\S]*>ZH</);
		const plain = renderToStaticMarkup(<SessionRow chat={item({ kind: "lh:zh-lesson" as never })} kind={kind({})} active={false} onOpen={() => {}} />);
		assert.match(plain, /data-kind-icon/, "no badge: the icon as today");
		assert.doesNotMatch(plain, /session-kind-badge/);
	});

	it("the group door folds its rows; each row has its actions, and variant numbers only on an action with several kinds", () => {
		const zh = { label: "Chinese", actions: [
			{ label: "Lesson", shape: "teaching" as const, kinds: [{ kind: kind({}), variant: "1" }, { kind: kind({ id: "lh:zh-lesson-b", label: "Chinese lesson (B)" }), variant: "2" }] },
			{ label: "Practice", shape: "practice" as const, kinds: [{ kind: kind({ id: "lh:zh-practice", label: "Chinese practice", shape: "practice" }), variant: null }] },
		] };
		const es = { label: "Spanish", actions: [{ label: "Lesson", shape: "teaching" as const, kinds: [{ kind: kind({ id: "lh:es-lesson", label: "Spanish lesson" }), variant: null }] }] };
		const group = { id: "group:lh:languages" as const, label: "Languages", rows: [zh, es] };
		const open = renderToStaticMarkup(<SidebarKindGroup group={group} open onToggle={() => {}} onStart={() => {}} />);
		assert.match(open, /aria-expanded="true"/);
		assert.match(open, />Languages</);
		assert.equal(open.match(/data-testid="kind-group-row"/g)?.length, 2);
		assert.match(open, /data-testid="new-session-kind-lh:zh-lesson"[^>]*>1</);
		assert.match(open, /data-testid="new-session-kind-lh:zh-lesson-b"[^>]*>2</);
		assert.match(open, /data-testid="new-session-kind-lh:zh-practice"[^>]*>.*Practice/);
		assert.match(open, /data-testid="new-session-kind-lh:es-lesson"/);
		assert.equal(open.match(/>[12]<span class="sr-only"/g)?.length, 2, "numbers only on the Chinese lesson");
		const closed = renderToStaticMarkup(<SidebarKindGroup group={group} open={false} onToggle={() => {}} onStart={() => {}} />);
		assert.match(closed, /aria-expanded="false"/);
		assert.doesNotMatch(closed, /kind-group-row/);
	});
});

describe("filter tabs", () => {
	it("each tab takes the width of its text and the row wraps, so no tab is cut off at sidebar width", () => {
		const html = renderToStaticMarkup(<KindFilterTabs filters={["teach", "practice", "all"]} active="all" catalog={{ ready: true, sessionKinds: [], recordKinds: [], homeRecords: [] }} onPick={() => {}} />);
		assert.match(html, /class="[^"]*\bflex-wrap\b[^"]*" data-testid="session-kind-filter"/);
		const tabs = [...html.matchAll(/<button[^>]*data-testid="kind-filter-[^"]*"[^>]*class="([^"]*)"/g)].map(m => m[1]!.split(" "));
		assert.equal(tabs.length, 3);
		for (const classes of tabs) {
			assert.ok(!classes.includes("flex-1"), "a tab does not share the row's width with the others");
			assert.ok(classes.includes("shrink-0"), "a tab never shrinks below its text");
		}
	});
});

describe("filter tab label", () => {
	it("shows the badge before a tab named by its group action, and the plain label otherwise", () => {
		const short = renderToStaticMarkup(<FilterTabLabel label="Lesson" badge="ZH" />);
		assert.match(short, /data-testid="kind-filter-badge"[^>]*>ZH</);
		assert.match(short, />Lesson</);
		assert.equal(renderToStaticMarkup(<FilterTabLabel label="Teaching" />), "Teaching");
	});
});
