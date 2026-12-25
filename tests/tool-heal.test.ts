/**
 * THE WHITEHEAD INCIDENT PINS (owner, 2026-10-09): glm-5.3 (z-ai via
 * OpenRouter) emitted two argument-wobble shapes in one real session —
 * quiz `type: "\"predict\""` (the literal with quotes baked in; the
 * schema's own description displayed the values quoted+colon) rejected
 * TEN times with byte-identical retries while the lesson never started,
 * and `correctAnswer: [":parmenides"]` (the option value with the JSON
 * key-value colon glued on) rejected four times.
 *
 * The fixes these pins hold:
 *  1. THE STANDARD HEAL EVERYWHERE — healToolRecord wraps every registry
 *     (bareQuestionTools carried NO prepareArguments at all), and the
 *     quote-encoded literal heals before TypeBox validation.
 *  2. THE DEBRIS STRIP AT MEMBERSHIP SEAMS — stripModelValueDebris in
 *     coerceCorrectAnswer (boundary check + grading), normalizeQuizType,
 *     and resolveTargetId.
 *  3. THE DISPLAY MIRROR — the record keeps RAW arguments, so
 *     parseQuizInput heals the same wobble on read (the tool-parts law:
 *     a healed-at-boundary quiz whose display parse rejects is an
 *     invisible pending quiz and a learner lockout).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { healEncodedArguments } from "../src/core/argument-heal.ts";
import { stripModelValueDebris } from "../src/core/value-debris.ts";
import {
	coerceCorrectAnswer,
	normalizeQuizType,
	quizInputObject,
	quizInputProblems,
} from "../src/core/question-core.ts";
import { parseQuizInput } from "../src/core/tool-parts.ts";
import { resolveTargetId } from "../src/core/chains.ts";
import { bareQuestionTools } from "../src/agent/teacher-agent.ts";
import { probeQuizTool } from "../src/agent/tools.ts";
import { createDemoBuilderTools } from "../src/agent/subagents/demo-builder.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";
import { grepTool } from "../src/agent/tools/grep.ts";
import { healToolRecord } from "../src/agent/tools/heal.ts";

/** The incident's exact encoding: the value wrapped in literal quotes. */
function QUOTED(value: string): string {
	return `"${value}"`;
}

// A complete, well-formed teach-quiz input — the incident's call with
// every field valid BUT the wobbled one.
function whiteheadQuiz(type: unknown, correctAnswer: unknown) {
	return {
		question: "What was Parmenides' claim?",
		options: [
			{ label: "Being is changeless and complete", value: "parmenides" },
			{ label: "Becoming is fundamental", value: "heraclitus" },
			{ label: "Split world", value: "split" },
			{ label: "Both unreal", value: "both-illusion" },
		],
		explanation: "What truly *is* cannot come to be or pass away — the flux is appearance.",
		correctAnswer,
		type,
		nodeId: "experience-first",
	};
}

describe("the death-loop shape — quiz type with quotes baked in", () => {
	it("heals the quote-encoded literal (the ten-retry loop)", () => {
		const healed = healEncodedArguments({ type: QUOTED("predict") }, quizInputObject) as {
			type: unknown;
		};
		assert.equal(healed.type, "predict");
	});

	it("END-TO-END: the healed args pass pi-ai validation where the raw threw", () => {
		const raw = whiteheadQuiz(QUOTED("predict"), ["parmenides"]);
		assert.throws(() => {
			validateToolArguments({ name: "quiz", parameters: quizInputObject } as never, {
				id: "call_x",
				type: "toolCall",
				name: "quiz",
				arguments: raw,
			} as never);
		});
		const validated = validateToolArguments(
			{ name: "quiz", parameters: quizInputObject } as never,
			{
				id: "call_x",
				type: "toolCall",
				name: "quiz",
				arguments: healEncodedArguments(raw, quizInputObject),
			} as never,
		);
		assert.equal((validated as { type: unknown }).type, "predict");
	});

	it("WIRING: bareQuestionTools (the registry with NO prepareArguments) now heals", () => {
		const tools = bareQuestionTools();
		const quiz = tools.quiz;
		assert.ok(quiz, "the bare quiz must exist");
		assert.ok(quiz.prepareArguments, "the bare quiz must carry the standard heal");
		const healed = quiz.prepareArguments!(
			whiteheadQuiz(QUOTED("predict"), ["parmenides"]),
		) as { type: unknown };
		assert.equal(healed.type, "predict");
	});

	it("WIRING: the 2026-09-26 string-options shape heals through the bare quiz too", () => {
		// The universal heal covers the ORIGINAL incident's shape as well:
		// options serialized as a JSON string (then healed only on the
		// plan-tree quiz path; the bare registries had nothing).
		const quiz = bareQuestionTools().quiz;
		assert.ok(quiz?.prepareArguments, "the bare quiz must carry the standard heal");
		const input = whiteheadQuiz("predict", ["parmenides"]);
		const stringified = { ...input, options: JSON.stringify(input.options) };
		const healed = quiz.prepareArguments!(stringified) as { options: unknown };
		assert.ok(Array.isArray(healed.options), "the JSON string heals to the array");
		assert.equal(
				(healed.options as Array<{ value?: string }>)[0]?.value,
			"parmenides",
		);
	});
});

describe("the colon shape — correctAnswer with copy-syntax debris", () => {
	it("stripModelValueDebris: the observed shapes heal, interiors stay", () => {
		assert.equal(stripModelValueDebris(":parmenides"), "parmenides");
		assert.equal(stripModelValueDebris(QUOTED("predict")), "predict");
		assert.equal(stripModelValueDebris(`: "primary-external" `), "primary-external");
		assert.equal(stripModelValueDebris("`value`"), "value");
		assert.equal(stripModelValueDebris("a:b"), "a:b"); // interior colon is content
		assert.equal(stripModelValueDebris('["x"]'), '["x"]'); // interior quotes are content (JSON-array strings)
	});

	it("coerceCorrectAnswer cleans non-matching entries (boundary check + grading seam)", () => {
		assert.deepEqual(coerceCorrectAnswer([":parmenides"], ["parmenides"]), ["parmenides"]);
		assert.deepEqual(coerceCorrectAnswer(QUOTED("primary-external"), ["primary-external"]), ["primary-external"]);
	});

	it("the incident's exact call passes the semantic boundary (quizInputProblems)", () => {
		const input = whiteheadQuiz("predict", [":parmenides"]) as Parameters<
			typeof quizInputProblems
		>[0];
		assert.deepEqual(quizInputProblems(input), []);
	});

	it("normalizeQuizType heals a persisted wobbled record", () => {
		assert.equal(normalizeQuizType(QUOTED("predict")), "predict");
		assert.equal(normalizeQuizType('"check"'), "check");
		assert.equal(normalizeQuizType(undefined), undefined);
		assert.equal(normalizeQuizType("bogus"), undefined);
	});

	it("resolveTargetId heals copy-syntax on targets", () => {
		const nodes = [{ id: "experience-first", name: "Experience first" }];
		assert.equal(resolveTargetId(":experience-first", nodes), "experience-first");
		assert.equal(resolveTargetId('"Experience first"', nodes), "experience-first");
		assert.equal(resolveTargetId("nope", nodes), null);
	});
});

describe("the calculus retry loop — an exact answer was incorrectly stripped", () => {
	it("the real probe tool accepts a label with its sentence-final period", async () => {
		const input = {
			question: "Which claim?",
			options: [{ label: "The claim holds." }, { label: "The claim need not hold." }],
			explanation: "The premise does not imply the claim.",
			correctAnswer: "The claim need not hold.",
		};
		const validated = validateToolArguments(probeQuizTool, {
			type: "toolCall",
			id: "calculus-period",
			name: "probe",
			arguments: probeQuizTool.prepareArguments!(input),
		});
		assert.equal(validated.correctAnswer, input.correctAnswer);
		const result = await probeQuizTool.execute("calculus-period", validated);
		assert.notEqual(result.isError, true, "an already-exact answer must not trigger a retry");
		assert.equal(result.terminate, true, "the valid question is posed normally");
	});
});

describe("the display mirror — raw records heal on read", () => {
	it("parseQuizInput renders the incident's persisted raw record (no invisible quiz)", () => {
		const raw = whiteheadQuiz(QUOTED("predict"), [":parmenides"]);
		const parsed = parseQuizInput(raw);
		assert.ok(parsed, "the wobbled record must parse — else the quiz is invisible");
		// The display schema's type is DELIBERATELY a lenient string (old
		// and probe records carry none); the read seam is normalizeQuizType —
		// which strips the recorded wobble to the intended role.
		assert.equal(normalizeQuizType(parsed?.type), "predict");
		// The graded answer resolves to the option despite the recorded colon.
		assert.deepEqual(parsed ? coerceCorrectAnswer(parsed.correctAnswer, parsed.options.map((o) => o.value ?? o.label)) : [], ["parmenides"]);
	});
});

describe("the CR padding shapes — weak-model argument padding", () => {
	/** Real CR control characters (the model's JSON `\r` escape decoded),
	 *  the shape that broke option labels at every `:`, `,`, `;`:
	 *  CommonMark renders a bare CR as a line ending. Synthetic content,
	 *  byte shapes as observed in a recorded glm-5.3-flash session. */
	const REAL_CR_LABEL = "验证损失不再下降\r:训练应当停止\r,否则开始过拟合";
	const CLEAN_LABEL = "验证损失不再下降:训练应当停止,否则开始过拟合";

	function paddedQuiz(label: string) {
		return {
			question: "训练在验证损失停止下降时应该做什么?",
			options: [
				{ label, value: "stop" },
				{ label: "继续训练,接受过拟合", value: "continue" },
			],
			explanation: "验证损失回升是过拟合的信号,应当停止训练。",
			correctAnswer: ["stop"],
		};
	}

	it("strips real CR control characters inside nested option labels", () => {
		const healed = healEncodedArguments(paddedQuiz(REAL_CR_LABEL), quizInputObject) as {
			options: Array<{ label: string }>;
		};
		assert.equal(healed.options[0]?.label, CLEAN_LABEL);
	});

	it("strips literal backslash-r padding inside nested option fields", () => {
		const healed = healEncodedArguments(
			{
				...paddedQuiz("clean"),
				options: [
					{ label: String.raw`验证损失不再下降\r:训练应当停止`, value: String.raw`stop\r` },
					{ label: "继续训练,接受过拟合", value: "continue" },
				],
				correctAnswer: [String.raw`stop\r`],
			},
			quizInputObject,
		) as { options: Array<{ label: string; value?: string }>; correctAnswer: unknown };
		assert.equal(healed.options[0]?.label, "验证损失不再下降:训练应当停止");
		assert.equal(healed.options[0]?.value, "stop");
		assert.deepEqual(healed.correctAnswer, ["stop"]);
	});

	it("strips both encodings in one call", () => {
		const healed = healEncodedArguments(
			{
				...paddedQuiz(REAL_CR_LABEL),
				question: String.raw`训练\r:何时停止?`,
				options: [
					{ label: REAL_CR_LABEL, value: String.raw`stop\r` },
					{ label: String.raw`继续\r,接受过拟合`, value: "continue" },
				],
			},
			quizInputObject,
		) as {
			question: string;
			options: Array<{ label: string; value?: string }>;
		};
		assert.equal(healed.question, "训练:何时停止?");
		assert.equal(healed.options[0]?.label, CLEAN_LABEL);
		assert.equal(healed.options[0]?.value, "stop");
		assert.equal(healed.options[1]?.label, "继续,接受过拟合");
	});

	it("keeps a CRLF as the legitimate break it looks like", () => {
		const healed = healEncodedArguments(
			{ question: "第一行\r\n第二行" },
			quizInputObject,
		) as { question: string };
		assert.equal(healed.question, "第一行\r\n第二行");
	});

	it("keeps CR + letters — the display-math marker for a CR-split command", () => {
		// The presentation layer rebuilds `\right` from CR + `ight`; the heal
		// must not eat that marker (the display-math newline rule's case).
		const source = "Evaluate \\[\\left( a \r" + "ight)\\] carefully.";
		const healed = healEncodedArguments({ question: source }, quizInputObject) as {
			question: string;
		};
		assert.equal(healed.question, source);
	});

	it("strips a bare CR in prose even when the following word forms a TeX command", () => {
		const question = "The answer is on the\rfloor.";
		const healed = healEncodedArguments({ question }, quizInputObject) as { question: string };
		assert.equal(healed.question, "The answer is on thefloor.");
	});

	it("strips the literal backslash-r pair but keeps \\right and \\rho", () => {
		const healed = healEncodedArguments(
			{ question: String.raw`更新式\r \rho 与\right 呢\r?` },
			quizInputObject,
		) as { question: string };
		assert.equal(healed.question, String.raw`更新式 \rho 与\right 呢?`);
	});

	it("keeps a LaTeX row break whose next cell starts with r", () => {
		// `$…p&q\\r&s…$`: the second backslash + `r` is `\\` + content,
		// never padding.
		const matrix = String.raw`$\begin{pmatrix}p&q\\r&s\end{pmatrix}$`;
		const healed = healEncodedArguments({ question: matrix }, quizInputObject) as {
			question: string;
		};
		assert.equal(healed.question, matrix);
	});

	it("strips the literal pair when the letters form no TeX command, keeping the content letter", () => {
		// Padding abutting a variable — `\rh=σ` must leave `h`, the variable,
		// behind rather than rendering the junk command literally.
		const healed = healEncodedArguments(
			{ question: String.raw`每一层的计算是 \rh=σ(Wx+b)` },
			quizInputObject,
		) as { question: string };
		assert.equal(healed.question, String.raw`每一层的计算是 h=σ(Wx+b)`);
	});

	it("gates a real CR on the same command table; other letters lose the CR", () => {
		const stripped = healEncodedArguments(
			{ question: "计算\rh=σ(Wx+b)" },
			quizInputObject,
		) as { question: string };
		assert.equal(stripped.question, "计算h=σ(Wx+b)");
	});

	it("well-formed nested arguments pass through untouched — the SAME reference", () => {
		const args = paddedQuiz("继续训练,接受过拟合");
		assert.equal(healEncodedArguments(args, quizInputObject), args);
	});

	it("END-TO-END: parseQuizInput renders padded records with clean labels", () => {
		const parsed = parseQuizInput({
			...paddedQuiz(REAL_CR_LABEL),
			options: [
				{ label: REAL_CR_LABEL, value: String.raw`stop\r` },
				{ label: String.raw`继续训练\r,接受过拟合`, value: "continue" },
			],
			correctAnswer: [String.raw`stop\r`],
		});
		assert.ok(parsed, "the CR-padded record must parse");
		assert.equal(parsed.options[0]?.label, CLEAN_LABEL);
		assert.equal(parsed.options[0]?.value, "stop");
		assert.equal(parsed.options[1]?.label, "继续训练,接受过拟合");
		assert.deepEqual(parsed.correctAnswer, ["stop"]);
	});

	it("preserves literal backslash-r inside Markdown code spans and fences", () => {
		const question = "What does `split(/\\r?\\n/)` return for `\"\\r\"`?";
		const healed = healEncodedArguments(
			{ question: "\\r" + question + "\r" },
			quizInputObject,
		) as { question: string };
		assert.equal(healed.question, question);
		const fenced = "Example:\n```js\nconst cr = \"\\r\";\ntext.split(/\\r?\\n/);\n```\nDone";
		const healedFence = healEncodedArguments(
			{ question: "\r" + fenced + "\r" },
			quizInputObject,
		) as { question: string };
		assert.equal(healedFence.question, fenced);
	});

	it("preserves literal \\r escapes in code-bearing tool fields", () => {
		const headless: HeadlessApi = {
			available: () => false,
			unavailableReason: () => "test",
			runDemo: async () => ({ consoleErrors: [], pageErrors: [], failedRequests: [], ok: true }),
			renderSvg: async () => Buffer.alloc(0),
			renderPdfPages: async () => [],
		};
		const { write_demo, run_demo } = createDemoBuilderTools(
			{ html: null, testedHtml: null, lastResult: null },
			headless,
		);
		assert.ok(write_demo, "write_demo must exist");
		assert.ok(run_demo, "run_demo must exist");
		assert.ok(write_demo.prepareArguments, "write_demo must carry the standard heal");
		assert.ok(run_demo.prepareArguments, "run_demo must carry the standard heal");
		const html = String.raw`<script>const lines = text.split(/\r?\n/); const cr = "\r";</script>`;
		const healedHtml = write_demo.prepareArguments!({ html }) as { html: string };
		assert.equal(healedHtml.html, html);
		const probe = String.raw`text.split(/\r?\n/).length === 2 && "\r"`;
		const healedProbe = run_demo.prepareArguments!({ probe }) as { probe: string };
		assert.equal(healedProbe.probe, probe);
		const grep = healToolRecord({ grep: grepTool }).grep;
		assert.ok(grep, "grep must exist");
		assert.ok(grep.prepareArguments, "grep must carry the standard heal");
		const pattern = String.raw`\r\n`;
		const healedPattern = grep.prepareArguments!({ pattern }) as { pattern: string };
		assert.equal(healedPattern.pattern, pattern);
	});

	it("parses stringified JSON before CR hygiene (both forms strip, CRLF survives)", () => {
		const raw = {
			...paddedQuiz("clean"),
			options: JSON.stringify([
				{ label: String.raw`验证损失不再下降\r:训练应当停止`, value: "stop" },
				{ label: "第一行\r\n第二行", value: "crlf" },
				{ label: "foo\r:bar", value: "real" },
			]),
			correctAnswer: "stop",
		};
		const healed = healEncodedArguments(raw, quizInputObject) as {
			options: Array<{ label: string; value?: string }>;
		};
		assert.equal(healed.options[0]?.label, "验证损失不再下降:训练应当停止");
		assert.equal(healed.options[1]?.label, "第一行\r\n第二行");
		assert.equal(healed.options[2]?.label, "foo:bar");
		const once = healEncodedArguments(raw, quizInputObject);
		assert.equal(healEncodedArguments(once, quizInputObject), once, "the heal is idempotent");
		const parsed = parseQuizInput(raw);
		assert.ok(parsed, "the stringified CR-padded record must parse");
		assert.equal(parsed.options[0]?.label, "验证损失不再下降:训练应当停止");
		assert.equal(parsed.options[1]?.label, "第一行\r\n第二行");
		assert.equal(parsed.options[2]?.label, "foo:bar");
	});
});
