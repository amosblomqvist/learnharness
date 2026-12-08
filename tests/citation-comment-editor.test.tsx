import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commentDismissalOutcome, commentKeyAction } from "../components/citation-comment-editor.tsx";

const key = (over: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }>) =>
	({ key: "a", shiftKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...over });

describe("commentDismissalOutcome", () => {
	it("Escape always closes without saving", () => {
		assert.equal(commentDismissalOutcome({ reason: "escape", draft: "typed", saved: undefined }), "close");
	});
	it("commits typed text when dismissed by clicking away or leaving", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: "typed", saved: undefined }), "commit");
		assert.equal(commentDismissalOutcome({ reason: "focus-out", draft: "edited", saved: "old" }), "commit");
	});
	it("closes when nothing changed", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: null, saved: "old" }), "close");
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: " old ", saved: "old" }), "close");
	});
	it("keeps the popover open instead of dropping an over-length draft", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: "x".repeat(8_001), saved: undefined }), "keep-open");
	});
});

describe("commentKeyAction", () => {
	it("maps Enter, ⌘/Ctrl+Enter, Shift+Enter and Escape", () => {
		assert.equal(commentKeyAction(key({ key: "Enter" })), "save");
		assert.equal(commentKeyAction(key({ key: "Enter", metaKey: true })), "save-send");
		assert.equal(commentKeyAction(key({ key: "Enter", ctrlKey: true })), "save-send");
		assert.equal(commentKeyAction(key({ key: "Enter", shiftKey: true })), null);
		assert.equal(commentKeyAction(key({ key: "Escape" })), "cancel");
		assert.equal(commentKeyAction(key({ key: "Enter", isComposing: true })), null);
	});
});

