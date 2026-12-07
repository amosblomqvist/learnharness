/**
 * Codex hook adapter tests: patch-path extraction, payload to output mapping, malformed stdin.
 * Unit tests inject fake lint/stop functions; subprocess tests use a temp repo and a fake `npm` on PATH.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { statePath } from "../scripts/hooks/core/stop-gate.mjs";
import { editedPaths, extractPatchPaths, handlePostToolUse, handleStop } from "../scripts/hooks/adapters/codex.mjs";

type LintResult = { status: "ok" | "skip" | "errors"; message: string };
type StopResult = { action: "allow" | "block" | "warn"; reason?: string; message?: string };
const extractTyped = extractPatchPaths as (patch: unknown) => string[];
const editedTyped = editedPaths as (payload: Record<string, unknown>) => string[];
const postTyped = handlePostToolUse as (
	payload: Record<string, unknown>,
	lint: (input: { filePath: string; cwd: string }) => LintResult,
) => Record<string, unknown> | undefined;
const stopTyped = handleStop as (
	payload: Record<string, unknown>,
	check: (input: { sessionId: string; cwd: string }) => Promise<StopResult>,
) => Promise<Record<string, unknown> | undefined>;

const ADAPTER = path.resolve(import.meta.dirname, "../scripts/hooks/adapters/codex.mjs");
const tmpRoots: string[] = [];
after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

const PATCH = [
	"*** Begin Patch",
	"*** Add File: components/new.tsx",
	"+export const a = 1;",
	"*** Update File: lib/a.ts",
	"@@",
	"-x",
	"+y",
	"*** Update File: lib/old.ts",
	"*** Move to: lib/moved.ts",
	"@@",
	"-a",
	"+b",
	"*** Delete File: lib/gone.ts",
	"*** Update File: lib/a.ts",
	"@@",
	"-y",
	"+z",
	"*** End Patch",
].join("\n");

test("extractPatchPaths: add, update, move-to, skips delete, dedupes", () => {
	assert.deepEqual(extractTyped(PATCH), ["components/new.tsx", "lib/a.ts", "lib/old.ts", "lib/moved.ts"]);
	assert.deepEqual(extractTyped(undefined), []);
	assert.deepEqual(extractTyped("*** Delete File: x.ts"), []);
});

test("editedPaths: apply_patch shapes, direct write tools, shell ignored", () => {
	assert.deepEqual(editedTyped({ tool_name: "apply_patch", tool_input: { command: PATCH } }).length, 4);
	assert.deepEqual(editedTyped({ tool_name: "apply_patch", tool_input: PATCH }).length, 4);
	assert.deepEqual(editedTyped({ tool_name: "apply_patch", tool_input: { input: PATCH } }).length, 4);
	assert.deepEqual(editedTyped({ tool_name: "Write", tool_input: { file_path: "a.ts" } }), ["a.ts"]);
	assert.deepEqual(editedTyped({ tool_name: "Edit", tool_input: { path: "b.ts" } }), ["b.ts"]);
	assert.deepEqual(editedTyped({ tool_name: "shell", tool_input: { command: `cat <<'EOF'\n${PATCH}\nEOF` } }), []);
	assert.deepEqual(editedTyped({}), []);
});

test("post-tool-use: lint errors become additionalContext, one section per failing file", () => {
	const seen: string[] = [];
	const out = postTyped({ tool_name: "apply_patch", tool_input: { command: PATCH }, cwd: "/repo" }, ({ filePath, cwd }) => {
		seen.push(`${cwd}:${filePath}`);
		return filePath === "lib/a.ts" || filePath === "lib/moved.ts"
			? { status: "errors", message: `bad ${filePath}\n` }
			: { status: "ok", message: "" };
	});
	assert.equal(seen.length, 4);
	assert.deepEqual(out, {
		hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "bad lib/a.ts\n\nbad lib/moved.ts" },
	});
});

test("post-tool-use: clean or skipped lint produces no output", () => {
	const out = postTyped({ tool_name: "apply_patch", tool_input: { command: PATCH } }, () => ({ status: "skip", message: "" }));
	assert.equal(out, undefined);
});

test("stop: block, warn and allow map to Codex protocol; session id is prefixed", async () => {
	let sessionId = "";
	const make = (result: StopResult) => async (input: { sessionId: string; cwd: string }) => {
		sessionId = input.sessionId;
		return result;
	};
	assert.deepEqual(await stopTyped({ session_id: "s1", cwd: "/r" }, make({ action: "block", reason: "fix it" })), {
		decision: "block",
		reason: "fix it",
	});
	assert.equal(sessionId, "codex:s1");
	assert.deepEqual(await stopTyped({ session_id: "s1" }, make({ action: "warn", message: "careful" })), { systemMessage: "careful" });
	assert.equal(await stopTyped({ session_id: "s1" }, make({ action: "allow" })), undefined);
});

function run(args: string[], input: string, env: NodeJS.ProcessEnv = process.env) {
	return spawnSync("node", [ADAPTER, ...args], { input, encoding: "utf8", env, cwd: os.tmpdir() });
}

test("malformed or empty stdin and unknown events exit 0 silently", () => {
	for (const event of ["session-start", "post-tool-use", "stop", "bogus"]) {
		for (const input of ["", "not json", "null", "[1]", '{"tool_name":'] ) {
			const result = run([event], input);
			assert.equal(result.status, 0, `${event} ${input}`);
			assert.equal(result.stdout, "", `${event} ${input}`);
		}
	}
});

test("stop subprocess: failing verify blocks with Codex JSON, passing verify is silent", () => {
	const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-codex-test-")));
	tmpRoots.push(repo);
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	git("config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
	git("add", "-A");
	git("commit", "-q", "-m", "init");
	fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "node_modules/\n");
	fs.mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
	const bin = path.join(repo, "..", `${path.basename(repo)}-bin`);
	fs.mkdirSync(bin);
	tmpRoots.push(bin);
	fs.writeFileSync(path.join(bin, "npm"), "#!/bin/sh\necho verify-failed-marker\nexit 1\n", { mode: 0o755 });
	const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
	const sid = `adapter-test-${process.pid}-${Date.now()}`;
	const payload = JSON.stringify({ session_id: sid, cwd: repo, hook_event_name: "Stop", stop_hook_active: false });
	assert.equal(run(["session-start"], JSON.stringify({ session_id: sid, cwd: repo }), env).stdout, "");
	assert.equal(run(["stop"], payload, env).stdout, "");
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");
	const blocked = run(["stop"], payload, env);
	assert.equal(blocked.status, 0);
	const parsed = JSON.parse(blocked.stdout);
	assert.equal(parsed.decision, "block");
	assert.match(parsed.reason, /verify-failed-marker/);
	fs.writeFileSync(path.join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 3;\n");
	assert.equal(run(["stop"], payload, env).stdout, "");
	fs.rmSync(statePath(`codex:${sid}`), { force: true });
});
