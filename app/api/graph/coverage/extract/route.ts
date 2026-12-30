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
import { ModelsNotConfiguredError, modelsNotConfigured, ProviderKeyMissingError, providerKeyMissing } from "@/src/core";
import {
	extraction,
	ExtractionStageUnavailableError,
	formatExtractionError,
	getChat,
	readSettingsRecord,
	resolveChatRecord,
	admitRecordExtraction,
	chatDeletionReserved,
	deletionPendingResponse,
	stores,
	serverLocale,
	serverTranslateFor,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	// Locale seam: every refusal below is rendered in the learner's locale
	// at this boundary (the pure agent layer stays EN-default).
	const t = serverTranslateFor(serverLocale());
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: t("serverErrors.invalidJsonBody") }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: t("extractionErrors.bodyMustBeChatId") }, { status: 400 });
	}
	const chatId = (body as { chatId?: unknown }).chatId;
	if (typeof chatId !== "string" || chatId === "") {
		return Response.json({ error: t("extractionErrors.bodyMustBeChatId") }, { status: 400 });
	}
	const record = getChat(chatId);
	if (!record) {
		return Response.json({ error: t("serverErrors.unknownChat") }, { status: 404 });
	}
	if (chatDeletionReserved(chatId)) return deletionPendingResponse();
	if (record.kind === "practice") {
		return Response.json({ error: t("extractionErrors.practiceNoExtract") }, { status: 400 });
	}
	try {
		let canUseGraphRecord: ((chat: typeof record | null) => boolean) | undefined;
		let sessionSignal: AbortSignal | undefined;
		// Resolve plugin record targets before invoking the native graph pipeline.
		if (record.kind !== undefined && record.kind !== "teach") {
			const target = await resolveChatRecord(record);
			if (chatDeletionReserved(chatId)) return deletionPendingResponse();
			if (target.status === "unavailable" || (target.status === "graph" && target.isCurrent && !target.isCurrent(getChat(chatId)))) {
				return Response.json({ error: "This session's saved record is unavailable for extraction", code: "record-kind-unavailable", recordKindId: target.recordKindId }, { status: 409 });
			}
			if (target.status === "none") {
				return Response.json({ started: false }, { status: 200 });
			}
			if (target.status === "plugin") {
				const admission = admitRecordExtraction({ chatStore: stores.chatStore }, chatId, target, "manual");
				switch (admission.status) {
					case "started":
						void admission.done.catch((err: unknown) => {
							console.error(`[chat ${chatId}] manual record extraction failed:`, err);
						});
						return Response.json({ started: true }, { status: 202 });
					case "nothing": case "below-threshold":
						return Response.json({ started: false }, { status: 200 });
					case "missing":
						return Response.json({ error: "Unknown chat" }, { status: 404 });
					case "unavailable":
						return Response.json({ error: "This session's saved record is unavailable for extraction", code: "record-kind-unavailable", recordKindId: target.recordKindId }, { status: 409 });
					case "extraction-off":
						return Response.json({ error: `Extraction into ${target.label} is turned off`, code: "record-extraction-disabled", recordKindId: target.recordKindId }, { status: 409 });
					case "deletion_pending":
						return deletionPendingResponse();
					case "busy":
						return Response.json({ error: "An extraction run is already in flight for this session" }, { status: 409 });
					case "failed":
						return Response.json({ error: admission.error, code: "extraction-failed" }, { status: 503 });
				}
			}
			if (readSettingsRecord()?.graph?.enabled === false) {
				return Response.json({ error: "Extraction into the knowledge graph is turned off", code: "record-extraction-disabled", recordKindId: target.recordKindId }, { status: 409 });
			}
			canUseGraphRecord = (current) => target.isCurrent?.(current) !== false && readSettingsRecord()?.graph?.enabled !== false;
			sessionSignal = target.sessionSignal;
		}
		const started = await extraction.startExtraction(chatId, canUseGraphRecord, sessionSignal);
		if (started.status === "deletion_pending") return deletionPendingResponse();
		if (started.status === "already_running") {
			return Response.json({ error: t("extractionErrors.alreadyRunning") }, { status: 409 });
		}
		if (started.status === "not_found") {
			return Response.json({ error: t("serverErrors.unknownChat") }, { status: 404 });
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
		// Increment 4 (BYOK envelopes): the pure agent layer's typed errors
		// carry EN defaults; REGENERATE the refusal text in the learner's
		// locale at this boundary so no EN leak reaches the UI (`t` is the
		// handler-level locale seam).
		if (err instanceof ModelsNotConfiguredError) {
			return Response.json(modelsNotConfigured(err.envelope.missing, t), { status: 503 });
		}
		if (err instanceof ProviderKeyMissingError) {
			return Response.json(providerKeyMissing(err.envelope.provider, err.envelope.slots, t), { status: 503 });
		}
		if (err instanceof ExtractionStageUnavailableError) {
			// REGENERATE from the machine fields (provider) — the message
			// baked at construction time is the EN default. The code field
			// is pinned by tests/extraction-triggers-and-routes.test.ts.
			return Response.json({ error: formatExtractionError(err, t), code: "model_unavailable" }, { status: 503 });
		}
		console.error(`[chat ${chatId}] manual extraction failed to start:`, err);
		return Response.json({ error: formatExtractionError(err, t) }, { status: 503 });
	}
}