/** The browser's stand-in for `node:crypto`. src/core (shared with the server)
 * imports it for server-side id minting and coverage fingerprints; no client
 * code path calls them. Vite's default stub throws when the import is
 * evaluated in dev, which would abort the whole app, so alias it here
 * (vite.config.ts): randomBytes works over Web Crypto, createHash fails loudly. */
export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string } {
	const bytes = crypto.getRandomValues(new Uint8Array(size));
	return Object.assign(bytes, {
		toString: (encoding?: string) =>
			encoding === "hex" ? Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") : Uint8Array.prototype.toString.call(bytes),
	});
}

export function createHash(): never {
	throw new Error("createHash is server-only: not available in the browser");
}
