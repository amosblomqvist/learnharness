/**
 * THE VISIBLE CLAUDE-CODE RUNTIME-ERROR FAMILY (i18n wave, runtime
 * increment 10b). These EN strings are thrown by the agent layer
 * (claude-code/stream.ts, launch.ts, tool-bridge.ts, constants.ts) and
 * persisted VERBATIM in assistant message records (errorMessage). They
 * surface at the chat banner through SessionModel's providerError seam,
 * which re-translates the recognized EN forms at RENDER time under the
 * current locale — the historical record keeps its EN text, the view
 * localizes it.
 *
 * THE FIXED-vs-INTERPOLATED SPLIT: this mirror holds ONLY the FIXED host
 * strings (recognized by exact rendered text). The three INTERPOLATED
 * forms — the refusal base with CLI category/explanation, "Unhandled
 * stop reason: {reason}", and the launch version-update error — carry
 * runtime CLI data, so render-time exact recognition cannot match them;
 * they are translated at the WRITE site through the piEngineForSpec
 * translate seam (the increment-7 chatGPT pattern) and pass through the
 * render boundary as-is. Their catalog templates live in
 * messages/*.json claudeCodeRuntime.* but are deliberately ABSENT here.
 *
 * THE GUARANTEES (drift-guarded by tests/claude-code-runtime-i18n.test.ts):
 *   1. every EN value here is byte-identical to messages/en.json
 *      claudeCodeRuntime.* (and to the pre-i18n throw-site source string);
 *   2. recognition is by exact rendered text — unknown errors, undefined
 *      and empty strings are never touched;
 *   3. the mirror covers exactly the FIXED catalog leaves; the three
 *      interpolated templates are pinned separately against their
 *      throw-site source templates.
 *
 * Client-safe: no node builtins. The agent-layer throw sites have
 * node-only imports, so the mirrors live HERE, not there (the
 * ANTIGRAVITY_RUNTIME_EN mirror is the precedent). The invisible members
 * are deliberately absent: the "claude-code tool bridge closed" waiter
 * reject (waitForToolCalls is consumed only in tests) and the raw CLI
 * text passthroughs (stream.ts getAssistantErrorMessage / event.text).
 * "Request was aborted" is shared with Antigravity and needs no key here
 * (antigravityRuntime.requestAborted recognizes it, runtime-agnostic).
 */
import type { Translate } from "./i18n.ts";

/** Verbatim EN mirrors, keyed by the catalog's full dotted path. */
export const CLAUDE_CODE_RUNTIME_EN: Record<string, string> = {
	"claudeCodeRuntime.cliNotFound": "claude CLI not found",
	"claudeCodeRuntime.notSignedIn": "not signed in",
	"claudeCodeRuntime.startFailed": "claude CLI failed to start",
	"claudeCodeRuntime.endedWithoutStopReason": "claude CLI ended the message without a stop reason",
	"claudeCodeRuntime.finishedWithoutStreaming": "claude CLI finished without streaming its response",
	"claudeCodeRuntime.versionCheckFailed": "Claude Code's version could not be checked. Check your installation outside LearnHarness and try again.",
	"claudeCodeRuntime.unsupportedNativeToolCall": "claude CLI emitted an unsupported native tool call",
	"claudeCodeRuntime.malformedStreamOutput": "claude CLI emitted malformed stream output",
	"claudeCodeRuntime.calledToolFromNonStreamedResponse": "claude CLI called a tool from a response it did not stream",
	"claudeCodeRuntime.mcpCallMismatch": "claude CLI compatibility error: MCP call does not match its streamed tool intent",
	"claudeCodeRuntime.refusedHarnessCallBeforeAdmission": "claude CLI refused a harness tool call before MCP admission",
	"claudeCodeRuntime.movedOnWhileWaiting": "claude CLI moved on while harness tool calls were waiting for results",
	"claudeCodeRuntime.movedOnWithoutAdmitting": "claude CLI moved on without admitting its harness tool calls",
	"claudeCodeRuntime.invalidToolBatch": "claude CLI emitted an invalid tool batch",
	"claudeCodeRuntime.mcpIdentityError": "claude CLI compatibility error: MCP calls must include a unique claudecode/toolUseId",
	"claudeCodeRuntime.undeclaredHarnessTool": "claude CLI requested an undeclared harness tool",
};

/** Recognition by exact rendered text: EN form → catalog key. Built from
 *  the mirror, so a mirror edit and a catalog edit fail the drift guard
 *  before either can silently change what the boundary recognizes. */
const KEY_BY_EN: ReadonlyMap<string, string> = new Map(
	Object.entries(CLAUDE_CODE_RUNTIME_EN).map(([key, text]) => [text, key]),
);

/** Re-translate a persisted runtime error at render time. Returns the
 *  localized text for a recognized EN form; undefined for anything else
 *  (unknown errors, undefined, empty) so the caller keeps its raw
 *  fallback. The EN seam renders byte-identical text; the RU seam (or
 *  any other locale's) localizes the recognized forms. */
export function claudeCodeRuntimeErrorT(error: string | undefined, translate: Translate): string | undefined {
	if (error === undefined) return undefined;
	const key = KEY_BY_EN.get(error);
	if (key === undefined) return undefined;
	return translate(key);
}