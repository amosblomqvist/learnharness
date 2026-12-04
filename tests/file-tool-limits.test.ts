import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { findTool } from "../src/agent/tools/find.ts";
import { lsTool } from "../src/agent/tools/ls.ts";

for (const tool of [lsTool, findTool]) {
	it(`${tool.name} rejects nonpositive limits before searching a populated directory`, async (t) => {
		const root = await mkdtemp(path.join(os.tmpdir(), "lh-file-limits-"));
		t.after(() => rm(root, { recursive: true }));
		await writeFile(path.join(root, "lesson.md"), "learner notes\n");
		const input = { path: root, ...(tool.name === "find" ? { pattern: "*.md" } : {}) };
		for (const limit of [0, -1]) {
			assert.throws(
				() =>
					validateToolArguments(tool, {
						type: "toolCall",
						id: "invalid-limit",
						name: tool.name,
						arguments: { ...input, limit },
					}),
				/limit/,
				`limit ${limit} must reach the tutor as an argument error`,
			);
		}
		for (const limit of [undefined, 1]) {
			const args = validateToolArguments(tool, {
				type: "toolCall",
				id: "valid-limit",
				name: tool.name,
				arguments: limit === undefined ? input : { ...input, limit },
			});
			const result = await tool.execute!("valid-limit", args);
			const part = result.content[0]!;
			assert.ok(part.type === "text");
			assert.match(part.text, /^lesson\.md(?:\n|$)/);
		}
	});
}
