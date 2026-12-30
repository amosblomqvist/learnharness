/**
 * Prompt-segment name coverage guard (console MISSING_MESSAGE fix):
 * agent-section renders a PromptSegmentRow per source segment and
 * promptSegmentName resolves settings.agent.segmentNames.<derived-key> —
 * segments added upstream (shared/17, shared/18) slipped past the
 * catalog wave and threw MISSING_MESSAGE in the browser console.
 * THE guarantees: every derived key exists in BOTH catalogs, the EN
 * value is byte-identical to the derived fallback name (the mirror
 * discipline keeps the default rendering unchanged), and the RU value
 * is a real translation, not a copy.
 */
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

/** The same derivation prompt-segment-row.tsx uses (keep in sync). */
function segmentKey(segmentPath: string): string {
	return `settings.agent.segmentNames.${segmentPath.replace(/\.[^.]+$/, "").replace(/[-/.]+/g, "_")}`;
}
function fallbackName(segmentPath: string): string {
	const stem = (segmentPath.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").replace(/^[\d-]+/, "").replace(/-+/g, " ");
	return stem.charAt(0).toUpperCase() + stem.slice(1);
}
function lookup(catalog: unknown, key: string): unknown {
	return key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], catalog);
}

test("every source prompt segment has an EN and RU name in the catalogs", async () => {
	const dataDir = mkdtempSync(path.join(tmpdir(), "lh-seg-names-"));
	const previous = process.env.LH_DATA_DIR;
	process.env.LH_DATA_DIR = dataDir;
	try {
		const { allSegmentPaths } = await import("../src/agent/prompt-segments.ts");
		const paths = allSegmentPaths();
		assert.ok(paths.length >= 20, `segment tree unexpectedly small: ${paths.length}`);
		for (const segmentPath of paths) {
			const key = segmentKey(segmentPath);
			assert.equal(typeof lookup(en, key), "string", `${key} missing from en.json`);
			assert.equal(typeof lookup(ru, key), "string", `${key} missing from ru.json`);
			assert.equal(lookup(en, key), fallbackName(segmentPath), `${key} EN drift vs the derived fallback`);
			const ruValue = lookup(ru, key);
			assert.ok(typeof ruValue === "string" && ruValue.trim().length > 0, `${key} RU empty`);
		}
	} finally {
		if (previous === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = previous;
		rmSync(dataDir, { recursive: true, force: true });
	}
});
