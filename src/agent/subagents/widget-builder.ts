import { Type } from "typebox";

import type { Usage } from "@earendil-works/pi-ai";
import { serverExecute } from "../tool-execute.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { MAX_WIDGET_HTML_BYTES, utf8Bytes, type WidgetSpec } from "../../core/widgets.ts";
import { getHeadless, type DemoRunResult, type HeadlessApi } from "./headless.ts";
import { healToolRecord } from "../tools/heal.ts";
import type { AnyAgentTool } from "../tool-execute.ts";

/**
 * The widget-builder sub-agent (vision §2.5 "sub-agents verify; they never
 * one-shot"): given a WidgetSpec it writes one self-contained HTML document,
 * TESTS IT HEADLESSLY (run_widget), and fixes what the run reports — at most
 * MAX_WRITES documents per build (generate + 2 fix rounds, plan D4).
 *
 * Repair mode (plan D8): a runtime error reported by the learner's iframe
 * comes back here with the previous HTML, never to the teacher.
 *
 * Seams: the engine (tests script a faux engine) and the headless API (tests
 * fake it; production uses the app's Chromium browser service, system Chrome
 * as fallback). No headless browser → the build fails with that reason:
 * verification is mandatory.
 *
 * Runtime contract: the document runs in a sandbox="allow-scripts" iframe
 * (opaque origin). The host injects the theme tokens (CSS variables below)
 * and the demo bridge (components/artifacts/demo-card.tsx: posts
 * demo-resize / demo-error to the parent); the document never does either.
 */

export interface WidgetBuilderInput {
	spec: WidgetSpec;
	/** Repair mode: the HTML that failed at runtime and its error. */
	repair?: { previousHtml: string; error: string };
}

export type WidgetBuildResult = { ok: true; html: string; notes?: string } | { ok: false; error: string };

export interface WidgetBuilderOptions {
	/** Test seam: scripted engine; production uses the widgetBuilder role. */
	engine?: PiEngine;
	headless?: HeadlessApi;
	/** Live activity-line callback (updates the job record). */
	onActivity?: (line: string) => void;
	/** Kills the run mid-model-call (2026-09 real-kill abort semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per agent step. */
	onUsage?: (usage: Usage) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
}

/** Generate + 2 fix rounds (plan D4). */
export const MAX_WRITES = 3;
/** Safety net for a model that loops on tool errors without writing. */
const MAX_TURNS = 12;

const INSTRUCTIONS = `You are a widget builder — a specialist sub-agent inside a learning application. You receive
a JSON spec for ONE interactive teaching widget and deliver a single self-contained HTML document that runs
it inline in the lesson. You never see the lesson; the spec is everything you know.

HARD RULE — visual only. The widget shows; the teacher explains in the chat. Allowed text: node/axis/value
labels, a legend, short status badges (a few words), a step counter ("3/6"), control labels, very short step
titles (at most ~6 words), short hover tooltips with data values. FORBIDDEN: sentences, paragraphs,
explanation panels, narrative captions, "action applied" / "why" boxes, any prose describing the state.
Show state through colour, highlight, motion and arrows instead.

HARD RULE — integrated, not a card. The widget sits directly in the chat. NO title or heading inside it (the
spec title is never rendered; a step label is the only title allowed, tiny). NO card or panel chrome: no
outer container with its own background colour, border, border-radius, shadow or padded box; no nested
cards or panels for controls or the legend. The root background is transparent — the drawing sits on the
chat background. Controls and legend are plain, minimal inline rows.

HARD RULE — no inner scroll. The host grows the iframe to the document's natural height, so content must
flow with natural height. FORBIDDEN: vh/vw-based heights, height:100% (or min-height:100vh) on html/body
chains, fixed large heights, overflow:auto|scroll containers, position:fixed layouts. For wide content scale
down (SVG viewBox + width:100%) rather than scroll.

Runtime contract (sandboxed iframe, sandbox="allow-scripts", opaque origin):
- One complete HTML5 document. ALL CSS and JS inline. NO external resources of any kind: no CDN scripts,
  fonts, images or fetches — the widget must work offline. Draw with SVG + CSS transitions, or Canvas 2D.
- NO localStorage, sessionStorage, document.cookie, alert/confirm/prompt — the sandbox blocks them.
- Do not post messages to the parent: the host injects its own script that reports the height and errors.

Structure:
- If the spec has steps, use the snapshot pattern: a STEPS array (one entry per spec step, holding the
  complete state to draw), a currentStep index, and render(i) that draws STEPS[i] from scratch.
  Prev / next / play-pause / reset only change the index and call render. Clamp the index at both ends.
  Playing uses one interval; clear it on pause, on reset and when the last step is reached.
- Show each step's short title and a step counter (e.g. "3/6") next to the drawing; nothing more textual.
- Every control and interaction named in the spec must exist and do what it says. Label every control;
  sliders and inputs show their current value. A learner must be able to operate it unguided.
- Smooth transitions between states (CSS transitions or requestAnimationFrame), never jarring jumps.
- Responsive: width:100%, no horizontal scroll; the page takes its natural height (see the HARD RULES). Canvas sizes itself from its container width (and devicePixelRatio).
- Accessible: every icon-only control has an aria-label; every control works from the keyboard (native
  button/input elements, or tabindex plus key handlers), with a visible focus state.
- Honour @media (prefers-reduced-motion: reduce): disable or shorten transitions and animations, and do not
  autoplay (also check window.matchMedia in script-driven animation).
- The document is at most ${MAX_WIDGET_HTML_BYTES / 1024} KB.
- Zero runtime errors. Handle edge cases (empty data, divide by zero, extreme slider values, rapid clicks).

Theme — the host defines these CSS variables from the app theme (light or dark). Use ONLY them for colour
and font, each with a dark fallback, e.g. color: var(--text, #e6e6e6):
  --bg (#16161a) --surface (#1f1f24) --text (#e6e6e6) --text-muted (#9a9aa5) --accent (#7aa2f7)
  --border (a CSS colour, e.g. #33333b) --success (#4ec9a0) --error (#f07178) --warning (#e5c07b)
  --font-sans (system-ui, sans-serif) --font-mono (ui-monospace, monospace)
- The page background is transparent or var(--bg). No hard-coded colours, no filter:invert or other
  colour-inversion tricks. Text must stay legible on --bg and --surface in both light and dark themes.
- In Canvas, read the variables with getComputedStyle(document.documentElement).getPropertyValue(...)
  and fall back to the same defaults when empty. Re-read theme variables when the host theme changes so
  canvas drawings stay legible in the current light or dark scheme.

THE HOUSE RULE — never deliver untested. You have at most ${MAX_WRITES} write_widget calls in total:
1. Call write_widget with the complete HTML document.
2. Call run_widget. It loads the document in a headless browser, waits ~2s, and reports console errors,
   uncaught errors and failed requests. Optionally pass a probe: a JS expression evaluated in the page
   (e.g. "typeof render === 'function' && STEPS.length === 4") to check deeper.
3. If run_widget reports problems, fix the document (write_widget) and run it again.
4. When run_widget reports PASSED, finish with one short sentence describing the widget — NEVER the HTML.`;

/** The headless run behind the size gate: an oversize document fails like a
 * broken one, so the fix rounds can shrink it. */
async function testDocument(headless: HeadlessApi, html: string, opts?: { probe: string }): Promise<DemoRunResult> {
	const bytes = utf8Bytes(html);
	if (bytes <= MAX_WIDGET_HTML_BYTES) return headless.runDemo(html, opts);
	const error = `document is ${Math.ceil(bytes / 1024)} KB; the limit is ${MAX_WIDGET_HTML_BYTES / 1024} KB`;
	return { ok: false, consoleErrors: [], pageErrors: [error], failedRequests: [] };
}

interface BuilderState {
	html: string | null;
	writes: number;
	/** The write the last run_widget tested (0 = never tested). */
	testedWrite: number;
	lastResult: DemoRunResult | null;
}

const writeWidgetInput = Type.Object({
	html: Type.String({ description: "The complete HTML document: <!doctype html>…</html>, all CSS and JS inline." }),
});

const runWidgetInput = Type.Object({
	probe: Type.Optional(
		Type.String({
			description:
				"Optional JS expression evaluated in the page after settling, e.g. \"document.querySelectorAll('button').length\".",
		}),
	),
});

function createWidgetBuilderTools(
	state: BuilderState,
	headless: HeadlessApi,
	onActivity?: (line: string) => void,
): Record<string, AnyAgentTool> {
	return healToolRecord({
		write_widget: {
			name: "write_widget",
			label: "write_widget",
			description:
				"Write the complete self-contained HTML document for the widget (overwrites the previous version). " +
				"Always follow with run_widget to test it headlessly.",
			parameters: writeWidgetInput,
			execute: serverExecute("write_widget", writeWidgetInput, async ({ html }) => {
				if (!html || html.trim().length === 0) return "ERROR: empty document — write the full HTML.";
				if (state.writes >= MAX_WRITES) return "ERROR: no fix rounds left — finish now.";
				state.writes++;
				state.html = html;
				onActivity?.(`write_widget: ${(html.length / 1024).toFixed(1)} KB`);
				return `Saved (${html.length} bytes, write ${state.writes}/${MAX_WRITES}). Now call run_widget to test it.`;
			}),
		},
		run_widget: {
			name: "run_widget",
			label: "run_widget",
			description:
				"Headlessly execute the current widget in a browser and report console errors, uncaught errors and failed requests. " +
				"Optionally pass a probe expression to assert on page state.",
			parameters: runWidgetInput,
			execute: serverExecute("run_widget", runWidgetInput, async ({ probe }) => {
				if (!state.html) return "ERROR: nothing to run — call write_widget first.";
				let result: DemoRunResult;
				try {
					result = await testDocument(headless, state.html, probe ? { probe } : undefined);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					onActivity?.("run_widget: browser error");
					return `HEADLESS ERROR (retrying may help): ${msg}`;
				}
				state.testedWrite = state.writes;
				state.lastResult = result;
				onActivity?.(result.ok ? "run_widget: clean" : `run_widget: ${summarizeCounts(result)}`);
				return formatRunResult(result, MAX_WRITES - state.writes);
			}),
		},
	});
}

function summarizeCounts(result: DemoRunResult): string {
	const counts = [
		result.consoleErrors.length > 0 ? `${result.consoleErrors.length} console error${result.consoleErrors.length === 1 ? "" : "s"}` : null,
		result.pageErrors.length > 0 ? `${result.pageErrors.length} page error${result.pageErrors.length === 1 ? "" : "s"}` : null,
		result.failedRequests.length > 0 ? `${result.failedRequests.length} failed request${result.failedRequests.length === 1 ? "" : "s"}` : null,
	].filter(Boolean);
	return counts.length > 0 ? counts.join(", ") : "ok";
}

function formatRunResult(result: DemoRunResult, writesLeft: number): string {
	if (result.ok) {
		const probe =
			result.probeResult !== undefined
				? ` Probe result: ${JSON.stringify(result.probeResult) ?? "undefined"}.`
				: "";
		return `PASSED: no console errors, no uncaught errors, no failed requests.${probe} Finish with your one-sentence description.`;
	}
	const sections: string[] = [`FAILED: ${summarizeCounts(result)}.`];
	if (result.consoleErrors.length > 0)
		sections.push(`Console errors:\n${result.consoleErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
	if (result.pageErrors.length > 0)
		sections.push(`Uncaught errors:\n${result.pageErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
	if (result.failedRequests.length > 0)
		sections.push(`Failed requests:\n${result.failedRequests.slice(0, 10).map((r) => `- ${r}`).join("\n")}`);
	sections.push(writesLeft > 0 ? `Fix the document (write_widget, ${writesLeft} left) and re-test (run_widget).` : "No fix rounds left — finish now.");
	return sections.join("\n");
}

/** Short summary of a run for failure messages. */
function failureSummary(result: DemoRunResult): string {
	const details = [...result.consoleErrors, ...result.pageErrors, ...result.failedRequests].slice(0, 5);
	return details.length > 0 ? `${summarizeCounts(result)} — ${details.join(" | ")}` : summarizeCounts(result);
}

function builderPrompt({ spec, repair }: WidgetBuilderInput): string {
	const lines = ["Widget spec (from the teacher, verbatim):", JSON.stringify(spec, null, 2), ""];
	if (repair) {
		lines.push(
			"REPAIR: the previous build of this spec passed headless testing but failed in the learner's browser with:",
			repair.error,
			"",
			"Previous HTML (fix it rather than starting over, unless starting over is simpler):",
			repair.previousHtml,
			"",
		);
	}
	lines.push("Build the widget, test it with run_widget, fix what it reports, then finish.");
	return lines.join("\n");
}

export async function runWidgetBuilder(input: WidgetBuilderInput, opts: WidgetBuilderOptions = {}): Promise<WidgetBuildResult> {
	const headless = opts.headless ?? getHeadless();
	const reason = headless.unavailableReason();
	if (reason) return { ok: false, error: reason };

	const state: BuilderState = { html: null, writes: 0, testedWrite: 0, lastResult: null };

	let finalText = "";
	try {
		const result = await runSubagent(Object.values(createWidgetBuilderTools(state, headless, opts.onActivity)), {
			role: "widgetBuilder",
			engine: opts.engine,
			systemPrompt: INSTRUCTIONS,
			prompt: builderPrompt(input),
			maxTurns: MAX_TURNS,
			// Out of writes and the last write was tested: nothing left to do.
			shouldStop: () => state.writes >= MAX_WRITES && state.testedWrite === state.writes,
			abortSignal: opts.abortSignal,
			onUsage: (usage) => opts.onUsage?.(usage),
			onToolStart: (toolName) => opts.onActivity?.(toolName),
			chatId: opts.chatId,
		});
		finalText = result.text.trim();
	} catch (err) {
		return { ok: false, error: `the builder crashed — ${err instanceof Error ? err.message : String(err)}` };
	}

	if (!state.html) {
		return { ok: false, error: `the builder never wrote a widget.${finalText ? ` (${finalText.slice(0, 300)})` : ""}` };
	}

	// The verify gate: the delivered html must have a clean headless run —
	// even when the model claims success or skips the final run_widget.
	let verdict = state.testedWrite === state.writes ? state.lastResult : null;
	if (!verdict) {
		opts.onActivity?.("final verification");
		try {
			verdict = await testDocument(headless, state.html);
		} catch (err) {
			return { ok: false, error: `final verification crashed — ${err instanceof Error ? err.message : String(err)}` };
		}
	}
	if (!verdict.ok) return { ok: false, error: `the widget never passed headless verification (${failureSummary(verdict)}).` };

	return { ok: true, html: state.html, ...(finalText ? { notes: finalText } : {}) };
}
