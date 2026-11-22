import assert from "node:assert/strict";
import type { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
	antigravityLoginArgs,
	antigravityRuntimeArgs,
	antigravitySpawnOptions,
	buildVersionProbeEnv,
	compareSemver,
	extractSingleFileTarGzSafely,
	installManagedAntigravityRuntime,
	managedRuntimeRoot,
	parseAntigravityCliVersion,
	probeAntigravityInitialize,
	readAntigravityCliVersion,
	removeManagedAntigravityRuntime,
	resolveAntigravityRuntime,
	resolveAntigravityRuntimeSync,
	t3ExternalRuntimeRoot,
} from "../src/agent/antigravity/installation.ts";
import { ANTIGRAVITY_DEFAULT_SSH_CONNECTION } from "../src/agent/antigravity/constants.ts";
import type { AntigravityReleaseManifest } from "../src/agent/antigravity/release.ts";
import { antigravityInstallPhaseLabel } from "../components/settings/antigravity-status.tsx";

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

/** Builds a POSIX ustar tar buffer (optionally gzipped) for hermetic offline extraction tests. */
function buildTarHeader(entry: { name: string; size: number; typeflag?: string; linkname?: string }): Buffer {
	const header = Buffer.alloc(512, 0);
	Buffer.from(entry.name, "utf8").copy(header, 0, 0, 100);
	Buffer.from("0000755\0", "ascii").copy(header, 100);
	Buffer.from("0000000\0", "ascii").copy(header, 108);
	Buffer.from("0000000\0", "ascii").copy(header, 116);
	Buffer.from(`${entry.size.toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 124);
	Buffer.from("00000000000\0", "ascii").copy(header, 136);
	header.fill(0x20, 148, 156); // spaces during checksum computation
	header[156] = (entry.typeflag ?? "0").charCodeAt(0);
	if (entry.linkname) {
		Buffer.from(entry.linkname, "utf8").copy(header, 157, 0, 100);
	}
	Buffer.from("ustar\0", "ascii").copy(header, 257);
	Buffer.from("00", "ascii").copy(header, 263);

	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i]!;
	Buffer.from(`${sum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(header, 148);
	return header;
}

function buildPaxRecord(key: string, value: string): Buffer {
	const body = Buffer.from(` ${key}=${value}\n`, "utf8");
	let len = body.byteLength + 1;
	while (Buffer.byteLength(String(len), "ascii") + body.byteLength !== len) {
		len = Buffer.byteLength(String(len), "ascii") + body.byteLength;
	}
	return Buffer.concat([Buffer.from(String(len), "ascii"), body]);
}

function buildTarGzBuffer(
	entries: Array<{ name: string; content?: Buffer | string; typeflag?: string; linkname?: string }>,
	trailingZeroBytes = 1024,
): Buffer {
	const chunks: Buffer[] = [];
	for (const entry of entries) {
		const data =
			entry.content === undefined
				? Buffer.alloc(0)
				: typeof entry.content === "string"
					? Buffer.from(entry.content, "utf8")
					: entry.content;
		chunks.push(buildTarHeader({ name: entry.name, size: data.byteLength, typeflag: entry.typeflag, linkname: entry.linkname }));
		if (data.byteLength > 0) {
			chunks.push(data);
			const rem = data.byteLength % 512;
			if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
		}
	}
	chunks.push(Buffer.alloc(trailingZeroBytes, 0));
	return gzipSync(Buffer.concat(chunks));
}

function sha512Hex(buf: Buffer): string {
	return createHash("sha512").update(buf).digest("hex");
}

function writeCliMarkerFixture(
	root: string,
	opts: {
		releaseId?: string;
		execName?: string;
		version?: string;
		harness?: { name: string; bytes: number } | null;
		includeHarnessField?: boolean;
	} = {},
) {
	const releaseId = opts.releaseId ?? "a".repeat(64);
	const execName = opts.execName ?? "antigravity";
	const versionDir = join(root, "versions", releaseId);
	const execPath = makeExecutable(join(versionDir, execName), "#!/bin/sh\necho exec\n");
	const execBytes = readFileSync(execPath).byteLength;
	const marker: Record<string, unknown> = {
		releaseId,
		version: opts.version ?? "1.5.13",
		executable: { name: execName, bytes: execBytes },
	};
	if (opts.includeHarnessField) {
		marker.harness = opts.harness ?? null;
	}
	writeFileSync(join(versionDir, ".install-complete.json"), JSON.stringify(marker));
	writeFileSync(join(root, "active.json"), JSON.stringify({ releaseId }));
	return { execPath, versionDir };
}

function makeFakeTarGzManifest(tarGzBuf: Buffer, version = "1.5.14"): AntigravityReleaseManifest {
	const sha512 = sha512Hex(tarGzBuf);
	return {
		platformArch: "linux-x64",
		target: "linux_amd64",
		version,
		releaseId: sha512.slice(0, 64),
		url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-12345/linux-x64/cli_linux_x64.tar.gz`,
		sha512,
		format: "tar.gz",
		executableName: "antigravity",
	};
}

test("Review Focus #1: extractSingleFileTarGzSafely extracts valid single file (including multi-byte UTF-8 PAX header), preserves EEXIST files, and rejects symlinks, hardlinks, dirs, traversal, extra/duplicate files, malformed/dangling PAX, truncated/empty tar, and streaming gzip bombs", async (t) => {
	const root = makeTempDir(t);

	// 1. Valid single file with PAX 'x' extended header including multi-byte UTF-8 record
	const payload = "#!/bin/sh\necho hi\n";
	const paxPayload = Buffer.concat([
		buildPaxRecord("comment", "héllo-日本語-🚀"),
		buildPaxRecord("path", "antigravity"),
		buildPaxRecord("size", String(Buffer.byteLength(payload))),
	]);
	const okArchive = join(root, "ok.tar.gz");
	writeFileSync(
		okArchive,
		buildTarGzBuffer([
			{ name: "PaxHeader/antigravity", typeflag: "x", content: paxPayload },
			{ name: "ignored-by-pax", typeflag: "0", content: payload },
		]),
	);
	const okDest = join(root, "out-ok", "antigravity");
	const extracted = await extractSingleFileTarGzSafely(okArchive, "antigravity", okDest, 1024);
	assert.equal(extracted.bytes, Buffer.byteLength(payload));
	assert.equal(readFileSync(okDest, "utf8"), payload);

	// 2. Pre-existing destination file (EEXIST) must be preserved and never unlinked on error
	const existingDest = join(root, "out-eexist", "antigravity");
	mkdirSync(dirname(existingDest), { recursive: true });
	writeFileSync(existingDest, "pre-existing-content", "utf8");
	await assert.rejects(
		extractSingleFileTarGzSafely(okArchive, "antigravity", existingDest, 1024),
		/EEXIST/i,
	);
	assert.equal(existsSync(existingDest), true, "EEXIST failure must not unlink pre-existing destination");
	assert.equal(readFileSync(existingDest, "utf8"), "pre-existing-content");

	// 3. Adversarial archives must all reject and leave dest absent
	const truncatedHeaderAndPayload = gzipSync(
		Buffer.concat([buildTarHeader({ name: "antigravity", size: 200 }), Buffer.from("short-body", "utf8")]),
	);
	// Streaming decompression gzip bomb: passes header entrySize <= maxBytes (16 <= 1024),
	// then decompresses > 1 MiB of trailing zero blocks to trigger totalDecompressed > maxDecompressedTotal.
	const streamingGzipBomb = buildTarGzBuffer(
		[{ name: "antigravity", content: "#!/bin/sh\necho ok" }],
		1024 * 1024 + 64 * 1024,
	);
	const evilCases: Array<{ label: string; buf: Buffer; match: RegExp; maxBytes?: number }> = [
		{
			label: "symlink",
			buf: buildTarGzBuffer([{ name: "antigravity", typeflag: "2", linkname: "/etc/passwd" }]),
			match: /non-regular|symlink/i,
		},
		{
			label: "hardlink",
			buf: buildTarGzBuffer([{ name: "antigravity", typeflag: "1", linkname: "/etc/passwd" }]),
			match: /non-regular|hardlink/i,
		},
		{
			label: "directory",
			buf: buildTarGzBuffer([{ name: "antigravity", typeflag: "5" }]),
			match: /non-regular|directory/i,
		},
		{
			label: "traversal",
			buf: buildTarGzBuffer([{ name: "../antigravity", content: "pwned" }]),
			match: /unsafe|unexpected/i,
		},
		{
			label: "wrong filename",
			buf: buildTarGzBuffer([{ name: "evil", content: "pwned" }]),
			match: /unexpected/i,
		},
		{
			label: "extra entry",
			buf: buildTarGzBuffer([
				{ name: "antigravity", content: "ok" },
				{ name: "bonus.sh", content: "evil" },
			]),
			match: /extra|unexpected/i,
		},
		{
			label: "duplicate antigravity entry",
			buf: buildTarGzBuffer([
				{ name: "antigravity", content: "first" },
				{ name: "antigravity", content: "second" },
			]),
			match: /extra/i,
		},
		{
			label: "empty regular file",
			buf: buildTarGzBuffer([{ name: "antigravity", content: "" }]),
			match: /empty/i,
		},
		{
			label: "dangling PAX header after extracted file",
			buf: buildTarGzBuffer([
				{ name: "antigravity", content: "ok" },
				{ name: "PaxHeader/trailing", typeflag: "x", content: buildPaxRecord("comment", "dangling") },
			]),
			match: /trailing PAX/i,
		},
		{
			label: "malformed PAX high-bit length",
			buf: buildTarGzBuffer([{ name: "PaxHeader/bad", typeflag: "x", content: Buffer.from([0x32, 0xb0, ...Buffer.from(" path=antigravity\n")]) }, { name: "antigravity", content: "ok" }]),
			match: /Malformed PAX/i,
		},
		{
			label: "malformed PAX non-digit length",
			buf: buildTarGzBuffer([
				{ name: "PaxHeader/bad", typeflag: "x", content: "12a path=antigravity\n" },
				{ name: "antigravity", content: "ok" },
			]),
			match: /Malformed PAX/i,
		},
		{
			label: "malformed PAX missing newline",
			buf: buildTarGzBuffer([
				{ name: "PaxHeader/bad", typeflag: "x", content: "20 path=antigravityX" },
				{ name: "antigravity", content: "ok" },
			]),
			match: /Malformed PAX/i,
		},
		{
			label: "malformed PAX trailing garbage",
			buf: buildTarGzBuffer([
				{ name: "PaxHeader/bad", typeflag: "x", content: "20 path=antigravity\ngarbage" },
				{ name: "antigravity", content: "ok" },
			]),
			match: /Malformed PAX/i,
		},
		{
			label: "malformed PAX empty size",
			buf: buildTarGzBuffer([
				{
					name: "PaxHeader/bad",
					typeflag: "x",
					content: Buffer.concat([buildPaxRecord("size", ""), buildPaxRecord("path", "antigravity")]),
				},
				{ name: "antigravity", content: "ok" },
			]),
			match: /Malformed PAX/i,
		},
		{
			label: "malformed PAX length too small",
			buf: buildTarGzBuffer([
				{ name: "PaxHeader/bad", typeflag: "x", content: "2 \n" },
				{ name: "antigravity", content: "ok" },
			]),
			match: /Malformed PAX/i,
		},
		{
			label: "truncated tar",
			buf: truncatedHeaderAndPayload,
			match: /truncated/i,
		},
		{
			label: "header entrySize exceeding maxBytes",
			buf: buildTarGzBuffer([{ name: "antigravity", content: Buffer.alloc(4096, 0x41) }]),
			match: /Extracted executable size.*exceeds maximum/i,
			maxBytes: 1024,
		},
		{
			label: "streaming decompression gzip bomb",
			buf: streamingGzipBomb,
			match: /Decompressed archive exceeds maximum allowed size/i,
			maxBytes: 1024,
		},
	];

	for (const tc of evilCases) {
		const archive = join(root, `${tc.label.replace(/\s+/g, "-")}.tar.gz`);
		const dest = join(root, `dest-${tc.label.replace(/\s+/g, "-")}`, "antigravity");
		writeFileSync(archive, tc.buf);
		await assert.rejects(
			extractSingleFileTarGzSafely(archive, "antigravity", dest, tc.maxBytes ?? 16_384),
			tc.match,
			`expected rejection for ${tc.label}`,
		);
		assert.equal(existsSync(dest), false, `${tc.label}: destination file must not remain on disk`);
		assert.equal(existsSync(join(root, "antigravity")), false, `${tc.label}: must not escape destDir`);
	}
});

test("runtime resolution handles 1.5.13+ precedence, T3 0.1.11 harness:null marker, rejects legacy agy_acp_server, and surfaces updateRequiredVersion for < 1.5.13", async (t) => {
	const root = makeTempDir(t);
	const dataDir = join(root, "data");
	const homeDir = join(root, "home");
	const binDir = join(root, "path-bin");

	const envBin = makeExecutable(join(root, "env-bin", "agy"));
	const customBin = makeExecutable(join(root, "custom-bin", "antigravity"));
	const legacyServerBin = makeExecutable(join(root, "legacy", "agy_acp_server.par"));
	const cliBin = makeExecutable(join(binDir, "agy"));

	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	const managed = writeCliMarkerFixture(managedRoot, { version: "1.5.14" });
	const t3Root = t3ExternalRuntimeRoot(homeDir, "linux", "x64");
	// Real T3 Code 0.1.11 marker schema: executable.name="antigravity", harness: null
	const t3 = writeCliMarkerFixture(t3Root, { version: "1.5.13", includeHarnessField: true, harness: null });

	const baseOpts = {
		platform: "linux" as const,
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		readVersion: async () => "1.5.14",
	};

	// 1. LH_ANTIGRAVITY_BIN wins
	const r1 = await resolveAntigravityRuntime({ ...baseOpts, binaryPath: customBin, env: { LH_ANTIGRAVITY_BIN: envBin, PATH: binDir } });
	assert.equal(r1.runtime?.source, "env");
	assert.deepEqual(r1.runtime?.args, ["acp"]);
	assert.equal(r1.managedInstalled, true);

	// Legacy agy_acp_server override is rejected with explicit upgrade error (env & custom)
	const legacyErr = await resolveAntigravityRuntime({ ...baseOpts, env: { LH_ANTIGRAVITY_BIN: legacyServerBin, PATH: "" } });
	assert.equal(legacyErr.runtime, null);
	assert.match(legacyErr.error ?? "", /Legacy agy_acp_server.*1\.5\.13/i);

	const legacyCustomErr = await resolveAntigravityRuntime({ ...baseOpts, binaryPath: legacyServerBin, env: { PATH: "" } });
	assert.equal(legacyCustomErr.runtime, null);
	assert.match(legacyCustomErr.error ?? "", /Legacy agy_acp_server.*1\.5\.13/i);

	// 2. Settings binaryPath wins
	const r2 = await resolveAntigravityRuntime({ ...baseOpts, binaryPath: customBin, env: { PATH: binDir } });
	assert.equal(r2.runtime?.source, "custom");
	assert.deepEqual(r2.runtime?.args, ["acp"]);

	// 3. Managed 1.5.14 wins over CLI and T3
	const r3 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: binDir } });
	assert.equal(r3.runtime?.source, "managed");
	assert.equal(r3.runtime?.executablePath, managed.execPath);
	assert.deepEqual(r3.runtime?.args, ["acp"]);

	// 4. Remove managed -> System CLI >= 1.5.13 wins over T3
	removeManagedAntigravityRuntime({ dataDir, platform: "linux", arch: "x64" });
	const r4 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: binDir } });
	assert.equal(r4.runtime?.source, "cli");
	assert.equal(r4.runtime?.executablePath, cliBin);
	assert.equal(r4.runtime?.version, "1.5.14");

	// 5. Outdated CLI (< 1.5.13) falls through to T3 Code 0.1.11 (harness: null)
	const r5 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: binDir }, readVersion: async () => "1.5.12" });
	assert.equal(r5.runtime?.source, "t3-external");
	assert.equal(r5.runtime?.executablePath, t3.execPath);
	assert.deepEqual(r5.runtime?.args, ["acp"]);
	assert.equal(r5.runtime?.version, "1.5.13");

	// Sync resolution matches
	const r5Sync = resolveAntigravityRuntimeSync({ platform: "linux", arch: "x64", dataDir, homeDir, cwd: root, env: { PATH: "" } });
	assert.equal(r5Sync?.source, "t3-external");
	assert.deepEqual(r5Sync?.args, ["acp"]);

	// 6. Legacy 1.4.5 T3 marker with harness object is rejected and reports updateRequiredVersion
	rmSync(t3Root, { recursive: true, force: true });
	writeCliMarkerFixture(t3Root, {
		execName: "agy_acp_server.par",
		version: "1.4.5",
		includeHarnessField: true,
		harness: { name: "localharness_external", bytes: 10 },
	});
	const r6 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: "" } });
	assert.equal(r6.runtime, null);
	assert.equal(r6.updateRequiredVersion, "1.4.5");

	// 7. Legacy 1.4.5 managed marker also reports updateRequiredVersion and managedInstalled: false
	rmSync(t3Root, { recursive: true, force: true });
	writeCliMarkerFixture(managedRoot, {
		execName: "agy_acp_server.par",
		version: "1.4.5",
		includeHarnessField: true,
		harness: { name: "localharness_external", bytes: 10 },
	});
	const r7 = await resolveAntigravityRuntime({ ...baseOpts, env: { PATH: "" } });
	assert.equal(r7.runtime, null);
	assert.equal(r7.managedInstalled, false);
	assert.equal(r7.updateRequiredVersion, "1.4.5");

	// 8. Windows .cmd CLI detection on PATH
	const winRes = await resolveAntigravityRuntime({
		platform: "win32",
		arch: "x64",
		dataDir: "C:\\lh-data",
		homeDir: "C:\\Users\\dev",
		cwd: "C:\\work",
		env: { PATH: "C:\\tools\\bin" },
		isExecutable: (p) => p === "C:\\tools\\bin\\agy.cmd",
		fileExists: () => false,
		readVersion: async () => "antigravity 1.5.14",
	});
	assert.equal(winRes.runtime?.source, "cli");
	assert.equal(winRes.runtime?.executablePath, "C:\\tools\\bin\\agy.cmd");
	assert.equal(winRes.runtime?.version, "1.5.14");
});

test("Windows .cmd/.bat spawn options, runtime args, login args, version parser, AGY_CLI_DISABLE_AUTO_UPDATE probe, and indeterminate download label", async (t) => {
	assert.deepEqual(antigravitySpawnOptions("C:\\bin\\agy.cmd", "win32"), { shell: true });
	assert.deepEqual(antigravitySpawnOptions("C:\\bin\\agy.BAT", "win32"), { shell: true });
	assert.deepEqual(antigravitySpawnOptions("C:\\bin\\agy.exe", "win32"), { shell: false });
	assert.deepEqual(antigravitySpawnOptions("/usr/local/bin/agy.cmd", "linux"), { shell: false });

	assert.deepEqual(
		antigravityRuntimeArgs({ args: ["acp"] }, "/tmp/profile"),
		["acp", "--gemini-dir", "/tmp/profile", "--app-data-dir", "antigravity-acp"],
	);
	assert.deepEqual(
		antigravityLoginArgs({ args: ["acp"] }, "/tmp/profile"),
		["acp", "--login", "--gemini-dir", "/tmp/profile", "--app-data-dir", "antigravity-acp"],
	);

	assert.equal(parseAntigravityCliVersion("antigravity 1.5.13"), "1.5.13");
	assert.equal(parseAntigravityCliVersion("antigravity 1.5.13-rc.1"), "1.5.13-rc.1");
	assert.equal(parseAntigravityCliVersion("1.5.13-rc.1+build.42"), "1.5.13-rc.1");
	assert.equal(parseAntigravityCliVersion("01.05.013"), null);
	assert.equal(parseAntigravityCliVersion("antigravity 01.05.013"), null);
	assert.equal(compareSemver("1.5.13", "1.5.12"), 1);
	assert.equal(compareSemver("1.5.13-rc.1", "1.5.13"), -1);
	assert.equal(antigravityInstallPhaseLabel({ phase: "downloading", downloadedBytes: 3 * 1024 * 1024 }), "Downloading… 3.0 MB");
	assert.equal(antigravityInstallPhaseLabel({ phase: "downloading", downloadedBytes: 0 }), "Downloading…");

	// Verify buildVersionProbeEnv strips ambient Google/ACP keys case-insensitively and sets AGY_CLI_DISABLE_AUTO_UPDATE + SSH_CONNECTION
	const scrubbedDefault = buildVersionProbeEnv({
		PATH: "/usr/bin",
		GEMINI_API_KEY: "secret-upper",
		gemini_api_key: "secret-lower",
		GOOGLE_API_KEY: "secret-google",
		GOOGLE_CLOUD_PROJECT: "my-project",
		agy_cli_disable_auto_update: "0",
	});
	assert.equal(scrubbedDefault.GEMINI_API_KEY, undefined);
	assert.equal(scrubbedDefault.gemini_api_key, undefined);
	assert.equal(scrubbedDefault.GOOGLE_API_KEY, undefined);
	assert.equal(scrubbedDefault.GOOGLE_CLOUD_PROJECT, undefined);
	assert.equal(scrubbedDefault.agy_cli_disable_auto_update, undefined);
	assert.equal(scrubbedDefault.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
	assert.equal(scrubbedDefault.SSH_CONNECTION, ANTIGRAVITY_DEFAULT_SSH_CONNECTION);
	assert.equal(scrubbedDefault.PATH, "/usr/bin");

	const scrubbedPreserveSsh = buildVersionProbeEnv({
		GEMINI_API_KEY: "secret",
		ssh_connection: "10.0.0.1 51234 10.0.0.2 22",
	});
	assert.equal(scrubbedPreserveSsh.GEMINI_API_KEY, undefined);
	assert.equal(scrubbedPreserveSsh.ssh_connection, undefined);
	assert.equal(scrubbedPreserveSsh.SSH_CONNECTION, "10.0.0.1 51234 10.0.0.2 22");
	assert.equal(scrubbedPreserveSsh.AGY_CLI_DISABLE_AUTO_UPDATE, "1");

	// Verify AGY_CLI_DISABLE_AUTO_UPDATE="1", SSH_CONNECTION, and isolated GEMINI_HOME keyring guard on --version probes
	const root = makeTempDir(t);
	const asyncRecordFile = join(root, "async-probe-home.txt");
	const probeBin = makeExecutable(
		join(root, "agy"),
		`#!/bin/sh
if [ "$AGY_CLI_DISABLE_AUTO_UPDATE" != "1" ]; then echo "missing flag" >&2; exit 2; fi
if [ -z "$SSH_CONNECTION" ]; then echo "missing ssh" >&2; exit 3; fi
if [ -z "$GEMINI_HOME" ]; then echo "missing GEMINI_HOME" >&2; exit 4; fi
if [ "$(pwd)" != "$GEMINI_HOME" ]; then echo "cwd mismatch" >&2; exit 5; fi
if [ ! -f "$GEMINI_HOME/antigravity-acp/cache/antigravity-keyring-unavailable" ]; then echo "missing keyring guard" >&2; exit 6; fi
printf '%s' "$GEMINI_HOME" > "${asyncRecordFile}"
echo "antigravity 1.5.13"
`,
	);
	const versionOut = await readAntigravityCliVersion(probeBin);
	assert.equal(parseAntigravityCliVersion(versionOut), "1.5.13");
	const recordedAsyncHome = readFileSync(asyncRecordFile, "utf8");
	assert.ok(recordedAsyncHome.length > 0);
	assert.equal(existsSync(recordedAsyncHome), false, "async --version probe must clean up isolated temp GEMINI_HOME");

	// Verify sync --version probe (readCliVersionSyncCached via resolveAntigravityRuntimeSync) also isolates GEMINI_HOME + keyring guard and cleans up
	const syncRecordFile = join(root, "sync-probe-home.txt");
	const syncProbeBin = makeExecutable(
		join(root, "agy-sync"),
		`#!/bin/sh
if [ -z "$GEMINI_HOME" ] || [ "$(pwd)" != "$GEMINI_HOME" ]; then echo "missing isolated GEMINI_HOME" >&2; exit 4; fi
if [ ! -f "$GEMINI_HOME/antigravity-acp/cache/antigravity-keyring-unavailable" ]; then echo "missing keyring guard" >&2; exit 6; fi
printf '%s' "$GEMINI_HOME" > "${syncRecordFile}"
echo "antigravity 1.5.14"
`,
	);
	const syncRuntime = resolveAntigravityRuntimeSync({
		binaryPath: syncProbeBin,
		dataDir: join(root, "data"),
		homeDir: join(root, "home"),
		env: { PATH: "" },
	});
	assert.equal(syncRuntime?.version, "1.5.14");
	const recordedSyncHome = readFileSync(syncRecordFile, "utf8");
	assert.ok(recordedSyncHome.length > 0);
	assert.equal(existsSync(recordedSyncHome), false, "sync --version probe must clean up isolated temp GEMINI_HOME");

	// Verify temp GEMINI_HOME is cleaned up even when --version fails
	const failRecordFile = join(root, "fail-probe-home.txt");
	const failProbeBin = makeExecutable(
		join(root, "agy-fail"),
		`#!/bin/sh
printf '%s' "$GEMINI_HOME" > "${failRecordFile}"
exit 1
`,
	);
	await assert.rejects(readAntigravityCliVersion(failProbeBin));
	const recordedFailHome = readFileSync(failRecordFile, "utf8");
	assert.ok(recordedFailHome.length > 0);
	assert.equal(existsSync(recordedFailHome), false, "failed --version probe must clean up isolated temp GEMINI_HOME");
});

test("installManagedAntigravityRuntime installs POSIX .tar.gz with SHA-512, prunes older releases, supports Windows raw .exe, leaves active.json untouched on validation failure, and protects T3 files on Remove", async (t) => {
	const root = makeTempDir(t);
	const dataDir = join(root, "data");
	const homeDir = join(root, "home");

	const externalT3Root = t3ExternalRuntimeRoot(homeDir, "linux", "x64");
	const t3 = writeCliMarkerFixture(externalT3Root, { version: "1.5.13", includeHarnessField: true, harness: null });

	// Seed an older managed version to verify pruning after activation
	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	const oldManaged = writeCliMarkerFixture(managedRoot, { releaseId: "0".repeat(64), version: "1.5.13" });
	assert.equal(existsSync(oldManaged.versionDir), true);

	const execBuf = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "${FAKE_ACP}" "$@"\n`);
	const tarGzBuf = buildTarGzBuffer([{ name: "antigravity", content: execBuf }]);
	const manifest = makeFakeTarGzManifest(tarGzBuf, "1.5.14");

	const phases: string[] = [];
	let sawTotalBytes = false;
	const installed = await installManagedAntigravityRuntime({
		dataDir,
		platform: "linux",
		arch: "x64",
		fetchFn: (async (url) => {
			if (String(url).endsWith("/linux_amd64.json")) {
				return Response.json({ version: manifest.version, url: manifest.url, sha512: manifest.sha512 });
			}
			return new Response(new Uint8Array(tarGzBuf), {
				status: 200,
				headers: { "content-length": String(tarGzBuf.byteLength) },
			});
		}) as typeof fetch,
		env: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.14" },
		onProgress: (p) => {
			if (p.totalBytes === tarGzBuf.byteLength) sawTotalBytes = true;
			if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
		},
	});

	assert.deepEqual(phases, ["downloading", "verifying", "extracting", "validating", "installed"]);
	assert.equal(sawTotalBytes, true);
	assert.equal(installed.version, "1.5.14");
	assert.equal(installed.runtime.source, "managed");
	assert.deepEqual(installed.runtime.args, ["acp"]);
	assert.equal(existsSync(oldManaged.versionDir), false, "older inactive managed release must be pruned");

	const marker = JSON.parse(
		readFileSync(join(managedRoot, "versions", manifest.releaseId, ".install-complete.json"), "utf8"),
	) as Record<string, unknown>;
	assert.equal("harness" in marker, false, "new .install-complete.json must omit harness");

	// Validation failure leaves existing active.json untouched
	const activeBeforeFail = readFileSync(join(managedRoot, "active.json"), "utf8");
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: { ...manifest, version: "1.5.15" },
			fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
			validateRuntime: async () => {
				throw new Error("synthetic validation failure");
			},
		}),
		/synthetic validation failure/,
	);
	assert.equal(readFileSync(join(managedRoot, "active.json"), "utf8"), activeBeforeFail);

	// Remove deletes managed files only, never T3 external files
	assert.deepEqual(removeManagedAntigravityRuntime({ dataDir, platform: "linux", arch: "x64" }), { removed: true });
	assert.equal(existsSync(managedRoot), false);
	assert.equal(existsSync(t3.execPath), true);

	// SHA-512 mismatch leaves active.json absent
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: { ...manifest, sha512: "f".repeat(128) },
			fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
		}),
		/SHA-512 mismatch/,
	);
	assert.equal(existsSync(join(managedRoot, "active.json")), false);

	for (const maxDownloadBytes of [NaN, Infinity, 0, -1]) {
		await assert.rejects(installManagedAntigravityRuntime({ maxDownloadBytes }), /maxDownloadBytes/i);
	}
	await assert.rejects(installManagedAntigravityRuntime({ dataDir, platform: "linux", arch: "x64", manifestEntry: manifest, maxDownloadBytes: 1024 ** 3, fetchFn: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(512 * 1024 * 1024 + 1)); controller.close(); } })) }), /exceeds maximum allowed size/i);

	// Streaming download-cap rejection using maxDownloadBytes leaves active.json absent
	const oversizedStream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(256).fill(0x61));
			controller.enqueue(new Uint8Array(256).fill(0x62));
			controller.enqueue(new Uint8Array(256).fill(0x63));
			controller.close();
		},
	});
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			maxDownloadBytes: 512,
			fetchFn: async () => new Response(oversizedStream, { status: 200 }),
		}),
		/exceeds maximum allowed size/i,
	);
	assert.equal(existsSync(join(managedRoot, "active.json")), false);

	// Windows raw executable path skips tar extraction
	const winExeBuf = Buffer.from("MZ-fake-windows-binary");
	const winSha = sha512Hex(winExeBuf);
	const winInstalled = await installManagedAntigravityRuntime({
		dataDir,
		platform: "win32",
		arch: "x64",
		manifestEntry: {
			platformArch: "win32-x64",
			target: "windows_amd64",
			version: "1.5.14",
			releaseId: winSha.slice(0, 64),
			url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-123/windows-x64/cli_windows_x64.exe",
			sha512: winSha,
			format: "executable",
			executableName: "agy.exe",
		},
		fetchFn: async () => new Response(new Uint8Array(winExeBuf), { status: 200 }),
		validateRuntime: async () => ({ version: "1.5.14" }),
	});
	assert.equal(winInstalled.runtime.executablePath.endsWith("agy.exe"), true);
});

test("probeAntigravityInitialize verifies Antigravity ACP Server, expectedVersion, auth.logout, oauth-personal, and formats linux-arm64 4 KiB page-size errors", async (t) => {
	const ok = await probeAntigravityInitialize(
		{ source: "cli", executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		{
			expectedVersion: "1.5.13",
			baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.13" },
		},
	);
	assert.equal(ok.version, "1.5.13");

	await assert.rejects(
		probeAntigravityInitialize(
			{ source: "cli", executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
			{
				expectedVersion: "1.5.14",
				baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.13" },
			},
		),
		/version mismatch/i,
	);

	// Negative probeAntigravityInitialize cases
	const root = makeTempDir(t);
	const customInitBin = makeExecutable(
		join(root, "agy-custom-init"),
		`#!/bin/sh\nexec "${process.execPath}" -e 'const readline = require("node:readline"); const rl = readline.createInterface({ input: process.stdin }); rl.on("line", (line) => { const msg = JSON.parse(line); if (msg.method === "initialize") { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: JSON.parse(process.env.FAKE_INIT_RESULT_JSON) }) + "\\n"); } });'\n`,
	);
	const validInitResult = {
		protocolVersion: 1,
		agentInfo: { name: "Antigravity ACP Server", version: "1.5.13" },
		agentCapabilities: { auth: { logout: {} } },
		authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
	};
	const negativeInitCases: Array<{ label: string; result: unknown; match: RegExp }> = [
		{
			label: "wrong agentInfo.name",
			result: { ...validInitResult, agentInfo: { name: "antigravity-acp", version: "1.5.13" } },
			match: /Unexpected ACP agentInfo\.name/i,
		},
		{
			label: "unsupported protocolVersion",
			result: { ...validInitResult, protocolVersion: 99 },
			match: /Unsupported ACP protocolVersion/i,
		},
		{
			label: "missing auth.logout",
			result: { ...validInitResult, agentCapabilities: { auth: {} } },
			match: /auth\.logout/i,
		},
		{
			label: "missing oauth-personal",
			result: { ...validInitResult, authMethods: [{ id: "api-key" }] },
			match: /oauth-personal/i,
		},
	];
	for (const tc of negativeInitCases) {
		await assert.rejects(
			probeAntigravityInitialize(
				{ source: "cli", executablePath: customInitBin, args: ["acp"], version: "1.5.13" },
				{
					baseEnv: {
						PATH: process.env.PATH,
						FAKE_INIT_RESULT_JSON: JSON.stringify(tc.result),
					},
				},
			),
			tc.match,
			`expected rejection for ${tc.label}`,
		);
	}

	// Linux arm64 large page-size kernel error formatting
	const pageSizeFailBin = makeExecutable(
		join(root, "agy-pagesize"),
		'#!/bin/sh\necho "FATAL page-size.cc: Compile-time page size does not match runtime page size" >&2\nexit 134\n',
	);
	await assert.rejects(
		probeAntigravityInitialize(
			{ source: "cli", executablePath: pageSizeFailBin, args: ["acp"], version: "1.5.13" },
			{ platform: "linux", baseEnv: { PATH: process.env.PATH } },
		),
		/4 KiB memory pages/i,
	);

	// Windows .cmd probe wraps via ComSpec/cmd.exe with verbatim quoted path boundaries
	const winProbeSpawns: Array<{ command: string; args: readonly string[]; options: Parameters<typeof spawn>[2] }> = [];
	const winProbeRes = await probeAntigravityInitialize(
		{
			source: "cli",
			executablePath: "C:\\Program Files\\Antigravity\\agy.cmd",
			args: ["acp"],
			version: "1.5.13",
		},
		{
			platform: "win32",
			baseEnv: { PATH: process.env.PATH, ComSpec: "C:\\Windows\\System32\\cmd.exe" },
			spawnProcess: ((command: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				winProbeSpawns.push({ command, args, options });
				const stdin = new PassThrough();
				const stdout = new PassThrough();
				const stderr = new PassThrough();
				const child = Object.assign(new EventEmitter(), {
					stdin,
					stdout,
					stderr,
					exitCode: null as number | null,
					signalCode: null as NodeJS.Signals | null,
					kill: () => {
						child.exitCode = 0;
						child.emit("close", 0, null);
						return true;
					},
				});
				stdin.on("data", () => {
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: validInitResult })}\n`);
				});
				return child as unknown as ChildProcess;
			}) as unknown as typeof spawn,
		},
	);
	assert.equal(winProbeRes.version, "1.5.13");
	const winProbeSpawn = winProbeSpawns[0];
	assert.ok(winProbeSpawn);
	assert.equal(winProbeSpawn.command, "C:\\Windows\\System32\\cmd.exe");
	assert.deepEqual(winProbeSpawn.args.slice(0, 3), ["/d", "/s", "/c"]);
	assert.match(winProbeSpawn.args[3]!, /^""C:\\Program Files\\Antigravity\\agy\.cmd" acp --gemini-dir /);
	assert.equal(winProbeSpawn.options?.shell, false);
	assert.equal(winProbeSpawn.options?.windowsVerbatimArguments, true);
});

test("installManagedAntigravityRuntime enforces redirect: 'error' and rejects 3xx or redirected URL responses", async (t) => {
	const root = makeTempDir(t, "lh-agy-redirect-");
	const dataDir = join(root, "data");
	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	const execBuf = Buffer.from("#!/bin/sh\necho ok\n");
	const tarGzBuf = buildTarGzBuffer([{ name: "antigravity", content: execBuf }]);
	const manifest = makeFakeTarGzManifest(tarGzBuf, "1.5.14");

	let sawRedirectOption: RequestRedirect | undefined;
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			fetchFn: (async (_url, init) => {
				sawRedirectOption = init?.redirect;
				return new Response(null, { status: 302, headers: { location: "https://evil.example.com/archive.tar.gz" } });
			}) as typeof fetch,
			validateRuntime: async () => ({ version: "1.5.14" }),
		}),
		/redirect/i,
	);
	assert.equal(sawRedirectOption, "error");
	assert.equal(existsSync(join(managedRoot, "active.json")), false);

	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			fetchFn: (async (_url, init) => {
				assert.equal(init?.redirect, "error");
				const res = new Response(new Uint8Array(tarGzBuf), { status: 200 });
				Object.defineProperty(res, "url", { value: "https://evil.example.com/cli_linux_x64.tar.gz" });
				return res;
			}) as typeof fetch,
			validateRuntime: async () => ({ version: "1.5.14" }),
		}),
		/redirect/i,
	);
	assert.equal(existsSync(join(managedRoot, "active.json")), false);
});

test("installManagedAntigravityRuntime preserves the existing working active release when reinstalling the same releaseId fails during staging, probe/validation, or atomic swap", async (t) => {
	const root = makeTempDir(t, "lh-agy-atomic-reinstall-");
	const dataDir = join(root, "data");
	const homeDir = join(root, "home");
	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	const versionsDir = join(managedRoot, "versions");

	const execBuf = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "${FAKE_ACP}" "$@"\n`);
	const tarGzBuf = buildTarGzBuffer([{ name: "antigravity", content: execBuf }]);
	const manifest = makeFakeTarGzManifest(tarGzBuf, "1.5.14");

	const firstInstall = await installManagedAntigravityRuntime({
		dataDir,
		platform: "linux",
		arch: "x64",
		manifestEntry: manifest,
		fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
		env: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.14" },
	});
	const activeReleaseDir = join(versionsDir, manifest.releaseId);
	const markerPath = join(activeReleaseDir, ".install-complete.json");
	const activeJsonPath = join(managedRoot, "active.json");
	const originalExecBytes = readFileSync(firstInstall.runtime.executablePath);
	const originalMarker = readFileSync(markerPath, "utf8");
	const originalActiveJson = readFileSync(activeJsonPath, "utf8");

	const assertActiveReleaseIntact = async (label: string) => {
		assert.equal(readFileSync(activeJsonPath, "utf8"), originalActiveJson, `${label}: active.json must stay intact`);
		assert.equal(readFileSync(markerPath, "utf8"), originalMarker, `${label}: .install-complete.json must stay intact`);
		assert.deepEqual(
			readFileSync(firstInstall.runtime.executablePath),
			originalExecBytes,
			`${label}: active executable must stay intact`,
		);
		assert.deepEqual(
			readdirSync(versionsDir),
			[manifest.releaseId],
			`${label}: no staging/backup dirs may remain in versions/`,
		);
		const resolved = await resolveAntigravityRuntime({
			dataDir,
			homeDir,
			platform: "linux",
			arch: "x64",
			env: { PATH: "" },
		});
		assert.equal(resolved.runtime?.source, "managed", `${label}: active release must still resolve`);
		assert.equal(resolved.runtime?.executablePath, firstInstall.runtime.executablePath);
		const probed = await probeAntigravityInitialize(resolved.runtime!, {
			expectedVersion: "1.5.14",
			baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.14" },
		});
		assert.equal(probed.version, "1.5.14", `${label}: active release must remain usable`);
	};

	// 1. Reinstalling same active release fails during SHA-512 verification
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			fetchFn: async () => new Response(new Uint8Array(Buffer.from("corrupted")), { status: 200 }),
		}),
		/SHA-512 mismatch/,
	);
	await assertActiveReleaseIntact("sha512-failure");

	// 2. Reinstalling same active release fails during probe/validation
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
			validateRuntime: async () => {
				throw new Error("probe failure on reinstall");
			},
		}),
		/probe failure on reinstall/,
	);
	await assertActiveReleaseIntact("validation-failure");

	// 3. Reinstalling same already-verified active release reuses finalVersionDir directly with ZERO destructive rename/gap
	let reuseRenameCalls = 0;
	rmSync(activeJsonPath, { force: true }); // also verify active.json is restored/ensured to point to manifest.releaseId
	const reusedInstall = await installManagedAntigravityRuntime({
		dataDir,
		platform: "linux",
		arch: "x64",
		manifestEntry: manifest,
		fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
		env: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.14" },
		renameSync: ((..._args: Parameters<typeof renameSync>) => {
			reuseRenameCalls++;
			throw new Error("renameSync must not be called when reusing a verified active release");
		}) as typeof renameSync,
	});
	assert.equal(reuseRenameCalls, 0, "reinstalling a verified active release must reuse finalVersionDir without renaming");
	assert.equal(reusedInstall.version, "1.5.14");
	assert.equal(reusedInstall.runtime.executablePath, firstInstall.runtime.executablePath);
	await assertActiveReleaseIntact("verified-reuse");

	// 4. Upgrading to a different releaseId preserves the older working active release on mid-swap failure
	const nextExecBuf = Buffer.from(`#!/bin/sh\n# v1.5.15\nexec "${process.execPath}" "${FAKE_ACP}" "$@"\n`);
	const nextTarGzBuf = buildTarGzBuffer([{ name: "antigravity", content: nextExecBuf }]);
	const nextManifest = makeFakeTarGzManifest(nextTarGzBuf, "1.5.15");
	assert.notEqual(nextManifest.releaseId, manifest.releaseId);
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: nextManifest,
			fetchFn: async () => new Response(new Uint8Array(nextTarGzBuf), { status: 200 }),
			validateRuntime: async () => ({ version: "1.5.15" }),
			renameSync: (() => {
				throw new Error("synthetic upgrade swap failure");
			}) as unknown as typeof renameSync,
		}),
		/synthetic upgrade swap failure/,
	);
	await assertActiveReleaseIntact("different-release-swap-failure");

	// 5. Reinstalling over a CORRUPTED existing finalVersionDir uses staging + atomic swap + backup rollback on mid-swap failure
	writeFileSync(markerPath, "{corrupted-json", "utf8");
	let renameAttempt = 0;
	await assert.rejects(
		installManagedAntigravityRuntime({
			dataDir,
			platform: "linux",
			arch: "x64",
			manifestEntry: manifest,
			fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
			validateRuntime: async () => ({ version: "1.5.14" }),
			renameSync: ((oldPath: string, newPath: string) => {
				renameAttempt++;
				if (renameAttempt === 2) {
					throw new Error("synthetic swap rename failure");
				}
				return renameSync(oldPath, newPath);
			}) as typeof renameSync,
		}),
		/synthetic swap rename failure/,
	);
	assert.equal(renameAttempt, 2, "corrupted existing dir must take backup + swap path");
	assert.equal(readFileSync(markerPath, "utf8"), "{corrupted-json", "failed swap must roll back backup dir");

	// Retrying cleanly atomically replaces and repairs the corrupted release dir
	const repaired = await installManagedAntigravityRuntime({
		dataDir,
		platform: "linux",
		arch: "x64",
		manifestEntry: manifest,
		fetchFn: async () => new Response(new Uint8Array(tarGzBuf), { status: 200 }),
		env: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.14" },
	});
	assert.equal(repaired.version, "1.5.14");
	await assertActiveReleaseIntact("corrupted-dir-repaired");
});

test("explicit env/custom overrides enforce >= 1.5.13 floor when --version returns semver, allow versionless custom scripts, and markers require strict semver >= 1.5.13", async (t) => {
	const root = makeTempDir(t, "lh-agy-floor-");
	const dataDir = join(root, "data");
	const homeDir = join(root, "home");

	const oldBin = makeExecutable(
		join(root, "old-agy"),
		"#!/bin/sh\necho 'antigravity 1.5.12'\n",
	);
	const versionlessBin = makeExecutable(
		join(root, "custom-acp-wrapper"),
		"#!/bin/sh\necho 'custom-wrapper-no-semver'\n",
	);

	// 1. Explicit LH_ANTIGRAVITY_BIN < 1.5.13 is rejected with updateRequiredVersion and actionable error
	const envOldAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { LH_ANTIGRAVITY_BIN: oldBin, PATH: "" },
		readVersion: async () => "antigravity 1.5.12",
	});
	assert.equal(envOldAsync.runtime, null);
	assert.equal(envOldAsync.updateRequiredVersion, "1.5.12");
	assert.match(envOldAsync.error ?? "", /1\.5\.12.*1\.5\.13/i);

	const envOldSync = resolveAntigravityRuntimeSync({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { LH_ANTIGRAVITY_BIN: oldBin, PATH: "" },
	});
	assert.equal(envOldSync, null);

	// 2. Explicit custom binaryPath < 1.5.13 is rejected with updateRequiredVersion and actionable error
	const customOldAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: oldBin,
		env: { PATH: "" },
		readVersion: async () => "1.5.11",
	});
	assert.equal(customOldAsync.runtime, null);
	assert.equal(customOldAsync.updateRequiredVersion, "1.5.11");
	assert.match(customOldAsync.error ?? "", /1\.5\.11.*1\.5\.13/i);

	const customOldSync = resolveAntigravityRuntimeSync({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: oldBin,
		env: { PATH: "" },
	});
	assert.equal(customOldSync, null);

	// 3. Versionless custom ACP wrapper (--version parses to null) remains allowed
	const versionlessAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: versionlessBin,
		env: { PATH: "" },
		readVersion: async () => "custom-wrapper-no-semver",
	});
	assert.equal(versionlessAsync.runtime?.source, "custom");
	assert.equal(versionlessAsync.runtime?.version, null);
	assert.equal(versionlessAsync.error, null);

	const versionlessSync = resolveAntigravityRuntimeSync({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: versionlessBin,
		env: { PATH: "" },
	});
	assert.equal(versionlessSync?.source, "custom");
	assert.equal(versionlessSync?.version, null);

	const prereleaseBin = makeExecutable(
		join(root, "prerelease-agy"),
		"#!/bin/sh\necho 'antigravity 1.5.13-rc.1'\n",
	);
	const leadingZeroBinDir = join(root, "leading-zero-bin");
	makeExecutable(
		join(leadingZeroBinDir, "agy"),
		"#!/bin/sh\necho 'antigravity 01.05.013'\n",
	);

	// 1b. Prerelease 1.5.13-rc.1 compares LESS than 1.5.13 and is rejected for env, custom, and PATH CLI
	const envPrereleaseAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { LH_ANTIGRAVITY_BIN: prereleaseBin, PATH: "" },
		readVersion: async () => "antigravity 1.5.13-rc.1",
	});
	assert.equal(envPrereleaseAsync.runtime, null);
	assert.equal(envPrereleaseAsync.updateRequiredVersion, "1.5.13-rc.1");
	assert.match(envPrereleaseAsync.error ?? "", /1\.5\.13-rc\.1.*1\.5\.13/i);

	const envPrereleaseSync = resolveAntigravityRuntimeSync({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { LH_ANTIGRAVITY_BIN: prereleaseBin, PATH: "" },
	});
	assert.equal(envPrereleaseSync, null);

	const customPrereleaseAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: prereleaseBin,
		env: { PATH: "" },
		readVersion: async () => "1.5.13-rc.1",
	});
	assert.equal(customPrereleaseAsync.runtime, null);
	assert.equal(customPrereleaseAsync.updateRequiredVersion, "1.5.13-rc.1");
	assert.match(customPrereleaseAsync.error ?? "", /1\.5\.13-rc\.1.*1\.5\.13/i);

	const customPrereleaseSync = resolveAntigravityRuntimeSync({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		binaryPath: prereleaseBin,
		env: { PATH: "" },
	});
	assert.equal(customPrereleaseSync, null);

	// PATH CLI with leading-zero semver 01.05.013 is ignored (not accepted as >= 1.5.13)
	const leadingZeroPathAsync = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { PATH: leadingZeroBinDir },
		readVersion: async () => "antigravity 01.05.013",
	});
	assert.equal(leadingZeroPathAsync.runtime, null);

	// 4. Installed markers reject missing or malformed marker.version (including prereleases and leading zeros), and surface updateRequiredVersion for valid semver < 1.5.13
	const managedRoot = managedRuntimeRoot(dataDir, "linux", "x64");
	const releaseId = "b".repeat(64);
	const versionDir = join(managedRoot, "versions", releaseId);
	const execPath = makeExecutable(join(versionDir, "antigravity"), "#!/bin/sh\necho ok\n");
	const execBytes = readFileSync(execPath).byteLength;
	writeFileSync(join(managedRoot, "active.json"), JSON.stringify({ releaseId }));

	for (const badVersion of [
		undefined,
		null,
		"",
		"   ",
		"abc",
		"1.5",
		"v1.5.14",
		"1.5.14-rc1",
		"1.5.13-rc.1",
		"01.05.013",
		1514,
	]) {
		const marker: Record<string, unknown> = {
			releaseId,
			executable: { name: "antigravity", bytes: execBytes },
		};
		if (badVersion !== undefined) marker.version = badVersion;
		writeFileSync(join(versionDir, ".install-complete.json"), JSON.stringify(marker));

		const resAsync = await resolveAntigravityRuntime({
			platform: "linux",
			arch: "x64",
			dataDir,
			homeDir,
			cwd: root,
			env: { PATH: "" },
		});
		assert.equal(resAsync.runtime, null, `must reject marker.version=${JSON.stringify(badVersion)}`);
		assert.equal(resAsync.managedInstalled, false);
		assert.equal(resAsync.updateRequiredVersion, null);

		const resSync = resolveAntigravityRuntimeSync({
			platform: "linux",
			arch: "x64",
			dataDir,
			homeDir,
			cwd: root,
			env: { PATH: "" },
		});
		assert.equal(resSync, null, `sync must reject marker.version=${JSON.stringify(badVersion)}`);
	}

	// Valid semver below 1.5.13 in marker is rejected and surfaces updateRequiredVersion
	writeFileSync(
		join(versionDir, ".install-complete.json"),
		JSON.stringify({
			releaseId,
			version: "1.5.12",
			executable: { name: "antigravity", bytes: execBytes },
		}),
	);
	const belowFloorMarker = await resolveAntigravityRuntime({
		platform: "linux",
		arch: "x64",
		dataDir,
		homeDir,
		cwd: root,
		env: { PATH: "" },
	});
	assert.equal(belowFloorMarker.runtime, null);
	assert.equal(belowFloorMarker.managedInstalled, false);
	assert.equal(belowFloorMarker.updateRequiredVersion, "1.5.12");
});
