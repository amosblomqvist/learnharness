import {
	QUESTION_TOOLS, citationsToReadableText, parseQuestionInput, readPluginQuestionAnswer, readPluginQuestionCancellation, repairMathForDisplay,
	transcriptViewSource, type DemoResult, type LhViewMessage, type LhViewPart, type Phase3, type QuestionAnswerData,
	type SubagentArtifactData,
} from "@/src/core";
import { teachingPlanNodes } from "./session-overview-plan";
import { compactOverviewText, OVERVIEW_PREVIEW_SOURCE_LIMIT, readOverviewText, type OverviewHeading } from "./session-overview-text";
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

type OverviewProse = { kind: "prose"; text: string; markdown: string; target: OverviewDestination };
export type OverviewTurnItem = OverviewChild | OverviewProse;

export interface OverviewTurn {
	kind: "turn";
	id: string;
	heading?: Extract<OverviewChild, { kind: "heading" }>;
	passage?: OverviewDestination;
	items: OverviewTurnItem[];
}

export type OverviewEntry = (OverviewTurn | OverviewLearner | OverviewDemo) & { planNodeId?: string };

export interface OverviewPhase {
	phase: Phase3;
	entries: OverviewEntry[];
}

/** A box jumps to this visit, even when the passage's outline rows are
 * filtered out. A live prediction may not have prose to jump to yet. */
export function overviewPlanVisitTarget(entries: readonly OverviewEntry[]): OverviewDestination | undefined {
	let question: OverviewDestination | undefined;
	let fallback: OverviewDestination | undefined;
	for (const entry of entries) {
		if (entry.kind !== "turn") {
			fallback ??= entry.target;
			continue;
		}
		if (entry.passage) return entry.passage;
		question ??= entry.items.find(item => item.kind === "question")?.target;
		fallback ??= entry.items[0]?.target;
	}
	return question ?? fallback;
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
	planNodeId?: string;
	passage?: OverviewDestination;
	items: OverviewTurnItem[];
	hasProse: boolean;
};

/** A browser-only projection of the transcript in reading order. Tutor turns
 * use the same learner-answer seams as Side Question, not provider steps or
 * billing entries. Phase cuts may additionally split a continuous group. */
export function sessionOverview(rows: readonly LhViewMessage[], entriesAtAnswer: ReadonlyMap<string, ReadonlyMap<number, string>>,
	phaseByRow: readonly Phase3[], identify: SourceIdentifier): OverviewPhase[] {
	const planNodes = teachingPlanNodes(rows, phaseByRow);
	const phases: OverviewPhase[] = [{ phase: "probe", entries: [] }];
	let section = phases[0]!;
	let turn: ProtoTurn | undefined;
	const flush = () => {
		if (!turn) return;
		const { id, items, planNodeId, passage } = turn;
		turn = undefined;
		let heading: OverviewTurn["heading"];
		for (const item of items) {
			if (item.kind === "heading" && (!heading || item.depth < heading.depth)) heading = item;
		}
		if (items.length || (planNodeId && passage)) section.entries.push({ kind: "turn", id, heading, passage, items, planNodeId });
	};
	const phase = (next: Phase3) => {
		if (next === section.phase) return;
		flush();
		section = { phase: next, entries: [] };
		phases.push(section);
	};
	const start = (id: string, part: LhViewPart) => {
		const planNodeId = section.phase === "teach" ? planNodes.get(part) : undefined;
		if (turn && turn.planNodeId !== planNodeId) flush();
		return turn ??= { id, planNodeId, items: [], hasProse: false };
	};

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
					const current = start(id, part);
					current.passage ??= { id };
					const summary = summarize(part, part.text);
					const prose = !current.hasProse && summary.preview ? { kind: "prose" as const, text: summary.preview, markdown: summary.previewMarkdown, target: { id } } : undefined;
					let added = false;
					for (const { depth, index, text, markdown, offset } of summary.headings) {
						if (prose && !added && summary.previewOffset < offset) { current.items.push(prose); added = true; }
						current.items.push({ kind: "heading", depth, text, markdown, target: { id, heading: { index, depth } } });
					}
					if (prose && !added) current.items.push(prose);
					current.hasProse ||= !!prose;
					continue;
				}
				const details = question(part);
				if (!details) continue;
				const id = identify(part);
				if (!id) continue;
				const summary = summarize(part, repairMathForDisplay(details.text));
				const heading = summary.headings[0];
				start(id, part).items.push({ kind: "question", status: details.status,
					text: summary.preview || compactOverviewText(heading?.text ?? "") || "Question",
					markdown: summary.preview ? summary.previewMarkdown : (heading && heading.markdown.length <= OVERVIEW_PREVIEW_SOURCE_LIMIT ? heading.markdown : ""),
					target: { id } });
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
				section.entries.push({ kind: "demo", text: compactOverviewText(demo.title) || "Demo", target: { id }, planNodeId: planNodes.get(row) });
			}
			continue;
		}
		if (isSubagentSteer(row)) continue;
		const lines = row.parts.filter(part => part.type === "text").map(part => part.text ?? "").join("\n");
		const text = compactOverviewText(citationsToReadableText(lines));
		if (!text && !row.parts.some(part => part.type === "image")) continue;
		flush();
		const id = identify(row);
		if (id) section.entries.push({ kind: "learner", id, text: text || "Image", target: { id }, planNodeId: planNodes.get(row) });
	}
	flush();
	return phases;
}
