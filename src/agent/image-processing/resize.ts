// Ported from @earendil-works/pi-coding-agent 1.1.0, dist/utils/image-resize.js (MIT).
import path from "node:path";
import {
	IMAGE_RESIZE_WORKER_RESPONSE_TYPE,
	resizeImageInProcess,
	type ResizeImageWorkerResponse,
} from "./resize-core.mjs";
import { sharedWorkerPool } from "./worker-pool.ts";
import type { ModelImageResizeOptions, ResizedImage } from "./types.ts";

function isResizeImageWorkerResponse(value: unknown): value is ResizeImageWorkerResponse {
	return value !== null && typeof value === "object" && "type" in value && value.type === IMAGE_RESIZE_WORKER_RESPONSE_TYPE;
}

async function resizeImageInWorker(workerPath: string, inputBytes: Uint8Array, mimeType: string, options?: ModelImageResizeOptions): Promise<ResizedImage | null> {
	// Transfer a worker-owned copy so the caller's bytes remain intact.
	const inputBytesForWorker = new Uint8Array(inputBytes);
	const message = (await sharedWorkerPool(workerPath, { isReply: isResizeImageWorkerResponse }).run(
		{ inputBytes: inputBytesForWorker, mimeType, options },
		{ transfer: [inputBytesForWorker.buffer as ArrayBuffer] },
	)) as ResizeImageWorkerResponse;
	if ("error" in message) throw new Error(message.error);
	return message.result;
}

export async function resizeImage(inputBytes: Uint8Array, mimeType: string, options?: ModelImageResizeOptions): Promise<ResizedImage | null> {
	// Source-vs-runtime adaptation: Next bundles the TS orchestration, but traces
	// unbundled .mjs worker/core/EXIF/Photon resources at this cwd-relative path.
	// The packaged server's cwd is the standalone root. No Bun path is needed.
	const workerPath = path.join(process.cwd(), "src/agent/image-processing/resize-worker.mjs");
	try {
		return await resizeImageInWorker(workerPath, inputBytes, mimeType, options);
	} catch {
		return resizeImageInProcess(inputBytes, mimeType, options);
	}
}

export function formatDimensionNote(result: ResizedImage): string | undefined {
	if (!result.wasResized) return undefined;
	const scale = result.originalWidth / result.width;
	return `[Image: original ${result.originalWidth}x${result.originalHeight}, displayed at ${result.width}x${result.height}. Multiply coordinates by ${scale.toFixed(2)} to map to original image.]`;
}
