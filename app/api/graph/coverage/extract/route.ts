/**
 * POST /api/graph/coverage/extract — the manual extraction affordance
 * (vision-extraction-coverage.md): run the pipeline over ONE session's
 * uncovered content, whatever its size — the user's answer to an aborted
 * run, a pipeline error, or a session that went dormant under the chunk
 * budget. Admission checks readiness before acknowledging 202; 409 means
 * already running, 200 means no work started, and readiness refusals return
 * 503. Once admitted, the same pipeline used by the automatic trigger
 * checkpoints coverage per successful batch; later failures are reflected
 * in session coverage.
 */
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import {
	extraction,
	ExtractionStageUnavailableError,
	formatExtractionError,
	getChat,
	isChatExtractionRunning,
	pluginRecordExtractionEnabled,
	resolveChatRecord,
	runRecordExtraction,
	stores,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Body must be {chatId: string}" }, { status: 400 });
	}
	const chatId = (body as { chatId?: unknown }).chatId;
	if (typeof chatId !== "string" || chatId === "") {
		return Response.json({ error: "Body must be {chatId: string}" }, { status: 400 });
	}
	const record = getChat(chatId);
	if (!record) {
		return Response.json({ error: "Unknown chat" }, { status: 404 });
	}
	if (record.kind === "practice") {
		return Response.json({ error: "Practice sessions do not extract into the knowledge graph." }, { status: 400 });
	}
	try {
		// Resolve plugin record targets before invoking the native graph pipeline.
		if (record.kind !== undefined && record.kind !== "teach") {
			const target = await resolveChatRecord(record.kind);
			if (target.status === "unavailable") {
				return Response.json({ error: "The plugin that owns this session's record is disabled or not installed", code: "record-kind-unavailable", recordKindId: target.recordKindId }, { status: 409 });
			}
			if (target.status === "none") {
				return Response.json({ started: false }, { status: 200 });
			}
			if (target.status === "plugin") {
				if (!pluginRecordExtractionEnabled(target.recordKindId)) {
					return Response.json({ error: `Extraction into ${target.label} is turned off`, code: "record-extraction-disabled", recordKindId: target.recordKindId }, { status: 409 });
				}
				if (isChatExtractionRunning(chatId)) {
					return Response.json({ error: "An extraction run is already in flight for this session" }, { status: 409 });
				}
				const done = runRecordExtraction({ chatStore: stores.chatStore }, chatId, target, "manual");
				void done.catch((err: unknown) => {
					console.error(`[chat ${chatId}] manual record extraction failed:`, err);
				});
				return Response.json({ started: true }, { status: 202 });
			}
		}
		const started = await extraction.startExtraction(chatId);
		if (started.status === "already_running") {
			return Response.json({ error: "An extraction run is already in flight for this session" }, { status: 409 });
		}
		if (started.status === "not_found") {
			return Response.json({ error: "Unknown chat" }, { status: 404 });
		}
		if (started.status === "nothing_uncovered" || started.status === "cancelled") {
			return Response.json({ started: false }, { status: 200 });
		}
		// Fire-and-forget after admission. Coverage now reflects the running
		// job, or its terminal state if it completed before this response.
		void started.done.catch((err: unknown) => {
			console.error(`[chat ${chatId}] manual extraction failed:`, err);
		});
		return Response.json({ started: true }, { status: 202 });
	} catch (err: unknown) {
		if (err instanceof ModelsNotConfiguredError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof ExtractionStageUnavailableError) {
			return Response.json({ error: err.message, code: "model_unavailable" }, { status: 503 });
		}
		console.error(`[chat ${chatId}] manual extraction failed to start:`, err);
		return Response.json({ error: formatExtractionError(err) }, { status: 503 });
	}
}