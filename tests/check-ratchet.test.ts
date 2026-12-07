/**
 * scripts/check-ratchet.mjs: per-file debt counters against the merge-base.
 * Each test builds a temp git repo with a `dev` base branch and a feature branch.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";

const SCRIPT = path.resolve(import.meta.dirname, "..", "scripts", "check-ratchet.mjs");
const tmpRoots: string[] = [];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A repo whose `dev` branch holds `files`; HEAD is a feature branch on top of it. */
function makeRepo(files: Record<string, string>, { devBranch = true } = {}): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-ratchet-test-")));
	tmpRoots.push(dir);
	git(dir, "init", "-q", "-b", devBranch ? "dev" : "main");
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	git(dir, "config", "commit.gpgsign", "false");
	write(dir, { "README.md": "base\n", ...files });
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	git(dir, "checkout", "-q", "-b", "feature");
	return dir;
}

function write(dir: string, files: Record<string, string>): void {
	for (const [file, content] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), content);
	}
}

function run(cwd: string, args: string[] = []): { code: number | null; out: string } {
	const env = { ...process.env };
	delete env.LH_RATCHET_BASE;
	const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: "utf8" });
	return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

/** Runs the base → now comparison for one file and returns the script result. */
function compare(file: string, base: string, now: string) {
	const dir = makeRepo({ [file]: base });
	write(dir, { [file]: now });
	return run(dir);
}

type Case = { name: string; file: string; one: string; two: string; label: RegExp };

const CASES: Case[] = [
	{
		name: "eslint-disable naming lh/*",
		file: "src/a.ts",
		one: "// eslint-disable-next-line lh/pill-class\nexport const a = 1;\n",
		two: "// eslint-disable-next-line lh/pill-class\nexport const a = 1;\n/* eslint-disable-line react-hooks/exhaustive-deps -- why */\n",
		label: /src\/a\.ts: eslint-disable .* 1→2/,
	},
	{
		name: "eslint-disable of every rule",
		file: "src/a.ts",
		one: "/* eslint-disable */\nexport const a = 1;\n",
		two: "/* eslint-disable */\nexport const a = 1; // eslint-disable-line\n",
		label: /src\/a\.ts: eslint-disable .* 1→2/,
	},
	{
		name: "@ts-expect-error and @ts-ignore",
		file: "src/a.ts",
		one: "// @ts-expect-error base\nexport const a: number = 'x';\n",
		two: "// @ts-expect-error base\nexport const a: number = 'x';\n/* @ts-ignore */\nexport const b: number = 'y';\n",
		label: /src\/a\.ts: @ts-expect-error\/@ts-ignore 1→2/,
	},
	{
		name: "skipped test call",
		file: "tests/a.test.ts",
		one: "import { it } from 'node:test';\nit.skip('a', () => {});\n",
		two: "import { it } from 'node:test';\nit.skip('a', () => {});\ndescribe.todo('b');\n",
		label: /tests\/a\.test\.ts: skipped\/todo tests 1→2/,
	},
	{
		name: "skip option object",
		file: "src/b.test.ts",
		one: "test('a', { skip: true }, () => {});\n",
		two: "test('a', { skip: true }, () => {});\nit('b', { todo: 'later' }, () => {});\n",
		label: /src\/b\.test\.ts: skipped\/todo tests 1→2/,
	},
	{
		name: "t.skip() inside a test",
		file: "tests/c.ts",
		one: "test('a', (t) => { t.skip('x'); });\n",
		two: "test('a', (t) => { t.skip('x'); t.todo(); });\n",
		label: /tests\/c\.ts: skipped\/todo tests 1→2/,
	},
	{
		name: "any type",
		file: "src/a.ts",
		one: "export const a: any = 1;\n",
		two: "export const a: any = 1;\nexport function f(x: any[]): void {}\n",
		label: /src\/a\.ts: any 1→2/,
	},
];

for (const c of CASES) {
	test(`${c.name}: increase fails`, () => {
		const result = compare(c.file, c.one, c.two);
		assert.equal(result.code, 1, result.out);
		assert.match(result.out, c.label);
		assert.match(result.out, /hint: /);
	});
	test(`${c.name}: equal passes`, () => {
		const result = compare(c.file, c.one, `${c.one}export const extra = 2;\n`);
		assert.equal(result.code, 0, result.out);
	});
	test(`${c.name}: decrease passes`, () => {
		const result = compare(c.file, c.two, c.one);
		assert.equal(result.code, 0, result.out);
	});
}

test("it.only and skip: false are not counted", () => {
	const result = compare("tests/a.test.ts", "export {};\n", "it.only('a', () => {});\ntest('b', { skip: false }, () => {});\n");
	assert.equal(result.code, 0, result.out);
});

test("skip calls outside test files are not counted", () => {
	const result = compare("src/a.ts", "export {};\n", "it.skip('a', () => {});\n");
	assert.equal(result.code, 0, result.out);
});

test("eslint-disable for other rules is not counted", () => {
	const result = compare("src/a.ts", "export {};\n", "// eslint-disable-next-line no-console\nconsole.log(1);\n");
	assert.equal(result.code, 0, result.out);
});

test("directives inside string and template literals are not counted", () => {
	const now = [
		'export const s = "// eslint-disable-next-line lh/pill-class";',
		"export const t = `/* eslint-disable */ // @ts-ignore ${1}`;",
		"export const r = '// @ts-expect-error';",
		"",
	].join("\n");
	const result = compare("src/a.ts", "export {};\n", now);
	assert.equal(result.code, 0, result.out);
});

test("directive-like JSX text is not counted", () => {
	const result = compare("src/a.tsx", "export {};\n", "export const A = () => <p>// eslint-disable</p>;\n");
	assert.equal(result.code, 0, result.out);
});

test("any in comments and strings is not counted", () => {
	const now = "// x: any\n/* y: any */\nexport const s = 'z: any';\nexport const t = `w: any`;\n";
	const result = compare("src/a.ts", "export {};\n", now);
	assert.equal(result.code, 0, result.out);
});

test("a renamed file is compared with its old path", () => {
	const content = "export const a: any = 1;\nexport const b: any = 2;\n// eslint-disable-next-line lh/theme-tokens\nexport const c = 3;\n";
	const dir = makeRepo({ "src/old.ts": content });
	git(dir, "mv", "src/old.ts", "src/new.ts");
	assert.equal(run(dir).code, 0);

	const dir2 = makeRepo({ "src/old.ts": content });
	fs.renameSync(path.join(dir2, "src/old.ts"), path.join(dir2, "src/moved.ts"));
	assert.equal(run(dir2).code, 0, "an unstaged move is detected too");

	fs.appendFileSync(path.join(dir2, "src/moved.ts"), "export const d: any = 4;\n");
	const result = run(dir2);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/moved\.ts \(was src\/old\.ts\): any 2→3/);
});

test("a new untracked file with a marker fails", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" });
	write(dir, { "src/fresh.ts": "export const x: any = 1;\n" });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/fresh\.ts: any 0→1/);
});

test("committed changes on the branch are compared with the merge-base", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" });
	write(dir, { "src/a.ts": "export const x: any = 1;\n" });
	git(dir, "commit", "-qam", "feature");
	assert.equal(run(dir).code, 1);
});

test("ignored and excluded paths are not checked", () => {
	const dir = makeRepo({ ".gitignore": "gen/\n" });
	write(dir, {
		"gen/a.ts": "export const x: any = 1;\n",
		"docs/plugin-api/a.ts": "export const x: any = 1;\n",
		"pkg/node_modules/a.ts": "export const x: any = 1;\n",
		"src/a.md": "x: any\n",
	});
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

const SUPPRESSIONS = (entries: Record<string, Record<string, number>>) =>
	`${JSON.stringify(
		Object.fromEntries(Object.entries(entries).map(([file, rules]) => [file, Object.fromEntries(Object.entries(rules).map(([rule, count]) => [rule, { count }]))])),
		null,
		2,
	)}\n`;

test("suppressions: increase fails, equal and decrease pass", () => {
	const base = SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 2 } });
	assert.equal(compare("eslint-suppressions.json", base, base.replace("\n}", "\n}\n")).code, 0);
	assert.equal(compare("eslint-suppressions.json", base, SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 1 } })).code, 0);
	const result = compare("eslint-suppressions.json", base, SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 3 } }));
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /components\/a\.tsx: eslint-suppressions\[lh\/pill-class\] 2→3/);
});

test("suppressions: a new file or rule key fails", () => {
	const base = SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 2 } });
	const newRule = compare("eslint-suppressions.json", base, SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 2, "lh/theme-tokens": 1 } }));
	assert.equal(newRule.code, 1, newRule.out);
	assert.match(newRule.out, /eslint-suppressions\[lh\/theme-tokens\] 0→1/);
	const newFile = compare("eslint-suppressions.json", base, SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 2 }, "components/b.tsx": { "lh/pill-class": 1 } }));
	assert.equal(newFile.code, 1, newFile.out);
	assert.match(newFile.out, /components\/b\.tsx: eslint-suppressions\[lh\/pill-class\] 0→1/);
});

test("suppressions: a renamed file keeps its suppression key's base", () => {
	const dir = makeRepo({
		"components/a.tsx": "export const A = () => null;\nexport const B = 1;\nexport const C = 2;\n",
		"eslint-suppressions.json": SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 2 } }),
	});
	git(dir, "mv", "components/a.tsx", "components/b.tsx");
	write(dir, { "eslint-suppressions.json": SUPPRESSIONS({ "components/b.tsx": { "lh/pill-class": 2 } }) });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
});

test("suppressions: a base without the file is the baseline being introduced", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" });
	write(dir, { "eslint-suppressions.json": SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 1 } }) });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
	assert.match(result.out, /introduces the baseline/);
});

test("no base: warns and exits 0", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" }, { devBranch: false });
	write(dir, { "src/a.ts": "export const x: any = 1;\n" });
	const result = run(dir);
	assert.equal(result.code, 0, result.out);
	assert.match(result.out, /warning: no base found/);
});

test("--base and LH_RATCHET_BASE pick the base; an unknown ref is a usage error", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" }, { devBranch: false });
	write(dir, { "src/a.ts": "export const x: any = 1;\n" });
	assert.equal(run(dir, ["--base", "main"]).code, 1);
	const env = { ...process.env, LH_RATCHET_BASE: "main" };
	assert.equal(spawnSync(process.execPath, [SCRIPT], { cwd: dir, env }).status, 1);
	assert.equal(run(dir, ["--base", "no-such-ref"]).code, 2);
	assert.equal(spawnSync(process.execPath, [SCRIPT], { cwd: dir, env: { ...process.env, LH_RATCHET_BASE: "no-such-ref" } }).status, 2);
});

const MOVED = "export const a: any = 1;\nexport const b: any = 2;\nexport const pad = 3;\n";

test("moving a file with debt unchanged passes, with git mv and with plain mv", () => {
	const viaGit = makeRepo({ "src/a.ts": MOVED });
	git(viaGit, "mv", "src/a.ts", "src/b.ts");
	assert.equal(run(viaGit).code, 0);

	const viaMv = makeRepo({ "src/a.ts": MOVED });
	fs.renameSync(path.join(viaMv, "src/a.ts"), path.join(viaMv, "src/b.ts"));
	assert.equal(run(viaMv).code, 0);
});

test("a moved file that also gains debt fails, with git mv and with plain mv", () => {
	const viaGit = makeRepo({ "src/a.ts": MOVED });
	git(viaGit, "mv", "src/a.ts", "src/b.ts");
	fs.appendFileSync(path.join(viaGit, "src/b.ts"), "export const c: any = 3;\n");
	const gitResult = run(viaGit);
	assert.equal(gitResult.code, 1, gitResult.out);
	assert.match(gitResult.out, /src\/b\.ts \(was src\/a\.ts\): any 2→3/);

	const viaMv = makeRepo({ "src/a.ts": MOVED });
	fs.renameSync(path.join(viaMv, "src/a.ts"), path.join(viaMv, "src/b.ts"));
	fs.appendFileSync(path.join(viaMv, "src/b.ts"), "export const c: any = 3;\n");
	const mvResult = run(viaMv);
	assert.equal(mvResult.code, 1, mvResult.out);
	assert.match(mvResult.out, /src\/b\.ts \(was src\/a\.ts\): any 2→3/);
});

test("splitting content into a new file with new debt fails", () => {
	const dir = makeRepo({ "src/a.ts": MOVED });
	write(dir, { "src/b.ts": "export const a: any = 1;\nexport const pad = 3;\n" });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/b\.ts: any 0→1/);
});

test("a same-size edit under a matching index stat entry is still seen (racy-git)", () => {
	const dir = makeRepo({});
	git(dir, "config", "core.checkStat", "minimal");
	git(dir, "config", "core.trustctime", "false");
	const file = path.join(dir, "src/a.ts");
	const clean = "export const a: unknown = 1;\n";
	const dirtyCore = "export const a: any = 1;\n";
	const dirty = `${dirtyCore}${"/".repeat(clean.length - dirtyCore.length)}`;
	assert.equal(clean.length, dirty.length);
	const old = new Date(Date.now() - 24 * 3600 * 1000);
	write(dir, { "src/a.ts": clean });
	fs.utimesSync(file, old, old);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "a");
	fs.writeFileSync(file, dirty);
	fs.utimesSync(file, old, old);
	const result = run(dir, ["--base", "HEAD"]);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/a\.ts: any 0→1/);
});

test("nested dist/ output is excluded, but names that only start with dist are checked", () => {
	const dir = makeRepo({ "plugins/sample/dist/index.js": "export const a = 1;\n" });
	write(dir, {
		"plugins/sample/dist/index.js": "// @ts-ignore\nexport const a = 1;\n",
		"plugins/sample/dist/types.d.ts": "export declare const b: any;\n",
	});
	assert.equal(run(dir).code, 0, "files under a dist/ segment are generated output");

	for (const file of ["src/distance.ts", "distribution/a.ts", "src/dist-utils/a.ts"]) {
		const other = makeRepo({});
		write(other, { [file]: "export const x: any = 1;\n" });
		const result = run(other);
		assert.equal(result.code, 1, `${file}: ${result.out}`);
		assert.match(result.out, /any 0→1/);
	}
});

test("untracked files are never hashed into the object store; untracked code still counts", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" });
	write(dir, {
		"big.bin": "x".repeat(256 * 1024),
		"notes.txt": "x: any\n",
		"src/fresh.ts": "export const x: any = 1;\n",
	});
	const blobs = ["big.bin", "notes.txt", "src/fresh.ts"].map((file) => git(dir, "hash-object", "--", file));
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/fresh\.ts: any 0→1/);
	for (const blob of blobs) {
		assert.notEqual(spawnSync("git", ["cat-file", "-e", blob], { cwd: dir }).status, 0, `${blob} must not be written`);
	}
	assert.equal(git(dir, "status", "--porcelain"), "?? big.bin\n?? notes.txt\n?? src/fresh.ts", "the real index is untouched");
});

test("files staged with git add -f despite .gitignore count, in checkouts and linked worktrees", () => {
	const dir = makeRepo({ ".gitignore": "ign.ts\n", "src/a.ts": "export {};\n" });
	const worktree = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-ratchet-wt-"))), "wt");
	tmpRoots.push(path.dirname(worktree));
	git(dir, "worktree", "add", "-q", "-b", "wt", worktree);
	for (const checkout of [dir, worktree]) {
		write(checkout, { "ign.ts": "export const x: any = 1;\n" });
		assert.equal(run(checkout).code, 0, "an ignored, untracked file is not counted");
		git(checkout, "add", "-f", "ign.ts");
		const indexPath = path.resolve(checkout, git(checkout, "rev-parse", "--git-path", "index"));
		const before = fs.readFileSync(indexPath);
		const result = run(checkout);
		assert.equal(result.code, 1, result.out);
		assert.match(result.out, /ign\.ts: any 0→1/);
		assert.ok(fs.readFileSync(indexPath).equals(before), "the real index is byte-identical");
	}
});

test("suppressions: a baseline present on the base is compared, not treated as introduced", () => {
	const dir = makeRepo({
		"src/a.ts": "export {};\n",
		"eslint-suppressions.json": SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 1 } }),
	});
	write(dir, { "eslint-suppressions.json": SUPPRESSIONS({ "components/a.tsx": { "lh/pill-class": 1 }, "src/a.ts": { "lh/theme-tokens": 2 } }) });
	const result = run(dir);
	assert.equal(result.code, 1, result.out);
	assert.match(result.out, /src\/a\.ts: eslint-suppressions\[lh\/theme-tokens\] 0→2/);
	assert.doesNotMatch(result.out, /introduces the baseline/);
});

test("a remote-style LH_RATCHET_BASE that does not exist exits 2", () => {
	const dir = makeRepo({ "src/a.ts": "export {};\n" });
	const result = spawnSync(process.execPath, [SCRIPT], { cwd: dir, env: { ...process.env, LH_RATCHET_BASE: "origin/does-not-exist" }, encoding: "utf8" });
	assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
	assert.match(result.stderr, /base ref does not resolve.*origin\/does-not-exist/);
});
