import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

/**
 * Startup catch-up for extraction. `triggerExtraction` only fires when a turn
 * settles with a full chunk budget uncovered, so a smaller remainder, a failed
 * run or an interrupted run stays uncovered across restarts. The coverage
 * ledger is persisted, so one pass at boot can resume exactly what is left.
 */
export interface StartupExtractionDeps {
	enabled(): boolean;
	/** Ids of teaching sessions that still have uncovered messages. */
	pendingChatIds(): string[];
	isTurnRunning(chatId: string): boolean;
	runExtraction(chatId: string): Promise<unknown>;
	log?: (message: string, error?: unknown) => void;
}

/** Runs one session at a time so catch-up never competes with itself for the
 *  provider. Returns the session ids it ran. Never throws. */
export async function catchUpExtraction(deps: StartupExtractionDeps): Promise<string[]> {
	const ran: string[] = [];
	if (!deps.enabled()) return ran;
	let ids: string[];
	try { ids = deps.pendingChatIds(); }
	catch (error) { deps.log?.("startup extraction could not list sessions", error); return ran; }
	for (const id of ids) {
		if (!deps.enabled()) break;
		if (deps.isTurnRunning(id)) continue;
		try {
			await deps.runExtraction(id);
			ran.push(id);
		} catch (error) {
			// A missing key or model means every remaining session would fail the
			// same way; the next launch retries once they are configured.
			if (error instanceof ModelsNotConfiguredError || error instanceof ProviderKeyMissingError) {
				deps.log?.("startup extraction skipped: providers are not configured");
				break;
			}
			deps.log?.(`startup extraction failed for ${id}`, error);
		}
	}
	return ran;
}

/** Wires the sweep to the app's stores. Runs once per process, after boot. */
export function initializeStartupExtraction(delayMs = 5000): void {
	if (process.env.NODE_ENV === "test") return;
	const state = globalThis as typeof globalThis & { __lhStartupExtraction?: boolean };
	if (state.__lhStartupExtraction) return;
	state.__lhStartupExtraction = true;
	setTimeout(() => {
		void (async () => {
			const [{ effectiveSettings, stores }, { extraction }, { isTurnRunning }, { coverageOf }] = await Promise.all([
				import("./stores.ts"),
				import("./chat-handler.ts"),
				import("./turn-liveness.ts"),
				import("../core/coverage.ts"),
			]);
			await catchUpExtraction({
				enabled: () => effectiveSettings().graph.enabled,
				pendingChatIds: () =>
					stores.chatStore.listChats().filter((chat) => (chat.kind ?? "teach") === "teach").map((chat) => chat.id).filter((id) => {
						const record = stores.chatStore.getChat(id);
						return !!record && coverageOf(record.messages, stores.graphStore.readCoverage(), id).uncoveredCount > 0;
					}),
				isTurnRunning,
				runExtraction: (id) => extraction.runExtraction(id),
				log: (message, error) => (error ? console.error(`[startup-extraction] ${message}:`, error) : console.info(`[startup-extraction] ${message}`)),
			});
		})();
	}, delayMs).unref();
}
