import type { Page } from "puppeteer-core";
import { DEMO_INITIAL_HEIGHT, DEMO_MAX_HEIGHT, DEMO_MIN_HEIGHT, DEMO_VIEW_WIDTH } from "../../../lib/demo-document";

/**
 * How a demo looks in the lesson (plan §5), for run_demo: the page is laid
 * out like the card's auto-sized iframe — DEMO_VIEW_WIDTH wide, starting
 * DEMO_INITIAL_HEIGHT tall, then grown to the document's height (clamped like
 * the card) — and then measured. The LAYOUT REPORT (controls and
 * visualizations with their boxes, text still showing raw math delimiters)
 * needs no painting; the SCREENSHOT does, and is optional.
 *
 * Capture problems never change a run's verdict: they land in the view's
 * own error fields, never in pageErrors.
 *
 * In-page code is passed as source strings, not functions: a transpiler's
 * helpers (tsx's __name) inside a serialized function break page.evaluate.
 */

export interface DemoLayoutBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface DemoLayoutItem {
	/** "slider", "number input", "button", "select", "canvas", "svg", … */
	kind: string;
	id: string;
	/** Its label as text; rendered formulas read back as $tex$. */
	label: string;
	box: DemoLayoutBox;
}

export interface DemoLayout {
	controls: DemoLayoutItem[];
	visualizations: DemoLayoutItem[];
	/** Visible text that still shows math delimiters (not rendered). */
	rawMath: string[];
}

export interface DemoView {
	/** The width the demo was laid out at. */
	width: number;
	/** The document's height there; the card shows at most DEMO_MAX_HEIGHT. */
	documentHeight?: number;
	layout?: DemoLayout;
	layoutError?: string;
	/** PNG of the demo as laid out, at most DEMO_MAX_HEIGHT tall. */
	screenshot?: Buffer;
	screenshotError?: string;
}

/** Past this much of a run the screenshot is skipped, so run_demo stays
 *  inside the 30 s per-tool guard (tool-execute.ts). */
const SCREENSHOT_DEADLINE_MS = 20_000;
/** Plan §5.9: a screenshot gets 4 s, and once one hangs this process stops
 *  taking them — run_demo falls back to the layout report. (Test seam.) */
export const screenshotState = { hung: false, timeoutMs: 4_000 };

type ViewPage = Pick<Page, "setViewport" | "evaluate" | "screenshot">;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Before the document loads: the card's width and first height. */
export async function prepareDemoView(page: ViewPage): Promise<string | null> {
	try {
		await page.setViewport({ width: DEMO_VIEW_WIDTH, height: DEMO_INITIAL_HEIGHT, deviceScaleFactor: 1 });
		return null;
	} catch (err) {
		return `could not set the lesson's width (${message(err)})`;
	}
}

/** The view fields for a run whose page never got measured. */
export function unavailableDemoView(reason: string): DemoView {
	return { width: DEMO_VIEW_WIDTH, layoutError: reason, screenshotError: reason };
}

// The bridge's own height formula (demo-card.tsx DEMO_BRIDGE_SCRIPT).
const MEASURE_SOURCE = `(() => {
	const b = document.body;
	if (!b) return document.documentElement.scrollHeight;
	const cs = getComputedStyle(b);
	const h = Math.max(b.scrollHeight, b.getBoundingClientRect().height) + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
	return Math.ceil(h);
})()`;

const FONTS_SOURCE = `Promise.race([
	document.fonts ? document.fonts.ready.then(() => true) : true,
	new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
])`;

const LAYOUT_SOURCE = String.raw`(() => {
	const LIMIT = 40;
	const box = (el) => {
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY), width: Math.round(r.width), height: Math.round(r.height) };
	};
	const shown = (el) => {
		const r = el.getBoundingClientRect();
		if (r.width < 1 || r.height < 1) return false;
		const cs = getComputedStyle(el);
		return cs.visibility !== "hidden" && cs.display !== "none";
	};
	const textOf = (node) => {
		let out = "";
		for (const child of node.childNodes) {
			if (child.nodeType === 3) out += child.data;
			else if (child.nodeType !== 1) continue;
			else if (child.classList.contains("lh-math")) out += "$" + (child.getAttribute("data-tex") || "") + "$";
			else if (!/^(SCRIPT|STYLE|SELECT|TEXTAREA)$/i.test(child.tagName)) out += textOf(child);
		}
		return out;
	};
	const clip = (text) => {
		const s = String(text || "").replace(/\s+/g, " ").trim();
		return s.length > 80 ? s.slice(0, 79) + "…" : s;
	};
	const labelOf = (el) => {
		const aria = el.getAttribute("aria-label");
		if (aria) return clip(aria);
		const by = el.getAttribute("aria-labelledby");
		const named = by && document.getElementById(by.split(/\s+/)[0]);
		if (named) return clip(textOf(named));
		if (el.labels && el.labels.length > 0) return clip(textOf(el.labels[0]));
		if (el.tagName === "BUTTON") return clip(textOf(el));
		if (el.tagName === "INPUT" && /^(button|submit|reset)$/.test(el.type)) return clip(el.value);
		return clip(el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("name") || "");
	};
	const controls = [];
	for (const el of document.querySelectorAll("input, select, button, textarea")) {
		if (controls.length >= LIMIT) break;
		if (el.type === "hidden" || !shown(el)) continue;
		const kind = el.tagName === "INPUT" ? (el.type === "range" ? "slider" : el.type + " input") : el.tagName.toLowerCase();
		controls.push({ kind, id: el.id || "", label: labelOf(el), box: box(el) });
	}
	const visualizations = [];
	for (const el of document.querySelectorAll("canvas, svg, img, video, [role=img]")) {
		if (visualizations.length >= LIMIT) break;
		if (el.closest(".lh-math, .katex")) continue;
		if (el.parentElement && el.parentElement.closest("svg")) continue;
		if (!shown(el)) continue;
		const b = box(el);
		if (b.width < 100 || b.height < 60) continue;
		const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || "";
		visualizations.push({ kind: el.tagName.toLowerCase(), id: el.id || "", label: clip(label), box: b });
	}
	const rawMath = [];
	const RAW = /\$\$[\s\S]+?\$\$|\$[^$\s](?:[^$]*[^$\s])?\$(?!\d)|\\\(|\\\[|\\[a-zA-Z]{2,}/;
	const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node && rawMath.length < 10; node = walker.nextNode()) {
		const parent = node.parentElement;
		if (!parent || parent.closest("script, style, noscript, template, .lh-math, .lh-dollar, .katex")) continue;
		if (!RAW.test(node.data) || !shown(parent)) continue;
		rawMath.push(clip(node.data));
	}
	return { controls, visualizations, rawMath };
})()`;

/** Grow the viewport to the document, then take the layout report and
 *  (optionally) the screenshot. Never throws. */
export async function captureDemoView(
	page: ViewPage,
	opts: { screenshot: boolean; startedAt: number; viewportError?: string | null },
): Promise<DemoView> {
	if (opts.viewportError) return unavailableDemoView(opts.viewportError);
	const view: DemoView = { width: DEMO_VIEW_WIDTH };
	try {
		await page.evaluate(FONTS_SOURCE).catch(() => {});
		// Like the card's ResizeObserver loop: size to the content, let it
		// relayout (vh units, wrapping), size again if it moved.
		let height = 0;
		for (let pass = 0; pass < 2; pass++) {
			const measured = Number(await page.evaluate(MEASURE_SOURCE));
			if (!Number.isFinite(measured) || measured === height) break;
			height = measured;
			const viewHeight = Math.min(Math.max(Math.round(height), DEMO_MIN_HEIGHT), DEMO_MAX_HEIGHT);
			await page.setViewport({ width: DEMO_VIEW_WIDTH, height: viewHeight, deviceScaleFactor: 1 });
			await wait(150);
		}
		view.documentHeight = height;
	} catch (err) {
		return unavailableDemoView(`the demo could not be measured (${message(err)})`);
	}
	try {
		view.layout = (await page.evaluate(LAYOUT_SOURCE)) as DemoLayout;
	} catch (err) {
		view.layoutError = message(err);
	}
	if (opts.screenshot) {
		const elapsed = Date.now() - opts.startedAt;
		if (screenshotState.hung) view.screenshotError = "an earlier screenshot hung, so this session uses layout reports";
		else if (elapsed > SCREENSHOT_DEADLINE_MS) view.screenshotError = `skipped: the run already took ${Math.round(elapsed / 1000)} s`;
		else {
			const shot = page.screenshot({ type: "png" });
			const limit = screenshotState.timeoutMs;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<"timeout">((resolve) => {
				timer = setTimeout(() => resolve("timeout"), limit);
			});
			try {
				const png = await Promise.race([shot, timeout]);
				if (png === "timeout") {
					screenshotState.hung = true;
					shot.catch(() => {});
					view.screenshotError = `timed out after ${limit / 1000} s`;
				} else view.screenshot = Buffer.from(png);
			} catch (err) {
				view.screenshotError = message(err);
			} finally {
				clearTimeout(timer);
			}
		}
	}
	return view;
}
