import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BUILTIN_PHONEMES, pronunciationsFor } from "../src/core/pronunciations.ts";
import { generateNarration } from "../src/server/video-media.ts";
import { projectPaths } from "../src/store/videos.ts";
import type { VideoScript } from "../src/core/videos.ts";

const script = (text: string, pronunciations?: VideoScript["pronunciations"]): VideoScript => ({
	title: "t", slug: "t", check: "", claims: [], ...(pronunciations ? { pronunciations } : {}),
	scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [{ key: "s1_seg1", text, onScreen: "" }] }],
});

test("the built-in list fixes names Kokoro gets wrong, as checked sounds", () => {
	assert.equal(BUILTIN_PHONEMES.Lipschitz, "lˈɪpʃɪts");
	assert.equal(BUILTIN_PHONEMES.Wiener, "vˈinəɹ");
	assert.equal(BUILTIN_PHONEMES.Fourier, "fˈʊɹiˌA");
	assert.equal(BUILTIN_PHONEMES.Hessian, undefined, "Kokoro already says it right");
});

test("only words the script uses are sent; checked sounds win over the writer's respellings", () => {
	const p = pronunciationsFor(script("A {EQ} Lipschitz bound on the Cholesky factor, by Nakamura.", [{ word: "Nakamura", sayLike: "nah kah moo rah" }, { word: "Lipschitz", sayLike: "lip skits" }]));
	assert.deepEqual(Object.keys(p.phonemes).sort(), ["Cholesky", "Lipschitz"]);
	assert.deepEqual(p.respell, { Nakamura: "nah kah moo rah" });
});

const python = path.join(os.homedir(), "tools", ".venv", "bin", "python");
test("live: Kokoro is told the sound, and the captions keep the spelling", { skip: !fs.existsSync(python) && "no ~/tools/.venv" }, async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-say-"));
	const p = projectPaths("vid_say0001", "t", root);
	fs.mkdirSync(p.intermediate, { recursive: true });
	const s = script("The Lipschitz constant bounds the slope, said Nakamura.", [{ word: "Nakamura", sayLike: "nah kah moo rah" }]);
	const durations = await generateNarration(s, p, { kind: "full", sources: [], minutes: 5, voice: "am_puck", review: false, concept: "" }) as { Scene1_A: { segments: { s1_seg1: { sentences: { text: string; words: { text: string }[] }[] } } } };
	const sentence = durations.Scene1_A.segments.s1_seg1.sentences[0]!;
	assert.equal(sentence.text, "The Lipschitz constant bounds the slope, said Nakamura.");
	assert.ok(sentence.words.some((w) => w.text === "Lipschitz"));
	assert.equal(JSON.stringify(durations).includes("](/"), false, "no pronunciation marks leak into captions");
});
