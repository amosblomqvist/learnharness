"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import type { MathfieldElement } from "mathlive";
import { FilePathChip } from "./file-path-chip";
import { isMathToggle, MathChip, preloadMathLive, storableLatex, type MathExit } from "./math-chip";
import { CitationChip } from "./citation-chip";
import { actionForBinding, eventBinding, kbdEventForAction } from "@/src/core";
import { cn } from "../lib/utils";
import {
	adjacentPathRange, atomicPathRange, clampPathSelection, insertCitation, insertFilePaths, locateToken, PATH_SOURCE_ATTRIBUTE,
	normalizePathEdit, normalizePathInputValue, pathInputStaticRange, PathInputHistory, readNativePathInputChips, readPathInput, readPathSelection, renderPathInput,
	replacePathSelection, restorePathSelection,
	type ChipHost, type PathEditSnapshot, type TextSelection,
} from "./path-input-dom";

export const INSERT_FILE_PATHS_EVENT = "lh:insert-file-paths";
/** Dispatched ON a PathInput root (the Σ button): insert an equation at the caret, or leave the open one. */
export const TOGGLE_MATH_EVENT = "lh:toggle-math";
/** Bubbles FROM a PathInput root whenever an equation opens or closes; detail: { open }. */
export const MATH_STATE_EVENT = "lh:math-state";
/** detail: { link, onInserted?(range) } — insert a citation link at the saved caret. */
export const INSERT_CITATION_EVENT = "lh:insert-citation";
/** detail: { start, end, previous, source, spaceBefore?, spaceAfter? } —
 *  replace a citation link (new comment), or remove it when source is null
 *  (with the spaces its insertion added, for a cancelled fresh cite). */
export const UPDATE_CITATION_EVENT = "lh:update-citation";
export type CitationInsertedRange = { start: number; end: number; spaceBefore: boolean; spaceAfter: boolean };
export type InsertCitationDetail = { link: string; onInserted?: (range: CitationInsertedRange) => void };
export type UpdateCitationDetail = { start: number; end: number; previous: string; source: string | null; spaceBefore?: boolean; spaceAfter?: boolean };
export type PathInputProps = Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "dangerouslySetInnerHTML" | "defaultValue" | "onChange"> & {
	value: string;
	onValueChange: (value: string) => void;
	placeholder?: string;
	autoFocus?: boolean;
	defaultDropTarget?: boolean;
	/** Opt out of host file insertion and drop routing; normal text editing remains. */
	fileInsertion?: boolean;
	/** Native text-input semantics: strip CR/LF and leave Enter to the caller. */
	singleLine?: boolean;
};

type Controller = {
	external: (value: string) => void;
	remember: () => void;
	openChip: (host: HTMLElement) => void;
	mathChange: (latex: string) => void;
	mathExit: (side: MathExit, refocus: boolean) => void;
	mathReady: (field: MathfieldElement) => void;
};
const typeInto = (field: MathfieldElement, text: string) =>
	field.executeCommand(["typedText", text, { focus: true, feedback: false, simulateKeystroke: true }]);
const EMPTY_MATH = "\\(\\)";
type MathHost = ChipHost & { token: { kind: "math" } };
const isMathHost = (chip: ChipHost): chip is MathHost => chip.token.kind === "math";

/**
 * A controlled plaintext editor. Only the source string is state; chips are atomic
 * views of it. React never reconciles the editable DOM after a native mutation.
 */
/** The field's own box classes (the question card's layout stand-in
 *  rebuilds an empty field from them). */
export function pathInputClassName(singleLine: boolean): string {
	return cn("block w-full min-w-0 outline-none data-[empty=true]:before:pointer-events-none data-[empty=true]:before:text-muted-foreground data-[empty=true]:before:content-[attr(data-placeholder)]", singleLine ? "whitespace-pre break-normal overflow-x-auto overflow-y-hidden" : "whitespace-pre-wrap break-words overflow-y-auto");
}

export const PathInput = React.forwardRef<HTMLDivElement, PathInputProps>(function PathInput({
	value, onValueChange, placeholder, autoFocus, defaultDropTarget = false, fileInsertion = true, singleLine = false, className,
	onKeyDown, onFocus, onBlur, onInput, onPaste, onCopy, onCut,
	onCompositionStart, onCompositionEnd, ...props
}, forwardedRef) {
	const rootRef = React.useRef<HTMLDivElement>(null);
	const controllerRef = React.useRef<Controller | null>(null);
	const callbacks = React.useRef({ onValueChange, singleLine, fileInsertion });
	const composing = React.useRef(false);
	const [chips, setChips] = React.useState<ChipHost[]>([]);
	const [active, setActive] = React.useState<{ host: HTMLElement; caret: "start" | "end" } | null>(null);
	// Keep this text child immutable: SSR/hydration gets the complete draft,
	// while subsequent React renders leave the browser-owned editable DOM alone.
	const initial = React.useRef({ value: normalizePathInputValue(value, singleLine), autoFocus, singleLine });

	React.useImperativeHandle(forwardedRef, () => rootRef.current!, []);
	React.useLayoutEffect(() => { callbacks.current = { onValueChange, singleLine, fileInsertion }; }, [onValueChange, singleLine, fileInsertion]);

	React.useLayoutEffect(() => {
		const root = rootRef.current!;
		const document = root.ownerDocument;
		let current = normalizePathInputValue(initial.current.value, initial.current.singleLine);
		let saved: TextSelection = { anchor: current.length, focus: current.length };
		// A controlled append (dictation) while unfocused should not take
		// focus, but the next keyboard/programmatic focus belongs at its end.
		// A pointer click can still choose any caret position normally.
		let appendCaretOnFocus = false;
		let beforeEdit: PathEditSnapshot | null = null;
		let compositionStart: PathEditSnapshot | null = null;
		let pendingExternal: string | null = null;
		let pendingPaths: string[] = [];
		let pendingPaste: string[] = [];
		let pendingCitations: InsertCitationDetail[] = [];
		let mounted = true;
		let currentChips: ChipHost[] = [];
		// The open equation edits `current` live without repainting (a repaint would destroy the field).
		let math: { host: HTMLElement; start: number; source: string; before: PathEditSnapshot; field?: MathfieldElement } | null = null;
		let typed = "";
		const history = new PathInputHistory();

		function remember() {
			if (document.activeElement !== root) return;
			const selection = readPathSelection(root);
			if (selection) saved = selection;
		}
		function focusAfterAppend() {
			if (!appendCaretOnFocus) return;
			appendCaretOnFocus = false;
			saved = { anchor: current.length, focus: current.length };
			restorePathSelection(root, saved);
		}
		function pointerFocus() { appendCaretOnFocus = false; }
		function snapshot(): PathEditSnapshot {
			return { value: current, selection: { ...saved } };
		}
		function announce(open: boolean) {
			root.dispatchEvent(new CustomEvent(MATH_STATE_EVENT, { bubbles: true, detail: { open } }));
		}
		function paint(selection: TextSelection, restore: boolean) {
			if (math) announce(false);
			math = null;
			setActive(null);
			currentChips = renderPathInput(root, current);
			setChips(currentChips);
			saved = clampPathSelection(current, selection);
			if (restore) restorePathSelection(root, saved);
		}
		function change(next: PathEditSnapshot, {
			record = true, before = snapshot(), notify = true, native = false,
		}: { record?: boolean; before?: PathEditSnapshot; notify?: boolean; native?: boolean } = {}) {
			const rawValue = next.value;
			next = normalizePathEdit(next, callbacks.current.singleLine);
			const changed = next.value !== current;
			appendCaretOnFocus = false;
			if (changed && record) history.push(before);
			current = next.value;
			const nativeChips = native && current === rawValue ? readNativePathInputChips(root, current, currentChips) : null;
			if (nativeChips) {
				if (nativeChips !== currentChips) {
					currentChips = nativeChips;
					setChips(currentChips);
				}
				saved = next.selection;
				const empty = current.length === 0 ? "true" : "false";
				if (root.dataset.empty !== empty) root.dataset.empty = empty;
			} else {
				paint(next.selection, document.activeElement === root);
			}
			if (changed && notify) callbacks.current.onValueChange(current);
		}
		function replace(text: string) {
			remember();
			change(replacePathSelection(current, saved, text));
		}
		function openMath(start: number, caret: "start" | "end", before = snapshot()) {
			const chip = currentChips.find((host): host is MathHost => isMathHost(host) && host.token.start === start);
			if (!chip) return false;
			if (math) announce(false);
			math = { host: chip.host, start, source: chip.token.text, before };
			typed = "";
			setActive({ host: chip.host, caret });
			announce(true);
			return true;
		}
		function insertMath() {
			const before = snapshot();
			const { start } = atomicPathRange(current, saved);
			change(replacePathSelection(current, saved, EMPTY_MATH), { record: false, before });
			// Inside a code span the \(\) stays text and no editor opens to record the undo step on exit.
			if (!openMath(start, "end", before)) history.push(before);
		}
		function toggleEvent() {
			if (math) { mathExit("after", true); return; }
			// Focus may be elsewhere (e.g. clicking Σ on an unfocused box): return to the saved caret.
			root.focus();
			restorePathSelection(root, saved);
			insertMath();
		}
		function openChip(host: HTMLElement) {
			let k = currentChips.filter(isMathHost).findIndex((h) => h.host === host);
			if (k === -1) return;
			if (math) {
				const j = currentChips.filter(isMathHost).findIndex((h) => h.host === math!.host);
				// Leaving an empty equation removes it, shifting every later one down by one.
				if (mathExit("after", false) && j !== -1 && j < k) k--;
			}
			const target = currentChips.filter(isMathHost)[k];
			if (target) {
				// Clicking a chip prevented default mousedown focus; claim focus before MathField mounts.
				root.focus();
				openMath(target.token.start, "end");
			}
		}
		function mathChange(latex: string, notify = true) {
			if (!math) return;
			const source = `\\(${latex}\\)`;
			if (source === math.source) return;
			current = current.slice(0, math.start) + source + current.slice(math.start + math.source.length);
			math.source = source;
			math.host.setAttribute(PATH_SOURCE_ATTRIBUTE, source);
			if (notify) callbacks.current.onValueChange(current);
		}
		function mathExit(side: MathExit, refocus: boolean): boolean {
			if (!math) return false;
			const previous = current;
			if (math.field) {
				// Text typed in LaTeX mode (after \) is uncommitted until switchMode, and MathLive fires `input` on setTimeout(0).
				if (math.field.mode === "latex") math.field.executeCommand(["switchMode", "math"]);
				mathChange(storableLatex(math.field.getValue("latex-expanded")), false);
			}
			const { start, source, before } = math;
			const empty = source === EMPTY_MATH;
			const value = empty ? current.slice(0, start) + current.slice(start + source.length) : current;
			const offset = empty || side === "before" ? start : start + source.length;
			// One undo step per equation edit; an abandoned new equation leaves none.
			if (value !== before.value) history.push(before);
			current = value;
			if (refocus) root.focus();
			paint({ anchor: offset, focus: offset }, refocus);
			if (current !== previous) callbacks.current.onValueChange(current);
			return empty;
		}
		function travel(direction: "undo" | "redo") {
			remember();
			const next = history[direction](snapshot());
			if (next) change(next, { record: false });
		}
		function stage(paths: string[]) {
			if (composing.current) { pendingPaths.push(...paths); return; }
			remember();
			// Global drop may have moved focus: saved selection is still authoritative.
			let next: PathEditSnapshot;
			try { next = insertFilePaths(current, saved, paths); }
			catch { return; } // Invalid event payloads never mutate learner text.
			change(next);
			root.focus();
			restorePathSelection(root, saved);
		}
		function cite(detail: InsertCitationDetail) {
			if (composing.current) { pendingCitations.push(detail); return; }
			remember();
			const next = insertCitation(current, saved, detail.link);
			change(next);
			root.focus();
			restorePathSelection(root, saved);
			detail.onInserted?.(next.inserted);
		}
		function insertCitationEvent(event: Event) {
			const detail = (event as CustomEvent<unknown>).detail as Partial<InsertCitationDetail> | null;
			if (detail && typeof detail.link === "string") cite(detail as InsertCitationDetail);
		}
		function updateCitationEvent(event: Event) {
			const detail = (event as CustomEvent<unknown>).detail as Partial<UpdateCitationDetail> | null;
			if (!detail || typeof detail.previous !== "string" || typeof detail.start !== "number") return;
			if (composing.current) return;
			const found = locateToken(current, detail.start, detail.previous);
			if (!found) return; // moved beyond recognition or deleted: never edit other text
			let { start, end } = found;
			const source = typeof detail.source === "string" ? detail.source : "";
			if (detail.source === null) {
				if (detail.spaceBefore && current[start - 1] === " ") start -= 1;
				if (detail.spaceAfter && current[end] === " ") end += 1;
			}
			const value = current.slice(0, start) + source + current.slice(end);
			const caret = start + source.length + (detail.source === null ? 0 : 1);
			change({ value, selection: { anchor: Math.min(caret, value.length), focus: Math.min(caret, value.length) } });
		}
		function insertEvent(event: Event) {
			if (!callbacks.current.fileInsertion) return;
			const paths: unknown = (event as CustomEvent<unknown>).detail;
			if (Array.isArray(paths) && paths.every((path) => typeof path === "string")) stage(paths);
		}
		function beforeInput(event: InputEvent) {
			if (composing.current || event.isComposing) return;
			remember();
			beforeEdit = snapshot();
			if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
				event.preventDefault();
				travel(event.inputType === "historyUndo" ? "undo" : "redo");
			} else if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
				event.preventDefault();
				if (!callbacks.current.singleLine) replace("\n");
			} else if (event.inputType.startsWith("format") || event.inputType === "insertHTML") {
				event.preventDefault();
			} else if (event.inputType === "deleteByCut") {
				// The cut handler owns both the full-source clipboard and deletion.
				// Never perform a second deletion if a browser also sends beforeinput.
				event.preventDefault();
			} else if (/^delete(?:(?:Word|SoftLine|HardLine)(?:Backward|Forward)|EntireSoftLine)$/.test(event.inputType)) {
				// Modifier keys have platform-specific word/visual-line semantics.
				// Only the browser knows that extent; never substitute an adjacent chip.
				let targets: StaticRange[] = [];
				try { targets = event.getTargetRanges?.() ?? []; } catch { /* Native fallback below. */ }
				const range = targets.length === 1 ? pathInputStaticRange(root, targets[0]!) : null;
				if (range && event.cancelable) {
					event.preventDefault();
					// replacePathSelection expands any intersected chip atomically.
					change(replacePathSelection(current, range, ""));
				}
				// Missing/invalid/non-single targets: native edit + input projection owns it.
			} else if (event.inputType.startsWith("delete")) {
				const range = adjacentPathRange(current, saved, event.inputType.includes("Backward") ? "backward" : "forward");
				if (range) {
					event.preventDefault();
					change(replacePathSelection(current, range, ""));
				}
			}
		}
		function input() {
			if (composing.current) {
				root.dataset.empty = normalizePathInputValue(readPathInput(root), callbacks.current.singleLine).length === 0 ? "true" : "false";
				return;
			}
			const nextValue = readPathInput(root);
			const selection = readPathSelection(root);
			const previous = beforeEdit ?? snapshot();
			beforeEdit = null;
			change({ value: nextValue, selection: selection ?? saved }, { before: previous, native: selection !== null });
		}
		function keyDown(event: KeyboardEvent) {
			if (composing.current || event.isComposing || event.keyCode === 229) return;
			// Shift+Delete is native Cut on Windows/Linux, not forward deletion.
			// Let the browser dispatch cut so our clipboard handler can own it.
			if (event.key === "Delete" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) return;
			if (math) {
				// The equation is open but MathLive has not applied focus yet (it defers it): route keys there.
				event.preventDefault();
				event.stopPropagation(); // e.g. the owner's Enter-submits handler
				if (event.key.length !== 1 || event.metaKey || event.ctrlKey) return;
				if (math.field) typeInto(math.field, event.key);
				else typed += event.key;
				return;
			}
			remember();
			const collapsed = saved.anchor === saved.focus;
			if (isMathToggle(event)) {
				event.preventDefault();
				insertMath();
			} else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && collapsed
				&& !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
				const forward = event.key === "ArrowRight";
				const chip = currentChips.find((host): host is MathHost =>
					isMathHost(host) && (forward ? host.token.start : host.token.end) === saved.focus);
				if (chip) {
					event.preventDefault();
					openMath(chip.token.start, forward ? "start" : "end");
				}
			} else if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) {
				// Give the active chat first claim on its configured Why shortcut.
				// Outside chat the editor keeps its own undo/redo history.
				if (!event.defaultPrevented && actionForBinding(eventBinding(event)) === "toggle-why") {
					const why = new window.CustomEvent(kbdEventForAction("toggle-why"), { cancelable: true });
					if (!window.dispatchEvent(why)) {
						event.preventDefault();
						return;
					}
				}
				event.preventDefault();
				travel(event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo");
			} else if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
				const range = adjacentPathRange(current, saved, event.key === "Backspace" ? "backward" : "forward");
				if (range) {
					event.preventDefault();
					change(replacePathSelection(current, range, ""));
				}
			}
		}
		function paste(event: ClipboardEvent) {
			if (event.defaultPrevented) return;
			event.preventDefault();
			const text = event.clipboardData?.getData("text/plain") ?? "";
			// Image/file/HTML-only clipboard contents are not text replacement.
			if (text === "") return;
			if (composing.current) pendingPaste.push(text);
			else replace(text);
		}
		function copy(event: ClipboardEvent) {
			if (event.defaultPrevented) return;
			remember();
			if (saved.anchor === saved.focus || !event.clipboardData) return;
			const { start, end } = atomicPathRange(current, saved);
			event.clipboardData.setData("text/plain", current.slice(start, end));
			event.preventDefault();
			if (event.type === "cut" && !composing.current) change(replacePathSelection(current, saved, ""));
		}
		function startComposition() {
			remember();
			composing.current = true;
			compositionStart = snapshot();
		}
		function endComposition() {
			// Some browsers send the final input immediately AFTER compositionend.
			queueMicrotask(() => {
				if (!mounted) return;
				let nextValue = readPathInput(root);
				let selection = readPathSelection(root) ?? saved;
				const previous = compositionStart ?? snapshot();
				const reset = pendingExternal !== null && !pendingExternal.startsWith(previous.value);
				const nativeChanged = normalizePathInputValue(nextValue, callbacks.current.singleLine) !== current;
				const notify = pendingExternal === null || (!reset && nativeChanged);
				if (pendingExternal !== null) {
					if (pendingExternal.startsWith(previous.value)) {
						nextValue += pendingExternal.slice(previous.value.length);
					} else {
						nextValue = pendingExternal;
						selection = clampPathSelection(nextValue, selection);
					}
				}
				pendingExternal = null;
				compositionStart = null;
				beforeEdit = null;
				composing.current = false;
				if (reset) history.reset();
				change({ value: nextValue, selection }, { record: !reset, before: previous, notify });
				if (pendingPaste.length) { const text = pendingPaste.join(""); pendingPaste = []; replace(text); }
				if (pendingPaths.length) { const paths = pendingPaths; pendingPaths = []; stage(paths); }
				if (pendingCitations.length) { const citations = pendingCitations; pendingCitations = []; citations.forEach(cite); }
			});
		}
		controllerRef.current = {
			remember, openChip, mathChange, mathExit,
			mathReady(field) {
				if (!math) return;
				math.field = field;
				// MathLive's simulateKeystroke only short-circuits if every char in the call is a keybinding.
				for (const ch of typed) typeInto(field, ch);
				typed = "";
			},
			external(next) {
				next = normalizePathInputValue(next, callbacks.current.singleLine);
				if (composing.current) { pendingExternal = next; return; }
				if (next === current) return;
				remember();
				const previous = snapshot();
				// joinDictation trims trailing whitespace and inserts a space before the tail.
				// Only updates with that shape get the deferred caret; an arbitrary
				// prefix update keeps its existing selection and undo behavior.
				const trimmed = current.trimEnd();
				const dictationAppend = !!next && (!current || (next.startsWith(`${trimmed} `) && next.length > trimmed.length + 1));
				if (dictationAppend || (next && next.startsWith(current))) history.push(previous);
				else history.reset();
				const focused = document.activeElement === root;
				appendCaretOnFocus = dictationAppend && !focused;
				const selection = saved.anchor === current.length && saved.focus === current.length
					? { anchor: next.length, focus: next.length } : clampPathSelection(next, saved);
				current = next;
				paint(selection, focused);
			},
		};
		paint(saved, false);
		if (initial.current.autoFocus) { root.focus(); restorePathSelection(root, saved); }
		root.addEventListener("focus", focusAfterAppend);
		root.addEventListener("pointerdown", pointerFocus);
		root.addEventListener(INSERT_FILE_PATHS_EVENT, insertEvent);
		root.addEventListener(TOGGLE_MATH_EVENT, toggleEvent);
		root.addEventListener(INSERT_CITATION_EVENT, insertCitationEvent);
		root.addEventListener(UPDATE_CITATION_EVENT, updateCitationEvent);
		root.addEventListener("beforeinput", beforeInput);
		root.addEventListener("input", input);
		root.addEventListener("keydown", keyDown);
		root.addEventListener("paste", paste);
		root.addEventListener("copy", copy);
		root.addEventListener("cut", copy);
		root.addEventListener("compositionstart", startComposition);
		root.addEventListener("compositionend", endComposition);
		document.addEventListener("selectionchange", remember);
		return () => {
			mounted = false;
			composing.current = false;
			controllerRef.current = null;
			root.removeEventListener("focus", focusAfterAppend);
			root.removeEventListener("pointerdown", pointerFocus);
			root.removeEventListener(INSERT_FILE_PATHS_EVENT, insertEvent);
			root.removeEventListener(TOGGLE_MATH_EVENT, toggleEvent);
			root.removeEventListener(INSERT_CITATION_EVENT, insertCitationEvent);
			root.removeEventListener(UPDATE_CITATION_EVENT, updateCitationEvent);
			root.removeEventListener("beforeinput", beforeInput);
			root.removeEventListener("input", input);
			root.removeEventListener("keydown", keyDown);
			root.removeEventListener("paste", paste);
			root.removeEventListener("copy", copy);
			root.removeEventListener("cut", copy);
			root.removeEventListener("compositionstart", startComposition);
			root.removeEventListener("compositionend", endComposition);
			document.removeEventListener("selectionchange", remember);
		};
	}, []);

	React.useLayoutEffect(() => { controllerRef.current?.external(value); }, [value, singleLine]);

	return <>
		<div
			{...props}
			ref={rootRef}
			role="textbox"
			aria-label={props["aria-label"] ?? placeholder}
			aria-multiline={singleLine ? "false" : "true"}
			aria-placeholder={placeholder}
			contentEditable
			suppressContentEditableWarning
			data-path-input=""
			data-file-path-input={fileInsertion ? "" : undefined}
			data-empty={initial.current.value.length === 0 ? "true" : "false"}
			data-file-path-default={fileInsertion && defaultDropTarget ? "" : undefined}
			data-placeholder={placeholder}
			className={cn(pathInputClassName(singleLine), className)}
			onKeyDown={(event) => {
				if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
				onKeyDown?.(event);
			}}
			onFocus={(event) => { controllerRef.current?.remember(); void preloadMathLive().catch(() => {}); onFocus?.(event); }}
			onBlur={(event) => { controllerRef.current?.remember(); onBlur?.(event); }}
			onInput={onInput}
			onPaste={onPaste}
			onCopy={onCopy}
			onCut={onCut}
			onCompositionStart={onCompositionStart}
			onCompositionEnd={onCompositionEnd}
		>{initial.current.value}</div>
		{chips.map(({ host, token }) => createPortal(token.kind === "path"
			? <FilePathChip path={token.path} contentEditable={false} />
			: token.kind === "math" ? <MathChip
				latex={token.latex}
				caret={active?.host === host ? active.caret : null}
				onOpen={() => controllerRef.current?.openChip(host)}
				onChange={(latex) => controllerRef.current?.mathChange(latex)}
				onExit={(side, refocus) => controllerRef.current?.mathExit(side, refocus)}
				onReady={(field) => controllerRef.current?.mathReady(field)}
			/>
			: <CitationChip citation={token.citation} variant="composer" contentEditable={false} source={{ start: token.start, end: token.end, link: token.text, host }} />, host))}
	</>;
});
