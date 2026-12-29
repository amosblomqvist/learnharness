import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	activeProblemOccurrenceOf,
	newNextMessage,
	newThinkingMessage,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	projectView,
	SEND_TO_USER_TOOL,
	settledPracticeMessageIds,
	type LhMessage,
	type PluginProblemSnapshot,
	type PluginSubmissionOccurrence,
} from "../src/core/index.ts";
import { Chat } from "../components/chat.tsx";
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

function assistantText(id: string, text: string, timestamp = 1): LhMessage & AssistantMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		timestamp,
		...STAMPS,
		stopReason: "stop",
	};
}

function sendToUserStep(id: string, callId: string, message: string, timestamp = 10): LhMessage[] {
	const assistant: LhMessage & AssistantMessage = {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: SEND_TO_USER_TOOL, arguments: { message, final: true } }],
		timestamp,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `ack_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: SEND_TO_USER_TOOL,
		content: [{ type: "text", text: "Delivered." }],
		details: null,
		isError: false,
		timestamp: timestamp + 1,
	};
	return [assistant, ack];
}

function nativePose(
	callId: string,
	statement: string,
	options: {
		messageId?: string;
		prefixText?: string;
		suffixText?: string;
		modelSolution?: string;
		timestamp?: number;
	} = {},
): LhMessage[] {
	const messageId = options.messageId ?? `msg_a_${callId}`;
	const ts = options.timestamp ?? 20;
	const content: AssistantMessage["content"] = [];
	if (options.prefixText) content.push({ type: "text", text: options.prefixText });
	content.push({
		type: "toolCall",
		id: callId,
		name: PRACTICE_PROBLEM_TOOL,
		arguments: {
			statement,
			mode: "recall",
			modelSolution: options.modelSolution ?? "Standard solution.",
		},
	});
	if (options.suffixText) content.push({ type: "text", text: options.suffixText });
	const assistant: LhMessage & AssistantMessage = {
		id: messageId,
		role: "assistant",
		content,
		timestamp: ts,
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
		timestamp: ts + 1,
	};
	return [assistant, ack];
}

function concludeStep(
	callId: string,
	options: { messageId?: string; outcome?: string; verdict?: string; timestamp?: number } = {},
): LhMessage[] {
	const messageId = options.messageId ?? `msg_c_${callId}`;
	const ts = options.timestamp ?? 30;
	const assistant: LhMessage & AssistantMessage = {
		id: messageId,
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: callId,
				name: PRACTICE_CONCLUDE_TOOL,
				arguments: {
					outcome: options.outcome ?? "solved",
					...(options.verdict ? { verdict: options.verdict } : {}),
				},
			},
		],
		timestamp: ts,
		...STAMPS,
	};
	const ack: LhMessage & ToolResultMessage = {
		id: `msg_cr_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: PRACTICE_CONCLUDE_TOOL,
		content: [{ type: "text", text: "Problem concluded." }],
		details: null,
		isError: false,
		timestamp: ts + 1,
	};
	return [assistant, ack];
}

function pluginPose(callId: string, problemId: string, messageId = `msg_pa_${callId}`): LhMessage[] {
	const snapshot: PluginProblemSnapshot = {
		protocolVersion: 1,
		problemId,
		pluginId: "fixture",
		typeId: "code",
		label: "Coding problem",
		contractVersion: 1,
		input: {
			statement: "Implement identity(x).",
			mode: "composition",
			modelSolution: "return x;",
			payload: { starter: "" },
		},
		problemSchema: { type: "object" },
		submissionSchema: { type: "string" },
		requiresSubmissionRefinement: false,
		requiresProcessing: false,
	};
	const assistant: LhMessage & AssistantMessage = {
		id: messageId,
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: callId,
				name: "code_problem",
				arguments: snapshot.input as unknown as ToolCall["arguments"],
			},
		],
		timestamp: 40,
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
		timestamp: 41,
	};
	return [assistant, ack];
}

function prepareChatDom(dom: ReturnType<typeof parseHTML>, pathname: string) {
	const prototype = dom.window.HTMLElement.prototype;
	const saved = [
		[dom.document, "compatMode"],
		[dom.window, "location"],
		[dom.window, "localStorage"],
		[prototype, "getAnimations"],
		[prototype, "offsetWidth"],
		[prototype, "offsetHeight"],
		[prototype, "clientHeight"],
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
	const isScrollContainer = (el: HTMLElement) =>
		el.getAttribute?.("role") === "log" ||
		el.parentElement?.getAttribute?.("role") === "log" ||
		el.style?.overflowY === "auto" ||
		el.style?.overflowY === "scroll";
	Object.defineProperty(prototype, "offsetHeight", {
		configurable: true,
		get() {
			return isScrollContainer(this) ? 2000 : 36;
		},
	});
	Object.defineProperty(prototype, "clientHeight", {
		configurable: true,
		get() {
			return isScrollContainer(this) ? 2000 : 36;
		},
	});
	const originalRect = prototype.getBoundingClientRect;
	prototype.getBoundingClientRect = function () {
		if (isScrollContainer(this)) {
			return { top: 0, bottom: 2000, left: 0, right: 900, width: 900, height: 2000, x: 0, y: 0, toJSON() {} };
		}
		return originalRect.call(this);
	};
	return () => {
		for (const { object, key, descriptor } of saved) {
			if (descriptor) Object.defineProperty(object, key, descriptor);
			else Reflect.deleteProperty(object, key);
		}
	};
}

describe("settledPracticeMessageIds (unit)", () => {
	it("returns null when there is no active problem occurrence", () => {
		const messages: LhMessage[] = [
			assistantText("msg_intro", "Welcome to practice."),
			...nativePose("call_p1", "Solve problem 1.", { messageId: "msg_p1" }),
			...concludeStep("call_c1", { messageId: "msg_c1" }),
		];
		assert.equal(activeProblemOccurrenceOf(messages), null);
		assert.equal(settledPracticeMessageIds(messages, null), null);
	});

	it("includes earlier concluded messages and grouped pre-problem debrief, while excluding active problem and later hints", () => {
		const messages: LhMessage[] = [
			...nativePose("call_p1", "Round 1 statement.", { messageId: "msg_p1", timestamp: 1 }),
			newThinkingMessage("call_p1", "My round 1 proof."),
			...concludeStep("call_c1", { messageId: "msg_c1", timestamp: 10 }),
			...sendToUserStep("msg_r1_summary", "call_su1", "Round 1 summary prose.", 12),
			// Grouped debrief right before posing problem 2 (no user turn in between)
			assistantText("msg_r2_debrief", "Quick transition debrief before next problem.", 15),
			...nativePose("call_p2", "Round 2 statement.", {
				messageId: "msg_p2",
				prefixText: "Intro inside problem 2 message.",
				timestamp: 20,
			}),
			newThinkingMessage("call_p2", "First attempt on round 2."),
			...sendToUserStep("msg_hint_1", "call_h1", "Follow-up tutor hint.", 30),
			assistantText("msg_hint_2", "Second scaffold note.", 35),
		];
		const occurrence = activeProblemOccurrenceOf(messages);
		assert.ok(occurrence);
		assert.equal(occurrence.messageId, "msg_p2");

		const settled = settledPracticeMessageIds(messages, occurrence);
		assert.ok(settled instanceof Set);
		assert.deepEqual([...settled].sort(), ["msg_c1", "msg_p1", "msg_r1_summary", "msg_r2_debrief"]);
		assert.equal(settled.has("msg_p2"), false);
		assert.equal(settled.has("msg_hint_1"), false);
		assert.equal(settled.has("msg_hint_2"), false);
	});

	it("fails closed with an empty Set when activeOccurrence.messageId is missing from messages", () => {
		const messages: LhMessage[] = [
			assistantText("msg_earlier", "Earlier settled text."),
			...nativePose("call_p1", "Problem 1.", { messageId: "msg_p1" }),
		];
		const unknown: PluginSubmissionOccurrence = {
			messageId: "msg_nonexistent",
			contentIndex: 0,
			toolCallId: "call_missing",
			toolName: PRACTICE_PROBLEM_TOOL,
		};
		const settled = settledPracticeMessageIds(messages, unknown);
		assert.ok(settled instanceof Set);
		assert.equal(settled.size, 0);
	});

	it("excludes duplicate active messageId and ignores empty/non-assistant IDs", () => {
		const messages: LhMessage[] = [
			assistantText("", "Empty id message.", 1),
			assistantText("msg_ok", "Valid earlier assistant message.", 2),
			assistantText("msg_dup", "Earlier message colliding with active ID.", 3),
			{ id: "msg_user", role: "user", content: "Learner message", timestamp: 4 },
			...nativePose("call_p_dup", "Problem with colliding ID.", { messageId: "msg_dup", timestamp: 5 }),
		];
		const occurrence: PluginSubmissionOccurrence = {
			messageId: "msg_dup",
			contentIndex: 0,
			toolCallId: "call_p_dup",
			toolName: PRACTICE_PROBLEM_TOOL,
		};

		const settled = settledPracticeMessageIds(messages, occurrence);
		assert.ok(settled instanceof Set);
		assert.deepEqual([...settled], ["msg_ok"]);
		assert.equal(settled.has("msg_dup"), false);
		assert.equal(settled.has(""), false);
		assert.equal(settled.has("msg_user"), false);
	});

	it("handles plugin problem occurrences identically to native problems", () => {
		const messages: LhMessage[] = [
			assistantText("msg_before_plugin", "Prior review notes.", 1),
			...pluginPose("call_plug_1", "prob_plug_1", "msg_plug_pose"),
			assistantText("msg_after_plugin", "Hint for coding problem.", 50),
		];
		const occurrence = activeProblemOccurrenceOf(messages);
		assert.ok(occurrence);
		assert.equal(occurrence.messageId, "msg_plug_pose");

		const settled = settledPracticeMessageIds(messages, occurrence);
		assert.ok(settled instanceof Set);
		assert.deepEqual([...settled], ["msg_before_plugin"]);
		assert.equal(settled.has("msg_plug_pose"), false);
		assert.equal(settled.has("msg_after_plugin"), false);
	});
});

describe("Practice transcript per-message inline decoration scoping (mounted Chat E2E)", () => {
	it("decorates settled earlier and grouped debrief prose while shielding active problem, its prose, ProblemCard, PracticeDock, and follow-up hints, then restores after conclude", async () => {
		const terms = ["Bijection", "Isomorphism", "Functor", "Eigenvalue", "Monoid", "Gradient"];

		// Construct realistic multi-round transcript:
		// 1. Earlier settled summary/explanation prose ("Bijection") in a prior turn
		// 2. Concluded problem 1 + same-turn grouped debrief prose ("Isomorphism") + active problem 2 ("Functor" prose + "Monoid" ProblemCard) all grouped into ONE LhViewMessage
		// 3. Learner thinking + follow-up tutor hint prose ("Gradient") while problem 2 is open
		const initialMessages: LhMessage[] = [
			...sendToUserStep("msg_round1_summary", "call_su1", "Key takeaway: a Bijection pairs every element uniquely.", 1),
			newNextMessage(),
			...nativePose("call_p1", "Explain why composition preserves injectivity.", {
				messageId: "msg_p1",
				modelSolution: "Every Bijection has a two-sided inverse.",
				timestamp: 5,
			}),
			newThinkingMessage("call_p1", "If g(f(x)) = g(f(y)) then f(x) = f(y) and x = y."),
			...concludeStep("call_c1", {
				messageId: "msg_c1",
				outcome: "solved",
				verdict: "Clean proof covering Bijection properties.",
				timestamp: 10,
			}),
			// Debrief prose right after conclude, immediately before active problem 2 (grouped into same LhViewMessage by projectView!)
			assistantText("msg_round2_debrief", "Before moving on, recall that an Isomorphism preserves structure.", 15),
			...nativePose("call_p2", "Prove every Monoid has a unique identity element.", {
				messageId: "msg_p2",
				prefixText: "Think about a Functor only after checking the identity axiom.",
				suffixText: "Do not confuse this with an Eigenvalue calculation.",
				modelSolution: "If e and e' are both identities in a Monoid, then e = e * e' = e'.",
				timestamp: 20,
			}),
			newThinkingMessage("call_p2", "Suppose e and f are both identity elements."),
			assistantText("msg_hint", "Good setup — avoid thinking about Gradient here; multiply e and f directly.", 30),
		];

		// Verify projectView genuinely groups msg_round2_debrief and msg_p2 into the SAME assistant LhViewMessage!
		const projected = projectView(initialMessages);
		const groupedAssistant = projected.find((vm) =>
			vm.role === "assistant" &&
			vm.parts.some((p) => p.type === "text" && p.id?.startsWith("msg_round2_debrief-t")) &&
			vm.parts.some((p) => p.type === "text" && p.id?.startsWith("msg_p2-t")),
		);
		assert.ok(groupedAssistant, "Fixture must group pre-problem debrief and active problem prose in one LhViewMessage");

		let serverMessages: LhMessage[] = [...initialMessages];
		let postCount = 0;
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			fixture = await mountPluginChrome(
				{
					activate(ctx) {
						ctx.registerInlineDecorator({
							id: "glossary-terms",
							scopes: ["practice:settled"],
							match(text) {
								const out: Array<{ start: number; end: number; key: string }> = [];
								for (const term of terms) {
									let from = 0;
									while (true) {
										const idx = text.indexOf(term, from);
										if (idx < 0) break;
										out.push({ start: idx, end: idx + term.length, key: term.toLowerCase() });
										from = idx + term.length;
									}
								}
								return out;
							},
						});
					},
				},
				<Chat chatId="practice-scope-e2e" title="Algebra practice" kind="practice" initialMessages={initialMessages} />,
				{
					strictMode: true,
					pathname: "/chat/practice-scope-e2e",
					prepareDom: (dom) => prepareChatDom(dom, "/chat/practice-scope-e2e"),
					fetch: async (input, init) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === "/api/chats/practice-scope-e2e") {
							return Response.json({ id: "practice-scope-e2e", messages: serverMessages, turnInFlight: false });
						}
						if (url === "/api/chats/practice-scope-e2e/side-chats") return Response.json({ threads: [] });
						if (url === "/api/jobs?chatId=practice-scope-e2e") return Response.json({ jobs: [], turnInFlight: false });
						if (url === "/api/chat" && init?.method === "POST") {
							postCount++;
							const body = JSON.parse(String(init.body)) as { input?: { text?: string } };
							serverMessages = [
								...serverMessages,
								newThinkingMessage("call_p2", body.input?.text ?? "e = e * f = f"),
								...concludeStep("call_c2", {
									messageId: "msg_c2",
									outcome: "solved",
									verdict: "Exact Monoid uniqueness proof.",
									timestamp: 40,
								}),
								assistantText("msg_c2_closing", "Nice work — every Monoid identity is unique.", 42),
							];
							return Response.json({ ok: true });
						}
						if (url === "/api/chats/practice-scope-e2e/stream") {
							return new Response('data: {"type":"turn-settled"}\n\n', {
								status: 200,
								headers: { "content-type": "text/event-stream" },
							});
						}
						assert.fail(`Unexpected fixture request: ${url}`);
					},
				},
			);

			// Allow plugin activation + decorator registration revision to flush.
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
			});

			assert.equal(postCount, 0, "Initial mount must not trigger an unintended continuation POST");
			const doc = fixture.document;
			const spansIn = (selector: string) => [...doc.querySelectorAll(`${selector} .lh-plugin-inline-decorator`)];

			// 1. Earlier settled summary prose IS decorated ("practice:settled")
			const summaryEl = doc.querySelector('[data-source-message-id="msg_round1_summary"]');
			assert.ok(summaryEl, "Earlier settled summary passage must be mounted");
			const summarySpans = spansIn('[data-source-message-id="msg_round1_summary"]');
			assert.deepEqual(
				summarySpans.map((s) => s.textContent),
				["Bijection"],
				"Earlier settled prose must remain decorated while a later problem is active",
			);
			assert.equal(summarySpans[0]!.getAttribute("data-decorator-scope"), "practice:settled");

			// 2. Same-turn grouped pre-problem debrief prose IS decorated ("practice:settled")
			const debriefEl = doc.querySelector('[data-source-message-id="msg_round2_debrief"]');
			assert.ok(debriefEl, "Grouped pre-problem debrief passage must be mounted");
			const debriefSpans = spansIn('[data-source-message-id="msg_round2_debrief"]');
			assert.deepEqual(
				debriefSpans.map((s) => s.textContent),
				["Isomorphism"],
				"Pre-problem debrief prose grouped into the same LhViewMessage must remain decorated",
			);
			assert.equal(debriefSpans[0]!.getAttribute("data-decorator-scope"), "practice:settled");

			// 3. Earlier ConcludeCard stays decorated ("practice:settled")
			const concludeSpans = spansIn('[data-testid="conclude-card"]');
			assert.ok(concludeSpans.length >= 1, "Earlier ConcludeCard must keep practice:settled decoration");
			assert.ok(concludeSpans.every((s) => s.getAttribute("data-decorator-scope") === "practice:settled"));

			// 4. Active problem message's own prose is NOT decorated ("practice:prompt")
			const problemProseEl = doc.querySelector('[data-source-message-id="msg_p2"]');
			assert.ok(problemProseEl, "Active problem message prose must be mounted");
			assert.deepEqual(
				spansIn('[data-source-message-id="msg_p2"]').map((s) => s.textContent),
				[],
				"Prose inside the active problem message must fail closed to practice:prompt",
			);

			// 5. Follow-up tutor hint prose is NOT decorated ("practice:prompt")
			const hintEl = doc.querySelector('[data-source-message-id="msg_hint"]');
			assert.ok(hintEl, "Follow-up tutor hint passage must be mounted");
			assert.deepEqual(
				spansIn('[data-source-message-id="msg_hint"]').map((s) => s.textContent),
				[],
				"Tutor hint prose after active problem must stay practice:prompt",
			);

			// 6. ProblemCard and PracticeDock stay undecorated ("practice:prompt")
			assert.equal(spansIn('[data-testid="problem-card"]').length, 0, "ProblemCard must stay practice:prompt");
			assert.equal(spansIn('[data-testid="practice-dock-bar"]').length, 0, "PracticeDock bar must stay practice:prompt");
			assert.equal(spansIn('[data-dock-scroll-area]').length, 0, "PracticeDock statement must stay practice:prompt");

			// 7. Conclude active problem 2 -> previously shielded prose in msg_p2 and msg_hint IS now decorated!
			const inputEl = doc.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]');
			assert.ok(inputEl, "Practice thinking input must be mounted while problem 2 is active");
			await act(async () => {
				inputEl.textContent = "Multiply e and f: e = e * f = f.";
				inputEl.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			await fixture.click(doc.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 30));
			});

			assert.equal(postCount, 1, "Submitting thinking triggers exactly one POST");
			assert.deepEqual(
				spansIn('[data-source-message-id="msg_p2"]').map((s) => s.textContent),
				["Functor", "Eigenvalue"],
				"Active problem message prose (both before and after the problem call) must become decorated once the problem concludes",
			);
			assert.ok(
				spansIn('[data-source-message-id="msg_p2"]').every(
					(s) => s.getAttribute("data-decorator-scope") === "practice:settled",
				),
			);
			assert.deepEqual(
				spansIn('[data-source-message-id="msg_hint"]').map((s) => s.textContent),
				["Gradient"],
				"Follow-up tutor hint prose must become decorated once the problem concludes",
			);
			assert.equal(
				spansIn('[data-source-message-id="msg_hint"]')[0]!.getAttribute("data-decorator-scope"),
				"practice:settled",
			);
			assert.deepEqual(
				spansIn('[data-source-message-id="msg_c2_closing"]').map((s) => s.textContent),
				["Monoid"],
				"Post-conclude closing prose must be decorated with practice:settled",
			);
			// ProblemCard remains practice:prompt even after conclude
			assert.equal(spansIn('[data-testid="problem-card"]').length, 0, "ProblemCard remains practice:prompt");
		} finally {
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});

	it("scopes plugin practice-shaped sessions by shape, skips teaching/practice decorators in free sessions, and blocks openSideChat when read-only", async () => {
		const initialMessages: LhMessage[] = [
			assistantText("msg_before", "Settled note about Bijection.", 1),
			...nativePose("call_p1", "Show that a Monoid identity is unique.", {
				messageId: "msg_pose",
				prefixText: "Hint mentioning Functor.",
				timestamp: 10,
			}),
			assistantText("msg_hint", "Another hint mentioning Gradient.", 20),
		];
		const seenScopes: string[] = [];
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

		const mountSession = async (
			chatId: string,
			props: { kind: `${string}:${string}`; initialShape: "practice" | "free"; initialKindUnavailable?: string },
		) => {
			let openSideChat!: (options?: { sourceMessageId?: string; draft?: string }) => boolean;
			const f = await mountPluginChrome(
				{
					activate(ctx) {
						openSideChat = (options) => ctx.app.openSideChat(options);
						ctx.registerInlineDecorator({
							id: "all-scopes",
							scopes: ["teaching:settled", "practice:settled"],
							match(text, context) {
								seenScopes.push(context.scope);
								const out: Array<{ start: number; end: number; key: string }> = [];
								for (const term of ["Bijection", "Functor", "Gradient"]) {
									const idx = text.indexOf(term);
									if (idx >= 0) out.push({ start: idx, end: idx + term.length, key: term.toLowerCase() });
								}
								return out;
							},
						});
					},
				},
				<Chat chatId={chatId} title="Plugin session" initialMessages={initialMessages} {...props} />,
				{
					pathname: `/chat/${chatId}`,
					prepareDom: (dom) => prepareChatDom(dom, `/chat/${chatId}`),
					fetch: async (input) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === `/api/chats/${chatId}`) {
							return Response.json({
								id: chatId,
								kind: props.kind,
								kindShape: props.initialShape,
								...(props.initialKindUnavailable ? { kindUnavailable: props.initialKindUnavailable } : {}),
								messages: initialMessages,
								turnInFlight: false,
							});
						}
						if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [], answering: {} });
						if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: false });
						if (url === `/api/chats/${chatId}/stream`) {
							return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
						}
						return Response.json({});
					},
				},
			);
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
			return { f, openSideChat };
		};

		try {
			// 1. Plugin practice-shaped session shields active pose/hints under practice:prompt while decorating earlier prose as practice:settled.
			const drill = await mountSession("plugin-drill-1", { kind: "lang:drill", initialShape: "practice" });
			try {
				const spansIn = (selector: string) => [...drill.f.document.querySelectorAll(`${selector} .lh-plugin-inline-decorator`)];
				assert.deepEqual(spansIn('[data-source-message-id="msg_before"]').map((s) => s.textContent), ["Bijection"]);
				assert.equal(spansIn('[data-source-message-id="msg_before"]')[0]!.getAttribute("data-decorator-scope"), "practice:settled");
				assert.deepEqual(spansIn('[data-source-message-id="msg_pose"]'), [], "plugin practice pose prose must stay shielded");
				assert.deepEqual(spansIn('[data-source-message-id="msg_hint"]'), [], "plugin practice hint prose must stay shielded");
				let opened = false;
				await act(async () => { opened = drill.openSideChat({ sourceMessageId: "msg_before", draft: "Why?" }); });
				assert.equal(opened, true, "writable plugin practice session allows openSideChat");
			} finally {
				await drill.f.close();
			}

			// 2. Free session does not falsely pass teaching:settled to teaching/practice decorators, while writable openSideChat works.
			seenScopes.length = 0;
			const free = await mountSession("plugin-free-1", { kind: "lang:free", initialShape: "free" });
			try {
				assert.equal(free.f.document.querySelectorAll(".lh-plugin-inline-decorator").length, 0, "free session must not run teaching/practice decorators");
				assert.deepEqual(seenScopes, [], "free session must not emit teaching:settled decorator matches");
				let opened = false;
				await act(async () => { opened = free.openSideChat({ sourceMessageId: "msg_before", draft: "Clarify?" }); });
				assert.equal(opened, true, "writable free session allows openSideChat");
			} finally {
				await free.f.close();
			}

			// 3. Read-only unavailable plugin session refuses openSideChat cleanly.
			const readOnly = await mountSession("plugin-readonly-1", {
				kind: "lang:drill",
				initialShape: "practice",
				initialKindUnavailable: "The owning plugin is disabled.",
			});
			try {
				let opened = true;
				await act(async () => { opened = readOnly.openSideChat({ sourceMessageId: "msg_before", draft: "Blocked" }); });
				assert.equal(opened, false, "read-only plugin session must refuse openSideChat");
			} finally {
				await readOnly.f.close();
			}
		} finally {
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});
});
