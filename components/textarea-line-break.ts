import { insertLineBreak } from "./path-input-dom";

/** Apply the learner's line break (list continuation included) to a plain
 *  textarea. The browser's own text insertion keeps native undo; where it is
 *  unavailable, the field is written directly and `apply` reports the value.
 *  An edit that would pass the field's maxLength is skipped. */
export function insertTextareaLineBreak(field: HTMLTextAreaElement, apply: (value: string) => void): void {
	const value = field.value;
	const edit = insertLineBreak(value, { anchor: field.selectionStart ?? value.length, focus: field.selectionEnd ?? value.length });
	if (field.maxLength > 0 && edit.value.length > field.maxLength) return;
	let start = 0;
	while (start < value.length && start < edit.value.length && value[start] === edit.value[start]) start++;
	let end = 0;
	while (end < value.length - start && end < edit.value.length - start && value[value.length - 1 - end] === edit.value[edit.value.length - 1 - end]) end++;
	const inserted = edit.value.slice(start, edit.value.length - end);
	// linkedom (the test DOM) has no selection API or execCommand; Chromium has both.
	field.setSelectionRange?.(start, value.length - end);
	const doc = field.ownerDocument;
	const native = typeof doc.execCommand === "function" && doc.execCommand(inserted ? "insertText" : "delete", false, inserted);
	if (!native) {
		field.value = edit.value;
		apply(edit.value);
	}
	field.setSelectionRange?.(edit.selection.anchor, edit.selection.focus);
}
