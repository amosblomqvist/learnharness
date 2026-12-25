/**
 * Chat wiring for assistant transcript block editing (components/chat.tsx):
 * the MarkdownEditContext provider wraps ONLY stored assistant text parts —
 * the part's native location (sourceMessageId + sourceContentIndex from
 * projectView) is present — so a fenced block in assistant prose renders the
 * corner pencil while a user bubble's markdown never does. The provider
 * itself renders no DOM (the source-passage anchor is unchanged).
 */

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
import type { LhMessage } from "../src/core/native-messages.ts";

// Mirrors chat-dev-render.test.tsx: every chat page server-renders inside the
// providers app/layout.tsx and AppShell give it.
function renderChat(messages: LhMessage[]) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_block_edit">
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat chatId="chat_block_edit" title="Block edit" kind="teach" initialMessages={messages} initialConfigured={false} />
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
const assistant = (id: string, text: string): Assistant => ({
	id,
	role: "assistant",
	content: [{ type: "text", text }],
	api: "openai-completions",
	provider: "openai",
	model: "fixture",
	stopReason: "stop",
	timestamp: 2,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

const FENCED = "```js\nconst answer = 42;\n```";

describe("chat transcript markdown block editing", () => {
	it("offers the block pencil on stored assistant prose and keeps the source anchor", () => {
		const html = renderChat([assistant("assistant-1", FENCED)]);
		assert.match(html, /data-source-message-id="assistant-1"[^>]*class="lh-source-passage"/);
		assert.match(html, /data-testid="md-edit"/);
		assert.match(html, /aria-label="Edit code source"/);
	});

	it("never wraps a user bubble's markdown in the edit provider", () => {
		const html = renderChat([{ id: "user-1", role: "user", timestamp: 1, content: FENCED }]);
		assert.doesNotMatch(html, /data-testid="md-edit"/);
	});
});
