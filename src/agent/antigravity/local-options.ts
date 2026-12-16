import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalCliOptions } from "../../core/local-cli.ts";

export async function prepareAntigravityArgs(scratch: string, options: LocalCliOptions): Promise<string[]> {
	const args = ["acp", "--stdio", "--include-default-customizations=false", "--process-per-session"];
	if (!options.nativeTools || options.sandbox !== "danger-full-access") args.push("--sandbox");
	if (options.nativeTools) {
		for (const directory of options.additionalDirectories ?? []) args.push("--add-dir", directory);
	} else {
		const directory = join(scratch, ".agents", "agents");
		await mkdir(directory, { recursive: true, mode: 0o700 });
		// MCP tools arrive through the session registry; this list controls native components.
		await writeFile(join(directory, "learnharness.md"), [
			"---", "name: learnharness", "description: LearnHarness tools and permissions", "excludeDefaultComponents: true", "mainAgent: true", "subagent: false",
			"tools: []", "---", "Use the LearnHarness instructions and tools supplied for this session.",
		].join("\n"), { mode: 0o600 });
		args.push("--agent", "learnharness");
	}
	return args;
}
