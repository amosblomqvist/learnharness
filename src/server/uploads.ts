/**
 * Attachments for clients without local paths (browser, phone, desktop app
 * connected to a remote server). One raw request body becomes one file in the
 * learning data; its server path then enters the draft like any local path.
 * Uploads are kept: saved chats refer to them by path.
 *
 * The route skips Next's Proxy (it would buffer and truncate the body), so
 * this handler applies the same request policy itself before any other work.
 */
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import * as path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { PATHS } from "../../config.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE_MESSAGE } from "../../lib/upload-limits.ts";
import { apiRequestRefusal } from "./desktop-access.ts";

const MAX_NAME_BYTES = 200;

class UploadTooLargeError extends Error {}

/** A display name, never a path: separators and control characters go, and a
 * leading dot too (dotfiles such as .env are refused by the file tools). */
export function uploadFileName(raw: string | null): string {
	const cleaned = (raw ?? "").normalize("NFC")
		.replace(/[\x00-\x1f\x7f-\x9f/\\:*?"<>|`]/g, "_")
		.replace(/^[.\s]+|[.\s]+$/g, "");
	if (!cleaned) return "file";
	if (Buffer.byteLength(cleaned) <= MAX_NAME_BYTES) return cleaned;
	const extension = path.extname(cleaned).slice(0, 16);
	const stem = [...cleaned.slice(0, cleaned.length - path.extname(cleaned).length)];
	while (stem.length > 1 && Buffer.byteLength(stem.join("") + extension) > MAX_NAME_BYTES) stem.pop();
	return stem.join("") + extension;
}

export async function uploadResponse(
	request: Request,
	{ directory = PATHS.uploads, maxBytes = MAX_UPLOAD_BYTES, now = new Date() }: { directory?: string; maxBytes?: number; now?: Date } = {},
): Promise<Response> {
	const headers = { "Cache-Control": "no-store" };
	const refuse = (status: number, error: string) => Response.json({ error }, { status, headers });
	const refusal = apiRequestRefusal(request);
	if (refusal) return refuse(403, refusal);
	if (!request.body) return refuse(400, "The file is empty.");
	if (Number(request.headers.get("content-length")) > maxBytes) return refuse(413, UPLOAD_TOO_LARGE_MESSAGE);

	const folder = path.join(/* turbopackIgnore: true */ directory, `${now.toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}`);
	const file = path.join(/* turbopackIgnore: true */ folder, uploadFileName(new URL(request.url).searchParams.get("name")));
	let bytes = 0;
	const limit = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			bytes += chunk.byteLength;
			done(bytes > maxBytes ? new UploadTooLargeError() : null, chunk);
		},
	});
	try {
		await mkdir(folder, { recursive: true });
		await pipeline(Readable.fromWeb(request.body as NodeReadableStream), limit, createWriteStream(file, { flags: "wx" }), { signal: request.signal });
	} catch (error) {
		// Its own fresh folder: removing it can never touch another upload.
		await rm(folder, { recursive: true, force: true }).catch(() => undefined);
		if (error instanceof UploadTooLargeError) return refuse(413, UPLOAD_TOO_LARGE_MESSAGE);
		if (request.signal.aborted) return refuse(400, "The upload was cancelled.");
		console.error("[uploads] Could not save an attachment:", error);
		return refuse(500, "Could not save the file. Please try again.");
	}
	return Response.json({ path: file }, { headers });
}
