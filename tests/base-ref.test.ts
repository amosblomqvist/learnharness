import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { resolveBase } from "../scripts/lib/base-ref.mjs";

const tmpRoots: string[] = [];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(branch: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-base-ref-")));
	tmpRoots.push(dir);
	git(dir, "init", "-q", "-b", branch);
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	git(dir, "config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	return dir;
}

const NO_ENV: Record<string, string | undefined> = {};

test("explicit ref resolves to the merge-base, not the ref's own commit", () => {
	const dir = makeRepo("dev");
	const fork = git(dir, "rev-parse", "HEAD");
	git(dir, "checkout", "-q", "-b", "feature");
	fs.writeFileSync(path.join(dir, "f.txt"), "f\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "feature");
	git(dir, "checkout", "-q", "dev");
	fs.writeFileSync(path.join(dir, "d.txt"), "d\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "dev moves on");
	git(dir, "checkout", "-q", "feature");
	const result = resolveBase(dir, { explicit: "dev", env: NO_ENV });
	assert.deepEqual(result, { sha: fork, label: "merge-base HEAD dev" });
});

test("env LH_RATCHET_BASE is used when no explicit ref is given; explicit wins", () => {
	const dir = makeRepo("main");
	const sha = git(dir, "rev-parse", "HEAD");
	assert.deepEqual(resolveBase(dir, { env: { LH_RATCHET_BASE: "main" } }), { sha, label: "merge-base HEAD main" });
	const explicitWins = resolveBase(dir, { explicit: "main", env: { LH_RATCHET_BASE: "nope" } });
	assert.deepEqual(explicitWins, { sha, label: "merge-base HEAD main" });
});

test("an invalid explicit ref or env ref is an error, never a fallback", () => {
	const dir = makeRepo("dev");
	const fromFlag = resolveBase(dir, { explicit: "no-such-ref", env: NO_ENV });
	assert.ok(fromFlag && "error" in fromFlag);
	assert.match(fromFlag.error, /no-such-ref/);
	const fromEnv = resolveBase(dir, { env: { LH_RATCHET_BASE: "nope" } });
	assert.ok(fromEnv && "error" in fromEnv);
});

test("with nothing configured it uses dev, and warns and returns null when there is none", () => {
	const withDev = makeRepo("dev");
	const sha = git(withDev, "rev-parse", "HEAD");
	assert.deepEqual(resolveBase(withDev, { env: NO_ENV }), { sha, label: "merge-base HEAD dev" });

	const noDev = makeRepo("main");
	const warnings: string[] = [];
	assert.equal(resolveBase(noDev, { env: NO_ENV, tool: "t", warn: (m: string) => warnings.push(m) }), null);
	assert.equal(warnings.length, 1);
	assert.match(String(warnings[0]), /^t: warning: no base found/);
});

test("origin/dev takes precedence over dev", () => {
	const dir = makeRepo("dev");
	const sha = git(dir, "rev-parse", "HEAD");
	git(dir, "update-ref", "refs/remotes/origin/dev", sha);
	assert.deepEqual(resolveBase(dir, { env: NO_ENV }), { sha, label: "merge-base HEAD origin/dev" });
});
