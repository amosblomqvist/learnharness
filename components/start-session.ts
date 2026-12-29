import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import { ClipboardImageDraft } from "./clipboard-images";
import { graphSelectionOverflow, type SessionGraphPick } from "@/src/core";

/** Only display selection errors we recognize. Other failures keep the
 *  normal retry message and the composer's pending draft. */
export class GraphSelectionError extends Error {}

interface SessionCreation {
	title: string;
	/** practice, or a plugin session kind's full id (stage C). */
	kind?: "practice" | `${string}:${string}`;
	graphContext?: { propositions: readonly SessionGraphPick[] };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string, files: readonly File[] = [], signal?: AbortSignal): Promise<string> {
		signal?.throwIfAborted();
		const overflow = graphSelectionOverflow(body.graphContext?.propositions.length ?? 0);
		if (overflow) throw new GraphSelectionError(overflow);
		const identity = JSON.stringify([body, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const res = await fetchLike("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal,
			});
			if (!res.ok) {
				if (body.graphContext && (res.status === 409 || res.status === 400)) {
					const failure = await res.json().catch(() => null);
					if (failure?.code === "graph-selection-stale" || failure?.code === "graph-selection-invalid") {
						throw new GraphSelectionError("The selection changed. Reopen the picker and update your nodes. Your draft is still here.");
					}
				}
				throw new Error(OPENING_PROMPT_FAILURE);
			}
			const result = await res.json() as { id?: unknown };
			// The server may finish creation after the caller has left. It no
			// longer owns a handoff, even if the late response was successful.
			signal?.throwIfAborted();
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
		}
		// The source keeps its own draft on creation/storage failure. The
		// destination owns this opening snapshot across the client navigation.
		const imageDraft = files.length ? new ClipboardImageDraft() : undefined;
		imageDraft?.add(files);
		if (!stashOpeningPrompt(this.created.id, body.title, false, imageDraft)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
