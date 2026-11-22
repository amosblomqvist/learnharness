import assert from "node:assert/strict";
import { test } from "node:test";
import { ANTIGRAVITY_MINIMUM_CLI_VERSION } from "../src/core/contracts/antigravity.ts";
import {
	ANTIGRAVITY_CLI_MANIFEST_BASE_URL,
	ANTIGRAVITY_ENV_STRIP_KEYS_UPPER,
	ANTIGRAVITY_MAX_DOWNLOAD_BYTES,
	ANTIGRAVITY_MAX_EXECUTABLE_BYTES,
	formatAntigravityError,
} from "../src/agent/antigravity/constants.ts";
import {
	compareSemver,
	fetchAntigravityReleaseManifest,
	isAllowedAntigravityAssetUrl,
	isLinuxMusl,
	resolveAntigravityReleaseTarget,
	validateAntigravityReleaseManifest,
} from "../src/agent/antigravity/release.ts";

const VALID_SHA512 = "a".repeat(128);

test("minimum CLI version floor is 1.5.13 and constants expose 512 MiB caps + strip keys + error formatters", () => {
	assert.equal(ANTIGRAVITY_MINIMUM_CLI_VERSION, "1.5.13");
	assert.equal(ANTIGRAVITY_MAX_DOWNLOAD_BYTES, 512 * 1024 * 1024);
	assert.equal(ANTIGRAVITY_MAX_EXECUTABLE_BYTES, 512 * 1024 * 1024);
	assert.equal(ANTIGRAVITY_ENV_STRIP_KEYS_UPPER.has("AGY_CLI_DISABLE_AUTO_UPDATE"), true);
	assert.equal(ANTIGRAVITY_ENV_STRIP_KEYS_UPPER.has("GEMINI_API_KEY"), true);

	const largePage = formatAntigravityError(
		"Process exited",
		"page-size.cc: Compile-time page size does not match runtime page size",
		"linux",
	);
	assert.match(largePage, /4 KiB memory pages/i);
	assert.match(largePage, /Asahi Linux|Raspberry Pi 5/i);

	const ipv6 = formatAntigravityError("Socket failed", "AF_INET6 enforce_kernel_ipv6_support", "linux");
	assert.match(ipv6, /Linux.*IPv6/i);
});

test("resolveAntigravityReleaseTarget covers all 8 targets including Linux musl detection", () => {
	assert.equal(isLinuxMusl("x64", (p) => p === "/lib/libc.musl-x86_64.so.1"), true);
	assert.equal(isLinuxMusl("x64", () => false), false);
	assert.equal(isLinuxMusl("arm64", (p) => p === "/lib/libc.musl-aarch64.so.1"), true);

	const cases = [
		{ platform: "linux" as const, arch: "x64", musl: false, target: "linux_amd64", folder: "linux-x64", os: "linux", cpu: "x64", format: "tar.gz", exe: "antigravity" },
		{ platform: "linux" as const, arch: "x64", musl: true, target: "linux_amd64_musl", folder: "linux-x64-musl", os: "linux", cpu: "x64", format: "tar.gz", exe: "antigravity" },
		{ platform: "linux" as const, arch: "arm64", musl: false, target: "linux_arm64", folder: "linux-arm", os: "linux", cpu: "arm", format: "tar.gz", exe: "antigravity" },
		{ platform: "linux" as const, arch: "arm64", musl: true, target: "linux_arm64_musl", folder: "linux-arm-musl", os: "linux", cpu: "arm", format: "tar.gz", exe: "antigravity" },
		{ platform: "darwin" as const, arch: "x64", musl: false, target: "darwin_amd64", folder: "darwin-x64", os: "mac", cpu: "x64", format: "tar.gz", exe: "antigravity" },
		{ platform: "darwin" as const, arch: "arm64", musl: false, target: "darwin_arm64", folder: "darwin-arm", os: "mac", cpu: "arm", format: "tar.gz", exe: "antigravity" },
		{ platform: "win32" as const, arch: "x64", musl: false, target: "windows_amd64", folder: "windows-x64", os: "windows", cpu: "x64", format: "executable", exe: "agy.exe" },
		{ platform: "win32" as const, arch: "arm64", musl: false, target: "windows_arm64", folder: "windows-arm", os: "windows", cpu: "arm", format: "executable", exe: "agy.exe" },
	];

	for (const tc of cases) {
		const spec = resolveAntigravityReleaseTarget(tc.platform, tc.arch, {
			fileExists: () => tc.musl,
		});
		assert.ok(spec, `expected target for ${tc.target}`);
		assert.equal(spec.target, tc.target);
		assert.equal(spec.folder, tc.folder);
		assert.equal(spec.assetOs, tc.os);
		assert.equal(spec.assetCpu, tc.cpu);
		assert.equal(spec.format, tc.format);
		assert.equal(spec.executableName, tc.exe);
	}

	assert.equal(resolveAntigravityReleaseTarget("freebsd", "x64"), null);
});

test("validateAntigravityReleaseManifest enforces semver >= 1.5.13, strict storage.googleapis.com URL allowlist, and SHA-512", () => {
	assert.equal(compareSemver("1.5.13", "1.5.13"), 0);
	assert.equal(compareSemver("1.5.14", "1.5.13"), 1);
	assert.equal(compareSemver("1.5.12", "1.5.13"), -1);
	assert.equal(compareSemver("1.5.13-rc.1", "1.5.13"), -1);
	assert.equal(compareSemver("1.5.13", "1.5.13-rc.1"), 1);
	assert.equal(compareSemver("1.5.13-rc.1", "1.5.13-rc.2"), -1);
	assert.equal(compareSemver("1.5.14-rc.1", "1.5.13"), 1);

	const linuxSpec = resolveAntigravityReleaseTarget("linux", "x64", { fileExists: () => false })!;
	const validUrl =
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-5302690847260672/linux-x64/cli_linux_x64.tar.gz";

	const parsed = validateAntigravityReleaseManifest(
		{ version: "1.5.14", url: validUrl, sha512: VALID_SHA512.toUpperCase() },
		linuxSpec,
	);
	assert.equal(parsed.version, "1.5.14");
	assert.equal(parsed.sha512, VALID_SHA512);
	assert.equal(parsed.releaseId, VALID_SHA512.slice(0, 64));
	assert.equal(parsed.executableName, "antigravity");
	assert.equal(parsed.format, "tar.gz");

	// Rejects versions below 1.5.13 and non-semver strings
	assert.throws(
		() =>
			validateAntigravityReleaseManifest(
				{
					version: "1.5.12",
					url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.12-123/linux-x64/cli_linux_x64.tar.gz",
					sha512: VALID_SHA512,
				},
				linuxSpec,
			),
		/below minimum/i,
	);
	for (const invalidVersion of ["1.5.14-rc1", "1.5.13-rc.1", "01.05.013", "1.05.13", "1.5.013"]) {
		assert.equal(
			isAllowedAntigravityAssetUrl(
				`https://storage.googleapis.com/antigravity-public/antigravity-cli/${invalidVersion}-123/linux-x64/cli_linux_x64.tar.gz`,
				invalidVersion,
				linuxSpec,
			),
			false,
			`must reject invalid semver ${invalidVersion} in URL check`,
		);
		assert.throws(
			() => validateAntigravityReleaseManifest({ version: invalidVersion, url: validUrl, sha512: VALID_SHA512 }, linuxSpec),
			/version/i,
			`must reject invalid semver ${invalidVersion}`,
		);
	}

	// Rejects invalid SHA-512
	assert.throws(
		() => validateAntigravityReleaseManifest({ version: "1.5.14", url: validUrl, sha512: "a".repeat(64) }, linuxSpec),
		/sha512/i,
	);

	// Rejects disallowed hosts, whitespace-padded URLs, query params, bare ?/#/@, non-canonical URLs, mismatched folders/targets, or non-https
	for (const badUrl of [
		` ${validUrl} `,
		` ${validUrl}`,
		`${validUrl} `,
		`\t${validUrl}\n`,
		"https://evil.example.com/antigravity-public/antigravity-cli/1.5.14-123/linux-x64/cli_linux_x64.tar.gz",
		"http://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-123/linux-x64/cli_linux_x64.tar.gz",
		`${validUrl}?alt=media`,
		`${validUrl}?`,
		`${validUrl}#`,
		`${validUrl}#frag`,
		"https://@storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-5302690847260672/linux-x64/cli_linux_x64.tar.gz",
		"https://user@storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-5302690847260672/linux-x64/cli_linux_x64.tar.gz",
		"https://storage.googleapis.com:443/antigravity-public/antigravity-cli/1.5.14-5302690847260672/linux-x64/cli_linux_x64.tar.gz",
		"https://STORAGE.GOOGLEAPIS.COM/antigravity-public/antigravity-cli/1.5.14-5302690847260672/linux-x64/cli_linux_x64.tar.gz",
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-123/darwin-arm/cli_mac_arm.tar.gz",
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.13-123/linux-x64/cli_linux_x64.tar.gz",
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-abc/linux-x64/cli_linux_x64.tar.gz",
	]) {
		assert.equal(isAllowedAntigravityAssetUrl(badUrl, "1.5.14", linuxSpec), false, `must reject ${badUrl}`);
		assert.throws(
			() => validateAntigravityReleaseManifest({ version: "1.5.14", url: badUrl, sha512: VALID_SHA512 }, linuxSpec),
			/disallowed|invalid/i,
		);
	}
});

test("fetchAntigravityReleaseManifest fetches target JSON from Cloud Run manifest URL, enforces redirect: 'error', and surfaces HTTP/redirect/unsupported errors", async () => {
	const seenUrls: string[] = [];
	const seenRedirects: Array<RequestRedirect | undefined> = [];
	const winUrl =
		"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-999/windows-x64/cli_windows_x64.exe";
	const manifest = await fetchAntigravityReleaseManifest({
		platform: "win32",
		arch: "x64",
		fetchFn: (async (url, init) => {
			seenUrls.push(String(url));
			seenRedirects.push(init?.redirect);
			return Response.json({ version: "1.5.14", url: winUrl, sha512: VALID_SHA512 });
		}) as typeof fetch,
	});
	assert.deepEqual(seenUrls, [`${ANTIGRAVITY_CLI_MANIFEST_BASE_URL}/windows_amd64.json`]);
	assert.deepEqual(seenRedirects, ["error"]);
	assert.equal(manifest.executableName, "agy.exe");
	assert.equal(manifest.format, "executable");
	assert.equal(manifest.releaseId, VALID_SHA512.slice(0, 64));

	// Rejects 3xx redirect responses explicitly even if a custom fetchFn does not enforce redirect: "error"
	await assert.rejects(
		fetchAntigravityReleaseManifest({
			platform: "linux",
			arch: "x64",
			fileExists: () => false,
			fetchFn: (async (_url, init) => {
				assert.equal(init?.redirect, "error");
				return new Response(null, { status: 302, headers: { location: "https://evil.example.com/manifest.json" } });
			}) as typeof fetch,
		}),
		/redirect/i,
	);

	// Rejects responses whose final response.url differs from requested manifestUrl
	await assert.rejects(
		fetchAntigravityReleaseManifest({
			platform: "linux",
			arch: "x64",
			fileExists: () => false,
			fetchFn: (async () => {
				const res = Response.json({ version: "1.5.14", url: winUrl, sha512: VALID_SHA512 });
				Object.defineProperty(res, "url", { value: "https://evil.example.com/linux_amd64.json" });
				return res;
			}) as typeof fetch,
		}),
		/redirect/i,
	);

	await assert.rejects(
		fetchAntigravityReleaseManifest({
			platform: "linux",
			arch: "x64",
			fileExists: () => false,
			fetchFn: (async () => new Response("nope", { status: 503 })) as typeof fetch,
		}),
		/HTTP 503/,
	);

	await assert.rejects(
		fetchAntigravityReleaseManifest({
			platform: "freebsd",
			arch: "x64",
			fetchFn: (async () => assert.fail("must not fetch for unsupported platform")) as typeof fetch,
		}),
		/No managed Antigravity runtime release/,
	);
});
