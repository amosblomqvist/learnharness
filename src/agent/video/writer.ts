import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { toToolResult } from "../tool-execute.ts";
import { promptFor } from "./prompt-files.ts";
import {
	APPROACH_IDS, FULL_SEGMENT_WORDS, LEGEND_COLORS, SCENE_PARTS, SHORT_MAX_WORDS, VIDEO_APPROACHES, allocationText, scriptWords, segmentWords, slugify, validateScript,
	type EarlierVideo, type GatheredSources, type LegendColor, type ScenePart, type VideoApproach, type VideoKind, type VideoScript, type VideoSegment, type VideoSettings,
} from "../../core/videos.ts";

export function writerSystem(kind: VideoKind): string {
	const base = promptFor("writer.md", kind);
	// The rule that matters most goes last, so the visual rules never bury it.
	const start = base.indexOf("- **Teach it the way 3Blue1Brown does");
	const end = base.indexOf("- **Bridge every segment", start);
	const top = start >= 0 ? base.slice(start, end > start ? end : undefined).trim() : "";
	return `${base}\n\n# Most important: it makes sense on first hearing\n\nAbove every other rule here, the narration must make sense to a viewer with no background on first hearing, taught the way the rule below says. A clarity editor will read it aloud before anything is recorded and send back every sentence that breaks it.\n\n${top}`;
}

export interface WriterInput {
	settings: VideoSettings;
	sources: GatheredSources;
	target: number;
	// From "Ask for changes".
	feedback?: string;
	/** The current script, when revising; edited segments are kept. */
	previous?: VideoScript;
	/** Measured after narration, when the audio ran long or short. */
	measuredWpm?: number;
	/** The learner's other videos, newest first, so this one takes a different route. */
	earlier?: readonly EarlierVideo[];
	/** With `previous`: submit only the changed segments, for a rewrite after a clarity read. */
	patch?: boolean;
}

/** The learner's earlier videos, and how this one should differ from them. */
export function earlierText(earlier: readonly EarlierVideo[]): string {
	const lines = earlier.map((e) => [
		`- [${e.kind}, approach: ${e.approach ? `${e.approach} (${VIDEO_APPROACHES[e.approach]})` : "not recorded"}] "${e.title}"${e.sameTopic ? "  ← SAME TOPIC" : ""}`,
		`  opened: "${e.opening}"`,
		`  ended: "${e.ending}"`,
		...(e.example ? [`  built on: ${e.example}`] : []),
	].join("\n"));
	const recent = earlier.slice(0, 2).map((e) => e.approach).filter((a): a is VideoApproach => !!a);
	return [
		"THE LEARNER'S EARLIER VIDEOS (newest first). This one must feel new to someone who watched them:",
		...lines,
		[
			recent.length ? `- Take a different approach from ${[...new Set(recent)].join(" and ")}, the most recent videos' approach, unless no other approach fits this idea well.` : "- Pick the approach that fits this idea best, preferring one these videos didn't use.",
			...(earlier.some((e) => e.sameTopic) ? ["- A SAME TOPIC video already covers this material, so never remake it. Make this one add something: another idea from the material that fits this length, or the same idea by a different route on a different example (a different instance, different numbers). Choose whichever teaches better. Never pick a harder idea just to be different: a viewer who follows every sentence of a familiar idea learns more than one lost in a new one."] : []),
			"- Never reuse their titles, opening or closing sentences, or their closing formula (if they ended on \"That's called X\", end another way).",
		].join("\n"),
	].join("\n");
}

/** As submit_script counts them: a model can't count its own words reliably. */
function wordCounts(script: Pick<VideoScript, "scenes">): string {
	const segments = script.scenes.flatMap((sc) => sc.segments.map((sg) => `${sg.key} ${segmentWords(sg.text)} (at most ${Math.max(...sg.text.split(/\{[^{}]*\}/).map(segmentWords))} between cues)`));
	return `Word counts: ${segments.join(", ")}; ${scriptWords(script)} in all.`;
}

export function writerPrompt(i: WriterInput): string {
	const s = i.settings;
	const parts: string[] = [];
	if (s.kind === "short") {
		parts.push(`Write a vertical short: under a minute, about ${i.target} words and never more than ${SHORT_MAX_WORDS}. One idea: first write the one takeaway sentence, then pick the approach that fits it and build only that. Its math shown on screen, told through a real-world application only when that makes it clearer.${s.concept ? ` Build it on this concept: ${s.concept}.` : " Pick the single most relevant concept and name it in the title."}`);
	} else {
		parts.push(`Write a full landscape explainer of about ${s.minutes} minutes: ${i.target} words in all (within 15 %). Pick the approach that fits its idea.`);
		parts.push(`Time split: ~${s.minutes} min: ${allocationText(s.minutes)}.`);
		// Without the arithmetic, a first script tends to hit the total in many short segments, fail the segment
		// minimum, and be written out again whole.
		const [lo, hi] = FULL_SEGMENT_WORDS;
		parts.push(`Segment budget: every segment has ${lo}–${hi} words, so ${i.target} words make about ${Math.round(i.target / ((lo + hi) / 2))} segments in all (at least ${Math.ceil(i.target * 0.85 / hi)}, at most ${Math.floor(i.target * 1.15 / lo)}). Plan each scene's segment count to that budget before writing, and give each segment a full step of the story rather than one sentence.`);
		parts.push("Captions will be burned in, so the picture must leave the bottom band free; mention nothing about captions.");
	}
	parts.push(`THE CLAIMS (from the learner's knowledge graph)\n${i.sources.claims.length ? i.sources.claims.map((c) => `[${c.id}] ${c.name}: ${c.statement}`).join("\n") : "(none: leave claims empty)"}`);
	for (const t of i.sources.text) parts.push(`--- ${t.name} ---\n${t.body}`);
	if (!i.sources.text.length && !i.sources.claims.length) parts.push("NO SOURCES: the learner named only the concept, with no lesson or notes to check against. Teach it from well-established textbook material: say only what you are sure is true, leave out exact figures, dates, names and attributions you can't check, and build the example on numbers run_python can verify.");
	if (i.sources.assets.length) parts.push(`Slide pictures and renders from the sources are in: ${i.sources.assets.join(", ")} (the animation can show them, attributed).`);
	if (i.earlier?.length && !i.previous) parts.push(earlierText(i.earlier));
	if (i.previous) {
		const p = i.previous;
		const kept = p.scenes.flatMap((sc) => sc.segments.filter((sg) => sg.edited).map((sg) => sg.key));
		const pronunciations = p.pronunciations?.map((x) => ({ word: x.word, sounds_like: x.sayLike }));
		parts.push(`THE CURRENT SCRIPT (revise it; keep scene names and segment keys where the content stays${p.approach ? ", and keep its approach unless the changes asked for need another" : ""}):\n${JSON.stringify({ title: p.title, ...(p.approach ? { approach: p.approach } : {}), ...(p.legend ? { legend: p.legend } : {}), scenes: p.scenes, check: p.check, claims: p.claims, ...(pronunciations?.length ? { pronunciations } : {}) })}`);
		// Without its check, a rewrite reruns the Python only to get the same output back.
		parts.push(`${wordCounts(p)} Its check is the Python output its numbers came from: submit it as it is while those numbers stay, and run run_python for any new or changed number.`);
		if (kept.length) parts.push(`The learner edited these segments; keep them word for word: ${kept.join(", ")}.`);
	}
	if (i.feedback) parts.push(`THE LEARNER ASKS FOR THESE CHANGES\n${i.feedback}`);
	if (i.measuredWpm) parts.push(`The narrator actually speaks at ${Math.round(i.measuredWpm)} words per minute. Adjust the length to land on the target time.`);
	if (i.patch && i.previous) parts.push("Submit with submit_changes, not submit_script: only the segments you change, each whole (its narration with cues, and one beat per cue). Change what the problems above need, and a neighbouring segment only where the narration would no longer flow without it. Everything you don't submit stays exactly as it is.");
	return parts.join("\n\n");
}

// Restores the learner's edited segments word for word, with their beats, wherever the rewrite kept their keys.
export function keepEdits(next: VideoScript, previous: VideoScript | undefined): VideoScript {
	if (!previous) return next;
	const edited = new Map(previous.scenes.flatMap((sc) => sc.segments.filter((sg) => sg.edited).map((sg) => [sg.key, sg] as const)));
	if (edited.size === 0) return next;
	const kept = (sg: VideoSegment, old: VideoSegment): VideoSegment => ({ ...sg, text: old.text, beats: old.beats, edited: true });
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
const pronunciationsSchema = Type.Optional(Type.Array(Type.Object({
	word: Type.String({ description: "The word exactly as written in the narration." }),
	sounds_like: Type.String({ description: "How it sounds, as plain English syllables in lowercase with the stressed one in capitals: \"nah kah MOO rah\", \"LIP shits\"." }),
}), { description: "Names and terms a text-to-speech voice is likely to misread; never ordinary words or well-known names." }));

const patchSchema = Type.Object({
	segments: Type.Array(segmentSchema, { description: "Only the segments you change, each whole. Every key must already be in the script." }),
	check: Type.Optional(Type.String({ description: "The new output of the Python check, only if a number changed." })),
	pronunciations: Type.Optional(Type.Array(Type.Object({ word: Type.String(), sounds_like: Type.String() }), { description: "Pronunciations for words your changes add, in the same form as the script's." })),
});

export type Patch = { segments: Raw["scenes"][number]["segments"]; check?: string; pronunciations?: { word: string; sounds_like: string }[] };

/** The previous script with the patch's segments swapped in by key, or what's wrong with the patch. */
export function applyPatch(previous: VideoScript, patch: Patch): VideoScript | string {
	const keys = new Set(previous.scenes.flatMap((sc) => sc.segments.map((sg) => sg.key)));
	const unknown = patch.segments.map((sg) => sg.key.trim()).filter((k) => !keys.has(k));
	if (unknown.length) return `These keys aren't in the script: ${unknown.join(", ")}. Submit changes to existing segments only, with their keys.`;
	if (!patch.segments.length) return "No segments: submit the segments you changed.";
	const changed = new Map(patch.segments.map((sg) => [sg.key.trim(), { key: sg.key.trim(), text: sg.text.trim(), beats: sg.beats.map((b) => ({ cue: cueName(b.cue), show: b.show.trim() })) } satisfies VideoSegment]));
	const scenes = previous.scenes.map((sc) => ({ ...sc, segments: sc.segments.map((sg) => changed.get(sg.key) ?? sg) }));
	const narration = scenes.flatMap((sc) => sc.segments.map((sg) => sg.text)).join(" ");
	const added = (patch.pronunciations ?? []).map((x) => ({ word: x.word.trim(), sayLike: x.sounds_like.trim() })).filter((x) => x.word && x.sayLike);
	const pronunciations = [...(previous.pronunciations ?? []).filter((x) => !added.some((a) => a.word === x.word)), ...added].filter((x) => narration.includes(x.word));
	const { pronunciations: _old, ...rest } = previous;
	return keepEdits({ ...rest, scenes, ...(patch.check?.trim() ? { check: patch.check.trim() } : {}), ...(pronunciations.length ? { pronunciations } : {}) }, previous);
}

const schema = Type.Object({
	title: Type.String(),
	approach: Type.Union(APPROACH_IDS.map((a) => Type.Literal(a)), { description: "The route this video takes to its idea (see \"Approach\"): the one that fits this idea best." }),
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
	pronunciations: pronunciationsSchema,
});
export type Raw = {
	title: string; approach?: VideoApproach; check: string; claims: string[]; pronunciations?: { word: string; sounds_like: string }[];
	legend: { name: string; color: LegendColor; meaning: string }[];
	scenes: { name: string; title: string; part: ScenePart; visual: string; segments: { key: string; text: string; beats: { cue: string; show: string }[] }[] }[];
};

/** "{SLOPE}" → "SLOPE": a beat names its cue without braces. */
const cueName = (cue: string) => cue.trim().replace(/^\{\s*(.*?)\s*\}$/, "$1");

export const toScript = (raw: Raw, previous?: VideoScript): VideoScript => {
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
		...(raw.approach ? { approach: raw.approach } : previous?.approach ? { approach: previous.approach } : {}),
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
	onStep?: (usage: Usage, model: string, ms: number) => void;
	/** A submitted script that failed validation, with its problem. */
	onRejected?: (problem: string) => void;
}): Promise<VideoScript> {
	const known = new Set(o.sources.claims.map((c) => c.id));
	const runPython: AgentTool<any> = {
		name: "run_python",
		label: "run_python",
		description: "Run Python 3 (numpy available) and get its printed output. Use it to solve and check the worked example's numbers before narrating them.",
		parameters: Type.Object({ code: Type.String() }),
		execute: async (_id, input: { code: string }) => toToolResult({ output: (await o.runPython(input.code)).slice(0, 8000) }),
	};
	const shared = {
		systemPrompt: writerSystem(o.settings.kind),
		prompt: writerPrompt(o),
		engine: o.engine,
		signal: o.signal,
		onStep: (usage: Usage, model: string, _step: number, _finish: string, _tools: string, ms: number) => o.onStep?.(usage, model, ms),
		neverSubmitted: "The script writer never submitted a script.",
		extraTools: { run_python: runPython },
		maxTurns: 24,
	};
	const previous = o.previous;
	if (o.patch && previous) {
		// Fewer output tokens than writing the whole script again; the merged script gets the same checks.
		const patch = await runSubmitAgent<Patch>({
			...shared,
			role: "teacher",
			toolName: "submit_changes",
			toolDescription: "Submit only the segments you changed (each whole), plus the new Python check if a number changed and pronunciations for new words.",
			parameters: patchSchema,
			fill: (r: Patch) => r,
			validate: (r) => {
				const script = applyPatch(previous, r);
				if (typeof script === "string") return script;
				const problem = validateScript(script, o.settings, known);
				if (problem) o.onRejected?.(problem);
				return problem && `${problem}\n${wordCounts(script)}`;
			},
		});
		return applyPatch(previous, patch) as VideoScript;
	}
	// A script that fails validation is usually wrong in a few segments: those are fixed with a patch on it rather
	// than by writing the whole script out again.
	let failed: VideoScript | null = null;
	return runSubmitAgent<VideoScript>({
		role: "teacher",
		toolName: "submit_script",
		toolDescription: "Submit the whole script: title, colour legend, scenes with their visual and segments (narration and beats), the Python check and the claims covered.",
		parameters: schema,
		fill: (r: Raw) => toScript(r, o.previous),
		// All the counts at once, so one resubmit can fix every segment rather than one per bounce.
		validate: (script) => {
			const problem = validateScript(script, o.settings, known);
			if (!problem) return null;
			failed = script;
			o.onRejected?.(problem);
			return `${problem}\n${wordCounts(script)}\nFix problems inside segments (word counts, cues, the pause, the total length) with submit_changes: only the segments you change, applied to the script you just submitted. Use submit_script again only to change the scenes, their number of segments, their names, the legend or the approach.`;
		},
		alternates: [{
			name: "submit_changes",
			description: "After a submit failed its checks: submit only the segments you change (each whole), applied to the script you last submitted, plus the new Python check if a number changed and pronunciations for new words.",
			parameters: patchSchema,
			toValue: (r: Patch) => {
				if (!failed) return { problem: "There is no submitted script to change yet: submit the whole script with submit_script." };
				const script = applyPatch(failed, r);
				return typeof script === "string" ? { problem: script } : { value: script };
			},
		}],
		...shared,
	});
}
