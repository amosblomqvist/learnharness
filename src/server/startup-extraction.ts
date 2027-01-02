import {
	ExtractionStageUnavailableError,
	extractionError as readExtractionError,
	type StartChatExtractionResult,
} from "../agent/subagents/extraction.ts";
import type { ChatRecord, CoverageEntry, ExtractionRunUsage } from "../core/contracts.ts";
import { coverageOf } from "../core/coverage.ts";
import type { GraphDeps } from "../core/graph.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

/**
 * Startup catch-up for extraction. Resumes teaching sessions that already
 * entered the knowledge graph (at least one coverage row) and still have at
 * least `extractionChunkTokens` of uncovered teacher prose — for instance,
 * sessions interrupted mid-extraction or left behind after a failed run.
 * Never-extracted sessions, sessions removed from the graph, and short tails
 * stay with the turn-settle trigger and manual Extract action.
 */
export const MAX_STARTUP_EXTRACTION_FAILURES = 2;

export interface StartupExtractionEligibilityInput {
	record: Pick<ChatRecord, "id" | "kind" | "messages" | "extractions">;
	coverage: ReadonlyArray<CoverageEntry>;
	thresholdTokens: number;
	maxConsecutiveFailures?: number;
}

/** Count trailing failed or aborted extraction runs (stats absent) since the last merge. */
export function trailingFailedExtractions(extractions: ReadonlyArray<ExtractionRunUsage> | undefined): number {
	if (!extractions?.length) return 0;
	let failures = 0;
	for (let i = extractions.length - 1; i >= 0; i--) {
		if (extractions[i]!.stats !== undefined) break;
		failures++;
	}
	return failures;
}

/** Whether a session should be resumed automatically at startup. */
export function isEligibleForStartupExtraction({
	record,
	coverage,
	thresholdTokens,
	maxConsecutiveFailures = MAX_STARTUP_EXTRACTION_FAILURES,
}: StartupExtractionEligibilityInput): boolean {
	if ((record.kind ?? "teach") !== "teach") return false;
	if (!coverage.some((entry) => entry.chatId === record.id)) return false;
	if (trailingFailedExtractions(record.extractions) >= maxConsecutiveFailures) return false;
	const covered = coverageOf(record.messages, coverage, record.id);
	return covered.uncoveredCount > 0 && covered.uncoveredTokens >= thresholdTokens;
}

/** List teaching session IDs eligible for startup catch-up extraction. */
export function findPendingStartupChatIds(
	deps: Pick<GraphDeps, "chatStore" | "graphStore">,
	thresholdTokens: number,
	maxConsecutiveFailures = MAX_STARTUP_EXTRACTION_FAILURES,
): string[] {
	const coverageByChat = new Map<string, CoverageEntry[]>();
	for (const entry of deps.graphStore.readCoverage()) {
		let rows = coverageByChat.get(entry.chatId);
		if (!rows) {
			rows = [];
			coverageByChat.set(entry.chatId, rows);
		}
		rows.push(entry);
	}
	if (coverageByChat.size === 0) return [];
	const pending: string[] = [];
	for (const chat of deps.chatStore.listChats()) {
		if ((chat.kind ?? "teach") !== "teach") continue;
		const chatCoverage = coverageByChat.get(chat.id);
		if (!chatCoverage) continue;
		const record = deps.chatStore.getChat(chat.id);
		if (!record) continue;
		if (
			isEligibleForStartupExtraction({
				record,
				coverage: chatCoverage,
				thresholdTokens,
				maxConsecutiveFailures,
			})
		) {
			pending.push(chat.id);
		}
	}
	return pending;
}

export interface StartupExtractionDeps {
	enabled(): boolean;
	/** Ids of partly extracted teaching sessions that still meet the catch-up threshold. */
	pendingChatIds(): string[];
	isTurnRunning(chatId: string): boolean;
	startExtraction(chatId: string): Promise<StartChatExtractionResult>;
	extractionError?: (chatId: string) => string | null;
	log?: (message: string, error?: unknown) => void;
}

/** Runs one session at a time so catch-up never competes with itself for the
 *  provider. Returns the session ids it completed without error. Never throws. */
export async function catchUpExtraction(deps: StartupExtractionDeps): Promise<string[]> {
	const ran: string[] = [];
	if (!deps.enabled()) return ran;
	let ids: string[];
	try {
		ids = deps.pendingChatIds();
	} catch (error) {
		deps.log?.("startup extraction could not list sessions", error);
		return ran;
	}
	for (const id of ids) {
		if (!deps.enabled()) break;
		if (deps.isTurnRunning(id)) continue;
		try {
			const started = await deps.startExtraction(id);
			if (started.status !== "started") continue;
			await started.done;
			const batchError = deps.extractionError?.(id);
			if (batchError) {
				deps.log?.(`startup extraction failed for ${id}`, batchError);
				continue;
			}
			ran.push(id);
		} catch (error) {
			// A missing key, unconfigured model, or unavailable stage affects every
			// remaining session the same way; the next launch retries once resolved.
			if (
				error instanceof ModelsNotConfiguredError ||
				error instanceof ProviderKeyMissingError ||
				error instanceof ExtractionStageUnavailableError
			) {
				deps.log?.(`startup extraction skipped: ${error.message}`);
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
			const [{ effectiveSettings, stores }, { extraction }, { isTurnRunning }, { extractionEnabled }] =
				await Promise.all([
					import("./stores.ts"),
					import("./chat-handler.ts"),
					import("./turn-liveness.ts"),
					import("../core/settings-resolution.ts"),
				]);
			await catchUpExtraction({
				enabled: () => extractionEnabled(effectiveSettings().graph),
				pendingChatIds: () =>
					findPendingStartupChatIds(stores, effectiveSettings().graph.extractionChunkTokens),
				isTurnRunning,
				startExtraction: (id) => extraction.startExtraction(id),
				extractionError: readExtractionError,
				log: (message, error) =>
					error
						? console.error(`[startup-extraction] ${message}:`, error)
						: console.info(`[startup-extraction] ${message}`),
			});
		})().catch((error) => {
			console.error("[startup-extraction] startup sweep failed to initialize:", error);
		});
	}, delayMs).unref();
}
