import assert from "node:assert/strict";
import test from "node:test";
import { chatIdOfTarget, clearOpeningImages, peekOpeningImages, stashOpeningImages } from "../components/opening-images";

test("opening images are held per chat until cleared", () => {
	const file = new File(["x"], "shot.png", { type: "image/png" });
	stashOpeningImages("chat_a", [file]);
	stashOpeningImages("chat_b", []);
	assert.deepEqual(peekOpeningImages("chat_a"), [file]);
	assert.deepEqual(peekOpeningImages("chat_b"), []);
	clearOpeningImages("chat_a");
	assert.deepEqual(peekOpeningImages("chat_a"), []);
});

test("chat id is read from the target path", () => {
	assert.equal(chatIdOfTarget("/chat/chat_abc-1"), "chat_abc-1");
});
