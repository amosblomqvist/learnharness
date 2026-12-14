import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { PluginQuestionAnswered } from "../components/plugin-question-slots.tsx";
import { PluginProblemSubmittedContent } from "../components/plugin-problem-submitted.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { ConcludeCard } from "../components/practice-cards.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { readPluginQuestionAnswer, type PluginBadgeProps, type PluginFrontendContext, type PluginInfo,
	type PluginQuestionRenderer, type PluginQuestionSnapshot, type PluginProblemRenderer, type PluginProblemSnapshot } from "../src/core/index.ts";

const plugin = "fixture", typeId = "code", contractVersion = 1;
const question: PluginQuestionSnapshot = {
	protocolVersion: 2, requiresGrading: true, pluginId: plugin, typeId, contractVersion, label: "Coding question", variant: "probe", questionId: "q",
	occurrence: { messageId: "pose", contentIndex: 0, toolCallId: "tool", toolName: "quiz_code" },
	input: { question: "Public question", payload: {} }, questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false,
};
const problem: PluginProblemSnapshot = {
	protocolVersion: 1, requiresProcessing: true, pluginId: plugin, typeId, contractVersion, label: "Coding problem", problemId: "p",
	input: { statement: "Public problem", payload: {}, mode: "composition", modelSolution: "Hidden solution" },
	problemSchema: { type: "object" }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false,
};
const savedOutcome = { result: { checks: [true, null] } };
const time = "2026-12-12T12:00:00.000Z";
const answerRecord = { kind: "plugin-question", pluginId: plugin, typeId, contractVersion, questionId: "q", answeredAt: time, answer: "Saved answer", grading: savedOutcome };
const submissionRecord = { kind: "plugin-problem-submission", pluginId: plugin, typeId, contractVersion, problemId: "p", submittedAt: time, submission: "Saved submission", thinking: "Saved working", processing: savedOutcome };
const cards = ['[data-testid="plugin-question-answered"]', '[data-testid="plugin-problem-submitted"]'] as const;
const badgeSelector = '[data-slot="status-badge"]';
const each = <T,>(document: Document, read: (card: Element) => T) => cards.map(selector => read(document.querySelector(selector)!));
type BadgeFormatter = (outcome: Readonly<typeof savedOutcome> | { error: string }) => PluginBadgeProps | undefined;

async function withFixture(run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
	const f = await fixture();
	try { await run(f); } finally { await f.close(); }
}
async function fixture() {
	const dom = parseHTML('<html><body><div id="root"></div></body></html>');
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true, CSS: { supports: (_property: string, value: string) => !value.includes("impossible-color") } })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const info: PluginInfo = { id: plugin, origin: "community", enabled: true, status: "active", revision: "1", manifest: { apiVersion: 1, id: plugin, name: plugin, version: "1.0.0", minAppVersion: "0.3.7", main: "index.js" } };
	let context!: PluginFrontendContext;
	const unreg: (() => void)[] = [];
	const manager = new PluginFrontendManager({ fetch: async () => Response.json({}), pathname: () => "/", navigate() {}, async importModule() { return { activate(ctx) { context = ctx; } }; } });
	manager.reconcile([info]); for (let i = 0; i < 10; i++) await Promise.resolve();
	const calls: string[] = [], seen: unknown[] = [];
	const clear = () => { for (const off of unreg.splice(0)) off(); };
	const set = (formatter?: BadgeFormatter, rich?: (where: string, body: HTMLElement, header?: HTMLElement) => void | (() => void) | Promise<() => void>, badgeOnly = false,
		configure?: (question: PluginQuestionRenderer, practice: PluginProblemRenderer) => void) => {
		clear();
		const mount = (where: string, body: HTMLElement, outcome: unknown, header?: HTMLElement, footer?: HTMLElement) => {
			calls.push(`mount:${where}`); seen.push(outcome);
			body.textContent = "Plugin rich body";
			if (footer) footer.textContent = "Plugin rich footer";
			// Unchanged catalog-style legacy renderer owns its header/body fallback.
			if (!formatter || header) {
				const badge = body.ownerDocument.createElement("b"); badge.textContent = "Legacy badge"; (header ?? body).append(badge);
			}
			return rich?.(where, body, header);
		};
		const format = (where: string, outcome: Parameters<NonNullable<PluginQuestionRenderer["formatGradingBadge"]>>[0]) => {
			calls.push(`format:${where}`); seen.push(outcome);
			return formatter?.(outcome as Parameters<BadgeFormatter>[0]);
		};
		const q: PluginQuestionRenderer = { id: typeId, supportedContractVersions: [1], mountAnswerEditor() { throw Error("No editor in history"); },
			...(formatter ? { formatGradingBadge(outcome) { assert.equal(this, q); return format("question", outcome); } } : {}),
			...(!badgeOnly ? { mountAnswered(body, props) { return mount("question", body, props.grading, props.headerContainer, props.footerContainer); } } : {}),
		};
		const p: PluginProblemRenderer = { id: typeId, supportedContractVersions: [1], mountSubmissionEditor() { throw Error("No editor in history"); },
			...(formatter ? { formatProcessingBadge(outcome) { assert.equal(this, p); return format("practice", outcome); } } : {}),
			...(!badgeOnly ? { mountSubmitted(body, props) { return mount("practice", body, props.processing, props.headerContainer, props.footerContainer); } } : {}),
		};
		configure?.(q, p);
		unreg.push(context.registerQuestionRenderer(q));
		unreg.push(context.registerProblemRenderer(p));
		return { q, p };
	};
	const draw = async ({ q = question, p = problem, answer = answerRecord, submission = submissionRecord, native = false }: { q?: PluginQuestionSnapshot; p?: PluginProblemSnapshot; answer?: unknown; submission?: unknown; native?: boolean } = {}) => {
		const current = manager.getSnapshot();
		const readable = readPluginQuestionAnswer(answer, q);
		await act(async () => root.render(<>
			{readable ? <PluginQuestionAnswered snapshot={q} answer={readable} chatId="chat" registration={current.questionRenderers?.[0]} /> : <p>Unreadable saved answer</p>}
			<PluginProblemSubmittedContent snapshot={p} data={submission} chatId="chat" registration={current.problemRenderers?.[0]} />
			{native && <InteractionLayersProvider><AnsweredCard answer={{ kind: "quiz", questionText: "Native question", correct: true, answers: [], dontKnow: false, answeredAt: time }} />
				<ConcludeCard part={{ type: "tool-conclude", toolCallId: "native", state: "output-available", input: { outcome: "solved" } }} /></InteractionLayersProvider>}
		</>));
	};
	return { document: dom.document, set, clear, draw, calls, seen, manager, async close() {
		try { await act(async () => root.unmount()); } finally {
			manager.dispose();
			for (const [key, desc] of previous) if (desc) Object.defineProperty(globalThis, key, desc); else delete (globalThis as Record<string, unknown>)[key];
		}
	} };
}

test("answer and practice format the same detached frozen outcome before mounting, with one native-style badge and full rich slots", () => withFixture(async ({ set, draw, document, calls, seen, manager }) => {
	const descriptor = { text: "Boundary conditions covered", color: "var(--lh-success)" };
	const { q, p } = set(outcome => {
		assert.deepEqual(outcome, savedOutcome);
		assert.notEqual(outcome, savedOutcome); assert.ok(Object.isFrozen(outcome));
		assert.ok("result" in outcome && Object.isFrozen(outcome.result) && Object.isFrozen(outcome.result.checks));
		return descriptor;
	}, (_where, _body, header) => { assert.ok(header === undefined, "Only headerContainer is omitted for valid descriptors"); });
	// The registered function is allowlisted and bound, not read from the mutable input again.
	q.formatGradingBadge = p.formatProcessingBadge = () => { throw Error("mutated after registration"); };
	await draw({ native: true });
	assert.deepEqual(calls, ["format:question", "mount:question", "format:practice", "mount:practice"]);
	assert.equal(manager.getSnapshot().plugins[0]?.error, undefined);
	assert.equal(seen[0], seen[1]); assert.equal(seen[2], seen[3]); assert.notEqual(seen[0], seen[2]);
	assert.equal(Object.isFrozen(savedOutcome), false); assert.deepEqual(savedOutcome, { result: { checks: [true, null] } });
	for (const card of each(document, card => card)) {
		const badge = card.querySelector(badgeSelector)!;
		assert.equal(card.querySelectorAll(badgeSelector).length, 1);
		assert.ok(card.firstElementChild?.contains(badge), "The status badge follows the host card label in the heading");
		assert.match(card.textContent ?? "", /Plugin rich body.*Plugin rich footer/);
		assert.doesNotMatch(card.textContent ?? "", /Legacy badge/);
		assert.equal(badge.textContent, descriptor.text); assert.equal(badge.getAttribute("style")?.includes("var(--lh-success)"), true);
		for (const [nativeCard, label] of [["answered-card", "correct"], ["conclude-card", "Solved"]]) {
			const nativeBadge = document.querySelector(`[data-testid="${nativeCard}"] ${badgeSelector}`)!;
			assert.equal(nativeBadge.textContent, label); assert.equal(badge.className, nativeBadge.className); assert.equal(badge.getAttribute("style"), nativeBadge.getAttribute("style"));
		}
	}
}));

for (const [name, formatter, error] of [
	["legacy absent", undefined, undefined], ["explicit opt out", () => undefined, undefined],
	["throwing", () => { throw Error("could not format"); }, "could not format"],
	["throwing printable string", () => { throw "a useful explanation"; }, "a useful explanation"],
	["throwing empty Error", () => { throw Error(); }, "Badge formatter failed"],
	["throwing whitespace Error", () => { throw Error("  \t"); }, "Badge formatter failed"],
	["throwing null-prototype object", () => { throw Object.create(null); }, "Badge formatter failed"],
	["throwing Error with hostile message getter", () => { throw Object.defineProperty(Error(), "message", { get() { throw Error("not the saved throw"); } }); }, "Badge formatter failed"],
	["invalid text", () => ({ text: 4 }), "Badge text"], ["invalid color", () => ({ text: "bad", color: "impossible-color" }), "Badge color"],
	["asynchronous", async () => { throw Error("not an unhandled rejection"); }, "synchronously"],
] as const) test(`${name} formatter keeps the legacy header and rich content for question and practice`, () => withFixture(async ({ set, draw, document, manager, calls }) => {
	set(formatter as BadgeFormatter | undefined); await draw();
	assert.deepEqual(each(document, card => card.querySelectorAll(badgeSelector).length), [0, 0]);
	assert.deepEqual(each(document, card => card.firstElementChild?.querySelector("b")?.textContent), ["Legacy badge", "Legacy badge"]);
	assert.ok(each(document, card => /Plugin rich body.*Plugin rich footer/.test(card.textContent ?? "")).every(Boolean));
	if (error) assert.match(manager.getSnapshot().plugins[0]?.error ?? "", new RegExp(error));
	else assert.equal(manager.getSnapshot().plugins[0]?.error, undefined);
	assert.deepEqual(calls, formatter ? ["format:question", "mount:question", "format:practice", "mount:practice"] : ["mount:question", "mount:practice"]);
}));

test("no formatter access to ungraded history, mismatched renderer owner/version or unreadable results", () => withFixture(async ({ set, draw, document, calls }) => {
	set(() => ({ text: "not allowed" }));
	const { requiresGrading: _requiresGrading, ...ungraded } = question;
	await draw({ q: { ...ungraded, protocolVersion: 1 }, p: { ...problem, requiresProcessing: false } });
	assert.deepEqual(calls, ["mount:question", "mount:practice"]);
	await draw({ q: { ...question, pluginId: "different" }, answer: { ...answerRecord, pluginId: "different" },
		p: { ...problem, contractVersion: 2 }, submission: { ...submissionRecord, contractVersion: 2 } });
	assert.deepEqual(calls, ["mount:question", "mount:practice"]);
	assert.deepEqual(each(document, card => card.querySelectorAll(badgeSelector).length), [0, 0]);
	await draw({ answer: { ...answerRecord, grading: { error: 5 } }, submission: { ...submissionRecord, processing: { error: 5 } } });
	assert.equal(document.querySelector(badgeSelector), null);
	assert.match(document.body.textContent ?? "", /Unreadable saved answer/);
	assert.match(document.body.textContent ?? "", /Problem unavailable/);
	assert.deepEqual(calls, ["mount:question", "mount:practice"]);
}));

for (const kind of ["question", "practice"] as const) for (const phase of ["lookup", "bind"] as const) {
	test(`throwing optional ${kind} formatter ${phase} preserves valid legacy mounts`, () => withFixture(async ({ set, draw, document, manager, calls }) => {
		const detail = `${kind} badge ${phase} failed`;
		const fail = () => { throw Error(detail); };
		set(undefined, undefined, false, (q, p) => {
			const [renderer, key] = kind === "question" ? [q, "formatGradingBadge"] : [p, "formatProcessingBadge"];
			Object.defineProperty(renderer, key, phase === "lookup" ? { get: fail } : { value: new Proxy(() => ({ text: "Not safe to bind" }), {
				get(target, prop, receiver) { if (prop === "length") fail(); return Reflect.get(target, prop, receiver); },
			}) });
		});
		await draw();
		assert.equal(typeof manager.getSnapshot().questionRenderers?.[0]?.renderer.mountAnswerEditor, "function");
		assert.equal(typeof manager.getSnapshot().problemRenderers?.[0]?.renderer.mountSubmissionEditor, "function");
		assert.match(manager.getSnapshot().plugins[0]?.error ?? "", new RegExp(detail));
		assert.deepEqual(calls, ["mount:question", "mount:practice"]);
		assert.deepEqual(each(document, card => card.firstElementChild?.querySelector("b")?.textContent), ["Legacy badge", "Legacy badge"]);
		assert.ok(each(document, card => /Plugin rich body.*Plugin rich footer/.test(card.textContent ?? "")).every(Boolean));
	}));
}

test("badge-only registrations keep the default saved body and need no plugin mount", () => withFixture(async ({ set, clear, draw, document, calls }) => {
	set(() => ({ text: "Observations available" }), undefined, true);
	await draw();
	assert.deepEqual(calls, ["format:question", "format:practice"]);
	assert.deepEqual(each(document, card => card.querySelector(badgeSelector)?.textContent), ["Observations available", "Observations available"]);
	assert.match(document.querySelector(cards[0])?.textContent ?? "", /Saved answer/);
	assert.match(document.querySelector(cards[1])?.textContent ?? "", /Saved submission/);
	assert.doesNotMatch(document.body.textContent ?? "", /Plugin rich|Legacy badge/);
	clear(); await draw();
	assert.equal(document.querySelector(badgeSelector), null);
}));

test("formatter self-unregistration cannot publish a badge or invoke an obsolete rich mount", () => withFixture(async ({ set, clear, draw, document, calls }) => {
	set(() => { clear(); return { text: "Stale badge" }; });
	await draw();
	assert.deepEqual(calls, ["format:question"]);
	assert.equal(document.querySelector(badgeSelector), null);
	assert.match(document.body.textContent ?? "", /Saved answer.*Saved submission/);
}));

test("error conversion cannot publish a formatter failure to a retired renderer generation", () => withFixture(async ({ set, clear, draw, document, manager }) => {
	set(() => { throw { toString() { clear(); return "obsolete formatter error"; } }; });
	await draw();
	assert.equal(manager.getSnapshot().plugins[0]?.error, undefined);
	assert.equal(document.querySelector(badgeSelector), null);
	assert.match(document.body.textContent ?? "", /Saved answer.*Saved submission/);
}));

test("a failed rich mount revokes its generation's badge and uses the readable saved fallback", () => withFixture(async ({ set, draw, document }) => {
	const reject: (() => void)[] = [];
	set(() => ({ text: "Transient badge" }), () => new Promise<() => void>((_, fail) => reject.push(() => fail(Error("fixture mount failed")))));
	await draw(); assert.deepEqual(each(document, card => card.querySelector(badgeSelector)?.textContent), ["Transient badge", "Transient badge"]);
	await act(async () => { for (const fail of reject) fail(); });
	assert.equal(document.querySelector(badgeSelector), null);
	assert.match(document.body.textContent ?? "", /Saved answer.*Saved submission/);
}));

test("registration replacement removes the old badge; late cleanup cannot erase a successor's legacy slots", () => withFixture(async ({ set, draw, document }) => {
	let cleaned = 0;
	const finishers: (() => void)[] = [];
	set(() => ({ text: "Old badge" }), (_where, oldBody) => new Promise<() => void>(resolve => finishers.push(() => resolve(() => { oldBody.remove(); cleaned++; }))));
	await draw(); assert.deepEqual(each(document, card => card.querySelector(badgeSelector)?.textContent), ["Old badge", "Old badge"]);
	set(() => undefined); await draw();
	await act(async () => { for (const finish of finishers) finish(); });
	assert.equal(cleaned, 2);
	assert.deepEqual(each(document, card => card.querySelectorAll(badgeSelector).length), [0, 0]);
	assert.deepEqual(each(document, card => card.firstElementChild?.querySelector("b")?.textContent), ["Legacy badge", "Legacy badge"]);
	assert.ok(each(document, card => /Plugin rich body.*Plugin rich footer/.test(card.textContent ?? "")).every(Boolean));
}));
