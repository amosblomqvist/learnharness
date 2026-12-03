// Model output must not load remote images, follow links, or run untrusted TeX (images/links/trust are off).
// Paired `$$` in a plain label (e.g. currency) is read as TeX.
// TeX renders in <foreignObject> with OS math fonts, so standalone SVG rasterizers (resvg) can't draw it.

import { render, type MathMarkup, type TextMeasurer } from "pele";
import temml from "temml";

/** px; pele sizes text relative to this, and md-blocks divides its em width cap by it. */
export const MERMAID_FONT_SIZE = 16;

export const PELE_RENDER_OPTIONS = {
	fontFamily: "sans-serif",
	fontSize: MERMAID_FONT_SIZE,
	images: false,
	links: false,
} as const;

const TEMML_OPTIONS = {
	displayMode: false,
	xml: true,
	wrap: "none",
	trust: false,
	throwOnError: true,
	maxSize: [25, 300] as [number, number],
} as const;

// Used before mount (fontFamily undefined) so server and client emit identical SVG.
const SSR_MEASURER: TextMeasurer = {
	width: (text: string, size: number) => Array.from(text).length * size * 0.55,
};

export type DiagramRenderResult = { svg: string; error: null } | { svg: null; error: string };

function estimateMathSize(mathml: string, size: number): { width: number; height: number } {
	const visible = Array.from(mathml.replace(/<[^>]+>/g, "").trim()).length;
	const rows = (mathml.match(/<mtr\b/g) ?? []).length;
	const cells = (mathml.match(/<mtd\b/g) ?? []).length;
	const fracs = (mathml.match(/<mfrac\b/g) ?? []).length;
	const hasScripts = /<(?:msup|msub|msubsup|mover|munder|munderover|msqrt|mroot)\b/.test(mathml);

	let width: number;
	if (rows > 1) {
		const cols = Math.max(1, Math.ceil(cells / rows));
		const perRow = Math.max(cols, visible / rows);
		width = Math.ceil(perRow * size * 0.62 + cols * size * 0.45) + 8;
	} else {
		const effectiveChars = Math.max(1, visible - fracs * 0.6);
		width = Math.ceil(Math.max(size * 0.8, effectiveChars * size * 0.62)) + 4;
	}

	let height: number;
	if (rows > 1) height = Math.ceil(rows * size * 1.25) + 4;
	else if (fracs > 0) height = Math.ceil(size * 1.85) + 4;
	else if (hasScripts) height = Math.ceil(size * 1.35) + 4;
	else height = Math.ceil(size * 1.15) + 4;

	return { width, height };
}

function measureWithProbe(probe: HTMLDivElement, mathml: string, size: number): { width: number; height: number } | null {
	try {
		probe.style.fontSize = `${size}px`;
		probe.innerHTML = mathml;
		const rect = (probe.firstElementChild ?? probe).getBoundingClientRect();
		if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
			return null;
		}
		return { width: Math.ceil(rect.width) + 2, height: Math.ceil(rect.height) + 2 };
	} catch {
		return null;
	} finally {
		probe.textContent = "";
	}
}

function sanitizeIdPrefix(prefix?: string): string | undefined {
	if (!prefix) return undefined;
	const clean = prefix.replace(/[^A-Za-z0-9_-]+/g, "_");
	return clean || undefined;
}

/** Pele must measure the font CSS actually draws, or boxes overflow on non-default fonts.
 *  Pass the chart's own container so other `.lh-prose` elements can't skew it. Undefined during SSR. */
export function resolvedChartFont(el?: Element | null): string | undefined {
	if (typeof document === "undefined" || typeof getComputedStyle !== "function") return undefined;
	const target = el ?? document.querySelector(".lh-prose");
	if (target) return getComputedStyle(target).fontFamily || undefined;
	const probe = document.createElement("span");
	probe.className = "lh-prose";
	probe.style.display = "none";
	document.body?.appendChild(probe);
	const family = getComputedStyle(probe).fontFamily || undefined;
	probe.remove();
	return family;
}

export function renderMermaid(chart: string, fontFamily?: string, idPrefix?: string): DiagramRenderResult {
	let probe: HTMLDivElement | null = null;
	try {
		const canMeasure = Boolean(fontFamily) && typeof document !== "undefined" && Boolean(document.body);
		const math = (tex: string, size: number): MathMarkup | null => {
			let html: string;
			try {
				html = temml.renderToString(tex, TEMML_OPTIONS);
			} catch {
				return null;
			}
			if (!html.includes("<math")) return null;
			if (canMeasure) {
				if (!probe) {
					probe = document.createElement("div");
					probe.className = "pele-math";
					probe.setAttribute("aria-hidden", "true");
					probe.style.cssText =
						"position:fixed;left:-9999px;top:0;visibility:hidden;pointer-events:none;display:inline-block;line-height:normal;white-space:nowrap;";
					document.body.appendChild(probe);
				}
				const measured = measureWithProbe(probe, html, size);
				if (measured) return { html, ...measured };
			}
			return { html, ...estimateMathSize(html, size) };
		};
		const safePrefix = sanitizeIdPrefix(idPrefix);
		const options = fontFamily
			? { ...PELE_RENDER_OPTIONS, fontFamily, math, ...(safePrefix ? { idPrefix: safePrefix } : {}) }
			: { ...PELE_RENDER_OPTIONS, measurer: SSR_MEASURER, math, ...(safePrefix ? { idPrefix: safePrefix } : {}) };
		const { svg } = render(chart, options);
		return { svg, error: null };
	} catch (error) {
		return { svg: null, error: error instanceof Error ? error.message : String(error) };
	} finally {
		(probe as HTMLDivElement | null)?.remove();
	}
}
