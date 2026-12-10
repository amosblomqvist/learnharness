import * as React from "react";
import katex from "katex";
import type { MathfieldElement } from "mathlive";
import { bindingForAction, eventBinding } from "@/src/core";

export type MathExit = "before" | "after";
export type MathChipProps = {
	latex: string;
	/** Where the caret lands when the live editor opens; null renders the idle KaTeX view. */
	caret: "start" | "end" | null;
	onOpen: () => void;
	onChange: (latex: string) => void;
	/** The field has mounted: keys typed while it was opening can now be sent to it. */
	onReady: (field: MathfieldElement) => void;
	/** refocus=false when focus already left for elsewhere (blur). */
	onExit: (side: MathExit, refocus: boolean) => void;
};

/** Input is MathLive's "latex-expanded" output: standard LaTeX (\differentialD → \mathrm{d})
 * that KaTeX and the model read, minus empty slots. Empty limits are dropped, so a
 * bare \int is an indefinite integral. */
export const storableLatex = (latex: string) =>
	latex.replace(/\\placeholder(?:\[[^\]]*\])?\{\}/g, keepCommandBoundary).replace(/(?<!\\)(?:[_^]\{\})+/g, keepCommandBoundary);
// A removed slot between a command and a letter leaves a space: \int_{}^{}x must not become \intx.
const keepCommandBoundary = (slot: string, at: number, latex: string) =>
	/\\[A-Za-z]+$/.test(latex.slice(0, at)) && /[A-Za-z]/.test(latex[at + slot.length] ?? "") ? " " : "";

/** Reopening: give limitless \int/\sum/\prod their empty limit boxes back (hidden until the caret
 * lands in one; see MathField). A single missing limit is not restored here: ArrowUp/Down recreates it (scriptTarget). */
export const editableLatex = (latex: string) =>
	latex.replace(/(?<!\\)\\(int|sum|prod)(?![A-Za-z]|\s*(?:[_^]|\\(?:no)?limits(?![A-Za-z])))/g, "\\$1_{\\placeholder{}}^{\\placeholder{}}");

/** The slice of MathLive's internal atom tree that script navigation reads. */
type ScriptAtom = { type?: string; parent?: ScriptAtom; parentBranch?: unknown; isLastSibling?: boolean; createBranch(name: "subscript" | "superscript"): ScriptAtom[] };
type MathModel = { at(offset: number): ScriptAtom; offsetOf(atom: ScriptAtom): number; setPositionHandlingPlaceholder(offset: number): void };
/** shortcut: reads MathLive's private model (mathlive is pinned to an exact version); undefined means
 *  MathLive changed it, and the callers fall back to MathLive's own behaviour. Recheck on a MathLive upgrade. */
export const mathModel = (field: MathfieldElement): MathModel | undefined => {
	const model = (field as unknown as { _mathfield?: { model?: Partial<MathModel> } })._mathfield?.model;
	return typeof model?.at === "function" && typeof model.offsetOf === "function" && typeof model.setPositionHandlingPlaceholder === "function"
		? model as MathModel : undefined;
};

/** MathLive 0.111's ArrowUp/Down only cross \frac/\underset parts and matrix rows, so the limits of
 * ∫/Σ/∏ (and any x_n^m) were a dead end that left the equation. Returns the atom to put the caret
 * after: the end of the opposite script of the nearest ancestor sitting in a sub/superscript.
 * A missing script is created empty, as MathLive does for \underset; storableLatex drops it if unused. */
export function scriptTarget(atom: ScriptAtom, direction: "upward" | "downward"): ScriptAtom | undefined {
	const [from, to] = direction === "upward" ? ["subscript", "superscript"] as const : ["superscript", "subscript"] as const;
	for (let at: ScriptAtom | undefined = atom; at?.parent; at = at.parent)
		if (at.parentBranch === from) return at.parent.createBranch(to).at(-1);
}

/** Desmos-style: typing one of these at the end of a variable subscript first steps out of it, so
 * p_1=0.7 is p₁ = 0.7. Space is left to MathLive (which already runs moveAfterParent); operator
 * limits (\sum_{i=1}) stay in place. */
export const LEAVES_SUBSCRIPT = new Set(["=", "+", "-", "<", ">", ","]);
export const atSubscriptEnd = (atom: ScriptAtom | undefined) =>
	atom?.parentBranch === "subscript" && atom.isLastSibling === true && atom.parent?.type === "subsup";

// Registry matching: non-Latin layouts (⌘+у on Russian) still hit the physical E key.
export const isMathToggle = (event: KeyboardEvent) => eventBinding(event) === bindingForAction("equation-toggle");

/** Idle: the transcript's KaTeX rendering. Active: a lazily loaded MathLive field. */
export function MathChip({ latex, caret, ...handlers }: MathChipProps) {
	if (caret) return <MathField latex={latex} caret={caret} {...handlers} />;
	return (
		<span
			role="img"
			aria-label={latex}
			title="Edit equation"
			className="cursor-text rounded px-0.5 hover:bg-muted/60"
			// mousedown, not click: keep the browser from moving the editor caret first.
			onMouseDown={(event) => { event.preventDefault(); handlers.onOpen(); }}
			dangerouslySetInnerHTML={{ __html: katex.renderToString(latex || "\\square", { throwOnError: false, output: "html" }) }}
		/>
	);
}

type MathLiveModule = typeof import("mathlive");
let mathlive: MathLiveModule | null = null;
let loadMathLive = (): Promise<MathLiveModule> => import("mathlive");
/** Tests only: MathLive cannot load under linkedom, so a test passes a stand-in (or a failing load). */
export function setMathLiveLoader(load: () => Promise<MathLiveModule>) {
	loadMathLive = load;
	mathlive = null;
}
/** Called when a box gains focus, so Ctrl+E can open the field before the next keystroke. */
export function preloadMathLive() {
	return loadMathLive().then((module) => {
		// The app's KaTeX stylesheet already provides the same font families.
		module.MathfieldElement.fontsDirectory = null;
		module.MathfieldElement.soundsDirectory = null;
		if (!mathlive) {
			// Publish the keyboard's height: .lh-math-keyboard unfolds to fit it.
			const keyboard = window.mathVirtualKeyboard;
			// No "abc" tab: learners type letters on their physical keyboard.
			keyboard.layouts = ["numeric", "symbols", "greek"];
			const sync = () => document.documentElement.style.setProperty("--math-keyboard-height", `${keyboard.boundingRect.height}px`);
			for (const type of ["geometrychange", "virtual-keyboard-toggle"]) keyboard.addEventListener(type, sync);
		}
		return (mathlive = module);
	});
}

/* The keyboard unfolds inside the box being typed in, just above its typing line: before the
 * PathInput, or before the [data-math-keyboard-anchor] row that holds it. One keyboard app-wide. */
const KEYBOARD_CLOSE_MS = 200; // .lh-math-keyboard's closing transition (globals.css)
const KEYBOARD_OPEN_MS = 250; // and its opening one
type KeyboardDock = { slot: HTMLElement; anchor: Element; owner: Element; closing?: ReturnType<typeof setTimeout> };
let dock: KeyboardDock | null = null;

const PATH_INPUT_ROOT = "[data-path-input]";

export function openKeyboard(from: Element) {
	const anchor = from.closest("[data-math-keyboard-anchor]") ?? from.closest(PATH_INPUT_ROOT);
	if (!anchor) return;
	// Same box while it is still closing (stepping to the next equation): just unfold again.
	if (dock?.anchor !== anchor || !dock.slot.isConnected) {
		if (dock) closeKeyboardNow();
		const slot = document.createElement("div");
		slot.className = "lh-math-keyboard";
		const keys = slot.appendChild(document.createElement("div"));
		anchor.before(slot);
		window.mathVirtualKeyboard.container = keys;
		window.mathVirtualKeyboard.show();
		const opening: KeyboardDock = dock = { slot, anchor, owner: from };
		// Unfold after the built keyboard has painted: building it blocks the main thread for
		// ~250ms, which would otherwise swallow the whole transition.
		requestAnimationFrame(() => requestAnimationFrame(() => {
			if (dock !== opening || opening.closing !== undefined) return;
			slot.dataset.open = "";
			setTimeout(() => { if (dock === opening && opening.closing === undefined) revealBox(slot); }, KEYBOARD_OPEN_MS);
		}));
		return;
	}
	clearTimeout(dock.closing);
	dock.closing = undefined;
	dock.owner = from;
	dock.slot.dataset.open = "";
}

/** On a short window the open keyboard can push the typing line and its Submit row past the bottom
 * of a scrolling dock. Scroll the nearest scrolling ancestor just enough to show the whole box that
 * holds the keyboard; the content above it moves up instead. */
export function revealBox(slot: Element) {
	const box = slot.parentElement;
	const view = slot.ownerDocument.defaultView;
	for (let scroller = box?.parentElement; box && view && scroller; scroller = scroller.parentElement) {
		if (!/auto|scroll/.test(view.getComputedStyle(scroller).overflowY) || scroller.scrollHeight <= scroller.clientHeight) continue;
		const hidden = box.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
		if (hidden > 0) scroller.scrollTop += hidden;
		return;
	}
}

export function closeKeyboard(owner?: Element) {
	if (!dock || (owner && dock.owner !== owner)) return;
	delete dock.slot.dataset.open;
	clearTimeout(dock.closing);
	dock.closing = setTimeout(closeKeyboardNow, KEYBOARD_CLOSE_MS);
}

function closeKeyboardNow() {
	if (!dock) return;
	clearTimeout(dock.closing);
	window.mathVirtualKeyboard.hide();
	dock.slot.remove();
	dock = null;
}

// Events the outer plaintext editor must never see while the field owns input.
const ISOLATED = ["keydown", "keyup", "beforeinput", "input", "paste", "copy", "cut", "compositionstart", "compositionend"];

function MathField({ latex, caret, onChange, onExit, onReady }: Omit<MathChipProps, "onOpen"> & { caret: "start" | "end" }) {
	const ref = React.useRef<HTMLSpanElement>(null);
	const props = React.useRef({ latex, caret, onChange, onExit, onReady });
	props.current = { latex, caret, onChange, onExit, onReady };

	React.useEffect(() => {
		const wrap = ref.current!;
		let closed = false;
		let live: MathfieldElement | undefined;
		const report = () => { if (live) props.current.onChange(storableLatex(live.getValue("latex-expanded"))); };
		const exit = (side: MathExit, refocus: boolean) => {
			if (closed) return;
			closed = true;
			props.current.onExit(side, refocus);
		};
		const stop = (event: Event) => event.stopPropagation();
		// Capture on an ancestor runs before MathLive's own handlers inside its shadow root.
		const intercept = (event: KeyboardEvent) => {
			if (event.isComposing) return;
			// Escape leaves too: MathLive's own Escape (LaTeX mode) would hide the next keys.
			if ((event.key === "Enter" && !event.shiftKey) || event.key === "Escape" || isMathToggle(event)) {
				event.preventDefault();
				event.stopPropagation();
				exit("after", true);
				return;
			}
			// InteractionLayersProvider prevents Tab at window capture, causing MathLive to ignore trusted Tab.
			if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
				event.preventDefault();
				event.stopPropagation();
				if (!live) return;
				if (live.mode === "latex") {
					if (!event.shiftKey) { live.executeCommand(["complete", "accept-suggestion"]); return; }
					// The jump selects the empty slot, and MathLive commits a command only at a collapsed caret.
					live.executeCommand(["switchMode", "math"]);
					report();
				}
				// Slot to slot, then out like an arrow; MathLive's default (…Group) can select a whole fraction the next key replaces.
				live.executeCommand(event.shiftKey ? "moveToPreviousPlaceholder" : "moveToNextPlaceholder");
				return;
			}
			if (live?.mode === "math" && !event.metaKey && !event.ctrlKey && !event.altKey && LEAVES_SUBSCRIPT.has(event.key)) {
				const model = mathModel(live);
				if (model && atSubscriptEnd(model.at(live.position))) live.executeCommand("moveAfterParent");
			}
		};
		wrap.addEventListener("keydown", intercept, true);
		for (const type of ISOLATED) wrap.addEventListener(type, stop);
		const mount = ({ MathfieldElement }: typeof import("mathlive")) => {
			if (closed) return;
			const field = live = new MathfieldElement();
			field.mathVirtualKeyboardPolicy = "manual";
			field.value = editableLatex(props.current.latex);
			// Empty boxes are invisible until the caret is on one. MathLive styles no unselected
			// placeholder, so the symbol itself toggles: while one is selected, all show.
			const showEmptyBoxes = () => {
				const symbol = field.getValue(field.selection) === "\\placeholder{}" ? "\u25A2" : "";
				if (field.placeholderSymbol !== symbol) field.placeholderSymbol = symbol;
			};
			showEmptyBoxes();
			field.addEventListener("selection-change", showEmptyBoxes);
			field.addEventListener("input", report);
			// The on-screen ↵ key runs MathLive's commit, which fires change while the field keeps focus;
			// leaving by blur fires it too, but then focusout below owns the exit.
			field.addEventListener("change", () => { if (field.hasFocus()) exit("after", true); });
			field.addEventListener("move-out", (event) => {
				event.preventDefault();
				const { direction } = event.detail;
				if (direction === "upward" || direction === "downward") {
					const model = mathModel(field);
					const target = model && scriptTarget(model.at(field.position), direction);
					if (target) return model.setPositionHandlingPlaceholder(model.offsetOf(target));
				}
				// After MathLive's command returns: Tab's leap still uses the field after a cancelled move-out.
				const side = direction === "backward" || direction === "upward" ? "before" : "after";
				queueMicrotask(() => exit(side, true));
			});
			field.addEventListener("focusout", () => queueMicrotask(() => {
				// The virtual keyboard and menus keep focus logically inside the field.
				if (!field.hasFocus()) exit("after", false);
			}));
			// MathLive ignores focus() until it has mounted (~hundreds of ms on first use).
			field.addEventListener("mount", () => {
				if (closed) return;
				// Mounting can take hundreds of ms: if the learner has focused something else, don't pull
				// focus back. Focus on the body is not that: it lands there when a previous field closes.
				const focused = wrap.ownerDocument.activeElement;
				if (focused && focused !== wrap.ownerDocument.body && !wrap.closest(PATH_INPUT_ROOT)?.contains(focused)) return exit("after", false);
				field.focus();
				field.position = props.current.caret === "start" ? 0 : field.lastOffset;
				// The math keyboard opens and closes with the equation (closed in the cleanup below).
				openKeyboard(wrap);
				props.current.onReady(field);
			}, { once: true });
			wrap.replaceChildren(field);
		};
		// If MathLive cannot load or mount, close the equation rather than leave a dead field eating keys.
		void Promise.resolve(mathlive ?? preloadMathLive()).then(mount).catch(() => exit("after", true));
		return () => {
			closed = true;
			closeKeyboard(wrap);
			wrap.removeEventListener("keydown", intercept, true);
			for (const type of ISOLATED) wrap.removeEventListener(type, stop);
		};
	}, []);

	return <span ref={ref} className="lh-math-field inline-block align-middle" />;
}
