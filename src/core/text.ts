/** Slice to at most `max` UTF-16 code units without splitting a surrogate pair.
 *  If the cut would land between a high and low surrogate, back off one unit. */
export function sliceSafe(text: string, max: number): string {
	if (max <= 0) return "";
	if (text.length <= max) return text;
	const cut = isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : max;
	return text.slice(0, cut);
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}
