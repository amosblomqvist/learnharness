/**
 * Fork switches the renderer and the server both read (Hanson's fork).
 * electron/fork-config.cjs holds the desktop shell's. Upstream files read
 * these through one-line hooks, so a fork decision lives here instead of as
 * an edit inside upstream code. Browser-safe: no node builtins.
 */

export { ANTIGRAVITY_NOT_SIGNED_IN, ANTIGRAVITY_PROVIDER, isAgentVersion, isAntigravityRefusal, type AntigravityStatus, type AntigravityStatusResponse } from "./contracts/antigravity.ts";
import { ANTIGRAVITY_LESSONS_ONLY, ANTIGRAVITY_UNAVAILABLE } from "./contracts/antigravity.ts";

export type SideChatMode = "tutor" | "questions";

/** Which side conversation the app offers. "tutor": the fork's temporary
 *  side tutor (⌘⇧S) — upstream's side questions stay in the code, but every
 *  entry point to them is off. "questions": upstream's side questions, and
 *  the side tutor's entry points are off. */
const SIDE_CHAT: SideChatMode = "tutor";

/** Upstream's own tests of side-question delivery drive the feature itself,
 *  so their processes run in "questions" mode, unmodified. */
const UPSTREAM_SIDE_QUESTION_TESTS = /[\\/]tests[\\/](side-chat-delivery|side-chat-cli-budget|plugin-side-compaction|chatgpt-request-cycle)\.test\.tsx?$/;

/** Test-only override, read once at module load and only under
 *  NODE_ENV=test: LH_FORK_SIDE_CHAT=questions (a test sets it before its
 *  first app import), or one of upstream's side-question test files. */
function testOverride(): SideChatMode | undefined {
	const proc = typeof process === "undefined" ? undefined : process;
	if (proc?.env?.NODE_ENV !== "test") return undefined;
	return proc.env.LH_FORK_SIDE_CHAT === "questions" || UPSTREAM_SIDE_QUESTION_TESTS.test(proc.argv?.[1] ?? "") ? "questions" : undefined;
}

export const forkSideChat: SideChatMode = testOverride() ?? SIDE_CHAT;
export const sideQuestionsEnabled = forkSideChat === "questions";
export const sideTutorEnabled = forkSideChat === "tutor";

/** The newest chat record version this build reads: upstream's (2, which
 *  added side-question threads). Stage one of two: writes keep stamping
 *  CURRENT_CHAT_VERSION (1) until the next release adopts upstream's. */
export const READABLE_CHAT_VERSION = 2;

/** The Antigravity provider's server switch (docs/antigravity.md): on (owner
 *  go-ahead 2026-11-23). The SERVER's environment can force it:
 *  LH_FORK_ANTIGRAVITY=0 off, =1 on; anything else keeps this default. Each
 *  user still opts in separately (antigravity.json, off by default). Read live,
 *  server side only: the renderer learns it from GET /api/antigravity
 *  (`{ available: false }` while off). */
const ANTIGRAVITY = true;
export function antigravitySwitchOn(): boolean {
	const proc = typeof process === "undefined" ? undefined : process;
	const forced = proc?.env?.LH_FORK_ANTIGRAVITY;
	if (forced === "0") return false;
	if (forced === "1") return true;
	return ANTIGRAVITY;
}

/** Antigravity session reuse (docs/antigravity.md): a lesson continues its agent session while the
 *  conversation only grows. On; the SERVER's LH_ANTIGRAVITY_REUSE=0 turns it off (a fresh agent
 *  session per reply, the earlier behaviour). Read live. */
export function antigravityReuseOn(): boolean {
	const proc = typeof process === "undefined" ? undefined : process;
	return proc?.env?.LH_ANTIGRAVITY_REUSE !== "0";
}

/** LearnHarness tools on Antigravity lessons (docs/antigravity.md): the agent may call the lesson's
 *  declared tools through a loopback MCP bridge, and an Antigravity lesson accepts automatic
 *  follow-ups. On; the SERVER's LH_ANTIGRAVITY_TOOLS=0 turns it off (text-only, the earlier behaviour).
 *  Read live. */
export function antigravityToolsOn(): boolean {
	const proc = typeof process === "undefined" ? undefined : process;
	return proc?.env?.LH_ANTIGRAVITY_TOOLS !== "0";
}

/** Antigravity models serving the helper roles (docs/antigravity.md): background jobs and
 *  sub-agents, extraction, plugin inference and workers, the side tutor, gated by availability
 *  like Claude Code. On; the SERVER's LH_ANTIGRAVITY_HELPERS=0 turns it off (helpers refuse
 *  Antigravity, the earlier behaviour). Independent of LH_ANTIGRAVITY_TOOLS. Read live. */
export function antigravityHelpersOn(): boolean {
	const proc = typeof process === "undefined" ? undefined : process;
	return proc?.env?.LH_ANTIGRAVITY_HELPERS !== "0";
}

const REFUSAL_TEXT_KEY = Symbol.for("lh.antigravity.refusalText");
type RefusalTextGlobal = Record<symbol, (() => string) | undefined>;

/** Registered by the server (server/antigravity-config.ts), the only side that sees LH_ANTIGRAVITY_HELPERS. */
export function provideAntigravityRefusalText(text: () => string): void {
	(globalThis as RefusalTextGlobal)[REFUSAL_TEXT_KEY] = text;
}

/** The refusal text for an Antigravity model a helper (or a lesson) can't use right now: the server's
 *  view of the helpers switch. Code that never heard from the server (a browser) gets "unavailable". */
export function antigravityRefusalText(): string {
	return (globalThis as RefusalTextGlobal)[REFUSAL_TEXT_KEY]?.() ?? ANTIGRAVITY_UNAVAILABLE;
}

/** The text for the server's switch position. */
export function antigravityRefusalFor(helpersOn: boolean): string {
	return helpersOn ? ANTIGRAVITY_UNAVAILABLE : ANTIGRAVITY_LESSONS_ONLY;
}

/** Answered cards have no "Why" block in the fork, so upstream's "Why
 *  explanations" Start-expanded switch and its "Toggle all Why" shortcut
 *  would control nothing: neither is offered. */
export const WHY_DISCLOSURE_OFFERED = whyTestOverride();

/** Upstream's own test of the Start-expanded switches drives the Why switch,
 *  so its process runs with it offered, unmodified (NODE_ENV=test only). */
function whyTestOverride(): boolean {
	const proc = typeof process === "undefined" ? undefined : process;
	return proc?.env?.NODE_ENV === "test" && /[\\/]tests[\\/]expand-by-default\.test\.tsx$/.test(proc.argv?.[1] ?? "");
}

/** Upstream tests that assert the original two-pill ("—▾" + separate stats-thinking) chrome. */
const UPSTREAM_TWO_PILL_TESTS = /[\\/]tests[\\/](render-stats-bar|model-catalog-setup)\.test\.tsx$/;

/** Fork T3 Code-style 3-pane combined Model + Effort picker (on everywhere except upstream's old two-pill layout tests). */
export const t3ModelPickerEnabled: boolean = (() => {
	const proc = typeof process === "undefined" ? undefined : process;
	if (proc?.env?.NODE_ENV !== "test") return true;
	return !UPSTREAM_TWO_PILL_TESTS.test(proc.argv?.[1] ?? "");
})();
