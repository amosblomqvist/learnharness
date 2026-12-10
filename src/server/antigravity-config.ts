import { execFileSync } from "node:child_process";
import * as path from "node:path";
import type { createAntigravityAuthManager } from "../agent/antigravity/auth.ts";
import { resolveAntigravityRuntimeSync } from "../agent/antigravity/installation.ts";
import { isAntigravityProfileSignedIn } from "../agent/antigravity/profile.ts";
import { settingsStore } from "../store/settings.ts";

export const ANTIGRAVITY_AUTH_KEY = Symbol.for("lh.antigravityAuth");

export function antigravityProviderSignedIn(): boolean {
	const g = globalThis as Record<symbol, ReturnType<typeof createAntigravityAuthManager> | undefined>;
	return !g[ANTIGRAVITY_AUTH_KEY]?.isSigningOut() && antigravitySignedIn();
}

/** Fresh admission state, not a process-wide cache. */
export function antigravityEnabled(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true;
}

export function antigravityBinaryPath(): string | undefined {
	const value = settingsStore.readSettings()?.antigravity?.binaryPath?.trim();
	return value || undefined;
}

export function antigravityDisableTelemetry(): boolean {
	return settingsStore.readSettings()?.antigravity?.disableTelemetry !== false;
}

export function antigravityAckContextPreloading(): boolean {
	return settingsStore.readSettings()?.antigravity?.ackContextPreloading === true;
}

export function antigravityAutoRetryEmptyResponses(): boolean {
	return settingsStore.readSettings()?.antigravity?.autoRetryEmptyResponses === true;
}

export function antigravityBackgroundAllowed(): boolean {
	const antigravity = settingsStore.readSettings()?.antigravity;
	return antigravity?.enabled === true && antigravity.allowBackgroundUse === true;
}

export function antigravityPluginInferenceAllowed(): boolean {
	const antigravity = settingsStore.readSettings()?.antigravity;
	return antigravity?.enabled === true && antigravity.allowPluginInference === true;
}

const KEYRING_CACHE_TTL_MS = 3_000;
let keyringCache: { systemRoot: string; signedIn: boolean; expiresAt: number } | null = null;

export function invalidateAntigravityKeyringCache(): void {
	keyringCache = null;
}

/** agy on Windows also authenticates from its shared OS credential store. */
export function antigravitySignedIn(): boolean {
	if (!antigravityEnabled()) return false;
	if (isAntigravityProfileSignedIn()) return true;
	if (process.platform !== "win32") return false;
	const runtime = resolveAntigravityRuntimeSync({ binaryPath: antigravityBinaryPath() });
	if (runtime?.kind !== "cli") return false;
	const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
	if (!systemRoot) return false;
	const now = Date.now();
	if (keyringCache && keyringCache.systemRoot === systemRoot && now < keyringCache.expiresAt) {
		return keyringCache.signedIn;
	}
	try {
		// cmdkey lists metadata only. The target header also appears when absent,
		// so require the credential entry itself, with its localized field label.
		const metadata = execFileSync(path.join(systemRoot, "System32", "cmdkey.exe"),
			["/list:gemini:antigravity"], { encoding: "utf8", windowsHide: true, timeout: 1500 });
		const signedIn = /^\s*[^:\r\n]+:\s*(?:LegacyGeneric:target=)?gemini:antigravity\s*$/m.test(metadata);
		keyringCache = { systemRoot, signedIn, expiresAt: now + KEYRING_CACHE_TTL_MS };
		return signedIn;
	} catch {
		return false;
	}
}
