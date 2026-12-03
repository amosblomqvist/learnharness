import { QUESTION_SOURCE_ATTRIBUTE } from "@/components/selection-text";

/**
 * SELECTING AN OPTION'S LABEL TEXT (highlight-to-hint, plan 6.13). On a card
 * the hint toolbar watches, an option's label is selectable text inside the
 * row's button. A press there ends in the row's click either way, so the
 * click must tell a drag that SELECTED label text (to ask for a hint on it:
 * the row keeps its state) from a click that picks the option.
 *
 * Only a selection this press made counts. Chrome keeps an existing
 * selection through a press that lands inside it (so it can be dragged) and
 * collapses it after the click; that click picks the option like any other.
 * A press that wobbled a few pixels and caught one character is a click too;
 * the stray character is let go, so it offers no Hint.
 */

/** Pointer travel from which a press that selected text is a drag. */
export const LABEL_DRAG_MIN_PX = 8;

interface SelectionPoint { anchorNode: Node | null; anchorOffset: number; focusNode: Node | null; focusOffset: number }

/** A press that began in an option's label text. */
export interface LabelPress {
	row: Element;
	x: number;
	y: number;
	/** The selection the press found (null: none). */
	before: SelectionPoint | null;
}

function liveSelection(doc: Document): Selection | null {
	const selection = doc.defaultView?.getSelection();
	return selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection : null;
}

/** The press on a row, when it began in its label text (else null). */
export function beginLabelPress(row: Element, target: EventTarget | null, point: { clientX: number; clientY: number }): LabelPress | null {
	if (!(target as Element | null)?.closest?.(`[${QUESTION_SOURCE_ATTRIBUTE}]`)) return null;
	const selection = liveSelection(row.ownerDocument);
	const before = selection && { anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset, focusNode: selection.focusNode, focusOffset: selection.focusOffset };
	return { row, x: point.clientX, y: point.clientY, before };
}

/** What the press that ends in this click did: selected label text, wobbled
 *  onto a character, or nothing but click. */
export function labelPressOutcome(row: Element, press: LabelPress | null, click: { detail: number; clientX: number; clientY: number }): "selected" | "wobble" | "click" {
	// Keyboard activation (detail 0) and double/triple clicks are clicks, as before.
	if (!press || press.row !== row || click.detail !== 1) return "click";
	const selection = liveSelection(row.ownerDocument);
	if (!selection?.anchorNode || !selection.focusNode || !row.contains(selection.anchorNode) || !row.contains(selection.focusNode)) return "click";
	const before = press.before;
	if (before && before.anchorNode === selection.anchorNode && before.anchorOffset === selection.anchorOffset
		&& before.focusNode === selection.focusNode && before.focusOffset === selection.focusOffset) return "click";
	const travel = Math.hypot(click.clientX - press.x, click.clientY - press.y);
	return travel >= LABEL_DRAG_MIN_PX || selection.toString().replace(/\s/g, "").length >= 2 ? "selected" : "wobble";
}
