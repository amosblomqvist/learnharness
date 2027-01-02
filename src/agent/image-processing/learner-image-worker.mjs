// Learner-image normalization runs off the server thread and is terminable on abort.
// Re-encoding removes source metadata and bakes orientation before storage/model use.
import { parentPort } from "node:worker_threads";
import { resizeImageInProcess } from "./resize-core.mjs";

const LEARNER_OPTIONS = { maxWidth: 1600, maxHeight: 1600, maxBytes: 1024 * 1024, forceReencode: true };

let queue = Promise.resolve();
parentPort.on("message", ({ bytes }) => {
	queue = queue.then(async () => {
		try {
			const result = await resizeImageInProcess(bytes, "image/png", LEARNER_OPTIONS);
			if (!result) throw new Error("Could not normalize image to an embeddable size");
			parentPort.postMessage({ result });
		} catch (error) {
			parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
		}
	});
});
