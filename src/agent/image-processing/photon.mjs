// Adapted from @earendil-works/pi-coding-agent 1.1.0, dist/utils/photon.js (MIT).
// Under Node/Electron Photon loads its colocated WASM normally. In the native
// macOS app's Bun executable, photon_rs.js would read the WASM from the build
// machine's path (Bun bakes __dirname in): native/bun/photon-wasm.mjs embeds
// the file and sets globalThis.__lhPhotonWasm, and the read is redirected there
// for the one synchronous import below.
import fs from "node:fs";
let photonModule = null;
let loadPromise = null;

export async function loadPhoton() {
	if (photonModule) return photonModule;
	if (loadPromise) return loadPromise;
	loadPromise = (async () => {
		try {
			const embedded = globalThis.__lhPhotonWasm;
			const readFileSync = fs.readFileSync;
			if (embedded)
				fs.readFileSync = (file, ...rest) => readFileSync(String(file).endsWith("photon_rs_bg.wasm") ? embedded : file, ...rest);
			try {
				photonModule = await import("@silvia-odwyer/photon-node");
			} finally {
				fs.readFileSync = readFileSync;
			}
			return photonModule;
		} catch {
			photonModule = null;
			return photonModule;
		}
	})();
	return loadPromise;
}
