"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DumbbellIcon } from "lucide-react";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { PathText } from "@/components/file-path-chip";
import { SessionStarter } from "@/components/start-session";
import { useProject } from "@/components/project-context";
import { parseOfferPracticeDetails, practiceOpeningMessage, type ArtifactPartProps, type OfferPracticeDetails } from "@/src/core";

/** Create the practice session through the same path as the new-session
 *  draft (POST /api/chats kind:'practice', the opening prompt stashed) and
 *  return its /chat/<id> target. A fresh starter per call: the card keeps
 *  no state, so every click makes another session. Throws on failure.
 *  `projectId` is the offering session's project (P17), so the practice
 *  joins the project its lesson belongs to. */
export async function startPracticeSession(details: OfferPracticeDetails, fetchLike: typeof fetch, projectId?: string): Promise<string> {
	return new SessionStarter().start({ title: practiceOpeningMessage(details), kind: "practice", ...(projectId ? { projectId } : {}) }, fetchLike);
}

/**
 * The offer_practice card: the teacher's offer of a separate practice
 * session. Renders only a settled, valid offer (an errored or malformed
 * call shows nothing). Nothing is persisted: the button creates a session
 * on every click.
 */
export function PracticeOfferCard({ part }: ArtifactPartProps) {
	const details = part.state === "output-available" ? parseOfferPracticeDetails(part.output) : undefined;
	if (!details) return null;
	return <PracticeOfferView details={details} />;
}

/** The card itself (the router lives here, so the parse above stays pure). */
export function PracticeOfferView({ details }: { details: OfferPracticeDetails }) {
	const router = useRouter();
	// The card is only visible inside its own session, and opening a session
	// makes its project current (P3), so the current project is the offering
	// session's project.
	const { current: projectId } = useProject();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);

	const start = () => {
		if (busy) return;
		setBusy(true);
		setFailed(false);
		startPracticeSession(details, fetch, projectId)
			.then((target) => { router.push(target); setBusy(false); })
			.catch(() => { setBusy(false); setFailed(true); });
	};

	return (
		<div data-testid="practice-offer-card" className="my-3 rounded-xl border bg-card/60 p-3">
			<div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				<DumbbellIcon aria-hidden="true" className="size-3.5 text-primary" />
				<span>Practice</span>
			</div>
			<p className="text-sm font-medium">{details.topic}</p>
			{details.nodes.length > 0 && (
				<div className="mt-2 flex flex-wrap gap-1.5">
					{details.nodes.map((n) => (
						<span key={n.id} data-testid="practice-offer-node" className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{n.title}</span>
					))}
				</div>
			)}
			{details.materials.length > 0 && (
				<div data-testid="practice-offer-materials" className="mt-2 flex flex-col gap-0.5 text-xs text-muted-foreground">
					{details.materials.map((m) => <span key={m}><PathText text={m} /></span>)}
				</div>
			)}
			<details className="mt-2">
				<summary className="cursor-pointer text-xs text-muted-foreground">Opening message</summary>
				<p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{practiceOpeningMessage(details)}</p>
			</details>
			<div className="mt-3 flex items-center gap-3">
				<button
					type="button"
					data-testid="practice-offer-start"
					disabled={busy}
					onClick={start}
					className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-opacity enabled:hover:opacity-90 disabled:opacity-60"
				>
					{busy ? "Starting…" : "Start practice"}
				</button>
				{failed && <span role="alert" className="text-xs text-error">{OPENING_PROMPT_FAILURE}</span>}
			</div>
		</div>
	);
}
