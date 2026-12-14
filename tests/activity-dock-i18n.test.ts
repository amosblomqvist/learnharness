/** Component EN-mirror drift guard (i18n wave, activity-dock increment). THE
 *  guarantees:
 *   1. every ACTIVITY_DOCK_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key;
 *   2. every activityDock.* key the component renders through t() has a
 *      mirror entry AND a catalog value (no render-site key drifts silently
 *      out of the mirror);
 *   3. toBlobs' no-provider default (translateEn) stays byte-identical to
 *      the EN catalog for the strings it folds into blob data (the
 *      refusal lines + the plugin fallback title) — render-activity-dock
 *      pins these, and the mirror is what keeps them honest. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import { ACTIVITY_DOCK_EN, toBlobs, type ActivityFeed } from "../components/activity-dock.tsx";

test("the activity-dock EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(ACTIVITY_DOCK_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
});

test("every activityDock.* render-site key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/activity-dock.tsx", "utf8");
	const rendered = [...src.matchAll(/t\("(activityDock\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
	assert(rendered.length > 0, "no render-site keys found — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof ACTIVITY_DOCK_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("toBlobs' default path folds byte-identical EN strings (the pinned refusal + fallback title)", () => {
	const feed: ActivityFeed = {
		jobs: [
			{
				id: "refused-model", kind: "research", chatId: "c1", toolCallId: "t1", status: "error",
				activity: "failed", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
				title: "T", contextLimit: null,
				error: "No model configured — set up your models first (missing: vision)",
			},
			{
				id: "refused-key", kind: "research", chatId: "c2", toolCallId: "t2", status: "error",
				activity: "failed", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
				title: "T", contextLimit: null,
				error: "No OpenRouter key is set — add one in Settings → Providers",
			},
			{
				id: "bare-plugin", kind: "plugin", chatId: "c3", toolCallId: "t3", status: "running",
				activity: "", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
				title: "T", contextLimit: null, plugin: undefined,
			},
		],
		extractions: [],
	};
	const blobs = toBlobs(feed);
	assert.equal(blobs[0]!.activity, "needs model setup");
	assert.equal(blobs[1]!.activity, "needs a provider key");
	assert.equal(blobs[2]!.title, "Plugin worker");
});
