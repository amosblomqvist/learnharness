import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhViewMessage } from "../src/core/view.ts";
import {
	INITIAL_VISIBLE_MESSAGES,
	LOAD_EARLIER_STEP,
	computeVisibleStart,
	findViewMessageIndexForSourceId,
	shouldAutoLoadEarlier,
	visibleCountToIncludeIndex,
} from "../components/transcript-window.ts";

function makeMessage(id: string, textPartId?: string, sourceMessageId?: string): LhViewMessage {
	return {
		id,
		role: "assistant",
		parts: [
			{
				type: "text",
				id: textPartId,
				sourceMessageId,
				text: `body ${id}`,
			},
		],
	};
}

describe("transcript-window", () => {
	it("computes trailing start indices cleanly for short and long sessions", () => {
		assert.equal(computeVisibleStart(0, INITIAL_VISIBLE_MESSAGES), 0);
		assert.equal(computeVisibleStart(12, INITIAL_VISIBLE_MESSAGES), 0);
		assert.equal(computeVisibleStart(30, INITIAL_VISIBLE_MESSAGES), 0);
		assert.equal(computeVisibleStart(218, INITIAL_VISIBLE_MESSAGES), 218 - INITIAL_VISIBLE_MESSAGES);
		assert.equal(computeVisibleStart(218, 218), 0);
		assert.equal(computeVisibleStart(218, 500), 0);
	});

	it("locates a native source message across group ids, sourceMessageId, and text part ids", () => {
		const messages: LhViewMessage[] = [
			makeMessage("grp-1", "native-a-t0"),
			makeMessage("grp-2", "native-b-t1", "native-b"),
			makeMessage("grp-3"),
		];
		assert.equal(findViewMessageIndexForSourceId(messages, "grp-1"), 0);
		assert.equal(findViewMessageIndexForSourceId(messages, "native-a"), 0);
		assert.equal(findViewMessageIndexForSourceId(messages, "native-b"), 1);
		assert.equal(findViewMessageIndexForSourceId(messages, "grp-3"), 2);
		assert.equal(findViewMessageIndexForSourceId(messages, "missing"), -1);
	});

	it("expands visibleCount to include an earlier target message with context above and never shrinks", () => {
		assert.equal(visibleCountToIncludeIndex(100, 10, 30, 2), 92);
		assert.equal(visibleCountToIncludeIndex(100, 0, 30, 2), 100);
		assert.equal(visibleCountToIncludeIndex(100, 95, 30, 2), 30);
		assert.equal(visibleCountToIncludeIndex(100, -1, 30, 2), 30);
	});

	it("auto-loads earlier messages only when scrolling upward near the top of a scrollable container", () => {
		// Initial stick-to-bottom jump (scrollTop moving downward) must NOT trigger.
		assert.equal(
			shouldAutoLoadEarlier({
				hiddenCount: 50,
				scrollTop: 100,
				prevScrollTop: 0,
				scrollHeight: 4000,
				clientHeight: 800,
			}),
			false,
		);
		// Scrolling upward far from the top must NOT trigger.
		assert.equal(
			shouldAutoLoadEarlier({
				hiddenCount: 50,
				scrollTop: 900,
				prevScrollTop: 1200,
				scrollHeight: 4000,
				clientHeight: 800,
			}),
			false,
		);
		// Scrolling upward near the top with hidden history DOES trigger.
		assert.equal(
			shouldAutoLoadEarlier({
				hiddenCount: 50,
				scrollTop: 220,
				prevScrollTop: 400,
				scrollHeight: 4000,
				clientHeight: 800,
			}),
			true,
		);
		// Nothing hidden -> never trigger.
		assert.equal(
			shouldAutoLoadEarlier({
				hiddenCount: 0,
				scrollTop: 10,
				prevScrollTop: 200,
				scrollHeight: 4000,
				clientHeight: 800,
			}),
			false,
		);
		assert.ok(LOAD_EARLIER_STEP >= 20);
	});
});
