import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardFilePaste } from "../components/pasted-files.ts";

type Data = NonNullable<Parameters<typeof clipboardFilePaste>[0]>;
const clip = (values: Record<string, string>, extra: Partial<Data> = {}): Data => ({
	getData: type => values[type] ?? "", ...extra,
});
const linux = { platform: "linux", getPathForFile: () => assert.fail("URI paste never calls the bridge") };
const windows = { ...linux, platform: "win32" };
const plain = (value: string) => clip({ "text/plain": value });

test("native path-only paste keeps file order/identity, excludes image MIME, and respects file directory metadata", () => {
	const one = new File(["synthetic"], "display one.pdf", { type: "application/pdf" });
	const image = new File(["synthetic"], "image", { type: "" });
	const dir = new File([], "display directory");
	const two = new File(["synthetic"], "display two.pdf", { type: "application/pdf" });
	const files = [one, image, dir, two];
	for (const file of files) {
		for (const reader of ["arrayBuffer", "text", "stream"] as const) {
			Object.defineProperty(file, reader, { value: () => assert.fail("Pasting a reference must not read file bytes") });
		}
	}
	const inputs = new Map<File, string>([[one, "/lesson/Öne.pdf"], [dir, "/lesson/Directory"], [two, "/lesson/Two.pdf"]]);
	const resolved: File[] = [];
	const output = clipboardFilePaste(clip({ "text/plain": "Please summarize" }, { files, items: [
		{ kind: "string" }, { kind: "file" }, { kind: "file", type: "image/png" },
		{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) as FileSystemEntry }, { kind: "file" },
	] }), { platform: "linux", getPathForFile(file) { resolved.push(file); return inputs.get(file) ?? ""; } });
	assert.deepEqual(output, { paths: ["/lesson/Öne.pdf", "/lesson/Directory/", "/lesson/Two.pdf"], text: "Please summarize" });
	assert.deepEqual(resolved, [one, dir, two]);
});

test("items-only fallback resolves backed files once and never treats image, file name or unavailable path as a document", () => {
	const file = new File([], "/potentially/misleading.pdf");
	const image = new File([], "photo.jpg");
	const available = new File([], "other.pdf");
	const seen: File[] = [];
	const output = clipboardFilePaste(clip({ "text/plain": "Keep me" }, { items: [
		{ kind: "file", getAsFile: () => file }, { kind: "file", getAsFile: () => image },
		{ kind: "file", getAsFile: () => { throw new Error("Cannot expose this clipboard item"); } },
		{ kind: "file", getAsFile: () => available },
	] }), { platform: "linux", getPathForFile(item) {
		seen.push(item);
		assert.ok(item === file || item === available);
		return item === available ? "/proof.pdf" : "";
	} });
	assert.deepEqual(seen, [file, available]);
	assert.deepEqual(output, { paths: ["/proof.pdf"], text: "Keep me" });
});

test("desktop URI list handles comments, escapes, CRLF and duplicate plain representations", () => {
	const uri = "file:///course/A%20%60note%60.pdf\r\nfile://localhost/course/B%23.pdf\r\n";
	const expected = ["/course/A \x60note\x60.pdf", "/course/B#.pdf"];
	assert.deepEqual(clipboardFilePaste(clip({ "text/uri-list": "# comment\r\n" + uri, "text/plain": uri }), linux), { paths: expected, text: "" });
	assert.deepEqual(clipboardFilePaste(clip({ "text/uri-list": uri, "text/plain": expected.join("\n") }), linux), { paths: expected, text: "" });
	assert.deepEqual(clipboardFilePaste(clip({ "text/uri-list": uri, "text/plain": "Here is the correct handout." }), linux), { paths: expected, text: "Here is the correct handout." });
	assert.deepEqual(clipboardFilePaste(plain("file:///C:/Documents/notes.pdf"), linux), { paths: ["/C:/Documents/notes.pdf"], text: "" });
	assert.deepEqual(clipboardFilePaste(plain("file:///home/me/a%5Cb.pdf"), linux), { paths: ["/home/me/a\\b.pdf"], text: "" });
});

test("GNOME and Nautilus modes preserve order and do not cut, move, or read files", () => {
	const uris = "file:///course/Z.pdf\nfile:///course/A.pdf\n";
	for (const verb of ["copy", "cut"]) {
		const expected = { paths: ["/course/Z.pdf", "/course/A.pdf"], text: "" };
		assert.deepEqual(clipboardFilePaste(clip({ "x-special/gnome-copied-files": verb + "\n" + uris }), linux), expected);
		assert.deepEqual(clipboardFilePaste(plain("x-special/nautilus-clipboard\n" + verb + "\n" + uris), linux), expected);
	}
});

test("Windows drive and legitimate UNC paths are recognized only in applicable desktop context", () => {
	const input = "file:///D:/Lectures/A.pdf\nfile://lab-server/classes/CS%201/B.pdf";
	assert.deepEqual(clipboardFilePaste(plain(input), windows), { paths: ["D:\\Lectures\\A.pdf", "\\\\lab-server\\classes\\CS 1\\B.pdf"], text: "" });
	for (const bridge of [undefined, linux, { ...linux, platform: "darwin" }, { ...linux, platform: undefined }]) {
		assert.deepEqual(clipboardFilePaste(plain(input), bridge), { paths: [], text: input });
	}
	assert.deepEqual(clipboardFilePaste(plain("file://lab-server/share"), windows), { paths: ["\\\\lab-server\\share"], text: "" });
});

test("reject malformed URLs and preserve literal text rather than silently normalizing different paths", () => {
	for (const input of [
		"file:///tmp/one.pdf\nhttps://example.invalid/ordinary",
		"copy\nfile:///tmp/one.pdf", "# heading\nfile:///tmp/one.pdf", "/normal/path.pdf",
		"file:///tmp/%3", "file:///tmp/%00.pdf", "file:///tmp/%0A.pdf", "file:///tmp/a\u2028b.pdf",
		"file:///tmp/prefix%2fother.pdf", "file:///tmp/x.pdf?mode=1", "file:///tmp/x.pdf#anchor",
		"file:////lab/share.pdf", "file://username@lab/share.pdf", "file://lab:80/share.pdf",
		"file://./share.pdf", "file://lab//share.pdf", "file://lab/../share.pdf", "file://lab/share/a%5cb.pdf",
		"file:///tmp/one.pdf\nfile:///tmp/IMAGE.PNG",
	]) {
		for (const bridge of [windows, linux]) {
			assert.deepEqual(clipboardFilePaste(plain(input), bridge), { paths: [], text: input }, input);
		}
	}
	// Lexically preserving "." or ".." in a POSIX pathname is important when
	// the original absolute reference travels through a symlink.
	assert.deepEqual(clipboardFilePaste(plain("file:///a/../b.pdf"), linux), { paths: ["/a/../b.pdf"], text: "" });
});

test("native clipboard takes precedence over alternate URL metadata; browser only ever gets ordinary text", () => {
	const image = new File([], "existing.png", { type: "image/png" });
	const document = new File([], "existing.pdf", { type: "application/pdf" });
	const text = "Keep the text with this image";
	assert.deepEqual(clipboardFilePaste(clip({ "text/plain": text, "text/uri-list": "file:///unrelated.pdf" }, { files: [image] }), linux), { paths: [], text });
	assert.deepEqual(clipboardFilePaste(clip({ "text/plain": text, "text/uri-list": "file:///unrelated.pdf" }, { files: [document] }), undefined), { paths: [], text });
	assert.deepEqual(clipboardFilePaste(clip({ "text/plain": text, "text/uri-list": "file:///unrelated.pdf" }, { files: [document] }), { ...linux, getPathForFile: () => "" }), { paths: [], text });
});

test("oversized file offers and URI text remain ordinary content without opening File items", () => {
	const text = "file:///course/" + "a".repeat(65_536) + ".pdf";
	assert.deepEqual(clipboardFilePaste(plain(text), linux), { paths: [], text });
	const many = Array.from({ length: 65 }, (_, i) => "file:///course/" + i + ".pdf").join("\n");
	assert.deepEqual(clipboardFilePaste(plain(many), linux), { paths: [], text: many });
	const file = new File([], "note.pdf");
	assert.deepEqual(clipboardFilePaste(clip({ "text/plain": "A caption" }, { files: { length: 65, 0: file } }), linux), { paths: [], text: "A caption" });
	assert.deepEqual(clipboardFilePaste(clip({ "text/plain": "A caption" }, { files: [file] }), { ...linux, getPathForFile: () => "/" + "a".repeat(4096) }), { paths: [], text: "A caption" });
});
