/**
 * POST /api/attachments: file and folder uploads from a browser.
 *
 * A browser `File` has no local path, so the paperclip and the drop zone send
 * the bytes here. The answer carries the absolute server paths to chip, and
 * the agent reads them like any other allowed source.
 *
 * Body: multipart/form-data
 *   files: one or more file parts
 *   paths: JSON string array, aligned with the file parts, holding each file's
 *          relative path (folder uploads). Optional, defaults to the filename.
 * Answer: { paths: string[], skipped: number } (+ an `error` when nothing landed).
 * A loose file answers with its own path, a folder with one directory path.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { apiRequestRefusal, ATTACHMENTS_DIR, safeRelativePath, writeUpload } from "@/src/server";
import { directoryReferencePath } from "@/src/core";
import { ATTACHMENT_TOO_BIG, ATTACHMENT_TOO_MANY, MAX_ATTACHMENT_BODY_BYTES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_FILES } from "@/lib/attachment-limits.ts";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const refuse = (error: string, status: number, skipped = 0) => Response.json({ paths: [], skipped, error }, { status });

function relativePaths(form: FormData): string[] {
	const raw = form.get("paths");
	if (typeof raw !== "string") return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? parsed.map((value) => (typeof value === "string" ? value : "")) : [];
	} catch {
		return [];
	}
}

export async function POST(request: Request) {
	// This exact route skips Proxy, which would cut large bodies short, so it
	// makes Proxy's access check itself before reading anything.
	const refusal = apiRequestRefusal(request);
	if (refusal) return Response.json({ error: refusal }, { status: 403, headers: { "Cache-Control": "no-store" } });

	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_ATTACHMENT_BODY_BYTES, request.signal);
	} catch (error) {
		return error instanceof FormBodyLimitError ? refuse(ATTACHMENT_TOO_BIG, 413) : refuse("Upload failed. Try again.", 400);
	}

	const files = form.getAll("files").filter((value): value is File => value instanceof File);
	if (files.length === 0) return refuse("No files in the request.", 400);
	if (files.length > MAX_ATTACHMENT_FILES) return refuse(ATTACHMENT_TOO_MANY, 413);
	if (files.reduce((total, file) => total + file.size, 0) > MAX_ATTACHMENT_BYTES) return refuse(ATTACHMENT_TOO_BIG, 413);

	const relatives = relativePaths(form);
	const dir = path.join(/* turbopackIgnore: true */ ATTACHMENTS_DIR, randomUUID());
	const paths = new Set<string>();
	let skipped = 0;
	for (const [index, file] of files.entries()) {
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (bytes.byteLength === 0) { skipped++; continue; }
			const relative = safeRelativePath(relatives[index] || file.name, `file-${index + 1}`);
			const written = writeUpload(dir, relative, bytes);
			const [top, ...rest] = relative.split("/");
			paths.add(rest.length > 0 ? directoryReferencePath(path.join(/* turbopackIgnore: true */ dir, top!)) : written);
		} catch {
			skipped++;
		}
	}
	if (paths.size === 0) {
		fs.rmSync(/* turbopackIgnore: true */ dir, { recursive: true, force: true });
		return refuse("No readable files to upload.", 400, skipped);
	}
	return Response.json({ paths: [...paths], skipped });
}
