import type { Api, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";

/** Managed ACP tasks own the complete native agent loop. Any accidental
 * use as an ordinary Pi stream fails without starting the external CLI. */
export const rejectAntigravityStream: StreamFunction<Api, SimpleStreamOptions> = (model, _context, options) => lazyStream(model, async () => {
	throw new Error("Antigravity is available only through managed native ACP tasks, not raw model inference.");
}, undefined, options?.signal);
