import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

test("notes import rejects invalid concurrency instead of silently skipping notes", () => {
	const root = mkdtempSync(path.join(tmpdir(), "lh-import-notes-"));
	try {
		const notes = path.join(root, "notes");
		const data = path.join(root, "data");
		mkdirSync(notes);
		mkdirSync(data);
		writeFileSync(path.join(notes, "note.md"), "Synthetic note\n");
		const repo = path.resolve(import.meta.dirname, "..");
		for (const concurrency of ["0", "-1", "1.5", "invalid"]) {
			const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/import-notes.ts", notes, concurrency], {
				cwd: repo,
				env: { ...process.env, LH_DATA_DIR: data, LH_AUTH_FILE: path.join(data, "auth.json"), LH_IGNORE_ENV_KEYS: "1" },
				encoding: "utf8",
			});
			assert.equal(result.status, 1, `${concurrency}: ${result.stderr}`);
			assert.match(result.stderr, /concurrency must be a positive integer/);
			assert.doesNotMatch(result.stdout, /done:/);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
