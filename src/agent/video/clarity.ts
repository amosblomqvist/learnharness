import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import { readPrompt } from "./prompt-files.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import type { VideoKind, VideoScript } from "../../core/videos.ts";

/**
 * The clarity editor (videos): the skill's "read it aloud before TTS" check
 * as its own pass. It reads the narration the way a viewer with no
 * background hears it, and lists every sentence that breaks the skill's
 * TOP RULE; the writer then rewrites those. The learner's own lines are
 * never touched.
 */

/** The TOP RULE block, word for word from writer.md's Step 3. */
export function topRule(): string {
	const text = readPrompt("writer.md");
	const start = text.indexOf("- **Teach it the way 3Blue1Brown does");
	const end = text.indexOf("- **Bridge every segment", start);
	return text.slice(start, end > start ? end : undefined).trim();
}

/** The short format's narration rules (including "never read a symbol aloud"), word for word from writer.md's shorts-only section. */
function shortNarrationRules(): string {
	const text = readPrompt("writer.md");
	const start = text.indexOf("**2. Narration: a clear story that scales up.**");
	const end = text.indexOf("**3.", start);
	return start < 0 ? "" : text.slice(start, end > start ? end : undefined).trim();
}

export function claritySystem(kind: VideoKind): string {
	return [
		"You are the clarity editor for a narrated explainer video. The script was written for a learner; a voice will read it aloud. Your one job is the owner's top rule, below: every sentence must be clear to a friend with no background, on first hearing.",
		topRule(),
		...(kind === "short" ? [shortNarrationRules(), "In this short, also report any symbol, variable name or formula read aloud, even if it was explained: the narration rules above forbid it. A short teaches one idea: report every sentence that doesn't build it (a second result, an extra case, a side fact), and every technical term after the first one, with how to say it in everyday words or cut it."] : []),
		"Read the narration aloud in your head as that viewer. For every sentence that breaks the rule, report it: a symbol, formula or term used before it's explained in words; a number said without what it means; a sentence that doesn't follow from the one before; a missing \"why\"; cramming several new ideas into one sentence; a segment that starts cold; a definition or formula before a concrete case; a jump to a harder case without the simpler one first; a scene that doesn't connect back to what came before; a thing called by two different names (it sounds like two things); a pronoun (\"it\", \"this\", \"that\") whose referent a listener can't tell; a sentence over 25 words or with nested clauses, too long to hold while listening; more than one new technical term in a scene; an interesting fact, aside or joke that the idea doesn't need (these distract and lower learning); an analogy that isn't matched part to part with the real thing. Quote the sentence exactly, say why a listener would get lost, and say how to fix it in plain words.",
		"Don't report style preferences, and don't report sentences that are already clear. If the whole script reads clearly, submit an empty list.",
		"Submit with one submit_review call.",
	].join("\n\n");
}

export type ClarityProblem = { key: string; sentence: string; why: string; fix: string };

const schema = Type.Object({
	problems: Type.Array(Type.Object({
		key: Type.String({ description: "The segment key." }),
		sentence: Type.String({ description: "The sentence, quoted exactly." }),
		why: Type.String({ description: "Why a listener with no background gets lost." }),
		fix: Type.String({ description: "How to say it in plain words." }),
	})),
});

const CUE = /\{[A-Z0-9_]+\}\s*/g;

export async function reviewClarity(o: { script: VideoScript; kind: VideoKind; engine: PiEngine; signal?: AbortSignal; onStep?: (u: Usage, model: string) => void }): Promise<ClarityProblem[]> {
	const editable = new Set(o.script.scenes.flatMap((s) => s.segments.filter((g) => !g.edited).map((g) => g.key)));
	const lines = o.script.scenes.flatMap((s) => [
		`## ${s.title}`,
		...s.segments.map((g) => (g.edited ? `${g.key} (the learner's own words: skip): ${g.text.replace(CUE, "")}` : `${g.key}: ${g.text.replace(CUE, "")}`)),
	]);
	const out = await runSubmitAgent<{ problems: ClarityProblem[] }>({
		role: "teacher",
		toolName: "submit_review",
		toolDescription: "Submit every sentence a listener with no background wouldn't follow (an empty list when all are clear).",
		parameters: schema,
		fill: (r) => r,
		systemPrompt: claritySystem(o.kind),
		prompt: `THE SCRIPT: "${o.script.title}"\n\n${lines.join("\n")}`,
		engine: o.engine,
		signal: o.signal,
		onStep: (usage, model) => o.onStep?.(usage, model),
		neverSubmitted: "The clarity editor never submitted.",
		maxTurns: 4,
	});
	return out.problems.filter((p) => editable.has(p.key));
}

/** The editor's findings, as the writer's instructions for the next rewrite. */
export function clarityFeedback(problems: readonly ClarityProblem[]): string {
	return [
		"A clarity editor read your narration aloud as a viewer with no background and got lost here. Rewrite these so a friend follows every sentence on first hearing (the top rule), keeping the rest:",
		...problems.map((p) => `- ${p.key}: "${p.sentence}" — ${p.why} Fix: ${p.fix}`),
	].join("\n");
}
