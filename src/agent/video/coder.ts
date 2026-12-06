import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { promptFor, readPrompt } from "./prompt-files.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { toToolResult } from "../tool-execute.ts";
import { LAYOUT_ROUNDS, PAUSE_CUE, PAUSE_SECONDS, VIDEO_FPS, inParallel, segmentCues, type ProjectPaths, type VideoKind, type VideoRecord, type VideoScene, type VideoSegment } from "../../core/videos.ts";

type ParallelRole = "The shared part" | "One scene" | "The joined file";

// Parallel runs add their role's section of coder-parallel.md.
export function coderSystem(kind: VideoKind, role?: ParallelRole): string {
	const base = promptFor("coder.md", kind);
	if (!role) return base;
	const section = readPrompt("coder-parallel.md").split(/^# /m).find((s) => s.startsWith(`${role}\n`))!;
	return `${base}\n\n${section.slice(role.length + 1).trim()}`;
}

export class LayoutCapError extends Error {
	constructor(rounds: number, scene?: string) { super(`${scene ? `${scene}: ` : ""}The layout check still found overlaps after ${rounds} rounds.`); }
}

/** A tool failure the coder can't fix (the sandbox refused something): stops the run at once. */
export class FatalToolError extends Error {}

export interface CoderTools {
	writeSceneFile(code: string): Promise<void>;
	// Includes the header; null before the first write.
	readSceneFile(): Promise<string | null>;
	listAssets(): Promise<string[]>;
	cropPdfFigure(file: string, page: number, clip: { x: number; y: number; width: number; height: number }): Promise<string>;
	validate(): Promise<{ issues: number; report: string }>;
	/** Runs the validator's --screenshots and returns the reviewer's findings. */
	screenshots(): Promise<string>;
	renderCheck(scene: string): Promise<{ ok: boolean; error?: string }>;
	/** Low-resolution renders of these scenes, several at once; the ones that failed, with their errors. */
	renderChecks(scenes: string[]): Promise<{ scene: string; error: string }[]>;
	// null when the header (and `code` after it) runs, else the Python error.
	loadCheck(code?: string): Promise<string | null>;
}

/** Parallel scenes: each scene has its own file until all are joined. */
export interface SceneCoderTools {
	/** Tools on one scene's file (the header, the shared part and that scene), checked alone; `signal` stops its runs. */
	scene(name: string, signal: AbortSignal): CoderTools;
	/** Writes the joined scene file and keeps what the scenes' checks compiled. */
	join(code: string): Promise<void>;
}

// The beat API's names win over the helpers'.
export function sceneHeader(o: { toolsRoot: string; durations: string; kind: VideoKind }): string {
	return [
		"import sys, os",
		`sys.path.insert(0, ${JSON.stringify(o.toolsRoot)})`,
		"from pathlib import Path",
		"from video_utils.manim_helpers import *",
		"from video_utils.manim_helpers import make_sync_helpers",
		"from video_utils.beats import *",
		...(o.kind === "short" ? ["vertical()"] : []),
		"",
		`DURATIONS_FILE = Path(${JSON.stringify(o.durations)})`,
		"seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)",
		"use_durations(DURATIONS_FILE)",
		'LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))',
		"",
		"",
	].join("\n");
}

const STR = String.raw`"(?:[^"\\\n]|\\.)*"`;
export const HEADER_BLOCK = new RegExp([
	String.raw`^import sys, os\n`,
	String.raw`sys\.path\.insert\(0, ${STR}\)\n`,
	String.raw`from pathlib import Path\n`,
	String.raw`from video_utils\.manim_helpers import \*\n`,
	String.raw`from video_utils\.manim_helpers import make_sync_helpers\n`,
	String.raw`from video_utils\.beats import \*\n`,
	String.raw`(?:vertical\(\)\n)?`,
	String.raw`\n`,
	String.raw`DURATIONS_FILE = Path\(${STR}\)\n`,
	String.raw`seg_dur, cue_t, until, sync, fill = make_sync_helpers\(DURATIONS_FILE\)\n`,
	String.raw`use_durations\(DURATIONS_FILE\)\n`,
	String.raw`LEGEND = load_legend\(DURATIONS_FILE\.with_name\("legend\.json"\)\)\n`,
	String.raw`(?:[ \t]*\n)*`,
].join(""));

type SegmentTiming = { duration?: number; cues?: Record<string, number> };
type Timing = Record<string, { scene_duration?: number; segments?: Record<string, SegmentTiming> }>;

// Times are seconds from the segment's start. After a learner's edit a beat can lose its cue, and a cue can be new.
function beatLines(sg: VideoSegment, st: SegmentTiming | undefined): string[] {
	const beats = sg.beats;
	const cues = segmentCues(sg.text);
	const byCue = new Map(beats.map((b) => [b.cue, b]));
	const at = (cue: string) => (typeof st?.cues?.[cue] === "number" ? ` at ${st.cues[cue]} s` : "");
	const lines = cues.map((cue) => {
		const b = byCue.get(cue);
		const hold = cue === PAUSE_CUE ? ` (a silent hold of ${PAUSE_SECONDS} s)` : "";
		return `{${cue}}${at(cue)}${hold}: ${b ? b.show : "(no planned beat: the learner added this cue; show what the narration names there)"}`;
	});
	for (const b of beats) if (!cues.includes(b.cue)) lines.push(`{${b.cue}} (cue removed by the learner's edit — skip)`);
	return lines;
}

export function coderPrompt(o: { record: VideoRecord; durations: unknown; repair?: { scene: string; error: string } }): string {
	const script = o.record.script!;
	const t = (o.durations ?? {}) as Timing;
	const parts: string[] = [];
	parts.push(o.record.kind === "short"
		? "A vertical short: 1080×1920 at 30 fps (vertical() is already called). Captions are burned in."
		: `A full landscape video: 1920×1080 at ${VIDEO_FPS} fps. Captions are burned in at the bottom: keep everything above y ≈ −2.9.`);
	if (script.legend?.length) {
		const example = JSON.stringify(script.legend[0]!.name);
		parts.push(`THE COLOUR LEGEND (use LEGEND[${example}] and so on: each keeps its colour for the whole video)\n${script.legend.map((e) => `${e.name}: ${e.color} (${e.meaning})`).join("\n")}`);
	}
	parts.push(`THE SCRIPT: "${script.title}"`);
	for (const sc of script.scenes) {
		const timing = t[sc.name];
		parts.push(`class ${sc.name} — "${sc.title}" (${sc.part}${timing?.scene_duration ? `, ${timing.scene_duration} s` : ""})${sc.visual ? `\n  visual: ${sc.visual}` : ""}`);
		for (const sg of sc.segments) {
			const st = timing?.segments?.[sg.key];
			parts.push(`  ${sg.key}${st?.duration ? ` (${st.duration} s)` : ""}\n    narration: ${sg.text}\n${beatLines(sg, st).map((l) => `    ${l}`).join("\n")}`);
		}
	}
	if (script.check) parts.push(`THE PYTHON CHECK (use exactly these numbers on screen)\n${script.check}`);
	if (o.repair) parts.push(`REPAIR: ${o.repair.scene} failed to render. Fix it (and only what it needs), validate, then submit.\n${o.repair.error}`);
	return parts.join("\n\n");
}

/** Screenshot reviews per coding run; changes after the last one need only a clean validate(). */
export const SCREENSHOT_ROUNDS = 2;
/** Parallel scenes: coder runs at once, tries per scene, and how long one try may take. */
export const PARALLEL_SCENES = 6;
const SCENE_TRIES = 2;
const SCENE_MINUTES = 20;

/** `part`: the scene's name, or "shared" or "joined", in parallel coding. */
type Model = { engine: PiEngine; signal?: AbortSignal; onStep?: (usage: Usage, model: string, ms: number, part?: string) => void };

// A tool failure the coder can't fix stops the run at once.
function guarded(signal?: AbortSignal) {
	const stop = new AbortController();
	const onAbort = () => stop.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	if (signal?.aborted) stop.abort();
	const g = {
		stop,
		fatal: null as Error | null,
		release: () => signal?.removeEventListener("abort", onAbort),
		tool: (name: string, description: string, parameters: ReturnType<typeof Type.Object>, run: (input: any) => Promise<unknown>): AgentTool<any> => ({
			name, label: name, description, parameters,
			execute: async (_id, input) => {
				try {
					return toToolResult(await run(input));
				} catch (e) {
					if (e instanceof FatalToolError) { g.fatal = e; stop.abort(); }
					throw e;
				}
			},
		}),
	};
	return g;
}

/** null when `body` holds the scene's class and nothing else but imports: the joined file's top level is every scene's. */
export function sceneShape(body: string, scene: string): string | null {
	const own = new RegExp(`^class ${scene}\\b`);
	const lines = body.split("\n");
	if (!lines.some((l) => own.test(l))) return `Your code has no class ${scene}.`;
	const outside = lines.find((l) => /^[^\s#@)\]}]/.test(l) && !own.test(l) && !/^(import|from)\s/.test(l));
	return outside ? `Keep everything inside class ${scene} (helpers as methods, constants as class attributes; only imports may stand outside it): \`${outside.trim()}\` is outside it, where it would clash with the other scenes' code.` : null;
}

type Checked = { issues: number; report: string; review?: string; reviewsLeft?: number };
const shownCheck = (c: Checked) => `validate(): ${c.issues} issues${c.issues ? `\n${c.report}` : ""}${c.review ? `\n\nscreenshots() review (${c.reviewsLeft} left):\n${c.review}` : ""}`;

type CoderRun = Model & {
	header: string;
	tools: CoderTools;
	/** One scene written on its own: its class only, checked and reviewed alone. */
	scene?: string;
	/** Screenshot reviews this run gets. */
	reviews: number;
	/** The scenes a clean validate() also renders before submit. */
	scenes: string[];
	/** The file is written already: check it before the model's first turn. */
	checkFirst?: boolean;
	systemPrompt: string;
	prompt: string;
	maxTurns: number;
	onRound?: (n: number) => void;
	part?: string;
};

async function runCoder(o: CoderRun): Promise<{ rounds: number }> {
	const { reviews } = o;
	let lastClean = false;
	// Each review finds new small things, so after SCREENSHOT_ROUNDS reviews a change needs only a clean validate().
	let reviewed = true;
	let shots = 0;
	let version = 0;
	let reviewedVersion = -1;
	let renderedVersion = -1;
	const changed = () => {
		lastClean = false;
		version++;
		if (shots < reviews) reviewed = false;
	};
	const review = async () => {
		reviewed = true;
		shots++;
		reviewedVersion = version;
		return { review: await o.tools.screenshots(), reviewsLeft: reviews - shots };
	};
	let failing = 0;
	let capped = false;
	const g = guarded(o.signal);
	const check = async () => {
		const r = await o.tools.validate();
		lastClean = r.issues === 0;
		if (!lastClean) {
			failing++;
			o.onRound?.(failing);
			if (failing >= LAYOUT_ROUNDS) { capped = true; g.stop.abort(); }
		}
		const result = { issues: r.issues, report: r.report.slice(-6000), roundsLeft: Math.max(0, LAYOUT_ROUNDS - failing) };
		// A scene that validates can still fail to render; catching it here saves a repair run after the render step.
		// It isn't a layout round, so it doesn't count toward the cap.
		if (lastClean && renderedVersion !== version) {
			const failed = await o.tools.renderChecks(o.scenes);
			if (failed.length) {
				lastClean = false;
				return { ...result, issues: failed.length, report: failed.map((f) => `${f.scene} failed to render:\n${f.error.slice(-2000)}`).join("\n\n") };
			}
			renderedVersion = version;
		}
		// The review submit needs comes now, without a model turn spent asking for it.
		return lastClean && !reviewed ? { ...result, ...await review() } : result;
	};
	const shape = (body: string) => (o.scene ? sceneShape(body, o.scene) : null);
	// A change and its check in one call save the model a turn.
	const VALIDATE_AFTER = Type.Optional(Type.Boolean({ description: "true: run validate() right after this change and return its result too. Use it when the change is ready to check." }));
	const tools: Record<string, AgentTool<any>> = {
		write_scene_file: g.tool("write_scene_file", o.scene ? "Write your scene's class (the header and the shared part are added above it). Replaces it." : "Write every scene class (the header is added for you). Replaces the whole file.", Type.Object({ code: Type.String(), validate: VALIDATE_AFTER }), async ({ code, validate }: { code: string; validate?: boolean }) => {
			const body = code.replace(/^\s+/, "");
			const problem = shape(body);
			if (problem) return { error: `${problem} Nothing was written.` };
			await o.tools.writeSceneFile(`${o.header}${body}\n`);
			changed();
			return validate ? { written: true, validate: await check() } : { written: true };
		}),
		edit_scene_file: g.tool("edit_scene_file", "Change part of your scene code: each edit replaces `old` (copied exactly from your code; it must occur exactly once) with `new`. Use it for every fix instead of rewriting the file.", Type.Object({
			edits: Type.Array(Type.Object({ old: Type.String(), new: Type.String() }), { minItems: 1 }),
			validate: VALIDATE_AFTER,
		}), async ({ edits, validate }: { edits: { old: string; new: string }[]; validate?: boolean }) => {
			const file = await o.tools.readSceneFile();
			if (file === null) return { error: "There's no scene file yet: write it with write_scene_file first." };
			const hasHeader = file.startsWith(o.header);
			let body = hasHeader ? file.slice(o.header.length) : file;
			for (const [i, e] of edits.entries()) {
				const n = e.old ? body.split(e.old).length - 1 : 0;
				if (n !== 1) return { error: `Edit ${i + 1}: its old text occurs ${n} times in your code; copy it exactly, with enough lines around it to occur once. Nothing was changed.` };
				body = body.replace(e.old, () => e.new);
			}
			const problem = shape(body);
			if (problem) return { error: `${problem} Nothing was changed.` };
			await o.tools.writeSceneFile(hasHeader ? `${o.header}${body}` : body);
			changed();
			return validate ? { edited: edits.length, validate: await check() } : { edited: edits.length };
		}),
		validate: g.tool("validate", `Run the fast check${o.scene ? " on your scene" : ""}: layout (overlaps, overflow, line-cross, out of bounds), each beat against its cue time, and mid-scene clears. When it finds 0 issues, ${o.scene ? "your scene is" : "every scene is"} also rendered at low resolution, and a render error comes back as an issue.${reviews ? " While reviews are left, a check of changed code that finds 0 issues also runs screenshots() and returns its review." : ""}`, Type.Object({}), check),
		...(reviews ? {
			screenshots: g.tool("screenshots", `Capture each beat's resting frame${o.scene ? " in your scene" : ""} with the narration spoken over it, and get a reviewer's notes on layout, sync and clarity (${reviews} reviews at most; a validate() with 0 issues runs it for you).`, Type.Object({}), async () => {
				if (shots >= reviews) {
					reviewed = true;
					return { review: `The ${reviews} screenshot reviews are used up. Fix what the last one found, validate() until it reports 0 issues, then submit.` };
				}
				if (reviewedVersion === version) return { review: "This version of the scene file was reviewed already. Change it before asking for another review." };
				return review();
			}),
		} : {}),
		render_check: g.tool("render_check", o.scene ? "Render your scene at low resolution to catch runtime errors." : "Render one scene at low resolution to catch runtime errors.", Type.Object({ scene: Type.String() }), async ({ scene }: { scene: string }) => o.tools.renderCheck(o.scene ?? scene)),
		list_assets: g.tool("list_assets", "List the images available to ImageMobject (paths relative to the src folder).", Type.Object({}), async () => ({ assets: await o.tools.listAssets() })),
		crop_pdf_figure: g.tool("crop_pdf_figure", "Render part of a source PDF page into the assets folder (clip as fractions of the page).", Type.Object({
			file: Type.String(), page: Type.Number(), clip: Type.Object({ x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number() }),
		}), async ({ file, page, clip }: { file: string; page: number; clip: { x: number; y: number; width: number; height: number } }) => ({ path: await o.tools.cropPdfFigure(file, page, clip) })),
	};
	const who = o.scene ? `The coder of ${o.scene}` : "The scene coder";
	try {
		let prompt = o.prompt;
		if (o.checkFirst) {
			changed();
			prompt += `\n\nITS FIRST CHECK\n${shownCheck(await check())}`;
		}
		await runSubmitAgent<Record<string, never>>({
			role: "teacher",
			toolName: "submit",
			toolDescription: "Submit the scene file. Only after validate() reported 0 issues.",
			parameters: Type.Object({}),
			fill: (r) => r,
			validate: () => (!lastClean
				? "validate() has not reported 0 issues since your last change. Run it, fix every issue, then submit."
				: !reviewed ? "screenshots() hasn't reviewed the latest scene file. Run it, fix what it finds (then validate again), then submit." : null),
			systemPrompt: o.systemPrompt,
			prompt,
			engine: o.engine,
			signal: g.stop.signal,
			onStep: (usage, model, _step, _finish, _tools, ms) => o.onStep?.(usage, model, ms, o.part ?? o.scene),
			neverSubmitted: (text) => {
				const first = text.trim().split(/\n\s*\n/)[0]?.trim();
				return first ? `${who} stopped without submitting: ${first}` : `${who} never submitted.`;
			},
			extraTools: tools,
			maxTurns: o.maxTurns,
		});
	} catch (error) {
		if (g.fatal) throw g.fatal;
		if (capped) throw new LayoutCapError(failing, o.scene);
		throw error;
	} finally {
		g.release();
	}
	return { rounds: failing };
}

type CodeOpts = Model & {
	record: VideoRecord;
	paths: ProjectPaths;
	durations: unknown;
	repair?: { scene: string; error: string };
	tools: CoderTools;
	toolsRoot: string;
	onRound?: (n: number) => void;
};

async function loadHeader(o: CodeOpts): Promise<string> {
	// A header that can't load fails every check before the model's code runs: stop before spending a model run.
	const loadError = await o.tools.loadCheck();
	if (loadError) throw new FatalToolError(`The video tools can't load in the sandbox: ${loadError}`);
	return sceneHeader({ toolsRoot: o.toolsRoot, durations: o.paths.durations, kind: o.record.kind });
}

/** `joined`: the scene file was written scene by scene in parallel and joined; check, review and fix it. */
export async function codeScenes(o: CodeOpts & { joined?: SharedPart }): Promise<{ rounds: number }> {
	const header = o.joined ? sceneHeader({ toolsRoot: o.toolsRoot, durations: o.paths.durations, kind: o.record.kind }) : await loadHeader(o);
	let prompt = coderPrompt(o);
	if (o.joined) {
		const file = (await o.tools.readSceneFile()) ?? "";
		prompt += `\n\nTHE PLAN\n${o.joined.plan}\n\nTHE SCENE FILE (below the header)\n\`\`\`python\n${file.startsWith(header) ? file.slice(header.length) : file}\`\`\``;
	}
	// Every scene of a joined file had its screenshot reviews on its own, so the joined file needs only a clean validate().
	return runCoder({
		header, tools: o.tools, checkFirst: !!o.joined, systemPrompt: coderSystem(o.record.kind, o.joined ? "The joined file" : undefined), prompt,
		engine: o.engine, signal: o.signal, onStep: o.onStep, onRound: o.onRound, maxTurns: 80, ...(o.joined ? { part: "joined" } : {}),
		reviews: o.joined ? 0 : SCREENSHOT_ROUNDS, scenes: o.record.script!.scenes.map((sc) => sc.name),
	});
}

/** The code every scene shares and the plan for the scene coders. */
export type SharedPart = { code: string; plan: string };

async function writeShared(o: Model & { tools: CoderTools; kind: VideoKind; prompt: string }): Promise<SharedPart> {
	let last = null as SharedPart | null;
	const g = guarded(o.signal);
	const write = g.tool("write_shared", "Write the code every scene shares (it goes right under the header) and the plan for the scene coders, then run the code with `test` after it. Replaces both.", Type.Object({
		code: Type.String(),
		plan: Type.String(),
		test: Type.Optional(Type.String({ description: "A few lines, run after the code, that build each helper's objects once." })),
	}), async ({ code, plan, test }: { code: string; plan: string; test?: string }) => {
		last = null;
		const body = code.trim();
		if (/^class\s+\w+\s*\([^)]*Scene[^)]*\)/m.test(body)) return { error: "The shared part has no Scene classes: each scene's coder writes its own." };
		const error = await o.tools.loadCheck(`${body}\n\n${test ?? ""}\n`);
		if (error) return { error: `It didn't run:\n${error}` };
		last = { code: body, plan: plan.trim() };
		return { ok: true };
	});
	try {
		await runSubmitAgent<Record<string, never>>({
			role: "teacher",
			toolName: "submit",
			toolDescription: "Submit the shared part and the plan. Only after write_shared ran cleanly.",
			parameters: Type.Object({}),
			fill: (r) => r,
			validate: () => (last ? null : "write_shared hasn't run cleanly since your last change. Fix what it reported, write again, then submit."),
			systemPrompt: coderSystem(o.kind, "The shared part"),
			prompt: o.prompt,
			engine: o.engine,
			signal: g.stop.signal,
			onStep: (usage, model, _step, _finish, _tools, ms) => o.onStep?.(usage, model, ms, "shared"),
			neverSubmitted: "The coder of the shared part never submitted.",
			extraTools: { write_shared: write },
			maxTurns: 12,
		});
	} catch (error) {
		throw g.fatal ?? error;
	} finally {
		g.release();
	}
	return last!;
}

// A try that fails or runs too long is tried again from where it stopped; the scene's own file keeps its code.
async function codeOneScene(o: Model & { kind: VideoKind; header: string; parts: SceneCoderTools; prompt: string; scene: VideoScene }): Promise<string> {
	const { name } = o.scene;
	let failed: string | null = null;
	for (let attempt = 1; ; attempt++) {
		const run = new AbortController();
		const onAbort = () => run.abort();
		o.signal?.addEventListener("abort", onAbort, { once: true });
		if (o.signal?.aborted) run.abort();
		let slow = false;
		const timer = setTimeout(() => { slow = true; run.abort(); }, SCENE_MINUTES * 60_000);
		const tools = o.parts.scene(name, run.signal);
		try {
			const before = failed ? await tools.readSceneFile() : null;
			const again = failed ? `\n\nAN EARLIER TRY AT THIS SCENE FAILED: ${failed}${before?.startsWith(o.header) ? `\nIts code is in your file: fix it, or write the scene again.\n\`\`\`python\n${before.slice(o.header.length).trim()}\n\`\`\`` : ""}` : "";
			await runCoder({
				header: o.header, tools, scene: name, systemPrompt: coderSystem(o.kind, "One scene"), reviews: SCREENSHOT_ROUNDS, scenes: [name],
				prompt: `${o.prompt}\n\nYOUR SCENE: class ${name} — "${o.scene.title}". Write this class only.${again}`,
				engine: o.engine, signal: run.signal, onStep: o.onStep, maxTurns: 40,
			});
			const file = await tools.readSceneFile();
			if (!file?.startsWith(o.header)) throw new Error(`${name}'s file lost its shared part.`);
			return file.slice(o.header.length).trim();
		} catch (e) {
			const error = slow ? new Error(`${name} took longer than ${SCENE_MINUTES} minutes.`) : e;
			if (o.signal?.aborted || e instanceof FatalToolError || attempt >= SCENE_TRIES) throw error;
			failed = error instanceof Error ? error.message : String(error);
		} finally {
			clearTimeout(timer);
			o.signal?.removeEventListener("abort", onAbort);
		}
	}
}

/**
 * Full videos, when the setting is on: the code every scene shares and a plan first, then each scene by its own coder
 * at once, then the joined file through the usual checks, reviews and fixes.
 */
/** The shared part needs no narration timings, so it can be written while the narration is still being made. */
export async function writeSharedPart(o: CodeOpts): Promise<SharedPart> {
	await loadHeader(o);
	return writeShared({ tools: o.tools, kind: o.record.kind, prompt: coderPrompt({ record: o.record, durations: null }), engine: o.engine, signal: o.signal, onStep: o.onStep });
}

/** `shared`: written already, while the narration was made. */
export async function codeScenesInParallel(o: CodeOpts & { parts: SceneCoderTools; shared?: SharedPart; onStage?: (stage: "shared" | "joined" | number) => void }): Promise<{ rounds: number }> {
	const header = await loadHeader(o);
	const scenes = o.record.script!.scenes;
	const base = coderPrompt(o);
	o.onStage?.("shared");
	const shared = o.shared ?? await writeShared({ tools: o.tools, kind: o.record.kind, prompt: base, engine: o.engine, signal: o.signal, onStep: o.onStep });
	// The same opening for every scene, so the provider's cache serves them all.
	const prompt = `${base}\n\nTHE SHARED PART (between the header and your class)\n\`\`\`python\n${shared.code}\n\`\`\`\n\nTHE PLAN\n${shared.plan}`;
	const partHeader = `${header}${shared.code}\n\n\n`;
	// A scene that fails for good stops the others at once.
	const all = new AbortController();
	const onAbort = () => all.abort();
	o.signal?.addEventListener("abort", onAbort, { once: true });
	const bodies = new Map<string, string>();
	o.onStage?.(0);
	try {
		await inParallel(scenes, PARALLEL_SCENES, async (scene) => {
			try {
				bodies.set(scene.name, await codeOneScene({ kind: o.record.kind, header: partHeader, parts: o.parts, prompt, scene, engine: o.engine, signal: all.signal, onStep: o.onStep }));
			} catch (e) {
				all.abort();
				throw e;
			}
			o.onStage?.(bodies.size);
		});
	} finally {
		o.signal?.removeEventListener("abort", onAbort);
	}
	await o.parts.join(`${partHeader}${scenes.map((sc) => bodies.get(sc.name)!).join("\n\n\n")}\n`);
	o.onStage?.("joined");
	return codeScenes({ ...o, joined: shared });
}
