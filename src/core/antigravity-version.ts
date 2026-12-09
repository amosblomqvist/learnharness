// ACP agentInfo.version is a SemVer 2.0 value, not a CLI output line.
// Keep the parser browser-safe so the status reader validates the same value
// as the server. Do not trim, recognize prefixes, or extract substrings here.
export function parseAntigravityVersion(value: unknown): { parts: number[]; prerelease: boolean } | undefined {
	if (typeof value !== "string") return;
	const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
	if (!match || match[0] !== value) return;
	const parts = match.slice(1, 4).map(Number);
	if (!parts.every(Number.isSafeInteger)) return;
	// Numeric prerelease identifiers may not have leading zeroes; build
	// metadata has no such restriction and does not affect precedence.
	if (match[4]?.split(".").some(part => /^0\d+$/.test(part))) return;
	return { parts, prerelease: match[4] !== undefined };
}
