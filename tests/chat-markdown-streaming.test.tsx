import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import type { LhMessage, PluginFrontendModule, PluginTranscriptEntryActionRegistration } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

async function withStreamingTranscript(messages: LhMessage[], check: (document: Document, emit: (event: object | "[DONE]") => Promise<void>) => Promise<void>,
	frontend: PluginFrontendModule = { activate() {} }, state: { compacting?: boolean; inFlight?: boolean; readRecord?: () => LhMessage[] } = {}) {
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const emit = async (event: object | "[DONE]") => {
		await act(async () => { writer.enqueue(new TextEncoder().encode(`data: ${event === "[DONE]" ? event : JSON.stringify(event)}\n\n`)); });
	};
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome(frontend, <Chat chatId="one" title="Markdown fixture" initialMessages={messages}
			initiallyInFlight={state.inFlight ?? true} initiallyCompacting={state.compacting} />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages: state.readRecord?.() ?? messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: state.inFlight ?? true });
				if (url === "/api/chats/one/stream") return new Response(stream);
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		await check(fixture.document, emit);
	} finally {
		await fixture?.close();
		// The fixture unmount detaches the consume; unblock the synthetic reader.
		try { writer.close(); } catch { /* already cancelled by the reader */ }
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

test("the real transcript repairs only the arriving Markdown part, and finishes it before the turn settles", async () => {
	const previous: LhMessage = { ...fauxAssistantMessage("before **literal"), id: "previous" };
	await withStreamingTranscript([previous], async (document, emit) => {
		const frame = (type: string, message: LhMessage) => emit({ type, message });
		const source = () => sourceElements(document, "active");
		const partial = { ...fauxAssistantMessage("a **bold"), id: "active" };
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");
		await frame("message_start", partial);
		assert.equal(source()[0]?.querySelector("strong")?.textContent, "bold");
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");

		// Provider-native reasoning may follow prose, but the transcript puts it above prose.
		const thinking = { ...partial, content: [...partial.content, { type: "thinking" as const, thinking: "One more thought" }] };
		await frame("message_update", thinking);
		assert.equal(readSourceText(source()).text, "a **bold", "the preceding prose is already complete");
		assert.match(document.body.textContent ?? "", /Thinking\.\.\./);

		const output = { ...thinking, stopReason: "toolUse" as const, content: [...thinking.content, fauxToolCall("send_to_user", { message: "next **emphasis" }, { id: "send" })] };
		await frame("message_update", output);
		assert.equal(source()[0]?.querySelector("strong"), null);
		assert.equal(source()[1]?.querySelector("strong")?.textContent, "emphasis");
		await frame("message_end", output);
		// No [DONE] or canonical GET yet: this is the same native-source wrapper.
		assert.equal(source()[1]?.querySelector("strong"), null);
		assert.equal(readSourceText(source()).text, "a **bold\nnext **emphasis");
	});
});

const toolStep = (toolName: string) => ({
	...fauxAssistantMessage([fauxToolCall(toolName, {}, { id: `call-${toolName}` })], { stopReason: "toolUse" }), id: `step-${toolName}`,
});
const settledTool: LhMessage[] = [toolStep("ls"), {
	id: "result-ls", role: "toolResult", toolName: "ls", toolCallId: "call-ls", content: [fauxText("fixture.txt")], details: null, isError: false, timestamp: 2,
}];
const earlierProse: LhMessage[] = [{ ...fauxAssistantMessage("Fixture prose"), id: "earlier-prose" }];
const countDividers = (document: Document) => document.querySelectorAll('[data-testid="transcript-prose-rule"]').length;
const reportExecution = (toolName: string, isError: boolean) => ({
	type: "tool_execution_end", toolName, toolCallId: `call-${toolName}`, isError,
	result: { content: [fauxText(isError ? "Invalid fixture input" : "Accepted")], details: isError ? null : { ok: true } },
});

test("live plan_init, its hidden ACK, and the next plain tool don't flash a divider", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const plan = toolStep("plan_init");
		const livePlan = '[data-testid="live-tool-card"][data-tool="plan_init"]';
		await emit({ type: "message_start", message: plan });
		assert.ok(document.querySelector(livePlan));
		assert.equal(countDividers(document), 0, "while receiving plan arguments");
		await emit({ type: "message_end", message: plan });
		await emit(reportExecution("plan_init", false));
		assert.equal(document.querySelector(livePlan), null);
		assert.equal(countDividers(document), 0, "after the plan ACK");
		await emit({ type: "message_start", message: toolStep("read") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 0, "when the next plain tool appears");
	});
});

test("after prose the live-only plan trace and its ACK leave the rule to the first lasting entry", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const plan = toolStep("plan_init");
		const livePlan = '[data-testid="live-tool-card"][data-tool="plan_init"]';
		await emit({ type: "message_start", message: plan });
		assert.ok(document.querySelector(livePlan));
		assert.equal(countDividers(document), 0, "while receiving plan arguments");
		await emit({ type: "message_end", message: plan });
		await emit(reportExecution("plan_init", false));
		assert.equal(document.querySelector(livePlan), null);
		assert.equal(countDividers(document), 0, "after the plan ACK");
		await emit({ type: "message_start", message: toolStep("read") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 1, "when the next plain tool appears");
	});
});

test("a lasting parallel tool commits the prose seam above a live-only sibling", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const plan = toolStep("plan_init");
		const parallel = { ...plan, content: [...plan.content, ...toolStep("read").content] };
		const livePlan = '[data-testid="live-tool-card"][data-tool="plan_init"]';
		const liveRead = '[data-testid="live-tool-card"][data-tool="read"]';
		const rule = '[data-testid="transcript-prose-rule"]';
		await emit({ type: "message_start", message: plan });
		assert.equal(countDividers(document), 0, "the transient alone cannot commit a rule");
		await emit({ type: "message_update", message: parallel });
		const seam = document.querySelector(rule)!;
		assert.ok(seam);
		const planRow = document.querySelector(livePlan)?.closest(".lh-transcript-action-entry");
		assert.ok(planRow);
		assert.equal(seam.nextElementSibling, planRow, "the rule immediately precedes the transient row");
		assert.ok(document.querySelector(liveRead), "READ remains visible beside the plan trace");
		await emit({ type: "message_end", message: parallel });
		await emit(reportExecution("plan_init", false));
		assert.equal(document.querySelector(livePlan), null);
		assert.equal(countDividers(document), 1);
		assert.ok(document.querySelector(rule) === seam, "the same rule stays at the seam");
		const readRow = document.querySelector('[data-tool="read"]')?.closest(".lh-transcript-action-entry");
		assert.ok(readRow);
		assert.equal(seam.nextElementSibling, readRow, "READ is now the first row after it");
	});
});

test("Retrying replaces a plain live tool trace without introducing a divider", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const read = toolStep("read");
		await emit({ type: "message_start", message: read });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
		assert.equal(countDividers(document), 0);
		await emit({ type: "message_end", message: read });
		await emit(reportExecution("read", true));
		assert.equal(document.querySelector('[data-testid="tool-retry"]')?.textContent?.trim(), "Retrying…");
		assert.equal(countDividers(document), 0, "after a plain tool fails");
		await emit({ type: "message_start", message: toolStep("find") });
		assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="find"]'));
		assert.equal(countDividers(document), 0, "when the next plain tool appears");
	});
});

test("a special tool and its retry do not split non-prose activity", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const probe = toolStep("probe_done");
		const liveProbe = '[data-testid="live-tool-card"][data-tool="probe_done"]';
		await emit({ type: "message_start", message: { ...probe, content: [] } });
		assert.equal(countDividers(document), 0, "while the Thinking row is empty");
		await emit({ type: "message_update", message: probe });
		assert.ok(document.querySelector(liveProbe));
		assert.equal(countDividers(document), 0, "when the special card appears");
		await emit({ type: "message_end", message: probe });
		assert.equal(countDividers(document), 0, "while the tool is executing");
		await emit(reportExecution("probe_done", true));
		assert.equal(document.querySelector(liveProbe), null);
		assert.equal(document.querySelector('[data-testid="tool-retry"]')?.textContent?.trim(), "Retrying…");
		assert.equal(countDividers(document), 0, "when the special card becomes a plain retry trace");
	});
});

for (const previous of ["plain tool", "prose"] as const) {
	test(`an empty Thinking row after ${previous} does not commit a rule before the tool arrives`, async () => {
		const history = previous === "plain tool" ? settledTool : earlierProse;
		const separators = previous === "plain tool" ? 0 : 1;
		await withStreamingTranscript(history, async (document, emit) => {
			const read = toolStep("read");
			const placeholder = '[data-slot="collapsible-trigger"]';
			await emit({ type: "message_start", message: { ...read, content: [] } });
			assert.equal(document.querySelector(placeholder)?.textContent, "Thinking...");
			assert.equal(countDividers(document), 0, "while the Thinking row is empty");
			await emit({ type: "message_update", message: read });
			assert.equal(document.querySelector(placeholder), null);
			assert.ok(document.querySelector('[data-testid="live-tool-card"][data-tool="read"]'));
			assert.equal(countDividers(document), separators, "when the tool replaces the placeholder");
			await emit({ type: "message_end", message: read });
			await emit(reportExecution("read", false));
			assert.ok(document.querySelector('[data-testid="tool-call-card"][data-tool="read"]'));
			assert.equal(countDividers(document), separators, "after the tool finishes");
		});
	});
}

test("Thinking keeps a full change-of-kind gap after the learner through the stream handoff", async () => {
	const learner: LhMessage = { id: "learner", role: "user", content: "Why?", timestamp: 1 };
	const cue = '[data-session-find-root] [data-testid="braille-spinner"][aria-label="Thinking"]';
	const empty = { ...fauxAssistantMessage([]), id: "thinking" };
	const thought = { ...empty, content: [fauxThinking("First thought")] };
	const assertGap = (row: Element | null, phase: string) => {
		assert.ok(row, `${phase}: Thinking row is visible`);
		assert.ok(row.previousElementSibling?.classList.contains("lh-transcript-space-change"), `${phase}: Thinking has a full reading-line gap`);
	};
	await withStreamingTranscript([learner], async (document, emit) => {
		const assertCue = (phase: string) => {
			const spinners = [...document.querySelectorAll(cue)];
			assert.equal(spinners.length, 1, `${phase}: exactly one Thinking indicator`);
			const spinner = spinners[0]!;
			assertGap(spinner.closest(".lh-transcript-action-entry") ?? spinner.parentElement, phase);
			assert.equal(countDividers(document), 0);
		};
		assertCue("optimistic");
		await emit({ type: "message_start", message: empty });
		assertCue("empty live reasoning");
		await emit({ type: "message_update", message: thought });
		assertCue("first reasoning tokens");
	});
	await withStreamingTranscript([learner, thought], async document => {
		const settled = document.querySelector('[data-session-find-root] [data-slot="collapsible-trigger"]');
		assert.equal(settled?.textContent, "AGENT’S THINKING");
		assertGap(settled?.closest(".lh-transcript-action-entry") ?? null, "settled reasoning");
	});
});

test("Compacting context uses the spacing of Thinking without committing a rule", async () => {
	await withStreamingTranscript(earlierProse, async document => {
		const line = document.querySelector('[data-session-find-root] [data-testid="braille-spinner"][aria-label="Compacting context"]')?.parentElement;
		assert.equal(line?.textContent, "COMPACTING CONTEXT…");
		assert.ok(line?.previousElementSibling?.classList.contains("lh-transcript-space-change"));
		assert.equal(countDividers(document), 0);
	}, undefined, { compacting: true, inFlight: false });
});

test("nonempty thinking after a tool is not a prose boundary", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([]), id: "thinking" };
		await emit({ type: "message_start", message: empty });
		assert.equal(document.querySelector('[data-slot="collapsible-trigger"]')?.textContent, "Thinking...");
		assert.equal(countDividers(document), 0, "while the Thinking row is empty");
		const thought = { ...empty, content: [fauxThinking("First thought")] };
		await emit({ type: "message_update", message: thought });
		assert.equal(countDividers(document), 0, "after the first thinking token");
		await emit({ type: "message_end", message: thought });
		assert.equal(countDividers(document), 0, "after the reasoning finishes");
	});
});

test("Thinking and a blank text frame do not flash a rule between adjacent prose passages", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([]), id: "next-prose" };
		const placeholder = '[data-slot="collapsible-trigger"]';
		await emit({ type: "message_start", message: empty });
		assert.equal(document.querySelector(placeholder)?.textContent, "Thinking...");
		assert.equal(countDividers(document), 0, "while the Thinking row is empty");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("")] } });
		assert.equal(document.querySelector(placeholder), null);
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "");
		assert.equal(countDividers(document), 0, "while the prose part is blank");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("Next prose token")] } });
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "Next prose token");
		assert.equal(countDividers(document), 0, "after the first prose token");
	});
});

test("neither blank nor streaming prose draws a leading rule after a tool", async () => {
	await withStreamingTranscript(settledTool, async (document, emit) => {
		const empty = { ...fauxAssistantMessage([fauxText("")]), id: "prose" };
		await emit({ type: "message_start", message: empty });
		assert.ok(sourceElements(document, empty.id)[0], "the source passage anchor is already present");
		assert.equal(countDividers(document), 0, "while the prose row is empty");
		await emit({ type: "message_update", message: { ...empty, content: [fauxText("First prose token")] } });
		assert.equal(readSourceText(sourceElements(document, empty.id)).text, "First prose token");
		assert.equal(countDividers(document), 0, "after the first prose token");
	});
});

test("adjacent reasoning continues in the same open row before the stream settles", async () => {
	await withStreamingTranscript([], async (document, emit) => {
		const triggerSelector = '[data-session-find-root] [data-slot="collapsible-trigger"]';
		const first = { ...fauxAssistantMessage([fauxThinking("First **literal")]), id: "first-thought" };
		await emit({ type: "message_start", message: first });
		const trigger = document.querySelector<HTMLElement>(triggerSelector)!;
		assert.ok(trigger);
		await act(async () => trigger.click());
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		const content = () => document.getElementById(trigger.getAttribute("aria-controls") ?? "")!;
		assert.equal(content().querySelector("strong")?.textContent, "literal");

		const secondPart = { ...first, content: [...first.content, fauxThinking("Second **incomplete")] };
		await emit({ type: "message_update", message: secondPart });
		assert.deepEqual([...document.querySelectorAll(triggerSelector)], [trigger]);
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		assert.deepEqual([...content().querySelectorAll("strong")].map(node => node.textContent), ["incomplete"]);
		assert.match(content().textContent ?? "", /First \*\*literal/);
		await emit({ type: "message_end", message: secondPart });
		assert.equal(content().querySelector("strong"), null);
		assert.equal(trigger.textContent, "Thinking...", "the group holds its working cue between live steps");

		const next = { ...fauxAssistantMessage([]), id: "continued-thought" };
		await emit({ type: "message_start", message: next });
		await emit({ type: "message_update", message: { ...next, content: [fauxThinking("Third thought")] } });
		assert.deepEqual([...document.querySelectorAll(triggerSelector)], [trigger]);
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		assert.match(content().textContent ?? "", /First \*\*literal.*Second \*\*incomplete.*Third thought/s);
	});
});

test("an open Thinking row stays mounted when the first token commits a prose rule", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const triggerSelector = '[data-session-find-root] [data-slot="collapsible-trigger"]';
		const empty = { ...fauxAssistantMessage([]), id: "thinking" };
		const pending = document.querySelector('[data-session-find-root] [aria-label="Thinking"]')?.parentElement;
		assert.ok(pending?.previousElementSibling?.classList.contains("lh-transcript-space-change"), "optimistic Thinking gets the change-of-kind gap after prose");
		assert.equal(countDividers(document), 0, "optimistic Thinking cannot commit a prose rule");
		await emit({ type: "message_start", message: empty });
		assert.equal(countDividers(document), 0, "empty live Thinking cannot commit a prose rule");
		const trigger = document.querySelector<HTMLElement>(triggerSelector)!;
		assert.ok(trigger);
		assert.ok(trigger.closest(".lh-transcript-action-entry")?.previousElementSibling?.classList.contains("lh-transcript-space-change"), "empty Thinking still gets the change-of-kind gap after prose");
		await act(async () => trigger.click());
		assert.equal(trigger.getAttribute("aria-expanded"), "true");

		const thought = { ...empty, content: [fauxThinking("Actually **thinking")] };
		await emit({ type: "message_update", message: thought });
		assert.ok(document.querySelector(triggerSelector) === trigger, "the trigger must survive the first token");
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		const rule = document.querySelector('[data-testid="transcript-prose-rule"]');
		assert.ok(rule);
		const next = { ...thought, content: [...thought.content, fauxThinking("Another thought")] };
		await emit({ type: "message_update", message: next });
		await emit({ type: "message_end", message: next });
		assert.deepEqual([...document.querySelectorAll('[data-testid="transcript-prose-rule"]')], [rule]);
	});
});

for (const [label, before] of [["a learner message", { id: "learner", role: "user", content: "Why?", timestamp: 1 }],
	["tutor prose", earlierProse[0]!]] as const) test(`an open, focused Thinking row survives canonical adoption after ${label}`, async () => {
	let record: LhMessage[] = [before];
	await withStreamingTranscript(record, async (document, emit) => {
		const triggerSelector = '[data-session-find-root] [data-slot="collapsible-trigger"]';
		const thought = fauxAssistantMessage([fauxThinking("One live thought")]);
		await emit({ type: "message_start", message: { ...thought, content: [] } });
		await emit({ type: "message_update", message: thought });
		const trigger = document.querySelector<HTMLElement>(triggerSelector)!;
		assert.ok(trigger);
		await act(async () => { trigger.focus(); trigger.click(); });
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		assert.equal(document.activeElement, trigger);
		await emit({ type: "message_end", message: thought });
		record = [before, { ...thought, id: "saved-thought" }];
		await emit("[DONE]");
		assert.ok(document.getElementById("message-saved-thought"), "the server-stamped step is now in the transcript");
		const settled = document.querySelector(triggerSelector);
		assert.equal(settled?.textContent, "AGENT’S THINKING");
		assert.ok(settled === trigger, "adopting the saved reply keeps the same Thinking trigger");
		assert.equal(settled.getAttribute("aria-expanded"), "true");
		assert.equal(document.activeElement, settled);
	}, undefined, { readRecord: () => record });
});

test("admitting and refreshing a Thinking action leaves the open disclosure and entry in place", async () => {
	let register!: () => PluginTranscriptEntryActionRegistration;
	let entryId: string | undefined;
	let label = "Inspect thinking";
	const origins: string[] = [];
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const triggerSelector = '[data-session-find-root] [data-slot="collapsible-trigger"]';
		const empty = { ...fauxAssistantMessage([]), id: "thinking-with-action" };
		await emit({ type: "message_start", message: empty });
		const trigger = document.querySelector<HTMLElement>(triggerSelector)!;
		const row = trigger.closest(".lh-transcript-action-entry")!;
		assert.ok(row);
		await act(async () => { trigger.focus(); trigger.click(); });
		const assertDisclosure = () => {
			assert.equal(document.querySelector(triggerSelector), trigger);
			assert.equal(trigger.closest(".lh-transcript-action-entry"), row);
			assert.equal(trigger.getAttribute("aria-expanded"), "true");
			assert.equal(document.activeElement, trigger);
		};
		let handle!: PluginTranscriptEntryActionRegistration;
		await act(async () => { handle = register(); });
		assertDisclosure();
		assert.equal(entryId, undefined, "the empty working cue is not a plugin entry");

		const thought = { ...empty, content: [fauxThinking("First token")] };
		await emit({ type: "message_update", message: thought });
		assertDisclosure();
		const admittedId = entryId;
		assert.ok(admittedId);
		const button = row.querySelector<HTMLButtonElement>('[aria-label="Inspect thinking"]')!;
		assert.ok(button);

		await emit({ type: "message_update", message: { ...thought, content: [fauxThinking("First token and more")] } });
		label = "Inspect updated thinking";
		await act(async () => handle.refresh(admittedId));
		assertDisclosure();
		assert.equal(entryId, admittedId);
		assert.equal(row.querySelector('[aria-label="Inspect updated thinking"]'), button);
		await act(async () => button.click());
		assert.deepEqual(origins, [admittedId]);
	}, { activate(ctx) {
		register = () => ctx.registerTranscriptEntryAction({
			id: "inspect-thinking",
			button(entry) {
				if (entry.kind !== "thinking") return null;
				entryId = entry.id;
				return { label };
			},
			run({ entry }) { origins.push(entry.id); },
		});
	} });
});

test("a diagram is drawn when its fence closes, not while it is being written", async () => {
	await withStreamingTranscript(earlierProse, async (document, emit) => {
		const fence = (body: string, end = "") => ({ ...fauxAssistantMessage(`Look:\n\n\`\`\`mermaid\n${body}${end}`), id: "active" });
		const seen = () => ({ busy: !!document.querySelector('[data-testid="md-mermaid"][aria-busy="true"]'), drawn: !!document.querySelector('[data-testid="md-mermaid"] svg'), failed: !!document.querySelector('[data-streamdown="mermaid-error"]') });
		await emit({ type: "message_start", message: fence("flowchart LR\nA[one") });
		assert.deepEqual(seen(), { busy: true, drawn: false, failed: false });
		await emit({ type: "message_update", message: fence("flowchart LR\nA[one] --> B", "\n```\n\nMore") });
		assert.deepEqual(seen(), { busy: false, drawn: true, failed: false }, "drawn before the answer ends");
		await emit({ type: "message_update", message: fence("flowchart LR\nA[one", "\n```\n") });
		assert.deepEqual(seen(), { busy: false, drawn: false, failed: true }, "a finished broken diagram still says so");
	});
});
