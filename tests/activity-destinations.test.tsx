import React, { act } from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { ActivityFeed } from "../components/activity-dock.tsx";

// The activity feed is global: isolate application imports from other test processes.
const directory = mkdtempSync(join(tmpdir(), "lh-activity-destinations-"));
process.env.LH_DATA_DIR = join(directory, "data");
process.env.LH_AUTH_FILE = join(directory, "auth.json");
process.env.HOME = join(directory, "home");
process.env.PI_CODING_AGENT_DIR = join(directory, "pi");
mkdirSync(process.env.HOME, { recursive: true });
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => rmSync(directory, { recursive: true, force: true }));

const { GET } = await import("../app/api/activity/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { ActivitySection } = await import("../components/activity-dock.tsx");

test("activity route and expanded dock link only existing sessions", async () => {
	const chat = chatStore.createChat("Lesson");
	const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "fixture" });
	const deleted = chatStore.createChat("Deleted");
	chatStore.deleteChat(deleted.id);
	const state = globalThis as typeof globalThis & {
		__lhExtractionRuns?: { running: Map<string, unknown>; inFlight: Set<string>; lastStartedAt: number };
	};
	const previousRegistry = state.__lhExtractionRuns;
	const run = (chatId: string, kind: "chat" | "notes", part?: { i: number; n: number }) => ({
		chatId, projectId: "default", kind, part, phase: "extracting", startedAt: Date.now(), usage: {}, controller: new AbortController(),
	});
	state.__lhExtractionRuns = {
		running: new Map([
			[`default/${chat.id}#1`, run(chat.id, "chat", { i: 1, n: 2 })],
			[`default/${chat.id}#2`, run(chat.id, "chat", { i: 2, n: 2 })],
			["default/src_notes#1", run("src_notes", "notes", { i: 1, n: 2 })],
			[`default/${deleted.id}`, run(deleted.id, "chat")],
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
		const response = await GET(new Request("http://localhost/api/activity"));
		assert.equal(response.status, 200);
		const feed = await response.json() as ActivityFeed;
		await act(async () => root.render(<ActivitySection feed={feed} />));
		const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-id]"));
		const expected = new Map([
			// Extraction rows are keyed by project (the feed lists every project's runs).
			[`default/${chat.id}#1`, `/chat/${chat.id}`],
			[`default/${chat.id}#2`, `/chat/${chat.id}`],
			[job.id, `/chat/${chat.id}`],
			["default/src_notes#1", null],
			[`default/${deleted.id}`, null],
		]);
		assert.deepEqual(rows.map(row => row.dataset.activityId).sort(), [...expected.keys()].sort());
		for (const row of rows) {
			const button = row.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
			await act(async () => button.click());
			const detail = row.querySelector("[data-testid='activity-blob-detail']");
			assert.ok(detail, `expanded row ${row.dataset.activityId}`);
			assert.equal(button.getAttribute("aria-expanded"), "true");
			const destination = expected.get(row.dataset.activityId!);
			const link = detail.querySelector("a");
			if (destination === null) {
				assert.equal(link, null, `no session link for ${row.dataset.activityId}`);
			} else {
				assert.equal(link?.getAttribute("href"), destination, `session destination for ${row.dataset.activityId}`);
			}
		}
		assert.ok(chatStore.getChat(chat.id), "the destination has a persisted chat");
		assert.equal(feed.extractions.find(r => r.chatId === chat.id)?.sessionId, chat.id);
		assert.equal(feed.extractions.find(r => r.chatId === "src_notes")?.sessionId, undefined);
		assert.equal(feed.extractions.find(r => r.chatId === deleted.id)?.sessionId, undefined);
	} finally {
		await act(async () => root.unmount());
		state.__lhExtractionRuns = previousRegistry;
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	}
});
