"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { JobsContext } from "@/components/jobs-context";
import { useSessionMermaid } from "@/components/session-overlay";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { SvgImage } from "@/components/artifacts/svg-image";
import { imageSvgDocument } from "@/components/artifacts/image-card";
import { useImageSnapshot } from "@/components/artifacts/use-image-snapshot";
import {
	embedLearnerImage,
	readQuestionAttachments,
	type QuestionAttachment,
	type QuestionAttachmentRecords,
	type ResolvedQuestionAttachment,
	type VisualResult,
} from "@/src/core";

/**
 * Question attachments on the client (owner design 2026-12-02): the items
 * a question carries beside it — in the dock band's flank while it is asked
 * (or above the card when the flank is too narrow), and above the question
 * text in its answered card. Text renders from the call args; image/pdf from
 * the session's resolved snapshots; visual from the jobs feed.
 */

export const QuestionAttachmentRecordsContext = createContext<QuestionAttachmentRecords>({});

/** The session's resolved attachments: fetched on mount, on
 *  question-attachments-changed, and on channel resync. */
export function useQuestionAttachmentRecords(chatId: string): QuestionAttachmentRecords {
	const [records, setRecords] = useState<QuestionAttachmentRecords>({});
	const serial = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++serial.current;
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/question-attachments`, { cache: "no-store" });
			if (!response.ok) return;
			const payload = await response.json() as { records?: QuestionAttachmentRecords };
			if (request === serial.current) setRecords(payload.records ?? {});
		} catch { /* the next change or resync retries */ }
	}, [chatId]);
	useEffect(() => { void refresh(); }, [refresh]);
	useServerEvent("question-attachments-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerResync(() => { void refresh(); });
	return records;
}

/** Whether a question call carries attachments worth a layout slot. */
export function hasQuestionAttachments(input: unknown): boolean {
	return readQuestionAttachments(input).attachments.length > 0;
}

export function QuestionAttachmentList({
	toolCallId,
	input,
	variant,
	sourceMessageId,
}: {
	toolCallId: string;
	input: unknown;
	/** flank: beside the dock (fills the flank's height); inline: above the
	 *  card in the dock (height-capped); answered: inside the answered card. */
	variant: "flank" | "inline" | "answered";
	/** The answered card only: the material becomes citable text of this tutor message. */
	sourceMessageId?: string;
}) {
	const { attachments } = readQuestionAttachments(input);
	const records = useContext(QuestionAttachmentRecordsContext);
	if (attachments.length === 0) return null;
	const resolved = records[toolCallId] ?? [];
	const figureClass =
		variant === "flank" ? "max-h-[60vh]" : variant === "inline" ? "max-h-[33vh]" : "max-h-[50vh]";
	return (
		<div
			data-testid={`question-attachments-${variant}`}
			data-source-message-id={sourceMessageId}
			className={
				variant === "flank"
					// max-w-full: the flank aligns items to one edge, so without a
					// cap the list takes the figure's natural width and spills past
					// the flank (under the sidebar); capped, the figure scales down.
					? "flex max-h-full min-w-0 max-w-full flex-col gap-3 overflow-y-auto"
					: variant === "inline"
						? "mb-2 flex max-h-[33vh] flex-col gap-3 overflow-y-auto rounded-2xl border bg-card/60 p-3"
						: "mb-3 flex flex-col gap-3"
			}
		>
			{attachments.map((item, index) => (
				<AttachmentItem key={index} item={item} resolved={resolved.find((r) => r.index === index)} figureClass={figureClass} />
			))}
		</div>
	);
}

function AttachmentItem({ item, resolved, figureClass }: { item: QuestionAttachment; resolved?: ResolvedQuestionAttachment; figureClass: string }) {
	if ("text" in item) {
		return (
			<div className="text-sm" data-testid="question-attachment-text">
				<ToolContentResponse>{item.text}</ToolContentResponse>
			</div>
		);
	}
	if ("visual" in item) return <VisualAttachment jobId={item.visual} caption={item.caption} figureClass={figureClass} />;
	const note = "pdf" in item && resolved?.crop === "running"
		? "Cropping the figure…"
		: "pdf" in item && resolved?.crop === "failed"
			? "Couldn't crop the figure — showing the whole page."
			: undefined;
	return <SnapshotAttachment resolved={resolved} caption={item.caption} note={note} figureClass={figureClass} />;
}

function Caption({ caption, note }: { caption?: string; note?: string }) {
	if (!caption && !note) return null;
	return (
		<div className="mt-1 text-xs text-muted-foreground">
			{caption}
			{caption && note ? " · " : ""}
			{note && <span className="italic">{note}</span>}
		</div>
	);
}

function Placeholder({ text }: { text: string }) {
	return <div className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground" role="status">{text}</div>;
}

function SnapshotAttachment({ resolved, caption, note, figureClass }: { resolved?: ResolvedQuestionAttachment; caption?: string; note?: string; figureClass: string }) {
	const snapshot = useImageSnapshot(resolved?.snapshotId);
	const overlay = useSessionMermaid();
	if (!resolved || !snapshot.image) {
		return (
			<figure data-testid="question-attachment-image">
				<Placeholder text={snapshot.failed ? "The image could not be loaded." : "Loading image…"} />
				<Caption caption={caption} note={note} />
			</figure>
		);
	}
	const image = snapshot.image;
	return (
		<figure data-testid="question-attachment-image">
			<button
				type="button"
				className="block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg bg-white"
				onClick={() => overlay?.openFigure(imageSvgDocument(image), false)}
				aria-label="Open the figure large"
			>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					src={`data:${image.mimeType};base64,${image.data}`}
					alt={caption ?? "Figure"}
					width={image.width}
					height={image.height}
					draggable={false}
					className={`block h-auto w-auto max-w-full ${figureClass}`}
				/>
			</button>
			<Caption caption={caption} note={note} />
		</figure>
	);
}

function VisualAttachment({ jobId, caption, figureClass }: { jobId: string; caption?: string; figureClass: string }) {
	const job = useContext(JobsContext).find((j) => j.id === jobId);
	const result = job?.status === "done" ? (job.result as VisualResult | undefined) : undefined;
	const snapshot = useImageSnapshot(result?.image?.snapshotId);
	const overlay = useSessionMermaid();
	if (!job || job.status === "running") return <figure data-testid="question-attachment-visual"><Placeholder text="Drawing the figure…" /><Caption caption={caption} /></figure>;
	if (!result || typeof result.svg !== "string" || result.svg.length === 0) {
		return <figure data-testid="question-attachment-visual"><Placeholder text="The figure could not be drawn." /><Caption caption={caption} /></figure>;
	}
	if (result.image && !snapshot.image) {
		return <figure data-testid="question-attachment-visual"><Placeholder text={snapshot.failed ? "The image could not be loaded." : "Loading image…"} /><Caption caption={caption} /></figure>;
	}
	const svg = result.image && snapshot.image ? embedLearnerImage(result.svg, snapshot.image) : result.svg;
	return (
		<figure data-testid="question-attachment-visual">
			<button
				type="button"
				className="block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg bg-white"
				onClick={() => overlay?.openFigure(svg, false)}
				aria-label="Open the figure large"
			>
				<SvgImage svg={svg} className={`block h-auto w-auto max-w-full ${figureClass}`} />
			</button>
			<Caption caption={caption} />
		</figure>
	);
}
