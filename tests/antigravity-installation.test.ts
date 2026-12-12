import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { antigravityRuntimeArgs } from "../src/agent/antigravity/acp-client.ts";
import {
	compareSemver,
	createAntigravityInstallerManager,
	installOfficialAntigravityCli,
	officialAntigravityCliPath,
	managedRuntimeRoot,
	parseAntigravityCliVersion,
	probeAntigravityInitialize,
	readAntigravityCliVersionSyncCached,
	removeManagedAntigravityRuntime,
	resolveAntigravityRuntime,
	resolveAntigravityRuntimeSync,
} from "../src/agent/antigravity/installation.ts";
import { buildAntigravityEnvironment } from "../src/agent/antigravity/profile.ts";
import {
	AntigravityUpdateInProgressError,
	isAntigravityMaintenanceInProgress,
} from "../src/agent/antigravity/process-gate.ts";
import { getOfficialAntigravityInstallerUrl } from "../src/agent/antigravity/release.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP = join(__dirname, "fixtures", "antigravity", "fake-acp.mjs");

function makeTempDir(t: TestContext, prefix = "lh-agy-inst-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makeExecutable(filePath: string, content = "#!/bin/sh\nexit 0\n"): string {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, { mode: 0o755 });
	chmodSync(filePath, 0o755);
	return filePath;
}

function writeRuntimeFixture(root: string, opts: { execName?: string; harnessName?: string; version?: string; bytes?: number } = {}) {
	const releaseId = "rel-145";
	const execName = opts.execName ?? "agy_acp_server.par";
	const harnessName = opts.harnessName ?? "localharness_external";
	const versionDir = join(root, "versions", releaseId);
	const execPath = makeExecutable(join(versionDir, execName), "#!/bin/sh\necho exec\n");
	const harnessPath = makeExecutable(join(versionDir, harnessName), "#!/bin/sh\necho harness\n");
	const execBytes = opts.bytes ?? readFileSync(execPath).byteLength;
	const harnessBytes = readFileSync(harnessPath).byteLength;
	writeFileSync(
		join(versionDir, ".install-complete.json"),
		JSON.stringify({
			releaseId,
			version: opts.version ?? "1.4.5",
			executable: { name: execName, bytes: execBytes },
			harness: { name: harnessName, bytes: harnessBytes },
		}),
	);
	writeFileSync(join(root, "active.json"), JSON.stringify({ releaseId }));
	return { execPath, harnessPath, versionDir };
}

test("official bootstrap supports the published desktop platforms and architectures", () => {
	for (const [platform, arch] of [
		["linux", "x64"],
		["linux", "arm64"],
		["darwin", "arm64"],
		["darwin", "x64"],
		["win32", "x64"],
		["win32", "arm64"],
	] as const) {
		const extension = platform === "win32" ? "ps1" : "sh";
		assert.equal(getOfficialAntigravityInstallerUrl(platform, arch), `https://antigravity.google/cli/install.${extension}`);
	}
	assert.equal(getOfficialAntigravityInstallerUrl("freebsd", "x64"), null);
	assert.equal(getOfficialAntigravityInstallerUrl("win32", "ia32"), null);
});

test("CLI version comparison handles the minimum compatible version and prereleases", () => {

	assert.equal(parseAntigravityCliVersion("1.5.0"), "1.5.0");
	assert.equal(parseAntigravityCliVersion("agy 1.5.2 (abcdef)"), "1.5.2");
	assert.equal(parseAntigravityCliVersion("antigravity v1.6.0-beta.1\nextra"), "1.6.0-beta.1");
	assert.equal(parseAntigravityCliVersion("agy 1.5.22-rc.1"), "1.5.22-rc.1");
	assert.equal(parseAntigravityCliVersion("1.5.22+build.7"), "1.5.22");
	assert.equal(parseAntigravityCliVersion("invalid version output"), null);

	assert.equal(compareSemver("1.5.0", "1.5.0"), 0);
	assert.equal(compareSemver("1.5.1", "1.5.0"), 1);
	assert.equal(compareSemver("1.4.9", "1.5.0"), -1);
	assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
	assert.equal(compareSemver("1.5.0-beta.1", "1.5.0"), -1);
	assert.equal(compareSemver("1.6.0-beta.1", "1.5.0"), 1);
	assert.equal(compareSemver("1.5.0-alpha.2", "1.5.0-alpha.10"), -1);
	assert.throws(() => compareSemver("1.5.abc", "1.5.0"), /Invalid semantic version/);
});

test("runtime resolution respects explicit paths, a supported CLI, and legacy managed install in that order", async (t) => {
	const root = makeTempDir(t);
	const dataDir = join(root, "data");
	const homeDir = join(root, "home");
	const binDir = join(root, "path-bin");
	const platform = process.platform;

	const envBin = makeExecutable(join(root, "env-agy_acp_server"));
	const customBin = makeExecutable(join(root, "custom-agy_acp_server"));
	const cliBin = makeExecutable(join(binDir, platform === "win32" ? "agy.exe" : "agy"));
	const managedRoot = managedRuntimeRoot(dataDir, platform, "x64");
	const managed = writeRuntimeFixture(managedRoot, { version: "1.4.5" });
	writeRuntimeFixture(join(homeDir, ".t3", "tools", "antigravity-acp", `${platform}-x64`));

	const baseOpts = {
		platform,
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		readVersion: async () => "1.5.2",
	};

	// 1. LH_ANTIGRAVITY_BIN wins over everything
	const r1 = await resolveAntigravityRuntime({
		...baseOpts,
		binaryPath: customBin,
		env: { LH_ANTIGRAVITY_BIN: envBin, PATH: binDir },
	});
	assert.equal(r1.runtime?.source, "env");
	assert.equal(r1.runtime?.executablePath, envBin);
	assert.equal(r1.managedInstalled, true);

	// 2. Settings binaryPath wins over managed and CLI
	const r2 = await resolveAntigravityRuntime({
		...baseOpts,
		binaryPath: customBin,
		env: { PATH: binDir },
	});
	assert.equal(r2.runtime?.source, "custom");
	assert.equal(r2.runtime?.executablePath, customBin);

	// 3. Compatible CLI takes precedence while the legacy installation remains removable.
	const r3 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: binDir } });
	assert.equal(r3.runtime?.source, "cli");
	assert.equal(r3.runtime?.kind, "cli");
	assert.equal(r3.runtime?.executablePath, cliBin);
	assert.deepEqual(r3.runtime?.args, ["acp"]);
	assert.equal(r3.runtime?.version, "1.5.2");
	assert.equal(r3.managedInstalled, true);

	// 4. An incompatible CLI leaves a working legacy installation selected.
	const r4 = await resolveAntigravityRuntime({
		...baseOpts,
		env: { PATH: binDir },
		readVersion: async () => "1.4.9",
	});
	assert.equal(r4.runtime?.source, "managed");
	assert.equal(r4.runtime?.executablePath, managed.execPath);
	assert.equal(r4.runtime?.harnessPath, managed.harnessPath);
	assert.deepEqual(r4.runtime?.args, platform === "linux" ? ["--uid="] : []);
	assert.equal(r4.managedInstalled, true);

	assert.equal(removeManagedAntigravityRuntime({ dataDir, platform, arch: "x64" }).removed, true);
	assert.equal(existsSync(cliBin), true);

	// An outdated CLI reports its version even when another app has an ACP runtime.
	const r5 = await resolveAntigravityRuntime({
		...baseOpts,
		env: { PATH: binDir },
		readVersion: async () => "1.4.9",
	});
	assert.equal(r5.runtime, null);
	assert.equal(r5.managedInstalled, false);
	assert.equal(r5.updateRequiredVersion, "1.4.9");

	assert.equal(resolveAntigravityRuntimeSync({ ...baseOpts, env: { PATH: "" } }), null);
});

test("invalid LH_ANTIGRAVITY_BIN or custom binaryPath returns an explicit error instead of silently falling back", async (t) => {
	const root = makeTempDir(t);
	const dataDir = join(root, "data");
	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	writeRuntimeFixture(managedRoot);

	const envErr = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir: root,
		env: { LH_ANTIGRAVITY_BIN: join(root, "does-not-exist"), PATH: "" },
	});
	assert.equal(envErr.runtime, null);
	assert.equal(envErr.managedInstalled, true);
	assert.match(envErr.error ?? "", /LH_ANTIGRAVITY_BIN/);

	const customErr = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir: root,
		binaryPath: join(root, "missing-custom-bin"),
		env: { PATH: "" },
	});
	assert.equal(customErr.runtime, null);
	assert.equal(customErr.managedInstalled, true);
	assert.match(customErr.error ?? "", /custom binary path/);
});

test("automatic CLI discovery ignores an antigravity IDE launcher on PATH", async (t) => {
	const root = makeTempDir(t);
	const platform = process.platform === "win32" ? "win32" : "linux";
	const binDir = join(root, "ide-bin");
	makeExecutable(join(binDir, platform === "win32" ? "antigravity.exe" : "antigravity"));
	const versionReads: string[] = [];
	const options = {
		platform,
		arch: "x64",
		dataDir: join(root, "data"),
		homeDir: join(root, "home"),
		cwd: root,
		env: { PATH: binDir },
	} as const;

	const resolved = await resolveAntigravityRuntime({
		...options,
		readVersion: async (binary) => {
			versionReads.push(binary);
			return "1.20.0";
		},
	});

	assert.deepEqual(versionReads, []);
	assert.equal(resolved.runtime, null);
	assert.equal(resolveAntigravityRuntimeSync(options), null);
});

test("Windows finds the user Antigravity CLI outside PATH and prefers the PATH override", async () => {
	const homeDir = "C:\\Users\\Learner";
	const localAppData = "C:\\AppData\\Local";
	const userCli = `${localAppData}\\agy\\bin\\agy.exe`;
	const pathCli = "C:\\Tools\\agy.exe";
	const options = {
		platform: "win32" as const,
		homeDir,
		cwd: homeDir,
		isExecutable: (candidate: string) => candidate === userCli || candidate === pathCli,
		fileExists: () => false,
		readVersion: async () => "agy 1.5.20",
	};
	const installed = await resolveAntigravityRuntime({ ...options, env: { LOCALAPPDATA: localAppData } });
	assert.equal(installed.runtime?.executablePath, userCli);
	assert.equal(installed.runtime?.source, "cli");

	const fromPath = await resolveAntigravityRuntime({
		...options,
		env: { LOCALAPPDATA: localAppData, Path: "C:\\Tools" },
	});
	assert.equal(fromPath.runtime?.executablePath, pathCli);
});

function bootstrapFixture() {
	if (process.platform === "win32") {
		return [
			'$ErrorActionPreference = "Stop"',
			'if ($env:GEMINI_API_KEY) { throw "Unexpected API key" }',
			'$target = Join-Path $env:LOCALAPPDATA "agy\\bin"',
			'New-Item -ItemType Directory -Path $target -Force | Out-Null',
			'Set-Content -LiteralPath (Join-Path $target "agy.exe") -Value "test fixture"',
		].join("\n");
	}
	return [
		"set -eu",
		'test -z "${GEMINI_API_KEY:-}"',
		'mkdir -p "$HOME/.local/bin"',
		'printf "test fixture\\n" > "$HOME/.local/bin/agy"',
		'chmod +x "$HOME/.local/bin/agy"',
	].join("\n") + "\n";
}

test("first installation runs the platform shell, then validates version and ACP", async (t) => {
	const root = makeTempDir(t);
	const homeDir = join(root, "home with spaces");
	const dataDir = join(root, "data");
	const env = { ...process.env, LOCALAPPDATA: join(homeDir, "local app data"), GEMINI_API_KEY: "fixture" };
	const expectedCli = officialAntigravityCliPath(process.platform, homeDir, env);
	assert(expectedCli);
	const legacyRoot = managedRuntimeRoot(dataDir);
	writeRuntimeFixture(legacyRoot);
	const resolveFixture = { dataDir, homeDir, env, isExecutable: (file: string) => file.startsWith(root) && existsSync(file) };
	const phases: string[] = [];

	const result = await installOfficialAntigravityCli({
		homeDir,
		env,
		fetchFn: async (url, opts) => {
			assert.equal(url, getOfficialAntigravityInstallerUrl());
			assert.equal(opts?.redirect, "error");
			return new Response(bootstrapFixture());
		},
		readVersion: async (binary) => {
			assert.equal(binary, expectedCli);
			assert.match(readFileSync(binary, "utf8"), /test fixture/);
			return "agy 1.5.20";
		},
		validateRuntime: async (runtime) => {
			assert.equal(runtime.executablePath, expectedCli);
			assert.deepEqual(runtime.args, ["acp"]);
			const duringInstall = await resolveAntigravityRuntime({ ...resolveFixture, readVersion: async () => "1.5.20" });
			assert.equal(duringInstall.runtime?.source, "managed");
			return probeAntigravityInitialize(
				{ ...runtime, executablePath: process.execPath, args: [FAKE_ACP, "acp"] },
				{ baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.20" } },
			);
		},
		onProgress: (progress) => phases.push(progress.phase),
	});

	assert.equal(result.runtime.executablePath, expectedCli);
	assert.equal(result.version, "1.5.20");
	assert.deepEqual(phases, ["downloading", "validating", "installed"]);
	const resolved = await resolveAntigravityRuntime({ ...resolveFixture, readVersion: async () => "1.5.20" });
	assert.equal(resolved.runtime?.source, "cli");
	assert.equal(resolved.managedInstalled, true);

	const duringUpdate = await resolveAntigravityRuntime({
		...resolveFixture,
		readVersion: async () => { throw new AntigravityUpdateInProgressError(); },
	});
	assert.equal(duringUpdate.runtime?.source, "cli");
	assert.equal(duringUpdate.runtime?.version, "1.5.20");
});

test("failed ACP validation retains managed fallback and retries the existing CLI without downloading again", async (t) => {
	const root = makeTempDir(t);
	const homeDir = join(root, "home");
	const dataDir = join(root, "data");
	const env = { ...process.env, LOCALAPPDATA: join(homeDir, "Local") };
	writeRuntimeFixture(managedRuntimeRoot(dataDir));
	const options = { homeDir, env, readVersion: async () => "1.5.20" };
	const resolveFixture = { dataDir, ...options, isExecutable: (file: string) => file.startsWith(root) && existsSync(file) };

	await assert.rejects(
		installOfficialAntigravityCli({
			...options,
			fetchFn: async () => new Response(bootstrapFixture()),
			validateRuntime: async () => { throw new Error("initialize rejected"); },
		}),
		/initialize rejected/,
	);
	const resolution = await resolveAntigravityRuntime(resolveFixture);
	assert.equal(resolution.runtime?.source, "managed");
	assert.equal(resolution.managedInstalled, true);

	await installOfficialAntigravityCli({
		...options,
		fetchFn: async () => assert.fail("retry should not download or overwrite an existing binary"),
		validateRuntime: async () => ({ version: "1.5.20" }),
	});
	assert.equal((await resolveAntigravityRuntime(resolveFixture)).runtime?.source, "cli");
});

test("official installation rejects unsupported systems and never activates a missing or outdated binary", async (t) => {
	const root = makeTempDir(t);
	const homeDir = join(root, "home");
	const env = { ...process.env, LOCALAPPDATA: join(homeDir, "Local") };
	const options = { homeDir, env, validateRuntime: async () => assert.fail("must reject before ACP validation") };
	await assert.rejects(
		installOfficialAntigravityCli({ ...options, platform: "freebsd" }),
		/does not support freebsd/,
	);
	await assert.rejects(
		installOfficialAntigravityCli({ ...options, fetchFn: async () => new Response("exit 0\n") }),
		/did not produce an executable/,
	);
	await assert.rejects(
		installOfficialAntigravityCli({
			...options,
			fetchFn: async () => new Response(bootstrapFixture()),
			readVersion: async () => "1.4.9",
		}),
		/Update the existing Antigravity CLI to version 1.5.0 or newer/,
	);
});

test("buildAntigravityEnvironment strips ambient Google/Gemini keys and sets isolated GEMINI_HOME & harness env", () => {
	const env = buildAntigravityEnvironment({
		baseEnv: {
			PATH: "/usr/bin",
			GEMINI_API_KEY: "secret-gemini",
			GOOGLE_API_KEY: "secret-google",
			GOOGLE_APPLICATION_CREDENTIALS: "/tmp/creds.json",
			GOOGLE_CLOUD_PROJECT: "my-proj",
			GOOGLE_GENAI_USE_VERTEXAI: "true",
		},
		geminiHome: "/tmp/lh-gemini-home",
		tempDir: "/tmp/lh-tmp",
		harnessPath: "/opt/harness/localharness_external",
	});
	assert.equal(env.GEMINI_API_KEY, undefined);
	assert.equal(env.GOOGLE_API_KEY, undefined);
	assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
	assert.equal(env.GOOGLE_CLOUD_PROJECT, undefined);
	assert.equal(env.GOOGLE_GENAI_USE_VERTEXAI, undefined);
	assert.equal(env.GEMINI_HOME, "/tmp/lh-gemini-home");
	assert.equal(env.TMPDIR, "/tmp/lh-tmp");
	assert.equal(env.AGY_ACP_FORCE_FILE_STORAGE, "1");
	assert.equal(env.ANTIGRAVITY_HARNESS_PATH, "/opt/harness/localharness_external");
});

test("probeAntigravityInitialize validates fake ACP server and rejects wrong agent, errors, immediate exit, and timeout", async () => {
	const baseRuntime = {
		source: "custom" as const,
		kind: "acp-server" as const,
		executablePath: process.execPath,
		args: [FAKE_ACP],
		version: null,
	};

	// Happy path + scrubbed env verification
	const ok = await probeAntigravityInitialize(baseRuntime, {
		baseEnv: {
			PATH: process.env.PATH,
			FAKE_ACP_MODE: "require-scrubbed-env",
			FAKE_ACP_VERSION: "1.4.5",
			GEMINI_API_KEY: "should-be-stripped",
			GOOGLE_API_KEY: "should-be-stripped",
			GOOGLE_CLOUD_PROJECT: "should-be-stripped",
		},
	});
	assert.equal(ok.version, "1.4.5");

	await assert.rejects(
		probeAntigravityInitialize(baseRuntime, { baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "wrong-agent" } }),
		/Unexpected ACP agentInfo\.name/,
	);
	await assert.rejects(
		probeAntigravityInitialize(baseRuntime, { baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "error" } }),
		/synthetic initialize error/,
	);
	await assert.rejects(
		probeAntigravityInitialize(baseRuntime, { baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "immediate-exit" } }),
		/process exited/,
	);
	await assert.rejects(
		probeAntigravityInitialize(baseRuntime, {
			timeoutMs: 80,
			baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "hang" },
		}),
		/timed out/,
	);
});

test("resolveAntigravityRuntime and Sync probe version for custom/env agy CLI paths and tolerate missing version", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = makeTempDir(t);
	const dataDir = join(root, "data");
	const envCli = makeExecutable(
		join(root, "env-bin", "agy"),
		"#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"agy 1.5.4\"; exit 0; fi\nexit 0\n",
	);
	const customCli = makeExecutable(
		join(root, "custom-bin", "antigravity"),
		"#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"antigravity 1.6.0\"; exit 0; fi\nexit 0\n",
	);
	const silentCli = makeExecutable(join(root, "silent-bin", "agy"), "#!/bin/sh\nexit 1\n");

	const envResolved = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir: root,
		env: { LH_ANTIGRAVITY_BIN: envCli, PATH: "" },
	});
	assert.equal(envResolved.runtime?.source, "env");
	assert.equal(envResolved.runtime?.kind, "cli");
	assert.equal(envResolved.runtime?.version, "1.5.4");
	assert.equal(
		resolveAntigravityRuntimeSync({
			platform: "linux",
			arch: "x64",
			dataDir,
			homeDir: root,
			env: { LH_ANTIGRAVITY_BIN: envCli, PATH: "" },
		})?.version,
		"1.5.4",
	);

	const customResolved = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir: root,
		binaryPath: customCli,
		env: { PATH: "" },
	});
	assert.equal(customResolved.runtime?.source, "custom");
	assert.equal(customResolved.runtime?.kind, "cli");
	assert.equal(customResolved.runtime?.version, "1.6.0");
	assert.equal(
		resolveAntigravityRuntimeSync({
			platform: "linux",
			arch: "x64",
			dataDir,
			homeDir: root,
			binaryPath: customCli,
			env: { PATH: "" },
		})?.version,
		"1.6.0",
	);

	const silentResolved = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir: root,
		binaryPath: silentCli,
		env: { PATH: "" },
	});
	assert.equal(silentResolved.runtime?.kind, "cli");
	assert.equal(silentResolved.runtime?.version, null);
});

test("antigravityRuntimeArgs enables CLI session workers, telemetry opt-out, and profile flags without duplicates", () => {
	assert.deepEqual(
		antigravityRuntimeArgs({ kind: "acp-server", args: ["--uid="] }, "/tmp/profile"),
		["--uid="],
	);
	assert.deepEqual(
		antigravityRuntimeArgs({ kind: "cli", args: ["acp"] }, "/tmp/profile"),
		["acp", "--process-per-session", "--disable-telemetry", "--gemini-dir", "/tmp/profile", "--app-data-dir", "antigravity-acp"],
	);
	assert.deepEqual(
		antigravityRuntimeArgs({ kind: "cli", args: ["acp"] }, "/tmp/profile", { disableTelemetry: false }),
		["acp", "--process-per-session", "--gemini-dir", "/tmp/profile", "--app-data-dir", "antigravity-acp"],
	);
	assert.deepEqual(
		antigravityRuntimeArgs({ kind: "cli", args: ["acp"] }),
		["acp", "--process-per-session", "--disable-telemetry"],
	);
	assert.deepEqual(
		antigravityRuntimeArgs(
			{ kind: "cli", args: ["acp", "--process-per-session", "--disable-telemetry", "--gemini-dir=/already", "--app-data-dir", "custom"] },
			"/tmp/profile",
		),
		["acp", "--process-per-session", "--disable-telemetry", "--gemini-dir=/already", "--app-data-dir", "custom"],
	);
	assert.deepEqual(
		antigravityRuntimeArgs(
			{ kind: "cli", args: ["acp", "--disable_telemetry"] },
		),
		["acp", "--disable_telemetry", "--process-per-session"],
	);
});

test("probeAntigravityInitialize supports agy 1.5.x agentInfo.name and CLI isolation flags", async () => {
	const ok = await probeAntigravityInitialize(
		{
			source: "cli",
			kind: "cli",
			executablePath: process.execPath,
			args: [FAKE_ACP, "acp"],
			version: "1.5.10",
		},
		{
			baseEnv: {
				PATH: process.env.PATH,
				FAKE_ACP_MODE: "cli-1510",
				FAKE_ACP_VERSION: "1.5.10",
			},
		},
	);
	assert.equal(ok.version, "1.5.10");
});

test("installOfficialAntigravityCli cleans up partial/corrupt binaries on failure and replaces pre-existing corrupt regular files (not symlinks) while holding the install lease", async (t) => {
	const root = makeTempDir(t);
	const homeDir = join(root, "home");
	const env = { ...process.env, LOCALAPPDATA: join(homeDir, "Local"), gemini_api_key: "mixed-case-secret" };
	const target = officialAntigravityCliPath(process.platform, homeDir, env)!;
	let downloads = 0;

	// 1) Installer creates 0-byte file and fails -> artifact is deleted so retry downloads again cleanly.
	const failScript = process.platform === "win32"
		? `$p = Join-Path $env:LOCALAPPDATA "agy\\bin\\agy.exe"\nNew-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null\n[System.IO.File]::WriteAllBytes($p, [byte[]]@())\nif ($env:GEMINI_API_KEY -or (Get-ChildItem Env: | Where-Object { $_.Name -ieq 'GEMINI_API_KEY' })) { Write-Error 'leaked key'; exit 2 }\nexit 1`
		: `p="$HOME/.local/bin/agy"\nmkdir -p "$(dirname "$p")"\ntouch "$p"\nexit 1`;

	await assert.rejects(
		installOfficialAntigravityCli({
			homeDir,
			env,
			fetchFn: async () => {
				downloads++;
				return new Response(failScript);
			},
		}),
	);
	assert.equal(existsSync(target), false, "failed partial install artifact must be removed");

	// 2) Pre-existing 0-byte corrupt regular file is replaced cleanly and lease stays active during validateRuntime.
	mkdirSync(join(target, ".."), { recursive: true });
	writeFileSync(target, "");
	let leaseActiveDuringValidation = false;
	const okScript = process.platform === "win32"
		? `$p = Join-Path $env:LOCALAPPDATA "agy\\bin\\agy.exe"\nNew-Item -ItemType Directory -Force -Path (Split-Path $p) | Out-Null\n[System.IO.File]::WriteAllBytes($p, [System.Text.Encoding]::ASCII.GetBytes('MZ'))`
		: `p="$HOME/.local/bin/agy"\nmkdir -p "$(dirname "$p")"\nprintf '#!/bin/sh\necho "agy 1.5.20"\n' > "$p"\nchmod 755 "$p"`;

	const installed = await installOfficialAntigravityCli({
		homeDir,
		env,
		fetchFn: async () => {
			downloads++;
			return new Response(okScript);
		},
		readVersion: async () => "1.5.20",
		validateRuntime: async () => {
			leaseActiveDuringValidation = isAntigravityMaintenanceInProgress(target);
			return { version: "1.5.20" };
		},
	});
	assert.equal(downloads, 2);
	assert.equal(installed.version, "1.5.20");
	assert.equal(leaseActiveDuringValidation, true, "install lease must stay held across version & initialize checks");

	// 3) Symlinks at the install path must never be treated as a disposable partial regular file.
	if (process.platform === "win32") {
		const linkDir = makeTempDir(t);
		const linkHome = join(linkDir, "home");
		const linkTarget = officialAntigravityCliPath(process.platform, linkHome, { LOCALAPPDATA: join(linkHome, "Local") })!;
		mkdirSync(dirname(linkTarget), { recursive: true });
		const realDest = join(linkDir, "real-empty.exe");
		writeFileSync(realDest, "");
		try {
			symlinkSync(realDest, linkTarget, "file");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EPERM") return;
			throw error;
		}
		await assert.rejects(
			installOfficialAntigravityCli({
				homeDir: linkHome,
				env: { ...process.env, LOCALAPPDATA: join(linkHome, "Local") },
				fetchFn: async () => assert.fail("symlink target must not be deleted/overwritten"),
			}),
		);
		assert.equal(existsSync(realDest), true);
	}
});

test("Settings and discovery share scrubbed version probes until the executable changes", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = makeTempDir(t);
	const original = process.env;
	t.after(() => { process.env = original; });
	process.env = {
		HOME: root, PATH: root, NODE_ENV: "test", LH_DATA_DIR: root,
		GEMINI_API_KEY: "fixture", GOOGLE_API_KEY: "fixture", GOOGLE_APPLICATION_CREDENTIALS: "fixture",
		GOOGLE_GENAI_USE_VERTEXAI: "fixture", GCLOUD_PROJECT: "fixture", LH_DESKTOP_API_SECRET: "fixture",
	};
	const runs = join(root, "runs.log");
	const script = (version: string) => [
		"#!/bin/sh",
		'test "$1" = "--version" || exit 1',
		'if [ -n "$GEMINI_API_KEY$GOOGLE_API_KEY$GOOGLE_APPLICATION_CREDENTIALS$GOOGLE_GENAI_USE_VERTEXAI$GCLOUD_PROJECT$LH_DESKTOP_API_SECRET" ]; then',
		`  echo inherited >> "${runs}"`,
		"fi",
		`echo "$AGY_CLI_DISABLE_AUTO_UPDATE" >> "${runs}"`,
		`echo "agy ${version}"`,
	].join("\n");
	const binaryPath = makeExecutable(join(root, "agy"), script("1.5.20"));
	const installer = createAntigravityInstallerManager();
	const status = () => installer.getStatus({ enabled: true, binaryPath });

	assert.equal(resolveAntigravityRuntimeSync({ binaryPath })?.version, "1.5.20");
	assert.equal((await status()).version, "1.5.20");
	assert.equal((await status()).version, "1.5.20");
	assert.equal((await resolveAntigravityRuntime()).runtime?.version, "1.5.20");
	assert.equal(readFileSync(runs, "utf8"), "true\n", "sync probe scrubs credentials and warms Settings and PATH");

	renameSync(makeExecutable(join(root, "replacement"), script("1.5.21")), binaryPath);
	const statuses = await Promise.all([status(), status(), status()]);
	assert.deepEqual(statuses.map((s) => s.version), ["1.5.21", "1.5.21", "1.5.21"]);
	assert.equal(readAntigravityCliVersionSyncCached(binaryPath), "1.5.21");
	assert.equal(readFileSync(runs, "utf8"), "true\ntrue\n", "one scrubbed async probe for the replacement");
});

test("a replacement during --version never inherits the previous binary's cached result", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = makeTempDir(t);
	const next = makeExecutable(join(root, "next"), "#!/bin/sh\necho 'agy 1.5.21'\n");
	const binaryPath = makeExecutable(join(root, "agy"), `#!/bin/sh\nmv "${next}" "$0" || exit 1\necho 'agy 1.5.20'\n`);
	await resolveAntigravityRuntime({ env: {}, binaryPath });
	assert.equal(readAntigravityCliVersionSyncCached(binaryPath), "1.5.21");
});

test("readAntigravityCliVersionSyncCached caches unparseable output until the binary changes", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = makeTempDir(t);
	const runs = join(root, "runs.log");
	const binary = makeExecutable(join(root, "agy"), `#!/bin/sh\necho run >> "${runs}"\necho "not a version"\n`);
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });

	assert.equal(readAntigravityCliVersionSyncCached(binary), null);
	t.mock.timers.tick(10 * 60_000);
	assert.equal((await resolveAntigravityRuntime({ env: {}, binaryPath: binary })).runtime?.version, null);
	assert.equal(readAntigravityCliVersionSyncCached(binary), null);
	assert.equal(readFileSync(runs, "utf8").trim().split("\n").length, 1);
});

test("readAntigravityCliVersionSyncCached retries a failed version run after 60 seconds", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = makeTempDir(t);
	const runs = join(root, "runs.log");
	const binary = makeExecutable(join(root, "agy"), `#!/bin/sh\necho run >> "${runs}"\nexit 1\n`);
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });

	assert.equal(readAntigravityCliVersionSyncCached(binary), null);
	t.mock.timers.tick(59_000);
	assert.equal((await resolveAntigravityRuntime({ env: {}, binaryPath: binary })).runtime?.version, null);
	assert.equal(readAntigravityCliVersionSyncCached(binary), null);
	assert.equal(readFileSync(runs, "utf8").trim().split("\n").length, 1);
	t.mock.timers.tick(2_000);
	assert.equal((await resolveAntigravityRuntime({ env: {}, binaryPath: binary })).runtime?.version, null);
	assert.equal(readAntigravityCliVersionSyncCached(binary), null);
	assert.equal(readFileSync(runs, "utf8").trim().split("\n").length, 2);
});

test("installOfficialAntigravityCli rejects HTML pages, oversized (>1 MiB) responses, and redacts Bearer tokens in failures", async (t) => {
	const root = makeTempDir(t);
	const homeDir = join(root, "home");
	const env = { ...process.env, LOCALAPPDATA: join(homeDir, "Local") };
	await assert.rejects(
		installOfficialAntigravityCli({
			homeDir,
			env,
			fetchFn: async () => new Response("<html>error</html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
		}),
		/HTML page/,
	);
	await assert.rejects(
		installOfficialAntigravityCli({
			homeDir,
			env,
			fetchFn: async () => new Response("x".repeat(1024 * 1024 + 16), { headers: { "content-type": "text/plain" } }),
		}),
		/1 MiB/,
	);
	const leakScript = process.platform === "win32"
		? '[Console]::Error.WriteLine("Authorization: Bearer secret-tok-123"); exit 1'
		: 'echo "Authorization: Bearer secret-tok-123" >&2; exit 1';
	await assert.rejects(
		installOfficialAntigravityCli({
			homeDir,
			env,
			fetchFn: async () => new Response(leakScript),
		}),
		(err: unknown) => {
			assert(err instanceof Error);
			assert.equal(err.message.includes("secret-tok-123"), false, "Bearer token must be redacted");
			assert.match(err.message, /\[redacted\]/);
			return true;
		},
	);
});
