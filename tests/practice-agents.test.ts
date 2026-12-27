/**
 * THE PRACTICE AGENT (practice sessions, owner design 2026-10-04): the
 * tool gating law (an agent cannot pose while a problem is active, cannot
 * conclude with nothing active), the registry shape (problem + conclude
 * ONLY — no question, plan, or job tools), and the prompt composition
 * (practice composes its own directory alone — no teaching base, no
 * shared fragments).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type AssistantMessage, type ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";

import {
	activeProblemOf,
	newUserMessage,
	practiceProblemForCall,
	toLlmMessages,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { CONCLUDE_ACK_TEXT } from "../src/core/contracts/chat.ts";
import { amendConcludeInputProblems, concludeInputObject, concludeTool, createPracticeGate, problemTool, practiceTools } from "../src/agent/tools/practice.ts";
import { composeInstructions, composeSessionKindInstructions, createPracticeAgent } from "../src/agent/teacher-agent.ts";
import { allSegmentPaths } from "../src/agent/prompt-segments.ts";
import type { PracticeTargetSource } from "../src/agent/practice-targets.ts";
import { preparePluginProblemType, readPluginProblemSnapshot } from "../src/core/plugin-problems.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

// ── fixtures ─────────────────────────────────────────────────────────────────

const STAMPS = {
	api: "faux",
	provider: "test",
	model: "test-model",
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "toolUse",
} as const;

/** A record whose latest problem call is ACTIVE (pose + ack, nothing after). */
function activeProblemRecord(): LhMessage[] {
	const pose: LhMessage & AssistantMessage = {
		id: "msg_a1",
		role: "assistant",
		content: [
			{ type: "toolCall", id: "call_p1", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "Show…" } },
		],
		timestamp: 1,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: "msg_r1",
		role: "toolResult",
		toolCallId: "call_p1",
		toolName: PRACTICE_PROBLEM_TOOL,
		content: [{ type: "text", text: "Problem posed — the turn ends here…" }],
		details: null,
		isError: false,
		timestamp: 2,
	};
	return [pose, ack];
}

function recordStore(messages: LhMessage[]) {
	return {
		store: {
			getChat: (_id: string) => ({ messages, kind: "practice" }),
		},
	};
}

const ctxOf = (messages: LhMessage[]) => ({ chatId: "c1", chatStore: recordStore(messages).store });
const PROBLEM_INPUT = {
	statement: "Prove the sum is even.",
	mode: "recall",
	target: ["parity-sum"],
	modelSolution: "Pair them; each pair is even.",
} as const;

const CONCLUDE_INPUT = {
	outcome: "solved",
	verdict: "Clean — the pairing came unaided.",
	rung: null,
	missClass: null,
	retest: false,
} as const;

// ── the gating law ───────────────────────────────────────────────────────────

describe("the practice tool gating law", () => {
	it("problem acks on a quiet record and ends the turn (terminate)", async () => {
		const result = await problemTool(createPracticeGate(ctxOf([]))).execute("call_x", PROBLEM_INPUT as never);
		assert.equal(result.isError, undefined);
		assert.equal(result.terminate, true);
		assert.match((result.content[0] as { text: string }).text, /Problem posed/);
	});

	it("problem is REJECTED while a problem is active (conclude first)", async () => {
		const result = await problemTool(createPracticeGate(ctxOf(activeProblemRecord()))).execute("call_x", PROBLEM_INPUT as never);
		assert.equal(result.isError, true);
		assert.deepEqual((result.details as { problems: string[] }).problems, [
			"a problem is already active — call conclude on it before posing the next one",
		]);
	});

	it("conclude is REJECTED with nothing active", async () => {
		const result = await concludeTool(createPracticeGate(ctxOf([]))).execute("call_x", CONCLUDE_INPUT as never);
		assert.equal(result.isError, true);
		assert.deepEqual((result.details as { problems: string[] }).problems, [
			"no active problem to conclude — pose one first",
		]);
	});

	it("conclude acks on the active problem and the turn CONTINUES (no terminate)", async () => {
		const result = await concludeTool(createPracticeGate(ctxOf(activeProblemRecord()))).execute("call_x", CONCLUDE_INPUT as never);
		assert.equal(result.isError, undefined);
		assert.equal(result.terminate, undefined);
	});

	it("THE BKT INCIDENT — a mid-turn conclude → pose pair works (the gate is turn-scoped, not record-frozen)", async () => {
		// One turn, one toolset: the record froze at the write-ahead with
		// the old problem active. The gates used to re-read that frozen
		// record per execute, so the pose after a successful conclude
		// always died on "a problem is already active" until the model
		// gave up ("the problem slot is stuck").
		const gate = createPracticeGate(ctxOf(activeProblemRecord()));
		const tools = { problem: problemTool(gate), conclude: concludeTool(gate) };
		const conclude = await tools.conclude.execute("call_c1", CONCLUDE_INPUT as never);
		assert.equal(conclude.isError, undefined, "the conclude acks against the seeded record");
		const pose = await tools.problem.execute("call_p2", PROBLEM_INPUT as never);
		assert.equal(pose.isError, undefined, "the freed gate lets the next problem through — SAME turn");
		const greedy = await tools.problem.execute("call_p3", PROBLEM_INPUT as never);
		assert.equal(greedy.isError, true, "the gate re-arms on the successful pose");
	});
});

// ── target validation (the mastery-trace contract, owner round 9) ──────────

describe("target validation — names normalize to ids, unknowns reject", () => {
	const NODES = [
		{ id: "n_parity", name: "Parity of a sum", statement: "The sum of two odds is even." },
		{ id: "n_pairing", name: "Pairing", statement: "Pair elements to count parity." },
	] as const;
	const graphNodes = () => NODES;

	it("a NAME target silently normalizes to the canonical id (the record carries ids)", async () => {
		const healed = problemTool(createPracticeGate(ctxOf([])), graphNodes).prepareArguments!({
			...PROBLEM_INPUT,
			target: ["Parity of a sum", "pairing"],
		}) as { target: string[] };
		assert.deepEqual(healed.target, ["n_parity", "n_pairing"], "case-insensitive name → id, whole-graph set");
	});

	it("an id target passes through untouched (already canonical)", async () => {
		const healed = problemTool(createPracticeGate(ctxOf([])), graphNodes).prepareArguments!({
			...PROBLEM_INPUT,
			target: ["n_parity"],
		}) as { target: string[] };
		assert.deepEqual(healed.target, ["n_parity"]);
	});

	it("an UNKNOWN target rejects with a one-line error and does NOT arm the gate", async () => {
		const gate = createPracticeGate(ctxOf([]));
		const tool = problemTool(gate, graphNodes);
		const rejected = await tool.execute("call_x", { ...PROBLEM_INPUT, target: ["ghost-prop"] } as never);
		assert.equal(rejected.isError, true);
		assert.match((rejected.details as { problems: string[] }).problems[0]!, /ghost-prop/);
		assert.match((rejected.details as { problems: string[] }).problems[0]!, /proposition ids from the session context/);
		// the message teaches the exit (round 12): omitting always works
		assert.match((rejected.details as { problems: string[] }).problems[0]!, /omit target entirely/);
		// honest activation (the BKT law): a rejected pose frees the slot —
		// the next, valid pose goes through.
		const valid = await tool.execute("call_y", { ...PROBLEM_INPUT, target: ["n_parity"] } as never);
		assert.equal(valid.isError, undefined);
	});

	it("UNTAGGED PROBLEMS (owner round 12): absent target poses freely; [] heals away to absent", async () => {
		const tool = problemTool(createPracticeGate(ctxOf([])), graphNodes);
		const absent = await tool.execute("call_a", { statement: "S", mode: "recall", modelSolution: "M" } as never);
		assert.equal(absent.isError, undefined, "no targets = an untagged problem, never a rejection");
		const healed = tool.prepareArguments!({ statement: "S", mode: "recall", target: [], modelSolution: "M" }) as {
			target?: string[];
		};
		assert.ok(!healed.target || healed.target.length === 0, "an explicit [] is the model saying no-targets — healed away");
	});

	it("NO node source (the legacy/test wiring) = no validation, free strings ack", async () => {
		const result = await problemTool(createPracticeGate(ctxOf([]))).execute("call_x", PROBLEM_INPUT as never);
		assert.equal(result.isError, undefined);
	});
});

// ── bound targets (real Pi hook + canonical settlement) ───────────────────────

const boundRecordId = "fixture:drills";
const boundProblemDefinition = preparePluginProblemType({
	id: "drill", label: "Drill", contractVersion: 1,
	problemSchema: Type.Object({ seed: Type.String() }), submissionSchema: Type.String(),
	tool: { toolName: "plugin_drill", description: "Pose a drill." },
});

async function runBoundPoses(source: Omit<PracticeTargetSource, "recordKindId">, targets: (string[] | string)[], custom = false) {
	const faux = createFauxCore({});
	const toolName = custom ? boundProblemDefinition.tool.toolName : PRACTICE_PROBLEM_TOOL;
	const user = newUserMessage("Pose a problem.");
	faux.setResponses(targets.map((target, index) => fauxAssistantMessage([
		fauxToolCall(toolName, { ...PROBLEM_INPUT, target, ...(custom ? { payload: { seed: "original seed" } } : {}) }, { id: index === targets.length - 1 ? "pose" : `refused_${index}` }),
	], { stopReason: "toolUse" })));
	let graphReads = 0;
	const practiceTargetSource: PracticeTargetSource = { ...source, recordKindId: boundRecordId };
	const ctx = { ...ctxOf([]), practiceTargetSource, graphNodes: () => { graphReads++; return [{ id: "legacy-id", name: "legacy alias" }]; } };
	const agent = createPracticeAgent(ctx, {
		chatId: ctx.chatId, messages: [user], engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		...(custom ? { pluginContributions: () => ({ instructions: [], tools: [], problemTypes: [{
			pluginId: "fixture", definition: boundProblemDefinition, signal: new AbortController().signal, requireActive() {},
		}] }) } : {}),
	});
	let canonical: LhMessage[] = [];
	const turn = runPiTurn({ agent, usedToolCallIds: new Set(["pose"]), onFinish(messages, _aborted, append) {
		if (append?.hasCandidate(messages)) {
			canonical = JSON.parse(JSON.stringify(messages)) as LhMessage[];
			append.stamp(messages, canonical);
		} else canonical = messages as LhMessage[];
	} });
	await new Response(turn.subscribe()).text();
	const outcomes = canonical.filter(message => message.role === "toolResult");
	assert.equal(faux.state.callCount, targets.length, "refused poses retry, a clean pose ends the turn");
	assert.equal(outcomes.length, targets.length);
	assert.equal(graphReads, 0, "bound target resolution never falls back to the ambient graph");
	const parameters = agent.state.tools.find(tool => tool.name === toolName)!.parameters as { properties: Record<string, { description?: string; minItems?: number }>; additionalProperties?: boolean };
	return { canonical, outcomes, parameters, toolName };
}

describe("record-bound practice targets", () => {
	it("omits unsupported targets from the schema, refuses supplied targets and heals encoded [] to absent", async () => {
		const { canonical, outcomes: [refused, accepted], parameters, toolName } = await runBoundPoses({
			authority: () => "record",
		}, [["legacy alias"], "[]"]);
		assert.equal("target" in parameters.properties, false);
		assert.equal(parameters.additionalProperties, false);
		assert.equal(refused!.isError, true);
		assert.equal(refused!.lhPracticeTarget, undefined);
		assert.equal(accepted!.isError, false);
		assert.equal(accepted!.details, null, "native ACK shape stays unchanged");
		const owner = canonical.findLast(message => message.role === "assistant")!;
		assert.ok(owner.id);
		assert.deepEqual(accepted!.lhPracticeTarget, {
			recordKindId: boundRecordId,
			occurrence: { messageId: owner.id, contentIndex: 0, toolCallId: "pose~2", toolName },
		});
	});

	it("uses the record vocabulary, rejects ambiguous resolver results and reports resolver refusals", async () => {
		const received: (readonly string[])[] = [];
		const { outcomes: [ambiguous, refused, accepted], parameters } = await runBoundPoses({
			capability: { description: "Use a drill slug.", resolve(targets) {
				received.push(targets);
				if (targets[0] === "ambiguous") return { ids: ["id"], problems: ["conflicting result"] };
				if (targets[0] === "unknown") return { problems: ["No drill with that slug."] };
				return { ids: ["stable-id", "stable-id"] };
			} },
			authority: () => "record",
		}, [["ambiguous"], ["unknown"], ["known"]]);
		assert.equal(parameters.properties.target?.description, "Use a drill slug.");
		assert.equal(parameters.properties.target?.minItems, 1);
		assert.deepEqual(received, [["ambiguous"], ["unknown"], ["known"]]);
		assert.ok(received.every(Object.isFrozen), "author code gets immutable references");
		assert.equal(ambiguous!.isError, true);
		assert.match(JSON.stringify(ambiguous!.content), /invalid ids or validation problems/);
		assert.equal(refused!.isError, true);
		assert.match(JSON.stringify(refused!.content), /No drill with that slug/);
		assert.equal(accepted!.isError, false);
		assert.deepEqual(accepted!.lhPracticeTarget?.target, ["stable-id"]);
	});

	it("rechecks record authority after the resolver and leaves the gate open for an untagged pose", async () => {
		let recordCurrent = true;
		let resolverCalls = 0;
		const { outcomes: [refused, accepted] } = await runBoundPoses({
			capability: { description: "Use a drill slug.", resolve() {
				resolverCalls++;
				recordCurrent = false;
				return { ids: ["formerly-authorized"] };
			} },
			authority: () => recordCurrent ? "record" : "session",
		}, [["alias"], []]);
		assert.equal(resolverCalls, 1);
		assert.equal(refused!.isError, true);
		assert.match(JSON.stringify(refused!.content), /source is no longer available/);
		assert.equal(refused!.lhPracticeTarget, undefined);
		assert.equal(accepted!.isError, false);
		assert.equal(accepted!.lhPracticeTarget, undefined, "a session-only untagged pose is valid but has no record authority");
	});

	it("stamps the custom pose's remapped ACK without rewriting the plugin input or model arguments", async () => {
		const ids = ["stable-second", "stable-first"];
		const rawTargets = ["first alias", "second alias", "first alias"];
		const { canonical, outcomes: [ack], toolName } = await runBoundPoses({
			capability: { description: "Use a drill slug.", resolve: () => ({ ids }) },
			authority: () => "record",
		}, [rawTargets], true);
		ids[0] = "mutated after acceptance";
		const owner = canonical.find(message => message.role === "assistant")!;
		assert.ok(owner.role === "assistant" && owner.id);
		const call = owner.content[0];
		assert.ok(call?.type === "toolCall");
		assert.equal(call.id, "pose~2");
		assert.deepEqual(call.arguments.target, rawTargets);
		assert.equal(ack!.isError, false);
		const snapshot = readPluginProblemSnapshot((ack!.details as { pluginProblem?: unknown }).pluginProblem);
		assert.equal(JSON.stringify(snapshot?.input), JSON.stringify(call.arguments), "ordinary custom input keeps the raw target values and key order");
		const occurrence = { messageId: owner.id, contentIndex: 0, toolCallId: "pose~2", toolName };
		assert.deepEqual(ack!.lhPracticeTarget, { recordKindId: boundRecordId, target: ["stable-second", "stable-first"], occurrence });
		assert.deepEqual(practiceProblemForCall(canonical, occurrence)?.practiceTarget, ack!.lhPracticeTarget, "the stamp is trusted independently of the raw snapshot target");
		assert.doesNotMatch(JSON.stringify(toLlmMessages(canonical)), /lhPracticeTarget/);
	});
});

// ── the registry + the agent ────────────────────────────────────────────────

describe("the practice agent", () => {
	it("bare registry: the session trio + the learner-filesystem set — no question, plan, or lesson tools", () => {
		const tools = practiceTools(ctxOf([]));
		assert.deepEqual(
			Object.keys(tools).sort(),
			["amend_conclude", "conclude", "find", "grep", "ls", "problem", "read"],
		);
	});

	it("THE RARELY-NEEDED SET (owner round 10): jobs + map readers compose in when their roots are passed", () => {
		const jobs = { chatId: "c1", jobStore: null as never, spawn: (() => {}) as never, searchAvailable: () => false };
		const graph = { chatStore: null as never, graphStore: null as never };
		const tools = practiceTools({ ...ctxOf([]), jobs, graph });
		// Both jobs remain available keylessly; the prober's two map
		// readers stay behind their existing settings gate. Practice does
		// not apply the teacher/prober user tool-toggle filter.
		assert.deepEqual(
			Object.keys(tools).sort(),
			["amend_conclude", "conclude", "find", "grep", "list_propositions", "list_sessions", "ls", "pdf", "problem", "read", "research"],
		);
		const withSearch = practiceTools({ ...ctxOf([]), jobs: { ...jobs, searchAvailable: () => true }, graph });
		assert.ok(withSearch.research, "a live engine also keeps research");
	});

	it("constructs with exactly the two practice tools", () => {
		// baseAgentOptions needs an engine (the BYOK thrower is the only
		// fallback) — inject a never-streamed faux engine for the smoke.
		const agent = createPracticeAgent(ctxOf([]), {
			engine: {
				model: { api: "faux", provider: "faux", id: "faux-model", contextWindow: 8192 } as never,
				streamFn: (async () => {
					throw new Error("not streamed in this test");
				}) as never,
			},
		});
		// The agent built with the live turn API (the registry itself is
		// pinned above; pi's Agent exposes no state getter).
		assert.equal(typeof agent.prompt, "function");
		assert.equal(typeof agent.steer, "function");
		assert.equal(typeof agent.waitForIdle, "function");
	});
});

// ── persistent nudges (shipped defaults, no model calls) ──────────────────────

describe("persistent practice nudges", () => {
	const doctrine = readFileSync(new URL("../src/agent/prompts/practice/10-doctrine.md", import.meta.url), "utf8");
	const normalizeWhitespace = (text: string) => text.replace(/\s+/g, " ").trim();
	const approvedParagraphs = [
		"- When a nudge does not land, reassess where the learner is stuck and offer only the next necessary piece of information. Do not jump to the full solution. Tentative answers, questions, and thinking aloud remain work in progress.",
		"**On a wrong answer**, state the verdict plainly and localize the first break without giving the correction. Give the smallest nudge that lets the learner make the next move, then wait. If that nudge does not land, give another minimal nudge based on the new thinking. A failed attempt is never a reason to reveal the correction or conclude the problem. Continue until the learner finds and completes the correct solution.",
		"Conclude when the learner has solved the problem correctly or explicitly asks to end it. Do not infer permission to end it from mistakes, elapsed time, the number of attempts, frustration, or an apparent inability to proceed.",
	];

	it("preserves the approved paragraphs in source and the effective default prompt", () => {
		// Pin approved wording and Markdown, but allow incidental line wrapping.
		for (const text of [doctrine, composeInstructions("practice")]) {
			const paragraphs = text.split(/\n\s*\n|\n(?=- )/).map(normalizeWhitespace);
			for (const approved of approvedParagraphs) {
				assert.ok(paragraphs.includes(approved), `missing approved paragraph: ${approved}`);
			}
		}
	});

	it("does not compose the retired attempt cutoff, failed-repair reveal, or automatic-abort instructions", () => {
		for (const text of [doctrine, composeInstructions("practice")]) {
			const normalized = normalizeWhitespace(text);
			assert.doesNotMatch(normalized, /\b(?:one|single|1) bounded attempt\b/i);
			assert.doesNotMatch(normalized, /If the repair attempt fails, reveal and move on/i);
			assert.doesNotMatch(normalized, /A correction found by the learner after a confident error consolidates more/i);
			assert.doesNotMatch(normalized, /when the trace shows genuine inability, drop straight to R5 and reveal/i);
			assert.doesNotMatch(normalized, /when the learner surrenders or cannot proceed/i);
			assert.doesNotMatch(normalized, /when the marginal yield of staying is exhausted/i);
			assert.doesNotMatch(normalized, /do not withhold them past the point of exhaustion/i);
		}
	});

	it("preserves the approved concluded-problem switch and unbounded structural repair in source and the effective default prompt", () => {
		const approvedDifficulty = "3. **Difficulty** — from the last outcomes on this target: clean success, one notch up; success that needed hints, hold; a miss, one notch down and consider dropping a mode. Two missed concluded problems in a row on this target: switch targets for the next demand. Never switch away from an active problem because of the number of attempts.";
		const approvedClassification = "Classify every miss: cue miss (nothing came), discrimination error (wrong candidate won), execution slip (right proposition, wrong run), careless, or structural (the retrieved proposition is itself wrong — a misconception). The first four are practice information. Structural misses call for minimal nudges toward repairing the misconception, not an immediate correction or re-teaching. Keep each nudge surgical; do not impose a one-line or one-attempt limit on the repair as a whole.";
		for (const text of [doctrine, composeInstructions("practice")]) {
			const normalized = normalizeWhitespace(text);
			assert.ok(normalized.includes(approvedDifficulty), "preserve the difficulty readout and exact approved switching rule");
			assert.ok(normalized.includes(approvedClassification), "preserve the miss taxonomy and exact approved structural-repair rule");
			assert.doesNotMatch(normalized, /two misses in a row, switch targets/i);
			assert.doesNotMatch(normalized, /Structural gets one surgical line/i);
			assert.doesNotMatch(normalized, /the correction, stated once/i);
			assert.doesNotMatch(normalized, /if a repair needs more than a line/i);
		}
	});

	it("preserves the approved misconception introduction without an affirmative one-line repair cap", () => {
		const approvedIntroduction = "- **Not a teaching session.** You will find misconceptions. Address them with minimal, surgical nudges, over as many exchanges as needed. A practice session that drifts into re-teaching has stopped practicing.";
		for (const text of [doctrine, composeInstructions("practice")]) {
			const normalized = normalizeWhitespace(text);
			assert.ok(normalized.includes(approvedIntroduction), "preserve the exact approved introduction and the rest of the not-teaching bullet");
			assert.doesNotMatch(normalized, /Repair them in a line, surgically, and return to practice\./i);
		}
	});

	it("keeps the many-claims default, hint ladder, dismissal, and explicit-go-ahead pause", () => {
		const prompt = normalizeWhitespace(composeInstructions("practice"));
		assert.match(prompt, /A problem may take many claims; staying is the default/);
		for (const rung of ["R0", "R1", "R2", "R3", "R4", "R5"]) {
			assert.ok(prompt.includes(`**${rung} —`));
		}
		assert.match(prompt, /Concluding ends your turn by default; the next problem waits until the learner explicitly moves on/);
		assert.match(prompt, /After the conclude's result.*post-conclude plugin bookkeeping.*END YOUR TURN by default without posing another problem/);
		assert.match(prompt, /A clarification question is never the go-ahead; when in doubt, answer and wait/);
		assert.match(prompt, /The learner may discard a problem without concluding it/);
	});

	it("keeps default pause after conclude, accepts brief non-question go-aheads, and widens explicit opt-in continuous/auto-advance while always pausing structural/contested/complex breakdowns", () => {
		const description = normalizeWhitespace(concludeTool(createPracticeGate(ctxOf(activeProblemRecord()))).description);
		const ack = normalizeWhitespace(CONCLUDE_ACK_TEXT);
		const prompt = normalizeWhitespace(composeInstructions("practice"));

		for (const [label, text] of [
			["concludeTool.description", description],
			["CONCLUDE_ACK_TEXT", ack],
			["practice prompt", prompt],
		] as const) {
			assert.match(text, /by default/i, `${label} must preserve pause as the default`);
			assert.match(text, /explicit go-ahead/i, `${label} must keep explicit go-ahead`);
			assert.match(text, /"ok"\/"sure"\/"next"/, `${label} must accept brief non-question go-aheads`);
			assert.match(text, /continuous\/auto-advance/i, `${label} must require explicit continuous/auto-advance opt-in`);
			assert.match(
				text,
				/clean `solved` \(`retest: false`\), low-friction `cue`\/slip, or clean R5 atomic-fact reveal \(`retest: true`\)/,
				`${label} must allow opt-in auto-advance for clean solved, low-friction cue/slip, or clean R5 atomic-fact reveal`,
			);
			assert.match(
				text,
				/always pause on `missClass: "structural"`, contested\/uncertain verdicts, or complex derivation\/misconception breakdowns/i,
				`${label} must always pause on structural, contested/uncertain, or complex breakdowns`,
			);
			assert.doesNotMatch(
				text,
				/always pause on `solvedWithHints`, `movedOn`, `surrendered`, or `retest: true`/i,
				`${label} must retire the narrow non-clean blanket pause rule`,
			);
		}
		assert.match(prompt, /never demand a magic word/i, "practice prompt must never demand a magic word to advance");
	});

	it("separates derivable R0–R5 steps from non-derivable atomic facts and validates R5 atomic-fact surrender at runtime", async () => {
		for (const text of [doctrine, composeInstructions("practice")]) {
			const normalized = normalizeWhitespace(text);
			assert.match(
				normalized,
				/\*\*Derivable vs\. atomic facts\.\*\* Keep R0[–-]R5 for derivable steps \(mechanisms, calculations, causal\/spatial reasoning\)\. When the remaining ask is a non-derivable atomic fact \(arbitrary number\/label\/cutoff\), skip fake riddles; if blanked after a cue or stated at R5, skip parroting—state it once and `conclude` \(`surrendered`, `rung: "R5"`, `retest: true`\) for fresh-surface retrieval\./,
			);
		}
		const gate = createPracticeGate(ctxOf(activeProblemRecord()));
		const tool = concludeTool(gate);
		const result = await tool.execute("call_r5_atomic_fact", {
			outcome: "surrendered",
			verdict: "Non-derivable atomic fact revealed at R5 after cue blank.",
			rung: "R5",
			missClass: "cue",
			retest: true,
		});
		assert.equal((result.content[0] as { text: string }).text, CONCLUDE_ACK_TEXT);
		assert.equal(gate.problemActive, false);
		assert.deepEqual(
			amendConcludeInputProblems({
				outcome: "surrendered",
				verdict: "Non-derivable atomic fact revealed at R5 after cue blank.",
				rung: "R5",
				missClass: "cue",
				retest: true,
				reason: "Learner blanked on a non-derivable cutoff after cue; revealed once at R5 for fresh-surface retest.",
			}),
			[],
		);
		const missingRetest = amendConcludeInputProblems({
			outcome: "surrendered",
			verdict: "Non-derivable atomic fact revealed at R5 after cue blank.",
			rung: "R5",
			missClass: "cue",
			retest: false,
			reason: "Testing retest invariant on R5 surrender.",
		});
		assert.ok(missingRetest.length > 0, "R5 atomic-fact surrender must reject retest: false");
		assert.match(missingRetest[0]!, /retest must be true/i);
	});

	it("accepts unambiguous in-context shorthand while keeping zero leniency for confusable terms, bare keywords, or missing derivation steps", () => {
		for (const text of [doctrine, composeInstructions("practice")]) {
			const normalized = normalizeWhitespace(text);
			assert.match(
				normalized,
				/\*\*Shorthand vs\. inaccuracy\.\*\* Accept brief shorthand unambiguous in context \(no competing unit, confusable term, or missing causal link\)—note canonical phrasing in one line\. Zero leniency for confusable terms, bare keywords missing causal links, or missing units\/steps in derivations\./,
			);
		}
	});

	it("documents amend_conclude mechanics in 00-base.md and anti-sycophancy doctrine in 10-doctrine.md", () => {
		const prompt = normalizeWhitespace(composeInstructions("practice"));
		assert.match(prompt, /Three practice tools \(`problem`, `conclude`, and `amend_conclude`\)/);
		assert.match(prompt, /\*\*`amend_conclude`\*\*.*between-problems pause.*immediately preceding non-dismissed conclusion/);
		assert.match(prompt, /\*\*Amending a conclusion \(`amend_conclude`\)\.\*\*.*pre-conclude.*Never amend because the learner explains the answer after seeing the revealed `modelSolution`/);
	});

	it("aligns the conclude description with the canonical ack without changing outcomes or the runtime pause mechanism", async () => {
		const tool = concludeTool(createPracticeGate(ctxOf(activeProblemRecord())));
		const description = normalizeWhitespace(tool.description);
		assert.match(description, /records the outcome \+ verdict, reveals the committed solution, and frees the learner's composer/);
		assert.match(description, /Lightweight post-conclude plugin bookkeeping tools.*after the result, finish any needed bookkeeping, say your closing words about the learner's work if useful, then END YOUR TURN/);
		assert.ok(description.includes(CONCLUDE_ACK_TEXT.slice(CONCLUDE_ACK_TEXT.indexOf("The next problem"))));
		assert.match(description, /Nothing may conclude unless a problem is active/);
		assert.doesNotMatch(description, /turn CONTINUES|reveal, then pose the next problem/);
		assert.deepEqual(concludeInputObject.properties.outcome.anyOf.map((outcome) => outcome.const), [
			"solved", "solvedWithHints", "movedOn", "surrendered", "dismissed",
		]);
		const result = await tool.execute("call_persistent_nudges", CONCLUDE_INPUT as never);
		assert.equal((result.content[0] as { text: string }).text, CONCLUDE_ACK_TEXT);
		assert.equal(result.terminate, undefined, "closing prose stays possible; the pause remains an instruction, not a new runtime gate");
	});
});

// ── the prompt composition ──────────────────────────────────────────────────

describe("practice prompt composition (own directory + the formatting appendix)", () => {
	it("composes base + doctrine — never the teaching base or question/confidence mechanics", () => {
		const prompt = composeInstructions("practice");
		// The base's voice section and the doctrine's spine are present…
		assert.match(prompt, /Everything in this section deletes a default/);
		assert.match(prompt, /You run practice sessions\./);
		assert.match(prompt, /## Standing prohibitions/);
		// …and nothing from the teaching system prompt or shared fragments.
		assert.doesNotMatch(prompt, /install understanding/);
		// The shared 20-question-tools doctrine (predict/check) must not
		// compose — practice has its own demand theory.
		assert.doesNotMatch(prompt, /predict/i);
	});

	it("the SHARED voice + accuracy compose (owner round 13): ONE law across every agent, and the stale line is dead", () => {
		const prompt = composeInstructions("practice");
		// accuracy (prompt-refinement round, 2026-10-07): the felt-doubt bar —
		// one law across every agent; the old round-10 pointer lived in the
		// accuracy chunk, the mechanics now live in each agent's own sections
		assert.match(prompt, /one confidently-delivered hallucination poisons that/);
		assert.match(prompt, /The bar is the doubt itself/);
		// practice's own fact-check law (the rarely-needed framing is dead)
		assert.match(prompt, /grades the learner against a lie/);
		assert.ok(!prompt.includes("exceptions, not habits"), "the rarely-needed framing is gone");
		assert.ok(!prompt.includes("no research tool here"), "the stale line is gone");
		// the thinking-fields doctrine composes into practice too (one law)
		assert.match(prompt, /primary data/);
		// the teacher composes the same shared chunks (one law)
		const teacher = composeInstructions("teacher");
		assert.match(teacher, /one confidently-delivered hallucination poisons that/);
		assert.match(teacher, /Everything in this section deletes a default/);
		assert.match(teacher, /The bar is the doubt itself/);
		assert.match(teacher, /primary data/);
		// the no-double-plan rule (owner-reported: plan drawn twice)
		assert.match(teacher, /Never draw the plan again in your prose/);
		// plan rewriting is normal, not exceptional (continuous adaptation)
		assert.match(teacher, /Rewriting is a normal, common event/);
		// planning is the natural verification moment
		assert.match(teacher, /planning is the natural moment for verification/);
		// no size ceilings, and the detour keeps the pace (owner round, 2026-10-07)
		assert.ok(!teacher.includes("Typically 5–15 nodes"), "the node-count cap is dead");
		assert.match(teacher, /No size ceiling/);
		assert.match(teacher, /never rush the repair/);
		assert.match(teacher, /one and only pace/);
		assert.match(teacher, /nothing to rush/, "the goal reiteration composes");
	});

	it("the prober brackets the learner's edge without a rigid question sequence or forced miss", () => {
		const prober = composeInstructions("prober");
		assert.match(prober, /A single question can reveal several strands/);
		assert.match(prober, /the available quizzing tool to measure understanding/);
		assert.match(prober, /A topic request tells you what the learner wants to learn, not what they already understand/);
		assert.doesNotMatch(prober, /`probe` or `recall`|The available format is not a reason to skip probing/);
		assert.match(prober, /reasoning is your primary evidence, whether it comes in a thinking field or in the answer text/);
		assert.match(prober, /Prefer a short set of meaningful multiple-choice options/);
		assert.match(prober, /Use the logic of binary search/);
		assert.match(prober, /a well-reasoned answer can justify a big jump in difficulty/i);
		assert.match(prober, /Go deeper when the distinction would change the lesson/);
		assert.match(prober, /Don't present an untested boundary as a finding/);
		assert.doesNotMatch(prober, /Binary-search every strand|escalate until it does/);
	});

	it("prober and teacher read reasoning from either channel and treat confidence as a clue", () => {
		for (const phase of ["prober", "teacher"] as const) {
			const prompt = composeInstructions(phase);
			assert.match(prompt, /Free recall and free-form questions carry it in the answer text/);
			assert.match(prompt, /A confident correct pick alone doesn't establish a floor/);
			assert.match(prompt, /In teaching, repair a failed check before building on that step/);
			assert.doesNotMatch(prompt, /solid knowledge — move on/);
		}
	});

	it("blocking question guidance composes for prober and teacher without changing practice", () => {
		for (const phase of ["prober", "teacher"] as const) {
			const prompt = composeInstructions(phase);
			assert.match(prompt, /Use each answer to decide what to ask next/);
			assert.doesNotMatch(prompt, /wait for the answer|ask, then end your turn|one question per turn/i);
		}
		assert.doesNotMatch(composeInstructions("practice"), /Use each answer to decide what to ask next/);
	});

	it("the SHARED formatting guide composes (owner, 2026-10-04 late): LaTeX delimiters in every setting", () => {
		const prompt = composeInstructions("practice");
		// The standard delimiter law is shared by all three authoring agents.
		for (const agent of ["practice", "prober", "teacher"] as const) {
			const instructions = composeInstructions(agent);
			assert.ok(instructions.includes("Inline `$f(x)$`, display `$$` fenced on its own lines."));
			assert.ok(!instructions.includes("NEVER `$` or `$$`"));
		}
		assert.ok(prompt.indexOf("# The practice session") < prompt.indexOf("## Formatting"), "formatting rides as the appendix");
	});

	it("base precedes doctrine (00- sorts before 10-)", () => {
		const prompt = composeInstructions("practice");
		assert.ok(prompt.indexOf("The agent") < prompt.indexOf("# The practice session"));
	});

	it("the segment registry knows practice (override paths resolve)", () => {
		assert.ok(allSegmentPaths().includes("practice/00-base.md"));
		assert.ok(allSegmentPaths().includes("practice/10-doctrine.md"));
	});
});

describe("a practice-shaped plugin kind's prompt and tool delta", () => {
	const engine = {
		model: { api: "faux", provider: "faux", id: "faux-model", contextWindow: 8192 } as never,
		streamFn: (async () => { throw new Error("not streamed in this test"); }) as never,
	};
	const SEP = "\n\n---\n\n";
	const segments = (agent: "practice") => composeInstructions(agent).split(SEP);
	const sharedPractice = () => allSegmentPaths().filter((p) => p.startsWith("shared/"));

	it("a string replaces the practice fragments and keeps the shared practice appendix", () => {
		const composed = composeSessionKindInstructions("practice", "KIND PRACTICE TEXT").split(SEP);
		assert.equal(composed[0], "KIND PRACTICE TEXT", "practice has no shared base: the kind text leads");
		const native = segments("practice");
		assert.deepEqual(composed.slice(1), native.slice(native.length - (composed.length - 1)), "the shared appendix closes");
		assert.ok(!composed.join(SEP).includes("You run practice sessions."), "the native practice doctrine is replaced");
		assert.ok(sharedPractice().length > 0);
	});

	it("an ordered list defines the whole practice prompt", () => {
		const doctrine = readFileSync(new URL("../src/agent/prompts/practice/10-doctrine.md", import.meta.url), "utf8").trim();
		assert.equal(composeSessionKindInstructions("practice", [{ text: "Lead" }, { segment: "practice/10-doctrine.md" }]), ["Lead", doctrine].join(SEP));
	});

	it("the practice agent applies the kind's prompt and delta; conclude survives {conclude:false}", () => {
		const tools = (agent: ReturnType<typeof createPracticeAgent>) => agent.state.tools.map((tool) => tool.name).sort();
		const native = createPracticeAgent(ctxOf([]), { engine });
		const sessionKind = { id: "drills:drill" as const, prompts: { practice: "KIND PRACTICE TEXT" }, tools: { practice: { problem: false, conclude: false, grep: false } } };
		const kind = createPracticeAgent(ctxOf([]), { engine, sessionKind });
		assert.ok(kind.state.systemPrompt.startsWith("KIND PRACTICE TEXT"));
		assert.ok(!kind.state.systemPrompt.includes("You run practice sessions."));
		assert.ok(native.state.systemPrompt.includes("You run practice sessions."), "native practice unchanged");
		assert.deepEqual(tools(native), ["amend_conclude", "conclude", "find", "grep", "ls", "problem", "read"]);
		assert.deepEqual(tools(kind), ["amend_conclude", "conclude", "find", "ls", "read"]);
		const listed = createPracticeAgent(ctxOf([]), { engine, sessionKind: { ...sessionKind, prompts: { practice: [{ text: "ONLY THIS" }] } } });
		assert.equal(listed.state.systemPrompt, "ONLY THIS");
	});
});
