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

/** Remove every var the key store reflected into `env` (the fill-gap set),
 *  never a real launch-env var. Used when the active workspace (and thus
 *  the active auth file) changes: the old workspace's keys must stop
 *  being visible before the new file's are applied. */
export function clearFillGapEnvVars(env: NodeJS.ProcessEnv = process.env): void {
	const { realEnv, fillGap } = authEnvRecord();
	for (const name of [...fillGap]) {
		if (!realEnv.has(name)) delete env[name];
		fillGap.delete(name);
	}
}

/** Clear the previously applied fill-gap reflection, then run `apply` to
 *  re-apply from the current store. The apply half lives with the store
 *  (src/server/keys.ts reads the active auth file); this half owns only
 *  the provenance bookkeeping. */
export function reloadAuthEnv(apply: () => void = () => {}, env: NodeJS.ProcessEnv = process.env): void {
	clearFillGapEnvVars(env);
	apply();
}

/** External CLIs own their authentication. Never pass LearnHarness-only injections. */
export function externalCliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const result = { ...env };
	const { realEnv, fillGap } = authEnvRecord();
	for (const name of fillGap) {
		if (!realEnv.has(name)) delete result[name];
	}
	// The per-launch desktop API capability is for the trusted window only
	// (same rule as the browser-service helper's spawn env).
	delete result.LH_DESKTOP_API_SECRET;
	delete result.LH_DESKTOP_SERVER;
	return result;
}
