/**
 * THE VISIBLE ANTIGRAVITY RUNTIME-ERROR FAMILY (i18n wave, runtime
 * increment). These EN strings are thrown by the agent layer (acp-agent.ts,
 * model-selection.ts, installation.ts) and persisted VERBATIM in assistant
 * message records (errorMessage). They surface at the chat banner through
 * SessionModel's providerError seam, which re-translates the recognized
 * EN forms at RENDER time under the current locale — the historical record
 * keeps its EN text, the view localizes it.
 *
 * THE GUARANTEES (drift-guarded by tests/antigravity-runtime-i18n.test.ts):
 *   1. every EN value here is byte-identical to messages/en.json
 *      antigravityRuntime.* (and to the pre-i18n throw-site source string);
 *   2. recognition is by exact rendered text — unknown errors, undefined
 *      and empty strings are never touched;
 *   3. the minimum-version form is the RENDERED string (the catalog
 *      template interpolates {min}); the drift guard pins it against
 *      ANTIGRAVITY_MINIMUM_VERSION so recognition and catalog cannot drift.
 *
 * Client-safe: no node builtins. The agent-layer throw sites have
 * node-only imports, so the mirrors live HERE, not there (the
 * ANTIGRAVITY_POSE_* mirrors in contracts/antigravity.ts are the precedent).
 * The invisible members are deliberately absent: AntigravityError's dead
 * UpdateRequired/NotSignedIn/StartFailed, the "Agent is already running"
 * race guards, the provider.ts raw-inference guard, the swallowed
 * annotated-question throws, and the catalog.ts settings-path throws (the
 * status increment covers those via its catalogError mapping).
 */
import { ANTIGRAVITY_MINIMUM_VERSION } from "./contracts/antigravity.ts";
import type { Translate } from "./i18n.ts";

/** Verbatim EN mirrors, keyed by the catalog's full dotted path. The
 *  minimum-version entry is the rendered form (v + the pinned constant). */
export const ANTIGRAVITY_RUNTIME_EN: Record<string, string> = {
	"antigravityRuntime.runtimeUnavailable": "Antigravity is not enabled or the native model catalog is unavailable",
	"antigravityRuntime.retirementFailed": "Antigravity process retirement could not be confirmed; its native session cannot be safely resumed",
	"antigravityRuntime.appStopUnconfirmed": "Antigravity did not confirm the application-ended native turn; its session cannot be safely resumed",
	"antigravityRuntime.unsynchronizedEnd": "Antigravity finished with an unsynchronized native session; its session cannot be safely resumed",
	"antigravityRuntime.notInstalled": "agy CLI is not installed or could not be found on PATH",
	"antigravityRuntime.missingAcpSession": "Missing ACP session",
	"antigravityRuntime.cannotChangeModel": "Antigravity cannot change a model during a running prompt",
	"antigravityRuntime.savedSessionMismatch": "Antigravity saved session does not match this chat or its current context",
	"antigravityRuntime.cannotAnswerExternalInput": "Antigravity cannot answer an external input without a synchronized native session",
	"antigravityRuntime.cannotContinueHistory": "Antigravity cannot continue this history without a synchronized native session",
	"antigravityRuntime.resumeFailed": "Antigravity could not resume the saved session",
	"antigravityRuntime.restoreUnconfirmed": "Antigravity did not confirm the restored session",
	"antigravityRuntime.noSessionId": "agy acp returned no session id",
	"antigravityRuntime.invalidSessionId": "agy acp returned an invalid session id",
	"antigravityRuntime.cannotReplaceContext": "Antigravity cannot replace a live native session context",
	"antigravityRuntime.closeUnacknowledged": "Antigravity did not acknowledge native session close",
	"antigravityRuntime.requestAborted": "Request was aborted",
	"antigravityRuntime.endedWithoutReply": "Antigravity ended the turn without a reply or question",
	"antigravityRuntime.didNotCompleteRequest": "Antigravity did not complete the request",
	"antigravityRuntime.previousProcessNotStopped": "The previous Antigravity process did not stop; its session cannot be safely resumed",
	"antigravityRuntime.httpMcpUnsupported": "Antigravity does not advertise HTTP MCP support",
	"antigravityRuntime.resumeUnsupported": "Antigravity does not advertise native session resume",
	"antigravityRuntime.closeUnsupported": "Antigravity does not advertise native session close required for resume",
	"antigravityRuntime.promptEndedBeforeToolResponse": "Antigravity ended the prompt before its MCP tool response settled",
	"antigravityRuntime.durableResumeNeedsOwner": "Antigravity durable resume requires a scoped host owner",
	"antigravityRuntime.handoffNeedsOwner": "Antigravity history handoff requires a durable owner and exact input boundary",
	"antigravityRuntime.sideContextNeedsQuestion": "Antigravity side context requires one new side-thread question and an exact native owner",
	"antigravityRuntime.inputSeparationFailed": "Antigravity could not separate the current input from its conversation history",
	"antigravityRuntime.externalInputStale": "Antigravity external input authority is no longer current",
	"antigravityRuntime.handoffContextUnavailable": "The required Antigravity handoff context does not fit or its pending input is no longer available",
	"antigravityRuntime.noAcpSession": "Antigravity did not create an ACP session.",
	"antigravityRuntime.modelNotAdvertised": "The selected model is not advertised by Antigravity. Refresh the model catalog.",
	"antigravityRuntime.modelUnconfirmed": "Antigravity did not confirm the selected model.",
	"antigravityRuntime.defaultModeMissing": "Antigravity did not offer its default permission mode.",
	"antigravityRuntime.defaultModeUnconfirmed": "Antigravity did not confirm its default permission mode.",
	"antigravityRuntime.thinkingLevelUnconfirmed": "Antigravity did not confirm the selected thinking level.",
	"antigravityRuntime.runtimeIdentityUnconfirmed": "The installed agy did not identify as the native Antigravity ACP server.",
	"antigravityRuntime.minimumVersionRequired": `Antigravity ACP requires agy v${ANTIGRAVITY_MINIMUM_VERSION} or later.`,
};

/** Recognition by exact rendered text: EN form → catalog key. Built from
 *  the mirror, so a mirror edit and a catalog edit fail the drift guard
 *  before either can silently change what the boundary recognizes. */
const KEY_BY_EN: ReadonlyMap<string, string> = new Map(
	Object.entries(ANTIGRAVITY_RUNTIME_EN).map(([key, text]) => [text, key]),
);

/** The interpolated forms: recognition rides the RENDERED text, so the
 *  re-translation must interpolate the same values (the throw-site
 *  template literal renders {min} with the pinned constant). */
const INTERPOLATED_VALUES: ReadonlyMap<string, Record<string, unknown>> = new Map([
	["antigravityRuntime.minimumVersionRequired", { min: ANTIGRAVITY_MINIMUM_VERSION }],
]);

/** Re-translate a persisted runtime error at render time. Returns the
 *  localized text for a recognized EN form; undefined for anything else
 *  (unknown errors, undefined, empty) so the caller keeps its raw
 *  fallback. The EN seam renders byte-identical text; the RU seam (or
 *  any other locale's) localizes the recognized forms. */
export function antigravityRuntimeErrorT(error: string | undefined, translate: Translate): string | undefined {
	if (error === undefined) return undefined;
	const key = KEY_BY_EN.get(error);
	if (key === undefined) return undefined;
	return translate(key, INTERPOLATED_VALUES.get(key));
}
