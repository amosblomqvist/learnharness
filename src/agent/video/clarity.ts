import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import { readPrompt } from "./prompt-files.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { narrationSentences, type VideoKind, type VideoScript } from "../../core/videos.ts";

// The learner's own lines are never flagged for rewrite.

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
		"Read the narration aloud in your head as that viewer. For every sentence that breaks the rule, report it: a symbol, formula or term used before it's explained in words; a number said without what it means; a sentence that doesn't follow from the one before; a missing \"why\"; a key fact asserted with no reason (\"by design\", \"it turns out\") when the reason is the idea being taught; cramming several new ideas into one sentence; a segment that starts cold; a definition or formula before a concrete case; a jump to a harder case without the simpler one first; a scene that doesn't connect back to what came before; a thing called by two different names (it sounds like two things); a pronoun (\"it\", \"this\", \"that\") whose referent a listener can't tell; a sentence over 25 words or with nested clauses, too long to hold while listening; more than one new technical term in a scene; an interesting fact, aside or joke that the idea doesn't need (these distract and lower learning); an analogy that isn't matched part to part with the real thing. Quote the sentence exactly, say why a listener would get lost, and say how to fix it in plain words.",
		"Also listen for how it flows as speech, because a listener tunes out a narration that sounds like a template: many sentences starting with the same word (\"So…\", \"Now…\", \"Call…\"); a run of clipped fragments; a list of numbers read aloud; a question answered with a bare word or two instead of a sentence with the reason; the same question asked twice; a clunky description used as a name (\"spike start to bump end\") where a short natural name would do; a stock line (\"Here's the thing\", \"That's called X\") used again and again; steps skipped (\"we'll skip the algebra\") more than once, which means the example is too hard for the time. Report these the same way.",
		`Mark each problem lost or polish. Lost: a newcomer hearing it once would lose the thread there or take away the wrong idea, and you can say what they'd miss (a term or symbol never explained, a pointer to something they can't find, a step that doesn't follow, a number with no meaning, the key reason missing, more than they can hold at once)${kind === "short" ? ", or it breaks the short's rules above (a symbol read aloud, a second term, a sentence that doesn't build the one idea)" : ""}. Polish: they'd still follow, and it would only sound smoother, tighter or more natural. Only lost sentences go back to the writer: a script with none is ready to record.`,
		"Fix by rewording or cutting where you can: the script is at its word target, so every sentence a fix adds pushes another out.",
		"Don't report mere style preferences, and don't report sentences that are already clear and flow well. If the whole script reads clearly, submit an empty list.",
		"Submit with one submit_review call.",
	].join("\n\n");
}

export type ClarityProblem = { key: string; sentence: string; why: string; fix: string };

const schema = Type.Object({
	problems: Type.Array(Type.Object({
		key: Type.String({ description: "The segment key." }),
		sentence: Type.String({ description: "The sentence, quoted exactly." }),
		why: Type.String({ description: "Why a listener with no background gets lost." }),
		severity: Type.Union([Type.Literal("lost"), Type.Literal("polish")], { description: "lost: a newcomer would lose the thread here or take away the wrong idea. polish: they'd still follow; it would only sound better." }),
		fix: Type.String({ description: "How to say it in plain words." }),
	})),
});

const CUE = /\{[A-Z0-9_]+\}\s*/g;

export async function reviewClarity(o: { script: VideoScript; kind: VideoKind; engine: PiEngine; signal?: AbortSignal; onStep?: (u: Usage, model: string, ms: number) => void }): Promise<ClarityProblem[]> {
	const editable = new Set(o.script.scenes.flatMap((s) => s.segments.filter((g) => !g.edited).map((g) => g.key)));
	const lines = o.script.scenes.flatMap((s) => [
		`## ${s.title}`,
		...s.segments.map((g) => (g.edited ? `${g.key} (the learner's own words: skip): ${g.text.replace(CUE, "")}` : `${g.key}: ${g.text.replace(CUE, "")}`)),
	]);
	const out = await runSubmitAgent<{ problems: (ClarityProblem & { severity: "lost" | "polish" })[] }>({
		role: "teacher",
		toolName: "submit_review",
		toolDescription: "Submit every problem a listener with no background would hear, each marked lost or polish (an empty list when all are clear).",
		parameters: schema,
		fill: (r) => r,
		systemPrompt: claritySystem(o.kind),
		prompt: `THE SCRIPT: "${o.script.title}"\n\n${lines.join("\n")}`,
		engine: o.engine,
		signal: o.signal,
		onStep: (usage, model, _step, _finish, _tools, ms) => o.onStep?.(usage, model, ms),
		neverSubmitted: "The clarity editor never submitted.",
		maxTurns: 4,
	});
	// Only what would lose a listener earns a rewrite: polish never runs out, and every rewrite brings new problems.
	const found = out.problems.filter((p) => p.severity === "lost" && editable.has(p.key));
	const quoted = new Set(found.map((p) => p.sentence.trim()));
	return [...found, ...flowProblems(o.script, o.kind).filter((p) => editable.has(p.key) && !quoted.has(p.sentence))];
}

// Words that, starting sentence after sentence, make a narration sound like a template.
const CONNECTIVES = new Set(["so", "now", "then", "next", "but", "and", "call", "let's", "here's", "notice", "look", "say", "okay", "first", "finally", "remember", "picture", "imagine", "take", "start"]);
const STOP = new Set(["the", "a", "an", "of", "to", "in", "on", "at", "is", "are", "do", "does", "we", "you", "it", "its", "or", "and", "this", "that", "what", "which", "how", "why", "where", "will", "can", "be", "for", "from", "with", "our", "your"]);
const NUMBER = /\b(\d+(?:[.,]\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|half|quarter)\b/gi;
/** The numbers said in a sentence, a number phrase as one ("four hundred", "one and a half", "fifty-fifty"). */
const spokenNumbers = (text: string): string[] => {
	const out: { text: string; end: number }[] = [];
	for (const m of text.matchAll(NUMBER)) {
		const last = out.at(-1);
		if (last && /^(\s+|\s*-\s*|\s+and\s+(an?\s+)?)$/i.test(text.slice(last.end, m.index))) last.text = text.slice(last.end - last.text.length, m.index + m[0].length);
		else out.push({ text: m[0], end: m.index + m[0].length });
		out.at(-1)!.end = m.index + m[0].length;
	}
	return out.map((n) => n.text);
};
const firstWord = (s: string) => (s.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z']/g, "");
const contentWords = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const overlap = (a: Set<string>, b: Set<string>) => {
	const shared = [...a].filter((w) => b.has(w)).length;
	return shared / Math.max(1, Math.min(a.size, b.size));
};

/**
 * Mechanical checks of how the narration flows as speech: the patterns a model editor tends to let through.
 * Each finding names the last sentence that tips it over, so the writer knows where to start.
 */
export function flowProblems(script: Pick<VideoScript, "scenes">, kind: VideoKind): ClarityProblem[] {
	const said = narrationSentences(script);
	const short = kind === "short";
	const out: ClarityProblem[] = [];
	const report = (at: { key: string; text: string }, why: string, fix: string) => out.push({ key: at.key, sentence: at.text, why, fix });

	const byOpener = new Map<string, { key: string; text: string }[]>();
	for (const s of said) {
		const w = firstWord(s.text);
		if (CONNECTIVES.has(w)) byOpener.set(w, [...(byOpener.get(w) ?? []), s]);
	}
	const openerLimit = short ? 3 : Math.max(5, Math.ceil(said.length * 0.06));
	for (const [w, list] of byOpener) {
		if (list.length < openerLimit) continue;
		const word = w[0]!.toUpperCase() + w.slice(1);
		report(list.at(-1)!, `"${word}" starts ${list.length} sentences (${[...new Set(list.map((s) => s.key))].join(", ")}). Repeated, a connective stops sounding like a link and starts sounding like a template.`, `Keep "${word}" where it truly links, rephrase the rest; many sentences need no connective at all.`);
	}

	const naming = said.filter((s) => /^call\b|\b(let'?s|we'?ll|we) call\b/i.test(s.text));
	if (naming.length >= (short ? 2 : 3)) report(naming.at(-1)!, `${naming.length} things are introduced with "call…" (${naming.map((s) => `"${s.text}"`).join(" ")}). The same naming move over and over sounds mechanical.`, "Introduce most names in the flow of a sentence (\"the height of the curve, M of t, …\") and keep \"call\" for one, if any.");

	const skips = said.filter((s) => /\b(skip|skipping|skipped)\b/i.test(s.text) || /\bresult is on screen\b/i.test(s.text));
	if (short && skips.length) report(skips[0]!, "A short has no room to skip a step: what it skips is a link the viewer is missing, so the idea is too big for a minute.", "Teach the skipped fact instead, or pick a smaller idea whose every step can be shown and said.");
	else if (skips.length >= 2) report(skips[1]!, `The narration skips steps ${skips.length} times. A step the viewer doesn't see teaches nothing: the example is too hard to show in this length.`, "Pick a smaller case whose every step can be shown and said, and skip at most one detail in the whole video.");

	// A short's math goes on screen, never in the voice.
	if (short) for (const s of said) {
		if (out.some((p) => p.sentence === s.text)) continue;
		const numbers = spokenNumbers(s.text);
		// A number said again ("five times five is twenty-five") isn't another one to hold.
		if (numbers.length >= 5 || new Set(numbers.map((n) => n.toLowerCase())).size >= 4) report(s, `${numbers.length} numbers in one sentence (${numbers.join(", ")}). Read aloud, a list of numbers can't be held: the listener loses what they mean.`, "Put the numbers on screen and say what they show or add up to, in words.");
		else if (s.text.includes(";")) report(s, "A semicolon is heard as a stop in the middle of a thought, so the sentence comes out in pieces.", "Say it as one flowing sentence, or two whole ones.");
	}

	const bare = said.filter((s, i) => i > 0 && said[i - 1]!.text.endsWith("?") && !s.text.endsWith("?") && s.text.split(/\s+/).length <= 2);
	if (bare.length >= (short ? 2 : 3)) report(bare.at(-1)!, `${bare.length} questions are answered with a bare word or two (${bare.map((s) => `"${s.text}"`).join(" ")}). Spoken, that sounds clipped, and the viewer gets no reason to check their guess against.`, "Answer each in a full sentence that says why.");

	const questions = said.filter((s) => s.text.endsWith("?"));
	for (let i = 1; i < questions.length; i++) {
		const q = questions[i]!;
		const twin = questions.slice(0, i).find((p) => {
			const a = contentWords(p.text), b = contentWords(q.text);
			return Math.min(a.size, b.size) >= 3 && overlap(a, b) >= 0.75;
		});
		if (twin) report(q, `This asks again what "${twin.text}" (${twin.key}) already asked. Asked twice, a question becomes a drill and stops making the viewer think.`, "Ask a different question here (another form: a number to guess, what happens next, what would break), or cut it.");
	}
	return out;
}

export function clarityFeedback(problems: readonly ClarityProblem[]): string {
	return [
		"A clarity editor read your narration aloud as a viewer with no background. Here the listener gets lost, or the speech starts to sound like a template. Rewrite these so a friend follows every sentence on first hearing (the top rule) and it sounds like one person talking, keeping the rest:",
		...problems.map((p) => `- ${p.key}: "${p.sentence}" — ${p.why} Fix: ${p.fix}`),
	].join("\n");
}
