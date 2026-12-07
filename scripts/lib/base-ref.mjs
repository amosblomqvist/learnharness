import { execFileSync } from "node:child_process";

function tryGit(cwd, args) {
	try {
		const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		return out || null;
	} catch {
		return null;
	}
}

/**
 * Resolves the comparison base shared by check-ratchet, check-plugins and test-changed.
 * Always a merge-base with HEAD: an explicit ref (argument, else $LH_RATCHET_BASE), else
 * origin/dev, else dev. Returns { sha, label }, { error } for an explicit ref that does
 * not resolve, or null (after a warning) when no default base exists.
 *
 * @param {string} cwd
 * @param {{ explicit?: string | null, env?: Record<string, string | undefined>, tool?: string, warn?: (message: string) => void }} [options]
 * @returns {{ sha: string, label: string } | { error: string } | null}
 */
export function resolveBase(cwd, { explicit = null, env = process.env, tool = "base-ref", warn = console.warn } = {}) {
	const ref = explicit || env.LH_RATCHET_BASE || null;
	if (ref) {
		const sha = tryGit(cwd, ["merge-base", "HEAD", ref]);
		return sha ? { sha, label: `merge-base HEAD ${ref}` } : { error: `base ref does not resolve to a merge-base with HEAD: ${ref}` };
	}
	for (const candidate of ["origin/dev", "dev"]) {
		const sha = tryGit(cwd, ["merge-base", "HEAD", candidate]);
		if (sha) return { sha, label: `merge-base HEAD ${candidate}` };
	}
	warn(`${tool}: warning: no base found (no origin/dev or dev branch, no --base, no LH_RATCHET_BASE).`);
	return null;
}
