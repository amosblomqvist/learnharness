/** Shared provenance only: no credential-store reads in the agent layer. */
interface AuthBoot {
	/** Names owned by the original launch environment. */
	realEnv: Set<string>;
	/** Names reflected into process.env by LearnHarness's key store. */
	fillGap: Set<string>;
}
const BOOT_KEY = Symbol.for("lh.authBoot");

export function authEnvRecord(): AuthBoot {
	const g = globalThis as Record<symbol, AuthBoot | undefined>;
	if (!g[BOOT_KEY]) g[BOOT_KEY] = { realEnv: new Set(), fillGap: new Set() };
	return g[BOOT_KEY];
}

/** External CLIs own their authentication. Never pass LearnHarness-only injections. */
export function externalCliEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
	const result = { ...env };
	const { realEnv, fillGap } = authEnvRecord();
	const keysToDelete = new Set<string>(["LH_DESKTOP_API_SECRET", "LH_DESKTOP_SERVER"]);
	for (const name of fillGap) {
		if (!realEnv.has(name)) keysToDelete.add(name);
	}
	if (platform === "win32") {
		const lowerDelete = new Set(Array.from(keysToDelete, (k) => k.toLowerCase()));
		for (const existing of Object.keys(result)) {
			if (lowerDelete.has(existing.toLowerCase())) delete result[existing];
		}
	} else {
		for (const name of keysToDelete) {
			delete result[name];
		}
	}
	return result;
}
