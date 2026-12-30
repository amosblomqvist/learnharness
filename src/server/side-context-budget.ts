import { retryDrops } from "../core/input-events.ts";
import { cliContextWindowOf, type LhMessage } from "../core/native-messages.ts";
import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts";
import { buildAcpPromptBlocks } from "../agent/antigravity/acp-agent.ts";
import { asAgentMessages } from "../core/native-messages.ts";
import { COMPACTION_RESERVE_TOKENS } from "../core/compaction.ts";
import { APP_LOCALES, translateIn, type AppLocale } from "../core/i18n.ts";
import en from "../../messages/en.json";
import ru from "../../messages/ru.json";
import ar from "../../messages/ar.json";
import ko from "../../messages/ko.json";

export const ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR = "New side-chat exchanges cannot fit within the reported native Antigravity context budget. The tutor paused before sending them. Completed work and pending exchanges have been kept; LearnHarness does not compact the native session.";

/** The latest successful report must belong to the synchronized native prefix
 * or this run's admitted native prompt. Neither cumulative usage, catalogue
 * placeholders nor the host's compaction threshold measure native capacity.
 * The trailing ACP payload is a heuristic (tool results may conservatively
 * overlap the last report), never a reconstructed history. */
export function nativeSideBudget(messages: readonly LhMessage[], modelId: string, synchronizedCount: number, nativePromptAdmitted: boolean): "fits" | "over" | "unknown" {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "custom" && message.customType === "compaction") return "unknown";
		if (message.role !== "assistant") continue;
		if (i >= synchronizedCount && !nativePromptAdmitted) continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") return "unknown";
		if (message.provider !== ANTIGRAVITY_PROVIDER || message.model !== modelId) return "unknown";
		const used = message.cliContextUsed, window = message.cliContextWindow;
		if (typeof used !== "number" || !Number.isSafeInteger(used) || used <= 0 || typeof window !== "number" || !Number.isSafeInteger(window) || window <= 0) return "unknown";
		const delta = messages.slice(i + 1).filter(entry => entry.role !== "assistant");
		const blocks = buildAcpPromptBlocks(asAgentMessages(delta));
		const added = Math.ceil(blocks.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : 4_800), 0) / 4);
		return used + added <= Math.max(1, window - COMPACTION_RESERVE_TOKENS) ? "fits" : "over";
	}
	return "unknown";
}

export const SIDE_CONTEXT_BUDGET_ERROR = "New side-chat exchanges exceed the selected model's context budget. The tutor paused before sending this request. Completed work and all pending side exchanges have been kept. Retry to let normal compaction free older lesson history, or select a model with a larger context window.";

/** Locale-tolerant identity: a saved side-budget failure carries the text of
 *  whatever UI language was active when it was written, so the discriminator
 *  must recognize the failure in EVERY supported locale. The EN anchor above
 *  equals the EN catalog value (pinned by the drift-guard test), so the set
 *  of catalog texts also covers legacy EN messages. */
const SIDE_BUDGET_CATALOGS: Record<AppLocale, unknown> = { en, ru, ar, ko };
export const SIDE_BUDGET_FAILURE_TEXTS: ReadonlySet<string> = new Set(
	APP_LOCALES.map((locale) => translateIn(SIDE_BUDGET_CATALOGS[locale], "sideContextBudget.modelBudget")),
);

function isModelBudgetFailureText(errorMessage: string | undefined): boolean {
	return errorMessage !== undefined && SIDE_BUDGET_FAILURE_TEXTS.has(errorMessage);
}

/** The CLI catalog contains placeholders, not capacity. Use only the latest
 * genuine session report for the selected identity. A Retry may look through
 * recognizable local pre-dispatch failures, but never through a real response
 * without metadata or a compaction boundary. This does not change UI statistics. */
export function sideContextWindow(messages: readonly LhMessage[], selected: { provider: string; id: string }, catalogWindow: number | undefined, retry: boolean): number | undefined {
	if (selected.provider !== CLAUDE_CODE_PROVIDER && selected.provider !== ANTIGRAVITY_PROVIDER) return catalogWindow;
	const report = cliContextWindowOf(retry ? messages.filter((message) => !isLocalSideBudgetFailure(message, selected.provider, selected.id)) : messages);
	return report?.model === `${selected.provider}:${selected.id}` ? report.tokens : undefined;
}

/** Historical local failures have no new persisted discriminator. Require the
 * exact SDK failure shape, identity, empty output and ALL zero usage; a matching
 * error string alone must not erase a potentially real provider response. */
function isLocalSideBudgetFailure(message: LhMessage, provider: string, model: string): boolean {
	const expectedApi = provider === ANTIGRAVITY_PROVIDER ? ANTIGRAVITY_API : CLAUDE_CODE_API;
	if (message.role !== "assistant" || message.provider !== provider || message.api !== expectedApi || message.model !== model ||
		message.stopReason !== "error" || !isModelBudgetFailureText(message.errorMessage) || message.responseId !== undefined || message.cliContextWindow !== undefined ||
		!message.content.every((block) => block.type === "text" && block.text === "")) return false;
	const usage = message.usage;
	return !!usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.totalTokens].every((tokens) => tokens === 0) &&
		[usage.reasoning, usage.cacheWrite1h].every((tokens) => tokens === undefined || tokens === 0) &&
		Object.values(usage.cost ?? {}).every((cost) => cost === 0);
}

/** Only a local budget Retry may cross compaction performed by ITS OWN
 * preflight gate. Prior/external compaction and any intervening input keep
 * the existing refusal policy. Failed attempts stay in native history. */
export function sideBudgetRetryDrops(before: readonly LhMessage[], after: readonly LhMessage[]): Set<string> | undefined {
	let omitted: Set<string>;
	try { omitted = retryDrops([...before]); } catch { return undefined; }
	const latestFailure = before.findLast((message) => omitted.has(message.id));
	if (latestFailure?.role !== "assistant" || !isModelBudgetFailureText(latestFailure.errorMessage)) return undefined;
	if (after.length < before.length || before.some((message, index) => message.id !== after[index]?.id)) return undefined;
	if (!after.slice(before.length).every((message) => message.role === "custom" && message.customType === "compaction")) return undefined;
	return omitted;
}
