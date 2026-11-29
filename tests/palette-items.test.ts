import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterPalette, paletteItems } from "../components/palette-items.ts";
import { actionForBinding, bindingForAction } from "../src/core/keyboard.ts";
import type { ChatListItem } from "../src/core/index.ts";

const chat = (id: string, title: string, kind: "teach" | "practice" = "teach"): ChatListItem => ({
	id, title, kind, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-28T00:00:00Z",
	messageCount: 1, phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
} as ChatListItem);

describe("command palette items", () => {
	it("groups actions, places, lessons and practice", () => {
		const items = paletteItems({ chats: [chat("a", "Gradient descent"), chat("b", "Linear algebra exam", "practice")], pathname: "/" });
		assert.deepEqual([...new Set(items.map((i) => i.group))], ["Actions", "Go to", "Lessons", "Practice"]);
		assert.ok(items.some((i) => i.label === "Knowledge graph" && i.effect.kind === "navigate" && i.effect.href === "/graph"));
		assert.ok(items.some((i) => i.label === "Usage" && i.effect.kind === "settings" && i.effect.section === "usage"));
	});

	it("offers Export only inside a session", () => {
		assert.ok(!paletteItems({ chats: [], pathname: "/" }).some((i) => i.id === "export-session"));
		assert.ok(!paletteItems({ chats: [], pathname: "/chat/new" }).some((i) => i.id === "export-session"));
		const inChat = paletteItems({ chats: [], pathname: "/chat/abc" }).find((i) => i.id === "export-session");
		assert.deepEqual(inChat?.effect, { kind: "download", href: "/api/chats/abc/markdown" });
	});

	it("filters fuzzily and returns nothing for a query that matches nothing", () => {
		const items = paletteItems({ chats: [chat("a", "Gradient descent")], pathname: "/" });
		assert.deepEqual(filterPalette(items, "grad").map((i) => i.label), ["Gradient descent"]);
		assert.deepEqual(filterPalette(items, "zzzqqq"), []);
	});

	it("an empty query caps sessions to the most recent five per group", () => {
		const chats = Array.from({ length: 8 }, (_, i) => chat(`c${i}`, `Lesson ${i}`));
		assert.equal(filterPalette(paletteItems({ chats, pathname: "/" }), "").filter((i) => i.group === "Lessons").length, 5);
	});

	it("⌘K opens the palette and the model picker moved to ⌘⇧K", () => {
		assert.equal(bindingForAction("command-palette"), "mod+k");
		assert.equal(actionForBinding("mod+k"), "command-palette");
		assert.equal(bindingForAction("open-model-picker"), "mod+shift+k");
	});
});
