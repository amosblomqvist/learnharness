import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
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
import type { LhMessage } from "../src/core/native-messages.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(initialMessages: LhMessage[] = []) {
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
										<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={initialMessages} initialConfigured={false} />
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

describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat(), /Dev render/);
	});

	it("keeps file read retries visible outside thinking without announcing aborted reads as retries", () => {
		const call = fauxToolCall("read", { path: "fixture-notes.md" }, { id: "read-fixture" });
		const renderFailure = (text: string) => renderChat([
			{ ...fauxAssistantMessage([{ type: "thinking", thinking: "Looking up notes" }, call], { stopReason: "toolUse" }), id: "first" },
			{ id: "read-result", role: "toolResult", toolCallId: call.id, toolName: "read",
				content: [{ type: "text", text }], details: null, isError: true, timestamp: 2 },
		]);
		const html = renderFailure("Fixture failure");
		const { document } = parseHTML(html);
		assert.equal(document.querySelector('[data-testid="tool-retry"]')?.textContent, "Retrying…");
		assert.doesNotMatch(html, /Fixture failure/);
		const aborted = parseHTML(renderFailure("Operation aborted"));
		assert.equal(aborted.document.querySelector('[data-testid="tool-retry"]'), null);
	});

	it("keeps tool work in one collapsed thinking block until visible tutor text", () => {
		const assistant = {
			role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
			stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		} as const;
		const html = renderChat([
			{ ...assistant, id: "first", stopReason: "toolUse", content: [
				{ type: "thinking", thinking: "First segment" },
				{ type: "thinking", thinking: "Second segment" },
				{ type: "toolCall", id: "read-fixture", name: "read", arguments: { path: "fixture-notes.md" } },
			] },
			{ id: "read-result", role: "toolResult", toolCallId: "read-fixture", toolName: "read",
				content: [{ type: "text", text: "Fixture notes" }], details: null, isError: false, timestamp: 2 },
			{ ...assistant, id: "inner", content: [{ type: "thinking", thinking: "Intermediate step" }] },
			{ ...assistant, id: "second", content: [
				{ type: "thinking", thinking: "After reading" },
				{ type: "text", text: "Visible explanation" },
			] },
			{ ...assistant, id: "third", content: [{ type: "thinking", thinking: "Following step" }] },
		]);
		const { document } = parseHTML(html);
		const triggers = [...document.querySelectorAll("button")].filter(button => button.textContent === "AGENT’S THINKING");
		assert.deepEqual(triggers.map(button => button.getAttribute("aria-expanded")), ["false", "false"]);
		assert.equal(document.querySelector('[data-testid="tool-call-card"]'), null);
		for (const id of ["first", "inner", "second", "third"]) {
			assert.equal(document.querySelectorAll(`#message-${id}`).length, 1, "every step keeps one navigation target");
		}
		assert.ok(document.querySelector("#message-second.lh-source-passage"), "prose owns the jump when present");
		const labelPositions = [...html.matchAll(/AGENT’S THINKING/g)].map(match => match.index);
		const explanation = html.indexOf("Visible explanation");
		assert.ok(labelPositions[0]! < explanation && explanation < labelPositions[1]!);
	});
});
