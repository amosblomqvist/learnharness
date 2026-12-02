import { Type } from "typebox";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, Usage } from "@earendil-works/pi-ai";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent, subagentEngine } from "./pi-run.ts";
import type { DemoResult } from "../../core/contracts.ts";
import { CUSTOM_PROVIDER } from "../../core/auth-keys.ts";
import { processImage } from "../image-processing/index.ts";
import { getHeadless, type DemoRunResult, type HeadlessApi } from "./headless.ts";
import type { DemoLayoutItem } from "./demo-view.ts";
import { healToolRecord } from "../tools/heal.ts";
import { composeDemoDocument, DEMO_MAX_HEIGHT, DEMO_SCREEN_HEIGHT, DEMO_VIEW_WIDTH, loadDemoMathRuntime } from "../../../lib/demo-document";

/**
 * The demo-builder sub-agent (vision §2 interactive demos + §2.5 "sub-agents
 * verify; they never one-shot"): given a brief it writes a self-contained
 * single-file HTML/JS demo, TESTS IT HEADLESSLY (run_demo), and iterates
 * fix → re-run until clean — before anything reaches the lesson.
 *
 * Shape: a ToolLoopAgent with two executable tools (write_demo / run_demo) —
 * the engine is injectable (tests use a scripted faux engine) and the headless
 * API is injectable (tests use a fake; production uses the app's own
 * Chromium browser service, system Chrome as fallback).
 *
 * Seeing the layout (plan §5): run_demo runs the demo exactly as the card
 * shows it — with the formula runtime, at the lesson's width — and returns a
 * screenshot as the tool result. A model that cannot take images gets a text
 * layout report instead (control and visualization boxes, unrendered
 * formulas); so does a run whose screenshot failed, and a custom endpoint
 * that refuses the image (that turn is retried without it). The builder
 * must have seen its final version: when it finishes without, the code shows
 * it (at most twice), and that look doubles as the delivery verification.
 *
 * Failure semantics (decided in the W6 brief): `tested: true` means "the
 * verify loop ran"; on failure the result is { title, html: "", tested: true,
 * notes: "FAILED: <reason>" } — the card renders the failure note, no iframe.
 * The job wrapper treats html === "" as failure and marks the job error.
 */

export interface DemoBuilderInput {
	title: string;
	brief: string;
}

export interface DemoBuilderOptions {
	/** Test seam: scripted engine; production uses the demoBuilder role. */
	engine?: PiEngine;
	headless?: HeadlessApi;
	/** Optional assistant-turn cap; omitted = no turn-count limit. */
	maxSteps?: number;
	/** Live activity-line callback (updates the job record). */
	onActivity?: (line: string) => void;
	/** Kills the run mid-model-call (2026-09 real-kill abort semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per agent step, folded into JobRecord.usage. */
	onUsage?: (usage: Usage) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
}

/** How run_demo shows the builder its layout: a screenshot, or the text
 *  layout report for a model that cannot see images (plan §5.6). */
type LookMode = "screenshot" | "report";

/** Forced looks when the builder finishes without seeing its final version. */
const MAX_FORCED_LOOKS = 2;

const tick = "`";

function builderInstructions(look: LookMode): string {
	const shot = look === "screenshot";
	const seen = shot ? "screenshot" : "layout report";
	const returns = shot
		? "— and returns a SCREENSHOT of the whole demo as the learner first sees it"
		: "— and, because your model cannot see images, returns a LAYOUT REPORT: the position and size in px of every control and visualization, and any text still showing math delimiters";
	return String.raw`You are a demo builder — a specialist sub-agent inside a learning application. You
receive a brief for ONE interactive teaching instrument and deliver a single self-contained HTML document
that runs it. You never see the lesson; the brief is everything you know.

Runtime contract (the document runs in a sandboxed iframe, sandbox="allow-scripts", opaque origin):
- Single file. Vanilla JS + Canvas 2D or SVG. CDN imports (e.g. a plotting library) are allowed
  when they genuinely help — but prefer dependency-free; you own the failure if a CDN import fails.
  Never load a math-typesetting library (KaTeX, MathJax): the app renders math for you (see Math below).
- NO localStorage, sessionStorage, or document.cookie — the sandbox makes them throw.
- The parent sizes the iframe to the document height automatically; just build normal flowing layout.
  Make the demo fill the width and size its own height sensibly.
- The lesson shows the demo about ${DEMO_VIEW_WIDTH} px wide (narrower on small windows — let side-by-side blocks
  wrap below about 560 px) and cuts it off at ${DEMO_MAX_HEIGHT} px tall.
- The iframe never scrolls: the learner scrolls the lesson around it and sees about ${DEMO_SCREEN_HEIGHT} px of the demo
  at a time. So position: sticky/fixed bars do not stay on screen, and vh units measure the demo itself,
  not the learner's screen.

Layout — the learner must SEE what a control changes while operating it:
- Put every control directly above the visualization it drives, adjacent to it. No separate control
  panel at the top, side, or bottom of the demo.
- When one control drives several visualizations, EITHER lay those visualizations out to fit within one
  screen (about ${DEMO_SCREEN_HEIGHT} px tall) together with the control — side by side where the width allows — OR place
  a synchronized duplicate of the control directly above each visualization (moving either copy moves
  the other, and their readouts always agree).

Math — the app renders LaTeX in your text with KaTeX, exactly like the lesson's chat:
- Write EVERY formula, variable, symbol, and quantity with a unit in LaTeX between delimiters: $...$
  inline, $$...$$ for a displayed equation. This holds for headings, labels, explanations, legends,
  and live readouts. Keep ordinary words outside the
  delimiters: "$u_f$ 滞后 $u_o$", "$\varphi_F = -11.6^\circ$", "$f_0 = \dfrac{1}{2\pi RC}$". Never
  plain-text stand-ins like u_f, phi_F or f0.
- Live readouts re-render automatically. Whenever a value changes, assign the element's whole text,
  delimiters included:
    readout.textContent = String.raw${tick}$\varphi_F = ${tick} + phi.toFixed(1) + String.raw${tick}^\circ$${tick};
  In ordinary JS strings every backslash must be doubled ("$\\varphi$") — a single one is silently
  eaten ("\v" is a control character) — so prefer String.raw. Always assign an element's textContent or
  innerHTML; never edit a text node's nodeValue/data, and never read numbers back out of an element that
  shows math — keep values in JS variables.
- Math renders only in ordinary HTML text — not inside <canvas>, SVG, <input>, <select>/<option>,
  <textarea>, <code>, or <pre>. Text drawn on a canvas or in SVG (axis and tick labels) stays plain: put
  a chart's formulas in an HTML caption or legend right next to it.
- In HTML markup write \lt and \gt (or &lt;) for < and > inside formulas; textContent assignments may use
  them directly. A literal dollar sign is \$ in HTML and String.raw${tick}\$${tick} in JS.
- Scope your CSS with classes or ids: global rules on span or svg elements also hit rendered formulas.
- run_demo fails on any formula KaTeX cannot parse and names it — fix the LaTeX.

Build quality:
- The demo must directly serve the brief: every control named in the brief must exist and do the thing.
- Controls need labels; sliders/inputs need current-value readouts. A learner should operate it unguided.
- Smooth enough interaction; requestAnimationFrame for animation, not setInterval when it matters.
- Dark-mode neutral: pick a clean light background for the demo area so it reads on any card.

THE HOUSE RULE — never deliver untested, never deliver unseen:
1. Call write_demo with the complete HTML document.
2. Call run_demo. It loads the file in a headless browser at the lesson's width, waits ~2s, and reports
   console errors, uncaught errors (window.onerror), failed requests, and formulas KaTeX could not parse
   ${returns}. Optionally pass a probe: a
   JS expression evaluated in the page (e.g. "typeof window.simulate === 'function'" or a state
   assertion) to check deeper; the ${seen} is taken after the probe runs.
3. If run_demo reports problems, FIX the document and call write_demo again, then run_demo again.
4. ${shot ? "LOOK at the screenshot" : "READ the layout report"} before finishing:
   - Is every control directly above the visualization it drives? Holding any slider, would the learner
     see everything it changes within one screen (about ${DEMO_SCREEN_HEIGHT} px)?
   - Is every formula rendered as math — no raw $, \, _ or ^ characters showing ${shot ? "anywhere" : "as raw text in the report"}?
   - Is anything clipped, overlapping, unreadably small, or blank (an empty canvas or chart)?
   Fix what is wrong with write_demo and run run_demo again.
5. Finish only when your LAST run_demo PASSED and you have looked at its ${seen} and found the layout
   right. Your final message is 1-3 sentences of NOTES for the teacher (what the demo shows, its
   controls, what to try) — NEVER the HTML itself.

Never claim success you did not see: a PASSED run_demo whose ${seen} you checked is the only definition of done.`;
}

function userPrompt(title: string, brief: string, look: LookMode): string {
	return [
		`Demo title: ${title}`,
		`Brief (all you know about the lesson — this comes from the teacher, verbatim):`,
		brief,
		"",
		`Build the demo, test it with run_demo, ${look === "screenshot" ? "look at the screenshot" : "read the layout report"}, iterate until it PASSED and the layout is right, then finish with your notes.`,
	].join("\n");
}

function forcedLookMessage(look: LookMode): string {
	const what = look === "screenshot" ? "screenshot" : "layout report";
	return `You finished without looking at the final version of your demo. Here is its run_demo result and ${what}. If it PASSED and the layout is right, reply with just your notes; otherwise fix it with write_demo and run run_demo again.`;
}

interface BuilderState {
	html: string | null;
	/** The html that the last run_demo tested (null = never tested). */
	testedHtml: string | null;
	lastResult: DemoRunResult | null;
	/** Who ran lastResult: the builder's run_demo, or the delivery gate's look. */
	lastRunBy: "builder" | "gate" | null;
	/** The html whose run showed the builder its layout (screenshot or report). */
	lookedHtml: string | null;
	look: LookMode;
}

/** One run of the current demo, as the builder sees it. */
interface Look {
	result: DemoRunResult;
	/** The run_demo text, in the current look mode. */
	text: string;
	/** The same run as a layout report — what replaces a refused image. */
	reportText: string;
	image?: { data: string; mimeType: string };
	/** A screenshot or a layout report reached the builder. */
	looked: boolean;
}

type LookAt = (html: string, opts: { probe?: string; by: "builder" | "gate" }) => Promise<Look>;

const writeDemoInput = Type.Object({
	html: Type.String({ description: "The complete HTML document: <!doctype html>…</html>, all JS inline." }),
});

const runDemoInput = Type.Object({
	probe: Type.Optional(
		Type.String({
			description:
				"Optional JS expression evaluated in the page after settling, e.g. \"document.querySelectorAll('input').length\".",

		}),
	),
});

export function createDemoBuilderTools(
	state: BuilderState,
	headless: HeadlessApi,
	lookAt: LookAt,
	/** run_demo results that carried an image: toolCallId → their report text. */
	imageFallbacks: Map<unknown, string>,
	onActivity?: (line: string) => void,
): Record<string, AgentTool<any>> {
	return healToolRecord({
		write_demo: {
			name: "write_demo",
			label: "write_demo",
			description:
				"Write the complete self-contained HTML document for the demo (overwrites any previous version). " +
				"Always follow with run_demo to test it headlessly.",
			parameters: writeDemoInput,
			execute: serverExecute("write_demo", writeDemoInput, async ({ html }) => {
				if (!html || html.trim().length === 0) return "ERROR: empty document — write the full HTML.";
				state.html = html;
				onActivity?.(`write_demo: ${(html.length / 1024).toFixed(1)} KB`);
				return `Saved (${html.length} bytes). Now call run_demo to test it — never deliver untested.`;
			}),
		},
		run_demo: {
			name: "run_demo",
			label: "run_demo",
			description:
				"Headlessly execute the current demo at the lesson's width and report console errors, uncaught errors, failed requests, and formulas KaTeX could not parse. " +
				"Returns a screenshot of the demo (a layout report for text-only models), taken after the optional probe runs. " +
				"Optionally pass a probe expression to assert on page state.",
			parameters: runDemoInput,
			execute: serverExecute("run_demo", runDemoInput, async ({ probe }, { toolCallId }) => {
				if (!state.html) return "ERROR: nothing to run — call write_demo first.";
				const reason = headless.unavailableReason();
				if (reason) return `HEADLESS UNAVAILABLE: ${reason}`;
				let seen: Look;
				try {
					seen = await lookAt(state.html, { probe, by: "builder" });
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					onActivity?.("run_demo: browser error");
					return `HEADLESS ERROR (retrying may help): ${msg}`;
				}
				onActivity?.(
					seen.result.ok ? "run_demo: clean" : `run_demo: ${summarizeCounts(seen.result)}`,
				);
				if (!seen.image) return seen.text;
				imageFallbacks.set(toolCallId, seen.reportText);
				return { text: seen.text, images: [seen.image] } satisfies ImageFileResult;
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

function layoutItem(item: DemoLayoutItem): string {
	const { x, y, width, height } = item.box;
	return `- ${item.kind}${item.id ? ` #${item.id}` : ""}${item.label ? ` "${item.label}"` : ""} at x ${x}, y ${y}, ${width}×${height} px`;
}

function rawMathList(rawMath: string[]): string {
	return rawMath.length > 0 ? rawMath.map((text) => `- "${text}"`).join("\n") : "(none)";
}

/** The run_demo text. `mode` is how the builder sees layouts; `image` says
 *  whether a screenshot goes with this text. */
export function formatRunResult(
	result: DemoRunResult,
	how: { mode: LookMode; image: boolean; screenshotError?: string } = { mode: "screenshot", image: false },
): string {
	const view = result.view;
	const sections: string[] = [];
	if (result.ok) {
		const probe =
			result.probeResult !== undefined
				? ` Probe result: ${JSON.stringify(result.probeResult) ?? "undefined"}.`
				: "";
		const next = !view
			? " If you are satisfied, finish with your notes; otherwise keep improving and re-test."
			: how.image
				? ` The screenshot shows the demo ${view.width} px wide and ${view.documentHeight ?? "?"} px tall; the learner sees about ${DEMO_SCREEN_HEIGHT} px at a time. Look at it: is every control directly above what it drives, every formula rendered, nothing clipped or blank? If so, finish with your notes; otherwise fix and re-test.`
				: view.layout
					? " Read the layout report: is every control directly above what it drives, every formula rendered, nothing clipped or overlapping? If so, finish with your notes; otherwise fix and re-test."
					: "";
		sections.push(`PASSED: no console errors, no uncaught errors, no failed requests.${probe}${next}`);
	} else {
		sections.push(`FAILED: ${summarizeCounts(result)}.`);
		if (result.consoleErrors.length > 0)
			sections.push(`Console errors:\n${result.consoleErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
		if (result.pageErrors.length > 0)
			sections.push(`Uncaught errors:\n${result.pageErrors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`);
		if (result.failedRequests.length > 0)
			sections.push(`Failed requests:\n${result.failedRequests.slice(0, 10).map((r) => `- ${r}`).join("\n")}`);
		sections.push(`Fix the document (write_demo) and re-test (run_demo).${how.image ? " The screenshot shows the current state." : ""}`);
	}
	if (!view) return sections.join("\n");
	if (how.mode === "screenshot" && !how.image) {
		const reason = how.screenshotError ?? view.screenshotError ?? "no image";
		sections.push(
			view.layout
				? `SCREENSHOT UNAVAILABLE (${reason}) — the layout report below stands in for it.`
				: `SCREENSHOT UNAVAILABLE (${reason}) — the layout could not be checked this run.`,
		);
	} else if (how.mode === "report" && !view.layout) {
		sections.push(`LAYOUT REPORT UNAVAILABLE (${view.layoutError ?? "unknown error"}) — the layout could not be checked this run.`);
	}
	if (view.layout && !how.image) {
		sections.push(
			[
				`LAYOUT REPORT (${view.width} px wide, ${view.documentHeight ?? "?"} px tall; the learner sees about ${DEMO_SCREEN_HEIGHT} px at a time):`,
				"Controls:",
				view.layout.controls.length > 0 ? view.layout.controls.map(layoutItem).join("\n") : "(none)",
				"Visualizations:",
				view.layout.visualizations.length > 0 ? view.layout.visualizations.map(layoutItem).join("\n") : "(none)",
				"Text still showing math delimiters:",
				rawMathList(view.layout.rawMath),
			].join("\n"),
		);
	} else if (view.layout && view.layout.rawMath.length > 0) {
		sections.push(`Text still showing math delimiters:\n${rawMathList(view.layout.rawMath)}`);
	}
	if (view.documentHeight !== undefined && view.documentHeight > DEMO_MAX_HEIGHT) {
		sections.push(`The demo is ${view.documentHeight} px tall, but the lesson cuts it off at ${DEMO_MAX_HEIGHT} px.`);
	}
	return sections.join("\n");
}

/** Short summary of a run for failure notes. */
function failureSummary(result: DemoRunResult | null): string {
	if (!result) return "never tested";
	const details = [...result.consoleErrors, ...result.pageErrors, ...result.failedRequests].slice(0, 5);
	return details.length > 0 ? `${summarizeCounts(result)} — ${details.join(" | ")}` : summarizeCounts(result);
}

type LooseMessage = { role?: string; content?: unknown; stopReason?: string; toolCallId?: string };

function hasImage(message: AgentMessage): boolean {
	const m = message as LooseMessage;
	return (m.role === "toolResult" || m.role === "user") && Array.isArray(m.content) && m.content.some((part: { type?: string }) => part.type === "image");
}

/** True when the request that failed was the first to carry an image: no
 *  model reply has succeeded since the first image entered the transcript. */
function imageRefused(messages: AgentMessage[]): boolean {
	const first = messages.findIndex(hasImage);
	if (first < 0) return false;
	return !messages.slice(first + 1).some((message) => {
		const m = message as LooseMessage;
		return m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted";
	});
}

/** The transcript to retry from, without its images: the refused reply is
 *  dropped, and each image result becomes its layout-report text. */
function withoutImages(messages: AgentMessage[], fallbacks: Map<unknown, string>): AgentMessage[] {
	const out = [...messages];
	while (out.length > 0 && (out[out.length - 1] as LooseMessage).role === "assistant") out.pop();
	return out.map((message) => {
		if (!hasImage(message)) return message;
		const m = message as LooseMessage;
		const replacement = fallbacks.get(m.role === "toolResult" ? m.toolCallId : message);
		const kept = (m.content as Array<TextContent | ImageContent>).filter((part) => part.type !== "image");
		const content: TextContent[] = replacement !== undefined
			? [{ type: "text", text: replacement }]
			: [...(kept as TextContent[]), { type: "text", text: "(The screenshot was removed: this model does not accept images.)" }];
		return { ...message, content } as AgentMessage;
	});
}

export async function runDemoBuilder(input: DemoBuilderInput, opts: DemoBuilderOptions = {}): Promise<DemoResult> {
	const headless = opts.headless ?? getHeadless();
	const title = input.title.trim() || "Interactive demo";
	const brief = input.brief.trim() || "(no brief)";
	const notes = (text: string) => (text.trim() ? text.trim() : undefined);
	const crashed = (err: unknown): DemoResult => ({
		title,
		html: "",
		tested: true,
		notes: `FAILED: the builder crashed — ${err instanceof Error ? err.message : String(err)}`,
	});

	const reason = headless.unavailableReason();
	if (reason) {
		return { title, html: "", tested: true, notes: `FAILED: ${reason}` };
	}

	let engine: PiEngine;
	try {
		engine = subagentEngine("demoBuilder", opts.engine);
	} catch (err) {
		return crashed(err);
	}
	// The card's formula runtime, so run_demo shows what the learner will see.
	const mathRuntime = await loadDemoMathRuntime();
	// Custom endpoints are always marked image-capable; whether one really
	// takes images shows only when it refuses one (§5.6).
	const customEndpoint = engine.model.provider === CUSTOM_PROVIDER.id;
	const state: BuilderState = {
		html: null,
		testedHtml: null,
		lastResult: null,
		lastRunBy: null,
		lookedHtml: null,
		look: engine.model.input.includes("image") ? "screenshot" : "report",
	};

	const lookAt: LookAt = async (html, { probe, by }) => {
		const result = await headless.runDemo(composeDemoDocument(html, mathRuntime), {
			...(probe ? { probe } : {}),
			view: { screenshot: state.look === "screenshot" },
		});
		state.testedHtml = html;
		state.lastResult = result;
		state.lastRunBy = by;
		let image: Look["image"];
		let hints: string[] = [];
		let screenshotError: string | undefined;
		if (state.look === "screenshot" && result.view?.screenshot) {
			const shown = await processImage(result.view.screenshot, "image/png", {
				resizeOptions: engine.model.inputLimits?.images?.resize,
			});
			if (shown.ok) {
				image = { data: shown.data, mimeType: shown.mimeType };
				hints = shown.hints;
			} else screenshotError = shown.message;
		}
		const looked = image !== undefined || result.view?.layout !== undefined;
		if (looked) state.lookedHtml = html;
		return {
			result,
			text: [formatRunResult(result, { mode: state.look, image: image !== undefined, screenshotError }), ...hints].join("\n"),
			reportText: formatRunResult(result, { mode: "report", image: false }),
			...(image ? { image } : {}),
			looked,
		};
	};

	const imageFallbacks = new Map<unknown, string>();
	const tools = Object.values(createDemoBuilderTools(state, headless, lookAt, imageFallbacks, opts.onActivity));
	/** The conversation so far (the prompt included), for continuations. */
	let transcript: AgentMessage[] = [];

	const runBuilder = async (messages?: AgentMessage[]): Promise<string> => {
		const seen: AgentMessage[] = [];
		try {
			const result = await runSubagent(tools, {
				role: "demoBuilder",
				engine,
				systemPrompt: builderInstructions(state.look),
				...(messages ? { messages } : { prompt: userPrompt(title, brief, state.look) }),
				maxTurns: opts.maxSteps,
				abortSignal: opts.abortSignal,
				onUsage: (usage) => opts.onUsage?.(usage),
				onToolStart: (toolName) => opts.onActivity?.(toolName),
				onEvent: (event) => {
					if (event.type === "message_end") seen.push(event.message);
				},
				chatId: opts.chatId,
			});
			transcript = [...(messages ?? []), ...result.newMessages];
			return result.text;
		} catch (err) {
			const sofar = [...(messages ?? []), ...seen];
			const aborted = opts.abortSignal?.aborted || (err instanceof Error && err.name === "AbortError");
			// A rate limit, server error or network failure says nothing about images.
			const transient = /\b(429|5\d\d)\b|rate.?limit|overloaded|timed? ?out|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|network/i.test(
				err instanceof Error ? err.message : String(err),
			);
			if (aborted || transient || !customEndpoint || state.look !== "screenshot" || !imageRefused(sofar)) throw err;
			// The endpoint refused the screenshot: retry that turn without
			// images, on layout reports from now on.
			state.look = "report";
			if (state.lookedHtml === state.testedHtml && !state.lastResult?.view?.layout) state.lookedHtml = null;
			opts.onActivity?.("run_demo: the model refused the screenshot — using layout reports");
			return runBuilder(withoutImages(sofar, imageFallbacks));
		}
	};

	let finalText = "";
	try {
		finalText = await runBuilder();
		// Never deliver unseen: show the builder the version it finished on.
		for (let forced = 0; state.html && state.lookedHtml !== state.html && forced < MAX_FORCED_LOOKS; forced++) {
			opts.onActivity?.("run_demo: showing the final version");
			let seen: Look;
			try {
				seen = await lookAt(state.html, { by: "gate" });
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return { title, html: "", tested: true, notes: `FAILED: final verification crashed — ${msg}` };
			}
			if (!seen.looked) {
				const why = seen.result.view?.screenshotError ?? seen.result.view?.layoutError ?? "no screenshot or layout report";
				return { title, html: "", tested: true, notes: `FAILED: the layout of the final demo could not be checked (${why}).` };
			}
			const text = `${forcedLookMessage(state.look)}\n\n${seen.text}`;
			const look: AgentMessage = {
				role: "user",
				content: seen.image ? [{ type: "text", text }, { type: "image", ...seen.image }] : text,
				timestamp: Date.now(),
			};
			if (seen.image) imageFallbacks.set(look, `${forcedLookMessage("report")}\n\n${seen.reportText}`);
			finalText = await runBuilder([...transcript, look]);
		}
	} catch (err) {
		return crashed(err);
	}

	// The model produced nothing.
	if (!state.html) {
		return {
			title,
			html: "",
			tested: true,
			notes: `FAILED: the builder never wrote a demo.${finalText ? ` (${finalText.slice(0, 300)})` : ""}`,
		};
	}

	// The verify gate: the delivered html must have a clean headless run —
	// even when the model claims success or forgets the final run_demo. A
	// forced look of this very html already was that run.
	if (state.testedHtml !== state.html || !state.lastResult?.ok) {
		if (state.testedHtml === state.html && state.lastRunBy === "gate") {
			return {
				title,
				html: "",
				tested: true,
				notes: `FAILED: the demo never passed headless verification (${failureSummary(state.lastResult)}).`,
			};
		}
		opts.onActivity?.("final verification");
		let verify: DemoRunResult;
		try {
			verify = await headless.runDemo(composeDemoDocument(state.html, mathRuntime));
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return { title, html: "", tested: true, notes: `FAILED: final verification crashed — ${msg}` };
		}
		state.lastResult = verify;
		if (!verify.ok) {
			return {
				title,
				html: "",
				tested: true,
				notes: `FAILED: the demo never passed headless verification (${failureSummary(verify)}).`,
			};
		}
	}

	return { title, html: state.html, tested: true, notes: notes(finalText) };
}
