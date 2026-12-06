import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import {
	VIDEO_STEPS, chaptersFrom, cloneVoiceId, deletedVoiceMessage, earlierVideos, shortRewriteTarget, inParallel, renderSlots, scriptWords, videoSummary, wordTarget,
	type VideoRecord, type VideoScene, type VideoScript, type VideoSettings, type VideoStep, type VideoSummary, type VideoTiming,
} from "../core/videos.ts";
import { accumulateJobUsage, piUsageToStep, type JobUsage } from "../core/contracts/jobs.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { keepEdits, writeScript } from "../agent/video/writer.ts";
import { clarityFeedback, reviewClarity } from "../agent/video/clarity.ts";
import { FatalToolError, LayoutCapError, codeScenes, codeScenesInParallel, sceneHeader, writeSharedPart, type CoderTools, type SceneCoderTools, type SharedPart } from "../agent/video/coder.ts";
import { reviewScreenshots } from "../agent/video/reviewer.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import { withStallRetry } from "../agent/video/stall-retry.ts";
import { assertPlainTree, claimVideoFiles, deleteVideo as deleteVideoDir, listVideos, newVideoId, plainFileInside, projectPaths, readPlainFile, readVideo, videoDir, videoFilePath, writeVideo, type ProjectPaths } from "../store/videos.ts";
import { gatherSources, type GatheredSources } from "./video-sources.ts";
import { addCaptions, frameTimes, generateNarration, joinVideo, refreshSceneHeader, runFfmpeg, renderScene } from "./video-media.ts";
import { killTree, runSandboxed, toolsRoot } from "./video-sandbox.ts";
import { videoPython } from "./video-tools.ts";
import { ownSandbox, recheckOwnCopies, VIDEO_ITEMS } from "./own-tools.ts";
import { runtimeStatus } from "./runtime/setup.ts";
import { jobCost } from "./pricing.ts";
import { getVoice } from "./voices.ts";
import { stores } from "./stores.ts";

// Steps leave their results on disk, so a failed, stopped or interrupted video resumes at its step.
// Narration through captions hold one lock across all videos: one CPU-heavy video at a time.

export const PROGRESS = {
	script: "Writing the script",
	clarity: "Checking the script is easy to follow",
	queued: "Waiting for another video to finish",
	narration: "Generating narration",
	code: "Writing animation code",
	codeShared: "Writing the code all scenes share",
	codeScenes: (done: number, n: number) => `Writing animation code: ${done} of ${n} scenes done`,
	codeJoined: "Checking the joined scenes",
	layout: (n: number) => `Checking layout (round ${n} of 6)`,
	render: (done: number, n: number) => `Rendering scenes: ${done} of ${n} done`,
	join: "Joining audio and video",
	captions: "Adding captions",
} as const;

type Role = "teacher" | "pdfReader";
export const CLARITY_READS = 3;

function engineFor(role: Role): PiEngine | undefined {
	const spec = resolveRoleSpec(role, stores.settingsStore.readSettings());
	return spec ? piEngineForSpec(spec, true) : undefined;
}

// globalThis: Next dev gives each route its own module copy.

type Running = { controller: AbortController; children: Set<ChildProcess>; done: Promise<void> };
type Waiter = { id: string; resolve: () => void; reject: (e: Error) => void };
type VideosGlobal = { running: Map<string, Running>; lock: { holder: string | null; waiters: Waiter[] } };
const g = globalThis as typeof globalThis & { __jltVideos?: VideosGlobal };
const V: VideosGlobal = (g.__jltVideos ??= { running: new Map(), lock: { holder: null, waiters: [] } });

type RunCtx = { id: string; signal: AbortSignal; onChild(c: ChildProcess): void };

const read = (id: string) => readVideo(id);
const save = (r: VideoRecord) => writeVideo(r);
function update(id: string, change: (r: VideoRecord) => VideoRecord): VideoRecord | null {
	const r = read(id);
	return r ? save(change(r)) : null;
}

function acquireLock(id: string, signal: AbortSignal): Promise<void> {
	if (V.lock.holder === null || V.lock.holder === id) { V.lock.holder = id; return Promise.resolve(); }
	return new Promise((resolve, reject) => {
		const waiter: Waiter = { id, resolve, reject };
		V.lock.waiters.push(waiter);
		signal.addEventListener("abort", () => {
			V.lock.waiters = V.lock.waiters.filter((w) => w !== waiter);
			reject(new Error("aborted"));
		}, { once: true });
	});
}

function releaseLock(id: string): void {
	V.lock.waiters = V.lock.waiters.filter((w) => w.id !== id);
	if (V.lock.holder !== id) return;
	const next = V.lock.waiters.shift();
	V.lock.holder = next?.id ?? null;
	next?.resolve();
}

function start(id: string, from: VideoStep): void {
	if (V.running.has(id)) return;
	const controller = new AbortController();
	const children = new Set<ChildProcess>();
	const ctx: RunCtx = { id, signal: controller.signal, onChild: (c) => { children.add(c); c.on("close", () => children.delete(c)); } };
	const done = pipeline(ctx, from).finally(() => { releaseLock(id); V.running.delete(id); });
	V.running.set(id, { controller, children, done });
}

/** A video left mid-run by a restart fails at its step, so it can be tried again. */
function reconcile(r: VideoRecord): VideoRecord {
	if ((r.status === "writing" || r.status === "making" || r.status === "queued") && !V.running.has(r.id)) {
		return save({ ...r, status: "failed", progress: undefined, error: { message: "Interrupted. Try again.", step: r.step } });
	}
	return r;
}

export function getVideo(id: string): VideoRecord | null {
	const r = read(id);
	return r ? reconcile(r) : null;
}

export function listVideoSummaries(): VideoSummary[] {
	return listVideos().map((r) => videoSummary(reconcile(r)));
}

export function videoCost(r: Pick<VideoRecord, "usage">): number | null {
	let total: number | null = null;
	for (const u of Object.values(r.usage)) {
		if (!u) continue;
		const c = jobCost({ usage: u });
		if (c !== null) total = (total ?? 0) + c;
	}
	return total;
}

export function createVideo(settings: VideoSettings, o: { parent?: VideoRecord } = {}): VideoRecord {
	const id = newVideoId();
	const now = new Date().toISOString();
	const sources = settings.sources.map((s) => {
		if (s.kind !== "file" || !s.file) return s;
		if (o.parent) copyParentFile(o.parent.id, id, s.file);
		const [claimed] = claimVideoFiles(id, [s.file]);
		return claimed ? { ...s, file: claimed } : null;
	}).filter((s): s is NonNullable<typeof s> => s !== null);
	const title = settings.kind === "short" && settings.concept ? settings.concept : settings.sources[0]?.label ?? "New video";
	// Kept so a later narration can say which voice was deleted.
	const clone = cloneVoiceId(settings.voice);
	const voiceName = clone ? getVoice(clone)?.name ?? settings.voiceName : undefined;
	const r = save({
		version: 1, id, title, kind: settings.kind, createdAt: now, updatedAt: now,
		settings: { ...settings, sources, voiceName }, status: "writing", step: "sources", progress: PROGRESS.script, steps: {}, usage: {},
		...(o.parent ? { parent: o.parent.id } : {}),
	});
	start(id, "sources");
	return r;
}

function copyParentFile(parentId: string, id: string, file: NonNullable<VideoSettings["sources"][number]["file"]>) {
	const from = videoFilePath(file, parentId);
	if (!from) return;
	const to = path.join(/* turbopackIgnore: true */ videoDir(id), "sources", file.id, path.basename(from));
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.copyFileSync(from, to);
}

export function makeShortFrom(id: string): VideoRecord | { error: string } | null {
	const parent = read(id);
	if (!parent) return null;
	const clone = cloneVoiceId(parent.settings.voice);
	if (clone && !getVoice(clone)) return { error: deletedVoiceMessage(parent.settings.voiceName) };
	return createVideo({ ...parent.settings, kind: "short", minutes: 1, concept: parent.title }, { parent });
}

// Edited lines are kept through later rewrites.
export function updateScript(id: string, edits: { key: string; text: string }[]): VideoRecord | null {
	return update(id, (r) => {
		if (!r.script || r.status !== "review") return r;
		const byKey = new Map(edits.map((e) => [e.key, e.text.trim()]));
		return { ...r, script: { ...r.script, scenes: r.script.scenes.map((sc) => ({ ...sc, segments: sc.segments.map((sg) => (byKey.has(sg.key) && byKey.get(sg.key) !== sg.text ? { ...sg, text: byKey.get(sg.key)!, edited: true } : sg)) })) } };
	});
}

const pendingFeedback = new Map<string, string>();

export function reviseScript(id: string, feedback: string): VideoRecord | null {
	const r = read(id);
	if (!r || r.status !== "review" || V.running.has(id)) return r;
	pendingFeedback.set(id, feedback.trim().slice(0, 2000));
	const next = save({ ...r, status: "writing", step: "script", progress: PROGRESS.script, error: undefined });
	start(id, "script");
	return next;
}

export function approveVideo(id: string): VideoRecord | null {
	const r = read(id);
	if (!r || r.status !== "review" || !r.script || V.running.has(id)) return r;
	const next = save({ ...r, status: "making", step: "narration", progress: undefined, steps: { ...r.steps, review: { startedAt: r.steps.review?.startedAt ?? new Date().toISOString(), endedAt: new Date().toISOString() } } });
	start(id, "narration");
	return next;
}

export function stopVideo(id: string): VideoRecord | null {
	const running = V.running.get(id);
	if (running) {
		running.controller.abort();
		for (const c of running.children) killTree(c);
	}
	return read(id);
}

export function retryVideo(id: string): VideoRecord | null {
	const r = getVideo(id);
	if (!r || (r.status !== "failed" && r.status !== "stopped") || V.running.has(id)) return r;
	let from: VideoStep = r.error?.step ?? r.step;
	if (from === "layout") from = "code"; // a fresh round budget
	if (from === "review") return save({ ...r, status: "review", error: undefined, progress: undefined });
	const next = save({ ...r, status: from === "sources" || from === "script" ? "writing" : "making", error: undefined, layoutRounds: 0 });
	start(id, from);
	return next;
}

export function deleteVideo(id: string): boolean {
	stopVideo(id);
	return deleteVideoDir(id);
}

const usageInto = (id: string, phase: keyof VideoRecord["usage"], role: string = phase) => (usage: Usage, model: string, ms: number, part?: string) => {
	const timing: VideoTiming = {
		at: new Date().toISOString(), ms, what: role, model, ...(part ? { part } : {}),
		tokens: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite },
	};
	update(id, (r) => ({
		...r,
		usage: { ...r.usage, [phase]: accumulateJobUsage(r.usage[phase] as JobUsage | undefined, model, piUsageToStep(usage)) },
		models: { ...r.models, [phase]: model },
		timings: [...(r.timings ?? []), timing],
	}));
};

const rejectedInto = (id: string) => (problem: string) => {
	const timing: VideoTiming = { at: new Date().toISOString(), ms: 0, what: "script_rejected", error: problem.slice(-1000) };
	update(id, (r) => ({ ...r, timings: [...(r.timings ?? []), timing] }));
};

async function timed<T>(id: string, what: string, part: string | undefined, run: () => Promise<T>): Promise<T> {
	const started = Date.now();
	let error: string | undefined;
	try {
		return await run();
	} catch (e) {
		error = (e instanceof Error ? e.message : String(e)).slice(-1000);
		throw e;
	} finally {
		const timing: VideoTiming = { at: new Date().toISOString(), ms: Date.now() - started, what, ...(part ? { part } : {}), ...(error ? { error } : {}) };
		update(id, (r) => ({ ...r, timings: [...(r.timings ?? []), timing] }));
	}
}

function begin(id: string, step: VideoStep, progress?: string): VideoRecord | null {
	return update(id, (r) => ({ ...r, step, progress, steps: { ...r.steps, [step]: { startedAt: new Date().toISOString() } } }));
}
function end(id: string, step: VideoStep): void {
	update(id, (r) => ({ ...r, steps: { ...r.steps, [step]: { ...(r.steps[step] ?? { startedAt: new Date().toISOString() }), endedAt: new Date().toISOString() } } }));
}

const sourcesFile = (id: string) => path.join(/* turbopackIgnore: true */ videoDir(id), "intermediate", "sources.json");
function readSources(id: string): GatheredSources | null {
	try { return JSON.parse(readPlainFile(sourcesFile(id), path.dirname(sourcesFile(id)))) as GatheredSources; } catch { return null; }
}

// The sandbox could have planted a link here, so remove whatever is there before writing.
function writeFresh(file: string, data: string | Uint8Array): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.rmSync(file, { force: true });
	fs.writeFileSync(file, data, { flag: "wx" });
}

// Written before every coder run because narration clears the folder.
function writeLegend(paths: ProjectPaths, script: VideoScript | undefined): void {
	assertPlainTree(paths.intermediate);
	writeFresh(path.join(path.dirname(paths.durations), "legend.json"), JSON.stringify(script?.legend ?? []));
}

export function audioSeconds(durations: unknown, script: Pick<VideoScript, "scenes">): number {
	const d = (durations ?? {}) as Record<string, { scene_duration?: number }>;
	return script.scenes.reduce((s, sc) => s + (d[sc.name]?.scene_duration ?? 0), 0);
}

export function offTarget(seconds: number, settings: VideoSettings): boolean {
	if (settings.kind === "short") return seconds >= 60 || seconds < 48;
	const target = settings.minutes * 60;
	return Math.abs(seconds - target) / target > 0.15;
}

async function pipeline(ctx: RunCtx, from: VideoStep): Promise<void> {
	const { id } = ctx;
	const steps = VIDEO_STEPS.slice(VIDEO_STEPS.indexOf(from));
	let current: VideoStep = from;
	try {
		if (!runtimeStatus().supported) throw new Error("Videos need a Mac with Apple silicon.");
		// Fail now with a clear reason rather than a cryptic render error later.
		const broken = await recheckOwnCopies(VIDEO_ITEMS);
		if (broken.length) throw new Error(broken.join("\n"));
		const tools = runtimeStatus();
		if (!tools.ready.videos) throw new Error(`Setting up… (${tools.percent.videos}%)`);
		const main = () => { const e = engineFor("teacher"); if (!e) throw new Error("Set a Main model in Settings → Models."); return withStallRetry(e); };
		let record = read(id)!;
		const runPython = (paths: ProjectPaths) => async (code: string) => {
			fs.mkdirSync(paths.intermediate, { recursive: true });
			const r = await timed(id, "run_python", undefined, () => runSandboxed([videoPython(), "-c", code], { cwd: paths.intermediate, writeDir: paths.intermediate, timeoutMs: 30_000, signal: ctx.signal, onChild: ctx.onChild, ...ownSandbox() }));
			return `${r.stdout}${r.stderr ? `\n${r.stderr.slice(-3000)}` : ""}${r.timedOut ? "\n(timed out after 30 s)" : ""}`;
		};
		let durations: unknown = null;
		// The shared part of a parallel run, written while the narration is made.
		let sharing: { done: Promise<SharedPart | null>; stop: AbortController } | null = null;
		const stopSharing = () => { sharing?.stop.abort(); sharing = null; };
		ctx.signal.addEventListener("abort", stopSharing, { once: true });

		for (const step of steps) {
			current = step;
			if (ctx.signal.aborted) throw new Error("aborted");
			record = read(id)!;
			const paths = projectPaths(id, record.script?.slug ?? "video");

			if (step === "sources") {
				begin(id, step, PROGRESS.script);
				const gathered = await gatherSources(record);
				writeFresh(sourcesFile(id), JSON.stringify(gathered));
				end(id, step);
			} else if (step === "script") {
				begin(id, step, PROGRESS.script);
				update(id, (r) => ({ ...r, status: "writing" }));
				const feedback = pendingFeedback.get(id);
				pendingFeedback.delete(id);
				// The learner's other videos, so this one takes a different route and example.
				const earlier = earlierVideos(record, listVideos());
				const write = async (fb: string | undefined, previous: VideoScript | undefined, patch = false) => keepEdits(await writeScript({
					settings: record.settings, sources: readSources(id) ?? { text: [], claims: [], assets: [] }, target: wordTarget(record.settings),
					...(fb ? { feedback: fb } : {}), ...(previous ? { previous } : {}), earlier, patch,
					runPython: runPython(projectPaths(id, "video")), engine: main(), signal: ctx.signal, onStep: usageInto(id, "writer"), onRejected: rejectedInto(id),
				}), previous);
				let next = await write(feedback, record.script);
				// A rewrite can come out worse, so the clearest version read so far is the one that goes on.
				let best = { script: next, problems: Number.POSITIVE_INFINITY };
				for (let round = 1; round <= CLARITY_READS; round++) {
					update(id, (r) => ({ ...r, progress: PROGRESS.clarity }));
					const problems = await reviewClarity({ script: next, kind: record.settings.kind, engine: main(), signal: ctx.signal, onStep: usageInto(id, "writer", "clarity") });
					if (problems.length < best.problems) best = { script: next, problems: problems.length };
					if (problems.length === 0 || round === CLARITY_READS) break;
					update(id, (r) => ({ ...r, progress: PROGRESS.script }));
					next = await write(clarityFeedback(problems), next, true);
				}
				next = best.script;
				update(id, (r) => ({ ...r, title: next.title, script: next }));
				end(id, step);
				if (record.settings.review) {
					update(id, (r) => ({ ...r, status: "review", step: "review", progress: undefined, steps: { ...r.steps, review: { startedAt: new Date().toISOString() } } }));
					return;
				}
			} else if (step === "review") {
				continue; // reached only without review; approval starts at narration
			} else if (step === "narration") {
				if (V.lock.holder !== id) update(id, (r) => ({ ...r, status: "queued", step: "narration", progress: PROGRESS.queued }));
				await acquireLock(id, ctx.signal);
				update(id, (r) => ({ ...r, status: "making" }));
				begin(id, step, PROGRESS.narration);
				assertPlainTree(paths.intermediate);
				const narrating = narrate(ctx, read(id)!, paths);
				if (parallelCoding(read(id)!)) {
					// Narration empties the audio folder before its first await, so the legend written now stays.
					const stop = new AbortController();
					const signal = AbortSignal.any([ctx.signal, stop.signal]);
					const r = read(id)!;
					writeLegend(paths, r.script);
					const done = writeSharedPart({
						record: r, paths, durations: null, tools: makeCoderTools(r, paths, ctx), toolsRoot: toolsRoot(), engine: main(), signal, onStep: usageInto(id, "coder"),
					}).catch(() => null); // the code step writes it again
					sharing = { done, stop };
				}
				try {
					durations = await narrating;
				} catch (e) {
					stopSharing();
					throw e;
				}
				if (!record.settings.review && offTarget(audioSeconds(durations, read(id)!.script!), record.settings)) {
					const script = read(id)!.script!;
					const measuredWpm = scriptWords(script) / (audioSeconds(durations, script) / 60);
					stopSharing();
					update(id, (r) => ({ ...r, progress: PROGRESS.script }));
					const next = keepEdits(await writeScript({
						settings: record.settings, sources: readSources(id) ?? { text: [], claims: [], assets: [] }, target: record.settings.kind === "short" ? shortRewriteTarget(measuredWpm) : wordTarget(record.settings),
						previous: script, measuredWpm, runPython: runPython(paths), engine: main(), signal: ctx.signal, onStep: usageInto(id, "writer"),
					}), script);
					update(id, (r) => ({ ...r, script: next, progress: PROGRESS.narration }));
					durations = await narrate(ctx, read(id)!, paths);
				}
				end(id, step);
			} else if (step === "code" || step === "layout") {
				if (step === "layout") continue; // the coder's loop covers both
				await holdLock(ctx, step);
				durations ??= readDurations(paths);
				begin(id, "code", PROGRESS.code);
				writeLegend(paths, read(id)!.script);
				const coding = read(id)!;
				const o = {
					record: coding, paths, durations, tools: makeCoderTools(coding, paths, ctx), toolsRoot: toolsRoot(),
					engine: main(), signal: ctx.signal, onStep: usageInto(id, "coder"),
					onRound: (n: number) => { current = "layout"; update(id, (r) => ({ ...r, step: "layout", progress: PROGRESS.layout(n + 1 > 6 ? 6 : n + 1), layoutRounds: n })); },
				};
				const scenes = coding.script!.scenes.length;
				const parallel = parallelCoding(coding);
				const shared = parallel && sharing ? await sharing.done : null;
				sharing = null;
				try {
					await (parallel
						? codeScenesInParallel({
							...o, parts: sceneCoderTools(coding, paths, ctx), ...(shared ? { shared } : {}),
							onStage: (s) => update(id, (r) => ({ ...r, progress: s === "shared" ? PROGRESS.codeShared : s === "joined" ? PROGRESS.codeJoined : PROGRESS.codeScenes(s, scenes) })),
						})
						: codeScenes(o));
				} catch (e) {
					if (e instanceof LayoutCapError) current = "layout";
					throw e;
				}
				end(id, "code");
				end(id, "layout");
			} else if (step === "render") {
				await holdLock(ctx, step);
				const scenes = read(id)!.script!.scenes;
				begin(id, step);
				// Several scenes render at once, each in its own Manim folder. A scene that
				// fails waits: the coder repairs one at a time, after the others finish,
				// because every scene lives in one code file.
				let done = 0;
				const progress = () => update(id, (r) => ({ ...r, progress: PROGRESS.render(done, scenes.length) }));
				const renderOne = (name: string) => timed(id, "render", name, () => renderScene(name, paths, record.settings, { signal: ctx.signal, onChild: ctx.onChild, own: true }));
				const failed = new Map<string, unknown>();
				progress();
				seedRenderCaches(paths, scenes.map((sc) => sc.name));
				await inParallel(scenes, renderSlots(os.availableParallelism(), os.totalmem()), async (sc) => {
					try {
						await renderOne(sc.name);
						done++;
						progress();
					} catch (e) {
						if (ctx.signal.aborted) throw e;
						failed.set(sc.name, e);
					}
				});
				for (const sc of scenes) {
					if (!failed.has(sc.name)) continue;
					let error = failed.get(sc.name);
					for (let attempt = 0; ; attempt++) {
						if (attempt >= 2) throw error;
						durations ??= readDurations(paths);
						writeLegend(paths, read(id)!.script);
						await codeScenes({
							record: read(id)!, paths, durations, repair: { scene: sc.name, error: error instanceof Error ? error.message : String(error) },
							tools: makeCoderTools(read(id)!, paths, ctx), toolsRoot: toolsRoot(), engine: main(), signal: ctx.signal, onStep: usageInto(id, "coder"),
						});
						try {
							await renderOne(sc.name);
							done++;
							progress();
							break;
						} catch (e) {
							if (ctx.signal.aborted) throw e;
							error = e;
						}
					}
				}
				end(id, step);
			} else if (step === "join") {
				await holdLock(ctx, step);
				begin(id, step, PROGRESS.join);
				assertPlainTree(paths.intermediate);
				const joined = await joinVideo(read(id)!.script!.scenes.map((s) => s.name), paths, record.settings, { signal: ctx.signal, onChild: ctx.onChild });
				update(id, (r) => ({ ...r, outputs: { ...r.outputs, video: joined.video, ...(joined.cover ? { cover: joined.cover } : {}) } }));
				end(id, step);
			} else if (step === "captions") {
				await holdLock(ctx, step);
				begin(id, step, PROGRESS.captions);
				assertPlainTree(paths.intermediate);
				const cap = await addCaptions(paths, record.settings, { signal: ctx.signal, onChild: ctx.onChild, video: read(id)!.outputs?.video });
				durations ??= readDurations(paths);
				const script = read(id)!.script!;
				update(id, (r) => ({
					...r, status: "ready", progress: undefined, error: undefined,
					outputs: { ...r.outputs, srt: cap.srt, captioned: cap.captioned },
					chapters: chaptersFrom(durations, script),
					durationSeconds: Math.round(audioSeconds(durations, script) * 10) / 10,
				}));
				end(id, step);
			}
		}
	} catch (error) {
		const stopped = ctx.signal.aborted;
		const message = error instanceof Error ? error.message : String(error);
		update(id, (r) => ({ ...r, status: stopped ? "stopped" : "failed", step: current, progress: undefined, ...(stopped ? { error: undefined } : { error: { message, step: current } }) }));
	}
}

/** Full videos with more than one scene are coded in parallel unless the learner turned it off. */
function parallelCoding(r: VideoRecord): boolean {
	return r.kind === "full" && (r.script?.scenes.length ?? 0) > 1 && stores.settingsStore.readSettings()?.videos?.parallelScenes !== false;
}

// A resumed video may start after narration, so later steps take the lock too.
async function holdLock(ctx: RunCtx, step: VideoStep) {
	if (V.lock.holder === ctx.id) return;
	update(ctx.id, (r) => ({ ...r, status: "queued", step, progress: PROGRESS.queued }));
	await acquireLock(ctx.id, ctx.signal);
	update(ctx.id, (r) => ({ ...r, status: "making" }));
}

// The layout check already compiled every formula and text into media/: each scene's own Manim folder starts
// from a copy, so its render doesn't run LaTeX again. No links, because the copy runs outside the sandbox.
function seedRenderCaches(paths: ProjectPaths, scenes: string[]): void {
	for (const name of scenes) seedTexCache(paths, path.join(paths.intermediate, "media", "scenes", name));
}

function seedTexCache(paths: ProjectPaths, mediaDir: string): void {
	assertPlainTree(paths.intermediate);
	const media = path.join(paths.intermediate, "media");
	for (const cache of ["Tex", "texts"]) {
		const from = path.join(media, cache);
		const to = path.join(mediaDir, cache);
		if (!fs.existsSync(from) || fs.existsSync(to)) continue;
		fs.cpSync(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
	}
}

function readDurations(paths: ProjectPaths): unknown {
	try { return JSON.parse(readPlainFile(paths.durations, paths.intermediate)) as unknown; } catch { return {}; }
}

async function narrate(ctx: RunCtx, r: VideoRecord, paths: ProjectPaths): Promise<unknown> {
	const durations = await timed(r.id, "narration", undefined, () => generateNarration(r.script!, paths, r.settings, { signal: ctx.signal, onChild: ctx.onChild }));
	if (!fs.existsSync(paths.durations)) writeFresh(paths.durations, JSON.stringify(durations));
	return durations;
}

// The model's scene code can write the review folder, so frames.json is untrusted.
const FRAMES_MAX_BYTES = 2 * 1024 * 1024;
const FRAMES_MAX = 1000;
const NOTE_NARRATION_MAX = 600;
const NAME = /^[A-Za-z0-9_]{1,128}$/;
const PNG_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}\.png$/;

type Word = { t: number; text: string };

// Word time = segment start (earlier segments plus their pauses) + sentence start + word start.
function sceneWords(durations: unknown, scene: VideoScene): Word[] {
	const d = (durations ?? {}) as Record<string, { segments?: Record<string, { duration?: unknown; sentences?: unknown }> } | undefined> & { meta?: { segment_gap?: unknown } };
	const gap = typeof d.meta?.segment_gap === "number" ? d.meta.segment_gap : 0.5;
	const timing = d[scene.name];
	const out: Word[] = [];
	let start = 0;
	scene.segments.forEach((sg, i) => {
		if (i > 0) start += gap;
		const seg = timing?.segments?.[sg.key];
		for (const s of Array.isArray(seg?.sentences) ? seg.sentences as { start?: unknown; words?: unknown }[] : []) {
			if (typeof s?.start !== "number" || !Array.isArray(s.words)) continue;
			for (const w of s.words as { text?: unknown; start?: unknown }[]) {
				if (typeof w?.text === "string" && typeof w.start === "number") out.push({ t: start + s.start + w.start, text: w.text });
			}
		}
		start += typeof seg?.duration === "number" ? seg.duration : 0;
	});
	return out;
}

// frames.json: {frames: [{file, scene, seg, cue, from, to}]}, from/to in seconds of the scene.
// Entries that don't check out are dropped.
export function beatFrames(review: string, script: Pick<VideoScript, "scenes">, durations: unknown): { png: string; note: string }[] {
	const file = plainFileInside(path.join(review, "frames.json"), review);
	if (!file) return [];
	let raw: unknown;
	try {
		if (fs.statSync(file).size > FRAMES_MAX_BYTES) return [];
		raw = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch { return []; }
	const list = (raw as { frames?: unknown } | null)?.frames;
	if (!Array.isArray(list)) return [];
	const words = new Map<string, Word[]>();
	const seen = new Set<string>();
	const out: { png: string; note: string }[] = [];
	for (const f of list.slice(0, FRAMES_MAX) as Record<string, unknown>[]) {
		if (!f || typeof f !== "object") continue;
		const { file: name, scene: sceneName, seg, cue, from, to } = f;
		if (typeof name !== "string" || !PNG_NAME.test(name) || path.basename(name) !== name || seen.has(name)) continue;
		if (typeof sceneName !== "string" || !NAME.test(sceneName) || typeof seg !== "string" || !NAME.test(seg)) continue;
		if (cue !== undefined && cue !== null && (typeof cue !== "string" || !/^[A-Z0-9_]{0,64}$/.test(cue))) continue;
		if (typeof from !== "number" || typeof to !== "number" || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from || to > 86_400) continue;
		const scene = script.scenes.find((sc) => sc.name === sceneName);
		const segment = scene?.segments.find((sg) => sg.key === seg);
		if (!scene || !segment) continue;
		const png = plainFileInside(path.join(review, name), review);
		if (!png) continue;
		seen.add(name);
		if (!words.has(scene.name)) words.set(scene.name, sceneWords(durations, scene));
		let spoken = words.get(scene.name)!.filter((w) => w.t >= from && w.t < to).map((w) => w.text).join(" ").replace(/\s+([,.;:!?…])/g, "$1").trim();
		if (spoken.length > NOTE_NARRATION_MAX) spoken = `${spoken.slice(0, NOTE_NARRATION_MAX)}…`;
		const show = cue ? segment.beats.find((b) => b.cue === cue)?.show : undefined;
		out.push({
			png: path.join(review, name),
			note: `${seg}${cue ? ` {${cue}}` : ""} (${from.toFixed(1)}–${to.toFixed(1)} s). Narration: ${spoken ? `"${spoken}"` : "(silence)"}.${show ? ` Planned: ${show}` : ""}`,
		});
	}
	return out;
}

// `part`: one scene's own file in parallel coding, checked alone in its own Manim folder.
function makeCoderTools(record: VideoRecord, paths: ProjectPaths, ctx: RunCtx, part?: { name: string; signal: AbortSignal }): CoderTools {
	const codeFile = part ? path.join(paths.src, "parts", `${part.name}.py`) : paths.sceneFile;
	const sandbox = async (args: string[], timeoutMs: number) => {
		fs.mkdirSync(paths.intermediate, { recursive: true });
		const r = await runSandboxed(args, { cwd: paths.intermediate, writeDir: paths.intermediate, timeoutMs, signal: part?.signal ?? ctx.signal, onChild: ctx.onChild, ...ownSandbox() });
		// A refusal is the profile's problem, not the scene's: stop with the path instead of burning layout rounds.
		if (r.denied.length) throw new FatalToolError(`the sandbox blocked ${r.denied[0]}`);
		return r;
	};
	const validator = path.join(toolsRoot(), "video_utils", "validate_scenes.py");
	const partMedia = part ? path.join("media", "parts", part.name) : null;
	const mediaArgs = partMedia ? ["--media-dir", partMedia] : [];
	// The validator saves screenshots in review/<file name> two folders above the file it checks.
	const review = part ? path.join(path.dirname(path.dirname(codeFile)), "review", path.basename(codeFile, ".py")) : paths.review;
	// A check renders in its own Manim folder, seeded with the LaTeX the validator compiled, so checks run at once.
	const check = async (scene: string): Promise<{ ok: boolean; error?: string }> => {
		const mediaDir = partMedia ?? path.join("media", "checks", scene);
		if (!partMedia) seedTexCache(paths, path.join(paths.intermediate, mediaDir));
		try {
			await timed(record.id, "render_check", scene, () => renderScene(scene, paths, record.settings, { signal: part?.signal ?? ctx.signal, onChild: ctx.onChild, quality: "-ql", file: codeFile, mediaDir }));
			return { ok: true };
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (/the sandbox blocked/.test(message)) throw new FatalToolError(message);
			return { ok: false, error: message };
		}
	};
	const rel = (p: string) => path.relative(paths.intermediate, p);
	let figure = 0;
	// For scenes with few fill() calls (shorts): frames at every cue and segment end, from a quick render.
	const cueFrames = async (): Promise<string[]> => {
		const durations = readDurations(paths);
		const out: string[] = [];
		fs.mkdirSync(paths.review, { recursive: true });
		for (const sc of record.script?.scenes ?? []) {
			const mp4 = await renderScene(sc.name, paths, record.settings, { signal: ctx.signal, onChild: ctx.onChild, quality: "-ql" });
			assertPlainTree(paths.intermediate);
			for (const t of frameTimes(durations, sc)) {
				const png = path.join(paths.review, `${sc.name}_t${t.toFixed(2)}.png`);
				fs.rmSync(png, { force: true });
				const r = await runFfmpeg(["-y", "-ss", String(t), "-i", mp4, "-frames:v", "1", png], { signal: ctx.signal, onChild: ctx.onChild, timeoutMs: 60_000 });
				if (r.code === 0 && fs.existsSync(png)) out.push(png);
			}
		}
		return out;
	};
	return {
		writeSceneFile: async (code) => writeFresh(codeFile, code),
		readSceneFile: async () => (fs.existsSync(codeFile) ? fs.readFileSync(codeFile, "utf8") : null),
		listAssets: async () => {
			const out: string[] = [];
			const walk = (dir: string) => {
				let names: string[] = [];
				try { names = fs.readdirSync(dir); } catch { return; }
				for (const n of names) {
					const p = path.join(dir, n);
					if (fs.statSync(p).isDirectory()) walk(p);
					else if (/\.(png|jpe?g)$/i.test(n)) out.push(rel(p));
				}
			};
			walk(path.join(paths.src, "assets"));
			return out.slice(0, 400);
		},
		cropPdfFigure: async (file, page, clip) => {
			const source = record.settings.sources.find((s) => s.file?.name === file && s.file.kind === "pdf")?.file;
			const pdf = source ? videoFilePath(source, record.id) : null;
			if (!pdf) throw new Error(`No source PDF named ${file}.`);
			const [png] = await getHeadless().renderPdfPages(pdf, [page], { dpi: 288, crop: clip });
			if (!png) throw new Error(`Couldn't render page ${page}.`);
			const out = path.join(paths.assets, `${part ? `${part.name}_` : ""}fig${++figure}.png`);
			writeFresh(out, png.png);
			return rel(out);
		},
		validate: async () => {
			if (!part) refreshSceneHeader(paths, record.kind);
			const r = await timed(record.id, "validate", part?.name, () => sandbox([videoPython(), validator, codeFile, ...mediaArgs], 10 * 60_000));
			const total = /TOTAL:\s*(\d+)\s+issues/.exec(r.stdout);
			if (total) return { issues: Number(total[1]), report: r.stdout };
			return { issues: 1, report: `The scene file didn't load:\n${r.stderr.slice(-4000)}` };
		},
		screenshots: async () => {
			fs.rmSync(review, { recursive: true, force: true });
			if (!part) refreshSceneHeader(paths, record.kind);
			const r = await timed(record.id, "screenshots", part?.name, () => sandbox([videoPython(), validator, codeFile, "--screenshots", ...mediaArgs], 15 * 60_000));
			if (r.code !== 0) return `Screenshots failed: ${r.stderr.trim().split("\n").at(-1) ?? ""}`;
			assertPlainTree(paths.intermediate);
			const noted = record.script ? beatFrames(review, record.script, readDurations(paths)) : [];
			const claimed = new Set(noted.map((f) => f.png));
			let pngs: string[] = [];
			try { pngs = fs.readdirSync(review).filter((n) => n.endsWith(".png")).sort().map((n) => path.join(review, n)).filter((p) => !claimed.has(p)); } catch { /* none */ }
			let frames: (string | { png: string; note: string })[] = [...noted, ...pngs];
			if (frames.length === 0 && !part) frames = await timed(record.id, "cue_frames", undefined, cueFrames);
			const vision = engineFor("pdfReader");
			if (!vision || !vision.model.input.includes("image")) return `${frames.length} screenshots captured; no Vision model that reads images is set, so nobody reviewed them.`;
			return reviewScreenshots(frames, { engine: withStallRetry(vision), kind: record.kind, legend: record.script?.legend, signal: ctx.signal, onStep: usageInto(record.id, "reviewer") });
		},
		loadCheck: async (code) => {
			const header = sceneHeader({ toolsRoot: toolsRoot(), durations: paths.durations, kind: record.kind });
			// Code runs from a file, so its traceback shows the failing lines.
			const shared = path.join(paths.src, "parts", "shared.py");
			if (code) writeFresh(shared, `${header}${code}`);
			const r = await timed(record.id, "load_check", part?.name, () => sandbox([videoPython(), ...(code ? [shared] : ["-c", header])], 2 * 60_000));
			if (r.code === 0) return null;
			if (r.timedOut) return code ? "it ran past 2 minutes" : "loading the scene header timed out";
			const lines = r.stderr.trim().split("\n");
			return (code ? lines.slice(-15).join("\n") : lines.at(-1)) || `python exited with code ${r.code}`;
		},
		renderCheck: check,
		renderChecks: async (scenes) => {
			const failed: { scene: string; error: string }[] = [];
			await inParallel(scenes, renderSlots(os.availableParallelism(), os.totalmem()), async (scene) => {
				const r = await check(scene);
				if (!r.ok) failed.push({ scene, error: r.error ?? "" });
			});
			return scenes.flatMap((scene) => failed.filter((f) => f.scene === scene));
		},
	};
}

// Parallel coding: each scene's file and Manim folder stay apart until the join, which keeps the LaTeX they compiled.
function sceneCoderTools(record: VideoRecord, paths: ProjectPaths, ctx: RunCtx): SceneCoderTools {
	const parts = path.join(paths.src, "parts");
	const media = path.join(paths.intermediate, "media");
	fs.rmSync(parts, { recursive: true, force: true });
	fs.rmSync(path.join(media, "parts"), { recursive: true, force: true });
	return {
		scene: (name, signal) => makeCoderTools(record, paths, ctx, { name, signal }),
		join: async (code) => {
			writeFresh(paths.sceneFile, code);
			assertPlainTree(paths.intermediate);
			let names: string[] = [];
			try { names = fs.readdirSync(path.join(media, "parts")); } catch { /* none */ }
			for (const name of names) for (const cache of ["Tex", "texts"]) {
				const from = path.join(media, "parts", name, cache);
				if (fs.existsSync(from)) fs.cpSync(from, path.join(media, cache), { recursive: true, force: false, mode: fs.constants.COPYFILE_FICLONE });
			}
			fs.rmSync(path.join(media, "parts"), { recursive: true, force: true });
			fs.rmSync(parts, { recursive: true, force: true });
		},
	};
}

// cost is null when unpriced.
export function videoUsage(): { id: string; title: string; at: string; cost: number | null; tokens: number }[] {
	return listVideos().map((r) => {
		let tokens = 0;
		for (const u of Object.values(r.usage)) if (u) tokens += (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
		return { id: r.id, title: r.title, at: r.updatedAt, cost: videoCost(r), tokens };
	});
}
