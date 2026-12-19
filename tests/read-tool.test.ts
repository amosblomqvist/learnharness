/**
 * The read tool (sources v0) — a Node port of pi's read semantics:
 * truncation with continuation offsets, image mime detection, error paths.
 * Driven through the NATIVE AgentTool execute (Wave A, 2026-09-26): text
 * reads return the raw string as details (the record's tool part output
 * reads it); image reads return native pi content parts (text + image)
 * with null details (the output-less part until the record persists).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { readTool } from "../src/agent/tools/read.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-read-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function write(name: string, content: string): string {
	const file = path.join(tmp, name);
	fs.writeFileSync(file, content, "utf-8");
	return file;
}

/** Native execute → the raw string body (text reads ride details verbatim). */
const run = (args: { path: string; offset?: number; limit?: number }) =>
	readTool.execute!("test", args).then((r) => {
		assert.ok(r.content.length >= 1);
		const first = r.content[0]!;
		assert.equal(first.type, "text");
		return { text: (first as { type: "text"; text: string }).text, details: r.details };
	});

describe("read tool — text semantics", () => {
	it("reads a small file verbatim", async () => {
		const file = write("small.txt", "hello\nworld");
		const { text, details } = await run({ path: file });
		assert.equal(text, "hello\nworld");
		assert.equal(details, "hello\nworld", "the record part output carries the string verbatim");
	});

	it("resolves relative paths against the learner's home (sources v1 anchoring)", async () => {
		// sources v1: the harness has no meaningful cwd — "find my notes" must
		// work from a bare relative path, so the home directory is the anchor
		// (fs-shared resolveSourcePath). Scratch file in home, cleaned up.
		const rel = `lh-read-rel-test-${process.pid}.txt`;
		const homeFile = path.join(os.homedir(), rel);
		fs.writeFileSync(homeFile, "rel", "utf-8");
		try {
			assert.equal((await run({ path: rel })).text, "rel");
		} finally {
			fs.unlinkSync(homeFile);
		}
	});

	it("honors offset (1-indexed) and limit", async () => {
		const body = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
		const file = write("thirty.txt", body);
		const out = (await run({ path: file, offset: 10, limit: 3 })).text;
		// pi parity: the explicit limit stopping short gets a remaining notice
		assert.match(out, /^line 10\nline 11\nline 12\n\n\[18 more lines in file\. Use offset=13 to continue\.\]$/);
	});

	it("offset beyond EOF is an error the model sees", async () => {
		const file = write("tiny.txt", "one");
		await assert.rejects(() => run({ path: file, offset: 99 }), /beyond end of file/);
	});

	it("a missing file throws (pi's error-result semantics)", async () => {
		await assert.rejects(() => run({ path: path.join(tmp, "nope.txt") }), /ENOENT/);
	});

	it("truncates at 2000 lines with a use-offset continuation notice", async () => {
		const body = Array.from({ length: 3000 }, (_, i) => `l${i + 1}`).join("\n");
		const file = write("big.txt", body);
		const out = (await run({ path: file })).text;
		assert.match(out, /Showing lines 1-2000 of 3000 \(2000 line limit\)/);
		assert.match(out, /Use offset=2001 to continue/);
		assert.ok(!out.includes("l2001\n"), "line 2001 must not ride along");
	});

	it("truncates at 50KB with the same continuation notice", async () => {
		// 200 lines of ~400B = ~80KB total, under the line cap — byte cap fires
		const line = "x".repeat(400);
		const body = Array.from({ length: 200 }, () => line).join("\n");
		const file = write("wide.txt", body);
		const out = (await run({ path: file })).text;
		assert.match(out, /50\.0KB limit\)\. Use offset=\d+ to continue\./);
		// and the truncation actually cut content
		assert.ok(out.length < 52_000, "the 50KB ceiling must cut the 80KB body");
	});

	it("truncates an over-50KB single-line file without returning empty output or looping offset", async () => {
		const file = write("single-long.txt", "a".repeat(60_000));
		const out = (await run({ path: file })).text;
		assert.equal(out.split("\n")[0], "a".repeat(51_200), "returns exactly the first 50KB of the line");
		assert.match(out, /Showing line 1 of 1 \(truncated at 50\.0KB limit; remainder of line omitted\)\./);
		assert.doesNotMatch(out, /Use offset=/, "a 1-line file must not instruct a non-existent or looping offset");
	});

	it("advances offset past an over-50KB line when subsequent lines exist and preserves UTF-8 boundaries", async () => {
		// The leading byte makes the byte cap fall inside a four-byte code point.
		const emojiLine = "a" + "😀".repeat(15_000);
		const file = write("multi-long.txt", `${emojiLine}\nsecond line\nthird line`);
		const first = (await run({ path: file })).text;
		assert.equal(first.split("\n")[0], "a" + "😀".repeat(12_799));
		assert.ok(Buffer.byteLength(first.split("\n")[0]!, "utf8") <= 51_200);
		assert.ok(!first.includes("\uFFFD"), "truncation must not split multi-byte UTF-8 characters");
		assert.match(first, /Showing line 1 of 3 \(truncated at 50\.0KB limit; remainder of line omitted\)\. Use offset=2 to continue\./);
		const second = (await run({ path: file, offset: 2 })).text;
		assert.equal(second, "second line\nthird line");
	});

	it("truncates a long line at a later offset with an explicit limit", async () => {
		const file = write("later-long.txt", `first line\n${"b".repeat(60_000)}\nlast line`);
		const out = (await run({ path: file, offset: 2, limit: 1 })).text;
		assert.equal(out.split("\n")[0], "b".repeat(51_200));
		assert.match(out, /Showing line 2 of 3 \(truncated at 50\.0KB limit; remainder of line omitted\)\. Use offset=3 to continue\./);
		assert.equal((await run({ path: file, offset: 3 })).text, "last line");
	});

	it("does not count a trailing newline as an extra empty line", async () => {
		const file = write("trailing-newline.txt", "a\nb\n");
		assert.equal((await run({ path: file })).text, "a\nb\n", "full read stays verbatim");
		assert.equal((await run({ path: file, limit: 2 })).text, "a\nb\n", "limit 2 covers the whole file");
		assert.equal((await run({ path: file, offset: 2 })).text, "b\n", "the last line keeps its newline");
		await assert.rejects(() => run({ path: file, offset: 3 }), /Offset 3 is beyond end of file \(2 lines total\)/);
		await assert.rejects(() => run({ path: file, offset: 4 }), /Offset 4 is beyond end of file \(2 lines total\)/);
	});

	it("reads a lone newline as one line and an empty file as empty", async () => {
		const lone = write("lone-newline.txt", "\n");
		assert.equal((await run({ path: lone })).text, "\n");
		assert.equal((await run({ path: lone, limit: 1 })).text, "\n");
		await assert.rejects(() => run({ path: lone, offset: 2 }), /Offset 2 is beyond end of file \(1 lines total\)/);
		const empty = write("empty.txt", "");
		assert.equal((await run({ path: empty })).text, "");
		assert.equal((await run({ path: empty, offset: 1 })).text, "");
		await assert.rejects(() => run({ path: empty, offset: 2 }), /Offset 2 is beyond end of file \(1 lines total\)/);
	});

	it("reads a 2000-line file ending in a newline without a phantom continuation", async () => {
		const body = Array.from({ length: 2000 }, (_, i) => `l${i + 1}`).join("\n") + "\n";
		const file = write("two-thousand.txt", body);
		assert.equal((await run({ path: file })).text, body, "exactly 2000 lines fit without a notice");
		await assert.rejects(() => run({ path: file, offset: 2001 }), /Offset 2001 is beyond end of file \(2000 lines total\)/);
		const longer = write("two-thousand-one.txt", body + "l2001\n");
		const out = (await run({ path: longer })).text;
		assert.match(out, /Showing lines 1-2000 of 2001 \(2000 line limit\)\. Use offset=2001 to continue\./);
		assert.equal((await run({ path: longer, offset: 2001 })).text, "l2001\n");
		await assert.rejects(() => run({ path: longer, offset: 2002 }), /Offset 2002 is beyond end of file \(2001 lines total\)/);
	});

	it("an explicit limit that stops short gets a remaining-lines notice", async () => {
		const body = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join("\n");
		const file = write("ten.txt", body);
		const out = (await run({ path: file, limit: 4 })).text;
		assert.match(out, /\[6 more lines in file\. Use offset=5 to continue\.\]/);
	});
});

describe("read tool — image semantics (native content parts)", () => {
	it("returns native text + image parts for image files, details null (output-less part)", async () => {
		const file = path.join(tmp, "dot.png");
		// Detection now sniffs bytes and the native processor decodes the image.
		const canvas = createCanvas(1, 1);
		canvas.getContext("2d").fillRect(0, 0, 1, 1);
		fs.writeFileSync(file, canvas.toBuffer("image/png"));
		const result = await readTool.execute!("test", { path: file });
		assert.equal(result.content.length, 2);
		const parts = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		const textPart = parts[0]!;
		const imagePart = parts[1]!;
		assert.equal(textPart.type, "text");
		assert.match(textPart.text!, /Read image file \[image\/png\]/);
		assert.equal(imagePart.type, "image");
		assert.equal(imagePart.mimeType, "image/png");
		assert.match(imagePart.data!, /^[A-Za-z0-9+/]+={0,2}$/);
		assert.equal(result.details, null, "image reads keep the record part output-less");
	});

	it("plain string results map to a single text part (parity)", async () => {
		const file = write("plain.txt", "body");
		const result = await readTool.execute!("test", { path: file });
		assert.equal(result.content.length, 1);
		assert.equal(result.content[0]!.type, "text");
		assert.equal((result.content[0] as { type: "text"; text: string }).text, "body");
	});
});
