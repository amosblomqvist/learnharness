import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ROOT } from "../../../config.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { toToolResult } from "../tool-execute.ts";
import { SHORT_CLARITY_RULING } from "./clarity.ts";
import {
	LEGEND_COLORS, SCENE_PARTS, allocationText, slugify, validateScript,
	type GatheredSources, type LegendColor, type ScenePart, type VideoKind, type VideoScript, type VideoSegment, type VideoSettings,
} from "../../core/videos.ts";

/** The script writer (videos, project 3): the narration rules, one submit
 *  with the plan (parts, each scene's visual, the colour legend), narration,
 *  the beats keyed to its cues, and the Python check. */

const PROMPTS = path.join(/* turbopackIgnore: true */ ROOT, "src", "agent", "video", "prompts");
const read = (name: string) => fs.readFileSync(path.join(PROMPTS, name), "utf8").replace(/^<!--[\s\S]*?-->\n/, "");

export function writerSystem(kind: VideoKind): string {
	const base = kind === "short" ? `${read("writer.md")}\n\n${read("writer-short.md")}\n\n${SHORT_CLARITY_RULING}` : read("writer.md");
	// The rule that matters most goes last, so the visual rules never bury it.
	const start = base.indexOf("- **Explain it like a normal person");
	const end = base.indexOf("- **Bridge every segment", start);
	const top = start >= 0 ? base.slice(start, end > start ? end : undefined).trim() : "";
	return `${base}\n\n# Most important: plain, clear English\n\nAbove every other rule here, the narration must be clear to a friend with no background on first hearing. A clarity editor will read it aloud before anything is recorded and send back every sentence that breaks this rule.\n\n${top}`;
}

export interface WriterInput {
	settings: VideoSettings;
	sources: GatheredSources;
	target: number;
	/** "Ask for changes". */
	feedback?: string;
	/** The current script, when revising; edited segments are kept. */
	previous?: VideoScript;
	/** Measured after narration, when the audio ran long or short. */
	measuredWpm?: number;
}

export function writerPrompt(i: WriterInput): string {
	const s = i.settings;
	const parts: string[] = [];
	if (s.kind === "short") {
		parts.push(`Write a vertical short: 55–59 s of narration, about ${i.target} words and never more than 160, one idea with its math, told through a real-world application only when that makes it clearer.${s.concept ? ` Build it on this concept: ${s.concept}.` : " Pick the single most exam-relevant concept and name it in the title."}`);
	} else {
		parts.push(`Write a full landscape explainer of about ${s.minutes} minutes: ${i.target} words in all (within 15 %).`);
		parts.push(`Time split: ~${s.minutes} min: ${allocationText(s.minutes)}.`);
		parts.push("Captions will be burned in, so the picture must leave the bottom band free; mention nothing about captions.");
	}
	parts.push(`THE CLAIMS (from the learner's knowledge graph)\n${i.sources.claims.length ? i.sources.claims.map((c) => `[${c.id}] ${c.name}: ${c.statement}`).join("\n") : "(none: leave claims empty)"}`);
	for (const t of i.sources.text) parts.push(`--- ${t.name} ---\n${t.body}`);
	if (i.sources.assets.length) parts.push(`Slide pictures and renders from the sources are in: ${i.sources.assets.join(", ")} (the animation can show them, attributed).`);
	if (i.previous) {
		const kept = i.previous.scenes.flatMap((sc) => sc.segments.filter((sg) => sg.edited).map((sg) => sg.key));
		parts.push(`THE CURRENT SCRIPT (revise it; keep scene names and segment keys where the content stays):\n${JSON.stringify({ title: i.previous.title, ...(i.previous.legend ? { legend: i.previous.legend } : {}), scenes: i.previous.scenes }, null, 1)}`);
		if (kept.length) parts.push(`The learner edited these segments; keep them word for word: ${kept.join(", ")}.`);
	}
	if (i.feedback) parts.push(`THE LEARNER ASKS FOR THESE CHANGES\n${i.feedback}`);
	if (i.measuredWpm) parts.push(`The narrator actually speaks at ${Math.round(i.measuredWpm)} words per minute. Adjust the length to land on the target time.`);
	return parts.join("\n\n");
}

/** Put the owner's edited segments back, word for word, wherever the rewrite left their keys:
 *  the text with the beats it had (or an older script's on-screen note). */
export function keepEdits(next: VideoScript, previous: VideoScript | undefined): VideoScript {
	if (!previous) return next;
	const edited = new Map(previous.scenes.flatMap((sc) => sc.segments.filter((sg) => sg.edited).map((sg) => [sg.key, sg] as const)));
	if (edited.size === 0) return next;
	const kept = (sg: VideoSegment, old: VideoSegment): VideoSegment => {
		const { beats: _beats, onScreen: _onScreen, ...rest } = sg;
		return { ...rest, text: old.text, ...(old.beats ? { beats: old.beats } : {}), ...(old.onScreen !== undefined ? { onScreen: old.onScreen } : {}), edited: true };
	};
	return {
		...next,
		scenes: next.scenes.map((sc) => ({ ...sc, segments: sc.segments.map((sg) => (edited.has(sg.key) ? kept(sg, edited.get(sg.key)!) : sg)) })),
	};
}

const beatSchema = Type.Object({
	cue: Type.String({ description: "The cue's name as it appears in the text, without braces: SLOPE" }),
	show: Type.String({ description: "What happens on screen at that cue: the objects, their legend colours, what moves and what leaves." }),
});
const segmentSchema = Type.Object({
	key: Type.String({ description: "s<scene number>_seg<n>, e.g. s2_seg3" }),
	text: Type.String({ description: "The narration, with {CUE} markers." }),
	beats: Type.Array(beatSchema, { description: "One beat per {CUE} in the text, in the same order." }),
});
const schema = Type.Object({
	title: Type.String(),
	legend: Type.Array(Type.Object({
		name: Type.String({ description: "The symbol or concept, as it appears on screen: t, the error" }),
		color: Type.Union(LEGEND_COLORS.map((c) => Type.Literal(c))),
		meaning: Type.String({ description: "What it stands for, in a few words." }),
	}), { description: "1–7 entries: each symbol or concept keeps its colour for the whole video; each colour is used once." }),
	scenes: Type.Array(Type.Object({
		name: Type.String({ description: "Python class name: Scene1_WhyDownhill" }),
		title: Type.String({ description: "Chapter name, sentence case." }),
		part: Type.Union(SCENE_PARTS.map((p) => Type.Literal(p))),
		visual: Type.String({ description: "The core visual this scene builds and keeps." }),
		segments: Type.Array(segmentSchema),
	})),
	check: Type.String({ description: "The output of the Python that checked the example's numbers." }),
	claims: Type.Array(Type.String(), { description: "Ids from THE CLAIMS that the video teaches." }),
	pronunciations: Type.Optional(Type.Array(Type.Object({
		word: Type.String({ description: "The word exactly as written in the narration." }),
		sounds_like: Type.String({ description: "How it sounds, as plain English syllables: \"nah kah moo rah\", \"lip shits\"." }),
	}), { description: "Names and terms a text-to-speech voice is likely to misread." })),
});
type Raw = {
	title: string; check: string; claims: string[]; pronunciations?: { word: string; sounds_like: string }[];
	legend: { name: string; color: LegendColor; meaning: string }[];
	scenes: { name: string; title: string; part: ScenePart; visual: string; segments: { key: string; text: string; beats: { cue: string; show: string }[] }[] }[];
};

/** "{SLOPE}" → "SLOPE": a beat names its cue without braces. */
const cueName = (cue: string) => cue.trim().replace(/^\{\s*(.*?)\s*\}$/, "$1");

const toScript = (raw: Raw, previous?: VideoScript): VideoScript => {
	const scenes = raw.scenes.map((sc) => ({
		name: sc.name.trim(), title: sc.title.trim(), part: sc.part, visual: sc.visual.trim(),
		segments: sc.segments.map((sg) => ({ key: sg.key.trim(), text: sg.text.trim(), beats: sg.beats.map((b) => ({ cue: cueName(b.cue), show: b.show.trim() })) })),
	}));
	const narration = scenes.flatMap((s) => s.segments.map((g) => g.text)).join(" ");
	const pronunciations = (raw.pronunciations ?? [])
		.map((p) => ({ word: p.word.trim(), sayLike: p.sounds_like.trim() }))
		.filter((p) => p.word && p.sayLike && narration.includes(p.word));
	return keepEdits({
		title: raw.title.trim(),
		slug: previous?.slug ?? slugify(raw.title),
		legend: raw.legend.map((e) => ({ name: e.name.trim(), color: e.color, meaning: e.meaning.trim() })),
		check: raw.check.trim(),
		claims: [...new Set(raw.claims)],
		...(pronunciations.length ? { pronunciations } : {}),
		scenes,
	}, previous);
};

export async function writeScript(o: WriterInput & {
	runPython: (code: string) => Promise<string>;
	engine: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<VideoScript> {
	const known = new Set(o.sources.claims.map((c) => c.id));
	const runPython: AgentTool<any> = {
		name: "run_python",
		label: "run_python",
		description: "Run Python 3 (numpy available) and get its printed output. Use it to solve and check the worked example's numbers before narrating them.",
		parameters: Type.Object({ code: Type.String() }),
		execute: async (_id, input: { code: string }) => toToolResult({ output: (await o.runPython(input.code)).slice(0, 8000) }),
	};
	const raw = await runSubmitAgent<Raw>({
		role: "teacher",
		toolName: "submit_script",
		toolDescription: "Submit the whole script: title, colour legend, scenes with their visual and segments (narration and beats), the Python check and the claims covered.",
		parameters: schema,
		fill: (r: Raw) => r,
		validate: (r) => validateScript(toScript(r, o.previous), o.settings, known),
		systemPrompt: writerSystem(o.settings.kind),
		prompt: writerPrompt(o),
		engine: o.engine,
		signal: o.signal,
		onStep: (usage, model) => o.onStep?.(usage, model),
		neverSubmitted: "The script writer never submitted a script.",
		extraTools: { run_python: runPython },
		maxTurns: 24,
	});
	return toScript(raw, o.previous);
}
