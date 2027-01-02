import type { ClipboardImageDraft } from "./clipboard-images";

/**
 * Same-tab handover of the opening draft. Keep text off the URL and image
 * bytes out of sessionStorage. The fallback keeps text and an attachment
 * count so a new document can explain the loss without sending a partial draft.
 */
export const OPENING_PROMPT_FAILURE = "Couldn’t open the session. Your message is still here. Try sending again.";
export const OPENING_IMAGES_LOST = "Your pasted images didn’t carry over. Paste them again to include them in your message.";

export interface OpeningPrompt {
	text: string;
	/** Written BEFORE sending. A later mount restores a draft, never reposts. */
	attempted: boolean;
	imageDraft?: ClipboardImageDraft;
	/** Only a storage fallback has a count without the actual draft. */
	imageCount?: number;
}

const imageHandoffs = new Map<string, OpeningPrompt>();
const keyFor = (id: string) => `lh.openingPrompt.${id}`;

export function stashOpeningPrompt(id: string, text: string, attempted = false, imageDraft?: ClipboardImageDraft): boolean {
	const imageCount = imageDraft?.images.length || undefined;
	if (!text && !imageCount) return clearOpeningPrompt(id);
	try {
		const storage = globalThis.sessionStorage;
		// Even an image-only draft needs a fallback marker. A new document
		// (including Next's recovery from a failed client navigation) must
		// not mistake lost attachments for either Send or a fresh composer.
		const value = JSON.stringify({ text, attempted: attempted || !!imageCount, imageCount });
		storage.setItem(keyFor(id), value);
		if (storage.getItem(keyFor(id)) !== value) return false;
		if (imageDraft) imageHandoffs.set(id, { text, attempted, imageDraft });
		else imageHandoffs.delete(id);
		return true;
	} catch {
		return false;
	}
}

/** An explicit removal updates only the draft that owns this handoff. Keep
 * the recoverable text; an emptied image-only draft needs no handoff at all. */
export function updateOpeningPromptAfterImageRemoval(id: string, text: string, imageDraft: ClipboardImageDraft): void {
	if (imageHandoffs.get(id)?.imageDraft !== imageDraft || stashOpeningPrompt(id, text, true, imageDraft)) return;

	// The edited text may exceed quota. Keep the text already in storage
	// and lower only the count: this write doesn't need more space.
	const stored = readStoredOpeningPrompt(id);
	if (stored?.imageCount && imageDraft.images.length < stored.imageCount && stashOpeningPrompt(id, stored.text, true, imageDraft)) {
		imageHandoffs.set(id, { text, attempted: true, imageDraft });
	}
}

export function readOpeningPromptEntry(id: string): OpeningPrompt | undefined {
	return imageHandoffs.get(id) ?? readStoredOpeningPrompt(id);
}

function readStoredOpeningPrompt(id: string): OpeningPrompt | undefined {
	try {
		const value = globalThis.sessionStorage.getItem(keyFor(id));
		if (!value) return undefined;
		try {
			const entry: unknown = JSON.parse(value);
			if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string" &&
				"attempted" in entry && typeof entry.attempted === "boolean") {
				const count = "imageCount" in entry ? entry.imageCount : undefined;
				if (typeof count === "number" && Number.isSafeInteger(count) && count > 0) {
					return { text: entry.text, attempted: true, imageCount: count };
				}
				if (entry.text) return { text: entry.text, attempted: entry.attempted };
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
