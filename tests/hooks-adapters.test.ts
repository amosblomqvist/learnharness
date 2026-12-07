/**
 * Session-key tests shared by the three adapters: agent prefix, and the ppid fallback when the payload has no id.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { statePath } from "../scripts/hooks/core/stop-gate.mjs";

const statePathTyped = statePath as (sessionId: string) => string;
const ADAPTERS = path.resolve("scripts/hooks/adapters");
const tmpRoots: string[] = [];
const stateFiles: string[] = [];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
	for (const file of stateFiles) fs.rmSync(file, { force: true });
});

function makeRepo(): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-adapters-test-")));
	tmpRoots.push(dir);
	const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	run("init", "-q", "-b", "main");
	run("config", "user.email", "t@example.com");
	run("config", "user.name", "t");
	run("config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
	run("add", "-A");
	run("commit", "-q", "-m", "init");
	return dir;
}

function sessionStart(adapter: string, payload: object): void {
	const res = spawnSync(process.execPath, [path.join(ADAPTERS, `${adapter}.mjs`), "session-start"], {
		input: JSON.stringify(payload),
		encoding: "utf8",
		cwd: os.tmpdir(),
	});
	assert.equal(res.status, 0);
}

const CASES = [
	{ adapter: "claude", prefix: "claude", idKey: "session_id" },
	{ adapter: "codex", prefix: "codex", idKey: "session_id" },
	{ adapter: "antigravity", prefix: "agy", idKey: "conversationId" },
];

for (const { adapter, prefix, idKey } of CASES) {
	test(`${adapter} adapter keys the session as ${prefix}:<id>`, () => {
		const repo = makeRepo();
		const id = `adapters-test-${process.pid}-${adapter}`;
		const file = statePathTyped(`${prefix}:${id}`);
		stateFiles.push(file);
		sessionStart(adapter, { [idKey]: id, cwd: repo });
		assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).sessionId, `${prefix}:${id}`);
	});

	test(`${adapter} adapter falls back to ${prefix}:ppid-<ppid> without a session id`, () => {
		const repo = makeRepo();
		const file = statePathTyped(`${prefix}:ppid-${process.pid}`);
		stateFiles.push(file);
		fs.rmSync(file, { force: true });
		sessionStart(adapter, { cwd: repo });
		assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).sessionId, `${prefix}:ppid-${process.pid}`);
	});
}
