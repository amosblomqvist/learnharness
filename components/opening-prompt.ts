import type { ClipboardImageDraft } from "./clipboard-images";

/**
 * Same-tab handover of the opening draft. Keep text off the URL and image
 * bytes out of sessionStorage. The latter is a text-only recovery fallback:
 * if the document reloads, it must never auto-send without its attachments.
 */
export const OPENING_PROMPT_FAILURE = "Couldn’t open the session. Your message is still here. Try sending again.";

export interface OpeningPrompt {
	text: string;
	/** Written BEFORE sending. A later mount restores a draft, never reposts. */
	attempted: boolean;
	imageDraft?: ClipboardImageDraft;
}

const imageHandoffs = new Map<string, OpeningPrompt>();
const keyFor = (id: string) => `lh.openingPrompt.${id}`;

export function stashOpeningPrompt(id: string, text: string, attempted = false, imageDraft?: ClipboardImageDraft): boolean {
	try {
		// The fallback keeps the existing format and restores text for an
		// explicit retry after a reload; it cannot replay an incomplete draft.
		const storage = globalThis.sessionStorage;
		if (imageDraft && !text) {
			storage.removeItem(keyFor(id));
			if (storage.getItem(keyFor(id)) !== null) return false;
		} else {
			const value = JSON.stringify({ text, attempted: attempted || !!imageDraft });
			storage.setItem(keyFor(id), value);
			if (storage.getItem(keyFor(id)) !== value) return false;
		}
		if (imageDraft) imageHandoffs.set(id, { text, attempted, imageDraft });
		else imageHandoffs.delete(id);
		return true;
	} catch {
		return false;
	}
}

export function readOpeningPromptEntry(id: string): OpeningPrompt | undefined {
	const handoff = imageHandoffs.get(id);
	if (handoff) return handoff;
	try {
		const value = globalThis.sessionStorage.getItem(keyFor(id));
		if (!value) return undefined;
		try {
			const entry: unknown = JSON.parse(value);
			if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string" &&
				entry.text.length > 0 && "attempted" in entry && typeof entry.attempted === "boolean") {
				return { text: entry.text, attempted: entry.attempted };
			}
		} catch { /* Old raw-text stashes have no proof that sending never began. */ }
		return { text: value, attempted: true };
	} catch {
		return undefined;
	}
}

export function readOpeningPrompt(id: string): string | undefined {
	return readOpeningPromptEntry(id)?.text;
}

export function clearOpeningPrompt(id: string): boolean {
	imageHandoffs.delete(id);
	try {
		globalThis.sessionStorage.removeItem(keyFor(id));
		return true;
	} catch {
		// Canonical conversation/acknowledgment remains the truth. A later
		// mount with real conversation can try cleanup again; never crash it.
		return false;
	}
}
