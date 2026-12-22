import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE_MESSAGE } from "@/lib/upload-limits";

/** The desktop app on its own server attaches original paths. Everywhere else
 * (browser, phone, desktop app on a remote server) files are uploaded. */
export function hasLocalPaths(): boolean {
	return typeof window !== "undefined" && Boolean(window.lh?.getPathForFile);
}

/** Uploads one after another and returns the server paths. A failed file never
 * discards the others; `error` describes the first failure. */
export async function uploadFiles(files: readonly File[], onProgress: (message: string) => void): Promise<{ paths: string[]; error: string }> {
	const paths: string[] = [];
	let error = "";
	for (const [index, file] of files.entries()) {
		onProgress(files.length === 1 ? `Uploading ${file.name}…` : `Uploading ${index + 1} of ${files.length}…`);
		try {
			if (file.size > MAX_UPLOAD_BYTES) throw new Error(UPLOAD_TOO_LARGE_MESSAGE);
			const response = await fetch(`/api/uploads?name=${encodeURIComponent(file.name)}`, {
				method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
			});
			const result = await response.json().catch(() => null) as { path?: unknown; error?: unknown } | null;
			if (!response.ok || typeof result?.path !== "string") {
				throw new Error(typeof result?.error === "string" ? result.error : "Upload failed. Please try again.");
			}
			paths.push(result.path);
		} catch (cause) {
			const reason = cause instanceof TypeError ? "Could not reach the server." : (cause as Error).message;
			error ||= `${file.name}: ${reason}`;
		}
	}
	return { paths, error };
}
