import type { StorageHealthSnapshot } from "../core/storage-health.ts";
import {
	CorruptStoreError,
	DataDirectoryLockError,
	acquireDataDirectoryLock,
	dismissStorageIncident,
	getStorageHealthSnapshot,
	resetStorageHealthForTests,
} from "../store/storage-safety.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_BODY_BYTES = 4_096;

export { CorruptStoreError, DataDirectoryLockError, resetStorageHealthForTests };

export function acquireServerDataLock(dataDir?: string, options?: { force?: boolean }) {
	return acquireDataDirectoryLock(dataDir, options);
}

export function getStorageHealth(): StorageHealthSnapshot {
	return getStorageHealthSnapshot();
}

export function dismissStorageHealth(id?: string): StorageHealthSnapshot {
	dismissStorageIncident(id);
	return getStorageHealthSnapshot();
}

export function storageHealthGetResponse(): Response {
	return Response.json(getStorageHealth(), { headers: NO_STORE_HEADERS });
}

export async function storageHealthPostResponse(request: Request): Promise<Response> {
	let body: unknown;
	try {
		body = await readBoundedJson(request, MAX_BODY_BYTES);
	} catch (error) {
		const status = error instanceof CustomBodyLimitError ? 413 : 400;
		const message = error instanceof CustomBodyLimitError ? "Request too large." : "Invalid JSON body";
		return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE_HEADERS });
	}
	const raw = body as { op?: unknown; id?: unknown };
	if (raw.op !== "dismiss") {
		return Response.json({ error: "Unknown storage health action." }, { status: 400, headers: NO_STORE_HEADERS });
	}
	if (raw.id !== undefined && typeof raw.id !== "string") {
		return Response.json({ error: "id must be a string" }, { status: 400, headers: NO_STORE_HEADERS });
	}
	return Response.json(dismissStorageHealth(raw.id), { headers: NO_STORE_HEADERS });
}
