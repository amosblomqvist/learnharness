/** The native macOS app runs the server from one Bun executable (`bun build
 * --compile`, see scripts/build-native-macos.mjs). There, the worker scripts
 * are embedded entry points, not files beside the payload. Everywhere else
 * (Electron, npm start, tests) this module changes nothing. */
import path from "node:path";

type BunGlobal = { isStandaloneExecutable?: boolean };

/** True only inside a compiled Bun executable. */
export const bunStandalone: boolean = Boolean((globalThis as { Bun?: BunGlobal }).Bun?.isStandaloneExecutable);

/** The worker for `new Worker()`: native/bun/<name> embedded in the Bun
 * executable (it installs the Photon WASM hook first), else the unbundled
 * src/agent/image-processing/<name> under the payload's working directory. */
export function imageWorkerPath(name: string): string {
	return bunStandalone ? `./native/bun/${name}` : path.join(process.cwd(), "src", "agent", "image-processing", name);
}
