import {
	QUESTION_TOOLS, citationsToReadableText, parseQuestionInput, readPluginQuestionAnswer, readPluginQuestionCancellation, repairMathForDisplay,
	transcriptViewSource, type DemoResult, type LhViewMessage, type LhViewPart, type Phase3, type QuestionAnswerData,
	type SubagentArtifactData,
} from "@/src/core";
import { compactOverviewText, readOverviewText, type OverviewHeading } from "./session-overview-text";
import { isSubagentSteer, transcriptTeachingCut } from "./transcript-rows";

export type OverviewDestination = { id: string; heading?: Pick<OverviewHeading, "index" | "depth"> };
export type OverviewQuestionStatus = "correct" | "incorrect" | "did not know" | "answered" | "dismissed" | "pending";
export type OverviewChild = (
	| { kind: "heading"; depth: number }
	| { kind: "question"; status: OverviewQuestionStatus }
) & { text: string; markdown: string; target: OverviewDestination };

export interface OverviewDemo {
	kind: "demo";
	text: string;
	target: OverviewDestination;
}

export interface OverviewLearner {
	kind: "learner";
	id: string;
	text: string;
	target: OverviewDestination;
}

export interface OverviewTurn {
	kind: "turn";
	id: string;
	heading?: Extract<OverviewChild, { kind: "heading" }>;
	prose?: { text: string; markdown: string; target: OverviewDestination };
	children: OverviewChild[];
}

export interface OverviewPhase {
	phase: Phase3;
	entries: (OverviewTurn | OverviewLearner | OverviewDemo)[];
}

type SourceIdentifier = (source: LhViewMessage | LhViewPart) => string | undefined;

const cachedText = new WeakMap<object, Map<number, { text: string; summary: ReturnType<typeof readOverviewText> }>>();
function summarize(part: LhViewPart, text: string) {
	const source = transcriptViewSource(part);
	if (!source || source.contentIndex === undefined) return readOverviewText(text);
	let content = cachedText.get(source.message);
	if (!content) cachedText.set(source.message, content = new Map());
	const last = content.get(source.contentIndex);
	if (last?.text === text) return last.summary;
	const summary = readOverviewText(text);
	content.set(source.contentIndex, { text, summary });
	return summary;
}

function question(part: LhViewPart): { text: string; status: OverviewQuestionStatus } | undefined {
	if (part.state === "input-streaming" || part.state === "output-error") return;
	if (part.pluginQuestion) {
		if (part.pluginQuestion.status !== "posed") return;
		const { snapshot } = part.pluginQuestion;
		const details = part.result?.details ?? part.output;
		const answer = readPluginQuestionAnswer(details, snapshot);
		const cancellation = readPluginQuestionCancellation(details, snapshot);
		if (cancellation && cancellation.reason !== "dismissed") return;
		// Plugins can author grading in any shape. Only the host's built-in
		// answers have a common, authoritative binary verdict to display here.
		return { text: snapshot.input.question, status: answer ? "answered" : cancellation ? "dismissed" : "pending" };
	}
	const tool = part.type.slice(5);
	if (!part.type.startsWith("tool-") || !(QUESTION_TOOLS as readonly string[]).includes(tool)) return;
	const answer = part.state === "output-available" ? part.output as QuestionAnswerData | undefined : undefined;
	const text = answer?.questionText ?? parseQuestionInput(tool, part.input)?.question;
	if (typeof text !== "string" || !text.trim()) return;
	const status = answer?.dismissed ? "dismissed" : !answer ? "pending" : answer.kind !== "quiz" ? "answered"
		: answer.dontKnow ? "did not know" : answer.correct === true ? "correct" : answer.correct === false ? "incorrect" : "answered";
	return { text, status };
}

type ProtoTurn = {
	id: string;
	prose?: OverviewTurn["prose"];
	children: OverviewChild[];
};

/** A browser-only projection of the transcript in reading order. Tutor turns
 * use the same learner-answer seams as Side Question, not provider steps or
 * billing entries. Phase cuts may additionally split a continuous group. */
export function sessionOverview(rows: readonly LhViewMessage[], entriesAtAnswer: ReadonlyMap<string, ReadonlyMap<number, string>>,
	phaseByRow: readonly Phase3[], identify: SourceIdentifier): OverviewPhase[] {
	const phases: OverviewPhase[] = [{ phase: "probe", entries: [] }];
	let section = phases[0]!;
	let turn: ProtoTurn | undefined;
	const flush = () => {
		if (!turn) return;
		const { id, children, prose } = turn;
		turn = undefined;
		let heading: OverviewTurn["heading"];
		for (const child of children) {
			if (child.kind === "heading" && (!heading || child.depth < heading.depth)) heading = child;
		}
		if (prose || children.length) section.entries.push({ kind: "turn", id, heading, prose,
			children: children.filter(child => child !== heading) });
	};
	const phase = (next: Phase3) => {
		if (next === section.phase) return;
		flush();
		section = { phase: next, entries: [] };
		phases.push(section);
	};
	const start = (id: string) => turn ??= { id, children: [] };

	for (const [index, row] of rows.entries()) {
		if (row.role === "assistant") {
			const seams = entriesAtAnswer.get(row.id);
			const teach = transcriptTeachingCut(row, index, phaseByRow);
			if (teach === -1) phase("teach");
			for (const [position, part] of row.parts.entries()) {
				if (seams?.has(position)) flush();
				if (teach === position) phase("teach");
				if (part.type === "text" && part.text?.trim()) {
					const id = identify(part);
					if (!id) continue;
					const current = start(id);
					const summary = summarize(part, part.text);
					if (summary.preview) current.prose ??= { text: summary.preview, markdown: summary.previewMarkdown, target: { id } };
					for (const { depth, index, text, markdown } of summary.headings) current.children.push({ kind: "heading", depth, text, markdown, target: { id, heading: { index, depth } } });
					continue;
				}
				const details = question(part);
				if (!details) continue;
				const id = identify(part);
				if (!id) continue;
				const summary = summarize(part, repairMathForDisplay(details.text));
				start(id).children.push({ kind: "question", status: details.status,
					text: summary.preview || summary.headings[0]?.text || "Question",
					markdown: summary.previewMarkdown || summary.headings[0]?.markdown || "", target: { id } });
			}
			if (seams?.has(row.parts.length)) flush();
			continue;
		}

		if (row.parts.some(part => part.type === "data-probe-handoff")) { phase("plan"); continue; }
		const artifact = row.parts.find(part => part.type === "data-subagent-artifact")?.data as SubagentArtifactData | undefined;
		if (artifact?.kind === "demo") {
			const demo = artifact.result as DemoResult;
			const id = identify(row);
			if (id && typeof demo?.title === "string" && typeof demo.html === "string" && demo.html.length) {
				flush();
				section.entries.push({ kind: "demo", text: compactOverviewText(demo.title) || "Demo", target: { id } });
			}
			continue;
		}
		if (isSubagentSteer(row)) continue;
		const lines = row.parts.filter(part => part.type === "text").map(part => part.text ?? "").join("\n");
		const text = compactOverviewText(citationsToReadableText(lines));
		if (!text && !row.parts.some(part => part.type === "image")) continue;
		flush();
		const id = identify(row);
		if (id) section.entries.push({ kind: "learner", id, text: text || "Image", target: { id } });
	}
	flush();
	return phases;
}
