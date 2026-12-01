import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { runPieces } from "../src/server/runtime/engine.ts";
import { PIECES, PINS, TEX_PACKAGES, withLegacyState } from "../src/server/runtime/manifest.ts";
import { runtimePaths } from "../src/server/runtime/paths.ts";
import { buildEnv } from "../src/server/runtime/pieces/common.ts";
import { kokoroPiece } from "../src/server/runtime/pieces/kokoro.ts";
import { zonosModelPiece } from "../src/server/runtime/pieces/zonos.ts";
import { texRepository } from "../src/server/runtime/pieces/tex.ts";
import { assertMacos14 } from "../src/server/runtime/pieces/video-env.ts";

test("the pieces come in the fixed order", () => {
	assert.deepEqual(PIECES.map((p) => p.id), ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper-env", "whisper-model", "zonos-env", "zonos-model"]);
});

test("voice clone: its env from a hash lock, its model as three GGUFs at a pinned commit", () => {
	const env = PIECES.find((p) => p.id === "zonos-env")!;
	const model = PIECES.find((p) => p.id === "zonos-model")!;
	assert.deepEqual([env.label, model.label], ["Voice clone Python", "Voice clone model"]);
	assert.match(env.version, /^3\.12\.12\+[0-9a-f]{12}$/, "the lock's digest");
	assert.equal(model.version, PINS.zonos.model.revision);
	assert.deepEqual(PINS.zonos.model.files.map((f) => f.url), ["backbone-ptq.gguf", "spk-encoder.gguf", "zac-keep2.gguf"].map((f) => `https://huggingface.co/Zyphra/ZONOS3-Mini/resolve/${PINS.zonos.model.revision}/gguf/${f}`));
});

test("the voice clone model's three files land in runtime/zonos", async () => {
	const paths = runtimePaths(fs.mkdtempSync(path.join(os.tmpdir(), "lh-zonos-")));
	const stage = path.join(paths.staging, "zonos-model");
	const files = [1, 2, 3].map((n) => ({ url: `https://h/resolve/r/gguf/f${n}.gguf`, sha256: "0".repeat(64), bytes: n }));
	const piece = zonosModelPiece({ ...PINS.zonos.model, files });
	await piece.install({
		paths, stage, signal: new AbortController().signal, progress: () => {}, run: async () => {},
		download: async (url) => {
			fs.mkdirSync(stage, { recursive: true });
			const file = path.join(stage, path.basename(url));
			fs.writeFileSync(file, url);
			return file;
		},
	});
	assert.deepEqual(fs.readdirSync(paths.zonosModel).sort(), ["f1.gguf", "f2.gguf", "f3.gguf"]);
	assert.equal(await piece.verify(paths), true);
	fs.rmSync(path.join(paths.zonosModel, "f3.gguf"));
	assert.equal(await piece.verify(paths), false);
	fs.rmSync(paths.root, { recursive: true, force: true });
});

test("dictation installs its env, then downloads its model with that env's Python", () => {
	const env = PIECES.find((p) => p.id === "whisper-env")!;
	const model = PIECES.find((p) => p.id === "whisper-model")!;
	assert.deepEqual([env.label, model.label], ["Dictation Python", "Dictation model"]);
	assert.deepEqual(env.needs, ["python"]);
	assert.deepEqual(model.needs, ["whisper-env"]);
	assert.equal(model.version, PINS.whisper.model.revision);
});

test("a runtime that installed the old whisper piece counts both halves as installed", () => {
	const env = PIECES.find((p) => p.id === "whisper-env")!;
	const model = PIECES.find((p) => p.id === "whisper-model")!;
	const old = `${env.version}+${PINS.whisper.model.revision.slice(0, 12)}`;
	assert.deepEqual(withLegacyState({ tex: "t", whisper: old }, PIECES), { tex: "t", whisper: old, "whisper-env": env.version, "whisper-model": model.version });
	// Another lock or another model carries nothing over; a new entry is never overwritten.
	assert.deepEqual(withLegacyState({ whisper: "3.12.12+000000000000+000000000000" }, PIECES), { whisper: "3.12.12+000000000000+000000000000" });
	assert.equal(withLegacyState({ whisper: old, "whisper-env": "new" }, PIECES)["whisper-env"], "new");
});

test("every piece needs only pieces that come before it", () => {
	for (const [i, piece] of PIECES.entries()) {
		for (const need of piece.needs) {
			const at = PIECES.findIndex((p) => p.id === need);
			assert.ok(at >= 0 && at < i, `${piece.id} needs ${need}`);
		}
	}
});

test("every piece has a version, a label and a size", () => {
	for (const piece of PIECES) {
		assert.ok(piece.version.length > 0, piece.id);
		assert.ok(piece.label.length > 0, piece.id);
		assert.ok(Number.isInteger(piece.bytes) && piece.bytes > 0, piece.id);
	}
});

/** Every `{ url, sha256 }` pair anywhere in the pins. */
function downloads(value: unknown): { url: string; sha256: unknown }[] {
	if (!value || typeof value !== "object") return [];
	const own = "url" in value && typeof value.url === "string" ? [{ url: value.url, sha256: (value as { sha256?: unknown }).sha256 }] : [];
	return [...own, ...Object.values(value).flatMap(downloads)];
}

test("every download is https and pinned by SHA-256", () => {
	const all = downloads(PINS);
	assert.ok(all.length >= 4);
	for (const d of all) {
		assert.match(d.url, /^https:\/\//, d.url);
		assert.match(String(d.sha256), /^[0-9a-f]{64}$/, d.url);
	}
});

test("Hugging Face models are pinned to a commit", () => {
	for (const revision of [PINS.kokoro.revision, PINS.whisper.model.revision, PINS.zonos.model.revision]) assert.match(revision, /^[0-9a-f]{40}$/);
});

test("TeX packages cover practice, Manim and the captions", () => {
	for (const name of ["latexmk", "dvisvgm", "cm-unicode", "enumitem", "standalone", "wasy"]) assert.ok(TEX_PACKAGES.includes(name), name);
});

test("tlmgr uses CTAN while it still serves the pinned year, then that year's frozen archive", () => {
	const head = (year: number) => `name 00texlive.config\ncategory TLCore\ndepend frozen/0\ndepend minrelease/2016\ndepend release/${year}\n`;
	assert.equal(texRepository(head(2026), 2026), "https://mirror.ctan.org/systems/texlive/tlnet");
	assert.equal(texRepository(head(2027), 2026), "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/tlnet-final");
	assert.throws(() => texRepository("<html>maintenance</html>", 2026), /TeX Live/);
});

test("the video env refuses macOS before 14 with a readable message", () => {
	assert.throws(() => assertMacos14("22.6.0"), { message: "Videos need macOS 14 or later." });
	assert.doesNotThrow(() => assertMacos14("23.0.0"));
	assert.doesNotThrow(() => assertMacos14("25.6.0"));
});

/** Every `.incomplete` file under `dir`. */
function incomplete(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".incomplete"));
}

test("a killed model download never leaves an .incomplete file in the model cache", async () => {
	const paths = runtimePaths(fs.mkdtempSync(path.join(os.tmpdir(), "lh-runtime-")));
	// A stand-in for the env's python + huggingface_hub: args are -I -c <script> <repo> <revision> <hub>.
	// It starts a file the way huggingface_hub does (<etag>.<uuid8>.incomplete) and, when told to,
	// dies there the way a SIGKILL would leave it.
	fs.mkdirSync(path.dirname(paths.videoPython), { recursive: true });
	fs.writeFileSync(paths.videoPython, [
		"#!/bin/sh",
		'dir="$6/models--$(echo "$4" | sed "s|/|--|g")"',
		'mkdir -p "$dir/blobs" "$dir/snapshots/$5"',
		'echo partial > "$dir/blobs/c1.0a1b2c3d.incomplete"',
		'if [ "$FAKE_HF" = die ]; then echo "connection reset" >&2; exit 1; fi',
		'rm "$dir/blobs/c1.0a1b2c3d.incomplete"',
		'echo config > "$dir/blobs/c1"; echo weights > "$dir/blobs/w1"',
		'ln -s ../../blobs/c1 "$dir/snapshots/$5/config.json"',
		'ln -s ../../blobs/w1 "$dir/snapshots/$5/kokoro-v1_0.pth"',
		"",
	].join("\n"), { mode: 0o755 });
	const model = { repo: "hexgrad/Kokoro-82M", revision: "a".repeat(40), bytes: 100 };
	const run = () => runPieces([kokoroPiece(model)], { paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0] });

	process.env.FAKE_HF = "die";
	try {
		assert.equal((await run())[0]!.state, "failed");
	} finally {
		delete process.env.FAKE_HF;
	}
	assert.deepEqual(incomplete(paths.hfHome), []);
	assert.equal(incomplete(paths.staging).length, 1, "the leftover stays in the stage");

	assert.equal((await run())[0]!.state, "ready");
	assert.deepEqual(incomplete(paths.root), [], "the next run empties the stage");
	const folder = path.join(paths.hfHome, "hub", "models--hexgrad--Kokoro-82M");
	assert.equal(fs.readFileSync(path.join(folder, "refs", "main"), "utf8"), model.revision);
	assert.equal(fs.readFileSync(path.join(folder, "snapshots", model.revision, "config.json"), "utf8"), "config\n");
});

test("an env install leaves no uv cache behind, only after the env is built", async () => {
	const paths = runtimePaths(fs.mkdtempSync(path.join(os.tmpdir(), "lh-uvcache-")));
	const seen: string[] = [];
	const ctx = {
		paths, stage: path.join(paths.staging, "video-env"), signal: new AbortController().signal,
		download: async () => { throw new Error("no downloads"); },
		progress: () => {},
		run: async (_cmd: string, args: string[]) => {
			fs.mkdirSync(path.join(paths.uvCache, "archive-v0"), { recursive: true });
			fs.writeFileSync(path.join(paths.uvCache, "archive-v0", "wheel"), "x");
			seen.push(`${args.slice(0, 2).join(" ")} cache=${fs.existsSync(paths.uvCache)}`);
		},
	};
	await buildEnv(ctx, { python: "/py", lock: "/env.lock", target: path.join(ctx.stage, "video") });
	assert.deepEqual(seen, ["venv " + path.join(ctx.stage, "video") + " cache=true", "pip sync cache=true"]);
	assert.equal(fs.existsSync(paths.uvCache), false);
	fs.rmSync(paths.root, { recursive: true, force: true });
});
