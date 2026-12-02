import * as path from "node:path";
import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { promptFor } from "./prompt-files.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { toToolResult } from "../tool-execute.ts";
import { LAYOUT_ROUNDS, PAUSE_CUE, PAUSE_SECONDS, VIDEO_FPS, segmentCues, type ProjectPaths, type VideoKind, type VideoRecord, type VideoSegment } from "../../core/videos.ts";

/** The scene coder (videos, project 3): writes the Manim classes for an
 *  approved script against its real narration timing, then validates and
 *  fixes until the layout check is clean. */


export function coderSystem(kind: VideoKind): string {
	return promptFor("coder.md", kind);
}

export class LayoutCapError extends Error {
	constructor(rounds: number) { super(`The layout check still found overlaps after ${rounds} rounds.`); }
}

/** A tool failure the coder can't fix (the sandbox refused something): stops the run at once. */
export class FatalToolError extends Error {}

export interface CoderTools {
	writeSceneFile(code: string): Promise<void>;
	/** The scene file as it is on disk (header included), or null before the first write. */
	readSceneFile(): Promise<string | null>;
	listAssets(): Promise<string[]>;
	cropPdfFigure(file: string, page: number, clip: { x: number; y: number; width: number; height: number }): Promise<string>;
	validate(): Promise<{ issues: number; report: string }>;
	/** Runs the validator's --screenshots and returns the reviewer's findings. */
	screenshots(): Promise<string>;
	renderCheck(scene: string): Promise<{ ok: boolean; error?: string }>;
	/** Loads the scene header alone in the sandbox: null when it loads, else the Python error. */
	loadCheck(): Promise<string | null>;
}

/** The fixed top of every scene file: the helpers (the beat API's names win), the
 *  narration timing, and the video's colour legend (legend.json beside durations.json). */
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
/** sceneHeader()'s block, today's or an older one (without the beat API lines), with any
 *  tools folder, durations file and kind, plus the blank lines after it. */
export const HEADER_BLOCK = new RegExp([
	String.raw`^import sys, os\n`,
	String.raw`sys\.path\.insert\(0, ${STR}\)\n`,
	String.raw`from pathlib import Path\n`,
	String.raw`from video_utils\.manim_helpers import \*\n`,
	String.raw`from video_utils\.manim_helpers import make_sync_helpers\n`,
	String.raw`(?:from video_utils\.beats import \*\n)?`,
	String.raw`(?:vertical\(\)\n)?`,
	String.raw`\n`,
	String.raw`DURATIONS_FILE = Path\(${STR}\)\n`,
	String.raw`seg_dur, cue_t, until, sync, fill = make_sync_helpers\(DURATIONS_FILE\)\n`,
	String.raw`(?:use_durations\(DURATIONS_FILE\)\n)?`,
	String.raw`(?:LEGEND = load_legend\(DURATIONS_FILE\.with_name\("legend\.json"\)\)\n)?`,
	String.raw`(?:[ \t]*\n)*`,
].join(""));

type SegmentTiming = { duration?: number; cues?: Record<string, number> };
type Timing = Record<string, { scene_duration?: number; segments?: Record<string, SegmentTiming> }>;

/** A segment's beats as the coder reads them, in the text's cue order, each at its cue's time
 *  (seconds from the segment's start). After a learner's edit a beat can lose its cue, and a cue
 *  can be new. */
function beatLines(sg: VideoSegment, st: SegmentTiming | undefined): string[] {
	const beats = sg.beats ?? [];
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
			if (sg.beats) {
				parts.push(`  ${sg.key}${st?.duration ? ` (${st.duration} s)` : ""}\n    narration: ${sg.text}\n${beatLines(sg, st).map((l) => `    ${l}`).join("\n")}`);
				continue;
			}
			// Older scripts: one on-screen note per segment, with the cue times.
			const cues = Object.entries(st?.cues ?? {}).map(([k, v]) => `${k} at ${v} s`).join(", ");
			parts.push(`  ${sg.key}${st?.duration ? ` (${st.duration} s${cues ? `; ${cues}` : ""})` : ""}\n    narration: ${sg.text}${sg.onScreen ? `\n    on screen: ${sg.onScreen}` : ""}`);
		}
	}
	if (script.check) parts.push(`THE PYTHON CHECK (use exactly these numbers on screen)\n${script.check}`);
	if (o.repair) parts.push(`REPAIR: ${o.repair.scene} failed to render. Fix it (and only what it needs), validate, then submit.\n${o.repair.error}`);
	return parts.join("\n\n");
}

/** Screenshot reviews per coding run; changes after the last one need only a clean validate(). */
export const SCREENSHOT_ROUNDS = 2;

export async function codeScenes(o: {
	record: VideoRecord;
	paths: ProjectPaths;
	durations: unknown;
	repair?: { scene: string; error: string };
	tools: CoderTools;
	toolsRoot: string;
	engine: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
	onRound?: (n: number) => void;
}): Promise<{ rounds: number }> {
	const header = sceneHeader({ toolsRoot: o.toolsRoot, durations: o.paths.durations, kind: o.record.kind });
	// A header that can't load fails every check before the model's code runs: stop before spending a model run.
	const loadError = await o.tools.loadCheck();
	if (loadError) throw new FatalToolError(`The video tools can't load in the sandbox: ${loadError}`);
	let lastClean = false;
	// The skill's step 4b: the screenshots must be read after the last change, too, for the first
	// SCREENSHOT_ROUNDS reviews; after those, a change needs only a clean validate() (each review finds
	// new small things, and the loop of review → rewrite was most of the coding time).
	let reviewed = true;
	let shots = 0;
	const changed = () => {
		lastClean = false;
		if (shots < SCREENSHOT_ROUNDS) reviewed = false;
	};
	let failing = 0;
	let capped = false;
	let fatal: Error | null = null;
	const stop = new AbortController();
	const onOuterAbort = () => stop.abort();
	o.signal?.addEventListener("abort", onOuterAbort, { once: true });
	const tool = (name: string, description: string, parameters: ReturnType<typeof Type.Object>, run: (input: any) => Promise<unknown>): AgentTool<any> => ({
		name, label: name, description, parameters,
		execute: async (_id, input) => {
			try {
				return toToolResult(await run(input));
			} catch (e) {
				if (e instanceof FatalToolError) { fatal = e; stop.abort(); }
				throw e;
			}
		},
	});
	const tools: Record<string, AgentTool<any>> = {
		write_scene_file: tool("write_scene_file", "Write every scene class (the header is added for you). Replaces the whole file.", Type.Object({ code: Type.String() }), async ({ code }: { code: string }) => {
			await o.tools.writeSceneFile(`${header}${code.replace(/^\s+/, "")}\n`);
			changed();
			return { written: true };
		}),
		edit_scene_file: tool("edit_scene_file", "Change part of your scene code: each edit replaces `old` (copied exactly from your code; it must occur exactly once) with `new`. Use it for every fix instead of rewriting the file.", Type.Object({
			edits: Type.Array(Type.Object({ old: Type.String(), new: Type.String() }), { minItems: 1 }),
		}), async ({ edits }: { edits: { old: string; new: string }[] }) => {
			const file = await o.tools.readSceneFile();
			if (file === null) return { error: "There's no scene file yet: write it with write_scene_file first." };
			const hasHeader = file.startsWith(header);
			let body = hasHeader ? file.slice(header.length) : file;
			for (const [i, e] of edits.entries()) {
				const n = e.old ? body.split(e.old).length - 1 : 0;
				if (n !== 1) return { error: `Edit ${i + 1}: its old text occurs ${n} times in your code; copy it exactly, with enough lines around it to occur once. Nothing was changed.` };
				body = body.replace(e.old, () => e.new);
			}
			await o.tools.writeSceneFile(hasHeader ? `${header}${body}` : body);
			changed();
			return { edited: edits.length };
		}),
		validate: tool("validate", "Run the fast check: layout (overlaps, overflow, line-cross, out of bounds), each beat against its cue time, and mid-scene clears.", Type.Object({}), async () => {
			const r = await o.tools.validate();
			lastClean = r.issues === 0;
			if (!lastClean) {
				failing++;
				o.onRound?.(failing);
				if (failing >= LAYOUT_ROUNDS) { capped = true; stop.abort(); }
			}
			return { issues: r.issues, report: r.report.slice(-6000), roundsLeft: Math.max(0, LAYOUT_ROUNDS - failing) };
		}),
		screenshots: tool("screenshots", `Capture each beat's resting frame with the narration spoken over it, and get a reviewer's notes on layout, sync and clarity (${SCREENSHOT_ROUNDS} reviews at most).`, Type.Object({}), async () => {
			reviewed = true;
			if (shots >= SCREENSHOT_ROUNDS) return { review: `The ${SCREENSHOT_ROUNDS} screenshot reviews are used up. Fix what the last one found, validate() until it reports 0 issues, then submit.` };
			shots++;
			return { review: await o.tools.screenshots(), reviewsLeft: SCREENSHOT_ROUNDS - shots };
		}),
		render_check: tool("render_check", "Render one scene at low resolution to catch runtime errors.", Type.Object({ scene: Type.String() }), async ({ scene }: { scene: string }) => o.tools.renderCheck(scene)),
		list_assets: tool("list_assets", "List the images available to ImageMobject (paths relative to the src folder).", Type.Object({}), async () => ({ assets: await o.tools.listAssets() })),
		crop_pdf_figure: tool("crop_pdf_figure", "Render part of a source PDF page into the assets folder (clip as fractions of the page).", Type.Object({
			file: Type.String(), page: Type.Number(), clip: Type.Object({ x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number() }),
		}), async ({ file, page, clip }: { file: string; page: number; clip: { x: number; y: number; width: number; height: number } }) => ({ path: await o.tools.cropPdfFigure(file, page, clip) })),
	};
	try {
		await runSubmitAgent<Record<string, never>>({
			role: "teacher",
			toolName: "submit",
			toolDescription: "Submit the scene file. Only after validate() reported 0 issues.",
			parameters: Type.Object({}),
			fill: (r) => r,
			validate: () => (!lastClean
				? "validate() has not reported 0 issues since your last change. Run it, fix every issue, then submit."
				: !reviewed ? "screenshots() hasn't reviewed the latest scene file. Run it, fix what it finds (then validate again), then submit." : null),
			systemPrompt: coderSystem(o.record.kind),
			prompt: coderPrompt(o),
			engine: o.engine,
			signal: stop.signal,
			onStep: (usage, model) => o.onStep?.(usage, model),
			neverSubmitted: (text) => {
				const first = text.trim().split(/\n\s*\n/)[0]?.trim();
				return first ? `The scene coder stopped without submitting: ${first}` : "The scene coder never submitted.";
			},
			extraTools: tools,
			maxTurns: 80,
		});
	} catch (error) {
		if (fatal) throw fatal;
		if (capped) throw new LayoutCapError(failing);
		throw error;
	} finally {
		o.signal?.removeEventListener("abort", onOuterAbort);
	}
	return { rounds: failing };
}
