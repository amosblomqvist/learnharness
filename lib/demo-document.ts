/**
 * Demo documents as the learner sees them (plan §5): the geometry the demo
 * builder designs for, and the display-time composition shared by the demo
 * card, its HTML download and run_demo — one string everywhere, so the
 * builder's screenshot shows what the learner gets. The stored
 * DemoResult.html never changes: old demos gain formulas at display time.
 */

/** The demo's width in the lesson: the 1440 px default window with the
 *  sidebar open, minus the transcript padding, scrollbar and card chrome. */
export const DEMO_VIEW_WIDTH = 1062;
/** How much of a demo the learner sees at once in that window. */
export const DEMO_SCREEN_HEIGHT = 600;
/** The card's iframe height limits; it shows the demo before its first resize at DEMO_INITIAL_HEIGHT. */
export const DEMO_MIN_HEIGHT = 80;
export const DEMO_MAX_HEIGHT = 2400;
export const DEMO_INITIAL_HEIGHT = 360;

const OWN_TYPESETTER = /(?:katex|mathjax|temml)/i;

/** True when the demo loads its own math typesetter (KaTeX, MathJax, Temml)
 *  from a script, stylesheet or module import: it keeps it, alone (§5.2). */
export function demoOwnsMath(html: string): boolean {
	for (const match of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
		if (OWN_TYPESETTER.test(match[1] ?? match[2] ?? match[3] ?? "")) return true;
	}
	for (const match of html.matchAll(/\bimport\b[^"'`;]*?["'`]([^"'`]+)["'`]/g)) {
		if (OWN_TYPESETTER.test(match[1] ?? "")) return true;
	}
	return false;
}

/** Insert markup just before the document's LAST </body> (a script that
 *  mentions "</body>" in a string comes earlier), or append it. */
export function injectBeforeBodyEnd(html: string, snippet: string): string {
	let at = -1;
	for (const match of html.matchAll(/<\/body\s*>/gi)) at = match.index;
	return at < 0 ? `${html}${snippet}` : `${html.slice(0, at)}${snippet}${html.slice(at)}`;
}

/** The demo with the formula runtime (null = unavailable: the raw demo). */
export function composeDemoDocument(html: string, mathRuntime: string | null): string {
	return mathRuntime && !demoOwnsMath(html) ? injectBeforeBodyEnd(html, mathRuntime) : html;
}

// The runtime is ~650 KB: loaded on first use, once per process. A failed
// load is not cached, so the next caller retries.
let loadedRuntime: string | undefined;
let pendingRuntime: Promise<string | null> | undefined;

export function loadDemoMathRuntime(): Promise<string | null> {
	if (loadedRuntime !== undefined) return Promise.resolve(loadedRuntime);
	pendingRuntime ??= import("./demo-math-runtime.generated.js").then(
		(module) => (loadedRuntime = module.DEMO_MATH_RUNTIME),
		() => {
			pendingRuntime = undefined;
			return null;
		},
	);
	return pendingRuntime;
}

/** The runtime when it has already loaded (no await), else undefined. */
export function loadedDemoMathRuntime(): string | undefined {
	return loadedRuntime;
}
