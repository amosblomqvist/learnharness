import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { findTool } from "../src/agent/tools/find.ts";
import { grepTool } from "../src/agent/tools/grep.ts";

it("find and grep keep globstar directory names on segment boundaries", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "lh-glob-boundaries-"));
	t.after(() => rm(root, { recursive: true }));
	for (const folder of ["notes", "mynotes", "deep/notes", "deep/mynotes"]) {
		await mkdir(path.join(root, folder), { recursive: true });
		await writeFile(path.join(root, folder, "lesson.md"), "source marker\n");
	}
	for (const pattern of ["**/notes/*.md", "notes/*.md", "/**/notes/*.md"]) {
		const found = await findTool.execute!("find", { path: root, pattern });
		assert.deepEqual(found.content, [{ type: "text", text: "deep/notes/lesson.md\nnotes/lesson.md" }], pattern);
		const searched = await grepTool.execute!("grep", { path: root, pattern: "marker", glob: pattern });
		assert.deepEqual(searched.content, [{ type: "text", text: "deep/notes/lesson.md:1: source marker\nnotes/lesson.md:1: source marker" }], pattern);
	}
});

it("find permits zero or more whole directories inside a glob", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "lh-glob-depth-"));
	t.after(() => rm(root, { recursive: true }));
	for (const folder of ["src", "src/deep", "src/deep/more"]) {
		await mkdir(path.join(root, folder), { recursive: true });
		await writeFile(path.join(root, folder, "test.ts"), "example\n");
		await writeFile(path.join(root, folder, "contest.ts"), "example\n");
	}
	const found = await findTool.execute!("find", { path: root, pattern: "src/**/test.ts" });
	assert.deepEqual(found.content, [{ type: "text", text: "src/deep/more/test.ts\nsrc/deep/test.ts\nsrc/test.ts" }]);
});
