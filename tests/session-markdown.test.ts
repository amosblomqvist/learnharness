/**
 * The shared session-markdown engine (core/session-markdown.ts, owner ruling
 * 2026-09-27): ONE renderer for the extractor's source view and the future
 * user-facing session export — id-anchored speaker blocks, readable
 * quiz/recall/question blocks, one-line notes for other tools. Pinned here:
 * block shapes, anchor handling (on/off), title header, empty-message
 * skipping, and content parity with the coverage line builder.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { messageMarkdown, sessionMarkdown } from "../src/core/session-markdown.ts";
import { serializeCitation } from "../src/core/citations.ts";
import { messageViewLines } from "../src/core/coverage.ts";
import { coverageSlots } from "../src/core/coverage.ts";
import { newThinkingMessage, newAnswerResult } from "../src/core/native-messages.ts";
import { buildAnswer, questionDisplayOptions, type AnswerRequest, type QuestionData } from "../src/core/question-core.ts";
import { sideChatLessonDocument } from "../src/core/side-chat.ts";
import { fromMarkdown } from "mdast-util-from-markdown";

function user(id: string, text: string): LhMessage {
	return { id, role: "user", content: text, timestamp: Date.now() } as never;
}

function teacher(id: string, text: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop",
		timestamp: Date.now(),
	} as never;
}

function result(
	id: string,
	toolCallId: string,
	toolName: string,
	details: unknown,
	isError = false,
): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details,
		isError,
		timestamp: Date.now(),
	} as never;
}

/** An assistant message carrying one toolCall part (the practice join's
 *  call side — args live HERE, the results are bare acks). */
function callMsg(id: string, callId: string, name: string, args: unknown): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name, arguments: args }],
		api: "openai-completions",
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop",
		timestamp: Date.now(),
	} as never;
}

describe("messageMarkdown", () => {
	it("renders speaker blocks with the id anchor", () => {
		const md = messageMarkdown(user("u1", "teach me the chain rule"), "u1");
		assert.equal(md, "### Learner · u1\n\nteach me the chain rule");
		const md2 = messageMarkdown(teacher("a1", "The derivative measures change."), "a1");
		assert.equal(md2, "### Teacher · a1\n\nThe derivative measures change.");
	});

	it("anchors off — the same document without the ids (the user export)", () => {
		const md = messageMarkdown(user("u1", "hello"), "u1", false);
		assert.equal(md, "### Learner\n\nhello");
	});

	it("quiz blocks: question + outcome + the learner's note", () => {
		const md = messageMarkdown(
			result("r1", "q1", "quiz", { questionText: "What is a derivative?", correct: false, dontKnow: false, note: "mixed up signs" }),
			"r1",
		)!;
		assert.match(md, /^### Quiz · r1$/m);
		assert.match(md, /\*\*Q:\*\* What is a derivative\?/);
		assert.match(md, /The learner answered incorrectly\./);
		assert.match(md, /\*\(his thinking: mixed up signs\)\*/);
	});

	it("explain results: the learner's own words are shown", () => {
		const md = messageMarkdown(
			result("r1", "e1", "explain", { questionText: "Why does Mercury stay near the Sun?", text: "it never strays far" }),
			"r1",
		)!;
		assert.match(md, /^### Recall check · r1$/m);
		assert.match(md, /The learner answered in his own words: it never strays far/);
	});

	it("probe-phase questions export under their own names (owner, 2026-10-09)", () => {
		const probe = messageMarkdown(
			result("r1", "p1", "probe", { questionText: "What is a derivative?", correct: true, dontKnow: false }),
			"r1",
		)!;
		assert.match(probe, /^### Probe · r1$/m);
		const recall = messageMarkdown(
			result("r2", "rr1", "recall", { questionText: "Why does Mercury stay near the Sun?", text: "it never strays far" }),
			"r2",
		)!;
		assert.match(recall, /^### Recall · r2$/m);
	});

	it("ask blocks: question + chosen options + free text", () => {
		const chosen = messageMarkdown(
			result("r1", "a1", "ask_user_question", { questionText: "Which way?", answers: ["second"], other: "also the third" }),
			"r1",
		)!;
		assert.match(chosen, /^### Question · r1$/m);
		assert.match(chosen, /The learner chose: second, also the third/);
		const recorded = messageMarkdown(
			result("r3", "a3", "ask_user_question", {
				questionText: "Which way?",
				answers: [{ label: "second", value: "b", index: 2 }, { label: "third", value: "c", index: 3 }],
				other: "also the fourth",
			}),
			"r3",
		)!;
		assert.match(recorded, /The learner chose: second, third, also the fourth$/m, "stored option records render by label, followed by Other");
		assert.doesNotMatch(recorded, /object Object/);
		const free = messageMarkdown(
			result("r2", "a2", "ask_user_question", { questionText: "Why?", text: "because" }),
			"r2",
		)!;
		assert.match(free, /The learner answered: because/);
	});

	it("ask blocks: malformed option labels are not stringified", () => {
		const md = messageMarkdown(
			result("r1", "a1", "ask_user_question", {
				questionText: "Which way?",
				answers: [null, {}, { label: {} }, { label: 42 }, { label: "first", value: "a", index: 1 }],
			}),
			"r1",
		)!;
		assert.match(md, /The learner chose: first$/m);
		assert.doesNotMatch(md, /object Object/);
	});

	it("other clean tool results: one line; failed calls and markers: nothing", () => {
		assert.equal(messageMarkdown(result("r1", "j1", "research", { brief: "long" }), "r1"), "### Tool · r1\n\n*research result delivered*");
		assert.equal(messageMarkdown(result("r2", "j2", "research", {}, true), "r2"), null, "a failed call is retry context");
		assert.equal(messageMarkdown(user("u3", "   "), "u3"), null, "empty text renders nothing");
	});
});

describe("sessionMarkdown — the practice join (owner-approved, 2026-10-06)", () => {
	it("a problem result renders the POSE's statement, joined off the call id", () => {
		const messages = [
			callMsg("a1", "call-p1", "problem", {
				statement: "Push the prior through the learning transition.",
				mode: "recall",
				target: [],
				modelSolution: "Two phases, in forced order.",
			}),
			result("r1", "call-p1", "problem", null),
		];
		const md = sessionMarkdown(messages);
		assert.ok(md.includes("### Problem"), "the Problem heading renders");
		assert.ok(md.includes("Push the prior through the learning transition."), "the statement renders");
		assert.ok(!md.includes("Two phases"), "the solution does NOT leak at pose time");
	});

	it("a conclude result renders outcome + verdict + the pose's model solution as the reveal", () => {
		const messages = [
			callMsg("a1", "call-p1", "problem", {
				statement: "Compute P(knows | correct).",
				modelSolution: "Bayes, twice over.",
			}),
			result("r1", "call-p1", "problem", null),
			callMsg("a2", "call-c1", "conclude", { outcome: "solvedWithHints", verdict: "Right answer, one nudge." }),
			result("r2", "call-c1", "conclude", null),
		];
		const md = sessionMarkdown(messages);
		assert.ok(md.includes("### Concluded"), "the Concluded heading renders");
		assert.ok(md.includes("**Solved with hints.** Right answer, one nudge."), "outcome reads as prose, then the verdict");
		assert.ok(md.includes("> **Model solution**"), "the reveal block quotes the committed solution");
		assert.ok(md.includes("> Bayes, twice over."), "the solution text carries the blockquote prefix");
	});

	it("a dismissed problem concludes without leaking the model solution", () => {
		const messages = [
			callMsg("a1", "call-p1", "problem", { statement: "Derive the posterior.", modelSolution: "The answer." }),
			result("r1", "call-p1", "problem", null),
			callMsg("a2", "call-c1", "conclude", { outcome: "dismissed" }),
			result("r2", "call-c1", "conclude", null),
		];
		const md = sessionMarkdown(messages);
		assert.ok(md.includes("The learner skipped this problem."), "the dismissal reads as a skip");
		assert.ok(!md.includes("The answer."), "no reveal on a skipped problem — the card's refusal law");
		assert.ok(md.includes("### Problem"), "the statement still renders (it was on screen)");
	});

	it("an errored pose renders nothing — the failed-tool law holds for practice", () => {
		const messages = [
			callMsg("a1", "call-p1", "problem", { statement: "Never acked." }),
			result("r1", "call-p1", "problem", null, true),
		];
		const md = sessionMarkdown(messages);
		assert.ok(!md.includes("### Problem"), "no problem block");
		assert.ok(!md.includes("Never acked."), "no statement either — the pose never happened");
	});
});

describe("sessionMarkdown", () => {
	it("assembles blocks in order under the title header, skipping nothings", () => {
		const md = sessionMarkdown([user("u1", "go"), teacher("a1", "First."), user("u2", "  ")], { title: "My session" });
		assert.equal(md, "# My session\n\n### Learner · u1\n\ngo\n\n### Teacher · a1\n\nFirst.");
	});

	it("no title → no header; anchors default on", () => {
		const md = sessionMarkdown([user("u1", "go")]);
		assert.equal(md, "### Learner · u1\n\ngo");
	});

	it("the seam split (owner, 2026-09-28): teacher prose renders in BOTH; the rest renders ONLY here", () => {
		// The extraction view became TEACHER-PROSE-ONLY: its line builder
		// yields lines for teacher text alone. This engine keeps the FULL
		// session format for the future user-facing export — so parity now
		// holds exactly for teacher prose, and everything else (learner,
		// quiz, tool results) is markdown-only.
		const messages: LhMessage[] = [
			user("u1", "teach me"),
			teacher("a1", "The chain rule multiplies local rates."),
			result("r1", "q1", "quiz", { questionText: "Q?", correct: true, dontKnow: false }),
			result("r2", "j1", "research", { brief: "b" }),
			result("r3", "j2", "research", {}, true),
		];
		for (const message of messages) {
			const isTeacher = (message as { role?: string }).role === "assistant";
			const hasLines = messageViewLines(message, message.id).length > 0;
			const hasMarkdown = messageMarkdown(message, message.id) !== null;
			assert.equal(hasLines, isTeacher && hasMarkdown, `view lines follow teacher prose for ${message.id}`);
		}
	});
});

describe("learner record exports", () => {
	const exportSession = (messages: LhMessage[]) => sessionMarkdown(messages, { anchors: false, learnerRecord: true });

	for (const tool of ["quiz", "probe", "explain", "recall", "ask_user_question"]) {
		it(`${tool}: exports current thinking and falls back to the legacy note`, () => {
			const modern = result("r1", "q1", tool, { questionText: "Q?", thinking: "current thought", note: "obsolete thought" });
			const older = result("r2", "q2", tool, { questionText: "Q2?", note: "legacy thought" });
			const md = exportSession([modern, older]);
			assert.match(md, /\*\*Thinking:\*\*\n\n> current thought/);
			assert.match(md, /\*\*Thinking:\*\*\n\n> legacy thought/);
			assert.doesNotMatch(md, /obsolete thought/);
		});
	}

	it("keeps reading thinking distinct from question thinking, including skipped and don't-know checks", () => {
		const md = exportSession([
			result("r1", "q1", "quiz", { questionText: "Q?", dontKnow: true, correct: false, readingThinking: "while reading", thinking: "not sure" }),
			result("r2", "q2", "explain", { questionText: "Why?", dismissed: true, readingThinking: "before skipping", thinking: "drafted thought" }),
		]);
		assert.match(md, /The learner did not know\./);
		assert.doesNotMatch(md, /answered incorrectly|Confidence/);
		assert.match(md, /\*\*Reading thinking:\*\*\n\n> while reading/);
		assert.match(md, /\*\*Thinking:\*\*\n\n> not sure/);
		assert.match(md, /The learner skipped this check\./);
		assert.match(md, /\*\*Reading thinking:\*\*\n\n> before skipping/);
		assert.match(md, /\*\*Thinking:\*\*\n\n> drafted thought/);
	});

	it("shows confidence including zero, without inventing confidence for old answers", () => {
		const md = exportSession([
			...[0, 50, 100, undefined].map(confidence => result("r", "q", "quiz", { questionText: "Q?", correct: false, confidence })),
			result("p", "q", "probe", { questionText: "Probe?", correct: true, confidence: 90 }),
		]);
		assert.deepEqual([...md.matchAll(/\*\*Confidence:\*\* (\d+)%/g)].map(match => match[1]), ["0", "50", "100", "90"]);
	});

	it("shows shuffled options in the recorded display order with the choice marked, not the authored order", () => {
		const md = exportSession([result("r1", "q1", "quiz", {
			questionText: "What falls faster?",
			options: [{ index: 1, label: "Neither" }, { index: 2, label: "Heavy object" }, { index: 3, label: "Light object" }],
			optionOrder: { A: 3, B: 1, C: 2 },
			answers: [{ index: 2, label: "Heavy object", value: "private-value" }],
			correct: false,
		})]);
		assert.match(md, /- A\. Neither\n- B\. \*\(chosen\)\* Heavy object\n- C\. Light object/);
		assert.doesNotMatch(md, /private-value/);
	});

	it("supports unlettered multi-select probes and legacy selections with and without options", () => {
		const md = exportSession([
			result("r1", "p1", "probe", {
				questionText: "Which?", options: [{ index: 1, label: "First" }, { index: 2, label: "Second" }, { index: 3, label: "Third" }],
				answers: [{ index: 1, label: "First" }, { index: 3, label: "Third" }], correct: true,
			}),
			result("r2", "p2", "quiz", { questionText: "Old?", options: [{ index: 1, label: "Old first" }, { index: 2, label: "Old second" }], answers: ["Old second"] }),
			result("r3", "p3", "quiz", { questionText: "Older?", answers: ["No snapshot", { label: "Another choice" }] }),
		]);
		assert.match(md, /- \*\(chosen\)\* First\n- Second\n- \*\(chosen\)\* Third/);
		assert.match(md, /- Old first\n- \*\(chosen\)\* Old second/);
		assert.match(md, /\*\*Chosen options \(recorded text\):\*\*\n\n> No snapshot\n\n> Another choice/);
		assert.doesNotMatch(md, /- [A-Z]\. /);
	});

	it("does not invent a choice when legacy labels are ambiguous or the learner didn't know", () => {
		const md = exportSession([
			result("r1", "q1", "quiz", { questionText: "Which?", options: [{ index: 1, label: "Same" }, { index: 2, label: "Same" }], answers: ["Same"] }),
			result("r2", "q2", "quiz", { questionText: "Unknown?", options: [{ index: 1, label: "One" }, { index: 2, label: "Two" }], optionOrder: { A: 2, B: 1 }, answers: [], dontKnow: true, correct: false }),
		]);
		assert.match(md, /- Same\n- Same[\s\S]*\*\*Chosen options \(recorded text\):\*\*\n\n> Same/);
		assert.match(md, /- A\. One\n- B\. Two[\s\S]*The learner did not know\./);
		assert.doesNotMatch(md, /\*\(chosen\)\*|Confidence/);
	});

	it("retains ask choices and Other, and free recall text", () => {
		const md = exportSession([
			result("r1", "q1", "ask_user_question", { questionText: "Which?", answers: [{ label: "First", value: "a", index: 1 }, "Second"], other: "Something else" }),
			result("r2", "q2", "recall", { questionText: "Why?", text: "In my own words" }),
			result("r3", "q3", "ask_user_question", { questionText: "Explain?", text: "My answer" }),
		]);
		assert.match(md, /\*\*Chosen options \(recorded text\):\*\*\n\n> First\n\n> Second/);
		assert.match(md, /\*\*Other:\*\*\n\n> Something else/);
		assert.match(md, /The learner answered in his own words: In my own words/);
		assert.match(md, /The learner answered: My answer/);
	});

	it("uses real ask answer records to distinguish duplicate labels, comma labels, and Other", () => {
		const authored = [{ label: "Same", value: "first" }, { label: "Same", value: "second" }, { label: "A, B", value: "third" }];
		function makeAnswer(multiSelect: boolean, request: AnswerRequest): LhMessage[] {
			const input = { question: "Which?", options: authored, multiSelect };
			const q: QuestionData = { id: "ask1", kind: "ask", question: input.question, mode: multiSelect ? "multi-select" : "single-select", ...questionDisplayOptions(authored, "ask", multiSelect, "ask1"), createdAt: "2026-01-01" };
			return [callMsg("a1", q.id, "ask_user_question", input), newAnswerResult(q.id, "ask_user_question", buildAnswer(q, request, "ask_user_question"))];
		}
		const duplicate = makeAnswer(false, { values: ["second"] });
		assert.match(exportSession(duplicate), /- A\. Same\n- B\. \*\(chosen\)\* Same\n- C\. A, B/);
		assert.equal(sessionMarkdown(duplicate, { anchors: false }), "### Question\n\n**Q:** Which?\n\nThe learner chose: Same");
		const other = exportSession(makeAnswer(false, { other: "A, B" }));
		assert.match(other, /- A\. Same\n- B\. Same\n- C\. A, B\n\n\*\*Other:\*\*\n\n> A, B/);
		assert.doesNotMatch(other, /\*\(chosen\)\*/);
		const multi = makeAnswer(true, { values: ["first", "third"], other: "A" });
		assert.match(exportSession(multi), /- \*\(chosen\)\* Same\n- Same\n- \*\(chosen\)\* A, B\n\n\*\*Other:\*\*\n\n> A/);
		assert.equal(sessionMarkdown(multi, { anchors: false }), "### Question\n\n**Q:** Which?\n\nThe learner chose: Same, A, B, A");
	});

	for (const tool of ["quiz", "probe", "ask_user_question"]) {
		it(`${tool}: older answers infer letters from the preceding matching call, never from a later reused id`, () => {
			const kind = tool === "ask_user_question" ? "ask" : "quiz";
			const authored = [{ label: "Mercury", value: "m" }, { label: "Venus", value: "v" }, { label: "Earth", value: "e" }];
			const args = { question: "Which planet?", options: authored, correctAnswer: "v", explanation: "Why." };
			const q: QuestionData = { id: "q2", kind, question: args.question, mode: "single-select", ...questionDisplayOptions(authored, kind, false, "q2"), optionOrder: undefined, createdAt: "2026-01-01" };
			if (kind === "quiz") assert.notDeepEqual(q.options, authored, "exercise a nonidentity shuffle");
			const answer = newAnswerResult(q.id, tool, buildAnswer(q, { values: ["v"] }, tool));
			const single = callMsg("a1", q.id, tool, args);
			const multi = callMsg("a2", q.id, tool, { ...args, multiSelect: "true" });
			const lines = q.options.map((o, i) => `- ${String.fromCharCode(65 + i)}. ${o.value === "v" ? "*(chosen)* " : ""}${o.label}`).join("\n");
			assert.ok(exportSession([single, answer, multi]).includes(lines));
			assert.doesNotMatch(exportSession([multi, answer, single]), /^- [A-Z]\. /m);
			assert.doesNotMatch(exportSession([answer, single]), /^- [A-Z]\. /m);
			assert.doesNotMatch(exportSession([callMsg("wrong", q.id, "other_tool", args), answer, single]), /^- [A-Z]\. /m);
		});
	}

	it("puts the chosen marker before a multiline Markdown label", () => {
		const md = exportSession([result("r1", "q1", "quiz", {
			questionText: "Which?", options: [{ index: 1, label: "**Formula**\n\n```\nx = 1" }, { index: 2, label: "Next option" }], optionOrder: { A: 1, B: 2 }, answers: [{ index: 1, label: "**Formula**\n\n```\nx = 1" }], correct: true,
		})]);
		assert.match(md, /- A\. \*\(chosen\)\* \*\*Formula\*\*\n  \n  ```\n  x = 1\n- B\. Next option/);
		assert.equal(fromMarkdown(md).children.filter(node => node.type === "heading").length, 1);
	});

	it("includes practice thinking in order without marker ids, private marker text, or model reasoning", () => {
		const note = newThinkingMessage("private-problem-id", "my working");
		note.content = "private model-facing marker";
		const model = teacher("a1", "Visible teaching");
		if (model.role === "assistant") model.content.unshift({ type: "thinking", thinking: "private reasoning" });
		const md = exportSession([model, note, newThinkingMessage("private-problem-id", "my revision"), result("r", "failed", "quiz", { thinking: "failed call output" }, true)]);
		assert.match(md, /Visible teaching[\s\S]*### Learner \(notes on the problem\)[\s\S]*my working[\s\S]*my revision/);
		assert.doesNotMatch(md, /private-problem-id|private model-facing marker|private reasoning|failed call output/);
	});

	it("timestamps every emitted block and the title in UTC, retaining millisecond precision", () => {
		const timestamp = Date.parse("2026-12-08T08:30:01.234+01:00");
		const me = { ...user("u1", "hello"), timestamp };
		const reply = { ...teacher("a1", "hi"), timestamp: timestamp + 1 };
		if (reply.role === "assistant") reply.content.push({ type: "text", text: "more" });
		const md = sessionMarkdown([me, reply, { ...result("r", "q", "quiz", { questionText: "Q?" }), timestamp: timestamp + 2 }], {
			title: "Learning", anchors: false, learnerRecord: true, createdAt: "2026-12-08T08:00:00+01:00",
		});
		assert.match(md, /^# Learning\n\n\*\*Created:\*\* 2026-12-08T07:00:00\.000\+00:00/);
		assert.deepEqual(md.match(/^### .*$/gm), [
			"### Learner · 2026-12-08T07:30:01.234+00:00",
			"### Teacher · 2026-12-08T07:30:01.235+00:00",
			"### Teacher · 2026-12-08T07:30:01.235+00:00",
			"### Quiz · 2026-12-08T07:30:01.236+00:00",
		]);
		const old = { ...me, timestamp: undefined } as unknown as LhMessage;
		assert.match(exportSession([old]), /### Learner · time unavailable/);
	});

	it("keeps learner Markdown (including unclosed fences and headings) within its own block", () => {
		const md = exportSession([
			user("u1", "### Not a speaker heading\n\n```js\nconst x = 1;"),
			result("r1", "q1", "recall", { questionText: "Why?", text: "### My answer", thinking: "```\nunfinished code", readingThinking: "# My reading notes" }),
			newThinkingMessage("p1", "~~~\nmy working"),
			teacher("a1", "Next explanation."),
		]);
		const headings = fromMarkdown(md).children.filter(node => node.type === "heading");
		assert.equal(headings.length, 4, "only the four actual message headings are top-level headings");
		assert.match(md, /const x = 1;/);
		assert.match(md, /unfinished code/);
		assert.match(md, /my working/);
		assert.match(md, /Next explanation/);
	});

	it("preserves the non-export output and side-chat model document byte-for-byte", () => {
		const messages = [
			callMsg("a1", "p1", "problem", { statement: "Find x.", modelSolution: "x = 2." }),
			result("r1", "p1", "problem", null),
			newThinkingMessage("p1", "my working"),
			callMsg("a2", "c1", "conclude", { outcome: "solved", verdict: "Right." }),
			result("r2", "c1", "conclude", null),
		];
		const shared = "### Problem\n\nFind x.\n\n### Concluded\n\n**Solved.** Right.\n\n> **Model solution**\n>\n> x = 2.";
		assert.equal(sessionMarkdown(messages, { anchors: false }), shared);
		assert.equal(sideChatLessonDocument(messages), shared.replace("### Concluded", "### Learner (notes on the problem)\n\nmy working\n\n### Concluded"));
		assert.equal(sessionMarkdown([result("r", "q", "quiz", { questionText: "Q?", correct: true, thinking: "new", note: "old", confidence: 70, readingThinking: "before" })]), "### Quiz · r\n\n**Q:** Q?\n\nThe learner answered correctly.\n\n*(his thinking: old)*");
	});
});

describe("tutor citations in session markdown", () => {
	it("renders a learner citation as a readable quote, never the raw link", () => {
		const link = serializeCitation({ version: 1, chatId: "c", messageId: "m", text: "x y", start: 0, end: 3, prefix: "", suffix: "", comment: "why" });
		const md = messageMarkdown(user("u1", `see ${link}`), "u1");
		assert.equal(md, "### Learner · u1\n\nsee \n\n> Tutor quote:\n> x y\n\nComment: why");
		const exported = sessionMarkdown([user("u1", `see ${link}`), result("r1", "q1", "quiz", { questionText: "Q?", thinking: link })], { anchors: false, learnerRecord: true });
		assert.match(exported, /> > Tutor quote:\n> > x y/);
		assert.match(exported, /> Comment: why/);
		assert.doesNotMatch(exported, /lh-citation:/);
	});
});
