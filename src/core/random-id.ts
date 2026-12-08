/**
 * Random hex for ids minted in the browser. Uses crypto.getRandomValues, not
 * crypto.randomUUID: browsers expose randomUUID only in secure contexts
 * (https, localhost). Opened over plain http from another device
 * (`-H 0.0.0.0`, see docs/development.md), randomUUID is undefined and every
 * send threw before posting. getRandomValues has no such restriction.
 */
export function randomHex(bytes: number): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}
