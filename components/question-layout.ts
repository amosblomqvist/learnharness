// Stacked: the card widens to its widest unbreakable content, capped at the transcript.
// Two columns (options only), when the question is at least as tall as the answer:
// each column 23rem..70ch, picking the lowest card height, then the narrowest widths.
// Heights come from a callback so the solver stays testable without a browser.

/** px, padding and borders included. */
export interface ColumnSpec {
	// max(23rem, widest unbreakable content).
	min: number;
	// Also covers diagram/image natural width.
	preferredMin: number;
	// max(70ch, unbreakable, media natural) incl. padding.
	max: number;
	height(width: number): number;
	// When present the solver chooses only among these, so every height it compares was measured.
	widths?: readonly number[];
}

/** `binding`: a wider budget could change the result. */
export type QuestionLayout =
	| { kind: "stacked"; width: number; binding: boolean }
	| { kind: "columns"; question: number; answer: number; width: number; height: number; binding: boolean };

// Sub-pixel rounding.
const HEIGHT_TOLERANCE = 1;
// px; coarse steps keep the evaluations few.
export const WIDTH_STEP = 16;

// Below the default only when the window itself is; the container's w-full handles that.
export function stackedWidth(base: number, need: number, available: number): number {
	return Math.max(base, Math.min(Math.max(base, need), available));
}

// Both heights are measured at the default stacked width.
export function twoColumnTriggered(questionHeight: number, answerHeight: number): boolean {
	return questionHeight + HEIGHT_TOLERANCE >= answerHeight;
}

export function widthGrid(min: number, max: number, step = WIDTH_STEP): number[] {
	const lo = Math.ceil(min);
	const hi = Math.max(lo, Math.floor(max));
	const out: number[] = [];
	for (let w = lo; w < hi; w += step) out.push(w);
	out.push(hi);
	return out;
}

// pred must be monotone false→true; returns hi + 1 if none.
function firstTrue(lo: number, hi: number, pred: (i: number) => boolean): number {
	let a = lo;
	let b = hi + 1;
	while (a < b) {
		const mid = (a + b) >> 1;
		if (pred(mid)) b = mid;
		else a = mid + 1;
	}
	return a;
}

// Heights never grow as a column widens, so binary search suffices; each
// evaluation is a real probe layout and resizes must stay cheap.
function solveWithFloors(q: ColumnSpec, a: ColumnSpec, qMin: number, aMin: number, available: number, step: number) {
	if (qMin + aMin > available + 0.5) return null;
	const qMax = Math.max(qMin, Math.min(Math.max(q.max, qMin), available - aMin));
	const aMax = Math.max(aMin, Math.min(Math.max(a.max, aMin), available - qMin));
	const grid = (c: ColumnSpec, lo: number, hi: number) =>
		c.widths ? c.widths.filter((w) => w >= lo - 0.5 && w <= hi + 0.5) : widthGrid(lo, hi, step);
	const qs = grid(q, qMin, qMax);
	const as = grid(a, aMin, aMax);
	if (!qs.length || !as.length) return null;
	const qMemo = new Map<number, number>();
	const aMemo = new Map<number, number>();
	const qh = (i: number) => { let h = qMemo.get(i); if (h === undefined) qMemo.set(i, (h = q.height(qs[i]!))); return h; };
	const ah = (j: number) => { let h = aMemo.get(j); if (h === undefined) aMemo.set(j, (h = a.height(as[j]!))); return h; };
	const aFor = (i: number) => firstTrue(0, as.length - 1, (j) => as[j]! > available - qs[i]! + 0.5) - 1;
	// Question widths that leave room for at least the answer floor.
	const iLast = firstTrue(0, qs.length - 1, (i) => aFor(i) < 0) - 1;
	if (iLast < 0) return null;
		// The question side shrinks as it widens while the answer side (given the
		// remaining budget) grows, so the lowest height is at their crossing.
	const cost = (i: number) => Math.max(qh(i), ah(aFor(i)));
	const cross = firstTrue(0, iLast, (i) => qh(i) <= ah(aFor(i)));
	let best = Infinity;
	for (const i of [cross - 1, cross]) if (i >= 0 && i <= iLast) best = Math.min(best, cost(i));
		// Then narrow each column as far as it can go at that height.
	const qi = firstTrue(0, qs.length - 1, (i) => qh(i) <= best + HEIGHT_TOLERANCE);
	const aj = firstTrue(0, as.length - 1, (j) => ah(j) <= best + HEIGHT_TOLERANCE);
	const binding = Math.max(q.max, qMin) + Math.max(a.max, aMin) > available + 0.5;
	return { question: qs[qi]!, answer: as[aj]!, height: best, binding };
}

// Tries preferred floors (media at natural width) first. A diagram that can't keep its
// natural width takes all the remaining width so it shrinks only as far as it must.
export function solveColumns(q: ColumnSpec, a: ColumnSpec, available: number, step = WIDTH_STEP) {
	const preferred = solveWithFloors(q, a, q.preferredMin, a.preferredMin, available, step);
	if (preferred) return preferred;
	const rest = Math.floor(available - a.min);
	if (q.preferredMin > q.min && q.preferredMin > rest && rest >= q.min) {
		return { question: rest, answer: a.min, height: Math.max(q.height(rest), a.height(a.min)), binding: true };
	}
	const hard = solveWithFloors(q, a, q.min, a.min, available, step);
		// Media below its natural width: a wider budget would change the result.
	return hard && { ...hard, binding: true };
}

export interface LayoutInput {
		// Transcript width less chrome.
	available: number;
		// 46rem container less chrome.
	base: number;
		// Card inner px.
	stackedNeed: number;
		// Present only for questions with options.
	columns?: { triggered: boolean; question: ColumnSpec; answer: ColumnSpec };
}

export function solveQuestionLayout(input: LayoutInput, step = WIDTH_STEP): QuestionLayout {
	if (input.columns?.triggered) {
		const solved = solveColumns(input.columns.question, input.columns.answer, input.available, step);
		if (solved) return { kind: "columns", ...solved, width: solved.question + solved.answer };
	}
	// Triggered columns that did not fit could fit in a wider budget.
	const binding = !!input.columns?.triggered || Math.max(input.base, input.stackedNeed) > input.available + 0.5;
	return { kind: "stacked", width: stackedWidth(input.base, input.stackedNeed, input.available), binding };
}

// Shared by the live columns and the probe so the probe lays out exactly like the real column.
// With no divider, two full 16px paddings would read as a doubled gap.
export const QUESTION_COLUMN_PAD = "pl-4 pr-3 pt-3 pb-2";
export const STACKED_AREA_PAD = "px-4 pt-3";
export const CONFIDENCE_ROW_PAD = "pt-1.5 pb-3.5";
export const ANSWER_COLUMN_FRAME = "flex flex-col justify-center";
export const ANSWER_OPTIONS_PAD = "pl-3 pr-4 pt-3";
// As CSS lengths, so answered cards (whose padding is the card's) rebuild the same geometry.
export const ANSWER_COLUMN_INSET_CSS = "1.75rem";
export const COLUMN_GAP_CSS = "1.5rem";

export function rootRem(doc: Document): number {
	const px = parseFloat(getComputedStyle(doc.documentElement).fontSize);
	return px > 0 ? px : 16;
}

// px at a root font size. chrome = px-4 padding + the shell's 1px borders.
export function questionCardGeometry(rem = 16) {
	const chrome = 2 * rem + 2;
	return { container: 46 * rem, chrome, base: 46 * rem - chrome, floor: 23 * rem };
}

// At Full width, 1rem less than the block so the card's shell lines up with the transcript's text.
export function dockContainerMax(blockWidth: number, rem: number, transcriptMaxWidth: number | null): number {
	const cap = transcriptMaxWidth === null ? Infinity : transcriptMaxWidth * rem;
	return Math.min(cap, blockWidth - rem);
}

// Markdown styles that change text metrics are part of the measurement key too.
export function layoutFontKey(appearance: {
	fontFamily?: string | null;
	proseFontSize: number;
	codeLigatures?: boolean;
	mdRendering?: { headingWeight?: number };
}): string {
	return `${appearance.fontFamily ?? ""}|${appearance.proseFontSize}|${appearance.codeLigatures ? 1 : 0}|${appearance.mdRendering?.headingWeight ?? ""}`;
}

export interface QuestionParts {
		// Where the probe is attached, to inherit fonts and variables.
	root: HTMLElement;
	question: HTMLElement;
	options: HTMLElement | null;
		// Quizzes only.
	confidence: HTMLElement | null;
		// For answered cards, whose question/options are stand-ins: natural sizes are read here.
	media?: { question: HTMLElement; options: HTMLElement | null };
}

// The chart svg only, never the toolbar icons beside it.
const MEDIA_SVG = '[data-testid="md-mermaid"][data-streamdown="mermaid"] > div > svg';

/** Clones keep the live images' intrinsic sizes even before they decode. */
export function cloneWithImageSizes(live: HTMLElement): Node {
	const clone = live.cloneNode(true) as HTMLElement;
	const liveImgs = live.querySelectorAll("img");
	clone.querySelectorAll("img").forEach((img, i) => {
		const source = liveImgs[i];
		if (!source?.naturalWidth || img.hasAttribute("width")) return;
		img.setAttribute("width", String(source.naturalWidth));
		img.setAttribute("height", String(source.naturalHeight));
	});
	return clone;
}

// A typed Other answer is never content the layout depends on.
const DRAFT_FIELD = '[role="textbox"], [contenteditable]:not([contenteditable="false"])';
function withoutDrafts(clone: HTMLElement): HTMLElement {
	for (const field of clone.querySelectorAll<HTMLElement>(DRAFT_FIELD)) {
		field.replaceChildren();
		field.dataset.empty = "true";
	}
	return clone;
}

const MEASURE_CH = 70;

// Clipped by a zero-size overflow-hidden wrapper so it never adds scrollable overflow.
export function createQuestionProbe(parts: QuestionParts, host: HTMLElement = parts.root) {
	const doc = parts.root.ownerDocument;
	const wrapper = doc.createElement("div");
	wrapper.setAttribute("aria-hidden", "true");
	wrapper.setAttribute("data-question-layout-probe", "");
	wrapper.setAttribute("inert", "");
	Object.assign(wrapper.style, {
		position: "absolute", left: "0", top: "0", width: "0", height: "0",
		overflow: "hidden", visibility: "hidden", pointerEvents: "none",
		// Measurement reflows stay inside the probe.
		contain: "strict",
	});
	const place = (el: HTMLElement) => {
		Object.assign(el.style, { position: "absolute", left: "0", top: "0", boxSizing: "border-box" });
		wrapper.append(el);
		return el;
	};
	const div = (className: string) => {
		const el = doc.createElement("div");
		el.className = className;
		return el;
	};
		// One clone per part, moved between the two arrangements.
	const question = cloneWithImageSizes(parts.question) as HTMLElement;
	const options = parts.options ? withoutDrafts(cloneWithImageSizes(parts.options) as HTMLElement) : null;
	const confidence = options && parts.confidence ? (parts.confidence.cloneNode(true) as HTMLElement) : null;
		// flow-root keeps each part's margins inside its height.
	const sBox = place(div(STACKED_AREA_PAD));
	const sQuestion = div("flow-root");
	const sAnswer = div("flow-root");
	sBox.append(sQuestion, sAnswer);
	const qBox = place(div(QUESTION_COLUMN_PAD));
	let aBox: HTMLElement | null = null;
	let pad: HTMLElement | null = null;
	if (options) {
		aBox = place(div(ANSWER_COLUMN_FRAME));
		pad = div(ANSWER_OPTIONS_PAD);
		aBox.append(pad);
	}
	const arrange = (mode: "stacked" | "columns") => {
		if (mode === "stacked") {
			sQuestion.append(question);
			if (options) sAnswer.append(options);
			if (confidence) {
				confidence.className = CONFIDENCE_ROW_PAD;
				sAnswer.append(confidence);
			}
			return;
		}
		qBox.append(question);
			// Confidence scrolls with the options, inside the answer column's padding.
		if (options) pad!.append(options);
		if (confidence) {
			confidence.className = CONFIDENCE_ROW_PAD;
			pad!.append(confidence);
		}
	};
	arrange("stacked");
	const ch = doc.createElement("div");
	ch.className = "lh-prose";
	Object.assign(ch.style, { position: "absolute", width: `${MEASURE_CH}ch`, height: "0" });
	wrapper.append(ch);
	host.append(wrapper);

	const cache = new WeakMap<HTMLElement, Map<number, number>>();
	const height = (box: HTMLElement, width: number) => {
		let byWidth = cache.get(box);
		if (!byWidth) cache.set(box, (byWidth = new Map()));
		const hit = byWidth.get(width);
		if (hit !== undefined) return hit;
		box.style.width = `${width}px`;
		const h = box.getBoundingClientRect().height;
		byWidth.set(width, h);
		return h;
	};
		// Overflow-visible descendants already show in the box; clipped ones are deliberate truncation.
	const overflowAt = (box: HTMLElement, width: number) => {
		box.style.width = `${width}px`;
		let over = Math.max(0, box.scrollWidth - box.clientWidth);
		for (const el of box.querySelectorAll<HTMLElement>("*")) {
			const d = el.scrollWidth - el.clientWidth;
			if (el.clientWidth <= 0 || d <= over) continue;
			if (/^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) over = d;
		}
		return over;
	};
		// Overflow that doesn't shrink when widened isn't width-dependent. The 1px slack covers
		// scrollWidth/clientWidth rounding (content widths are fractional, more so at 2x).
	const unbreakable = (box: HTMLElement, start: number) => {
		const o1 = overflowAt(box, start);
		if (o1 <= 0) return start;
		const w2 = Math.ceil(start + o1) + 1;
		const o2 = overflowAt(box, w2);
		if (o2 <= 0) return w2;
		return o2 < o1 ? Math.ceil(w2 + o2) + 1 : start;
	};
		// Read from the live part (cloned images may not have decoded). Icon and KaTeX svgs
		// don't count: their viewBoxes are not display sizes.
	const mediaNatural = (box: HTMLElement) => {
		const source = parts.media ?? parts;
		const live = box === qBox ? source.question : source.options;
		if (!live) return 0;
		let widest = 0;
		for (const svg of live.querySelectorAll<SVGSVGElement>(MEDIA_SVG)) {
				// The holder's font-parity cap is the chart's size at the reading font;
				// mermaid's own inline cap is the fallback.
			const holderEl = svg.parentElement;
			const holder = holderEl?.style.maxWidth ?? "";
			const holderFs = holderEl && holder.endsWith("em") ? parseFloat(getComputedStyle(holderEl).fontSize) : 0;
			const capped = holder.endsWith("px")
				? parseFloat(holder)
				: holder.endsWith("em") && Number.isFinite(holderFs) && holderFs > 0
					? parseFloat(holder) * holderFs
					: 0;
			const inline = svg.style.maxWidth.endsWith("px") ? parseFloat(svg.style.maxWidth) : 0;
			const natural = capped > 0 ? capped : inline > 0 ? inline : svg.viewBox?.baseVal?.width ?? 0;
			if (natural > widest) widest = natural;
		}
		for (const img of live.querySelectorAll("img")) if (img.naturalWidth > widest) widest = img.naturalWidth;
		if (!widest) return 0;
		const cs = getComputedStyle(box);
		return Math.ceil(widest + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
			+ parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth));
	};
	const chPx = ch.getBoundingClientRect().width;

	return {
		stacked: sBox,
		stackedHeights(width: number): [number, number] {
			sBox.style.width = `${width}px`;
			return [sQuestion.getBoundingClientRect().height, sAnswer.getBoundingClientRect().height];
		},
			// Call after stacked measuring.
		toColumns() { arrange("columns"); },
		question: qBox,
		answer: aBox,
		chPx,
		height,
		unbreakable,
		mediaNatural,
		column(box: HTMLElement, floor: number): ColumnSpec {
			const cs = getComputedStyle(box);
			const chrome = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
				+ parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
			const min = Math.max(floor, unbreakable(box, floor));
			const preferredMin = Math.max(min, mediaNatural(box));
			const max = Math.max(preferredMin, Math.ceil(chPx + chrome));
			return { min, preferredMin, max, height: (w) => height(box, Math.round(w)) };
		},
		dispose() { wrapper.remove(); },
	};
}

export interface MeasureOptions {
	available: number;
	base: number;
		// 23rem in px.
	floor: number;
}

export interface MeasuredColumn {
	min: number;
	preferredMin: number;
	max: number;
		// Heights at min, min + WIDTH_STEP, …, and max.
	widths: number[];
	heights: number[];
}

// Content-only: a width change re-decides from these numbers alone (solveMeasured), with no DOM reads.
export interface QuestionMeasure {
	stackedNeed: number;
	columns?: { triggered: boolean; question: MeasuredColumn; answer: MeasuredColumn };
}

type Probe = ReturnType<typeof createQuestionProbe>;

// Where the two ends of a stretch agree, everything between agrees too (height never
// grows as width does), so only stretches where wrapping changes are split further.
export function heightCurve(widths: number[], height: (w: number) => number): number[] {
	const out = new Array<number>(widths.length);
	const fill = (lo: number, hi: number) => {
		if (hi - lo < 2) return;
		if (Math.abs(out[lo]! - out[hi]!) < HEIGHT_TOLERANCE) {
			for (let i = lo + 1; i < hi; i++) out[i] = out[lo]!;
			return;
		}
		const mid = (lo + hi) >> 1;
		out[mid] = height(widths[mid]!);
		fill(lo, mid);
		fill(mid, hi);
	};
	out[0] = height(widths[0]!);
	if (widths.length > 1) out[widths.length - 1] = height(widths[widths.length - 1]!);
	fill(0, widths.length - 1);
	return out;
}

export function curveWidths(min: number, preferredMin: number, max: number): number[] {
	const widths = widthGrid(min, max);
	const p = Math.ceil(preferredMin);
	if (!widths.includes(p) && p > widths[0]! && p < widths.at(-1)!) {
		widths.splice(widths.findIndex((w) => w > p), 0, p);
	}
	return widths;
}

// Between measured widths, uses the one below: never an underestimate.
export function curveHeight(c: MeasuredColumn, width: number): number {
	let lo = 0;
	let hi = c.widths.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (c.widths[mid]! <= width + 0.5) lo = mid;
		else hi = mid - 1;
	}
	return c.heights[lo]!;
}

export function measureQuestionContent(probe: Probe, options: Pick<MeasureOptions, "base" | "floor">): QuestionMeasure {
	const { base, floor } = options;
	// The trigger: question part at least as tall as the answer part, both at the default width.
	const stackedNeed = probe.unbreakable(probe.stacked, base);
	if (!probe.answer) return { stackedNeed };
	const [qh, ah] = probe.stackedHeights(base);
	const triggered = twoColumnTriggered(qh, ah);
	probe.toColumns();
	const column = (box: HTMLElement): MeasuredColumn => {
		const spec = probe.column(box, floor);
		const widths = triggered ? curveWidths(spec.min, spec.preferredMin, spec.max) : [spec.min];
		const heights = triggered ? heightCurve(widths, (w) => probe.height(box, w)) : [0];
		return { min: spec.min, preferredMin: spec.preferredMin, max: spec.max, widths, heights };
	};
	return { stackedNeed, columns: { triggered, question: column(probe.question), answer: column(probe.answer) } };
}

export function solveMeasured(m: QuestionMeasure, input: Pick<MeasureOptions, "available" | "base">): QuestionLayout {
	const spec = (c: MeasuredColumn): ColumnSpec => ({
		min: c.min, preferredMin: c.preferredMin, max: c.max, widths: c.widths, height: (w) => curveHeight(c, w),
	});
	return solveQuestionLayout({
		available: input.available,
		base: input.base,
		stackedNeed: m.stackedNeed,
		...(m.columns ? { columns: { triggered: m.columns.triggered, question: spec(m.columns.question), answer: spec(m.columns.answer) } } : {}),
	});
}

export function measureQuestionLayout(parts: QuestionParts, options: MeasureOptions, host?: HTMLElement): { layout: QuestionLayout; measure: QuestionMeasure } {
	const probe = createQuestionProbe(parts, host);
	try {
		const measure = measureQuestionContent(probe, options);
		return { layout: solveMeasured(measure, options), measure };
	} finally {
		probe.dispose();
	}
}

// Strict containment makes this its own layout root, so probes inside it never
// invalidate the page (otherwise every resize frame relaid out the whole transcript per card).
export function createProbeHost(root: HTMLElement): HTMLElement {
	const host = root.ownerDocument.createElement("div");
	host.setAttribute("aria-hidden", "true");
	host.setAttribute("inert", "");
	host.setAttribute("data-question-layout-host", "");
	Object.assign(host.style, {
		position: "absolute", left: "0", top: "0", width: "0", height: "0",
		overflow: "hidden", visibility: "hidden", pointerEvents: "none", contain: "strict",
	});
		// First child: cards key spacing off :last-child.
	root.prepend(host);
	return host;
}

// A layout solved before the content settled must not be reused after it. Selection
// state and drafts (the Other answer) are excluded.
export function questionContentFingerprint(parts: Pick<QuestionParts, "question" | "options">): string {
	const options = parts.options;
	let rich = 0;
	let text = options?.textContent?.length ?? 0;
	if (options) {
		for (const el of options.querySelectorAll(".katex, svg, img, code, table")) if (!el.closest(DRAFT_FIELD)) rich++;
		for (const field of options.querySelectorAll(DRAFT_FIELD)) if (!field.parentElement?.closest(DRAFT_FIELD)) text -= field.textContent?.length ?? 0;
	}
	return `${parts.question.querySelectorAll("*").length}|${rich}|${text}|${fontEpoch(parts.question.ownerDocument.fonts)}`;
}

// Chrome fires "loadingdone" during resizes for faces loaded long ago, so the epoch
// moves only when the count of loaded faces grew.
type FontTracker = { epoch: number; loaded: number; listeners: Set<() => void> };
const fontTrackers = new WeakMap<object, FontTracker>();
function loadedFaces(set: FontFaceSet): number {
	let n = 0;
	const faces = set as FontFaceSet & Iterable<FontFace>;
	if (typeof faces[Symbol.iterator] === "function") for (const face of faces) if (face.status === "loaded") n++;
	return n;
}
function fontTracker(set: FontFaceSet | undefined): FontTracker | null {
	if (!set?.addEventListener) return null;
	let t = fontTrackers.get(set);
	if (!t) {
		const tracker: FontTracker = { epoch: 0, loaded: loadedFaces(set), listeners: new Set() };
		fontTrackers.set(set, (t = tracker));
		set.addEventListener("loadingdone", () => {
			const loaded = loadedFaces(set);
			if (loaded === tracker.loaded) return;
			tracker.loaded = loaded;
			tracker.epoch++;
			for (const listener of tracker.listeners) listener();
		});
	}
	return t;
}
function fontEpoch(set: FontFaceSet | undefined): number {
	return fontTracker(set)?.epoch ?? 0;
}
export function onFontsLoaded(set: FontFaceSet | undefined, listener: () => void): () => void {
	const t = fontTracker(set);
	if (!t) return () => {};
	t.listeners.add(listener);
	return () => { t.listeners.delete(listener); };
}

// Solving before rich content settles would only be thrown away.
export function questionContentReady(parts: Pick<QuestionParts, "question" | "options">): boolean {
	for (const part of [parts.question, parts.options]) {
		if (!part) continue;
		if (part.querySelector('[data-testid="md-mermaid"][aria-busy="true"]')) return false;
		for (const svg of part.querySelectorAll<SVGSVGElement>(MEDIA_SVG)) {
			if (!svg.parentElement?.style.maxWidth) return false;
		}
		for (const img of part.querySelectorAll("img")) if (!img.complete) return false;
	}
	return parts.question.ownerDocument.fonts.status !== "loading";
}
