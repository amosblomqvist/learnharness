import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
	antigravityLoginArgs,
	antigravityRuntimeArgs,
	antigravitySpawnOptions,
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

function buildTarGzBuffer(
	entries: Array<{ name: string; content?: Buffer | string; typeflag?: string; linkname?: string }>,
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
	chunks.push(Buffer.alloc(1024, 0));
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

test("Review Focus #1: extractSingleFileTarGzSafely extracts valid single file (including PAX header) and rejects symlinks, hardlinks, dirs, traversal, extra files, truncated tar, and gzip bombs", async (t) => {
	const root = makeTempDir(t);

	// 1. Valid single file with PAX 'x' extended header
	const paxRecord = "20 path=antigravity\n";
	const okArchive = join(root, "ok.tar.gz");
	writeFileSync(
		okArchive,
		buildTarGzBuffer([
			{ name: "PaxHeader/antigravity", typeflag: "x", content: paxRecord },
			{ name: "ignored-by-pax", typeflag: "0", content: "#!/bin/sh\necho hi\n" },
		]),
	);
	const okDest = join(root, "out-ok", "antigravity");
	const extracted = await extractSingleFileTarGzSafely(okArchive, "antigravity", okDest, 1024);
	assert.equal(extracted.bytes, Buffer.byteLength("#!/bin/sh\necho hi\n"));
	assert.equal(readFileSync(okDest, "utf8"), "#!/bin/sh\necho hi\n");

	// 2. Adversarial archives must all reject and leave dest absent
	const truncatedHeaderAndPayload = gzipSync(
		Buffer.concat([buildTarHeader({ name: "antigravity", size: 200 }), Buffer.from("short-body", "utf8")]),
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
			label: "truncated tar",
			buf: truncatedHeaderAndPayload,
			match: /truncated/i,
		},
		{
			label: "gzip bomb exceeding maxBytes",
			buf: buildTarGzBuffer([{ name: "antigravity", content: Buffer.alloc(4096, 0x41) }]),
			match: /exceeds maximum/i,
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
	assert.equal(compareSemver("1.5.13", "1.5.12"), 1);
	assert.equal(antigravityInstallPhaseLabel({ phase: "downloading", downloadedBytes: 3 * 1024 * 1024 }), "Downloading… 3.0 MB");
	assert.equal(antigravityInstallPhaseLabel({ phase: "downloading", downloadedBytes: 0 }), "Downloading…");

	// Verify AGY_CLI_DISABLE_AUTO_UPDATE="1" is injected on --version probes
	const root = makeTempDir(t);
	const probeBin = makeExecutable(
		join(root, "agy"),
		'#!/bin/sh\nif [ "$AGY_CLI_DISABLE_AUTO_UPDATE" != "1" ]; then echo "missing flag" >&2; exit 2; fi\necho "antigravity 1.5.13"\n',
	);
	const versionOut = await readAntigravityCliVersion(probeBin);
	assert.equal(parseAntigravityCliVersion(versionOut), "1.5.13");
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
		{ source: "cli", kind: "cli", executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		{
			expectedVersion: "1.5.13",
			baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.13" },
		},
	);
	assert.equal(ok.version, "1.5.13");

	await assert.rejects(
		probeAntigravityInitialize(
			{ source: "cli", kind: "cli", executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
			{
				expectedVersion: "1.5.14",
				baseEnv: { PATH: process.env.PATH, FAKE_ACP_MODE: "cli-1510", FAKE_ACP_VERSION: "1.5.13" },
			},
		),
		/version mismatch/i,
	);

	// Linux arm64 large page-size kernel error formatting
	const root = makeTempDir(t);
	const pageSizeFailBin = makeExecutable(
		join(root, "agy-pagesize"),
		'#!/bin/sh\necho "FATAL page-size.cc: Compile-time page size does not match runtime page size" >&2\nexit 134\n',
	);
	await assert.rejects(
		probeAntigravityInitialize(
			{ source: "cli", kind: "cli", executablePath: pageSizeFailBin, args: ["acp"], version: "1.5.13" },
			{ platform: "linux", baseEnv: { PATH: process.env.PATH } },
		),
		/4 KiB memory pages/i,
	);
});
