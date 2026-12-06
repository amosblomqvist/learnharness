/**
 * THE COMPACTION DIVIDERS — SSR render pins (owner round 14; inert since
 * release polish 2026-10-06). Two ruled surfaces from one marker: the
 * MOMENT divider (minimal centered small text, the retrying-message
 * register — no rule lines) where the user is when compaction lands, and
 * the CUT divider (the longer one — phase-divider geometry, dotted rules
 * + a chip carrying the summarized token count) at the kept boundary.
 *
 * NOT VIEWABLE (owner, 2026-10-06): the summary dialog is gone — the
 * compaction content is model-facing plumbing; anyone who wants to
 * inspect it reads their provider logs. The pins below hold the
 * dividers INERT: plain markup, no button, no affordance, and the
 * marker's summary text never reaches the DOM.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import {
	CompactionCutDivider,
	CompactionMomentDivider,
	type CompactionDividerData,
} from "../components/compaction-divider.tsx";

const data: CompactionDividerData = {
	content: "[SESSION HISTORY COMPACTED]\n\nTHE LEARNER'S UNDERSTANDING: …",
	details: {
		firstKeptMessageId: "kept_1",
		tokensBefore: 152000,
		at: "2026-10-05T00:00:00.000Z",
	},
};

describe("not viewable (owner, release polish 2026-10-06)", () => {
	it("the marker's summary text never reaches the DOM — provider logs are the inspection path", () => {
		for (const html of [
			renderToStaticMarkup(<CompactionMomentDivider data={data} />),
			renderToStaticMarkup(<CompactionCutDivider data={data} />),
		]) {
			assert.ok(!html.includes("[SESSION HISTORY COMPACTED]"), "the header stays out");
			assert.ok(!html.includes("THE LEARNER"), "the summary stays out");
		}
	});
});
