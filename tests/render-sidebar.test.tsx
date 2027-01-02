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
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { AppShell, SessionRow, SidebarLogo, SidebarProvider, timeAgo } from "../components/sidebar.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import type { ChatListItem } from "../src/core/index.ts";
import type { CatalogSessionKind } from "../components/session-kind-catalog.ts";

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

it("a plugin practice session still shows its kind icon and practice status", () => {
	const kind: CatalogSessionKind = { id: "lh:drill", label: "Drill", record: "graph", shape: "practice", icon: "<svg data-kind-icon/>", pluginId: "lh", pluginName: "LH" };
	const html = renderToStaticMarkup(<SessionRow chat={item({ kind: "lh:drill", pendingProblem: true })} kind={kind} active={false} onOpen={() => {}} />);
	assert.match(html, /Drill session/);
	assert.match(html, /data-kind-icon/);
	assert.match(html, /Problem waiting/);
	assert.doesNotMatch(html, /session-kind-badge|lucide-dumbbell/);
});

describe("SidebarLogo (#1076)", () => {
	const nativeCatalog = { ready: true, recordKinds: [] };

	it("names the graph while graph rendering is on: home IS the graph view", () => {
		const html = renderToStaticMarkup(<SidebarLogo graphRendering catalog={nativeCatalog} />);
		assert.match(html, /href="\/"/);
		assert.match(html, /aria-label="Knowledge graph"/);
		assert.doesNotMatch(html, /aria-label="Home"/);
	});

	it("stays Home while rendering is off: home is the chains view", () => {
		const html = renderToStaticMarkup(<SidebarLogo graphRendering={false} catalog={nativeCatalog} />);
		assert.match(html, /aria-label="Home"/);
		assert.doesNotMatch(html, /Knowledge graph/);
	});

	it("stays Home when a plugin record could be the destination, even with rendering on", () => {
		const catalog = { ready: true, recordKinds: [
			{ id: "lh:notebook", label: "Notebook", chunkTokens: 500, purge: false, pluginId: "lh", pluginName: "LH" },
		] };
		const html = renderToStaticMarkup(<SidebarLogo graphRendering catalog={catalog} />);
		assert.match(html, /aria-label="Home"/);
		assert.doesNotMatch(html, /Knowledge graph/);
	});
});

describe("the closed sidebar", () => {
	it("is inert as well as aria-hidden, so its search can't keep focus", () => {
		// The provider starts closed (the stored preference applies after mount).
		const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		const html = renderToStaticMarkup(
			<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/">
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{null}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);
		const aside = html.match(/<aside[^>]*>/)?.[0];
		assert.ok(aside, "the sidebar renders");
		assert.match(aside, /aria-hidden="true"/);
		assert.match(aside, /\binert=""/);
	});
});
