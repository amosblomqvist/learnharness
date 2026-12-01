import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { GET } from "../app/api/activity/route.ts";
import { chatStore } from "../src/store/chats.ts";
import { ActivitySection, type ActivityFeed } from "../components/activity-dock.tsx";

test("activity route and expanded dock link only existing chat extraction sources", async () => {
	const chat = chatStore.createChat("Lesson");
	const deleted = chatStore.createChat("Deleted");
	chatStore.deleteChat(deleted.id);
	const state = globalThis as typeof globalThis & {
		__lhExtractionRuns?: { running: Map<string, unknown>; inFlight: Set<string>; lastStartedAt: number };
	};
	const previousRegistry = state.__lhExtractionRuns;
	const run = (chatId: string, kind: "chat" | "notes", part?: { i: number; n: number }) => ({
		chatId, kind, part, phase: "extracting", startedAt: Date.now(), usage: {}, controller: new AbortController(),
	});
	state.__lhExtractionRuns = {
		running: new Map([
			[`${chat.id}#1`, run(chat.id, "chat", { i: 1, n: 2 })],
			[`${chat.id}#2`, run(chat.id, "chat", { i: 2, n: 2 })],
			["src_notes#1", run("src_notes", "notes", { i: 1, n: 2 })],
			[deleted.id, run(deleted.id, "chat")],
		]),
		inFlight: new Set(), lastStartedAt: 0,
	};
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, self: dom.window, window: dom.window, document: dom.document,
		Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(dom.document.getElementById("root")!);
	try {
		const response = await GET();
		assert.equal(response.status, 200);
		const feed = await response.json() as ActivityFeed;
		await act(async () => root.render(<ActivitySection feed={feed} />));
		const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-id]"));
		assert.equal(rows.length, 4);
		for (const row of rows) {
			await act(async () => row.querySelector("button")!.click());
			const link = row.querySelector("a");
			if (row.dataset.activityId?.startsWith(`${chat.id}#`)) {
				assert.equal(link?.getAttribute("href"), `/chat/${chat.id}`);
				assert.ok(chatStore.getChat(chat.id), "the destination has a persisted chat");
			} else {
				assert.equal(link === null, true, `no nonexistent session link for ${row.dataset.activityId}`);
			}
		}
		assert.equal(feed.extractions.find(r => r.chatId === chat.id)?.sessionId, chat.id);
		assert.equal(feed.extractions.find(r => r.chatId === "src_notes")?.sessionId, undefined);
		assert.equal(feed.extractions.find(r => r.chatId === deleted.id)?.sessionId, undefined);
	} finally {
		await act(async () => root.unmount());
		chatStore.deleteChat(chat.id);
		state.__lhExtractionRuns = previousRegistry;
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	}
});
