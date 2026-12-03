"use client";

import type { MouseEvent } from "react";

// Focus falls back to the body so the next Enter submits instead of re-clicking.
// Not focused into a text field, which would take the arrow keys as caret moves.
// e.detail === 0 is a keyboard click, which keeps its focus.
export function blurAfterPointerClick(e: MouseEvent<HTMLElement>): void {
	if (e.detail === 0) return;
	e.currentTarget.blur();
}
