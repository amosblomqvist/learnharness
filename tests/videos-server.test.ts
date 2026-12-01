import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
	approveVideo, createVideo, getVideo, listVideoSummaries, makeShortFrom, retryVideo, reviseScript, stopVideo, updateScript, videoDeps, videoIdle,
} from "../src/server/videos.ts";
import { LayoutCapError, sceneHeader } from "../src/agent/video/coder.ts";
import { mediaDeps } from "../src/server/video-media.ts";
import { toolsRoot } from "../src/server/video-sandbox.ts";
import { writeVideo, newVideoId, projectPaths } from "../src/store/videos.ts";
import type { VideoRecord, VideoScript, VideoSettings } from "../src/core/videos.ts";
import type { RuntimeStatus } from "../src/server/runtime/setup.ts";
import { forgetOwnChecks, ownToolsDeps } from "../src/server/own-tools.ts";

const original = { ...videoDeps };
let root = "";
let log: string[] = [];

const script = (text = "Here's {EQ} the idea, in sixty-odd words."): VideoScript => ({
	title: "Gradient descent", slug: "gradient_descent", check: "x1 = 1.8", claims: [],
	scenes: [
		{ name: "Scene1_Why", title: "Why", part: "concepts", segments: [{ key: "s1_seg1", text, onScreen: "curve" }, { key: "s1_seg2", text: "Two.", onScreen: "" }] },
		{ name: "Scene2_Ex", title: "Example", part: "example", segments: [{ key: "s2_seg1", text: "Three.", onScreen: "" }] },
	],
});
/** Narration whose total length is `seconds`. */
const durationsOf = (seconds: number) => ({
	Scene1_Why: { scene_duration: seconds / 2, segments: { s1_seg1: { duration: seconds / 4, sentences: [] }, s1_seg2: { duration: seconds / 4, sentences: [] } } },
	Scene2_Ex: { scene_duration: seconds / 2, segments: { s2_seg1: { duration: seconds / 2, sentences: [] } } },
	segments: {}, meta: { segment_gap: 0.5 },
});
const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
	kind: "full", sources: [{ kind: "claims", label: "SGD", claimIds: ["c1"] }], minutes: 5, voice: "am_puck", review: false, concept: "", ...over,
});
/** The runtime's status with the video pieces `percent` done. */
const runtime = (percent: number, supported = true): RuntimeStatus => ({
	supported, skipped: false, checked: true, pieces: [], doneBytes: 0, totalBytes: 0,
	wanted: { practice: true, videos: true, dictation: true, voice: false },
	ready: { practice: true, videos: percent === 100, dictation: true, voice: false }, percent: { practice: 100, videos: percent, dictation: 100, voice: 0 },
	failure: { practice: null, videos: null, dictation: null, voice: null },
	stage: { practice: "ready", videos: !supported ? "unavailable" : percent === 100 ? "ready" : "setting-up", dictation: "ready", voice: "needs-choice" },
	needBytes: { practice: 0, videos: 0, dictation: 0, voice: 0 },
});
const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => { resolve = r; }); return { p, resolve }; };
const waitFor = async (cond: () => boolean, ms = 3000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 5)); } };

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-videos-srv-"));
	log = [];
	Object.assign(videoDeps, {
		root: () => root,
		engine: () => ({ model: { input: ["text", "image"] } }) as never,
		tools: () => runtime(100),
		gather: async () => ({ text: [{ name: "x", body: "y" }], claims: [], assets: [] }),
		write: async () => { log.push("write"); return script(); },
		narrate: async () => { log.push("narrate"); return durationsOf(300); },
		code: async () => { log.push("code"); return { rounds: 0 }; },
		render: async (name: string) => { log.push(`render:${name}`); return `/x/${name}.mp4`; },
		join: async () => { log.push("join"); return { video: "/x/final.mp4" }; },
		captions: async () => { log.push("captions"); return { srt: "/x/v.srt", captioned: "/x/v_captioned.mp4" }; },
		coderTools: () => ({}) as never,
		clarity: async () => [],
	});
});
afterEach(() => { Object.assign(videoDeps, original); });

test("review on: stops at the script; approve runs it to ready with chapters", async () => {
	const v = createVideo(settings({ review: true }));
	await videoIdle(v.id);
	let r = getVideo(v.id)!;
	assert.equal(r.status, "review");
	assert.equal(r.script?.scenes.length, 2);
	assert.deepEqual(log, ["write"]);
	approveVideo(v.id);
	await videoIdle(v.id);
	r = getVideo(v.id)!;
	assert.equal(r.status, "ready");
	assert.deepEqual(log, ["write", "narrate", "code", "render:Scene1_Why", "render:Scene2_Ex", "join", "captions"]);
	assert.deepEqual(r.chapters, [{ title: "Why", start: 0 }, { title: "Example", start: 150 }]);
	assert.equal(r.durationSeconds, 300);
	assert.equal(r.outputs?.captioned, "/x/v_captioned.mp4");
	assert.ok(r.steps.render?.endedAt);
});

test("review off: straight through", async () => {
	const v = createVideo(settings());
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
});

test("one render at a time: a second video waits, queued, then runs", async () => {
	const gate = deferred();
	let first = true;
	videoDeps.render = async (name: string) => { log.push(`render:${name}`); if (first) { first = false; await gate.p; } return `/x/${name}.mp4`; };
	const a = createVideo(settings());
	await waitFor(() => getVideo(a.id)?.progress?.startsWith("Rendering scenes") ?? false);
	const b = createVideo(settings());
	await waitFor(() => getVideo(b.id)?.status === "queued");
	assert.equal(getVideo(b.id)!.progress, "Waiting for another video to finish");
	gate.resolve();
	await videoIdle(a.id);
	await videoIdle(b.id);
	assert.equal(getVideo(a.id)!.status, "ready");
	assert.equal(getVideo(b.id)!.status, "ready");
});

test("scenes render at the same time, each in its own folder; progress counts the finished ones", async () => {
	const gate = deferred();
	const opts: unknown[] = [];
	videoDeps.renderSlots = () => 2;
	videoDeps.render = async (name: string, _p: unknown, _s: unknown, o: { own?: boolean } = {}) => { log.push(`render:${name}`); opts.push(o.own); await gate.p; return `/x/${name}.mp4`; };
	const v = createVideo(settings());
	await waitFor(() => log.filter((l) => l.startsWith("render:")).length === 2);
	assert.equal(getVideo(v.id)!.progress, "Rendering scenes: 0 of 2 done", "both started before either finished");
	gate.resolve();
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
	assert.deepEqual(opts, [true, true]);
});

test("one slot renders the scenes one after another", async () => {
	const gate = deferred();
	videoDeps.renderSlots = () => 1;
	videoDeps.render = async (name: string) => { log.push(`render:${name}`); await gate.p; return `/x/${name}.mp4`; };
	const v = createVideo(settings());
	await waitFor(() => log.includes("render:Scene1_Why"));
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(log.includes("render:Scene2_Ex"), false);
	gate.resolve();
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
});

test("a scene that fails while others render is repaired after they finish, one at a time", async () => {
	const events: string[] = [];
	videoDeps.renderSlots = () => 2;
	let failures = 1;
	videoDeps.render = async (name: string) => {
		events.push(`start:${name}`);
		await new Promise((r) => setTimeout(r, name === "Scene2_Ex" ? 30 : 1));
		if (name === "Scene1_Why" && failures-- > 0) { events.push(`fail:${name}`); throw new Error("NameError"); }
		events.push(`done:${name}`);
		return `/x/${name}.mp4`;
	};
	videoDeps.code = async (o: { repair?: { scene: string } }) => { if (o.repair) events.push(`repair:${o.repair.scene}`); return { rounds: 0 }; };
	const v = createVideo(settings());
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
	assert.ok(events.indexOf("repair:Scene1_Why") > events.indexOf("done:Scene2_Ex"), events.join(","));
	assert.equal(events.at(-1), "done:Scene1_Why");
});

test("calibration: off by more than 15 % rewrites once when nobody reviewed; never when reviewed", async () => {
	let narrations = 0;
	videoDeps.narrate = async () => { narrations++; return durationsOf(narrations === 1 ? 360 : 300); }; // 6 min against 5
	const writes: { measuredWpm?: number }[] = [];
	videoDeps.write = async (o: { measuredWpm?: number }) => { writes.push(o); return script(); };
	const v = createVideo(settings());
	await videoIdle(v.id);
	assert.equal(writes.length, 2);
	assert.ok(writes[1]!.measuredWpm && writes[1]!.measuredWpm > 0);
	assert.equal(narrations, 2);
	narrations = 0; writes.length = 0;
	const reviewed = createVideo(settings({ review: true }));
	await videoIdle(reviewed.id);
	approveVideo(reviewed.id);
	await videoIdle(reviewed.id);
	assert.equal(writes.length, 1, "the owner approved this length");
	assert.equal(narrations, 1);
});

test("a render error gets a repair from the coder, then renders", async () => {
	let failures = 1;
	const repairs: unknown[] = [];
	videoDeps.render = async (name: string) => { if (name === "Scene1_Why" && failures-- > 0) throw new Error("Rendering Scene1_Why failed: NameError: name 'Arow'"); return `/x/${name}.mp4`; };
	videoDeps.code = async (o: { repair?: unknown }) => { if (o.repair) repairs.push(o.repair); return { rounds: 0 }; };
	const v = createVideo(settings());
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
	assert.deepEqual(repairs, [{ scene: "Scene1_Why", error: "Rendering Scene1_Why failed: NameError: name 'Arow'" }]);
});

test("the layout cap fails the video at the layout step; Try again resumes there", async () => {
	let capped = true;
	videoDeps.code = async () => { if (capped) { capped = false; throw new LayoutCapError(6); } return { rounds: 0 }; };
	const v = createVideo(settings());
	await videoIdle(v.id);
	const r = getVideo(v.id)!;
	assert.equal(r.status, "failed");
	assert.equal(r.error?.step, "layout");
	log = [];
	retryVideo(v.id);
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
	assert.equal(log.includes("narrate"), false, "finished steps are reused");
});

test("Stop kills the running step; Try again resumes at render without new narration", async () => {
	let killed = false;
	let firstRender = true;
	videoDeps.render = async (name: string, _p: unknown, _s: unknown, o: { signal?: AbortSignal } = {}) => {
		if (firstRender) {
			firstRender = false;
			await new Promise<void>((_, reject) => o.signal?.addEventListener("abort", () => { killed = true; reject(new Error("aborted")); }));
		}
		log.push(`render:${name}`);
		return `/x/${name}.mp4`;
	};
	const v = createVideo(settings());
	await waitFor(() => getVideo(v.id)?.progress?.startsWith("Rendering scenes") ?? false);
	stopVideo(v.id);
	await videoIdle(v.id);
	assert.equal(killed, true);
	assert.equal(getVideo(v.id)!.status, "stopped");
	assert.equal(getVideo(v.id)!.step, "render");
	log = [];
	retryVideo(v.id);
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "ready");
	assert.equal(log.includes("narrate"), false);
	assert.ok(log.includes("render:Scene1_Why"));
});

test("a video left mid-run by a restart reads as interrupted at its step", () => {
	const id = newVideoId();
	writeVideo({ version: 1, id, title: "t", kind: "full", createdAt: "", updatedAt: "", settings: settings(), status: "making", step: "render", steps: {}, usage: {} }, root);
	const r = getVideo(id)!;
	assert.equal(r.status, "failed");
	assert.deepEqual(r.error, { message: "Interrupted. Try again.", step: "render" });
});

test("edits are kept word for word through Ask for changes", async () => {
	const v = createVideo(settings({ review: true }));
	await videoIdle(v.id);
	updateScript(v.id, [{ key: "s1_seg1", text: "My own words here." }]);
	assert.equal(getVideo(v.id)!.script!.scenes[0]!.segments[0]!.edited, true);
	let feedback = "";
	videoDeps.write = async (o: { feedback?: string }) => { feedback = o.feedback ?? ""; return script("The model rewrote this line."); };
	reviseScript(v.id, "Use a hiker");
	await videoIdle(v.id);
	const r = getVideo(v.id)!;
	assert.equal(feedback, "Use a hiker");
	assert.equal(r.status, "review");
	assert.equal(r.script!.scenes[0]!.segments[0]!.text, "My own words here.");
});

test("a short from a video keeps its sources and links back", async () => {
	const v = createVideo(settings());
	await videoIdle(v.id);
	const s = makeShortFrom(v.id) as VideoRecord;
	assert.equal(s.kind, "short");
	assert.equal(s.parent, v.id);
	assert.equal(s.settings.concept, "Gradient descent");
	assert.deepEqual(s.settings.sources, getVideo(v.id)!.settings.sources);
	await videoIdle(s.id);
});

test("a short from a video whose cloned voice was deleted is refused before anything is created", async () => {
	const v = createVideo(settings({ voice: "clone:gone", voiceName: "Mum" }));
	await videoIdle(v.id);
	const before = listVideoSummaries().length;
	assert.deepEqual(makeShortFrom(v.id), { error: 'The voice "Mum" was deleted. Pick another voice.' });
	assert.equal(listVideoSummaries().length, before);
});

test("while the runtime is being set up, a video doesn't start and says how far setup is", async () => {
	videoDeps.tools = () => runtime(40);
	const v = createVideo(settings());
	await videoIdle(v.id);
	const r = getVideo(v.id)!;
	assert.equal(r.status, "failed");
	assert.equal(r.error?.step, "sources");
	assert.equal(r.error!.message, "Setting up… (40%)");
	assert.deepEqual(log, [], "no step ran");
});

test("own tools that stopped passing their check block videos with the problem list", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-own-py-"));
	const python = path.join(dir, "bin", "python3");
	fs.mkdirSync(path.dirname(python), { recursive: true });
	fs.writeFileSync(python, `#!/bin/sh\necho '{"bad": ["manim", "kokoro"], "prefix": "${dir}", "base": "${dir}", "espeak": null}'\n`, { mode: 0o755 });
	const saved = { ...ownToolsDeps };
	Object.assign(ownToolsDeps, { active: () => true, saved: () => ({ videoPython: python, latex: path.join(dir, "no-tex") }) });
	forgetOwnChecks();
	try {
		const v = createVideo(settings());
		await videoIdle(v.id);
		const r = getVideo(v.id)!;
		assert.equal(r.status, "failed");
		assert.equal(r.error!.message, "Your LaTeX no longer works: not found\nYour Video Python no longer works: can't import manim, kokoro");
		assert.deepEqual(log, [], "no step ran");
	} finally {
		Object.assign(ownToolsDeps, saved);
	}
});

test("on a machine the runtime doesn't support, a video says it needs Apple silicon", async () => {
	videoDeps.tools = () => runtime(0, false);
	const v = createVideo(settings());
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.error?.message, "Videos need a Mac with Apple silicon.");
});

test("a planted link stops the video before the app's own steps touch the folder", async () => {
	const { projectPaths } = await import("../src/store/videos.ts");
	const v = createVideo(settings({ review: true }));
	await videoIdle(v.id);
	const p = projectPaths(v.id, getVideo(v.id)!.script!.slug, root);
	fs.mkdirSync(p.output, { recursive: true });
	fs.symlinkSync(path.join(os.homedir(), ".zshrc"), path.join(p.output, "list.txt"));
	approveVideo(v.id);
	await videoIdle(v.id);
	const r = getVideo(v.id)!;
	assert.equal(r.status, "failed");
	assert.equal(r.error?.step, "narration");
	assert.match(r.error!.message, /output\/list\.txt is a link or special file/);
	assert.deepEqual(log, ["write"], "narration never ran");
});

test("a video waiting for the render lock records the step it waits for, so a restart resumes there", async () => {
	const gate = deferred();
	let first = true;
	videoDeps.render = async (name: string) => { if (first) { first = false; await gate.p; } return `/x/${name}.mp4`; };
	const a = createVideo(settings());
	await waitFor(() => getVideo(a.id)?.progress?.startsWith("Rendering scenes") ?? false);
	const b = createVideo(settings());
	await waitFor(() => getVideo(b.id)?.status === "queued");
	assert.equal(getVideo(b.id)!.step, "narration");
	gate.resolve();
	await videoIdle(a.id);
	await videoIdle(b.id);
});

test("the clarity editor sends hard sentences back to the writer until it passes (bounded)", async () => {
	const feedbacks: (string | undefined)[] = [];
	videoDeps.write = async (o: { feedback?: string }) => { feedbacks.push(o.feedback); return script(); };
	let reviews = 0;
	videoDeps.clarity = async () => (++reviews === 1 ? [{ key: "s1_seg1", sentence: "Here's the idea.", why: "vague", fix: "say what idea" }] : []);
	const v = createVideo(settings({ review: true }));
	await videoIdle(v.id);
	assert.equal(getVideo(v.id)!.status, "review");
	assert.equal(reviews, 2);
	assert.equal(feedbacks.length, 2);
	assert.match(feedbacks[1]!, /s1_seg1: "Here's the idea\."/);
	feedbacks.length = 0; reviews = 0;
	videoDeps.clarity = async () => { reviews++; return [{ key: "s1_seg1", sentence: "x", why: "y", fix: "z" }]; };
	const w = createVideo(settings({ review: true }));
	await videoIdle(w.id);
	assert.equal(getVideo(w.id)!.status, "review", "after the last round the script goes on as it is");
	assert.equal(reviews, 3, "three reads at most");
});

test("when the reads run out, the clearest version seen goes on, not the last one", async () => {
	let n = 0;
	videoDeps.write = async () => { n++; return script(`Version ${n} {EQ} of the idea.`); };
	const counts = [3, 1, 5];
	let reads = 0;
	videoDeps.clarity = async () => Array.from({ length: counts[reads++] ?? 0 }, () => ({ key: "s1_seg1", sentence: "x", why: "y", fix: "z" }));
	const v = createVideo(settings({ review: true }));
	await videoIdle(v.id);
	assert.equal(reads, 3);
	assert.match(getVideo(v.id)!.script!.scenes[0]!.segments[0]!.text, /^Version 2 /, "version 2 had 1 hard sentence; version 3 had 5");
});

test("validate and screenshots give an old scene file today's header before the sandboxed run sees it", async () => {
	const sandboxed = mediaDeps.sandboxed;
	try {
		for (const kind of ["full", "short"] as const) {
			const id = newVideoId();
			const paths = projectPaths(id, "gradient_descent", root);
			const record = { id, kind, settings: settings({ kind }), script: script() } as unknown as VideoRecord;
			const code = "class Scene1_Why(Scene):\n    def construct(self):\n        self.wait(1)\n";
			const today = `${sceneHeader({ toolsRoot: toolsRoot(), durations: paths.durations, kind })}${code}`;
			const seen: string[] = [];
			mediaDeps.sandboxed = async () => { seen.push(fs.readFileSync(paths.sceneFile, "utf8")); return { code: 0, stdout: "TOTAL: 0 issues", stderr: "", denied: [], timedOut: false }; };
			const tools = original.coderTools(record, paths, { id, signal: new AbortController().signal, onChild: () => {} });
			fs.mkdirSync(paths.src, { recursive: true });
			const old = `${sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/old/durations.json", kind })}${code}`;
			fs.writeFileSync(paths.sceneFile, old);
			await tools.validate();
			assert.deepEqual(seen, [today], `${kind}: validate`);
			fs.writeFileSync(paths.sceneFile, old);
			await tools.screenshots().catch(() => "");
			// Screenshots' own validator run comes first (then any cue-frame renders it falls back to).
			assert.equal(seen[1], today, `${kind}: screenshots`);
		}
	} finally { mediaDeps.sandboxed = sandboxed; }
});
