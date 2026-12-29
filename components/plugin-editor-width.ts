import { useEffect, useLayoutEffect } from "react";
import type { QuestionEditorLease } from "./plugin-question-editor";

export interface EditorWidthPreference {
	adapt: boolean;
	report(width: number | undefined): void;
}

/** Request after adoption in a visible editor, report only the current lease's
 * settled hint. Folding and settings toggles don't discard a cached hint. */
export function useEditorWidthPreference(
	lease: Pick<QuestionEditorLease, "mounted" | "preferredContentWidth" | "requestPreferredContentWidth"> | null,
	visible: boolean,
	preference?: EditorWidthPreference,
) {
	const request = visible && !!preference?.adapt && !!lease?.mounted;
	useEffect(() => {
		if (request) void lease?.requestPreferredContentWidth();
	}, [request, lease]);

	const width = lease?.preferredContentWidth;
	const report = preference?.report;
	useLayoutEffect(() => {
		if (!report || width === undefined) return;
		report(width);
		return () => report(undefined);
	}, [lease, report, width]);
}
