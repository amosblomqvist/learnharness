"use client";

import { createContext, useContext } from "react";
import {
	RENDER_FAILURE_MAX_ERROR_CHARS,
	RENDER_FAILURE_MAX_PER_REPORT,
	RENDER_FAILURE_MAX_SOURCE_CHARS,
	renderFailureKey,
	type RenderFailure,
} from "@/src/core";

/**
 * Render-failure reporting: a diagram, formula or plugin code block renders
 * only here in the browser, so when one fails the server (and through it the
 * teaching assistant and the teacher) hears of it from this channel.
 *
 * The session view provides a reporter; the renderers call it. A leaf module
 * on purpose: the renderers sit under components/chat.tsx in the import
 * graph and must not import it back.
 */
export type ReportRenderFailure = (failure: RenderFailure) => void;

/** Null outside a session's transcript: previews, settings pages and cards
 *  that quote source do not report. */
export const RenderFailureContext = createContext<ReportRenderFailure | null>(null);

export function useRenderFailureReport(): ReportRenderFailure | null {
	return useContext(RenderFailureContext);
}

async function postFailures(chatId: string, failures: RenderFailure[]): Promise<void> {
	await fetch(`/api/chats/${encodeURIComponent(chatId)}/render-failures`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ failures }),
	});
}

/** The saved id of the message an element is drawn in, when the transcript
 *  marks it (the report's occurrence hint). */
export function sourceMessageIdOf(element: Element | null | undefined): string | undefined {
	return element?.closest("[data-source-message-id]")?.getAttribute("data-source-message-id") ?? undefined;
}

/** One session's reporter. A block in a message is reported once per page
 *  load (it re-renders many times); reports made close together go as one request.
 *  A failed request is dropped: the server ignores repeats anyway, and the
 *  next page load reports again. */
export function createRenderFailureReporter(
	chatId: string,
	opts: { post?: (chatId: string, failures: RenderFailure[]) => Promise<void>; delayMs?: number } = {},
): ReportRenderFailure {
	const post = opts.post ?? postFailures;
	const delayMs = opts.delayMs ?? 300;
	const seen = new Set<string>();
	let batch: RenderFailure[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flush = () => {
		timer = undefined;
		const sending = batch;
		batch = [];
		for (let i = 0; i < sending.length; i += RENDER_FAILURE_MAX_PER_REPORT) {
			void post(chatId, sending.slice(i, i + RENDER_FAILURE_MAX_PER_REPORT)).catch(() => undefined);
		}
	};
	return (failure) => {
		const source = failure.source;
		const error = failure.error.trim().slice(0, RENDER_FAILURE_MAX_ERROR_CHARS);
		if (!source.trim() || !error || source.length > RENDER_FAILURE_MAX_SOURCE_CHARS) return;
		// The same source in another message is another occurrence.
		const key = `${failure.messageId ?? ""}|${renderFailureKey(failure)}`;
		if (seen.has(key)) return;
		seen.add(key);
		batch.push({ kind: failure.kind, ...(failure.language ? { language: failure.language } : {}), source, error, ...(failure.messageId ? { messageId: failure.messageId } : {}) });
		timer ??= setTimeout(flush, delayMs);
	};
}
