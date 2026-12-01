/**
 * Self-contained runtime: video_utils and the pinned Python envs live in the
 * repo under python/. Locks must be hash-pinned (installs verify them).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const py = path.join(import.meta.dirname, "..", "python");

function requirementLines(lock: string): string[] {
	// A requirement starts at a non-indented, non-comment line; its hashes
	// follow on indented continuation lines.
	const entries: string[] = [];
	for (const line of fs.readFileSync(path.join(py, lock), "utf8").split("\n")) {
		if (/^\S/.test(line) && !line.startsWith("#")) entries.push(line);
		else if (entries.length && /^\s/.test(line)) entries[entries.length - 1] += line;
	}
	return entries;
}

function walk(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = path.join(dir, e.name);
		return e.isDirectory() ? [p, ...walk(p)] : [p];
	});
}

describe("vendored video_utils", () => {
	for (const f of ["manim_helpers.py", "validate_scenes.py", "tts.py", "captions.py", "rewind.py", "extract_pptx.py"]) {
		it(`has ${f}`, () => assert.ok(fs.existsSync(path.join(py, "video_utils", f))));
	}
	it("has no bytecode caches", () => {
		const bad = walk(py).filter((p) => p.includes("__pycache__") || p.endsWith(".pyc"));
		assert.deepEqual(bad, []);
	});
});

describe("python lock files", () => {
	for (const lock of ["video-requirements.lock", "whisper-requirements.lock", "zonos-requirements.lock"]) {
		it(`${lock} exists and every requirement carries a hash`, () => {
			const entries = requirementLines(lock);
			assert.ok(entries.length > 0);
			for (const e of entries) assert.match(e, /--hash=sha256:/, e);
		});
	}
	it("video lock pins the video tools", () => {
		const text = fs.readFileSync(path.join(py, "video-requirements.lock"), "utf8");
		for (const name of ["manim", "kokoro", "misaki", "torch", "pymupdf", "python-pptx", "pydub", "soundfile", "spacy"]) {
			assert.match(text, new RegExp(`^${name}==`, "m"), name);
		}
		assert.match(text, /^en-core-web-sm\s*@\s*https:\/\/\S+en_core_web_sm-\S+\.whl/m);
	});
	it("whisper lock pins mlx-whisper", () => {
		assert.match(fs.readFileSync(path.join(py, "whisper-requirements.lock"), "utf8"), /^mlx-whisper==/m);
	});
});
