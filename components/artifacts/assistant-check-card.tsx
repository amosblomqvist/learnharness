"use client";

import { ClipboardCheckIcon } from "lucide-react";
import { ASSISTANT_REPAIR_LIMIT, type AssistantCheckView, type AssistantFinding } from "@/src/core";
import { MessageResponse } from "@/components/ai-elements/message";
import { MarkdownDisplayOnlyContext } from "@/components/md-blocks";
import { RenderFailureContext } from "@/components/render-failure-report";

/**
 * The teaching assistant's card: what it found when it checked a teacher
 * turn, shown under that turn. Never a message bubble.
 *
 * Render and presentation findings are the teacher's to redo, and the card
 * says where that stands: queued (with "Redo now" while an open question
 * holds the teacher's next turn back), done, or left to the learner once
 * automatic repairs ran out. Content findings are the learner's call:
 * "Send to teacher" puts them to the teacher as his own message.
 */

/** The findings "Send to teacher" carries: the content ones, plus the
 *  render and presentation ones when no automatic repair is coming. */
export function sendableFindings(check: Pick<AssistantCheckView, "findings" | "manual">): AssistantFinding[] {
	return check.findings.filter((finding) => finding.category === "content" || check.manual !== undefined);
}

const MANUAL_LINE: Record<NonNullable<AssistantCheckView["manual"]>, string> = {
	limit: `Still not displaying after ${ASSISTANT_REPAIR_LIMIT} automatic attempts.`,
	"background-off": "Automatic fixes are off for this connection.",
};

function Finding({ finding }: { finding: AssistantFinding }) {
	return (
		<li className="min-w-0">
			{finding.category === "render"
				? <p className="break-words">{finding.summary}</p>
				: <div className="break-words"><MessageResponse>{finding.summary}</MessageResponse></div>}
			<details className="mt-0.5">
				<summary className="cursor-pointer select-none font-ui text-xs text-muted-foreground">Details</summary>
				{/* A render diagnosis quotes TeX errors and source, where a stray `$`
				    would pair up as math: plain text. The rest is prose with
				    formulas: markdown, but quoted source stays source (nothing in a
				    card compiles or reports). */}
				{finding.category === "render"
					? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{finding.detail}</p>
					: <div className="mt-1 text-sm text-muted-foreground"><MessageResponse>{finding.detail}</MessageResponse></div>}
			</details>
		</li>
	);
}

export function AssistantCheckCard({ check, questionOpen, blocked, onRedoNow, onSend, onDismiss }: {
	check: AssistantCheckView;
	/** A builtin question is open: the queued note waits for its answer, and "Redo now" can pause it. */
	questionOpen: boolean;
	/** Why nothing can be sent to the teacher right now (null: it can). */
	blocked: string | null;
	onRedoNow: () => void;
	onSend: () => void;
	onDismiss: () => void;
}) {
	const display = check.findings.filter((finding) => finding.category !== "content");
	const content = check.findings.filter((finding) => finding.category === "content");
	const sendable = sendableFindings(check);
	const queued = check.repair === "queued";
	const button = "rounded-md border border-border px-2 py-1 font-ui text-xs font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";
	return (
		<RenderFailureContext.Provider value={null}>
		<MarkdownDisplayOnlyContext.Provider value={true}>
		<div data-testid="assistant-check-card" data-check-id={check.id} className="my-3 space-y-3 rounded-xl border bg-card p-4 text-sm">
			<div className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
				<ClipboardCheckIcon aria-hidden className="size-3.5" />
				<span>Teaching assistant</span>
			</div>
			{display.length > 0 && (
				<section data-testid="assistant-check-display" className="space-y-1.5">
					<p className="font-medium">{display.length === 1 ? "A part of this did not display correctly" : "Parts of this did not display correctly"}</p>
					<ul className="list-disc space-y-1.5 pl-5">{display.map((finding, index) => <Finding key={index} finding={finding} />)}</ul>
					<p data-testid="assistant-check-status" className="text-xs text-muted-foreground">
						{check.manual ? MANUAL_LINE[check.manual]
							: queued ? (questionOpen ? "The teacher will redo this once the open question is answered or skipped." : "The teacher will redo this.")
							: "The teacher was asked to redo this."}
					</p>
				</section>
			)}
			{content.length > 0 && (
				<section data-testid="assistant-check-content" className="space-y-1.5">
					<p className="font-medium">{content.length === 1 ? "Possible mistake" : "Possible mistakes"}</p>
					<ul className="list-disc space-y-1.5 pl-5">{content.map((finding, index) => <Finding key={index} finding={finding} />)}</ul>
				</section>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{queued && questionOpen && (
					<button type="button" data-testid="assistant-check-redo" className={button} disabled={blocked !== null} title={blocked ?? undefined} onClick={onRedoNow}>
						Redo now
					</button>
				)}
				{sendable.length > 0 && (check.sentAt
					? <span data-testid="assistant-check-sent" className="font-ui text-xs text-muted-foreground">Sent to teacher</span>
					: <button type="button" data-testid="assistant-check-send" className={button} disabled={blocked !== null} title={blocked ?? undefined} onClick={onSend}>
						Send to teacher
					</button>)}
				{!queued && (
					<button type="button" data-testid="assistant-check-dismiss" className={`${button} border-transparent text-muted-foreground`} onClick={onDismiss}>
						Dismiss
					</button>
				)}
				{blocked !== null && (queued && questionOpen || (sendable.length > 0 && !check.sentAt)) && (
					<span data-testid="assistant-check-blocked" className="font-ui text-xs text-muted-foreground">{blocked}</span>
				)}
			</div>
		</div>
		</MarkdownDisplayOnlyContext.Provider>
		</RenderFailureContext.Provider>
	);
}
