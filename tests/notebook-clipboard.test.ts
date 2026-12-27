import assert from "node:assert/strict";
import { test } from "node:test";
import { claimClipboardImages } from "../components/clipboard-images.ts";

function clipboard(files: File[], items: File[]) {
	const event = {
		defaultPrevented: false,
		clipboardData: { files, items: items.map(file => ({ kind: "file", type: file.type, getAsFile: () => file })) },
		preventDefault() { event.defaultPrevented = true; },
	};
	return event as unknown as ClipboardEvent;
}

test("takes a nameless screenshot from clipboard items and claims paste before the text editor", () => {
	const screenshot = new File(["image"], "", { type: "image/png" });
	const event = clipboard([], [screenshot]);
	assert.equal(claimClipboardImages(event, files => assert.deepEqual(files, [screenshot])), true);
	assert.equal(event.defaultPrevented, true);
});

test("preserves genuine repeats without duplicating the files and items views of a paste", () => {
	const a = new File(["image"], "", { type: "image/png" });
	const b = new File(["image"], "", { type: "image/png" });
	const event = clipboard([a], [b, b]);
	assert.equal(claimClipboardImages(event, files => assert.deepEqual(files, [a, b])), true);
});

test("leaves text and clipboard events claimed by a different editor alone", () => {
	const text = new File(["working"], "notes.txt", { type: "text/plain" });
	const event = clipboard([text], [text]);
	assert.equal(claimClipboardImages(event, () => assert.fail("text is not an image")), false);
	assert.equal(event.defaultPrevented, false);
	const claimed = clipboard([], [new File(["image"], "", { type: "image/png" })]);
	claimed.preventDefault();
	assert.equal(claimClipboardImages(claimed, () => assert.fail("paste already claimed")), false);
});
