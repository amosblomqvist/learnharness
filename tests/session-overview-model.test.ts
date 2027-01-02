import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newAnswerResult, phaseTimeline, projectView, sideEntryPoints, type LhMessage } from "../src/core";
import { overviewPlanVisitTarget, sessionOverview } from "../components/session-overview-model";
import { overviewPlanRuns } from "../components/session-overview-plan";
import { transcriptEntryIdentity } from "../components/transcript-entry-identity";

function tutor(id: string, ...content: unknown[]): LhMessage {
	return { role: "assistant", id, content, stopReason: "stop", timestamp: 0 } as LhMessage;
}
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string, id: string, args: object = {}) => ({ type: "toolCall", name, id, arguments: args });
const learner = (id: string, content: string): LhMessage => ({ role: "user", id, content, timestamp: 0 });
const posed = (id: string, question: string, nodeId = "path", type = "check") => call("quiz", id, {
	type, nodeId, question, options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "SECRET",
});
function outline(history: LhMessage[]) {
	const rows = projectView(history);
	const phases = phaseTimeline(rows);
	const ids = transcriptEntryIdentity(history);
	return sessionOverview(rows, sideEntryPoints(history, rows), phases, source => ids.entry(source, "overview"));
}

describe("session overview", () => {
	it("splits at the transcript's phase cuts, including inside an assistant group", () => {
		const phaseResult = { role: "toolResult", id: "probe-result", toolName: "probe_done", toolCallId: "done", details: { ok: true }, content: [], isError: false, timestamp: 0 } as LhMessage;
		const handoff = { role: "custom", id: "handoff", customType: "probe-handoff", content: "INTERNAL", timestamp: 0 } as LhMessage;
		const result = outline([
			learner("me", "How does this work?"), tutor("probe", text("Let’s find out."), call("probe_done", "done")), phaseResult, handoff,
			tutor("plan", text("# The plan")), tutor("teach", text("## Walk the path"), posed("q", "Where to next?")),
		]);
		assert.deepEqual(result.map(section => [section.phase, section.entries.map(entry => entry.kind === "turn" ? entry.heading?.text ?? entry.items.find(item => item.kind === "prose")?.text : entry.text)]), [
			["probe", ["How does this work?", "Let’s find out."]], ["plan", ["The plan"]], ["teach", ["Walk the path"]],
		]);
	});

	it("keeps questions at the pose, splits on a real answer, and never derives a verdict from the next reply", () => {
		const choice = newAnswerResult("reused", "quiz", { kind: "quiz", questionText: "The first question?", dontKnow: false, correct: false,
			answers: [{ index: 2, label: "B" }], answeredAt: "now" });
		const [probe] = outline([
			tutor("first", text("## Largest so far\n\n### Detail\n\nOpening lines."), posed("reused", "The first question?")),
			choice,
			tutor("second", text("### Reused heading\n\n# Main heading"), posed("reused", "The second question?")),
			tutor("provider-step", text("That’s right!"), { type: "thinking", thinking: "Hidden analysis" }),
		]);
		assert.ok(probe);
		const [first, second] = probe.entries;
		assert.ok(first?.kind === "turn" && second?.kind === "turn");
		assert.equal(probe.entries.length, 2);
		assert.deepEqual([first.heading?.text, first.items.find(item => item.kind === "prose")?.text, second.heading?.text], ["Largest so far", "Opening lines.", "Main heading"]);
		const firstQuestion = first.items.find(item => item.kind === "question"), secondQuestion = second.items.find(item => item.kind === "question");
		assert.ok(firstQuestion?.kind === "question" && secondQuestion?.kind === "question");
		assert.deepEqual([firstQuestion.status, secondQuestion.status], ["incorrect", "pending"]);
		assert.notEqual(firstQuestion.target.id, secondQuestion.target.id);
		assert.doesNotMatch(JSON.stringify(probe), /Hidden analysis|SECRET/);
	});

	it("keeps chronological Plan runs, backfills a check's prose, and opens predictions at the pose", () => {
		const phaseResult = { role: "toolResult", id: "probe-result", toolName: "probe_done", toolCallId: "done", details: { ok: true }, content: [], isError: false, timestamp: 0 } as LhMessage;
		const handoff = { role: "custom", id: "handoff", customType: "probe-handoff", content: "INTERNAL", timestamp: 0 } as LhMessage;
		const demo = { role: "custom", id: "demo", customType: "subagent-steer", content: "INTERNAL", timestamp: 0,
			details: { kind: "demo", jobId: "job", toolCallId: "demo-call", result: { title: "A drawing", tested: true, html: "<div/>" } } } as LhMessage;
		const teaching = outline([
			learner("me", "How does this work?"), tutor("probe", call("probe_done", "done")), phaseResult, handoff,
			tutor("plan", text("# The plan")), tutor("first", text("# Intro to A"), posed("qa", "A check?", "a")),
			learner("followup", "Say more about A"), tutor("lead-in", text("# One more point about A"), posed("qb", "Predict B?", "b", "predict")),
			tutor("b-teaching", text("# B explained")), demo, tutor("b-check", posed("qbc", "Check B?", "b")),
			tutor("back", text("# Back to A"), posed("qac", "Check A again?", "a")),
			tutor("unknown", text("# An old topic"), posed("qo", "Check the old topic?", "deleted")),
		]).find(section => section.phase === "teach");
		assert.ok(teaching);
		const runs = overviewPlanRuns(teaching.entries, { version: 1,
			nodes: ["a", "b", "untaught"].map(id => ({ id, title: id })), edges: [{ from: "a", to: "b" }, { from: "b", to: "untaught" }] });
		assert.deepEqual(runs.map(run => [run.node?.id, run.arrowToNext, run.entries.flatMap(entry => entry.kind === "turn"
			? entry.items.filter(item => item.kind !== "prose").map(item => item.text) : [entry.text])]), [
			["a", true, ["Intro to A", "A check?", "Say more about A", "One more point about A"]],
			["b", false, ["Predict B?", "B explained", "A drawing", "Check B?"]],
			["a", false, ["Back to A", "Check A again?"]],
			[undefined, false, ["An old topic", "Check the old topic?"]],
		]);
		const targets = runs.slice(0, 3).map(run => overviewPlanVisitTarget(run.entries));
		assert.deepEqual(targets, runs.slice(0, 3).map(run => {
			const heading = run.entries.flatMap(entry => entry.kind === "turn" ? entry.items : []).find(item => item.kind === "heading");
			return { id: heading?.target.id };
		}));
		assert.ok(targets.every(Boolean));
		assert.notEqual(targets[0]?.id, targets[2]?.id, "the revisit jumps to its own passage");
	});

	it("can jump to a new visit's prediction before its teaching passage exists", () => {
		const question = { id: "waiting" };
		assert.equal(overviewPlanVisitTarget([
			{ kind: "turn", id: "first", planNodeId: "node", items: [{ kind: "question", status: "pending", text: "Predict?", markdown: "Predict?", target: question }] },
			{ kind: "demo", text: "Background delivery", target: { id: "demo" }, planNodeId: "node" },
		]), question);
	});

	it("uses neutral statuses for a dismissal or an ungraded question and places a playable demo at delivery", () => {
		const dismissed = newAnswerResult("a", "quiz", { kind: "quiz", dismissed: true, questionText: "Dismiss this?", dontKnow: false, answers: [], answeredAt: "now" });
		const other = newAnswerResult("b", "ask_user_question", { kind: "ask", questionText: "Your preference?", dontKnow: false, answers: [], text: "My words", answeredAt: "now" });
		const steer = { role: "custom", id: "demo", customType: "subagent-steer", content: "Raw delivery envelope", timestamp: 0,
			details: { kind: "demo", jobId: "job", toolCallId: "original-request", result: { title: "Interactive rings", tested: true, html: "<div/>" } } } as LhMessage;
		const [section] = outline([tutor("ask", posed("a", "Dismiss this?"), call("ask_user_question", "b")), dismissed, other,
			steer, tutor("after", text("Back to the lesson."))]);
		assert.ok(section);
		const [before, artifact, after] = section.entries;
		assert.ok(before?.kind === "turn" && artifact?.kind === "demo" && after?.kind === "turn");
		assert.deepEqual(before.items.map(c => c.kind === "question" && c.status), ["dismissed", "answered"]);
		assert.equal(artifact.text, "Interactive rings");
		assert.equal(after.items.find(item => item.kind === "prose")?.text, "Back to the lesson.");
		assert.doesNotMatch(JSON.stringify(section), /Raw delivery envelope|My words/);
	});
});
