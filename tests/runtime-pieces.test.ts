import assert from "node:assert/strict";
import { test } from "node:test";
import { PIECES, PINS, TEX_PACKAGES } from "../src/server/runtime/manifest.ts";
import { texRepository } from "../src/server/runtime/pieces/tex.ts";
import { assertMacos14 } from "../src/server/runtime/pieces/video-env.ts";

test("the pieces come in the fixed order", () => {
	assert.deepEqual(PIECES.map((p) => p.id), ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper"]);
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
	for (const model of [PINS.kokoro, PINS.whisper.model]) assert.match(model.revision, /^[0-9a-f]{40}$/, model.repo);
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
