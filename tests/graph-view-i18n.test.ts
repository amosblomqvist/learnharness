/** Component EN-mirror drift guard (i18n wave, graph-view increment). THE
 *  guarantees:
 *   1. every GRAPH_VIEW_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key — including the keys
 *      graph-view BORROWS from other blocks (knowledgeSummary, sidebar,
 *      settings.graph), because the mirror must pin everything the view
 *      renders wherever it lives;
 *   2. every catalog key the component renders through t()/translate() has
 *      a mirror entry AND a catalog value (no render-site key drifts
 *      silently out of the mirror);
 *   3. the dynamic key families are complete: PHASE_KEY maps every
 *      ExtractionPhase id to a mirrored graphView.phase* key, and
 *      graphView.unpricedRuns carries all four CLDR plural categories the
 *      mirror declares;
 *   4. timeAgo's default path (translateEn) stays byte-identical to the EN
 *      catalog — the pinned "now"/"12m"/"3h"/"2d" forms. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import { GRAPH_VIEW_EN } from "../components/graph-view.tsx";
import { timeAgo } from "../components/graph-view.tsx";

test("the graph-view EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(GRAPH_VIEW_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
});

test("every rendered catalog key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/graph-view.tsx", "utf8");
	// Both render seams: the component t() and the pure translate() param
	// (timeAgo). The regex must not match unrelated identifiers.
	const rendered = [...src.matchAll(/(?:\bt|translate)\("([A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
	assert(rendered.length > 0, "no render-site keys found — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof GRAPH_VIEW_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("PHASE_KEY maps every ExtractionPhase id to a mirrored catalog key", () => {
	const src = fs.readFileSync("components/graph-view.tsx", "utf8");
	// The PHASE_KEY literal block: id -> "graphView.phase*" entries.
	const block = src.match(/const PHASE_KEY: Record<string, string> = \{([\s\S]*?)\};/);
	assert.ok(block, "PHASE_KEY block not found");
	const ids = ["queued", "extracting", "waiting", "auditing", "merging"];
	const body: string = block![1] as string;
	for (const id of ids) {
		const m: RegExpMatchArray | null = body.match(new RegExp(`${id}:\\s*"([A-Za-z0-9.]+)"`));
		assert.ok(m, `PHASE_KEY has no entry for "${id}"`);
		const key: string = m![1] as string;
		assert.equal(typeof GRAPH_VIEW_EN[key], "string", `${key} (target of PHASE_KEY.${id}) has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is missing from en.json`);
	}
});

test("graphView.unpricedRuns carries all four CLDR plural categories", () => {
	for (const category of ["one", "few", "many", "other"]) {
		const key = `graphView.unpricedRuns.${category}`;
		assert.equal(typeof GRAPH_VIEW_EN[key], "string", `${key} has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is missing from en.json`);
	}
});

test("timeAgo's default path stays byte-identical to the EN catalog", () => {
	const now = Date.now();
	assert.equal(timeAgo(now - 10_000), translateIn(en, "graphView.timeNow"));
	assert.equal(timeAgo(now - 12 * 60_000), translateIn(en, "graphView.timeMinutes", { count: 12 }));
	assert.equal(timeAgo(now - 3 * 3_600_000), translateIn(en, "graphView.timeHours", { count: 3 }));
	assert.equal(timeAgo(now - 2 * 86_400_000), translateIn(en, "graphView.timeDays", { count: 2 }));
	// The pinned literal forms, verbatim.
	assert.equal(timeAgo(now - 10_000), "now");
	assert.equal(timeAgo(now - 12 * 60_000), "12m");
	assert.equal(timeAgo(now - 3 * 3_600_000), "3h");
	assert.equal(timeAgo(now - 2 * 86_400_000), "2d");
});