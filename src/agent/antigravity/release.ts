import * as fs from "node:fs";
import {
	ANTIGRAVITY_CLI_MANIFEST_BASE_URL,
	ANTIGRAVITY_MANIFEST_TIMEOUT_MS,
	ANTIGRAVITY_MINIMUM_CLI_VERSION,
} from "./constants.ts";

export type AntigravityCliTarget =
	| "linux_amd64"
	| "linux_arm64"
	| "linux_amd64_musl"
	| "linux_arm64_musl"
	| "darwin_amd64"
	| "darwin_arm64"
	| "windows_amd64"
	| "windows_arm64";

export type AntigravityReleaseFormat = "tar.gz" | "executable";

export interface AntigravityReleaseTargetSpec {
	platformArch: string;
	target: AntigravityCliTarget;
	folder: string;
	assetOs: "linux" | "mac" | "windows";
	assetCpu: "x64" | "arm";
	musl: boolean;
	format: AntigravityReleaseFormat;
	executableName: "antigravity" | "agy.exe";
}

export interface AntigravityReleaseManifest {
	platformArch: string;
	target: AntigravityCliTarget;
	version: string;
	releaseId: string;
	url: string;
	sha512: string;
	format: AntigravityReleaseFormat;
	executableName: "antigravity" | "agy.exe";
}

export const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SHA512_HEX_RE = /^[a-fA-F0-9]{128}$/;

function defaultFileExists(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function parseSemverForComparison(raw: string): { core: number[]; prerelease: string[] | null } {
	const withoutBuild = raw.split("+", 1)[0] ?? "";
	const dashIdx = withoutBuild.indexOf("-");
	const coreStr = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
	const preStr = dashIdx === -1 ? "" : withoutBuild.slice(dashIdx + 1);
	const core = coreStr.split(".").map(Number);
	const prerelease = preStr.length > 0 ? preStr.split(".") : null;
	return { core, prerelease };
}

export function compareSemver(a: string, b: string): number {
	const pa = parseSemverForComparison(a);
	const pb = parseSemverForComparison(b);
	const len = Math.max(pa.core.length, pb.core.length);
	for (let i = 0; i < len; i++) {
		const av = pa.core[i] ?? 0;
		const bv = pb.core[i] ?? 0;
		if (av !== bv) return av > bv ? 1 : -1;
	}
	if (!pa.prerelease && !pb.prerelease) return 0;
	if (pa.prerelease && !pb.prerelease) return -1;
	if (!pa.prerelease && pb.prerelease) return 1;

	const aPre = pa.prerelease!;
	const bPre = pb.prerelease!;
	const preLen = Math.min(aPre.length, bPre.length);
	for (let i = 0; i < preLen; i++) {
		const ai = aPre[i]!;
		const bi = bPre[i]!;
		if (ai === bi) continue;
		const aNum = /^\d+$/.test(ai);
		const bNum = /^\d+$/.test(bi);
		if (aNum && bNum) {
			const an = Number(ai);
			const bn = Number(bi);
			if (an !== bn) return an > bn ? 1 : -1;
		} else if (aNum) {
			return -1;
		} else if (bNum) {
			return 1;
		} else {
			return ai > bi ? 1 : -1;
		}
	}
	if (aPre.length !== bPre.length) {
		return aPre.length > bPre.length ? 1 : -1;
	}
	return 0;
}

export function isLinuxMusl(
	arch: string = process.arch,
	fileExists: (filePath: string) => boolean = defaultFileExists,
): boolean {
	if (arch === "x64") return fileExists("/lib/libc.musl-x86_64.so.1");
	if (arch === "arm64") return fileExists("/lib/libc.musl-aarch64.so.1");
	return false;
}

export function resolveAntigravityReleaseTarget(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	options: { fileExists?: (filePath: string) => boolean } = {},
): AntigravityReleaseTargetSpec | null {
	const fileExists = options.fileExists ?? defaultFileExists;
	const platformArch = `${platform}-${arch}`;

	if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
		const musl = isLinuxMusl(arch, fileExists);
		const assetCpu = arch === "x64" ? "x64" : "arm";
		const target: AntigravityCliTarget =
			arch === "x64"
				? musl
					? "linux_amd64_musl"
					: "linux_amd64"
				: musl
					? "linux_arm64_musl"
					: "linux_arm64";
		return {
			platformArch,
			target,
			folder: `linux-${assetCpu}${musl ? "-musl" : ""}`,
			assetOs: "linux",
			assetCpu,
			musl,
			format: "tar.gz",
			executableName: "antigravity",
		};
	}

	if (platform === "darwin" && (arch === "x64" || arch === "arm64")) {
		const assetCpu = arch === "x64" ? "x64" : "arm";
		return {
			platformArch,
			target: arch === "x64" ? "darwin_amd64" : "darwin_arm64",
			folder: `darwin-${assetCpu}`,
			assetOs: "mac",
			assetCpu,
			musl: false,
			format: "tar.gz",
			executableName: "antigravity",
		};
	}

	if (platform === "win32" && (arch === "x64" || arch === "arm64")) {
		const assetCpu = arch === "x64" ? "x64" : "arm";
		return {
			platformArch,
			target: arch === "x64" ? "windows_amd64" : "windows_arm64",
			folder: `windows-${assetCpu}`,
			assetOs: "windows",
			assetCpu,
			musl: false,
			format: "executable",
			executableName: "agy.exe",
		};
	}

	return null;
}

export function isAllowedAntigravityAssetUrl(
	rawUrl: string,
	version: string,
	spec: AntigravityReleaseTargetSpec,
): boolean {
	if (!STRICT_SEMVER_RE.test(version)) return false;
	if (/[?#]/.test(rawUrl) || rawUrl.includes("@")) return false;
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return false;
	}
	if (rawUrl !== parsed.href) return false;
	if (parsed.origin !== "https://storage.googleapis.com") return false;
	if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;

	const ext = spec.format === "tar.gz" ? "tar.gz" : "exe";
	const muslSuffix = spec.musl ? "_musl" : "";
	const filename = `cli_${spec.assetOs}_${spec.assetCpu}${muslSuffix}.${ext}`;
	const escapedVersion = version.replaceAll(".", "\\.");
	const escapedFolder = spec.folder.replaceAll("-", "\\-");
	const escapedFilename = filename.replaceAll(".", "\\.");
	const pathRe = new RegExp(
		`^/antigravity-public/antigravity-cli/${escapedVersion}-\\d+/${escapedFolder}/${escapedFilename}$`,
	);
	return pathRe.test(parsed.pathname);
}

export function validateAntigravityReleaseManifest(
	raw: unknown,
	spec: AntigravityReleaseTargetSpec,
): AntigravityReleaseManifest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("Invalid Antigravity release manifest payload.");
	}
	const record = raw as Record<string, unknown>;
	const version = typeof record.version === "string" ? record.version.trim() : "";
	if (!STRICT_SEMVER_RE.test(version)) {
		throw new Error(`Invalid Antigravity release version in manifest: ${JSON.stringify(record.version)}`);
	}
	if (compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
		throw new Error(
			`Antigravity release version ${version} is below minimum required version ${ANTIGRAVITY_MINIMUM_CLI_VERSION}.`,
		);
	}

	const rawSha512 = typeof record.sha512 === "string" ? record.sha512.trim() : "";
	if (!SHA512_HEX_RE.test(rawSha512)) {
		throw new Error("Invalid Antigravity release manifest sha512 checksum.");
	}
	const sha512 = rawSha512.toLowerCase();

	const url = typeof record.url === "string" ? record.url : "";
	if (!isAllowedAntigravityAssetUrl(url, version, spec)) {
		throw new Error(`Disallowed Antigravity release asset URL in manifest: ${url}`);
	}

	return {
		platformArch: spec.platformArch,
		target: spec.target,
		version,
		releaseId: sha512.slice(0, 64),
		url,
		sha512,
		format: spec.format,
		executableName: spec.executableName,
	};
}

export async function fetchAntigravityReleaseManifest(
	options: {
		platform?: NodeJS.Platform;
		arch?: string;
		fetchFn?: typeof fetch;
		signal?: AbortSignal;
		timeoutMs?: number;
		fileExists?: (filePath: string) => boolean;
	} = {},
): Promise<AntigravityReleaseManifest> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const spec = resolveAntigravityReleaseTarget(platform, arch, { fileExists: options.fileExists });
	if (!spec) {
		throw new Error(`No managed Antigravity runtime release is available for ${platform}-${arch}.`);
	}

	const fetchFn = options.fetchFn ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? ANTIGRAVITY_MANIFEST_TIMEOUT_MS;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

	const manifestUrl = `${ANTIGRAVITY_CLI_MANIFEST_BASE_URL}/${spec.target}.json`;
	const response = await fetchFn(manifestUrl, {
		signal,
		redirect: "error",
		headers: { Accept: "application/json" },
	});
	if (response.redirected || (response.status >= 300 && response.status < 400)) {
		throw new Error(
			`Failed fetching Antigravity release manifest (${spec.target}): redirects are not allowed (HTTP ${response.status}).`,
		);
	}
	if (response.url && response.url !== manifestUrl) {
		throw new Error(
			`Failed fetching Antigravity release manifest (${spec.target}): unexpected redirected URL ${response.url}.`,
		);
	}
	if (!response.ok) {
		throw new Error(`Failed fetching Antigravity release manifest (${spec.target}): HTTP ${response.status}.`);
	}
	const payload = (await response.json()) as unknown;
	return validateAntigravityReleaseManifest(payload, spec);
}
