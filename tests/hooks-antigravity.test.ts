/**
 * Antigravity hook adapter tests: spawns scripts/hooks/adapters/antigravity.mjs with
 * documented camelCase payloads, fake eslint/npm binaries on PATH, and temp git repos.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { statePath } from "../scripts/hooks/core/stop-gate.mjs";

const ADAPTER = path.resolve("scripts/hooks/adapters/antigravity.mjs");
const tmpRoots: string[] = [];
const sessions: string[] = [];

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(options: { eslintExit?: number; npmExit?: number } = {}): { repo: string; agentsDir: string; binDir: string } {
	const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-test-")));
	tmpRoots.push(repo);
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	git(repo, "config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");

	const agentsDir = path.join(repo, ".agents");
	fs.mkdirSync(agentsDir, { recursive: true });

	fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "node_modules/\n");
	fs.mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
	const eslintBin = path.join(repo, "node_modules", "eslint", "bin");
	fs.mkdirSync(eslintBin, { recursive: true });
	const eslintExit = options.eslintExit ?? 0;
	const eslintScript =
		eslintExit === 0 ? "process.exit(0);" : `process.stdout.write("  1:1  error  bad thing  no-bad\\n"); process.exit(${eslintExit});`;
	fs.writeFileSync(path.join(eslintBin, "eslint.js"), eslintScript);

	const binDir = path.join(repo, ".fake-bin");
	fs.mkdirSync(binDir, { recursive: true });
	const npmExit = options.npmExit ?? 0;
	const npmScript = npmExit === 0 ? "#!/bin/sh\nexit 0\n" : `#!/bin/sh\necho "verify failed boom"\nexit ${npmExit}\n`;
	fs.writeFileSync(path.join(binDir, "npm"), npmScript, { mode: 0o755 });

	return { repo, agentsDir, binDir };
}

function newConversationId(): string {
	const id = `agy-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
	sessions.push(id);
	return id;
}

function stateFileFor(sessionId: string): string {
	return statePath(sessionId);
}

function runAdapter(
	event: string,
	stdin: string | object,
	options: { cwd?: string; binDir?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
	const input = typeof stdin === "string" ? stdin : JSON.stringify(stdin);
	const env = options.binDir ? { ...process.env, PATH: `${options.binDir}:${process.env.PATH ?? ""}` } : process.env;
	const res = spawnSync(process.execPath, [ADAPTER, event], {
		cwd: options.cwd ?? process.cwd(),
		input,
		encoding: "utf8",
		env,
	});
	return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
	for (const id of sessions) {
		fs.rmSync(stateFileFor(`agy:${id}`), { force: true });
		fs.rmSync(stateFileFor(id), { force: true });
	}
	fs.rmSync(stateFileFor("agy:unknown"), { force: true });
});

test("session-start prefixes session id with agy: and resolves repo from workspacePaths", () => {
	const { repo, agentsDir } = makeRepo();
	const conversationId = newConversationId();
	const res = runAdapter(
		"session-start",
		{
			conversationId,
			workspacePaths: [repo],
			hookEventName: "SessionStart",
			cwd: "",
		},
		{ cwd: agentsDir },
	);
	assert.equal(res.status, 0);
	assert.equal(res.stdout, "");
	assert.equal(fs.existsSync(stateFileFor(`agy:${conversationId}`)), true);
	assert.equal(fs.existsSync(stateFileFor(conversationId)), false);
});

test("post-tool-use emits overwriteResult on write_file and edit_file lint errors", () => {
	const { repo, agentsDir } = makeRepo({ eslintExit: 1 });
	const conversationId = newConversationId();

	for (const tool of [
		{ name: "write_file", args: { Path: path.join(repo, "a.ts"), Content: "export const a = 1;\n", Overwrite: true } },
		{ name: "edit_file", args: { Path: "a.ts", Target: "1", Replacement: "2" } },
	]) {
		const res = runAdapter(
			"post-tool-use",
			{
				conversationId,
				workspacePaths: [repo],
				hookEventName: "PostToolUse",
				cwd: repo,
				stepIdx: 1,
				toolCall: { id: "toolu_1", ...tool },
			},
			{ cwd: agentsDir },
		);
		assert.equal(res.status, 0);
		const parsed = JSON.parse(res.stdout) as { overwriteResult?: string };
		assert.match(parsed.overwriteResult ?? "", /^The edit to a\.ts was applied\. ESLint reported errors in that file/);
		assert.match(parsed.overwriteResult ?? "", /1:1  error  bad thing  no-bad/);
	}
});

test("post-tool-use skips clean files and non-file-writing tools", () => {
	const clean = makeRepo({ eslintExit: 0 });
	const dirty = makeRepo({ eslintExit: 1 });

	const cleanRes = runAdapter("post-tool-use", {
		conversationId: newConversationId(),
		workspacePaths: [clean.repo],
		hookEventName: "PostToolUse",
		cwd: clean.repo,
		toolCall: { id: "toolu_2", name: "write_file", args: { Path: "a.ts", Content: "export const a = 1;\n" } },
	});
	assert.equal(cleanRes.status, 0);
	assert.equal(cleanRes.stdout, "");

	const readRes = runAdapter("post-tool-use", {
		conversationId: newConversationId(),
		workspacePaths: [dirty.repo],
		hookEventName: "PostToolUse",
		cwd: dirty.repo,
		toolCall: { id: "toolu_3", name: "read_file", args: { Path: "a.ts" } },
	});
	assert.equal(readRes.status, 0);
	assert.equal(readRes.stdout, "");
});

test("stop blocks up to 3 times with continuationActive=true, then warns on stderr, and allows on pass", () => {
	const { repo, agentsDir, binDir } = makeRepo({ npmExit: 1 });
	const conversationId = newConversationId();

	runAdapter(
		"session-start",
		{ conversationId, workspacePaths: [repo], hookEventName: "SessionStart", cwd: repo },
		{ cwd: agentsDir, binDir },
	);

	// No changes -> allow with no output
	const allowClean = runAdapter(
		"stop",
		{ conversationId, workspacePaths: [repo], hookEventName: "Stop", cwd: repo, executionNum: 0, continuationActive: false },
		{ cwd: agentsDir, binDir },
	);
	assert.equal(allowClean.status, 0);
	assert.equal(allowClean.stdout, "");

	// Introduce code change
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");

	for (let i = 1; i <= 3; i++) {
		const res = runAdapter(
			"stop",
			{
				conversationId,
				workspacePaths: [repo],
				hookEventName: "Stop",
				cwd: repo,
				executionNum: i - 1,
				terminationReason: "NO_TOOL_CALL",
				fullyIdle: true,
				continuationActive: i > 1,
			},
			{ cwd: agentsDir, binDir },
		);
		assert.equal(res.status, 0);
		const parsed = JSON.parse(res.stdout) as { decision?: string; reason?: string };
		assert.equal(parsed.decision, "continue");
		assert.match(parsed.reason ?? "", new RegExp(`block ${i}/3`));
		assert.match(parsed.reason ?? "", /verify failed boom/);
	}

	// 4th stop on unchanged failing code -> warn on stderr, allow (no stdout)
	const warnRes = runAdapter(
		"stop",
		{
			conversationId,
			workspacePaths: [repo],
			hookEventName: "Stop",
			cwd: repo,
			executionNum: 3,
			terminationReason: "NO_TOOL_CALL",
			fullyIdle: true,
			continuationActive: true,
		},
		{ cwd: agentsDir, binDir },
	);
	assert.equal(warnRes.status, 0);
	assert.equal(warnRes.stdout, "");
	assert.match(warnRes.stderr, /still failing/);

	// Fix verify -> allow with no output
	fs.writeFileSync(path.join(binDir, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 3;\n");
	const passRes = runAdapter(
		"stop",
		{
			conversationId,
			workspacePaths: [repo],
			hookEventName: "Stop",
			cwd: repo,
			executionNum: 4,
			terminationReason: "NO_TOOL_CALL",
			fullyIdle: true,
			continuationActive: true,
		},
		{ cwd: agentsDir, binDir },
	);
	assert.equal(passRes.status, 0);
	assert.equal(passRes.stdout, "");
});

test("malformed stdin and unknown events always exit 0", () => {
	const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-nogit-"));
	tmpRoots.push(nonGitDir);
	for (const event of ["session-start", "post-tool-use", "stop", "unknown-event"]) {
		const res = runAdapter(event, "{not valid json", { cwd: nonGitDir });
		assert.equal(res.status, 0);
		assert.equal(res.stdout, "");
	}
});

test("post-tool-use emits nothing when the tool call failed (payload.error set)", () => {
	const { repo, agentsDir } = makeRepo({ eslintExit: 1 });
	const res = runAdapter(
		"post-tool-use",
		{
			conversationId: newConversationId(),
			workspacePaths: [repo],
			hookEventName: "PostToolUse",
			cwd: repo,
			error: "target not found in file",
			toolCall: { id: "toolu_e", name: "edit_file", args: { Path: "a.ts", Target: "zzz", Replacement: "2" } },
		},
		{ cwd: agentsDir },
	);
	assert.equal(res.status, 0);
	assert.equal(res.stdout, "");
});

function stopPayload(repo: string, conversationId: string, extra: object): object {
	return { conversationId, workspacePaths: [repo], hookEventName: "Stop", cwd: repo, executionNum: 0, continuationActive: false, ...extra };
}

test("stop skips the gate unless the agent stopped normally and is fully idle", () => {
	const cases: object[] = [
		{ terminationReason: "USER_CANCELED", fullyIdle: true },
		{ terminationReason: "ERROR", fullyIdle: true, error: "boom" },
		{ terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED", fullyIdle: true },
		{ terminationReason: "NO_TOOL_CALL", fullyIdle: false },
	];
	for (const extra of cases) {
		const { repo, agentsDir, binDir } = makeRepo({ npmExit: 1 });
		const logFile = path.join(repo, "npm.log");
		fs.writeFileSync(path.join(binDir, "npm"), `#!/bin/sh\necho ran >> "${logFile}"\necho "verify failed boom"\nexit 1\n`, { mode: 0o755 });
		const conversationId = newConversationId();
		runAdapter("session-start", { conversationId, workspacePaths: [repo], hookEventName: "SessionStart", cwd: repo }, { cwd: agentsDir, binDir });
		fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");
		const res = runAdapter("stop", stopPayload(repo, conversationId, extra), { cwd: agentsDir, binDir });
		assert.equal(res.status, 0, JSON.stringify(extra));
		assert.equal(res.stdout, "", JSON.stringify(extra));
		assert.equal(fs.existsSync(logFile), false, `verify ran for ${JSON.stringify(extra)}`);
	}
});

test("stop with NO_TOOL_CALL and failing verify returns decision continue", () => {
	const { repo, agentsDir, binDir } = makeRepo({ npmExit: 1 });
	const conversationId = newConversationId();
	runAdapter("session-start", { conversationId, workspacePaths: [repo], hookEventName: "SessionStart", cwd: repo }, { cwd: agentsDir, binDir });
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");
	const res = runAdapter("stop", stopPayload(repo, conversationId, { terminationReason: "NO_TOOL_CALL", fullyIdle: true }), {
		cwd: agentsDir,
		binDir,
	});
	assert.equal(res.status, 0);
	assert.equal((JSON.parse(res.stdout) as { decision?: string }).decision, "continue");
});

test("post-tool-use resolves a relative Path via the git toplevel when no cwd or workspacePaths are given", () => {
	const { repo, agentsDir } = makeRepo({ eslintExit: 1 });
	const res = runAdapter(
		"post-tool-use",
		{
			conversationId: newConversationId(),
			hookEventName: "PostToolUse",
			cwd: "",
			toolCall: { id: "toolu_g", name: "edit_file", args: { Path: "a.ts", Target: "1", Replacement: "2" } },
		},
		{ cwd: agentsDir },
	);
	assert.equal(res.status, 0);
	assert.match((JSON.parse(res.stdout) as { overwriteResult?: string }).overwriteResult ?? "", /ESLint reported errors/);
});
