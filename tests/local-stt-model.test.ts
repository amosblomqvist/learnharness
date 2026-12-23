import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createLocalSttModel, type LocalSttModelSpec, PARAKEET_V3 } from "../src/server/local-stt/model.ts";

const text = "abc";
const spec: LocalSttModelSpec = { id: "fixture", label: "Fixture", repo: "repo/model", revision: "revision", files: [
	{ name: "tokens.txt", size: text.length, sha256: createHash("sha256").update(text).digest("hex") },
] };

function fixture(t: TestContext, fetchImpl: typeof fetch, stallMs?: number) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-local-stt-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const dir = path.join(root, "model");
	return { dir, model: createLocalSttModel({ spec, dir, fetchImpl, stallMs }) };
}

test("explicit download verifies and atomically publishes model; status alone does not fetch", async (t) => {
	let finish!: (response: Response) => void;
	let calls = 0;
	const { model, dir } = fixture(t, async (url) => {
		assert.equal(url, "https://huggingface.co/repo/model/resolve/revision/tokens.txt");
		calls++;
		return new Promise<Response>((resolve) => { finish = resolve; });
	});
	assert.equal(model.status().state, "missing");
	assert.equal(calls, 0);
	const download = model.download();
	assert.equal(model.download(), download);
	assert.equal(model.status().state, "downloading");
	assert.equal(model.directory(), null);
	assert.ok(!fs.existsSync(dir));
	finish(new Response(text));
	await download;
	assert.equal(model.status().state, "ready");
	assert.equal(fs.readFileSync(path.join(dir, "tokens.txt"), "utf8"), text);
	assert.ok(!fs.existsSync(`${dir}.partial`));
	await model.remove();
	assert.equal(model.status().state, "missing");
});

test("rejects wrong hash, short and oversized downloads and cleans up partial files", async (t) => {
	for (const body of ["bad", "ab", "abcd"]) {
		const { model, dir } = fixture(t, async () => new Response(body));
		await assert.rejects(model.download(), /checksum mismatch|larger than expected|ended early/);
		assert.equal(model.status().state, "missing");
		assert.equal(model.directory(), null);
		assert.ok(!fs.existsSync(dir));
		assert.ok(!fs.existsSync(`${dir}.partial`));
	}
});

test("removal aborts the fetch and waits for cancellation cleanup", async (t) => {
	const { model, dir } = fixture(t, async (_url, init) => new Promise<Response>((_resolve, reject) => {
		init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
	}));
	const download = model.download();
	const check = assert.rejects(download, /Download cancelled/);
	await model.remove();
	await check;
	assert.deepEqual(model.status(), { state: "missing", totalBytes: text.length });
	assert.ok(!fs.existsSync(`${dir}.partial`));
});

test("stalled download reports a usable error without publishing a model", async (t) => {
	const { model, dir } = fixture(t, async (_url, init) => new Promise<Response>((_resolve, reject) => {
		init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
	}), 10);
	const hold = setTimeout(() => {}, 1_000);
	try {
		await assert.rejects(model.download(), /stalled/);
		assert.deepEqual(model.status(), { state: "missing", totalBytes: text.length, error: "Model download stalled" });
		assert.ok(!fs.existsSync(`${dir}.partial`));
	} finally { clearTimeout(hold); }
});

test("pinned real model has fixed four artifacts", () => {
	assert.match(PARAKEET_V3.revision, /^[0-9a-f]{40}$/);
	assert.deepEqual(PARAKEET_V3.files.map((file) => file.name), ["tokens.txt", "decoder.int8.onnx", "joiner.int8.onnx", "encoder.int8.onnx"]);
	for (const file of PARAKEET_V3.files) assert.match(file.sha256, /^[0-9a-f]{64}$/);
});
