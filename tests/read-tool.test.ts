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
import * as zlib from "node:zlib";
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

/**
 * Office Open XML documents (sources v2, 2026-12). Learners paste `.docx`
 * lecture paths; read must return the document's text, never the container
 * bytes. The fixture writer below emits a real (deflated, stored, or
 * unreachable) ZIP container — the CRC field is left zero because the reader
 * never validates it.
 */
function zipFixture(entries: Array<[string, string]>, options: { store?: boolean } = {}): Buffer {
	const deflateRaw = (value: Buffer) => (options.store ? value : zlib.deflateRawSync(value));
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const [name, body] of entries) {
		const raw = Buffer.from(body, "utf-8");
		const data = deflateRaw(raw);
		const method = options.store ? 0 : 8;
		const nameBytes = Buffer.from(name, "utf-8");
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		locals.push(local, nameBytes, data);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBytes);
		offset += local.length + nameBytes.length + data.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docxFixture(paragraphs: string[], extra: Array<[string, string]> = []): Buffer {
	const body = paragraphs.map(text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join("");
	return zipFixture([
		["[Content_Types].xml", "<Types/>"],
		["word/document.xml", `<w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`],
		...extra,
	]);
}

function writeBinary(name: string, body: Buffer): string {
	const file = path.join(tmp, name);
	fs.writeFileSync(file, body);
	return file;
}

describe("read tool — Office Open XML text", () => {
	it("reads a .docx as its prose, one paragraph per line", async () => {
		const file = writeBinary("lecture.docx", docxFixture(["Unit 3", "Explain the IoT architecture.", "Devices, network, processing, apps."]));
		const { text } = await run({ path: file });
		assert.equal(text, "Unit 3\nExplain the IoT architecture.\nDevices, network, processing, apps.");
	});

	it("decodes XML entities and keeps tabs, so prose survives intact", async () => {
		const file = writeBinary("entities.docx", docxFixture(["R&amp;D &lt;draft&gt; &quot;quoted&quot; &#65;"]));
		assert.equal((await run({ path: file })).text, "R&D <draft> \"quoted\" A");
	});

	it("honors offset/limit over the extracted text (continuation stays meaningful)", async () => {
		const file = writeBinary("long.docx", docxFixture(["one", "two", "three", "four"]));
		const { text } = await run({ path: file, offset: 2, limit: 2 });
		assert.match(text, /^two\nthree\n\n\[1 more lines in file\. Use offset=4 to continue\.\]$/);
	});

	it("appends document headers after the body", async () => {
		const file = writeBinary("headered.docx", docxFixture(["Body text"], [["word/header1.xml", `<w:hdr xmlns:w="${WORD_NS}"><w:p><w:r><w:t>IoT CIA II</w:t></w:r></w:p></w:hdr>`]]));
		assert.equal((await run({ path: file })).text, "Body text\n\n[header]\nIoT CIA II");
	});

	it("reads a .pptx in slide order with slide labels", async () => {
		const slide = (text: string) => zipFixture([]);
		const file = writeBinary("deck.pptx", zipFixture([
			["ppt/slides/slide10.xml", `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:t>${"Ten"}</a:t></a:p></p:sld>`],
			["ppt/slides/slide2.xml", `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:t>${"Two"}</a:t></a:p></p:sld>`],
			["ppt/presentation.xml", "<p:presentation/>"],
		]));
		const { text } = await run({ path: file });
		assert.equal(text, "[slide 2]\nTwo\n\n[slide 10]\nTen");
		assert.ok(slide);
	});

	it("survives a stored (uncompressed) container", async () => {
		const file = writeBinary("stored.docx", zipFixture([["word/document.xml", `<w:document xmlns:w="${WORD_NS}"><w:body><w:p><w:r><w:t>Stored</w:t></w:r></w:p></w:body></w:document>`]], { store: true }));
		assert.equal((await run({ path: file })).text, "Stored");
	});

	it("explains an Office container it cannot open instead of dumping bytes", async () => {
		// Truncated after the local header: no central directory to walk.
		const broken = docxFixture(["text"]);
		const file = writeBinary("broken.docx", broken.subarray(0, 12));
		assert.match((await run({ path: file })).text, /The docx container could not be opened/);
	});

	it("reports image-only documents as having no extractable text", async () => {
		const file = writeBinary("scan.docx", zipFixture([["word/document.xml", `<w:document xmlns:w="${WORD_NS}"><w:body/></w:document>`]]));
		assert.match((await run({ path: file })).text, /contains no extractable text/);
	});
});

describe("read tool — other binaries", () => {
	it("answers a PDF with the pdf tool instead of binary noise", async () => {
		const file = writeBinary("paper.pdf", Buffer.from("%PDF-1.7\n\u0000\u0001binary", "utf-8"));
		assert.match((await run({ path: file })).text, /is a binary file .*Use the pdf tool/);
	});

	it("points a spreadsheet at CSV export", async () => {
		const file = writeBinary("marks.xlsx", Buffer.from("PK\u0003\u0004\u0000sheet", "utf-8"));
		assert.match((await run({ path: file })).text, /export the sheet as CSV/);
	});

	it("points legacy binary Office files at a modern format", async () => {
		const file = writeBinary("old.doc", Buffer.from("\u0000legacy", "utf-8"));
		assert.match((await run({ path: file })).text, /convert to \.docx\/\.pptx/);
	});

	it("still reads BOM-led UTF-16 text instead of calling it binary", async () => {
		for (const [name, encoding] of [["utf16le.txt", "utf16le"], ["utf16be.txt", "utf16le"]] as const) {
			const body = Buffer.from("note\nsecond line", "utf16le");
			const led = encoding === "utf16le"
				? Buffer.concat([Buffer.from([0xff, 0xfe]), body])
				: Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(body).swap16()]);
			const file = writeBinary(name, led);
			assert.equal((await run({ path: file })).text, "note\nsecond line");
		}
	});
});
