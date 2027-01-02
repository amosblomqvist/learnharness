import React, { act, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { Format } from "typebox/format";
import {
	appendImmutableItem,
	concatImmutableArrays,
	copyImmutableData,
	isOwnedImmutableData,
	ImmutableReadCache,
	replaceImmutableItem,
} from "../src/core/immutable-data.ts";
import { projectView, projectViewIncremental } from "../src/core/view.ts";
import { transcriptViewSource } from "../src/core/transcript-view-source.ts";
import { newAnswerResult, SEND_TO_USER_TOOL, type LhMessage } from "../src/core/native-messages.ts";
import { ANTIGRAVITY_POSE_UNSYNCHRONIZED, ANTIGRAVITY_PROVIDER, antigravityPoseErrorId } from "../src/core/contracts/antigravity.ts";
import { buildAnswer, normalizeOptions, resolveCorrect } from "../src/core/question-core.ts";
import {
	healOverescapedCommands,
	repairMathForDisplay,
	restoreMathEscapes,
	transformMathDelimiters,
} from "../src/core/math-delims.ts";
import { recoverDocumentLayout } from "../src/core/content-reader.ts";
import { SessionModel } from "../components/session-core.ts";
import { Reasoning, ReasoningContent, type ReasoningSegment } from "../components/ai-elements/reasoning.tsx";

const USAGE = {
	input: 100,
	output: 120,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 220,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const makeUser = (id: string, content: string, timestamp = 1): LhMessage =>
	({ id, role: "user", content, timestamp }) as unknown as LhMessage;

const makeAssistant = (id: string, content: unknown[], stopReason = "stop", timestamp = 2, extra: Record<string, unknown> = {}): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "openai",
		model: "gpt-4.1",
		stopReason,
		timestamp,
		usage: USAGE,
		content,
		...extra,
	}) as unknown as LhMessage;

function makeQuizAnswer(question: string) {
	const opts = normalizeOptions([{ label: "A" }, { label: "B" }]);
	const qd = {
		id: "q",
		kind: "quiz" as const,
		mode: "single-select" as const,
		question,
		options: opts,
		correctIndices: resolveCorrect("A", opts).indices,
		explanation: "A is right.",
		createdAt: "2026-12-01T00:00:00.000Z",
	};
	return buildAnswer(qd, { values: ["A"], confidence: 80 });
}

describe("owned immutable array fast-paths", () => {
	it("concat, append, and replace preserve ownership, freeze state, and element identity", () => {
		const left = copyImmutableData([{ id: "1" }, { id: "2" }]);
		const right = copyImmutableData([{ id: "3" }]);
		const combined = concatImmutableArrays(left, right);
		assert.equal(isOwnedImmutableData(combined), true);
		assert.equal(Object.isFrozen(combined), true);
		assert.equal(combined.length, 3);
		assert.equal(combined[0], left[0]);
		assert.equal(combined[1], left[1]);
		assert.equal(combined[2], right[0]);

		const freshItem: { id: string; nested?: { v: number } } = { id: "4", nested: { v: 1 } };
		const appended = appendImmutableItem<{ id: string; nested?: { v: number } }>(combined, freshItem);
		assert.equal(isOwnedImmutableData(appended), true);
		assert.equal(Object.isFrozen(appended), true);
		assert.equal(appended[0], left[0]);
		assert.notEqual(appended[3], freshItem);
		freshItem.nested!.v = 99;
		assert.equal(appended[3]?.nested?.v, 1);

		const replaced = replaceImmutableItem(appended, 1, { id: "2b" });
		assert.equal(isOwnedImmutableData(replaced), true);
		assert.equal(replaced[0], left[0]);
		assert.equal(replaced[1]!.id, "2b");
		assert.equal(replaced[2], right[0]);
		assert.equal(replaced[3], appended[3]);

		const cache = new ImmutableReadCache<number>();
		let runs = 0;
		assert.equal(cache.read(combined, undefined, () => ++runs), 1);
		assert.equal(cache.read(combined, undefined, () => ++runs), 1);
	});

	it("never invokes getters and falls back cleanly on sparse, extra-property, or unowned arrays", () => {
		let getterCalls = 0;
		const withGetter: unknown[] = [];
		Object.defineProperty(withGetter, 0, {
			enumerable: true,
			configurable: true,
			get() {
				getterCalls++;
				return { id: "g" };
			},
		});
		const ownedGetter = copyImmutableData(withGetter);
		assert.equal(getterCalls, 0);
		assert.equal(isOwnedImmutableData(ownedGetter), false);

		const sparse = copyImmutableData([1, , 3] as unknown[]);
		assert.equal(isOwnedImmutableData(sparse), true);
		assert.equal(1 in sparse, false);

		const extraProp = Object.assign([{ id: "a" }], { meta: "keep" });
		const ownedExtra = copyImmutableData(extraProp);
		assert.equal(isOwnedImmutableData(ownedExtra), true);
		assert.equal((ownedExtra as unknown as { meta: string }).meta, "keep");

		const unowned = [{ id: "u" }];
		const concatted = concatImmutableArrays(unowned, copyImmutableData([{ id: "v" }]));
		assert.equal(isOwnedImmutableData(concatted), true);
		assert.equal(Object.isFrozen(unowned), false);
	});
});

describe("incremental projectView parity and identity preservation", () => {
	it("preserves historical view message identities and transcriptViewSource across streaming updates", () => {
		const base = copyImmutableData([
			makeUser("u1", "First question", 1),
			makeAssistant("a1", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Answer 1" }], "stop", 2),
			makeUser("u2", "Second question", 3),
			makeAssistant("a2", [{ type: "text", text: "Answer 2" }], "stop", 4),
		]);
		const tail1 = copyImmutableData([makeAssistant("c_s1", [{ type: "text", text: "Stream part 1" }], "stop", 5)]);
		const tail2 = copyImmutableData([makeAssistant("c_s1", [{ type: "text", text: "Stream part 1+2" }], "stop", 5)]);
		const live = { executions: new Map(), inFlight: true, streamingIds: new Set(["c_s1"]) };

		const msgs1 = concatImmutableArrays(base, tail1);
		const view1 = projectViewIncremental(base, tail1, msgs1, live, false);
		assert.deepEqual(view1, projectView(msgs1, live, false));
		// Cloned final assistant group retains its transcriptViewSource binding.
		assert.equal(transcriptViewSource(view1[3]!)?.message, base[3]);

		const msgs2 = concatImmutableArrays(base, tail2);
		const view2 = projectViewIncremental(base, tail2, msgs2, live, false);
		assert.deepEqual(view2, projectView(msgs2, live, false));
		// Historical messages before the active assistant group keep exact identity.
		assert.equal(view2[0], view1[0]);
		assert.equal(view2[1], view1[1]);
		assert.equal(view2[2], view1[2]);
		// Base-only projection was never mutated by appending tail into group 3.
		const baseOnly = projectViewIncremental(base, copyImmutableData([]), base, undefined, false);
		assert.deepEqual(baseOnly, projectView(base, undefined, false));
		assert.equal(baseOnly[3]!.parts.length, 2);
	});

	it("falls back to exact full recompute on SEND_TO_USER_TOOL errors, nativePoseBlocked, and practice attempts", () => {
		// SEND_TO_USER_TOOL error in tail invalidates base send_to_user call
		const sendBase = copyImmutableData([
			makeUser("u1", "Hi", 1),
			makeAssistant("a1", [{ type: "toolCall", id: "stu_1", name: SEND_TO_USER_TOOL, arguments: { message: "Hello" } }], "toolUse", 2),
		]);
		const sendTail = copyImmutableData([
			{
				id: "tr_stu",
				role: "toolResult",
				toolName: SEND_TO_USER_TOOL,
				toolCallId: "stu_1",
				content: [{ type: "text", text: "Validation failed" }],
				details: null,
				isError: true,
				timestamp: 3,
			} as unknown as LhMessage,
		]);
		const sendMsgs = concatImmutableArrays(sendBase, sendTail);
		assert.deepEqual(projectViewIncremental(sendBase, sendTail, sendMsgs, undefined, false), projectView(sendMsgs, undefined, false));

		// Antigravity nativePoseBlocked error snapshot in tail affects base pluginQuestion
		const qSnapshot = {
			protocolVersion: 1,
			questionId: "q_agy",
			occurrence: { messageId: "a_agy", contentIndex: 0, toolCallId: "call_agy", toolName: "custom_q" },
			pluginId: "plug",
			typeId: "t",
			label: "Q",
			variant: "probe",
			contractVersion: 1,
			input: { question: "Q?", payload: {} },
			questionSchema: { type: "object" },
			answerSchema: { type: "string" },
			showThinking: false,
			requiresAnswerRefinement: false,
		};
		const agyBase = copyImmutableData([
			makeUser("u_agy", "Go", 1),
			makeAssistant(
				"a_agy",
				[{ type: "toolCall", id: "call_agy", name: "custom_q", arguments: {} }],
				"toolUse",
				2,
				{ provider: ANTIGRAVITY_PROVIDER, lhQuestions: { "0": qSnapshot } },
			),
		]);
		const agyTail = copyImmutableData([
			makeAssistant(
				antigravityPoseErrorId("a_agy"),
				[],
				"error",
				3,
				{ provider: ANTIGRAVITY_PROVIDER, errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED },
			),
		]);
		const agyMsgs = concatImmutableArrays(agyBase, agyTail);
		assert.deepEqual(projectViewIncremental(agyBase, agyTail, agyMsgs, undefined, false), projectView(agyMsgs, undefined, false));

		// Practice pose attempts in tail
		const attemptTail = copyImmutableData([
			makeAssistant("a_att", [{ type: "toolCall", id: "p1", name: "sel_pose", arguments: {} }], "toolUse", 4, { lhPracticePoseAttempts: [0] }),
		]);
		const attMsgs = concatImmutableArrays(sendBase, attemptTail);
		assert.deepEqual(projectViewIncremental(sendBase, attemptTail, attMsgs, undefined, false), projectView(attMsgs, undefined, false));
	});

	it("invalidates cached base projection when TypeBox format registry changes", () => {
		const qSnapshot = {
			protocolVersion: 1,
			questionId: "q_fmt",
			occurrence: { messageId: "a_fmt", contentIndex: 0, toolCallId: "call_fmt", toolName: "custom_q" },
			pluginId: "plug",
			typeId: "t",
			label: "Q",
			variant: "probe",
			contractVersion: 1,
			input: { question: "Q?", payload: "a@b.com" },
			questionSchema: { type: "string", format: "email" },
			answerSchema: { type: "string" },
			showThinking: false,
			requiresAnswerRefinement: false,
		};
		const base = copyImmutableData([
			makeAssistant("a_fmt", [{ type: "toolCall", id: "call_fmt", name: "custom_q", arguments: {} }], "toolUse", 1, { lhQuestions: { "0": qSnapshot } }),
			{
				id: "ans_fmt",
				role: "toolResult",
				toolCallId: "call_fmt",
				toolName: "custom_q",
				lhQuestionOccurrence: qSnapshot.occurrence,
				content: [],
				isError: false,
				timestamp: 2,
				details: { kind: "plugin-question", questionId: "q_fmt", pluginId: "plug", typeId: "t", contractVersion: 1, answer: "ok", answeredAt: "2026-12-01T00:00:00.000Z" },
			} as unknown as LhMessage,
		]);
		const empty = copyImmutableData([] as LhMessage[]);
		const before = projectViewIncremental(base, empty, base, undefined, false);
		assert.deepEqual(before, projectView(base, undefined, false));

		const original = Format.Get("email")!;
		try {
			Format.Set("email", () => true);
			const during = projectViewIncremental(base, empty, base, undefined, false);
			assert.deepEqual(during, projectView(base, undefined, false));
		} finally {
			Format.Set("email", original);
		}
	});

	it("SessionModel streams with preserved base identities and matches full projectView on answer turn_end", () => {
		const initial = [
			makeUser("u0", "Explain", 1),
			makeAssistant("a0", [{ type: "toolCall", id: "q0", name: "quiz", arguments: { question: "Q?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "E" } }], "toolUse", 2),
		];
		const model = new SessionModel({ chatId: "s_inc", initialMessages: initial });
		const s0 = model.getState();
		assert.equal(isOwnedImmutableData(s0.nativeMessages), true);
		model.applyWireEvent({
			type: "turn_end",
			toolResults: [{ ...newAnswerResult("q0", "quiz", makeQuizAnswer("Q?")), id: "r0", timestamp: 3 }],
		});
		const s1 = model.getState();
		assert.deepEqual(s1.messages, projectView(s1.nativeMessages, undefined, false));
	});
});

describe("lossless math fast-paths before fromMarkdown", () => {
	it("returns identical string reference on plain prose, native math, and code without triggers", () => {
		const samples = [
			"Plain text with zero math delimiters.",
			"Inline native math $x^2 + y^2 = r^2$ and prose.",
			"Display math:\n\n$$\n\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}\n$$\n\nNotice the closed form.",
			"Code block:\n\n```ts\nconst f = (x: number) => x * 2;\n```\n\nDone.",
			"Unclosed legacy \\(x + 1 without closer",
			"Unclosed block \\[x + 1 without closer",
		];
		for (const sample of samples) {
			assert.equal(transformMathDelimiters(sample), sample);
			assert.equal(recoverDocumentLayout(sample), sample);
			assert.equal(restoreMathEscapes(sample), sample);
			assert.equal(healOverescapedCommands(sample), sample);
			assert.equal(repairMathForDisplay(sample), sample);
		}
	});

	it("preserves exact transformations when triggers, escapes, or code barriers are present", () => {
		assert.equal(transformMathDelimiters("Value \\(a+b\\) and $\\$5$"), "Value $$a+b$$ and $\\text{\\textdollar}5$");
		assert.equal(transformMathDelimiters("`\\(literal\\)`\n\n~~~\n\\[literal\\]\n~~~"), "`\\(literal\\)`\n\n~~~\n\\[literal\\]\n~~~");
		assert.equal(transformMathDelimiters("    \\(indented code\\)"), "    \\(indented code\\)");
		assert.equal(repairMathForDisplay("Line 1\\n\\nLine 2 $\\\\alpha$"), "Line 1\n\nLine 2 $\\alpha$");
		assert.equal(repairMathForDisplay("$\text{ok}$ and $\nu$"), "$\\text{ok}$ and $\\nu$");
		assert.equal(repairMathForDisplay("$$\n\\nabla f\n$$"), "$$\n\\nabla f\n$$");
	});
});

describe("ReasoningContent memoization across fresh segment arrays", () => {
	it("skips re-rendering completed reasoning content when given structurally identical segment arrays", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const prevGlobals = Object.getOwnPropertyDescriptors(globalThis);
		const patched = {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			Node: dom.window.Node,
			Text: dom.window.Text,
			getComputedStyle: () => ({ display: "block", animationName: "none" }),
			requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
			cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
		};
		Object.assign(globalThis, patched);
		const host = dom.document.createElement("div") as unknown as HTMLElement;
		dom.document.body.append(host);
		const root = createRoot(host);
		try {
			let contentCommits = 0;
			let renders = 0;
			let bump!: () => void;
			let updateText!: (next: string) => void;
			function Harness() {
				renders++;
				const [, setTick] = useState(0);
				const [text, setText] = useState("Initial reasoning $x^2$");
				const textRef = useRef(text);
				textRef.current = text;
				bump = () => setTick((n) => n + 1);
				updateText = setText;
				const segments: ReasoningSegment[] = [{ key: "r0", text, streaming: false }];
				return (
					<Reasoning open isStreaming={false}>
						<React.Profiler id="rc" onRender={() => { contentCommits++; }}>
							<ReasoningContent>{segments}</ReasoningContent>
						</React.Profiler>
					</Reasoning>
				);
			}
			await act(async () => {
				root.render(<Harness />);
			});
			assert.equal(renders, 1);
			const commitsAfterMount = contentCommits;
			const firstDom = host.innerHTML;
			assert.ok(firstDom.includes("Initial reasoning"));
			await act(async () => {
				bump();
			});
			assert.equal(renders, 2);
			assert.equal(host.innerHTML, firstDom);
			await act(async () => {
				updateText("Updated reasoning with more text $y^2$");
			});
			assert.equal(renders, 3);
			assert.ok(contentCommits > commitsAfterMount, `expected commit increase: ${contentCommits} vs ${commitsAfterMount}`);
			assert.match(host.textContent ?? "", /Updated reasoning/);
		} finally {
			await act(async () => {
				root.unmount();
			});
			host.remove();
			for (const key of Object.keys(patched)) {
				if (prevGlobals[key]) Object.defineProperty(globalThis, key, prevGlobals[key]);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});

	it("re-renders when distinct prop keys swap undefined values", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const prevGlobals = Object.getOwnPropertyDescriptors(globalThis);
		const patched = {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			Node: dom.window.Node,
			Text: dom.window.Text,
			getComputedStyle: () => ({ display: "block", animationName: "none" }),
			requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
			cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
		};
		Object.assign(globalThis, patched);
		const host = dom.document.createElement("div") as unknown as HTMLElement;
		dom.document.body.append(host);
		const root = createRoot(host);
		try {
			let swap!: () => void;
			let commits = 0;
			function Harness() {
				const [flipped, setFlipped] = useState(false);
				swap = () => setFlipped(true);
				const extraProps = flipped
					? { "data-b": "present" as string | undefined }
					: { "data-a": undefined as string | undefined };
				return (
					<Reasoning open isStreaming={false}>
						<React.Profiler id="rc-keys" onRender={() => { commits++; }}>
							<ReasoningContent {...extraProps}>Stable reasoning</ReasoningContent>
						</React.Profiler>
					</Reasoning>
				);
			}
			await act(async () => {
				root.render(<Harness />);
			});
			const commitsAfterMount = commits;
			await act(async () => {
				swap();
			});
			assert.ok(commits > commitsAfterMount, `expected commit when swapping prop keys: ${commits} vs ${commitsAfterMount}`);
			assert.equal(host.querySelector("[data-b='present']") !== null, true);
		} finally {
			await act(async () => {
				root.unmount();
			});
			host.remove();
			for (const key of Object.keys(patched)) {
				if (prevGlobals[key]) Object.defineProperty(globalThis, key, prevGlobals[key]);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});

describe("prototype tampering and non-integer replace invariants", () => {
	it("stays owned, frozen, and accessor-free when Array.prototype['0'] is tampered", () => {
		const leftSeed = copyImmutableData([10, 20]);
		const rightSeed = copyImmutableData([30]);
		const cases: { name: string; define: (onSetter: () => void) => void }[] = [
			{
				name: "getter-only",
				define: () => Object.defineProperty(Array.prototype, "0", { configurable: true, get() { return 999; } }),
			},
			{
				name: "setter",
				define: (onSetter) => Object.defineProperty(Array.prototype, "0", { configurable: true, get() { return 999; }, set() { onSetter(); } }),
			},
			{
				name: "non-writable-data",
				define: () => Object.defineProperty(Array.prototype, "0", { configurable: true, writable: false, value: 999 }),
			},
		];
		for (const c of cases) {
			let setterCalls = 0;
			const input = [1, 2, 3];
			try {
				c.define(() => { setterCalls++; });
				const copied = copyImmutableData(input);
				assert.notEqual(copied, input, `${c.name}: copyImmutableData must return owned copy`);
				assert.equal(isOwnedImmutableData(copied), true, `${c.name}: copyImmutableData ownership`);
				assert.equal(Object.isFrozen(copied), true, `${c.name}: copyImmutableData freeze`);
				assert.equal(Object.prototype.hasOwnProperty.call(copied, "0"), true, `${c.name}: copyImmutableData own 0`);
				assert.equal(copied[0], 1, `${c.name}: copyImmutableData value 0`);

				const combined = concatImmutableArrays(leftSeed, rightSeed);
				assert.equal(isOwnedImmutableData(combined), true, `${c.name}: concat ownership`);
				assert.equal(Object.isFrozen(combined), true, `${c.name}: concat freeze`);
				assert.equal(Object.prototype.hasOwnProperty.call(combined, "0"), true, `${c.name}: concat own 0`);
				assert.deepEqual([...combined], [10, 20, 30], `${c.name}: concat elements`);

				const appended = appendImmutableItem(leftSeed, 40);
				assert.equal(isOwnedImmutableData(appended), true, `${c.name}: append ownership`);
				assert.equal(Object.isFrozen(appended), true, `${c.name}: append freeze`);
				assert.equal(Object.prototype.hasOwnProperty.call(appended, "0"), true, `${c.name}: append own 0`);
				assert.deepEqual([...appended], [10, 20, 40], `${c.name}: append elements`);

				const replaced = replaceImmutableItem(leftSeed, 0, 99);
				assert.equal(isOwnedImmutableData(replaced), true, `${c.name}: replace ownership`);
				assert.equal(Object.isFrozen(replaced), true, `${c.name}: replace freeze`);
				assert.equal(Object.prototype.hasOwnProperty.call(replaced, "0"), true, `${c.name}: replace own 0`);
				assert.deepEqual([...replaced], [99, 20], `${c.name}: replace elements`);

				assert.equal(setterCalls, 0, `${c.name}: setter must never be invoked`);
			} finally {
				delete (Array.prototype as unknown as Record<string, unknown>)[0];
			}
		}
	});

	it("matches Array.prototype.with for non-integer indices without adding extra own properties", () => {
		const arr = copyImmutableData([10, 20, 30]);
		const frac = replaceImmutableItem(arr, 1.5, 99);
		assert.deepEqual([...frac], arr.with(1.5, 99));
		assert.equal(isOwnedImmutableData(frac), true);
		assert.equal(Object.prototype.hasOwnProperty.call(frac, "1.5"), false);

		const nan = replaceImmutableItem(arr, Number.NaN, 99);
		assert.deepEqual([...nan], arr.with(Number.NaN, 99));
		assert.equal(isOwnedImmutableData(nan), true);
		assert.equal(Object.prototype.hasOwnProperty.call(nan, "NaN"), false);
	});
});
