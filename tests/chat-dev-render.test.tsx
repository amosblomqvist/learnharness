import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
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
import type { LhMessage } from "../src/core/native-messages.ts";
import type { JobRecord } from "../src/core/contracts/jobs.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(messages: LhMessage[], initialJobs: JobRecord[] = []) {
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
										<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={messages} initialJobs={initialJobs} initialConfigured={false} />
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
const stepsInOrder = (html: string) => [...html.matchAll(/data-slot="separator"|data-tool="([^"]+)"|fixture prose (?:before|after)/g)].map(match => match[1] ?? match[0]);

describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat([]), /Dev render/);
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
		assert.doesNotMatch(html, /data-testid="dispatch-pending"|· \d+s/);
	});

	it("keeps dividers by prose but not between three consecutive plain tool steps", () => {
		const tools = ["query_sessions", "grep_sessions", "read"];
		const html = renderChat([
			prose("intro", "fixture prose before"), ...tools.flatMap(toolStep), prose("lesson", "fixture prose after"),
		]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", 'data-slot="separator"', ...tools, 'data-slot="separator"', "fixture prose after"]);
		for (const tool of tools) assert.ok(html.includes(`<span id="${messageAnchorId(tool)}"></span>`), `step anchor for ${tool}`);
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
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", 'data-slot="separator"', "read"]);
	});

	it("keeps actual reasoning separate while the invisible plan call stays in the plain run", () => {
		const html = renderChat([
			...toolStep("query_sessions"), ...toolStep("plan_init"), ...toolStep("grep_sessions"),
			assistant("think", [{ type: "thinking", thinking: "A real reasoning block" }, { type: "toolCall", id: "call-read", name: "read", arguments: {} }], "toolUse"),
		]);
		assert.deepEqual(stepsInOrder(html), ["query_sessions", "grep_sessions", 'data-slot="separator"', "read"]);
		assert.match(html, /AGENT’S THINKING/);
	});
});
