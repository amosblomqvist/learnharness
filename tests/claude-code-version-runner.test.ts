/** Real execFile boundary, authored fixture executables only. Never the installed CLI. */
import assert from "node:assert/strict";
import { type spawn } from "node:child_process";
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { configureClaudeBinaryPath, resolveClaudeBinaries, resolveClaudeBinary } from "../src/agent/claude-code/binary.ts";
import { inspectClaudeInstallation, readClaudeVersion } from "../src/agent/claude-code/installation.ts";
import { createClaudeLauncher } from "../src/agent/claude-code/launch.ts";

const unsupportedShebang = process.platform === "win32" || /\s/.test(process.execPath);
function fixture(t: TestContext, mode: "normal" | "oversize" | "hang" | "env-check", name = "claude", version = "2.1.310") {
	const dir = mkdtempSync(join(tmpdir(), "lh-version-runner-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bin = join(dir, "bin"); mkdirSync(bin);
	const binary = join(bin, name);
	const body = mode === "hang" ? `
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[1] + ".pid", String(process.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
` : mode === "oversize" ? 'process.stdout.write("x".repeat(100000));' : `
if (JSON.stringify(process.argv.slice(2)) !== '["--version"]') process.exit(2);
${mode === "env-check" ? `
if (process.env.LH_DESKTOP_API_SECRET !== undefined || process.env.LH_DESKTOP_SERVER !== undefined) process.exit(3);
if (process.env.ANTHROPIC_AUTH_TOKEN !== "synthetic-version-token") process.exit(4);
` : ""}
process.stdout.write("${version} (Claude Code)\\n");
`;
	writeFileSync(binary, `#!${process.execPath}\n${body}`, { mode: 0o755 });
	return { dir, binary };
}

test("production version runner directly executes a spaced/metacharacter filename with only --version", { skip: unsupportedShebang }, async (t) => {
	const { binary } = fixture(t, "normal", "claude ; fixture");
	assert.equal(await readClaudeVersion(binary), "2.1.310 (Claude Code)\n");
});

test("production version probe excludes desktop authority but retains native CLI auth", { skip: unsupportedShebang }, async (t) => {
	const names = ["LH_DESKTOP_API_SECRET", "LH_DESKTOP_SERVER", "ANTHROPIC_AUTH_TOKEN"] as const;
	const saved = names.map((name) => [name, process.env[name]] as const);
	t.after(() => {
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name]; else process.env[name] = value;
		}
	});
	process.env.LH_DESKTOP_API_SECRET = "v".repeat(64);
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.ANTHROPIC_AUTH_TOKEN = "synthetic-version-token";
	const { binary } = fixture(t, "env-check");
	assert.equal(await readClaudeVersion(binary), "2.1.310 (Claude Code)\n");
	assert.equal(process.env.LH_DESKTOP_API_SECRET, "v".repeat(64));
	assert.equal(process.env.LH_DESKTOP_SERVER, "1", "the probe cannot change the parent mode");
});

test("production version runner bounds stdout", { skip: unsupportedShebang }, async (t) => {
	const { binary } = fixture(t, "oversize");
	await assert.rejects(readClaudeVersion(binary), (error: NodeJS.ErrnoException) => error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
});

test("production version runner times out and SIGKILLs an uncooperative fixture", { skip: unsupportedShebang, timeout: 10000 }, async (t) => {
	const { binary } = fixture(t, "hang");
	const start = Date.now();
	await assert.rejects(readClaudeVersion(binary), (error: Error & { signal?: string }) => error.signal === "SIGKILL");
	assert(Date.now() - start < 8500, "bounded five-second timeout");
	const pid = Number(readFileSync(`${binary}.pid`, "utf8"));
	assert.throws(() => process.kill(pid, 0), /ESRCH/, "fixture no longer exists");
});

test("relative PATH is resolved at server cwd and stays the same for probe and model launch", { skip: unsupportedShebang }, async (t) => {
	const { dir, binary } = fixture(t, "normal");
	const found = resolveClaudeBinary({ env: { PATH: "./bin" }, homeDir: dir, platform: process.platform, cwd: dir,
		isExecutable: (path) => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } },
	});
	assert.equal(found, binary);
	assert.equal(await readClaudeVersion(found!), "2.1.310 (Claude Code)\n", "probe changes cwd to tmpdir but executes the discovered file");
	let spawned = false;
	const launch = createClaudeLauncher({ findBinary: () => found,
		spawnProcess: ((path: string) => { assert.equal(path, binary); spawned = true; return null; }) as unknown as typeof spawn,
	});
	await launch(["-p"], { cwd: tmpdir(), env: { NODE_ENV: "test" } });
	assert(spawned, "same verified absolute identity passed to the model launcher");
});

test("real version probes find the qualifying executable behind an older PATH hit", { skip: unsupportedShebang }, async (t) => {
	const older = fixture(t, "normal", "claude", "2.1.74");
	const newer = fixture(t, "normal", "claude", "2.1.318");
	const findBinary = () => resolveClaudeBinaries({
		env: { PATH: [join(older.dir, "bin"), join(newer.dir, "bin")].join(delimiter) },
		homeDir: older.dir, platform: process.platform,
		isExecutable: (path) => {
			if (path !== older.binary && path !== newer.binary) return false;
			try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
		},
	});
	assert.deepEqual(findBinary(), [older.binary, newer.binary]);
	assert.deepEqual(await inspectClaudeInstallation(findBinary), {
		state: "meets-minimum", version: "2.1.318", minimumVersion: "2.1.259",
	});
	const spawned: string[] = [];
	const launch = createClaudeLauncher({ findBinary,
		spawnProcess: ((path: string) => { spawned.push(path); return null; }) as unknown as typeof spawn,
	});
	await launch(["-p"], { cwd: tmpdir(), env: { NODE_ENV: "test" } });
	assert.deepEqual(spawned, [newer.binary]);
});

test("a configured path is the only installation probed and launched, with no fallback to PATH", { skip: unsupportedShebang }, async (t) => {
	const configured = fixture(t, "normal", "claude-standalone", "2.1.318");
	const onPath = fixture(t, "normal", "claude", "2.1.320");
	const path = process.env.PATH;
	process.env.PATH = join(onPath.dir, "bin");
	let configuredPath: string | undefined = configured.binary;
	configureClaudeBinaryPath(() => configuredPath);
	t.after(() => {
		configureClaudeBinaryPath(() => undefined);
		if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
	});
	assert.deepEqual(await inspectClaudeInstallation(), { state: "meets-minimum", version: "2.1.318", minimumVersion: "2.1.259" });
	const spawned: string[] = [];
	const launch = createClaudeLauncher({ spawnProcess: ((binary: string) => { spawned.push(binary); return null; }) as unknown as typeof spawn });
	await launch(["-p"], { cwd: tmpdir(), env: { NODE_ENV: "test" } });
	assert.deepEqual(spawned, [configured.binary]);

	configuredPath = fixture(t, "normal", "claude", "2.1.74").binary;
	assert.deepEqual(await inspectClaudeInstallation(), { state: "update-required", version: "2.1.74", minimumVersion: "2.1.259" });
	chmodSync(configured.binary, 0o644);
	configuredPath = configured.binary;
	assert.deepEqual(await inspectClaudeInstallation(), { state: "not-found", version: null, minimumVersion: "2.1.259" });
	for (const missing of [join(configured.dir, "bin"), join(configured.dir, "missing")]) {
		configuredPath = missing;
		assert.deepEqual(await inspectClaudeInstallation(), { state: "not-found", version: null, minimumVersion: "2.1.259" });
	}
	configuredPath = undefined;
	assert.deepEqual(await inspectClaudeInstallation(), { state: "meets-minimum", version: "2.1.320", minimumVersion: "2.1.259" });
});
