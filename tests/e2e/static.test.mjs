/** Static (no build, no browser) guards: feature manifest snapshot and
 * Electron IPC parity. Update the snapshot on purpose with
 * `UPDATE_E2E_SNAPSHOT=1 node --test tests/e2e/static.test.mjs`. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { apiRoutes, ipcSurface, manifest } from "./manifest.mjs";

const SNAPSHOT = path.join(import.meta.dirname, "manifest.snapshot.json");

test("feature manifest matches the snapshot", () => {
	const actual = manifest();
	if (process.env.UPDATE_E2E_SNAPSHOT) fs.writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, "\t")}\n`);
	const expected = JSON.parse(fs.readFileSync(SNAPSHOT, "utf8"));
	for (const key of Object.keys(expected)) {
		const missing = expected[key].filter((v) => !actual[key].includes(v));
		assert.deepEqual(missing, [], `${key}: feature(s) disappeared (intentional? re-run with UPDATE_E2E_SNAPSHOT=1)`);
	}
	assert.deepEqual(actual, expected, "manifest gained entries: re-run with UPDATE_E2E_SNAPSHOT=1 to record them");
});

test("every API route module exports at least one verb", () => {
	for (const route of apiRoutes()) assert.ok(route.methods.length > 0, `${route.pattern} exports no HTTP method`);
});

test("electron IPC: every preload channel has a main-process counterpart", () => {
	const s = ipcSurface();
	assert.ok(s.handled.length > 5 && s.invoked.length > 5, "parsed no channels: the IPC patterns went stale");
	assert.deepEqual(
		s.invoked.filter((c) => !s.handled.includes(c)),
		[],
		"preload invokes a channel main does not handle",
	);
	assert.deepEqual(
		s.emitted.filter((c) => !s.listened.includes(c)),
		[],
		"preload sends a channel main does not listen on",
	);
	assert.deepEqual(
		s.subscribed.filter((c) => !s.sent.includes(c)),
		[],
		"preload listens on a channel main never sends",
	);
});

test("electron IPC: every main-process channel is exposed through the preload", () => {
	const s = ipcSurface();
	assert.deepEqual(
		s.handled.filter((c) => !s.invoked.includes(c)),
		[],
		"main handles a channel the preload never invokes",
	);
	assert.deepEqual(
		s.listened.filter((c) => !s.emitted.includes(c)),
		[],
		"main listens on a channel the preload never sends",
	);
	assert.deepEqual(
		s.sent.filter((c) => !s.subscribed.includes(c)),
		[],
		"main sends a channel the preload never subscribes to",
	);
});
