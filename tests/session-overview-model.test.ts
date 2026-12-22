import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newAnswerResult, phaseTimeline, projectView, sideEntryPoints, type LhMessage } from "../src/core";
import { sessionOverview } from "../components/session-overview-model";
import { transcriptEntryIdentity } from "../components/transcript-entry-identity";

function tutor(id: string, ...content: unknown[]): LhMessage {
	return { role: "assistant", id, content, stopReason: "stop", timestamp: 0 } as LhMessage;
}
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string, id: string, args: object = {}) => ({ type: "toolCall", name, id, arguments: args });
const learner = (id: string, content: string): LhMessage => ({ role: "user", id, content, timestamp: 0 });
const posed = (id: string, question: string) => call("quiz", id, {
	type: "check", nodeId: "path", question, options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "SECRET",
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
		assert.deepEqual(result.map(section => [section.phase, section.entries.map(entry => entry.kind === "turn" ? entry.heading?.text ?? entry.prose?.text : entry.text)]), [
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
		assert.deepEqual([first.heading?.text, first.prose?.text, second.heading?.text], ["Largest so far", "Opening lines.", "Main heading"]);
		const firstQuestion = first.children[1], secondQuestion = second.children[1];
		assert.ok(firstQuestion?.kind === "question" && secondQuestion?.kind === "question");
		assert.deepEqual([firstQuestion.status, secondQuestion.status], ["incorrect", "pending"]);
		assert.notEqual(firstQuestion.target.id, secondQuestion.target.id);
		assert.doesNotMatch(JSON.stringify(probe), /Hidden analysis|SECRET/);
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
		assert.deepEqual(before.children.map(c => c.kind === "question" && c.status), ["dismissed", "answered"]);
		assert.equal(artifact.text, "Interactive rings");
		assert.equal(after.prose?.text, "Back to the lesson.");
		assert.doesNotMatch(JSON.stringify(section), /Raw delivery envelope|My words/);
	});
});
