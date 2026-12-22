import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { uploadFileName, uploadResponse } from "../src/server/uploads.ts";

const root = mkdtempSync(join(tmpdir(), "lh-uploads-"));
after(() => rmSync(root, { recursive: true, force: true }));
let next = 0;
const directory = () => join(root, String(next++));

function upload(name: string | null, body: BodyInit | null, init: RequestInit & { duplex?: "half" } = {}) {
	const url = `http://localhost/api/uploads${name === null ? "" : `?name=${encodeURIComponent(name)}`}`;
	return new Request(url, { method: "POST", body, duplex: "half", ...init } as RequestInit);
}

describe("attachment uploads", () => {
	it("stores the exact bytes under a dated folder and returns the absolute path", async () => {
		const dir = directory(), bytes = new Uint8Array([0, 255, 10, 13, 37]);
		const response = await uploadResponse(upload("Übung 3.pdf", bytes), { directory: dir, now: new Date("2026-12-22T10:00:00Z") });
		assert.equal(response.status, 200);
		const { path } = await response.json() as { path: string };
		assert.equal(basename(path), "Übung 3.pdf");
		assert.match(path.slice(dir.length), /^\/2026-12-22-[0-9a-f]{8}\/Übung 3\.pdf$/u);
		assert.deepEqual(new Uint8Array(readFileSync(path)), bytes);
	});

	it("the same name twice never overwrites", async () => {
		const dir = directory(), paths: string[] = [];
		for (const body of ["one", "two"]) paths.push((await (await uploadResponse(upload("a.txt", body), { directory: dir })).json() as { path: string }).path);
		assert.deepEqual(paths.map((path) => readFileSync(path, "utf8")), ["one", "two"]);
	});

	it("names cannot leave the folder, hide the file or break a quoted path", () => {
		assert.equal(uploadFileName("../../etc/passwd"), "_.._etc_passwd");
		assert.equal(uploadFileName("..\\x"), "_x");
		assert.equal(uploadFileName(".env"), "env");
		assert.equal(uploadFileName("a\n`b`.pdf"), "a__b_.pdf");
		for (const empty of [null, "", "..", " . "]) assert.equal(uploadFileName(empty), "file");
		const long = uploadFileName(`${"ü".repeat(400)}.pdf`);
		assert.ok(Buffer.byteLength(long) <= 200 && long.endsWith("ü.pdf"));
	});

	it("refuses a declared or an actual body over the limit and leaves nothing behind", async () => {
		const dir = directory();
		const declared = await uploadResponse(upload("a.bin", "x", { headers: { "content-length": "11" } }), { directory: dir, maxBytes: 10 });
		assert.equal(declared.status, 413);
		const streamed = new ReadableStream<Uint8Array>({
			start(controller) { for (let i = 0; i < 4; i++) controller.enqueue(new Uint8Array(4)); controller.close(); },
		});
		const actual = await uploadResponse(upload("a.bin", streamed), { directory: dir, maxBytes: 10 });
		assert.equal(actual.status, 413);
		assert.match((await actual.json() as { error: string }).error, /Max 64 MiB/);
		assert.deepEqual(readdirSync(dir), []);
	});

	it("a cancelled upload leaves no partial file", async () => {
		const dir = directory(), controller = new AbortController();
		const hanging = new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(new Uint8Array(4)); } });
		const pending = uploadResponse(upload("a.bin", hanging, { signal: controller.signal }), { directory: dir });
		setTimeout(() => controller.abort(), 50);
		assert.equal((await pending).status, 400);
		assert.deepEqual(readdirSync(dir), []);
	});

	it("applies the API request policy itself, before touching the disk", async () => {
		const dir = directory();
		const foreign = await uploadResponse(upload("a.txt", "x", { headers: { origin: "https://evil.example" } }), { directory: dir });
		assert.equal(foreign.status, 403);
		const rebound = await uploadResponse(new Request("http://evil.example/api/uploads?name=a", { method: "POST", body: "x" }), { directory: dir });
		assert.equal(rebound.status, 403);
		assert.throws(() => readdirSync(dir), /ENOENT/);
		assert.equal(dirname(dir), root);
	});
});
