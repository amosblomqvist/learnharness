/**
 * Session-row render tests (Just Learn Things): title on the left, a compact
 * time on the right in DM Mono, "working" while a turn runs, no status dots,
 * no spinner, no meta line. Pure function of the list item.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionRow, timeAgo } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";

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
	it("shows the title and a compact time, with no dots or spinners", () => {
		const html = render(item({ updatedAt: new Date(Date.now() - 5 * 60_000).toISOString() }));
		assert.match(html, /Test session/);
		assert.match(html, />5m</);
		assert.ok(!html.includes("·"), "no middle-dot separators");
		assert.ok(!/spinner|braille|status-dot/i.test(html), "no status indicators");
	});

	it("says working while a turn or compaction runs", () => {
		assert.match(render(item({ busy: true })), />working</);
		assert.match(render(item({ compacting: true })), />working</);
	});

	it("marks the active row with the active surface", () => {
		assert.match(render(item({}), true), /bg-jlt-active/);
		assert.doesNotMatch(render(item({}), false), /bg-jlt-active/);
	});

	it("practice rows carry no badge (they live in their own section)", () => {
		assert.doesNotMatch(render(item({ kind: "practice" })), /<svg/);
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

