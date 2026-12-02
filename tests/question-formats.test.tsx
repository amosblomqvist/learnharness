/**
 * Question formats and difficulty, stage 1: Mixed mechanic, numeric explain,
 * the challenge role, offer_practice (tool + card + session creation), and
 * the difficulty prompt.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Value } from "typebox/value";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createProberTools, createTeacherTools, quizMechanics, teachExplainToolFor, teachQuizToolFor, type TeacherToolContext } from "../src/agent/tools.ts";
import { CONVERSATION_TOOL_NAMES, composeInstructions } from "../src/agent/teacher-agent.ts";
import { assistMode, CHALLENGE_MAX_HINTS } from "../src/core/answer-assist.ts";
import { derivePlanStatuses } from "../src/core/contracts/plan.ts";
import {
	buildAnswer,
	explainInputProblems,
	explainMixedInputObject,
	explainInputObject,
	normalizeQuizType,
	quizInputObject,
	questionNeedsReveal,
	type QuestionData,
} from "../src/core/question-core.ts";
import { parseExplainInput } from "../src/core/tool-parts.ts";
import { WRITABLE_TOOL_KEYS, toolActivityLabel } from "../src/core/pending.ts";
import { parseOfferPracticeInput, practiceOpeningMessage, type OfferPracticeDetails } from "../src/core/practice-offer.ts";
import { PracticeOfferCard, startPracticeSession } from "../components/artifacts/practice-offer-card.tsx";
import { OPENING_PROMPT_FAILURE, readOpeningPrompt } from "../components/opening-prompt.ts";
import { offerPracticeToolFor } from "../src/agent/tools/practice-offer.ts";
import { jobStore } from "../src/store/jobs.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try { fs.unlinkSync(path.join(PATHS.chats, `${id}.json`)); } catch { /* best effort */ }
	}
});

function chatWithTree(): TeacherToolContext {
	const chat = chatStore.createChat("Formats");
	createdChats.push(chat.id);
	chatStore.saveTree(chat.id, {
		nodes: [{ id: "limits", title: "Limits" }, { id: "slopes", title: "Slopes" }],
		edges: [{ from: "limits", to: "slopes" }],
		version: 1,
	});
	return { chatId: chat.id, chatStore, jobStore, spawn: () => {} };
}

const numericInput = {
	type: "check",
	nodeId: "limits",
	format: "numeric",
	question: "What is the divider output?",
	correctAnswer: "V = 5 * 1/3 = 1.67 V",
	finalAnswer: "1.67 V",
};

describe("the Mixed mechanic", () => {
	it("quizMechanics: mixed wins over explain; old settings read as before", () => {
		assert.equal(quizMechanics({ mixed: true, explain: true }), "mixed");
		assert.equal(quizMechanics({ mixed: true }), "mixed");
		assert.equal(quizMechanics({ explain: true }), "free");
		assert.equal(quizMechanics({ explain: true, mixed: false }), "free");
		assert.equal(quizMechanics({}), "choice");
		assert.equal(quizMechanics(undefined), "choice");
	});

	it("mixed is a writable tool key", () => {
		assert.ok((WRITABLE_TOOL_KEYS as readonly string[]).includes("mixed"));
	});

	it("the teacher carries quiz AND explain; the prober stays on probe", () => {
		const ctx = chatWithTree();
		const teacher = Object.keys(createTeacherTools(ctx, { mixed: true, explain: true }));
		assert.ok(teacher.includes("quiz") && teacher.includes("explain") && teacher.includes("offer_practice"));
		const prober = Object.keys(createProberTools({ ...ctx, jobStore } as never, { mixed: true, explain: true }));
		assert.ok(prober.includes("probe"));
		assert.ok(!prober.includes("recall"));
	});

	it("the teacher's explain declares format/finalAnswer only under Mixed", () => {
		const ctx = chatWithTree();
		const mixed = teachExplainToolFor(ctx, { numeric: true });
		const free = teachExplainToolFor(ctx);
		const props = (tool: { parameters: unknown }) => (tool.parameters as { properties: object }).properties;
		assert.ok("format" in props(mixed));
		assert.ok("finalAnswer" in props(mixed));
		assert.ok(!("format" in props(free)));
		assert.match(mixed.description, /numeric/);
		assert.doesNotMatch(free.description, /numeric/);
		for (const tool of [mixed, free, teachQuizToolFor(ctx)]) {
			assert.doesNotMatch(tool.description, /pause until|wait for the answer|end your turn|one question per turn/i);
		}
	});
});

describe("numeric explain", () => {
	it("the mixed schema accepts format numeric + finalAnswer; the plain one does not declare them", () => {
		assert.ok(Value.Check(explainMixedInputObject, numericInput));
		assert.ok("finalAnswer" in explainMixedInputObject.properties);
		assert.ok(!("finalAnswer" in explainInputObject.properties));
		assert.ok(!Value.Check(explainMixedInputObject, { ...numericInput, format: "fraction" }));
	});

	it("finalAnswer is required with format numeric", () => {
		assert.deepEqual(explainInputProblems(numericInput), []);
		const { finalAnswer: _f, ...bare } = numericInput;
		assert.match(explainInputProblems(bare).join(" "), /finalAnswer is required when format is "numeric"/);
		assert.match(explainInputProblems({ ...numericInput, finalAnswer: "  " }).join(" "), /finalAnswer/);
		assert.deepEqual(explainInputProblems({ correctAnswer: "free text" }), []);
	});

	it("the tool execute rejects a numeric call without finalAnswer, accepts a complete one", async () => {
		const ctx = chatWithTree();
		const tool = teachExplainToolFor(ctx, { numeric: true });
		const { finalAnswer: _f, ...bare } = numericInput;
		const bad = await tool.execute("c1", bare as never, undefined, undefined);
		assert.equal(bad.isError, true);
		const ok = await tool.execute("c2", numericInput as never, undefined, undefined);
		assert.notEqual(ok.isError, true);
	});

	it("the display parse keeps format and finalAnswer, and drops numeric without a finalAnswer", () => {
		const parsed = parseExplainInput(numericInput) as { format?: string; finalAnswer?: string } | undefined;
		assert.equal(parsed?.format, "numeric");
		assert.equal(parsed?.finalAnswer, "1.67 V");
		const { finalAnswer: _f, ...bare } = numericInput;
		assert.equal(parseExplainInput(bare), undefined);
	});

	it("buildAnswer snapshots the numeric format on an explain answer", () => {
		const qd: QuestionData = {
			id: "q", kind: "explain", question: "?", mode: "text", options: [], format: "numeric",
			committedAnswer: "1.67 V", createdAt: new Date().toISOString(),
		};
		const answer = buildAnswer(qd, { text: "1.67 V", thinking: "5/3" }, "explain");
		assert.equal(answer.format, "numeric");
		assert.equal(answer.text, "1.67 V");
		assert.equal(buildAnswer({ ...qd, format: undefined }, { text: "x" }, "explain").format, undefined);
	});
});

describe("the challenge role", () => {
	const quizBase = {
		nodeId: "limits",
		question: "Which holds?",
		options: [{ label: "A", value: "a" }, { label: "B", value: "b" }],
		correctAnswer: "a",
		explanation: "because",
	};

	it("normalizes, and both teach tools accept it", () => {
		assert.equal(normalizeQuizType("challenge"), "challenge");
		assert.equal(normalizeQuizType("\"challenge\""), "challenge", "quoted wobble heals");
		assert.ok(Value.Check(quizInputObject, { ...quizBase, type: "challenge" }));
		assert.ok(Value.Check(explainInputObject, { type: "challenge", nodeId: "limits", question: "?", correctAnswer: "x" }));
		assert.ok(Value.Check(explainMixedInputObject, { type: "challenge", nodeId: "limits", question: "?", correctAnswer: "x" }));
		assert.ok(!Value.Check(quizInputObject, { ...quizBase, type: "boss" }));
	});

	it("is available in every mechanic (the role description names it)", () => {
		const ctx = chatWithTree();
		for (const enabled of [undefined, { explain: true }, { mixed: true }]) {
			const tools = createTeacherTools(ctx, enabled);
			for (const name of ["quiz", "explain"]) {
				const tool = tools[name];
				if (!tool) continue;
				const type = (tool.parameters as { properties: { type: { description: string } } }).properties.type;
				assert.match(type.description, /challenge/);
			}
		}
	});

	it("collapses behind the reveal in teach, not in probe", () => {
		assert.equal(questionNeedsReveal("quiz", { type: "challenge" }, "teach"), true);
		assert.equal(questionNeedsReveal("explain", { type: "challenge" }, "teach"), true);
		assert.equal(questionNeedsReveal("quiz", { type: "challenge" }, "probe"), false);
	});

	it("moves the plan position to its node, like any tagged question", () => {
		const tree = { nodes: [{ id: "limits", title: "L" }, { id: "slopes", title: "S" }], edges: [], version: 1 };
		const msg = (tool: string, input: unknown) => ({ parts: [{ type: `tool-${tool}`, state: "output-available", input }] });
		const statuses = derivePlanStatuses(tree, [
			msg("quiz", { type: "check", nodeId: "limits" }),
			msg("explain", { type: "challenge", nodeId: "slopes" }),
		]);
		assert.equal(statuses.current, "slopes");
		assert.ok(statuses.visited.has("limits"));
	});

	it("assistMode classifies challenge as ladder, numeric as grade, the rest none", () => {
		assert.equal(CHALLENGE_MAX_HINTS, 2);
		assert.equal(assistMode("quiz", { type: "challenge" }, "teach"), "ladder");
		assert.equal(assistMode("explain", { type: "challenge" }, "teach"), "ladder");
		assert.equal(assistMode("explain", { type: "check", format: "numeric" }, "teach"), "grade");
		assert.equal(assistMode("explain", { type: "challenge", format: "numeric" }, "teach"), "ladder");
		assert.equal(assistMode("quiz", { type: "check" }, "teach"), "none");
		assert.equal(assistMode("quiz", { type: "predict" }, "teach"), "none");
		assert.equal(assistMode("explain", { type: "check" }, "teach"), "none");
		assert.equal(assistMode("probe", { type: "challenge" }, "probe"), "none");
		assert.equal(assistMode("quiz", { type: "challenge" }, "probe"), "none");
		assert.equal(assistMode("ask_user_question", {}, "teach"), "none");
	});
});

describe("offer_practice", () => {
	const valid = { topic: "Limits", nodeIds: ["limits", "slopes"], materials: ["notes/limits.pdf"], message: "Practice limits please" };

	it("is in every teacher registry and reserved, with an activity label", () => {
		const ctx = chatWithTree();
		for (const enabled of [undefined, { explain: true }, { mixed: true }]) {
			assert.ok("offer_practice" in createTeacherTools(ctx, enabled));
		}
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("offer_practice"));
		assert.equal(toolActivityLabel("offer_practice"), "Preparing a practice offer…");
	});

	it("rejects unknown nodeIds, empty nodeIds and blank materials", async () => {
		const tool = offerPracticeToolFor(chatWithTree());
		const unknown = await tool.execute("c", { ...valid, nodeIds: ["nope"] }, undefined, undefined);
		assert.equal(unknown.isError, true);
		assert.match(JSON.stringify(unknown.content), /matches no node/);
		assert.ok(!Value.Check(tool.parameters, { ...valid, nodeIds: [] }));
		const blank = await tool.execute("c", { ...valid, materials: ["  "] }, undefined, undefined);
		assert.equal(blank.isError, true);
	});

	it("returns details with resolved titles, does not end the turn", async () => {
		const tool = offerPracticeToolFor(chatWithTree());
		const result = await tool.execute("c", valid, undefined, undefined);
		assert.notEqual(result.isError, true);
		assert.equal((result as { terminate?: boolean }).terminate, undefined);
		assert.deepEqual(result.details, {
			ok: true, topic: "Limits", nodes: [{ id: "limits", title: "Limits" }, { id: "slopes", title: "Slopes" }],
			materials: ["notes/limits.pdf"], message: "Practice limits please",
		});
		assert.match(JSON.stringify(result.content), /nothing happens unless he clicks/);
		assert.ok(parseOfferPracticeInput(valid));
		assert.equal(parseOfferPracticeInput({ topic: "x" }), undefined);
	});
});

describe("the practice card", () => {
	const details: OfferPracticeDetails = {
		ok: true, topic: "Limits", nodes: [{ id: "limits", title: "Limits" }, { id: "slopes", title: "Slopes" }],
		materials: ["notes/limits.pdf"], message: "Help me practice limits.",
	};
	const router = { push: (_: string) => {} } as never;
	const render = (part: Record<string, unknown>) => renderToStaticMarkup(
		<AppRouterContext.Provider value={router}><PracticeOfferCard part={part as never} /></AppRouterContext.Provider>);

	it("renders topic, node titles, materials and a Start practice button", () => {
		const html = render({ type: "tool-offer_practice", state: "output-available", input: {}, output: details });
		assert.match(html, /Limits/);
		assert.match(html, /Slopes/);
		assert.match(html, /limits\.pdf/);
		assert.match(html, /Start practice/);
		assert.match(html, /Topic: Limits/, "the opening message preview carries the app-appended lines");
	});

	it("renders nothing for an errored or malformed call", () => {
		assert.equal(render({ type: "tool-offer_practice", state: "output-error", input: {}, output: { tool: "offer_practice", problems: ["x"] } }), "");
		assert.equal(render({ type: "tool-offer_practice", state: "output-available", input: {}, output: { ok: false } }), "");
		assert.equal(render({ type: "tool-offer_practice", state: "input-streaming", input: {} }), "");
	});

	describe("session creation", () => {
		const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
		let store: Map<string, string>;
		beforeEach(() => {
			store = new Map();
			Object.defineProperty(globalThis, "sessionStorage", {
				configurable: true,
				value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
			});
		});
		afterEach(() => {
			if (original) Object.defineProperty(globalThis, "sessionStorage", original);
			else Reflect.deleteProperty(globalThis, "sessionStorage");
		});

		it("the opening message = the teacher's message plus topic, node titles and materials", () => {
			const text = practiceOpeningMessage(details);
			assert.ok(text.startsWith("Help me practice limits."));
			assert.match(text, /Topic: Limits/);
			assert.match(text, /Covered: Limits; Slopes/);
			assert.match(text, /Materials: notes\/limits\.pdf/);
		});

		it("POSTs a practice chat, stashes the opening prompt and returns the target; every click makes a new session", async () => {
			const bodies: unknown[] = [];
			let n = 0;
			const fetchLike = (async (_url: string, init: { body: string }) => {
				bodies.push(JSON.parse(init.body));
				return { ok: true, json: async () => ({ id: `chat_${++n}` }) };
			}) as never;
			const first = await startPracticeSession(details, fetchLike);
			const second = await startPracticeSession(details, fetchLike);
			assert.equal(first, "/chat/chat_1");
			assert.equal(second, "/chat/chat_2", "no state is kept between clicks");
			assert.equal((bodies[0] as { kind: string }).kind, "practice");
			assert.equal((bodies[0] as { title: string }).title, practiceOpeningMessage(details));
			assert.equal(readOpeningPrompt("chat_1"), practiceOpeningMessage(details));
			assert.equal((bodies[0] as { projectId?: string }).projectId, undefined, "no project given: the server's current project");
		});

		it("creates the practice session in the offering session's project (P17)", async () => {
			const bodies: unknown[] = [];
			const fetchLike = (async (_url: string, init: { body: string }) => {
				bodies.push(JSON.parse(init.body));
				return { ok: true, json: async () => ({ id: "chat_p" }) };
			}) as never;
			await startPracticeSession(details, fetchLike, "p-physics");
			assert.equal((bodies[0] as { projectId?: string }).projectId, "p-physics");
		});

		it("a failed POST rejects with the opening-prompt failure", async () => {
			const fetchLike = (async () => ({ ok: false })) as never;
			await assert.rejects(startPracticeSession(details, fetchLike), { message: OPENING_PROMPT_FAILURE });
		});
	});
});

describe("the difficulty prompt", () => {
	it("composes into the teacher, not the prober", () => {
		const teacher = composeInstructions("teacher");
		assert.ok(teacher.includes('The challenge (`type: "challenge"`)'));
		assert.ok(teacher.includes("offer_practice"));
		assert.ok(teacher.includes("Difficulty — moving the edge"));
		assert.ok(teacher.includes("arrive collapsed behind a button"));
		assert.ok(!teacher.includes("every step, with `quiz`."));
		const prober = composeInstructions("prober");
		assert.ok(!prober.includes('The challenge (`type: "challenge"`)'));
		assert.ok(!prober.includes("offer_practice"));
	});
});
