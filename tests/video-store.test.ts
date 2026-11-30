import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { claimVideoFiles, deleteVideo, listVideos, newVideoId, projectPaths, readVideo, sniffVideoFile, stageVideoFile, videoFilePath, writeVideo } from "../src/store/videos.ts";
import { SOURCE_CHAR_CAP, gatherSources, stageVideoUpload, videoSourceDeps } from "../src/server/video-sources.ts";
import type { VideoRecord } from "../src/core/videos.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jlt-videos-"));
const record = (id: string, over: Partial<VideoRecord> = {}): VideoRecord => ({
	version: 1, id, title: "V", kind: "full", createdAt: new Date().toISOString(), updatedAt: "", status: "writing", step: "sources", steps: {}, usage: {},
	settings: { kind: "full", sources: [], minutes: 5, voice: "am_puck", review: true, concept: "" }, ...over,
});

const original = { ...videoSourceDeps };
afterEach(() => { Object.assign(videoSourceDeps, original); });

test("records round-trip, list newest first, delete; bad ids never touch the disk", () => {
	const root = tmp();
	const a = newVideoId(1), b = newVideoId(2);
	writeVideo(record(a), root);
	writeVideo(record(b), root);
	assert.equal(readVideo(a, root)?.title, "V");
	assert.equal(listVideos(root).length, 2);
	assert.equal(readVideo("../x", root), null);
	assert.throws(() => deleteVideo("../../x", root));
	assert.equal(deleteVideo(a, root), true);
	assert.deepEqual(listVideos(root).map((v) => v.id), [b]);
});

test("the project folder follows the skill's layout", () => {
	const p = projectPaths("vid_abc123", "gd", "/data/videos");
	assert.equal(p.root, "/data/videos/vid_abc123");
	assert.equal(p.intermediate, "/data/videos/vid_abc123/intermediate");
	assert.equal(p.sceneFile, "/data/videos/vid_abc123/intermediate/src/video_gd.py");
	assert.equal(p.assets, "/data/videos/vid_abc123/intermediate/src/assets/gd");
	assert.equal(p.audio, "/data/videos/vid_abc123/intermediate/audio/video_gd");
	assert.equal(p.durations, "/data/videos/vid_abc123/intermediate/audio/video_gd/durations.json");
	assert.equal(p.review, "/data/videos/vid_abc123/intermediate/review/video_gd");
	assert.equal(p.final, "/data/videos/vid_abc123/final");
});

test("uploads: sniffed by content and name; staged; claimed into the video", async () => {
	assert.equal(sniffVideoFile("a.pdf", Buffer.from("%PDF-1.7")), "pdf");
	assert.equal(sniffVideoFile("deck.pptx", Buffer.from([0x50, 0x4b, 3, 4, 0])), "pptx");
	assert.equal(sniffVideoFile("notes.zip", Buffer.from([0x50, 0x4b, 3, 4, 0])), null, "a zip that isn't a deck");
	assert.equal(sniffVideoFile("notes.tex", Buffer.from("\\section{x}")), "text");
	assert.equal(sniffVideoFile("evil.exe", Buffer.from("MZ")), null);
	const root = tmp();
	const f = stageVideoFile("../Lecture 7.pptx", Buffer.from([0x50, 0x4b, 3, 4]), "pptx", 31, root);
	assert.equal(f.name, "Lecture 7.pptx");
	const id = newVideoId();
	assert.deepEqual(claimVideoFiles(id, [f], root).map((x) => x.id), [f.id]);
	assert.match(videoFilePath(f, id, root)!, new RegExp(`${id}/sources/`));
	videoSourceDeps.root = () => root;
	await assert.rejects(stageVideoUpload("x.exe", Buffer.from("MZ")), /PDF, a PowerPoint deck/);
	await assert.rejects(stageVideoUpload("big.pdf", Buffer.alloc(81 * 1024 * 1024, 0x25)), /80 MB/);
});

const graph = {
	propositions: [
		{ id: "a", name: "Gradient", statement: "The gradient points uphill" },
		{ id: "b", name: "Step", statement: "A step moves against it" },
		{ id: "c", name: "Descent", statement: "So the loss goes down" },
		{ id: "z", name: "Other", statement: "Another lesson's idea" },
	],
	chains: [{ id: "ch1", premises: ["a", "b"], conclusion: "c" }],
	nodeSessions: { a: ["chat_1"], b: ["chat_1"], c: ["chat_1"], z: ["chat_2"] },
};

test("a lesson brings its transcript and only its own claims", async () => {
	Object.assign(videoSourceDeps, {
		lesson: (id: string) => (id === "chat_1" ? { title: "Gradient descent", markdown: "# Gradient descent\n\nWe walked downhill." } : null),
		graph: () => graph,
	});
	const out = await gatherSources(record("vid_000001", { settings: { kind: "full", sources: [{ kind: "lesson", label: "GD", chatId: "chat_1" }], minutes: 5, voice: "am_puck", review: true, concept: "" } }));
	assert.equal(out.text[0]!.name, "Lesson: Gradient descent");
	assert.match(out.text[0]!.body, /walked downhill/);
	assert.deepEqual(out.claims.map((c) => c.id), ["a", "b", "c"]);
});

test("claims bring their statements and the chains among them; files only bring no claims", async () => {
	Object.assign(videoSourceDeps, { graph: () => graph, lesson: () => null });
	const claims = await gatherSources(record("vid_000002", { settings: { kind: "full", sources: [{ kind: "claims", label: "Optimization", claimIds: ["a", "b", "c"] }], minutes: 5, voice: "am_puck", review: true, concept: "" } }));
	assert.deepEqual(claims.claims.map((c) => c.id), ["a", "b", "c"]);
	assert.match(claims.text[0]!.body, /Gradient, Step ⇒ Descent/);
	const root = tmp();
	videoSourceDeps.root = () => root;
	const f = stageVideoFile("notes.md", Buffer.from("# Notes\nSGD is noisy."), "text", 1, root);
	const files = await gatherSources(record("vid_000003", { settings: { kind: "full", sources: [{ kind: "file", label: "notes.md", file: f }], minutes: 5, voice: "am_puck", review: true, concept: "" } }));
	assert.deepEqual(files.claims, []);
	assert.match(files.text[0]!.body, /SGD is noisy/);
});

test("a deck is read through the skill's extract_pptx; text is capped evenly", async () => {
	const root = tmp();
	let extracted = "";
	Object.assign(videoSourceDeps, {
		root: () => root,
		graph: () => graph,
		extractPptx: async (file: string, out: string) => { extracted = `${file} -> ${out}`; return "## Slide 1\nLoss landscapes"; },
	});
	const deck = stageVideoFile("deck.pptx", Buffer.from([0x50, 0x4b, 3, 4]), "pptx", 3, root);
	const big = stageVideoFile("big.md", Buffer.from("x".repeat(SOURCE_CHAR_CAP)), "text", 1, root);
	const id = newVideoId();
	const out = await gatherSources(record(id, { settings: { kind: "full", sources: [{ kind: "file", label: "deck", file: deck }, { kind: "file", label: "big", file: big }], minutes: 5, voice: "am_puck", review: true, concept: "" } }));
	assert.match(extracted, /deck\.pptx -> .*intermediate\/src\/assets/);
	assert.match(out.text[0]!.body, /Loss landscapes/);
	assert.ok(out.text[1]!.body.length <= SOURCE_CHAR_CAP / 2 + 60);
	assert.match(out.text[1]!.body, /\[…the rest is cut for length\]$/);
});

test("a deck the video tools can't read says so, without a stale pip hint (the runtime owns the env)", async () => {
	const runtime = tmp();
	const python = path.join(runtime, "envs", "video", "bin", "python");
	fs.mkdirSync(path.dirname(python), { recursive: true });
	fs.writeFileSync(python, "#!/bin/sh\necho \"ModuleNotFoundError: No module named 'pptx'\" >&2\nexit 1\n", { mode: 0o755 });
	const saved = process.env.LH_RUNTIME_DIR;
	process.env.LH_RUNTIME_DIR = runtime;
	try {
		await assert.rejects(original.extractPptx(path.join(runtime, "deck.pptx"), path.join(runtime, "out")), (e: Error) => {
			assert.doesNotMatch(e.message, /pip/);
			assert.equal(e.message, "Couldn't read the slides: ModuleNotFoundError: No module named 'pptx'");
			return true;
		});
	} finally {
		if (saved === undefined) delete process.env.LH_RUNTIME_DIR;
		else process.env.LH_RUNTIME_DIR = saved;
	}
});

test("a slug can never steer a path out of the video's folder", () => {
	assert.throws(() => projectPaths("vid_abc123", "../../x", "/data/videos"), /slug/);
	assert.throws(() => projectPaths("vid_abc123", "a/b", "/data/videos"), /slug/);
	const root = tmp();
	const id = newVideoId();
	writeVideo(record(id, { script: { title: "t", slug: "../../evil", check: "", claims: [], scenes: [] } }), root);
	assert.equal(readVideo(id, root), null, "a record with a bad slug is refused");
});

test("planted links and special files are found before the app touches the folder", async () => {
	const { assertPlainTree } = await import("../src/store/videos.ts");
	const root = tmp();
	fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
	fs.writeFileSync(path.join(root, "a", "ok.txt"), "x");
	assert.doesNotThrow(() => assertPlainTree(root));
	fs.symlinkSync(path.join(os.homedir(), ".zshrc"), path.join(root, "a", "b", "list.txt"));
	assert.throws(() => assertPlainTree(root), /a\/b\/list\.txt.*link/);
});
