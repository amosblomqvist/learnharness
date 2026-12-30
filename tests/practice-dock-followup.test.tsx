import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { StickToBottom, type StickToBottomInstance, type StickToBottomState } from "use-stick-to-bottom";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	activeProblemSubmissionCount,
	newProblemDismissedMarker,
	newThinkingMessage,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	SEND_TO_USER_TOOL,
	type LhMarkerMessage,
	type LhMessage,
	type PluginProblemSnapshot,
	type PluginProblemSubmission,
} from "../src/core/index.ts";
import type { PluginSelectedProblemSnapshot } from "../src/core/plugin-problems.ts";
import type { SelectedPracticeCloseAck } from "../src/core/plugin-practice.ts";
import {
	Chat,
	DockOverlay,
	dockScrollTransition,
	initialDockExpanded,
	practiceArrivalExpanded,
	shouldHoldDockReserve,
	shouldPinPracticePeek,
} from "../components/chat.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { readPathSelection, restorePathSelection } from "../components/path-input-dom.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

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

function nativePose(callId = "call_p1", statement = "Show that n(n + 1) is always even."): LhMessage[] {
	const assistant: LhMessage & AssistantMessage = {
		id: `msg_a_${callId}`,
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: callId,
				name: PRACTICE_PROBLEM_TOOL,
				arguments: { statement, mode: "recall", modelSolution: "One of n or n + 1 is even." },
			},
		],
		timestamp: 1,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `msg_r_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: PRACTICE_PROBLEM_TOOL,
		content: [{ type: "text", text: "Problem posed — the turn ends here." }],
		details: null,
		isError: false,
		timestamp: 2,
	};
	return [assistant, ack];
}

function tutorFollowUp(callId = "call_follow_1", message = "Good intuition — now write out both parity cases formally."): LhMessage[] {
	const assistant: LhMessage & AssistantMessage = {
		id: `msg_f_${callId}`,
		role: "assistant",
		content: [
			{ type: "toolCall", id: callId, name: SEND_TO_USER_TOOL, arguments: { message } },
		],
		timestamp: 10,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `msg_fr_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: SEND_TO_USER_TOOL,
		content: [{ type: "text", text: "Delivered." }],
		details: null,
		isError: false,
		timestamp: 11,
	};
	const settled: LhMessage & AssistantMessage = {
		id: `msg_fs_${callId}`,
		role: "assistant",
		content: [],
		timestamp: 12,
		...STAMPS,
		stopReason: "stop",
	};
	return [assistant, ack, settled];
}

function conclude(callId = "call_c1", outcome = "solved", isError = false): LhMessage[] {
	const assistant: LhMessage & AssistantMessage = {
		id: `msg_c_${callId}`,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome } }],
		timestamp: 20,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `msg_cr_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: PRACTICE_CONCLUDE_TOOL,
		content: [{ type: "text", text: isError ? "Refused" : "Problem concluded." }],
		details: null,
		isError,
		timestamp: 21,
	};
	return [assistant, ack];
}

function pluginPose(callId = "call_plug_1", problemId = "plug_prob_1"): LhMessage[] {
	const snapshot: PluginProblemSnapshot = {
		protocolVersion: 1,
		problemId,
		pluginId: "fixture",
		typeId: "code",
		label: "Coding problem",
		contractVersion: 1,
		input: {
			statement: "Implement isEven(n).",
			mode: "composition",
			modelSolution: "return n % 2 === 0;",
			payload: { starter: "" },
		},
		problemSchema: { type: "object" },
		submissionSchema: { type: "string" },
		requiresSubmissionRefinement: false,
		requiresProcessing: false,
	};
	const assistant: LhMessage & AssistantMessage = {
		id: `msg_pa_${callId}`,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: "code_problem", arguments: snapshot.input as unknown as ToolCall["arguments"] }],
		timestamp: 30,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `msg_pr_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: "code_problem",
		content: [{ type: "text", text: "Problem posed." }],
		details: { pluginProblem: snapshot } as unknown as ToolResultMessage["details"],
		isError: false,
		timestamp: 31,
	};
	return [assistant, ack];
}

function pluginSubmissionMarker(problemId: string, id = `sub_${problemId}`): LhMarkerMessage {
	const details: PluginProblemSubmission = {
		kind: "plugin-problem-submission",
		problemId,
		pluginId: "fixture",
		typeId: "code",
		contractVersion: 1,
		submission: "return n % 2 === 0;",
		thinking: "Check remainder modulo 2.",
		submittedAt: "2026-10-10T00:00:00Z",
	};
	return {
		id,
		role: "custom",
		customType: "plugin-problem-submission",
		content: "Submitted code.",
		display: true,
		details,
		timestamp: 32,
	};
}

function customMarker(customType: LhMarkerMessage["customType"], details: unknown, id = `m_${customType}`): LhMarkerMessage {
	return { id, role: "custom", customType, content: "", display: true, details, timestamp: 40 };
}

function prepareChatDom(dom: ReturnType<typeof parseHTML>, pathname: string, blockHeight?: () => number) {
	const prototype = dom.window.HTMLElement.prototype;
	const saved = [
		[dom.document, "compatMode"],
		[dom.window, "location"],
		[dom.window, "localStorage"],
		[prototype, "getAnimations"],
		[prototype, "offsetWidth"],
		[prototype, "getBoundingClientRect"],
	].map(([object, key]) => ({
		object: object as object,
		key: key as string,
		descriptor: Object.getOwnPropertyDescriptor(object, key as string),
	}));
	const values = new Map<string, string>();
	Object.defineProperty(dom.document, "compatMode", { configurable: true, value: "CSS1Compat" });
	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${pathname}`) });
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
	Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
	Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
	if (blockHeight) {
		const originalRect = prototype.getBoundingClientRect;
		prototype.getBoundingClientRect = function () {
			if (this.className && typeof this.className === "string" && this.className.includes("bg-background pb-5")) {
				const h = blockHeight();
				return { top: 0, bottom: h, left: 0, right: 700, width: 700, height: h, x: 0, y: 0, toJSON() {} };
			}
			return originalRect.call(this);
		};
	}
	return () => {
		for (const { object, key, descriptor } of saved) {
			if (descriptor) Object.defineProperty(object, key, descriptor);
			else Reflect.deleteProperty(object, key);
		}
	};
}

// ── 1. activeProblemSubmissionCount + worst-case mixed transcripts ───────────

describe("activeProblemSubmissionCount", () => {
	it("returns 0 for empty transcripts and fresh native poses", () => {
		assert.equal(activeProblemSubmissionCount([]), 0);
		assert.equal(activeProblemSubmissionCount(nativePose("call_p1")), 0);
	});

	it("tracks multiple consecutive native submissions (0 -> 1 -> 2 -> 3)", () => {
		const history: LhMessage[] = [...nativePose("call_p1")];
		assert.equal(activeProblemSubmissionCount(history), 0);

		history.push(newThinkingMessage("call_p1", "Round 1: one of n and n + 1 is even."), ...tutorFollowUp("call_f1"));
		assert.equal(activeProblemSubmissionCount(history), 1);

		history.push(newThinkingMessage("call_p1", "Round 2: if n = 2k, product is 2k(2k + 1)."), ...tutorFollowUp("call_f2"));
		assert.equal(activeProblemSubmissionCount(history), 2);

		history.push(newThinkingMessage("call_p1", "Round 3: if n = 2k + 1, n + 1 = 2(k + 1)."));
		assert.equal(activeProblemSubmissionCount(history), 3);
	});

	it("resets on concluded, dismissed, or successor problems, and keeps counting past errored concludes", () => {
		const round2: LhMessage[] = [
			...nativePose("call_p1"),
			newThinkingMessage("call_p1", "First try."),
		];
		assert.equal(activeProblemSubmissionCount([...round2, ...conclude("call_c1", "solved")]), 0);
		assert.equal(activeProblemSubmissionCount([...round2, ...conclude("call_c1", "solved"), ...nativePose("call_p2")]), 0);
		assert.equal(activeProblemSubmissionCount([...round2, newProblemDismissedMarker("call_p1")]), 0);
		assert.equal(activeProblemSubmissionCount([...round2, ...conclude("call_c_err", "solved", true)]), 1);
	});

	it("ignores non-submission markers and corrupt/mismatched thinking details without throwing", () => {
		const messages: LhMessage[] = [
			...nativePose("call_p1"),
			customMarker("side-question", { threadId: "t1" }, "m_side1"),
			customMarker("side-question-told", { threadId: "t1" }, "m_side2"),
			customMarker("compaction", { firstKeptId: "msg_a_call_p1" }, "m_comp"),
			customMarker("practice-thinking", null, "m_null"),
			customMarker("practice-thinking", {}, "m_missing"),
			customMarker("practice-thinking", { problemCallId: "old_p0", text: "stale" }, "m_stale"),
		];
		assert.equal(activeProblemSubmissionCount(messages), 0);
		assert.equal(activeProblemSubmissionCount([...messages, newThinkingMessage("call_p1", "Valid trace")]), 1);
	});

	it("counts valid plugin submissions strictly and never cross-counts in mixed native + plugin chats", () => {
		assert.equal(activeProblemSubmissionCount(pluginPose("call_plug_1", "plug_prob_1")), 0);
		assert.equal(
			activeProblemSubmissionCount([
				...pluginPose("call_plug_1", "plug_prob_1"),
				pluginSubmissionMarker("plug_prob_1", "sub_1"),
				pluginSubmissionMarker("plug_prob_1", "sub_2"),
			]),
			2,
		);
		// Corrupt or mismatched plugin submissions are ignored safely.
		assert.equal(
			activeProblemSubmissionCount([
				...pluginPose("call_plug_1", "plug_prob_1"),
				customMarker("plugin-problem-submission", null, "bad_1"),
				customMarker("plugin-problem-submission", { kind: "plugin-problem-submission", problemId: "plug_prob_1" }, "bad_2"),
				pluginSubmissionMarker("other_prob", "wrong_id"),
			]),
			0,
		);
		// Mixed chat: concluded native p1 + concluded plugin plug1 -> active native p2 with stray plugin submission.
		const mixedNativeActive: LhMessage[] = [
			...nativePose("call_p1"),
			newThinkingMessage("call_p1", "Old native 1"),
			newThinkingMessage("call_p1", "Old native 2"),
			...conclude("call_c1", "solved"),
			...pluginPose("call_plug_1", "plug_prob_1"),
			pluginSubmissionMarker("plug_prob_1", "old_sub_1"),
			pluginSubmissionMarker("plug_prob_1", "old_sub_2"),
			...conclude("call_c2", "solved"),
			...nativePose("shared_id"),
			pluginSubmissionMarker("shared_id", "cross_plugin"),
			newThinkingMessage("shared_id", "Active native 1"),
		];
		assert.equal(activeProblemSubmissionCount(mixedNativeActive), 1);

		// Mixed chat: conclude native p2 -> active plugin plug2 with stray practice-thinking matching toolCallId & problemId.
		const mixedPluginActive: LhMessage[] = [
			...mixedNativeActive,
			...conclude("call_c3", "solved"),
			...pluginPose("call_plug_2", "plug_prob_2"),
			newThinkingMessage("call_plug_2", "Stray native thinking matching toolCallId"),
			newThinkingMessage("plug_prob_2", "Stray native thinking matching problemId"),
			pluginSubmissionMarker("plug_prob_2", "active_sub_1"),
		];
		assert.equal(activeProblemSubmissionCount(mixedPluginActive), 1);
	});

	it("uses host-admitted attempt authority for v2 selected practice problems", () => {
		const callId = "call_sel_1";
		const problemId = "sel_prob_1";
		const poseOccurrence = { messageId: "msg_sel_pose", contentIndex: 0, toolCallId: callId, toolName: "drill_pose" };
		const snapshot: PluginSelectedProblemSnapshot = {
			protocolVersion: 2,
			problemId,
			pluginId: "fixture",
			typeId: "drill",
			label: "Selected drill",
			contractVersion: 1,
			input: { statement: "Solve the selected drill.", payload: { seed: 1 } },
			problemSchema: { type: "object", properties: { seed: { type: "number" } }, required: ["seed"] },
			submissionSchema: { type: "string" },
			requiresSubmissionRefinement: false,
			requiresProcessing: false,
			conclude: {
				typeId: "drill_close",
				contractVersion: 1,
				toolName: "drill_close",
				conclusionSchema: { type: "object", properties: { score: { type: "number" } }, required: ["score"] },
			},
		};
		const poseAssistant: LhMessage & AssistantMessage = {
			id: poseOccurrence.messageId,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "drill_pose", arguments: snapshot.input as unknown as ToolCall["arguments"] }],
			timestamp: 50,
			...STAMPS,
		};
		const poseAck: LhMessage & ToolResultMessage = {
			id: "msg_sel_ack",
			role: "toolResult",
			toolCallId: callId,
			toolName: "drill_pose",
			content: [{ type: "text", text: "Problem posed." }],
			details: {},
			isError: false,
			timestamp: 51,
			lhPracticePose: { occurrence: poseOccurrence, snapshot },
		};
		const makeSelectedSubmission = (
			id: string,
			submission: unknown,
			lhPracticeAttempt?: typeof poseOccurrence,
		): LhMarkerMessage => ({
			id,
			role: "custom",
			customType: "plugin-problem-submission",
			content: "Submitted selected attempt.",
			display: true,
			details: {
				kind: "plugin-problem-submission",
				problemId,
				pluginId: "fixture",
				typeId: "drill",
				contractVersion: 1,
				submission,
				thinking: "Attempt trace.",
				submittedAt: "2026-10-10T00:00:00Z",
			},
			timestamp: 52,
			...(lhPracticeAttempt ? { lhPracticeAttempt } : {}),
		});

		const base: LhMessage[] = [poseAssistant, poseAck];
		assert.equal(activeProblemSubmissionCount(base), 0);

		// Un-admitted markers (no lhPracticeAttempt, wrong occurrence, or invalid schema) must NOT count.
		const unAdmitted: LhMessage[] = [
			...base,
			makeSelectedSubmission("unadmitted_missing_stamp", "answer 1"),
			makeSelectedSubmission("unadmitted_wrong_occ", "answer 2", { ...poseOccurrence, toolCallId: "other_call" }),
			makeSelectedSubmission("unadmitted_bad_schema", 123, poseOccurrence),
		];
		assert.equal(activeProblemSubmissionCount(unAdmitted), 0);

		// Host-admitted attempts ARE counted via selectedPracticeHistoryOf.
		const withAttempts: LhMessage[] = [
			...unAdmitted,
			makeSelectedSubmission("att_1", "answer 1", poseOccurrence),
			makeSelectedSubmission("att_2", "answer 2", poseOccurrence),
		];
		assert.equal(activeProblemSubmissionCount(withAttempts), 2);

		// Dismissal resets to 0.
		const dismissed: LhMessage[] = [
			...withAttempts,
			{
				id: "msg_sel_dismiss",
				role: "custom",
				customType: "selected-practice-dismissed",
				content: "",
				display: false,
				details: { problemId, occurrence: poseOccurrence },
				timestamp: 55,
			},
		];
		assert.equal(activeProblemSubmissionCount(dismissed), 0);

		// Paired v2 close resets to 0.
		const closeOccurrence = { messageId: "msg_sel_close", contentIndex: 0, toolCallId: "call_sel_close", toolName: "drill_close" };
		const closeInput = { statement: "Well done.", payload: { score: 1 } };
		const closeAck: SelectedPracticeCloseAck = {
			protocolVersion: 1,
			problemId,
			problem: poseOccurrence,
			occurrence: closeOccurrence,
			pluginId: "fixture",
			typeId: "drill_close",
			contractVersion: 1,
			input: closeInput,
			attemptIds: ["att_1", "att_2"],
		};
		const closed: LhMessage[] = [
			...withAttempts,
			{
				id: closeOccurrence.messageId,
				role: "assistant",
				content: [{ type: "toolCall", id: closeOccurrence.toolCallId, name: closeOccurrence.toolName, arguments: closeInput }],
				timestamp: 60,
				...STAMPS,
			},
			{
				id: "msg_sel_close_ack",
				role: "toolResult",
				toolCallId: closeOccurrence.toolCallId,
				toolName: closeOccurrence.toolName,
				content: [{ type: "text", text: "Concluded." }],
				details: {},
				isError: false,
				timestamp: 61,
				lhPracticeClose: closeAck,
			},
		];
		assert.equal(activeProblemSubmissionCount(closed), 0);
	});
});

// ── 2. Exhaustive Property / State-Space Matrix Tests ────────────────────────

describe("DockOverlay practice state-machine properties", () => {
	it("initialDockExpanded collapses when reveal is required or practice is on Round 2+", () => {
		assert.equal(initialDockExpanded(false, false), true);
		assert.equal(initialDockExpanded(false, true), false);
		assert.equal(initialDockExpanded(true, false), false);
		assert.equal(initialDockExpanded(true, true), false);
	});

	it("practiceArrivalExpanded satisfies exact invariants across the full 216-state Cartesian grid", () => {
		const prevIds: (string | null)[] = [null, "p1"];
		const nextIds: (string | null)[] = [null, "p1", "p2"];
		const counts = [0, 1, 2];
		const bools = [false, true];
		let checked = 0;

		for (const prevId of prevIds) {
			for (const nextId of nextIds) {
				for (const prevCount of counts) {
					for (const nextCount of counts) {
						for (const nativePractice of bools) {
							for (const isAtBottom of bools) {
								const actual = practiceArrivalExpanded(prevId, nextId, prevCount, nextCount, nativePractice, isAtBottom);
								checked++;
								const label = JSON.stringify({ prevId, nextId, prevCount, nextCount, nativePractice, isAtBottom });

								if (nextId === null) {
									assert.equal(actual, null, `nextId=null must always return null: ${label}`);
								} else if (nextId !== prevId) {
									if (!nativePractice) {
										assert.equal(actual, isAtBottom, `new plugin problem must follow isAtBottom: ${label}`);
									} else if (nextCount > 0) {
										assert.equal(actual, false, `Round 2+ native arrival must stay collapsed: ${label}`);
									} else {
										assert.equal(actual, isAtBottom, `fresh native problem must follow isAtBottom: ${label}`);
									}
								} else if (nativePractice && nextCount > prevCount) {
									assert.equal(actual, false, `native submission increase must auto-fold: ${label}`);
								} else {
									assert.equal(actual, null, `unchanged or non-increasing same problem must not flip: ${label}`);
								}
							}
						}
					}
				}
			}
		}
		assert.equal(checked, 216);
		// Explicit multi-round progression 0 -> 1 -> 2 -> 3 auto-folds on every native submission.
		assert.equal(practiceArrivalExpanded("p1", "p1", 0, 1, true, true), false);
		assert.equal(practiceArrivalExpanded("p1", "p1", 1, 2, true, true), false);
		assert.equal(practiceArrivalExpanded("p1", "p1", 2, 3, true, true), false);
	});

	it("shouldPinPracticePeek and dockScrollTransition obey exact boundaries with zero oscillation across 1,280 states", () => {
		const distances = [0, 15, 16, 17, 50, 70, 95, 96, 97, 500];
		const bools = [false, true];

		// 1. Exact shouldPinPracticePeek boundary sweep (covering 16..70px STICK_TO_BOTTOM_OFFSET_PX dead zone).
		for (const d of distances) {
			for (const isAtBottom of bools) {
				assert.equal(
					shouldPinPracticePeek(isAtBottom, d),
					!isAtBottom || d >= 16,
					`shouldPinPracticePeek(${isAtBottom}, ${d})`,
				);
			}
		}

		// 2. Full 1,280-state dockScrollTransition sweep + zero-oscillation & reserve-release invariants.
		let checked = 0;
		for (const distanceFromBottom of distances) {
			for (const expanded of bools) {
				for (const peekPinned of bools) {
					for (const isAtBottom of bools) {
						for (const practiceFollowUp of bools) {
							for (const practiceHidden of bools) {
								for (const revealPending of bools) {
									for (const expandIntent of bools) {
										const state = {
											expanded,
											distanceFromBottom,
											isAtBottom,
											expandIntent,
											revealPending,
											practiceFollowUp,
											practiceHidden,
											peekPinned,
										};
										const actual = dockScrollTransition(state);
										checked++;

										if (expanded) {
											if (peekPinned) {
												assert.equal(actual, distanceFromBottom < 16 ? "unpin" : "none");
											} else if (distanceFromBottom > 96 && !expandIntent && !isAtBottom) {
												assert.equal(actual, "collapse");
												// Zero-oscillation: collapsing at d must never immediately re-expand at the same d.
												assert.notEqual(dockScrollTransition({ ...state, expanded: false }), "expand");
											} else {
												assert.equal(actual, "none");
											}
										} else if (distanceFromBottom < 16 && !revealPending && !practiceFollowUp && !practiceHidden) {
											assert.equal(actual, "expand");
											// Zero-oscillation: expanding at d must never immediately collapse at the same d.
											assert.notEqual(dockScrollTransition({ ...state, expanded: true, peekPinned: false }), "collapse");
										} else {
											assert.equal(actual, "none");
										}
									}
								}
							}
						}
					}
				}
			}
		}
		assert.equal(checked, 1280);

		// 3. Reserve-release non-oscillation law: whenever reserve is released for collapsed native practice,
		// reaching bottom (d = 0) must never trigger auto-expand.
		for (const practiceFollowUp of bools) {
			for (const practiceHidden of bools) {
				const holds = shouldHoldDockReserve({
					ownsDock: true,
					nativePractice: true,
					expanded: false,
					practiceFollowUp,
					practiceHidden,
				});
				assert.equal(holds, !(practiceFollowUp || practiceHidden));
				if (!holds) {
					assert.equal(
						dockScrollTransition({
							expanded: false,
							distanceFromBottom: 0,
							isAtBottom: true,
							expandIntent: false,
							revealPending: false,
							practiceFollowUp,
							practiceHidden,
							peekPinned: false,
						}),
						"none",
					);
				}
			}
		}
		// Composer releases reserve; teaching/plugin and expanded native practice always hold reserve.
		assert.equal(shouldHoldDockReserve({ ownsDock: false, nativePractice: false, expanded: false, practiceFollowUp: false, practiceHidden: false }), false);
		assert.equal(shouldHoldDockReserve({ ownsDock: true, nativePractice: false, expanded: false, practiceFollowUp: true, practiceHidden: true }), true);
		assert.equal(shouldHoldDockReserve({ ownsDock: true, nativePractice: true, expanded: true, practiceFollowUp: true, practiceHidden: false }), true);
	});
});

// ── 3. PracticeDock DOM persistence, rootRef/useEnterSubmits & worst-case UI ─

describe("PracticeDock DOM persistence and worst-case statement boundaries", () => {
	let teardown: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await teardown?.();
		teardown = undefined;
	});

	async function mountPracticeDom() {
		const parsed = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		Object.defineProperty(parsed.document, "compatMode", { configurable: true, value: "CSS1Compat" });
		let active: Element = parsed.document.body;
		Object.defineProperty(parsed.document, "activeElement", { configurable: true, get: () => active });
		const selection = {
			anchorNode: null as Node | null,
			anchorOffset: 0,
			focusNode: null as Node | null,
			focusOffset: 0,
			setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
				Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
			},
		};
		Object.assign(parsed.document, { getSelection: () => selection, oninput: null });
		parsed.window.HTMLElement.prototype.focus = function () { active = this; };
		parsed.window.HTMLElement.prototype.blur = function () { if (active === this) active = parsed.document.body; };
		const saved = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			React,
			window: parsed.window,
			document: parsed.document,
			Node: parsed.window.Node,
			Element: parsed.window.Element,
			HTMLElement: parsed.window.HTMLElement,
			Event: parsed.window.Event,
			CustomEvent: parsed.window.CustomEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const host = parsed.document.getElementById("root")!;
		const root = createRoot(host);
		teardown = async () => {
			await act(async () => { root.unmount(); });
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		};
		return {
			win: parsed.window,
			doc: parsed.document,
			host,
			selection,
			async render(node: React.ReactNode) {
				await act(async () => { root.render(node); });
			},
		};
	}

	it("preserves PracticeDock root, PathInput identity, focus, caret, and draft across expanded true <-> false", async () => {
		const env = await mountPracticeDom();
		let collapseClicks = 0;
		const view = (expanded: boolean) => (
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement: "Prove that 2n is even." }}
				expanded={expanded}
				onExpand={() => {}}
				onCollapse={() => { collapseClicks++; }}
				onSubmit={() => {}}
			/>
		);

		await env.render(view(true));
		const dockEl = env.host.querySelector<HTMLElement>('[data-testid="practice-dock"]');
		const thinkingField = env.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"]');
		const inputEl = env.host.querySelector<HTMLElement>("[data-file-path-input]");
		const collapseBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-collapse"]');
		assert.ok(dockEl && thinkingField && inputEl);
		assert.ok(env.host.querySelector("[data-dock-scroll-area]"));
		assert.ok(collapseBtn);
		assert.equal(collapseBtn.getAttribute("aria-expanded"), "true");
		assert.equal(collapseBtn.getAttribute("aria-label"), "Hide problem statement");
		assert.match(collapseBtn.textContent ?? "", /Hide/);

		// Type draft, focus input, and place caret at offset 6.
		inputEl.focus();
		await act(async () => {
			inputEl.replaceChildren(env.doc.createTextNode("mid-sentence draft"));
			restorePathSelection(inputEl, { anchor: 6, focus: 6 });
			env.doc.dispatchEvent(new env.win.Event("selectionchange"));
			inputEl.dispatchEvent(new env.win.Event("input", { bubbles: true }));
		});
		assert.equal(env.doc.activeElement === inputEl, true);
		assert.deepEqual(readPathSelection(inputEl), { anchor: 6, focus: 6 });

		// Collapse statement: scroll area unmounts, bar appears with divider & ARIA, thinking input stays identical.
		await env.render(view(false));
		assert.ok(!env.host.querySelector("[data-dock-scroll-area]"));
		const bar = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]');
		assert.ok(bar);
		assert.equal(bar.getAttribute("aria-expanded"), "false");
		assert.match(bar.className, /\bborder-b\b/);
		assert.match(bar.className, /\bborder-border\/50\b/);
		assert.doesNotMatch(bar.className, /active:scale-/);
		assert.equal(env.host.querySelector('[data-testid="practice-dock"]') === dockEl, true);
		assert.equal(env.host.querySelector('[data-testid="practice-thinking-field"]') === thinkingField, true);
		assert.equal(env.host.querySelector("[data-file-path-input]") === inputEl, true);
		assert.equal(env.doc.activeElement === inputEl, true);
		assert.deepEqual(readPathSelection(inputEl), { anchor: 6, focus: 6 });
		assert.equal(inputEl.textContent, "mid-sentence draft");

		// Re-expand and click Hide button.
		await env.render(view(true));
		assert.equal(env.host.querySelector("[data-file-path-input]") === inputEl, true);
		assert.equal(env.doc.activeElement === inputEl, true);
		assert.equal(inputEl.textContent, "mid-sentence draft");
		const reopenedCollapse = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-collapse"]')!;
		await act(async () => { reopenedCollapse.click(); });
		assert.equal(collapseClicks, 1);
		assert.equal(env.host.querySelector("[data-file-path-input]") === inputEl, true);
	});

	it("keeps useEnterSubmits window Enter working after expanded transitions false -> true", async () => {
		const env = await mountPracticeDom();
		const submitted: string[] = [];
		const view = (expanded: boolean) => (
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement: "Prove that 2n is even." }}
				expanded={expanded}
				onExpand={() => {}}
				onCollapse={() => {}}
				onSubmit={(text) => { submitted.push(text); }}
			/>
		);

		await env.render(view(false));
		const inputEl = env.host.querySelector<HTMLElement>("[data-file-path-input]")!;
		await act(async () => {
			inputEl.textContent = "draft text";
			inputEl.dispatchEvent(new env.win.Event("input", { bubbles: true }));
		});
		inputEl.blur();

		// Unmount the collapsed bar by expanding; rootRef must remain attached to practice-dock.
		await env.render(view(true));
		assert.equal(env.host.querySelector('[data-testid="practice-dock-bar"]'), null);

		const enter = new env.win.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(enter, { key: "Enter", target: env.doc.body });
		await act(async () => { env.win.dispatchEvent(enter); });
		assert.deepEqual(submitted, ["draft text"]);
	});

	it("handles giant 7-point (1,300+ char), empty, single-word, numeric, and 200-char unbreakable statements", async () => {
		const env = await mountPracticeDom();
		const giantSevenPoint = Array.from(
			{ length: 7 },
			(_, i) => `${i + 1}. Carefully analyze step ${i + 1} of the multi-part conservation argument, explicitly verifying boundary continuity, sign conventions, limiting asymptotics, and edge-case degeneracy before proceeding to the subsequent derivation stage.`,
		).join("\n\n");
		assert.ok(giantSevenPoint.length > 1300);

		const cases: string[] = [
			giantSevenPoint,
			"",
			"Prove.",
			17 as unknown as string,
			"X".repeat(200),
		];
		for (const statement of cases) {
			await env.render(
				<PracticeDock
					problemCallId="call_p1"
					input={{ statement }}
					expanded={false}
					onExpand={() => {}}
					onCollapse={() => {}}
					onSubmit={() => {}}
				/>,
			);
			const bar = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]')!;
			assert.match(bar.className, /\bmin-w-0\b/);
			const directSpans = [...bar.children].filter((el): el is HTMLSpanElement => el.tagName.toLowerCase() === "span");
			assert.equal(directSpans.length, 2);
			assert.match(directSpans[0]!.className, /\bshrink-0\b/);
			assert.equal(directSpans[0]!.textContent, "Problem");
			assert.match(directSpans[1]!.className, /\bmin-w-0\b/);
			assert.match(directSpans[1]!.className, /\bflex-1\b/);
			const preview = directSpans[1]!.querySelector<HTMLElement>("[data-question-preview]");
			assert.ok(preview);
			assert.equal(preview.querySelectorAll("ol, li, p, pre, button, a").length, 0);
			if (statement === giantSevenPoint) {
				assert.match(preview.textContent ?? "", /Carefully analyze step 1/);
			} else {
				assert.equal((preview.textContent ?? "").trim(), String(statement));
			}
			assert.ok(env.host.querySelector('[data-testid="practice-thinking-field"]'));
		}

		// Expanded giant 7-point statement keeps Hide button accessible alongside scroll area.
		await env.render(
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement: giantSevenPoint }}
				expanded={true}
				onExpand={() => {}}
				onCollapse={() => {}}
				onSubmit={() => {}}
			/>,
		);
		const scrollArea = env.host.querySelector<HTMLElement>("[data-dock-scroll-area]");
		assert.ok(scrollArea);
		assert.equal(scrollArea.querySelectorAll("li").length, 7);
		assert.match(scrollArea.textContent ?? "", /Carefully analyze step 7/);
		assert.ok(env.host.querySelector('[data-testid="practice-dock-collapse"]'));
	});

	it("renders inline LaTeX and Markdown in the collapsed bar via QuestionPreview without raw delimiters", async () => {
		const env = await mountPracticeDom();
		const statement = String.raw`Explain how $CO_2$ and the $H^+$-pump drive **bold** transport across $\frac{1}{2}$ of the gradient.`;
		await env.render(
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement }}
				expanded={false}
				onExpand={() => {}}
				onCollapse={() => {}}
				onSubmit={() => {}}
			/>,
		);
		const bar = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]')!;
		assert.ok(bar.classList.contains("active:bg-accent/60"));
		const preview = bar.querySelector<HTMLElement>("[data-question-preview]");
		assert.ok(preview, "collapsed practice bar renders QuestionPreview");
		const katexSpans = [...preview.querySelectorAll<HTMLElement>("span.katex")];
		assert.deepEqual(
			katexSpans.map((node) => node.getAttribute("data-tex")),
			["CO_2", "H^+", String.raw`\frac{1}{2}`],
		);
		assert.equal(preview.querySelectorAll(".katex-error").length, 0);
		assert.equal(preview.querySelector("strong")?.textContent, "bold");
		const text = bar.textContent ?? "";
		assert.ok(!text.includes("$CO_2$"));
		assert.ok(!text.includes("$H^+$"));
		assert.ok(!text.includes("**bold**"));

		// Expanded view preserves Hide button active press styling.
		await env.render(
			<PracticeDock
				problemCallId="call_p1"
				input={{ statement }}
				expanded={true}
				onExpand={() => {}}
				onCollapse={() => {}}
				onSubmit={() => {}}
			/>,
		);
		const collapseBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="practice-dock-collapse"]')!;
		assert.ok(collapseBtn.classList.contains("active:scale-[0.97]"));
	});
});

// ── 4. Real E2E / Canary Multi-Turn Flows (DockOverlay + Chat) ───────────────

describe("DockOverlay and Chat E2E multi-turn canaries", () => {
	it("full DockOverlay canary: Round 1 -> submit auto-fold & reserve release -> scrolled peek -> unpin -> collapse -> Hide -> conclude -> p2", async () => {
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		const savedDateNow = Date.now;
		const observers: { callback: () => void; disconnected: boolean }[] = [];
		class ControlledResizeObserver {
			disconnected = false;
			constructor(readonly callback: () => void) { observers.push(this); }
			observe() {}
			unobserve() {}
			disconnect() { this.disconnected = true; }
		}
		Object.assign(globalThis, { ResizeObserver: ControlledResizeObserver });

		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		let scrollToBottomCalls = 0;
		const reserves: number[] = [];
		const recordReserve = (h: number) => { reserves.push(h); };
		const spyScrollToBottom = () => {
			scrollToBottomCalls++;
			return Promise.resolve(true);
		};
		const noop = () => {};
		const noopAsyncFalse = async () => false;
		const noopAsyncVoid = async () => {};
		const noopFalse = () => false;
		let currentBlockH = 660;
		let currentScrollTop = 700; // scrollHeight 1200 - clientHeight 500 = 700 -> d = 0
		let scrollEl!: HTMLDivElement;
		let contentEl!: HTMLDivElement;
		let scrollRefObj!: StickToBottomInstance["scrollRef"];
		let contentRefObj!: StickToBottomInstance["contentRef"];

		try {
			function CanaryHarness({
				practice,
				practiceSubmissionCount,
				isAtBottom,
			}: {
				practice: { toolCallId: string; input: { statement: string } } | null;
				practiceSubmissionCount: number;
				isAtBottom: boolean;
			}) {
				const instance = React.useMemo<StickToBottomInstance>(() => {
					const state: StickToBottomState = {
						scrollTop: currentScrollTop,
						targetScrollTop: 700,
						calculatedTargetScrollTop: 700,
						scrollDifference: 700 - currentScrollTop,
						resizeDifference: 0,
						velocity: 0,
						accumulated: 0,
						escapedFromLock: !isAtBottom,
						isAtBottom,
						isNearBottom: isAtBottom,
					};
					return {
						scrollRef: scrollRefObj,
						contentRef: contentRefObj,
						scrollToBottom: spyScrollToBottom,
						stopScroll: noop,
						isAtBottom,
						isNearBottom: isAtBottom,
						escapedFromLock: !isAtBottom,
						state,
					};
				}, [isAtBottom]);
				return (
					<StickToBottom instance={instance}>
						<DockOverlay
							pending={null}
							onPrepareBuiltin={noop}
							onBuiltinPendingInput={noopFalse}
							onPrepareThinking={noop}
							pendingThinkingInput={false}
							onPreparePluginQuestion={noopAsyncFalse}
							preparing={false}
							preparationStatus={null}
							pluginAvailable={false}
							pluginReady={true}
							onPluginMicAvailable={noop}
							onPluginSend={noopAsyncFalse}
							onPluginDismiss={noopAsyncVoid}
							unreadablePlugin={false}
							reconciliation="ready"
							onRetrySync={noop}
							onSaveQuestionDraft={noop}
							practice={practice}
							practiceSubmissionCount={practiceSubmissionCount}
							compactionRunning={false}
							onSubmitThinking={noop}
							requiresReveal={false}
							readingThinking=""
							readingThinkingRevision={0}
							onReadingThinking={noop}
							phase="probe"
							turns={[]}
							contextTokens={null}
							cliContextWindow={null}
							composer={<div data-testid="composer" />}
							onSubmitAnswer={noop}
							chatId="practice-canary-overlay"
							onModelChange={noop}
							onReserve={recordReserve}
							onOpenPlan={noop}
							queuedSteers={[]}
						/>
					</StickToBottom>
				);
			}

			const p1 = { toolCallId: "call_p1", input: { statement: "Show n(n + 1) is even." } };
			const p2 = { toolCallId: "call_p2", input: { statement: "Prove sqrt(2) is irrational." } };
			let selectionShim!: {
				anchorNode: Node | null;
				anchorOffset: number;
				focusNode: Node | null;
				focusOffset: number;
				setBaseAndExtent: (a: Node, ao: number, f: Node, fo: number) => void;
			};

			fixture = await mountPluginChrome(
				{ activate() {} },
				<CanaryHarness practice={p1} practiceSubmissionCount={0} isAtBottom={true} />,
				{
					strictMode: true,
					pathname: "/chat/practice-canary-overlay",
					prepareDom(dom) {
						const restoreBase = prepareChatDom(dom, "/chat/practice-canary-overlay", () => currentBlockH);
						scrollEl = dom.document.createElement("div");
						contentEl = dom.document.createElement("div");
						scrollEl.append(contentEl);
						Object.defineProperty(scrollEl, "scrollHeight", { configurable: true, get: () => 1200 });
						Object.defineProperty(scrollEl, "clientHeight", { configurable: true, get: () => 500 });
						Object.defineProperty(scrollEl, "scrollTop", { configurable: true, get: () => currentScrollTop, set(v: number) { currentScrollTop = v; } });
						scrollRefObj = Object.assign((_el: HTMLElement | null) => {}, { current: scrollEl });
						contentRefObj = Object.assign((_el: HTMLElement | null) => {}, { current: contentEl });
						selectionShim = {
							anchorNode: null,
							anchorOffset: 0,
							focusNode: null,
							focusOffset: 0,
							setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
								Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
							},
						};
						const savedSelection = Object.getOwnPropertyDescriptor(dom.document, "getSelection");
						Object.assign(dom.document, { getSelection: () => selectionShim });
						return () => {
							restoreBase();
							if (savedSelection) Object.defineProperty(dom.document, "getSelection", savedSelection);
							else Reflect.deleteProperty(dom.document, "getSelection");
						};
					},
					fetch: async (input) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						assert.fail(`Unexpected fixture request: ${url}`);
					},
				},
			);

			const doc = fixture.document;
			const triggerResize = async () => {
				await act(async () => {
					for (const observer of [...observers]) {
						if (!observer.disconnected) observer.callback();
					}
				});
			};
			let clockOffset = 0;
			const scrollTo = async (distanceFromBottom: number, isAtBottom: boolean, practice: typeof p1 | null, submissionCount: number) => {
				currentScrollTop = 700 - distanceFromBottom;
				await fixture!.render(<CanaryHarness practice={practice} practiceSubmissionCount={submissionCount} isAtBottom={isAtBottom} />);
				clockOffset += 1000;
				const future = savedDateNow() + clockOffset;
				Date.now = () => future;
				try {
					await act(async () => {
						scrollEl.dispatchEvent(new window.Event("scroll"));
					});
				} finally {
					Date.now = savedDateNow;
				}
			};

			// Step 1: Round 1 mounts expanded with tall Round 1 reserve (660 + 96 = 756).
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "Round 1 starts expanded");
			assert.ok(!doc.querySelector('[data-testid="practice-dock-bar"]'));
			await triggerResize();
			assert.equal(reserves.at(-1), 756);

			const inputEl = doc.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]')!;
			inputEl.focus();
			await act(async () => {
				inputEl.replaceChildren(doc.createTextNode("Round 1 trace"));
				restorePathSelection(inputEl, { anchor: 7, focus: 7 });
				doc.dispatchEvent(new window.Event("selectionchange"));
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			assert.equal(doc.activeElement, inputEl);

			// Step 2: Round 1 submission bumps 0 -> 1 -> auto-folds statement, preserves input/focus, releases reserve (756 -> 316).
			currentBlockH = 220;
			await fixture.render(<CanaryHarness practice={p1} practiceSubmissionCount={1} isAtBottom={true} />);
			await triggerResize();
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"), "0 -> 1 auto-folds statement");
			assert.ok(doc.querySelector('[data-testid="practice-dock-bar"]'));
			assert.equal(doc.querySelector('[data-testid="practice-thinking-field"] [data-file-path-input]') === inputEl, true);
			assert.equal(doc.activeElement === inputEl, true, "focus survives 0 -> 1 auto-fold");
			assert.equal(reserves.at(-1), 316, "oversized Round 1 reserve releases on Round 2+ collapse");

			// Step 3: Reaching bottom (d = 0) on Round 2+ keeps statement folded.
			await scrollTo(0, true, p1, 1);
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"));
			assert.equal(scrollToBottomCalls, 0);

			// Step 4: Scroll up > 96px (d = 250) and type mid-sentence with caret preserved.
			await scrollTo(250, false, p1, 1);
			inputEl.focus();
			await act(async () => {
				inputEl.replaceChildren(doc.createTextNode("mid-sentence round 2 draft"));
				restorePathSelection(inputEl, { anchor: 12, focus: 12 });
				doc.dispatchEvent(new window.Event("selectionchange"));
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});

			// Step 5: Click practice-dock-bar to peek while scrolled up (scrollToBottom NOT called, peek pinned!).
			currentBlockH = 660;
			await fixture.click(doc.querySelector<HTMLElement>('[data-testid="practice-dock-bar"]')!);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "bar click opens peek");
			assert.equal(scrollToBottomCalls, 0, "peek must never call scrollToBottom");
			assert.equal(doc.querySelector('[data-testid="practice-thinking-field"] [data-file-path-input]') === inputEl, true);
			assert.equal(doc.activeElement === inputEl, true);
			assert.deepEqual(readPathSelection(inputEl), { anchor: 12, focus: 12 });
			assert.equal(inputEl.textContent, "mid-sentence round 2 draft");

			// Scrolling while scrolled up (d = 250) or through the 16..70px dead zone (d = 55, isAtBottom = true) keeps peek pinned.
			await scrollTo(250, false, p1, 1);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "peek stays pinned at d=250");
			await scrollTo(55, true, p1, 1);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "peek stays pinned in 16..70px dead zone");

			// Step 6: Scroll down to bottom (d = 10 < 16) -> unpins -> scroll up (d = 120 > 96) -> collapses again!
			await scrollTo(10, true, p1, 1);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "unpin at bottom does not immediately hide");
			await scrollTo(120, false, p1, 1);
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"), "scrolling up >96px after unpin collapses again");
			assert.equal(doc.querySelector('[data-testid="practice-thinking-field"] [data-file-path-input]') === inputEl, true);
			assert.equal(inputEl.textContent, "mid-sentence round 2 draft");

			// Step 7: Re-open at bottom and click Hide (practice-dock-collapse) -> stays collapsed at d = 0.
			await scrollTo(0, true, p1, 1);
			await fixture.click(doc.querySelector<HTMLElement>('[data-testid="practice-dock-bar"]')!);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"));
			currentBlockH = 220;
			await fixture.click(doc.querySelector<HTMLElement>('[data-testid="practice-dock-collapse"]')!);
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"));
			assert.equal(scrollToBottomCalls, 0);
			await scrollTo(0, true, p1, 1);
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"));

			// Step 8: Conclude p1 -> composer -> pose new p2 at bottom -> opens cleanly expanded!
			await fixture.render(<CanaryHarness practice={null} practiceSubmissionCount={0} isAtBottom={true} />);
			assert.ok(doc.querySelector('[data-testid="composer"]'));
			currentBlockH = 660;
			await fixture.render(<CanaryHarness practice={p2} practiceSubmissionCount={0} isAtBottom={true} />);
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "new p2 after concluded Round 2+ p1 opens expanded");
			assert.match(doc.querySelector("[data-dock-scroll-area]")!.textContent ?? "", /Prove sqrt\(2\) is irrational\./);
			assert.ok(!doc.querySelector('[data-testid="practice-dock-bar"]'));
			assert.equal(scrollToBottomCalls, 0);
		} finally {
			Date.now = savedDateNow;
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});

	it("real Chat mounts Round 2+ practice collapsed with interactive YOUR THINKING", async () => {
		const round2Fixture: LhMessage[] = [
			...nativePose("call_p1", "Show that the product of two consecutive integers is even."),
			newThinkingMessage("call_p1", "One of n and n + 1 must be even."),
			...tutorFollowUp("call_f1", "Good intuition — now write out both parity cases formally."),
		];
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			fixture = await mountPluginChrome(
				{ activate() {} },
				<Chat chatId="practice-1" title="Parity practice" kind="practice" initialMessages={round2Fixture} />,
				{
					strictMode: true,
					pathname: "/chat/practice-1",
					prepareDom: (dom) => prepareChatDom(dom, "/chat/practice-1"),
					fetch: async (input) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === "/api/chats/practice-1") return Response.json({ id: "practice-1", messages: round2Fixture });
						if (url === "/api/chats/practice-1/side-chats") return Response.json({ threads: [] });
						if (url === "/api/jobs?chatId=practice-1") return Response.json({ jobs: [], turnInFlight: false });
						assert.fail(`Unexpected fixture request: ${url}`);
					},
				},
			);

			const doc = fixture.document;
			const bar = doc.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]');
			assert.ok(bar, "Round 2+ statement starts collapsed in practice-dock-bar");
			assert.equal(bar.getAttribute("aria-expanded"), "false");
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"));

			const inputEl = doc.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]');
			const sendBtn = doc.querySelector<HTMLButtonElement>('[data-testid="practice-send"]');
			assert.ok(inputEl && sendBtn, "YOUR THINKING field and submit button are immediately mounted");
			assert.equal(sendBtn.disabled, true);

			await act(async () => {
				inputEl.textContent = "Case 1: n = 2k, so n(n+1) = 2k(2k+1).";
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			assert.equal(sendBtn.disabled, false, "YOUR THINKING is immediately interactive while collapsed");
		} finally {
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});

	it("real Chat multi-turn canary: Round 1 submit auto-folds synchronously, stays folded on follow-up, and opens fresh p2 after conclude", async () => {
		const initialPose = nativePose("call_p1", "Show that n(n + 1) is always even.");
		let serverMessages: LhMessage[] = [...initialPose];
		let postCount = 0;

		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			fixture = await mountPluginChrome(
				{ activate() {} },
				<Chat chatId="practice-e2e" title="Live parity practice" kind="practice" initialMessages={initialPose} />,
				{
					strictMode: true,
					pathname: "/chat/practice-e2e",
					prepareDom: (dom) => prepareChatDom(dom, "/chat/practice-e2e"),
					fetch: async (input, init) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === "/api/chats/practice-e2e") return Response.json({ id: "practice-e2e", messages: serverMessages, turnInFlight: false });
						if (url === "/api/chats/practice-e2e/side-chats") return Response.json({ threads: [] });
						if (url === "/api/jobs?chatId=practice-e2e") return Response.json({ jobs: [], turnInFlight: false });
						if (url === "/api/chat" && init?.method === "POST") {
							postCount++;
							const body = JSON.parse(String(init.body)) as { input?: { type?: string; text?: string } };
							if (postCount === 1) {
								serverMessages = [
									...serverMessages,
									newThinkingMessage("call_p1", body.input?.text ?? ""),
									...tutorFollowUp("call_f1", "Good start — now finish both parity cases."),
								];
							} else {
								serverMessages = [
									...serverMessages,
									newThinkingMessage("call_p1", body.input?.text ?? ""),
									...conclude("call_c1", "solved"),
									...nativePose("call_p2", "Prove that the sum of two odd integers is even."),
								];
							}
							return Response.json({ ok: true });
						}
						if (url === "/api/chats/practice-e2e/stream") {
							return new Response('data: {"type":"turn-settled"}\n\n', {
								status: 200,
								headers: { "content-type": "text/event-stream" },
							});
						}
						assert.fail(`Unexpected fixture request: ${url}`);
					},
				},
			);

			const doc = fixture.document;
			// Round 1 starts expanded with Hide control and mounted thinking input.
			assert.ok(doc.querySelector("[data-dock-scroll-area]"), "Round 1 starts expanded");
			assert.ok(doc.querySelector('[data-testid="practice-dock-collapse"]'));
			const inputEl = doc.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]')!;
			assert.ok(inputEl);

			// Submit Round 1 thinking through the real Chat -> SessionCore -> /api/chat pipeline.
			await act(async () => {
				inputEl.textContent = "One of n or n + 1 is even.";
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			await fixture.click(doc.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!);
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

			// After Round 1 submission & follow-up settle: statement is folded, thinking input keeps same DOM node & is ready.
			assert.equal(postCount, 1);
			assert.ok(!doc.querySelector("[data-dock-scroll-area]"), "Round 2+ stays folded after follow-up");
			assert.ok(doc.querySelector('[data-testid="practice-dock-bar"]'));
			assert.equal(doc.querySelector('[data-testid="practice-thinking-field"] [data-file-path-input]') === inputEl, true);
			assert.equal(inputEl.textContent, "", "accepted Round 1 draft cleared");

			// Submit Round 2 proof -> server concludes p1 and poses fresh p2 -> p2 opens expanded!
			await act(async () => {
				inputEl.textContent = "If n = 2k, 2k(2k+1) is even; if n = 2k+1, n+1 = 2(k+1) is even.";
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			await fixture.click(doc.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!);
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

			assert.equal(postCount, 2);
			const nextArea = doc.querySelector<HTMLElement>("[data-dock-scroll-area]");
			assert.ok(nextArea, "fresh p2 after concluded Round 2+ p1 opens expanded");
			assert.match(nextArea.textContent ?? "", /sum of two odd integers is even/i);
			assert.equal(doc.querySelector('[data-testid="practice-dock-bar"]'), null);
		} finally {
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});
});
