import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { sessionFindRanges } from "../components/session-find-dom.ts";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED } from "../src/core/contracts/antigravity.ts";
import { messageAnchorId } from "../src/core/session-navigation.ts";
import { newAnswerResult, newProblemDismissedMarker, newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { buildAbortSteer, buildJobFailureSteer, buildProbeHandoffSteer, buildSubagentSteer, type JobRecord } from "../src/core/contracts/jobs.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(messages: LhMessage[], initialJobs: JobRecord[] = [], kind: "teach" | "practice" = "teach") {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
			<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_dev_render">
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<SidebarProvider>
							<ActivityProvider>
								<InteractionLayersProvider>
									<SettingsDialogProvider>
										<Chat chatId="chat_dev_render" title="Dev render" kind={kind} initialMessages={messages} initialJobs={initialJobs} initialConfigured={false} />
									</SettingsDialogProvider>
								</InteractionLayersProvider>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			</PathnameContext.Provider>
			</AppRouterContext.Provider>,
	);
}

type Assistant = Extract<LhMessage, { role: "assistant" }>;
const assistant = (id: string, content: Assistant["content"], stopReason: Assistant["stopReason"] = "stop"): Assistant => ({
	id, role: "assistant", content, api: "openai-completions", provider: "openai", model: "fixture", stopReason, timestamp: 2,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const prose = (id: string, text: string) => assistant(id, [{ type: "text", text }]);
const toolStep = (toolName: string): LhMessage[] => [
	assistant(toolName, [{ type: "toolCall", id: `call-${toolName}`, name: toolName, arguments: {} }], "toolUse"),
	{ id: `result-${toolName}`, role: "toolResult", toolName, toolCallId: `call-${toolName}`, content: [{ type: "text", text: "Fixture result" }], details: null, isError: false, timestamp: 3 },
];
const stepsInOrder = (html: string) => [...html.matchAll(/data-testid="(transcript-prose-rule|user-message|phase-divider-plan|phase-divider-teach|compaction-cut-divider|compaction-divider|answered-card|research-complete-badge)"|data-tool="([^"]+)"|fixture prose (?:before|after)|AGENT’S THINKING/g)].map(match => match[1] ?? match[2] ?? match[0]);

const researchJob: JobRecord = {
	id: "job-research", kind: "research", chatId: "chat_dev_render", toolCallId: "call-research", status: "running",
	activity: "checking sources", createdAt: "2026-12-17T00:00:00.000Z", updatedAt: "2026-12-17T00:00:00.000Z",
};
const researchFinished = { brief: "A saved result from the worker.", sources: [] };
const researchFailed = { brief: "Research failed: fixture failure.", sources: [] };

describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat([]), /Dev render/);
	});

	it("shows the current Practice statement only in the dock until its first submitted attempt", () => {
		const pose = (id: string, statement: string): LhMessage[] => [
			assistant(id, [{ type: "text", text: "Keep the table nearby." },
				{ type: "toolCall", name: "problem", id: "reused", arguments: { statement } }], "toolUse"),
			{ role: "toolResult", id: `ack-${id}`, toolName: "problem", toolCallId: "reused", content: [], details: null, isError: false, timestamp: 3 },
		];
		const page = (history: LhMessage[]) => parseHTML(`<html><body>${renderChat(history, [], "practice")}</body></html>`).document;
		const transcript = (d: ReturnType<typeof page>) => [...d.querySelectorAll('[data-testid="problem-card"]')].map(card => card.textContent);
		const first = pose("first", "How many rows?");
		const unanswered = page([...first, newThinkingMessage("some-other-problem", "Unrelated attempt.")]);
		assert.match(unanswered.querySelector('[data-testid="practice-dock"]')!.textContent, /How many rows/);
		assert.deepEqual(transcript(unanswered), []);
		assert.equal(sessionFindRanges(unanswered.body, "How many rows?").length, 1);
		assert.match(unanswered.querySelector("[data-session-find-root]")!.textContent, /Keep the table nearby/);

		const answered = [...first, newThinkingMessage("reused", "I counted three.")];
		const after = page(answered);
		assert.equal(sessionFindRanges(after.body, "How many rows?").length, 1);
		assert.deepEqual(transcript(after), ["ProblemHow many rows?"]);
		assert.match(after.querySelector("[data-session-find-root]")!.textContent, /How many rows\?.*I counted three/s);

		// An older attempt with the same provider call ID belongs to the first pose.
		const second = page([...answered, ...pose("second", "How many columns?")]);
		assert.deepEqual(transcript(second), ["ProblemHow many rows?"]);
		assert.match(second.querySelector('[data-testid="practice-dock"]')!.textContent, /How many columns/);

		// If the native message ID is also ambiguous, neither historical card is safe to hide.
		const ambiguous = page([...first, ...pose("first", "How many columns?")]);
		assert.deepEqual(transcript(ambiguous), ["ProblemHow many rows?", "ProblemHow many columns?"]);

		// Once the dock gives up the problem, don't remove its only copy.
		const dismissed = page([...first, newProblemDismissedMarker("reused")]);
		assert.equal(dismissed.querySelector('[data-testid="practice-dock"]'), null);
		assert.deepEqual(transcript(dismissed), ["ProblemHow many rows?"]);
	});

	it("renders only recent rows on a cold long-lesson render", () => {
		const messages: LhMessage[] = Array.from({ length: 60 }, (_, index): LhMessage[] => [
			{ role: "user", id: "reader-" + index, content: "Checkpoint " + index, timestamp: index * 2 },
			prose("tutor-" + index, index === 0 ? "oldest unique follow-up" : index === 59 ? "latest unique follow-up" : "Another response"),
		]).flat();
		const html = renderChat(messages);
		assert.match(html, /latest unique follow-up/);
		assert.doesNotMatch(html, /oldest unique follow-up/);
		assert.match(html, /Load earlier messages/);
		assert.doesNotMatch(html, /New session/);
	});

	it("shows the specific Antigravity tool refusal on the ordinary retry card", () => {
		const request: LhMessage = { id: "file-question", role: "user", timestamp: 1, content: "Can you read this file?" };
		const failed = { ...assistant("tool-refusal", [], "error"), provider: "antigravity", errorMessage: ANTIGRAVITY_TOOL_REQUEST_UNANSWERED };
		const html = renderChat([request, failed]);
		assert.match(html, /border-destructive\/50 bg-destructive\/10[^>]*><span>Something went wrong: /);
		assert.ok(html.includes(ANTIGRAVITY_TOOL_REQUEST_UNANSWERED));
		assert.match(html, /data-testid="retry-failed-turn"/);
	});

	it("renders known job outcomes on the first paint, before the jobs feed can respond", () => {
		const time = "2026-12-17T00:00:00.000Z";
		const jobs: JobRecord[] = ([
			["research", "done"], ["demo", "error"], ["visual", "running"],
		] as const).map(([kind, status]) => ({
			id: `job-${kind}`, kind, status, chatId: "chat_dev_render", toolCallId: `call-${kind}`,
			createdAt: time, updatedAt: time, activity: "working on the fixture",
		}));
		const html = renderChat(jobs.flatMap(job => toolStep(job.kind)), jobs);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Research agent<\/span><span>finished<\/span>/);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Demo agent<\/span><span>failed<\/span>/);
		assert.equal(html.match(/data-testid="dispatch-card"/g)?.length, 1);
		assert.match(html, /aria-label="Figure agent running"/);
		assert.doesNotMatch(html, /data-testid="dispatch-unavailable"|· \d+s/);
	});

	for (const [result, status, returnCard] of [
		[researchFinished, "finished", "research-complete-badge"], [researchFailed, "failed", "research-brief-card"],
	] as const) {
		it(`shows ${status} from the saved research return with no matching job`, () => {
			const html = renderChat([...toolStep("research"), buildSubagentSteer(researchJob, result)]);
			assert.match(html, new RegExp(`data-testid="dispatch-settled"[^>]*>.*?Research agent</span><span>${status}</span>`));
			assert.match(html, new RegExp(`data-testid="${returnCard}"`));
			assert.doesNotMatch(html, /aria-label="Research agent running"|Status unavailable/);
		});
	}

	it("uses the exact saved return over a running or contradictory terminal job", () => {
		for (const [jobStatus, expected, result] of [
			["running", "finished", researchFinished], ["running", "failed", researchFailed],
			["done", "failed", researchFailed], ["error", "finished", researchFinished],
		] as const) {
			const html = renderChat([...toolStep("research"), buildSubagentSteer(researchJob, result)], [{ ...researchJob, status: jobStatus }]);
			assert.match(html, new RegExp(`data-testid="dispatch-settled"[^>]*>.*?Research agent</span><span>${expected}</span>`));
			assert.doesNotMatch(html, /aria-label="Research agent running"|checking sources/);
		}
	});

	it("shows a static unknown status with neither a job nor an exact return", () => {
		for (const notices of [[], [buildSubagentSteer({ ...researchJob, toolCallId: "call-other" }, researchFinished)]]) {
			const html = renderChat([...toolStep("research"), ...notices]);
			assert.match(html, /data-testid="dispatch-unavailable"[^>]*>.*?Research agent<\/span><span>Status unavailable<\/span>/);
			assert.doesNotMatch(html, /aria-label="Research agent running"|data-testid="dispatch-settled"/);
		}
	});

	it("doesn't attach an orphan return to a later dispatch that reuses its call ID", () => {
		const html = renderChat([buildSubagentSteer(researchJob, researchFinished), ...toolStep("research")]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
		assert.match(html, /data-testid="research-complete-badge"/);
	});

	it("doesn't attach an orphan return when the dispatch ACK names a different job", () => {
		const ack = "Dispatched (job job-new-research). Continue teaching.";
		const step = toolStep("research").map(message => message.role === "toolResult" ? { ...message, details: ack, content: [{ type: "text" as const, text: ack }] } : message);
		const notice = buildSubagentSteer(researchJob, researchFinished);
		const html = renderChat([...step, notice]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
		assert.match(html, /data-testid="research-complete-badge"/);
	});

	it("doesn't attach a saved return to ambiguous calls in a legacy transcript", () => {
		const secondCall = toolStep("research").map(message => ({ ...message, id: `${message.id}-second` }));
		const html = renderChat([...toolStep("research"), ...secondCall, buildSubagentSteer(researchJob, researchFinished)]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
	});

	it("recovers a plugin dispatch from a saved return without a job record", () => {
		const toolName = "fixture_worker";
		const pluginJob: JobRecord = { ...researchJob, kind: "plugin", toolCallId: `call-${toolName}` };
		const result = { pluginId: "fixture", toolName, input: {}, text: "Checked the sample.", outcome: { id: "fixture-task", status: "succeeded", result: {} } } as const;
		function renderWithAck(jobId: string) {
			const step = toolStep(toolName).map(message => message.role === "toolResult" ? { ...message, details: { jobId, dispatched: true } } : message);
			return renderChat([...step, buildSubagentSteer(pluginJob, result)]);
		}
		const html = renderWithAck(pluginJob.id);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Plugin worker<\/span><span>finished<\/span>/);
		assert.equal(html.match(/data-testid="dispatch-settled"/g)?.length, 1);
		assert.match(html, /data-testid="plugin-worker-result"/);
		const mismatched = renderWithAck("job-another-plugin-task");
		assert.match(mismatched, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(mismatched, /data-testid="dispatch-settled"/);
	});

	for (const [notice, testId] of [
		[buildAbortSteer(researchJob), "job-aborted-badge"],
		[buildJobFailureSteer(researchJob, "Fixture recovery failure"), "job-delivery-failure"],
	] as const) {
		it(`shows failed from the saved ${testId} notice without changing the notice`, () => {
			const html = renderChat([...toolStep("research"), notice]);
			assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Research agent<\/span><span>failed<\/span>/);
			assert.match(html, new RegExp(`data-testid="${testId}"`));
			assert.doesNotMatch(html, /aria-label="Research agent running"|Status unavailable/);
		});
	}

	it("ends a prose run with one rule before the tools, not after them", () => {
		const tools = ["query_sessions", "grep_sessions", "read"];
		const html = renderChat([
			prose("intro", "fixture prose before"), ...tools.flatMap(toolStep), prose("lesson", "fixture prose after"),
		]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", ...tools, "fixture prose after"]);
		for (const tool of tools) assert.ok(html.includes(`id="${messageAnchorId(tool)}"`), `step anchor for ${tool}`);
	});

	it("skips a settled blank text block between plain tool calls", () => {
		const html = renderChat([
			...toolStep("ls"), prose("blank", " \n"), ...toolStep("read"),
		]);
		assert.deepEqual(stepsInOrder(html), ["ls", "read"]);
	});

	it("draws one rule when a settled invisible step follows prose before a plain tool", () => {
		const html = renderChat([
			prose("intro", "fixture prose before"), ...toolStep("plan_init"), ...toolStep("read"),
		]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "read"]);
	});

	it("separates prose inside one step, not thinking from tools or parallel tools from one another", () => {
		const html = renderChat([
			assistant("think", [
				{ type: "thinking", thinking: "A real reasoning block" }, { type: "thinking", thinking: "Another thought" },
				{ type: "text", text: "fixture prose before" },
				{ type: "toolCall", id: "call-read", name: "read", arguments: { path: "visible.txt" } },
				{ type: "toolCall", id: "call-ls", name: "ls", arguments: {} },
			], "toolUse"), ...toolStep("grep"),
			assistant("think-again", [{ type: "thinking", thinking: "More thinking after the tools" }]),
		]);
		assert.deepEqual(stepsInOrder(html), ["AGENT’S THINKING", "fixture prose before", "transcript-prose-rule", "read", "ls", "grep", "AGENT’S THINKING"]);
		assert.match(html, /visible\.txt/);
	});

	it("ends tutor prose before a learner band unless a labeled cut already marks the handoff", () => {
		const user = { id: "learner", role: "user", timestamp: 1, content: "Keep going." } as const;
		const cut = newCompactionMarker("Not visible", { firstKeptMessageId: user.id, tokensBefore: 2000, at: "fixture" });
		const question = (id: string) => [assistant(id, [{ type: "toolCall", id, name: "ask_user_question", arguments: { question: "Why?" } }], "toolUse"),
			newAnswerResult(id, "ask_user_question", { kind: "ask", questionText: "Why?", text: "An answer", answers: [], dontKnow: false, answeredAt: "fixture" })];
		const html = renderChat([prose("intro", "fixture prose before"), user, prose("lesson", "fixture prose after"), ...question("q1"), ...question("q2")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "user-message", "fixture prose after", "transcript-prose-rule", "answered-card", "answered-card"]);
		assert.deepEqual(stepsInOrder(renderChat([prose("intro", "fixture prose before"), user, cut])), ["fixture prose before", "compaction-cut-divider", "user-message", "compaction-divider"]);
	});

	it("places saved reading thinking in the learner run and keeps answer thinking in the native card", () => {
		const learner = { id: "learner", role: "user", timestamp: 1, content: "Keep going." } as const;
		const question = assistant("question", [{ type: "toolCall", id: "call", name: "ask_user_question", arguments: { question: "Why?" } }], "toolUse");
		const answer = newAnswerResult("call", "ask_user_question", { kind: "ask", questionText: "Why?", text: "My answer", readingThinking: "My reading thought", thinking: "My answer thought", answers: [], dontKnow: false, answeredAt: "fixture" });
		const { document } = parseHTML(renderChat([learner, question, answer]));
		const reading = document.querySelector('[data-testid="reading-thinking-block"]')!;
		assert.match(reading.textContent, /My reading thought/);
		assert.equal(reading.querySelector("button")?.getAttribute("aria-expanded"), "true");
		const readingRow = reading.closest(".lh-transcript-action-entry");
		assert.ok(readingRow);
		assert.equal(readingRow.previousElementSibling?.className, "lh-transcript-space", "another learner entry starts a compact seam");
		assert.equal(readingRow.nextElementSibling?.className, "lh-transcript-space lh-transcript-space-change");
		const card = document.querySelector('[data-testid="answered-card"]')!;
		const cardRow = card.closest(".lh-transcript-action-entry");
		assert.ok(cardRow);
		assert.equal(readingRow.nextElementSibling?.nextElementSibling, cardRow);
		assert.match(card.querySelector('[data-testid="your-thinking"]')?.textContent ?? "", /My answer thought/);
		assert.ok(cardRow.querySelector('[data-side-segment-id="question"]'), "the card, not the reading row, owns the segment action");
	});

	it("keeps a READ between thinking disclosures even across provider steps", () => {
		const thought = (id: string) => assistant(id, [{ type: "thinking", thinking: `Thought ${id}` }]);
		const html = renderChat([thought("a"), thought("b"), ...toolStep("read"), thought("c"), thought("d")]);
		assert.deepEqual(stepsInOrder(html), ["AGENT’S THINKING", "read", "AGENT’S THINKING"]);
	});

	const probe = [prose("assessment", "fixture prose before")];
	const plan = [...probe, ...toolStep("probe_done"), buildProbeHandoffSteer("chat_dev_render"), prose("plan", "fixture prose after")];
	const quiz = assistant("teach", [{ type: "toolCall", id: "quiz", name: "quiz", arguments: { nodeId: "lesson", question: "Why?" } }], "toolUse");
	const answer = newAnswerResult("quiz", "quiz", { kind: "quiz", questionText: "Why?", answers: [], dontKnow: true, answeredAt: "fixture" });
	const teach = [...plan, quiz, answer];

	for (const [phase, messages, dividers] of [
		["probe", probe, []],
		["plan", plan, ["Planning"]],
		["teach", teach, ["Planning", "Teaching"]],
	] as const) {
		it(`shows no phase label in the teaching session header during ${phase}`, () => {
			const { document } = parseHTML(renderChat(messages));
			const header = document.querySelector("header [data-plugin-chrome-title]")?.closest("header");
			assert.ok(header);
			assert.doesNotMatch(header.textContent, /Probing|Planning|Teaching/i);
			const cuts = document.querySelectorAll('[data-page-main-body] [data-testid^="phase-divider-"]');
			assert.deepEqual([...cuts].map(cut => cut.textContent), dividers);
		});
	}

	it("keeps the teaching cut after the plan presentation inside an assistant group", () => {
		assert.deepEqual(stepsInOrder(renderChat(teach)), ["fixture prose before", "transcript-prose-rule", "phase-divider-plan", "fixture prose after", "phase-divider-teach", "answered-card"]);
	});

	it("spaces full Research and PDF briefs as cards, but keeps compact completion lines in the work run", () => {
		const pdfJob = { ...researchJob, kind: "pdf" as const, id: "job-pdf", toolCallId: "call-pdf" };
		const pdf = { path: "fixture.pdf", question: "What is on page one?", pagesRead: [], pagesConsulted: [] };
		const cases = [
			[researchJob, researchFailed, "research-brief-card", true],
			[researchJob, researchFinished, "research-complete-badge", false],
			[pdfJob, { ...pdf, brief: "PDF failed: fixture failure." }, "pdf-brief-card", true],
			[pdfJob, { ...pdf, brief: "A saved result from the PDF reader." }, "pdf-complete-badge", false],
		] as const;
		const thought = assistant("thought", [{ type: "thinking", thinking: "Consider the result." }]);
		for (const [job, result, testId, full] of cases) {
			const { document } = parseHTML(renderChat([buildSubagentSteer(job, result), thought]));
			assert.ok(document.querySelector(`[data-testid="${testId}"]`), `renders ${testId}`);
			const row = document.querySelector('[data-slot="collapsible-trigger"]')?.closest(".lh-transcript-action-entry");
			assert.ok(row, `Thinking follows ${testId}`);
			assert.equal(row.previousElementSibling?.className, full ? "lh-transcript-space lh-transcript-space-change" : "lh-transcript-space", testId);
			assert.equal(document.querySelector('[data-testid="transcript-prose-rule"]'), null, "neither seam is a prose boundary");
		}
	});

	it("gives a sub-agent return one leading rule, not a sandwich", () => {
		const html = renderChat([prose("intro", "fixture prose before"), buildSubagentSteer(researchJob, researchFinished), prose("lesson", "fixture prose after")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "research-complete-badge", "fixture prose after"]);
	});

	it("reads ordinary text and send_to_user output as one prose run, without a trailing rule", () => {
		const sentProse = assistant("output", [{ type: "toolCall", id: "send", name: "send_to_user", arguments: { message: "fixture prose after" } }], "toolUse");
		const html = renderChat([prose("intro", "fixture prose before"), sentProse, prose("continuation", "Still the lesson.")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "fixture prose after"]);
		assert.ok(html.includes(`id="${messageAnchorId(sentProse.id)}"`));
	});
});
