import { describe, it } from "node:test";
import { RouterContext, PathnameContext } from "../components/navigation.tsx";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";

// React's development build seals each useRef object (Object.seal). A
// property assigned to a ref afterwards throws "object is not extensible"
// and the render fails. Production builds skip the seal, so only dev broke.
// This renders the chat the same way, inside the providers client/root.tsx
// and AppShell give it.
describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		const router = { push() {} };
		const html = renderToString(
			<RouterContext.Provider value={router}>
				<PathnameContext.Provider value="/chat/chat_dev_render">
					<ServerEventsProvider>
						<PluginsProvider>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<ActivityProvider>
										<InteractionLayersProvider>
											<SettingsDialogProvider>
												<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={[]} initialConfigured={false} />
											</SettingsDialogProvider>
										</InteractionLayersProvider>
									</ActivityProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</PluginsProvider>
					</ServerEventsProvider>
				</PathnameContext.Provider>
			</RouterContext.Provider>,
		);
		assert.match(html, /Dev render/);
	});
});
