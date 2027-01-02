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
export function externalCliEnv(env: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
	const result = { ...env } as NodeJS.ProcessEnv;
	const { realEnv, fillGap } = authEnvRecord();
	// The per-launch desktop API capability is for the trusted window only
	// (same rule as the browser-service helper's spawn env). Also strip
	// Electron child-process flags so external CLIs do not inherit them.
	const deleteUpper = new Set<string>([
		"LH_DESKTOP_API_SECRET",
		"LH_DESKTOP_SERVER",
		"ELECTRON_RUN_AS_NODE",
		"CHROME_CRASHPAD_PIPE_NAME",
	]);
	if (process.platform === "win32") {
		const realUpper = new Set<string>();
		for (const name of realEnv) realUpper.add(name.toUpperCase());
		for (const name of fillGap) {
			const upper = name.toUpperCase();
			if (!realUpper.has(upper)) deleteUpper.add(upper);
		}
	} else {
		for (const name of fillGap) {
			if (!realEnv.has(name)) delete result[name];
		}
	}
	for (const key of Object.keys(result)) {
		if (deleteUpper.has(key.toUpperCase())) delete result[key];
	}
	return result;
}
